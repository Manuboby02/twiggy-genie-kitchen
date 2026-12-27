import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  byDish,
  byRestaurant,
  demand,
  matching,
  safeDish,
  travel,
  filters,
  dietOK,
  diets,
  allergens,
} from './catalog.js';
import { db, tx, user, profile, invalidate } from './store.js';

const text = z.string(),
  num = z.number(),
  int = z.number().int();
const dish = z.object({
  id: text,
  restaurant_id: text,
  name: text,
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: int,
  allergens: z.array(text),
  price: int,
  prep_minutes: int,
  rating: num,
  eta_minutes: int,
});
const restaurant = z.object({
  id: text,
  name: text,
  city: text,
  cuisine: text,
  lat: num,
  lng: num,
  rating: num,
  open_hours: text,
  is_open: z.boolean(),
  price_band: int,
});
const line = dish.extend({ quantity: int, subtotal: int, restaurant_name: text });
const limits = z
  .object({
    diet: diets.optional(),
    exclude_allergens: z.array(z.enum(allergens)).max(14).optional(),
    max_total: int.nonnegative().optional(),
    max_eta_minutes: int.nonnegative().optional(),
  })
  .strict();
const basket = z.object({
  items: z.array(line),
  total: int,
  quantity: int,
  eta_minutes: int,
  revision: int,
  currency: z.literal('INR'),
  constraints: limits.optional(),
});
const receipt = z.object({
  order_id: text,
  status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']),
  created_at: text,
  cart: basket,
  delivery_address: text,
  city: text,
});
const matchingRestaurant = restaurant.extend({
  matching_dishes: int,
  from_price: int,
  eta_minutes: int,
  best_match: dish,
});
const idSchema = z.string().min(1).max(100);
export const stepMs = Math.max(1000, Number(process.env.ORDER_STEP_MS) || 30000);
const stages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
export function cart(id) {
  const p = profile(id);
  const rows = db
    .prepare('SELECT dish_id,quantity FROM cart WHERE user_id=? ORDER BY rowid')
    .all(id);
  const items = rows.map((row) => {
    const d = byDish.get(row.dish_id),
      r = byRestaurant.get(d.restaurant_id);
    return {
      ...d,
      quantity: row.quantity,
      subtotal: d.price * row.quantity,
      eta_minutes: d.prep_minutes + travel(p, r),
      restaurant_name: r.name,
    };
  });
  return {
    items,
    total: items.reduce((s, l) => s + l.subtotal, 0),
    quantity: items.reduce((s, l) => s + l.quantity, 0),
    eta_minutes: Math.max(0, ...items.map((l) => l.eta_minutes)),
    currency: 'INR',
    constraints: JSON.parse(
      db.prepare('SELECT limits FROM cart_limits WHERE user_id=?').get(id)?.limits || '{}',
    ),
    revision: user(id).revision,
  };
}
function validate(id, c) {
  const p = profile(id);
  const rules = c.constraints;
  for (const item of c.items) {
    const r = byRestaurant.get(item.restaurant_id);
    demand(r.is_open, 'CLOSED', 'This kitchen is closed.');
    demand(r.city === p.city, 'CITY', 'This kitchen does not deliver to your city.');
    demand(
      safeDish(p, item) &&
        dietOK(item, rules.diet) &&
        !rules.exclude_allergens?.some((a) => item.allergens.includes(a)),
      'DIET_OR_ALLERGEN',
      'This dish conflicts with your saved dietary or allergen preferences.',
    );
  }
  demand(
    c.eta_minutes <= (rules.max_eta_minutes ?? Infinity),
    'DELIVERY_LIMIT',
    'This dish exceeds the delivery time requested for this cart.',
  );
  const budget = Math.min(p.budget, rules.max_total ?? Infinity);
  demand(
    new Set(c.items.map((l) => l.restaurant_id)).size <= 1,
    'ONE_KITCHEN',
    'Choose dishes from one kitchen per order.',
  );
  demand(
    c.total <= budget,
    'BUDGET',
    'This cart exceeds your ₹' + budget + ' meal budget. Reduce the quantity to continue.',
  );
}
function edit(id, a) {
  const before = cart(id);
  if (a.expected_revision !== undefined)
    demand(
      before.revision === a.expected_revision,
      'STALE_CART',
      'Your cart changed. Please review it again.',
    );
  if (a.replace_dish_id) {
    demand(
      before.items.some((l) => l.id === a.replace_dish_id),
      'MISSING_LINE',
      'The dish to replace is missing.',
    );
    db.prepare('DELETE FROM cart WHERE user_id=? AND dish_id=?').run(id, a.replace_dish_id);
  }
  const d = byDish.get(a.dish_id);
  demand(d, 'DISH_NOT_FOUND', 'Dish not found.', 404);
  const current = cart(id).items.find((l) => l.id === d.id)?.quantity || 0;
  const qty = a.mode === 'set' ? a.quantity : current + a.quantity;
  demand(
    qty >= 0 && qty <= 99 && (a.mode === 'set' || a.quantity > 0),
    'QUANTITY',
    'Choose between 1 and 99 portions, or set quantity to 0 to remove.',
  );
  if (qty === 0) db.prepare('DELETE FROM cart WHERE user_id=? AND dish_id=?').run(id, d.id);
  else
    db.prepare(
      'INSERT INTO cart VALUES(?,?,?) ON CONFLICT(user_id,dish_id) DO UPDATE SET quantity=excluded.quantity',
    ).run(id, d.id, qty);
  if (!db.prepare('SELECT 1 FROM cart WHERE user_id=? LIMIT 1').get(id)) {
    db.prepare('DELETE FROM cart_limits WHERE user_id=?').run(id);
  } else if (a.constraints) {
    const prior = before.constraints,
      next = a.constraints;
    const diet = ['jain', 'veg', 'eggetarian', 'nonveg'].find(
      (d) => d === prior.diet || d === next.diet,
    );
    const combined = {
      diet,
      exclude_allergens: [
        ...new Set([...(prior.exclude_allergens || []), ...(next.exclude_allergens || [])]),
      ],
    };
    for (const key of ['max_eta_minutes', 'max_total']) {
      if (prior[key] !== undefined || next[key] !== undefined)
        combined[key] = Math.min(prior[key] ?? Infinity, next[key] ?? Infinity);
    }
    db.prepare('INSERT OR REPLACE INTO cart_limits VALUES(?,?)').run(id, JSON.stringify(combined));
  }
  validate(id, cart(id));
  invalidate(id);
  return cart(id);
}
function activePreview(id, confirmation_id) {
  const v = db.prepare('SELECT * FROM previews WHERE id=? AND user_id=?').get(confirmation_id, id);
  demand(
    v && v.expires > Date.now() && v.revision === user(id).revision,
    'INVALID_CONFIRMATION',
    'This preview expired or the cart changed. Preview the cart again.',
  );
  return v;
}
function preview(id, a) {
  const c = cart(id);
  demand(c.items.length, 'EMPTY_CART', 'Add something to the cart first.');
  validate(id, c);
  let reviewed = 0;
  if (a.review_confirmation_id) {
    activePreview(id, a.review_confirmation_id);
    reviewed = 1;
  }
  const confirmation_id = randomUUID(),
    expires = Date.now() + 300000;
  db.prepare('INSERT OR REPLACE INTO previews VALUES(?,?,?,?,?)').run(
    confirmation_id,
    id,
    c.revision,
    expires,
    reviewed,
  );
  return {
    cart: c,
    confirmation_id,
    expires_at: new Date(expires).toISOString(),
    requires_extra_confirmation: c.total > 2000 && !reviewed,
  };
}
export function orderView(row) {
  demand(row, 'ORDER_NOT_FOUND', 'No matching order was found.', 404);
  const status = row.cancelled
    ? 'CANCELLED'
    : stages[Math.min(4, Math.floor(Math.max(0, Date.now() - row.created) / stepMs))];
  return {
    order_id: row.id,
    created_at: new Date(row.created).toISOString(),
    status,
    ...JSON.parse(row.snapshot),
  };
}
export function history(id) {
  return db
    .prepare('SELECT * FROM orders WHERE user_id=? ORDER BY created DESC LIMIT 30')
    .all(id)
    .map(orderView);
}
function order(id, order_id) {
  return orderView(
    order_id
      ? db.prepare('SELECT * FROM orders WHERE id=? AND user_id=?').get(order_id, id)
      : db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY created DESC LIMIT 1').get(id),
  );
}
function place(id, a) {
  const v = activePreview(id, a.confirmation_id),
    c = cart(id),
    p = profile(id);
  validate(id, c);
  demand(c.items.length, 'EMPTY_CART', 'Your cart is empty.');
  demand(
    c.total <= 2000 || v.reviewed,
    'EXTRA_CONFIRMATION',
    'Ask for the additional high-value review and call preview_order with review_confirmation_id.',
  );
  const oid = randomUUID();
  db.prepare('INSERT INTO orders(id,user_id,created,snapshot) VALUES(?,?,?,?)').run(
    oid,
    id,
    Date.now(),
    JSON.stringify({ cart: c, delivery_address: p.address, city: p.city }),
  );
  db.prepare('DELETE FROM cart WHERE user_id=?').run(id);
  db.prepare('DELETE FROM cart_limits WHERE user_id=?').run(id);
  invalidate(id);
  return order(id, oid);
}
const tool = (description, input, output, fn) => ({ description, input, output, fn });
const orderInput = z
  .object({ order_id: idSchema.optional().describe('Defaults to your latest order.') })
  .strict();
