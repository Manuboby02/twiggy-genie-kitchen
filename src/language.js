import { z } from 'zod';
import { dishes, restaurants, allergens } from './catalog.js';

const dishNames = [
  ...new Set(dishes.map((d) => d.name.replace(/ \((?:Regular|Special|Combo|Large)\)$/, ''))),
].sort((a, b) => b.length - a.length);
const cuisines = [...new Set(restaurants.map((r) => r.cuisine))];
const numbers = { one: 1, two: 2, three: 3, four: 4, five: 5, ten: 10, ek: 1, do: 2 };
const count = (s) => numbers[s] ?? Number(s);
const words = '(\\d+|one|two|three|four|five|ten|ek|do)';
const foodLabels = {
  peanut: 'peanuts?',
  tree_nut: 'tree[ _-]?nuts?|cashews?|almonds?',
  dairy: 'dairy|milk|lactose',
  egg: 'eggs?',
  soy: 'soy|soya',
  gluten: 'gluten|wheat',
  shellfish: 'shellfish',
  nuts: 'nuts?',
};
function exclusions(s) {
  const found = new Set();
  const add = (key) => {
    for (const label of key === 'nuts' ? ['peanut', 'tree_nut'] : [key]) found.add(label);
  };
  let unsupported = false;
  for (const [key, term] of Object.entries(foodLabels)) {
    if (
      new RegExp('\\b(?:' + term + ')(?:[ -]free| allerg(?:y|ies)| intoleran(?:t|ce))\\b').test(s)
    )
      add(key);
  }
  for (const match of s.matchAll(
    /\b(?:without|allergic to|allergy to|exclude|avoid|free of|no)\s+/g,
  )) {
    let tail = s.slice(match.index + match[0].length).trim();
    for (;;) {
      const label = Object.entries(foodLabels)
        .map(([key, term]) => [key, tail.match(new RegExp('^(?:' + term + ')\\b'))])
        .find(([, m]) => m);
      if (!label) {
        unsupported = true;
        break;
      }
      add(label[0]);
      tail = tail.slice(label[1][0].length);
      const separator = tail.match(/^\s*(?:,\s*(?:(?:and|or)\s+)?|(?:and|or)\s+)/);
      if (!separator) break;
      tail = tail.slice(separator[0].length).trim();
      if (
        !tail ||
        /^(?:i\b|i'm|we\b|make\b|it\b|under\b|within\b|arriv|vegetarian\b|jain\b|no\b|without\b|keep\b|deliver)/.test(
          tail,
        )
      )
        break;
    }
  }
  return { labels: [...found], unsupported };
}
function extract(s) {
  const f = {};
  const price =
    s.match(
      /(?:under|below|less than|within|budget(?: of)?|up to|at most|maximum|max|around)\s*(?:rs\.?|₹|inr)?\s*([\d,]+)(?!\d)(?!\s*(?:min|minute))/,
    ) || s.match(/(?:₹|rs\.?|inr)\s*([\d,]+)\s*(?:ke andar|tak)/);
  if (price)
    f.max_price =
      Number(price[1].replaceAll(',', '')) - (/^(under|below|less than)/.test(price[0]) ? 1 : 0);
  const eta = s.match(/(\d+)\s*(?:minutes?|mins?)\b/);
  if (eta) f.max_eta_minutes = Number(eta[1]);
  const rating = s.match(
    /(?:rated|rating(?: of)?|at least)\s*([0-5](?:\.\d)?)\s*(?:stars?|and above|or higher|\+)?/,
  );
  if (rating) f.min_rating = Number(rating[1]);
  if (/\b(spicy|teekha|teekhi|teekhe)\b/.test(s)) f.min_spice = 4;
  if (/less spicy|not spicy|mild|kam teekha|low spice/.test(s)) {
    delete f.min_spice;
    f.max_spice = 2;
  }
  if (/\bjain\b/.test(s)) f.diet = 'jain';
  else if (/\beggetarian\b/.test(s)) f.diet = 'eggetarian';
  else if (/\b(vegetarian|veg)\b/.test(s) && !/non[ -]?veg/.test(s)) f.diet = 'veg';
  const { labels } = exclusions(s);
  if (labels.length) f.exclude_allergens = labels;
  const cuisine =
    cuisines.find((c) => s.includes(c.toLowerCase())) ||
    (/dessert|sweet tooth|meetha/.test(s) ? 'Desserts' : undefined);
  if (cuisine) f.cuisine = cuisine;
  const rest = restaurants.find(
    (r) => s.includes(r.name.toLowerCase()) && !new RegExp(r.name.toLowerCase() + '\\d').test(s),
  );
  if (rest) f.restaurant_id = rest.id;
  const normalized = s.replace(/biryanis/g, 'biryani');
  const name = dishNames.find((n) => normalized.includes(n.toLowerCase()));
  if (name) f.query = name;
  else {
    const term = normalized.match(
      /\b(chicken biryani|paneer|biryani|dosa|idli|chaat|salad|noodles|brownie|chicken|prawn|fish|dal|rice|paratha|thali)\b/,
    );
    if (term) f.query = term[1];
  }
  return f;
}
const planSchema = z
  .object({
    query: z.string().max(90).nullable(),
    cuisine: z.enum(cuisines).nullable(),
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).nullable(),
    exclude_allergens: z.array(z.enum(allergens)),
    max_price: z.number().int().nonnegative().nullable(),
    max_eta_minutes: z.number().int().nonnegative().nullable(),
    min_spice: z.number().int().min(1).max(5).nullable(),
    max_spice: z.number().int().min(1).max(5).nullable(),
    quantity: z.number().int().min(1).max(99),
    clarify: z.boolean(),
  })
  .strict();
