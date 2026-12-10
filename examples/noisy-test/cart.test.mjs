// The README before/after: four tests, 350 lines of logger output, one real failure.
// Compare `node --test cart.test.mjs` with `node ../../bin/run.mjs --explain-success -- node --test cart.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const log = (level, msg) => console.log(`2026-12-10T10:15:00.000Z [${level}] CartService ${msg}`);
const merge = (a, b) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v;
  return out;
};

test('creates a cart', () => {
  for (let i = 0; i < 60; i++) log('DEBUG', `loading line item ${i} from the product-service cache`);
  assert.equal(Object.keys(merge({}, { a: 1 })).length, 1);
});
test('applies a discount', () => {
  for (let i = 0; i < 90; i++) log('INFO', `recalculating totals for tenant t-${i % 4}`);
  assert.equal(Math.round(100 * 0.9), 90);
});
test('merging a guest cart sums the quantities of shared items', () => {
  for (let i = 0; i < 120; i++) log('DEBUG', `merge step ${i}: reading guest cart row`);
  assert.deepEqual(merge({ sku1: 2 }, { sku1: 3 }), { sku1: 6 });
});
test('removes an item', () => {
  for (let i = 0; i < 80; i++) log('INFO', `removing item, audit entry ${i}`);
  assert.equal(1, 1);
});
