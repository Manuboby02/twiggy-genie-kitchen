import test from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_PATH = ':memory:';
const { create, identify, db } = await import('../src/store.js');
const { invoke } = await import('../src/commerce.js');
test('a preview past its server deadline cannot consume the cart', () => {
  const id = identify(
    create({ city: 'Bengaluru', diet: 'veg', budget: 1000, allergens: [], address: 'City centre' }),
  );
  invoke(id, 'add_to_cart', { dish_id: 'D0001' });
  const v = invoke(id, 'preview_order', {});
  db.prepare('UPDATE previews SET expires=? WHERE id=?').run(Date.now() - 1, v.confirmation_id);
  assert.throws(() => invoke(id, 'place_order', { confirmation_id: v.confirmation_id }), /expired/);
  assert.equal(invoke(id, 'view_cart', {}).quantity, 1);
});
