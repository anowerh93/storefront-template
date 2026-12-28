import assert from 'node:assert/strict';
import { test } from 'node:test';
import { heldOrderStands } from './held-pay.ts';

test('an answer that placed nothing keeps the unpaid order, and so its link', () => {
  assert.equal(heldOrderStands(429, undefined), true);
  assert.equal(heldOrderStands(429, 'device_order_open'), true);
  assert.equal(heldOrderStands(422, 'out_of_stock'), true);
  assert.equal(heldOrderStands(422, undefined), true);
});

test('where the order may have been given up, the link stays away', () => {
  assert.equal(heldOrderStands(422, 'payment_init_failed'), false);
  assert.equal(heldOrderStands(409, 'order_in_progress'), false);
  assert.equal(heldOrderStands(500, 'order_failed'), false);
  assert.equal(heldOrderStands(502, null), false);
});
