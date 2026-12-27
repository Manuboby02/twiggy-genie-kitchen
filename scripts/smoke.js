import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { request } from './harness.js';

const base = new URL(process.argv[2] || 'http://127.0.0.1:3000').origin;
const { token } = await request(base, '/api/eval/token', {
  city: 'Bengaluru',
  diet: 'veg',
  allergens: ['peanut'],
  budget: 500,
});
const client = new Client({ name: 'twiggy-external-smoke', version: '1.0.0' });
try {
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', base), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }),
  );
  const tools = await client.listTools();
  assert.deepEqual(
    tools.tools.map((tool) => tool.name).sort(),
    ['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order',
      'search_restaurants', 'track_order', 'view_cart'],
  );
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, r.content[0].text);
    return r.structuredContent;
  };
  const menu = await call('get_menu', { restaurant_id: 'R001' });
  assert.ok(menu.dishes.some((d) => d.id === 'D0001'));
  await call('add_to_cart', { dish_id: 'D0001' });
  const preview = await call('preview_order');
  assert.equal(preview.cart.total, 343);
  // The smoke-test caller explicitly approves this isolated simulated order.
  const o = await call('place_order', { confirmation_id: preview.confirmation_id });
  assert.equal((await call('track_order', { order_id: o.order_id })).order_id, o.order_id);
  assert.equal((await call('cancel_order', { order_id: o.order_id })).status, 'CANCELLED');
  console.log(
    'PASS ' +
      base +
      ' — bearer auth, eight MCP schemas, dataset IDs, preview, placement, tracking and cancellation.',
  );
} finally {
  await client.close();
}
