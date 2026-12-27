import { readFileSync } from 'node:fs';
import { z } from 'zod';

const read = (name) =>
  JSON.parse(readFileSync(new URL('../data/' + name + '.json', import.meta.url)));
export const restaurants = read('restaurants').map(({ description, ...facts }) => facts);
export const dishes = read('dishes');
export const byRestaurant = new Map(restaurants.map((r) => [r.id, r]));
export const byDish = new Map(dishes.map((d) => [d.id, d]));
export const centers = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707],
  Pune: [18.5204, 73.8567],
};
export const diets = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
export const allergens = ['peanut', 'tree_nut', 'dairy', 'egg', 'gluten', 'shellfish', 'soy'];
const aliases = {
  peanuts: 'peanut',
  eggs: 'egg',
  milk: 'dairy',
  lactose: 'dairy',
  nuts: 'nuts',
  tree_nuts: 'tree_nut',
  soya: 'soy',
  wheat: 'gluten',
};
export const allergenList = z
  .array(
    z
      .string()
      .trim()
      .toLowerCase()
      .transform((s) => s.replace(/[ -]+/g, '_'))
      .transform((s) => aliases[s] || s)
      .pipe(z.enum([...allergens, 'nuts'])),
  )
  .max(20)
  .transform((a) => [...new Set(a.flatMap((s) => (s === 'nuts' ? ['peanut', 'tree_nut'] : [s])))]);
export const profileSchema = z
  .object({
    diet: diets,
    allergens: allergenList.default([]),
    city: z.enum(Object.keys(centers)),
    budget: z.number().int().min(1).max(100000).default(500),
    address: z.string().trim().max(300).default('City centre'),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  })
  .strict()
  .refine(
    (p) => (p.lat === undefined) === (p.lng === undefined),
    'Provide both latitude and longitude.',
  );
export class Problem extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export function demand(ok, code, message, status) {
  if (!ok) throw new Problem(code, message, status);
}
export function dietOK(d, diet) {
  if (diet === 'jain') return d.veg_type === 'veg' && d.jain_friendly;
  if (diet === 'veg') return d.veg_type === 'veg';
  if (diet === 'eggetarian') return d.veg_type !== 'nonveg';
  return true;
}
export function travel(p, r) {
  const [lat, lng] = p.lat === undefined ? centers[p.city] : [p.lat, p.lng];
  const rad = Math.PI / 180;
  const a =
    Math.sin(((r.lat - lat) * rad) / 2) ** 2 +
    Math.cos(lat * rad) * Math.cos(r.lat * rad) * Math.sin(((r.lng - lng) * rad) / 2) ** 2;
  const km = 12742 * Math.asin(Math.sqrt(Math.min(1, a)));
  return Math.ceil((km * 60) / 24);
}
export function safeDish(p, d) {
  return dietOK(d, p.diet) && !d.allergens.some((a) => p.allergens.includes(a));
}
const short = z.string().trim().min(1).max(100);
export const filters = z
  .object({
    query: short.optional().describe('Dish or restaurant name, case insensitive'),
    cuisine: short.optional(),
    diet: diets.optional(),
    veg: z.boolean().optional(),
    exclude_allergens: allergenList.optional(),
    max_price: z.number().nonnegative().optional(),
    min_rating: z.number().min(0).max(5).optional().describe('Minimum restaurant rating'),
    max_eta_minutes: z.number().int().nonnegative().optional(),
    min_spice: z.number().int().min(1).max(5).optional(),
    max_spice: z.number().int().min(1).max(5).optional(),
    restaurant_id: short.optional(),
  })
  .strict();
export function matching(p, f = {}) {
  const q = f.query?.toLowerCase();
  return dishes
    .flatMap((d) => {
      const r = byRestaurant.get(d.restaurant_id);
      if (
        r.city !== p.city ||
        !r.is_open ||
        !safeDish(p, d) ||
        !dietOK(d, f.diet) ||
        (f.veg && d.veg_type !== 'veg') ||
        f.exclude_allergens?.some((a) => d.allergens.includes(a)) ||
        d.price > Math.min(p.budget, f.max_price ?? Infinity) ||
        r.rating < (f.min_rating ?? 0) ||
        (f.cuisine && r.cuisine.toLowerCase() !== f.cuisine.toLowerCase()) ||
        (f.restaurant_id && r.id !== f.restaurant_id) ||
        d.spice_level < (f.min_spice ?? 1) ||
        d.spice_level > (f.max_spice ?? 5) ||
        (q && !d.name.toLowerCase().includes(q) && !r.name.toLowerCase().includes(q))
      )
        return [];
      const eta_minutes = d.prep_minutes + travel(p, r);
      return eta_minutes > (f.max_eta_minutes ?? Infinity) ? [] : [{ ...d, eta_minutes }];
    })
    .sort(
      (a, b) =>
        b.rating - a.rating ||
        a.eta_minutes - b.eta_minutes ||
        a.price - b.price ||
        a.id.localeCompare(b.id),
    );
}
