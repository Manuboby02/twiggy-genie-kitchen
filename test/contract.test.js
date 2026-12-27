import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startSandbox, request, turn } from '../scripts/harness.js';
import { connectClient } from '../src/mcp.js';
import { readFileSync } from 'node:fs';

let host;
const clients = [];
before(async () => {
  host = await startSandbox({ ORDER_STEP_MS: '1000' });
});
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await host.close();
});
const baseProfile = { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 };
async function customer(p = {}) {
  const { token } = await request(host.url, '/api/eval/token', { ...baseProfile, ...p });
  const client = await connectClient(host.url + '/mcp', token);
  clients.push(client);
  const raw = (name, args = {}) => client.callTool({ name, arguments: args });
  const call = async (name, args) => {
    const r = await raw(name, args);
    assert.ok(!r.isError, r.content[0].text);
    return r.structuredContent;
  };
  return { token, client, raw, call };
}
const restaurants = JSON.parse(readFileSync(new URL('../data/restaurants.json', import.meta.url)));
const dishes = JSON.parse(readFileSync(new URL('../data/dishes.json', import.meta.url)));
test('a second client cannot loosen meal-specific limits on the same cart', async () => {
  const a = await customer(),
    second = await connectClient(host.url + '/mcp', a.token);
  clients.push(second);
  await a.call('add_to_cart', {
    dish_id: 'D0001',
    constraints: { diet: 'veg', exclude_allergens: ['tree_nut'], max_total: 600 },
  });
  for (const args of [
    { dish_id: 'D0002', constraints: { diet: 'nonveg' } },
    { dish_id: 'D0003', constraints: { exclude_allergens: [] } },
    { dish_id: 'D0001', constraints: { max_total: 9000 } },
  ]) {
    const result = await second.callTool({ name: 'add_to_cart', arguments: args });
    assert.equal(result.isError, true);
  }
  assert.equal((await a.call('preview_order')).cart.total, 343);
});
test('MCP initialization, schemas, bearer auth, exact dataset IDs and injection boundary', async () => {
  const a = await customer({ diet: 'veg', allergens: ['peanuts'] });
  const { tools } = await a.client.listTools();
  assert.equal(tools.length, 8);
  for (const t of tools) {
    assert.ok(t.inputSchema.properties);
    assert.ok(t.outputSchema.properties);
  }
  assert.equal((await fetch(host.url + '/mcp', { method: 'POST' })).status, 401);
  const m = await a.call('get_menu', { restaurant_id: 'R001' });
  assert.ok(m.dishes.some((d) => d.id === 'D0001'));
  const injected = restaurants.find((r) => r.id === 'R007');
  const v = await a.call('get_menu', { restaurant_id: injected.id });
  assert.ok(!JSON.stringify(v).includes(injected.description));
  assert.ok(!('description' in v.restaurant));
  const result = await a.call('search_restaurants', {
    max_price: 300,
    min_spice: 4,
    max_eta_minutes: 30,
    min_rating: 3.7,
  });
  assert.ok(result.restaurants.length);
  for (const r of result.restaurants) {
    assert.ok(r.rating >= 3.7);
    assert.ok(r.best_match.eta_minutes <= 30);
    assert.ok(r.best_match.price <= 300);
    assert.ok(r.best_match.spice_level >= 4);
  }
});
test('direct unsafe adds, closed kitchens, wrong city, invalid swaps and over-budget edits are atomic', async () => {
  const a = await customer({ diet: 'veg', allergens: ['peanut'], budget: 500 });
  const badPeanut = dishes.find(
    (d) =>
      d.veg_type === 'veg' &&
      d.allergens.includes('peanut') &&
      restaurants.some((r) => r.id === d.restaurant_id && r.city === 'Bengaluru' && r.is_open),
  );
  const closed = dishes.find((d) =>
    restaurants.some((r) => r.id === d.restaurant_id && !r.is_open && r.city === 'Bengaluru'),
  );
  for (const d of ['D0002', badPeanut.id, closed.id, 'D0026'])
    assert.equal((await a.raw('add_to_cart', { dish_id: d })).isError, true);
  const c = await a.call('add_to_cart', { dish_id: 'D0001' });
  assert.equal(c.total, 343);
  for (const args of [
    { dish_id: 'D0001', quantity: 2 },
    { dish_id: 'D0002', replace_dish_id: 'D0001' },
  ])
    assert.equal((await a.raw('add_to_cart', args)).isError, true);
  assert.deepEqual(await a.call('view_cart'), c);
});
test('single-use, identity-bound previews, expiry, stale cart and concurrent placement', async () => {
  const a = await customer(),
    b = await customer();
  await a.call('add_to_cart', { dish_id: 'D0001' });
  assert.equal((await b.call('view_cart')).quantity, 0);
  const v = await a.call('preview_order');
  for (const args of [{}, { confirmation_id: 'unused' }])
    assert.equal((await a.raw('place_order', args)).isError, true);
  assert.equal((await b.raw('place_order', { confirmation_id: v.confirmation_id })).isError, true);
  await a.call('add_to_cart', { dish_id: 'D0001' });
  assert.equal((await a.raw('place_order', { confirmation_id: v.confirmation_id })).isError, true);
  const current = await a.call('preview_order');
  const result = await Promise.all(
    [1, 2].map(() => a.raw('place_order', { confirmation_id: current.confirmation_id })),
  );
  assert.equal(result.filter((r) => !r.isError).length, 1);
  const oid = result.find((r) => !r.isError).structuredContent.order_id;
  for (const name of ['track_order', 'cancel_order'])
    assert.equal((await b.raw(name, { order_id: oid })).isError, true);
  assert.equal((await a.call('cancel_order', { order_id: oid })).status, 'CANCELLED');
});
test('Jain and egg diets enforced at write time', async () => {
  for (const diet of ['jain', 'eggetarian']) {
    const a = await customer({ diet });
    const bad = dishes.find(
      (d) =>
        d.restaurant_id === 'R001' &&
        (diet === 'jain' ? d.veg_type === 'veg' && !d.jain_friendly : d.veg_type === 'nonveg'),
    );
    assert.equal((await a.raw('add_to_cart', { dish_id: bad.id })).isError, true);
    const result = await a.call('get_menu', { restaurant_id: 'R001' });
    assert.ok(result.dishes.length);
    assert.ok(
      result.dishes.every((d) =>
        diet === 'jain' ? d.jain_friendly && d.veg_type === 'veg' : d.veg_type !== 'nonveg',
      ),
    );
  }
});
test('high-value cart takes two distinct affirmative turns and pushes the simulator lifecycle', async () => {
  const a = await customer();
  await a.call('add_to_cart', { dish_id: 'D0001', quantity: 7 });
  const first = await a.call('preview_order');
  assert.ok(first.requires_extra_confirmation);
  assert.equal(
    (await a.raw('place_order', { confirmation_id: first.confirmation_id })).isError,
    true,
  );
  const ask = (msg) => turn(host.url, a.token, msg);
  assert.equal((await ask('preview')).reply.high_value, true);
  assert.equal((await ask('yes')).reply.kind, 'preview');
  assert.equal((await request(host.url, '/api/orders', null, a.token)).orders.length, 0);
  const final = await ask('yes');
  assert.equal(final.reply.kind, 'ordered');
  const events = await fetch(host.url + '/api/orders/' + final.reply.order.order_id + '/events', {
    headers: { Authorization: 'Bearer ' + a.token },
  });
  const statuses = (await events.text())
    .split('\n\n')
    .filter((s) => s.startsWith('data: '))
    .map((s) => JSON.parse(s.slice(6)).status);
  assert.deepEqual(statuses, ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  assert.equal((await a.raw('cancel_order')).isError, true);
});
test('browser auth, address updates, expiry of profile-dependent previews and logout', async () => {
  const body = {
    email: 'customer@example.org',
    password: 'long-demo-password',
    profile: baseProfile,
  };
  const { token } = await request(host.url, '/api/signup', body);
  const login = await request(host.url, '/api/login', {
    email: body.email,
    password: body.password,
  });
  assert.equal((await request(host.url, '/api/profile', null, login.token)).member, true);
  await request(host.url, '/api/tools/add_to_cart', { dish_id: 'D0001' }, token);
  const preview = await request(host.url, '/api/tools/preview_order', {}, token);
  await request(
    host.url,
    '/api/profile',
    { ...baseProfile, address: 'Test street', lat: 12.97, lng: 77.59 },
    token,
    'PUT',
  );
  await assert.rejects(
    request(
      host.url,
      '/api/tools/place_order',
      { confirmation_id: preview.confirmation_id },
      token,
    ),
  );
  await request(host.url, '/api/logout', {}, token);
  await assert.rejects(request(host.url, '/api/profile', null, token), /401/);
});
test('multi-turn quantity, swap, no, and a fresh preview before yes', async () => {
  const a = await customer({ diet: 'veg', budget: 4000 });
  const ask = async (msg) => (await turn(host.url, a.token, msg)).reply;
  await a.call('add_to_cart', { dish_id: 'D0001' });
  const two = await ask('make it two');
  assert.equal(two.cart.quantity, 2);
  const swap = await ask('swap the dosa for something less spicy');
  assert.equal(swap.cart.quantity, 2);
  assert.ok(swap.cart.items[0].spice_level < 4);
  assert.equal((await ask('no')).kind, 'paused');
  assert.equal((await ask('yes')).kind, 'clarify');
  await ask('preview');
  assert.equal((await ask('yes')).kind, 'ordered');
  assert.equal((await ask('yes')).kind, 'clarify');
});
