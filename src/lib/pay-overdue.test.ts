// Run: npm test (node:test + Node's built-in type stripping; no extra deps).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAY_OVERDUE_MS, PAY_OVERDUE_TEXT, PAY_OVERDUE_TITLE, paymentOverdue } from './pay-overdue.ts';

const placedAt = '2026-12-28T10:00:00+06:00';
const at = Date.parse(placedAt);
const base = { awaitingPayment: true, hint: null, placedAt, now: at + PAY_OVERDUE_MS + 1 };

test('an unpaid order reads "confirming" for ten minutes, then "not received yet"', () => {
  assert.equal(PAY_OVERDUE_MS, 600_000);
  assert.equal(paymentOverdue({ ...base, now: at + 5_000 }), false);
  assert.equal(paymentOverdue({ ...base, now: at + PAY_OVERDUE_MS }), false);
  assert.equal(paymentOverdue(base), true);
  assert.equal(paymentOverdue({ ...base, now: at + 13 * 60 * 60 * 1000 }), true);
});

test('never on a return that says the money was, or may have been, taken', () => {
  assert.equal(paymentOverdue({ ...base, hint: 'success' }), false);
  assert.equal(paymentOverdue({ ...base, hint: 'pending' }), false);
  assert.equal(paymentOverdue({ ...base, hint: 'fail' }), true);
  assert.equal(paymentOverdue({ ...base, hint: 'cancel' }), true);
});

test('only for an order that awaits its payment', () => {
  assert.equal(paymentOverdue({ ...base, awaitingPayment: false }), false);
});

test('an age nobody can tell, or a phone whose clock is behind, stays as it was', () => {
  assert.equal(paymentOverdue({ ...base, placedAt: null }), false);
  assert.equal(paymentOverdue({ ...base, placedAt: undefined }), false);
  assert.equal(paymentOverdue({ ...base, placedAt: 'yesterday' }), false);
  assert.equal(paymentOverdue({ ...base, now: at - 60_000 }), false);
});

test('it never says that nothing was charged', () => {
  assert.doesNotMatch(`${PAY_OVERDUE_TITLE} ${PAY_OVERDUE_TEXT}`, /charged/i);
});
