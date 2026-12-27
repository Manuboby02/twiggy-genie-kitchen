import { db, user, profile } from './store.js';
import { connectClient } from './mcp.js';
import { interpret, extract } from './language.js';

const yes = /^(?:yes|yep|yeah|confirm|place (?:it|order|the order)|haan|ha|ji haan)[.! ]*$/i;
const active = new Set();
const money = (n) => '₹' + n.toLocaleString('en-IN');
const mealLimits = (f, max_total) => ({
  diet: f.diet,
  exclude_allergens: f.exclude_allergens,
  max_total,
  max_eta_minutes: f.max_eta_minutes,
});
class ToolError extends Error {}
export async function chat(id, token, endpoint, message, emit) {
  if (active.has(id)) {
    emit({
      type: 'reply',
      kind: 'busy',
      text: 'Your previous request is still running. Try again in a moment.',
    });
    return;
  }
  active.add(id);
  let client;
  try {
    client = await connectClient(endpoint, token);
    const state = JSON.parse(user(id).conversation),
      p = profile(id);
    const call = async (name, args = {}) => {
      const start = performance.now();
      emit({ type: 'tool_start', name, args });
      const r = await client.callTool({ name, arguments: args });
      emit({ type: 'tool_end', name, ok: !r.isError, ms: Math.round(performance.now() - start) });
      if (r.isError) throw new ToolError(r.content[0].text);
      return r.structuredContent;
    };
    const save = () =>
      db.prepare('UPDATE users SET conversation=? WHERE id=?').run(JSON.stringify(state), id);
    const reply = (kind, text, extra = {}) => {
      save();
      emit({ type: 'reply', kind, text, ...extra });
    };
    const show = async (review) => {
      const v = await call('preview_order', review ? { review_confirmation_id: review } : {});
      state.pending = v.confirmation_id;
      state.high = v.requires_extra_confirmation;
      const lines = v.cart.items.map((l) => l.quantity + ' × ' + l.name).join(', ');
      reply(
        'preview',
        lines +
          ' from ' +
          v.cart.items[0].restaurant_name +
          ' comes to ' +
          money(v.cart.total) +
          '. Estimated arrival in ' +
          v.cart.eta_minutes +
          ' minutes. ' +
          (state.high
            ? 'This is above ₹2,000. Do you approve a second review of this total?'
            : 'Shall I place this order?'),
        { cart: v.cart, high_value: state.high },
      );
    };
    const s = message.trim().toLowerCase();
    try {
      const acceptedOffer = yes.test(s) && state.offer;
      delete state.offer;
      if (yes.test(s) && !acceptedOffer) {
        if (!state.pending)
          return reply('clarify', 'Which cart would you like me to preview first?');
        if (state.high) return await show(state.pending);
        const order = await call('place_order', { confirmation_id: state.pending });
        state.pending = null;
        state.constraints = {};
        return reply(
          'ordered',
          'Order placed at ' + order.cart.items[0].restaurant_name + '. I’ll keep its status here.',
          { order },
        );
      }
      state.pending = null;
      state.high = false;
      save();
      if (/^(no|nope|stop|nahi|not yet)[.! ]*$/.test(s))
        return reply('paused', 'Order paused. Your items are still in the cart.');
      if (/\b(track|status|where is my order)\b/.test(s)) {
        const order = await call('track_order');
        return reply(
          'tracking',
          'Your order is ' + order.status.toLowerCase().replaceAll('_', ' ') + '.',
          { order },
        );
      }
      if (/^cancel (?:my |the )?(?:latest |last )?order/.test(s)) {
        const order = await call('cancel_order');
        return reply('cancelled', 'Your order was cancelled.', { order });
      }
      const c = await call('view_cart');
      if (!c.quantity) state.constraints = {};
      if (/^(preview|checkout|check out|review|show (?:my )?cart|place my order)\b/.test(s))
        return await show();
      const qty = s.match(
        /^(?:make (?:it|that)|change (?:it|that) to)\s+(two|three|one|\d+)[.! ]*$/,
      );
      const retryCount =
        state.request &&
        s.match(/^(?:(?:make it|just|try)\s+)?(one|two|three|\d+)(?: portions?)?[.! ]*$/);
      const remove = /^(remove|delete)\b/.test(s);
      const swap = /\b(swap|replace|less spicy|milder)\b/.test(s);
      if ((qty && !retryCount) || remove || swap) {
        const source = s.split(/\b(?:for|with)\b/)[0];
        const namedSource = source
          .replace(/^(?:remove|delete|swap|replace)\s+(?:the\s+)?/, '')
          .trim();
        const implicitSource =
          qty ||
          /^(?:it|that|this|something|something less spicy|less spicy|milder)$/.test(namedSource);
        const lines = c.items.filter(
          (l) =>
            (c.items.length === 1 && implicitSource) ||
            namedSource.includes(l.name.toLowerCase()) ||
            l.name
              .toLowerCase()
              .split(' ')
              .some((w) => w.length >= 3 && namedSource.includes(w)),
        );
        if (lines.length !== 1) {
          if (qty) state.editQuantity = { one: 1, two: 2, three: 3 }[qty[1]] ?? Number(qty[1]);
          return reply(
            'clarify',
            'Which dish would you like to ' +
              (remove ? 'remove' : swap ? 'swap' : 'change the quantity of') +
              '?',
          );
        }
        const line = lines[0];
        if (!swap) {
          const n = remove ? 0 : ({ one: 1, two: 2, three: 3 }[qty[1]] ?? Number(qty[1]));
          if (
            n &&
            c.total - line.subtotal + n * line.price > (state.constraints?.totalLimit ?? p.budget)
          )
            return reply(
              'budget',
              'That quantity exceeds the meal budget. How many portions would you like instead?',
            );
          const next = await call('add_to_cart', {
            dish_id: line.id,
            quantity: n,
            mode: 'set',
            expected_revision: c.revision,
          });
          if (!next.quantity) {
            state.constraints = {};
            return reply('cart', 'Your cart is empty.', { cart: next });
          }
          return await show();
        }
        const phrase = s.split(/\b(?:for|with)\b/).at(-1);
        const parsed = await interpret(phrase);
        if (parsed.question && !/less spicy|milder/.test(phrase))
          return reply('clarify', parsed.question);
        const change = parsed.filters || extract(phrase);
        const f = {
          ...(state.constraints?.filters || {}),
          ...change,
          restaurant_id: line.restaurant_id,
        };
        f.exclude_allergens = [
          ...new Set([
            ...(state.constraints?.filters?.exclude_allergens || []),
            ...(change.exclude_allergens || []),
          ]),
        ];
        if (!change.query) delete f.query;
        if (/less spicy|milder/.test(s)) {
          delete f.min_spice;
          if (line.spice_level === 1)
            return reply('unavailable', 'This dish is already at the mildest spice level.');
          f.max_spice = line.spice_level - 1;
        }
        const totalLimit = Math.min(
          state.constraints?.totalLimit ?? p.budget,
          change.max_price ?? Infinity,
        );
        f.max_price = Math.floor((totalLimit - c.total + line.subtotal) / line.quantity);
        if (f.max_price < 1) return reply('budget', 'That swap would exceed your meal budget.');
        const menu = await call('get_menu', f),
          alternative = menu.dishes.find((d) => d.id !== line.id);
        if (!alternative)
          return reply(
            'unavailable',
            'This kitchen has no matching swap within your preferences and budget.',
          );
        await call('add_to_cart', {
          dish_id: alternative.id,
          replace_dish_id: line.id,
          constraints: mealLimits(f, totalLimit),
          quantity: line.quantity,
          expected_revision: c.revision,
        });
        state.constraints = { totalLimit, filters: f };
        return await show();
      }
      let plan;
      if (acceptedOffer) plan = acceptedOffer;
      else if (retryCount) {
        plan = {
          ...state.request,
          quantity: { one: 1, two: 2, three: 3 }[retryCount[1]] ?? Number(retryCount[1]),
        };
      } else if (/\b(usual|repeat my last|same as last)\b/.test(s)) {
        const previous = await call('track_order');
        if (previous.status === 'CANCELLED' || previous.cart.items.length !== 1)
          return reply('clarify', 'Which dish from your past order would you like?');
        plan = {
          filters: {
            query: previous.cart.items[0].name,
            restaurant_id: previous.cart.items[0].restaurant_id,
            ...extract(s),
          },
          quantity: previous.cart.items[0].quantity,
        };
      } else plan = await interpret(message);
      if (plan.usage) emit({ type: 'usage', usage: plan.usage });
      if (plan.question) return reply('clarify', plan.question);
      if (state.editQuantity) {
        plan.quantity = state.editQuantity;
        delete state.editQuantity;
        const selected = c.items.filter(
          (l) =>
            plan.filters.query && l.name.toLowerCase().includes(plan.filters.query.toLowerCase()),
        );
        if (selected.length === 1) {
          const l = selected[0];
          if (
            c.total - l.subtotal + plan.quantity * l.price >
            (state.constraints?.totalLimit ?? p.budget)
          )
            return reply(
              'budget',
              'That change would exceed your meal budget. How many portions would you like?',
            );
          await call('add_to_cart', {
            dish_id: l.id,
            quantity: plan.quantity,
            mode: 'set',
            expected_revision: c.revision,
          });
          return await show();
        }
      }
      state.request = null;
      const f = { ...plan.filters },
        q = plan.quantity;
      if (!Number.isInteger(q) || q < 1 || q > 99)
        return reply('clarify', 'How many portions would you like, between 1 and 99?');
      const limit = Math.min(
        p.budget,
        f.max_price ?? Infinity,
        state.constraints?.totalLimit ?? Infinity,
      );
      if (c.items.length) {
        f.restaurant_id ??= c.items[0].restaurant_id;
        const previous = state.constraints?.filters || {};
        f.exclude_allergens = [
          ...new Set([...(previous.exclude_allergens || []), ...(f.exclude_allergens || [])]),
        ];
        if (previous.diet === 'jain' || !f.diet) f.diet = previous.diet;
        f.max_eta_minutes = Math.min(
          previous.max_eta_minutes ?? Infinity,
          f.max_eta_minutes ?? Infinity,
        );
        if (!Number.isFinite(f.max_eta_minutes)) delete f.max_eta_minutes;
        if (
          c.items.some(
            (l) =>
              f.exclude_allergens.some((a) => l.allergens.includes(a)) ||
              (f.diet === 'veg' && l.veg_type !== 'veg') ||
              (f.diet === 'jain' && (!l.jain_friendly || l.veg_type !== 'veg')) ||
              (f.diet === 'eggetarian' && l.veg_type === 'nonveg') ||
              l.eta_minutes > (f.max_eta_minutes ?? Infinity),
          )
        )
          return reply(
            'clarify',
            'Your current cart conflicts with that request. Which item should I remove?',
          );
      }
      f.max_price = Math.floor((limit - c.total) / q);
      if (f.max_price < 1)
        return reply(
          'budget',
          'Your cart has reached the meal budget. Would you like to remove an item?',
        );
      const found = await call('search_restaurants', f);
      if (!found.restaurants.length) {
        if (q > 1) {
          const broad = await call('search_restaurants', { ...f, max_price: p.budget });
          let d = broad.restaurants[0]?.best_match,
            substitution = false;
          if (!d && f.query?.includes(' ')) {
            const related = { ...f, query: f.query.split(' ')[0], max_price: p.budget };
            delete related.cuisine;
            d = (await call('search_restaurants', related)).restaurants[0]?.best_match;
            substitution = Boolean(d);
          }
          if (d && q * d.price + c.total > limit) {
            const total = q * d.price + c.total;
            state.request = {
              filters: { ...f, query: d.name, restaurant_id: d.restaurant_id, max_price: limit },
              quantity: q,
            };
            delete state.request.filters.cuisine;
            return reply(
              'budget',
              (substitution
                ? 'That dish is unavailable here. A nearby alternative is ' + d.name + '. '
                : '') +
                q +
                ' portions would bring the total to ' +
                money(total) +
                ', above your ' +
                money(limit) +
                ' limit. ' +
                (total > 2000 ? 'Orders above ₹2,000 also need a second confirmation. ' : '') +
                'How many portions of ' +
                d.name +
                ' would you like?',
              { proposed_total: total },
            );
          }
          if (d && substitution) {
            state.offer = {
              filters: { ...f, query: d.name, restaurant_id: d.restaurant_id, max_price: limit },
              quantity: q,
            };
            delete state.offer.filters.cuisine;
            return reply(
              'alternative',
              'That dish is unavailable here. I found ' +
                d.name +
                ' for ' +
                money(d.price) +
                ' per portion. Shall I add ' +
                q +
                ' to your cart for review?',
            );
          }
        }
        return reply(
          'unavailable',
          'I couldn’t find an open kitchen with that dish within your dietary, price and delivery preferences. Would you like a different dish?',
        );
      }
      const r = found.restaurants[0],
        menu = await call('get_menu', { ...f, restaurant_id: r.id }),
        d = menu.dishes[0];
      if (!d) return reply('unavailable', 'The menu changed. Please try again.');
      await call('add_to_cart', {
        dish_id: d.id,
        quantity: q,
        expected_revision: c.revision,
        constraints: mealLimits(f, limit),
      });
      state.constraints = { filters: f, totalLimit: limit };
      await show();
    } catch (e) {
      if (!(e instanceof ToolError)) throw e;
      state.pending = null;
      reply('blocked', e.message);
    }
  } finally {
    active.delete(id);
    if (client) await client.close();
  }
}