async function modelPlan(message) {
  const base = (process.env.LLM_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, '');
  const response = await fetch(base + '/chat/completions', {
    method: 'POST',
    signal: AbortSignal.timeout(12000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + process.env.LLM_API_KEY,
    },
    body: JSON.stringify({
      model: process.env.LLM_MODEL,
      temperature: 0,
      messages: [
        {
          role: 'system',
          content:
            'Extract food discovery constraints only. Return null for unspecified values. Use clarify for ambiguity, unsupported restrictions or non-ordering requests. Use strict upper bounds for under. Never infer permission to purchase.',
        },
        { role: 'user', content: message },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'plan_search',
            description: 'Describe a food search',
            parameters: z.toJSONSchema(planSchema),
          },
        },
      ],
      tool_choice: { type: 'function', function: { name: 'plan_search' } },
    }),
  });
  if (!response.ok) throw Error('Planner unavailable');
  const result = await response.json();
  const plan = planSchema.parse(
    JSON.parse(result.choices[0].message.tool_calls[0].function.arguments),
  );
  return { plan, usage: result.usage };
}
export async function interpret(message) {
  const s = message.toLowerCase().trim(),
    rules = extract(s);
  const amount =
    s.match(
      new RegExp('(?:make (?:it|that)|for|order|add|get me|give me|bring me)\\s+' + words + '\\b'),
    ) || s.match(new RegExp('^' + words + '\\s'));
  const q = amount ? count(amount[1]) : 1;
  const restText = s.match(/\bfrom (.+?)(?:,|$)/)?.[1];
  if (restText && !rules.restaurant_id && !/my usual|same kitchen/.test(restText))
    return { question: 'Which kitchen did you mean by “' + restText + '”?' };
  // Unknown food exclusions require clarification, even when another filter was understood.
  if (
    exclusions(s).unsupported ||
    /vegan|sesame|mustard|celery|kosher|halal|diabetic|sugar.free/.test(s)
  )
    return {
      question:
        'The menu labels do not cover every food restriction. Which labelled diet or allergen would you like me to use?',
    };
  let fromModel = {},
    usage;
  if (process.env.LLM_API_KEY && process.env.LLM_MODEL) {
    try {
      const response = await modelPlan(message);
      usage = response.usage;
      const { quantity, clarify, ...fields } = response.plan;
      if (clarify)
        return { question: 'Which dish or cuisine would you like me to look for?', usage };
      fromModel = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null));
      return {
        filters: {
          ...fromModel,
          ...rules,
          exclude_allergens: [
            ...new Set([
              ...(fromModel.exclude_allergens || []),
              ...(rules.exclude_allergens || []),
            ]),
          ],
        },
        quantity: amount ? q : quantity,
        usage,
      };
    } catch {
      return {
        question:
          'I couldn’t read that request reliably. Which dish and food restrictions should I search for?',
      };
    }
  }
  if (
    !Object.keys(rules).length &&
    !/\b(lunch|dinner|breakfast|light|meal|snack|recommend|surprise me)\b/.test(s)
  )
    return { question: 'What are you craving — a dish, a cuisine, or a price range?' };
  return { filters: rules, quantity: q };
}
export { extract };