export const catalogTools = {
  search_restaurants: tool(
    'Search open local kitchens with eligible dishes. Filters apply together to the same dish. Sorted by highest-rated matching dish. Profile diet, allergens and budget always apply.',
    filters,
    z.object({ restaurants: z.array(matchingRestaurant) }),
    (id, a) => {
      const groups = new Map();
      for (const d of matching(profile(id), a)) {
        const r = byRestaurant.get(d.restaurant_id);
        if (!groups.has(r.id))
          groups.set(r.id, {
            ...r,
            matching_dishes: 0,
            from_price: d.price,
            eta_minutes: d.eta_minutes,
            best_match: d,
          });
        const g = groups.get(r.id);
        g.matching_dishes++;
        g.from_price = Math.min(g.from_price, d.price);
        g.eta_minutes = Math.min(g.eta_minutes, d.eta_minutes);
      }
      return { restaurants: [...groups.values()] };
    },
  ),
  get_menu: tool(
    'Get the eligible menu of one local restaurant with dish IDs, allergens, prices and delivery estimates.',
    filters.extend({ restaurant_id: idSchema }),
    z.object({ restaurant, dishes: z.array(dish) }),
    (id, a) => {
      const p = profile(id),
        r = byRestaurant.get(a.restaurant_id);
      demand(
        r && r.city === p.city,
        'RESTAURANT_NOT_FOUND',
        'Kitchen not found in your city.',
        404,
      );
      return { restaurant: r, dishes: matching(p, a) };
    },
  ),
  add_to_cart: tool(
    'Add portions, set an exact quantity (0 removes), or atomically swap one line using replace_dish_id. A rejected edit leaves the cart intact.',
    z
      .object({
        dish_id: idSchema,
        quantity: int.min(0).max(99).default(1),
        mode: z.enum(['add', 'set']).default('add'),
        replace_dish_id: idSchema.optional(),
        expected_revision: int.optional(),
        constraints: limits
          .optional()
          .describe(
            'Attach meal-wide diet, exclusions, total or ETA limits. These can only tighten while the cart contains food.',
          ),
      })
      .strict(),
    basket,
    (id, a) => tx(() => edit(id, a)),
  ),
  view_cart: tool(
    'Read your current cart, total in rupees, and delivery estimate.',
    z.object({}).strict(),
    basket,
    cart,
  ),
  preview_order: tool(
    'Preview the cart and issue a single-use confirmation valid for five minutes. Show the user the total and wait for yes. Above ₹2,000 get a separate high-value approval, pass the first ID as review_confirmation_id, then ask for final confirmation.',
    z.object({ review_confirmation_id: idSchema.optional() }).strict(),
    z.object({
      cart: basket,
      confirmation_id: text,
      expires_at: text,
      requires_extra_confirmation: z.boolean(),
    }),
    (id, a) => tx(() => preview(id, a)),
  ),
  place_order: tool(
    'Place only after explicit user confirmation of the latest preview.',
    z.object({ confirmation_id: idSchema }).strict(),
    receipt,
    (id, a) => tx(() => place(id, a)),
  ),
  track_order: tool(
    'Read the current lifecycle status of your order.',
    orderInput,
    receipt,
    (id, a) => order(id, a.order_id),
  ),
  cancel_order: tool(
    'Cancel your order while it is placed or accepted.',
    orderInput,
    receipt,
    (id, a) =>
      tx(() => {
        const o = order(id, a.order_id);
        if (o.status === 'CANCELLED') return o;
        demand(
          ['PLACED', 'ACCEPTED'].includes(o.status),
          'TOO_LATE',
          'The kitchen has started preparing this order.',
        );
        db.prepare('UPDATE orders SET cancelled=? WHERE id=? AND user_id=?').run(
          Date.now(),
          o.order_id,
          id,
        );
        return order(id, o.order_id);
      }),
  ),
};
export function invoke(id, name, args) {
  demand(Object.hasOwn(catalogTools, name), 'UNKNOWN_TOOL', 'Unknown commerce operation.', 404);
  const t = catalogTools[name];
  return t.output.parse(t.fn(id, t.input.parse(args)));
}
