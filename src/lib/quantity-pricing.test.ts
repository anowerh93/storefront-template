// Run: npm test (node:test + Node's built-in type stripping; no extra deps).
// Made-up product data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  belowMinimumText,
  hasPriceTable,
  lineUnitPrice,
  minimumQty,
  minimumText,
  priceCart,
  priceFor,
  qpLang,
  quantityTableText,
  readQuantityPricing,
  spread,
  type QuantityPricing,
} from './quantity-pricing.ts';

// The owner's example: 3 → 320, 4 → 400, 5 → 500, from 6: 100 each, min 3, base 100.
const table: QuantityPricing = {
  min_order_qty: 3,
  tiers: [
    { qty: 3, total: 320 },
    { qty: 4, total: 400 },
    { qty: 5, total: 500 },
  ],
  from: { qty: 6, each: 100 },
};

const total = (n: number, qp: QuantityPricing | null = table, base = 100) => {
  const r = priceFor(qp, base, n);
  return r.ok ? r.total : r;
};

test('priceFor: the exact rows', () => {
  assert.equal(total(3), 320);
  assert.equal(total(4), 400);
  assert.equal(total(5), 500);
});

test('priceFor: from the from-row on, n × each', () => {
  assert.equal(total(6), 600);
  assert.equal(total(9), 900);
});

test('priceFor: below the minimum is not allowed', () => {
  assert.deepEqual(priceFor(table, 100, 2), { ok: false, reason: 'below_min', min: 3 });
  assert.deepEqual(priceFor(table, 100, 1), { ok: false, reason: 'below_min', min: 3 });
});

test('priceFor: no table = base × n, exactly as before', () => {
  assert.equal(total(1, null), 100);
  assert.equal(total(7, null), 700);
  assert.equal(total(3, null, 99.5), 298.5);
  assert.deepEqual(priceFor(undefined, 250, 2), { ok: true, total: 500 });
});

test('priceFor: past the last row with no from-row = base × n', () => {
  const noFrom: QuantityPricing = { min_order_qty: null, tiers: [{ qty: 2, total: 190 }, { qty: 3, total: 270 }], from: null };
  assert.equal(total(1, noFrom), 100);
  assert.equal(total(2, noFrom), 190);
  assert.equal(total(3, noFrom), 270);
  assert.equal(total(4, noFrom), 400);
  assert.equal(total(10, noFrom), 1000);
});

test('priceFor: between rows below the from-row = base × n', () => {
  const gap: QuantityPricing = { min_order_qty: null, tiers: [{ qty: 3, total: 280 }], from: { qty: 10, each: 90 } };
  assert.equal(total(4, gap), 400);
  assert.equal(total(10, gap), 900);
});

test('priceFor: decimals do not drift', () => {
  const d: QuantityPricing = { min_order_qty: null, tiers: [], from: { qty: 3, each: 33.3 } };
  assert.equal(total(3, d), 99.9);
  assert.equal(total(7, d, 0.1), 233.1);
  assert.equal(total(2, d, 0.1), 0.2);
});

test('readQuantityPricing: the contract shape, sorted; anything else is no table', () => {
  assert.equal(readQuantityPricing(null), null);
  assert.equal(readQuantityPricing(undefined), null);
  assert.equal(readQuantityPricing('x'), null);
  assert.equal(readQuantityPricing({ min_order_qty: null, tiers: [], from: null }), null);
  assert.deepEqual(
    readQuantityPricing({ min_order_qty: 3, tiers: [{ qty: 5, total: 500 }, { qty: 3, total: 320 }, { qty: 'x', total: 1 }], from: { qty: 6, each: 100 } }),
    { min_order_qty: 3, tiers: [{ qty: 3, total: 320 }, { qty: 5, total: 500 }], from: { qty: 6, each: 100 } },
  );
  assert.deepEqual(readQuantityPricing({ min_order_qty: 2, tiers: [], from: null }), { min_order_qty: 2, tiers: [], from: null });
  assert.deepEqual(readQuantityPricing({ min_order_qty: 1, tiers: [{ qty: 2, total: 150 }], from: { qty: 0, each: 5 } }), {
    min_order_qty: null,
    tiers: [{ qty: 2, total: 150 }],
    from: null,
  });
});

test('minimumQty: the picker starts at the minimum', () => {
  assert.equal(minimumQty(table), 3);
  assert.equal(minimumQty(null), 1);
  assert.equal(minimumQty({ min_order_qty: null, tiers: [], from: { qty: 2, each: 1 } }), 1);
});

test('spread: proportional, whole paisa, remainder on the last line', () => {
  assert.deepEqual(spread(320, [3]), [320]);
  assert.deepEqual(spread(320, [1, 2]), [106.66, 213.34]);
  assert.deepEqual(spread(400, [2, 2]), [200, 200]);
  assert.deepEqual(spread(100, [1, 1, 1]), [33.33, 33.33, 33.34]);
  const s = spread(1234.56, [2, 5, 1]);
  assert.equal(Math.round(s.reduce((a, b) => a + b, 0) * 100), 123456);
  assert.deepEqual(spread(5, []), []);
});

test('priceCart: lines without a table are priced as before', () => {
  const lines = [
    { product_id: 1, unit_price: 150, quantity: 2 },
    { product_id: 2, unit_price: 99.5, quantity: 3 },
  ];
  const r = priceCart(lines);
  assert.deepEqual(r.lineTotals, [300, 298.5]);
  assert.equal(r.subtotal, 598.5);
  assert.deepEqual(r.belowMin, []);
});

test('priceCart: a product with a table is priced on all its pieces together', () => {
  const lines = [
    { product_id: 7, unit_price: 100, quantity: 1, quantity_pricing: table }, // red
    { product_id: 9, unit_price: 50, quantity: 2 },
    { product_id: 7, unit_price: 100, quantity: 2, quantity_pricing: table }, // blue
  ];
  const r = priceCart(lines);
  // 3 pieces of #7 → 320, spread 1:2 → 106.66 + 213.34.
  assert.deepEqual(r.lineTotals, [106.66, 100, 213.34]);
  assert.equal(r.subtotal, 420);
  assert.deepEqual(r.belowMin, []);
});

test('priceCart: below the minimum is reported (and priced at base × n)', () => {
  const r = priceCart([{ product_id: 7, unit_price: 100, quantity: 2, quantity_pricing: table }]);
  assert.deepEqual(r.belowMin, [{ product_id: 7, min: 3, have: 2 }]);
  assert.deepEqual(r.lineTotals, [200]);
});

test('priceCart: an older line of the same product joins its group', () => {
  const r = priceCart([
    { product_id: 7, unit_price: 120, quantity: 2 },
    { product_id: 7, unit_price: 100, quantity: 4, quantity_pricing: table },
  ]);
  // 6 pieces → 600 (from-row), spread 2:4.
  assert.deepEqual(r.lineTotals, [200, 400]);
  assert.equal(r.subtotal, 600);
});

test('qpLang: Bangla when the shop writes in Bengali letters', () => {
  assert.equal(qpLang('Premium Panjabi'), 'en');
  assert.equal(qpLang('প্রিমিয়াম পাঞ্জাবি'), 'bn');
  assert.equal(qpLang('Panjabi', 'জামজাম শপ'), 'bn');
  assert.equal(qpLang(null, undefined, ''), 'en');
});

test('quantityTableText: Bangla and English', () => {
  assert.equal(quantityTableText(table, 'bn'), '৩ পিস ৩২০ টাকা · ৪ পিস ৪০০ টাকা · ৫ পিস ৫০০ টাকা · ৬+ প্রতি পিস ১০০ টাকা');
  assert.equal(quantityTableText(table, 'en'), '3 pcs ৳320 · 4 pcs ৳400 · 5 pcs ৳500 · 6+ ৳100 each');
  assert.equal(
    quantityTableText({ min_order_qty: null, tiers: [{ qty: 1, total: 1250 }], from: { qty: 10, each: 99.5 } }, 'en'),
    '1 pc ৳1,250 · 10+ ৳99.50 each',
  );
  assert.equal(
    quantityTableText({ min_order_qty: null, tiers: [{ qty: 12, total: 12000 }], from: null }, 'bn'),
    '১২ পিস ১২,০০০ টাকা',
  );
  assert.equal(quantityTableText({ min_order_qty: 2, tiers: [], from: null }, 'en'), null);
  assert.equal(quantityTableText(null, 'en'), null);
  assert.equal(quantityTableText({ min_order_qty: null, tiers: [{ qty: 2, total: 10 }], from: null }, 'en', 'USD'), '2 pcs $10');
});

test('minimumText and belowMinimumText', () => {
  assert.equal(minimumText(table, 'bn'), 'সর্বনিম্ন ৩ পিস');
  assert.equal(minimumText(table, 'en'), 'Minimum 3 pcs');
  assert.equal(minimumText({ min_order_qty: null, tiers: [{ qty: 2, total: 1 }], from: null }, 'en'), null);
  assert.equal(minimumText(null, 'bn'), null);
  assert.equal(belowMinimumText('Mug', 3, 2, 'en'), '"Mug" has a minimum order of 3 pcs (you have 2 pcs).');
  assert.equal(belowMinimumText('মগ', 3, 1, 'bn'), '"মগ" সর্বনিম্ন ৩ পিস অর্ডার করতে হবে (এখন ১ পিস)।');
});

// ── A minimum without a table: today's pricing, only the minimum enforced ──

const minOnly: QuantityPricing = { min_order_qty: 3, tiers: [], from: null };

test('min only: today\'s price (variant price kept), below the minimum refused', () => {
  assert.equal(hasPriceTable(minOnly), false);
  assert.equal(hasPriceTable(table), true);
  assert.equal(hasPriceTable({ min_order_qty: null, tiers: [], from: { qty: 2, each: 5 } }), true);
  assert.equal(hasPriceTable(null), false);
  // The line is added at its variant's price, 110 (product 100).
  assert.equal(lineUnitPrice(minOnly, 100, 110), 110);
  assert.equal(lineUnitPrice(null, 100, 110), 110);
  assert.equal(lineUnitPrice(minOnly, 100, null), 100);
  assert.deepEqual(priceFor(minOnly, 110, 3), { ok: true, total: 330 });
  assert.deepEqual(priceFor(minOnly, 99.9, 3), { ok: true, total: 99.9 * 3 });
  assert.deepEqual(priceFor(minOnly, 110, 2), { ok: false, reason: 'below_min', min: 3 });
  assert.equal(minimumQty(minOnly), 3);
  assert.equal(quantityTableText(minOnly, 'en'), null);
  assert.equal(minimumText(minOnly, 'en'), 'Minimum 3 pcs');
  assert.equal(minimumText(minOnly, 'bn'), 'সর্বনিম্ন ৩ পিস');
});

test('min only in a cart: lines keep their own (variant) totals; pieces counted together', () => {
  const ok = priceCart([
    { product_id: 7, unit_price: 110, quantity: 3, quantity_pricing: minOnly },
  ]);
  assert.deepEqual(ok.lineTotals, [330]);
  assert.equal(ok.subtotal, 330);
  assert.deepEqual(ok.belowMin, []);

  const two = priceCart([{ product_id: 7, unit_price: 110, quantity: 2, quantity_pricing: minOnly }]);
  assert.deepEqual(two.belowMin, [{ product_id: 7, min: 3, have: 2 }]);
  assert.deepEqual(two.lineTotals, [220]);

  // Red at 110 + Blue at 120: 3 pieces in all meet the minimum, each line its own price.
  const mixed = priceCart([
    { product_id: 7, unit_price: 110, quantity: 1, quantity_pricing: minOnly },
    { product_id: 7, unit_price: 120, quantity: 2, quantity_pricing: minOnly },
  ]);
  assert.deepEqual(mixed.lineTotals, [110, 240]);
  assert.equal(mixed.subtotal, 350);
  assert.deepEqual(mixed.belowMin, []);

  // No paisa rounding is added for a minimum alone: the same float sum as before.
  const plain = priceCart([{ product_id: 1, unit_price: 0.1, quantity: 1 }, { product_id: 7, unit_price: 0.2, quantity: 3, quantity_pricing: minOnly }]);
  assert.equal(plain.subtotal, 0.1 + 0.2 * 3);
});

test('a product with tiers still ignores variant prices', () => {
  assert.equal(lineUnitPrice(table, 100, 110), 100);
  // Added at the base (100), 3 pieces → the row's 320, not 3 × 110.
  const r = priceCart([{ product_id: 7, unit_price: lineUnitPrice(table, 100, 110), quantity: 3, quantity_pricing: table }]);
  assert.deepEqual(r.lineTotals, [320]);
  const fromOnly: QuantityPricing = { min_order_qty: null, tiers: [], from: { qty: 2, each: 90 } };
  assert.equal(lineUnitPrice(fromOnly, 100, 110), 100);
  assert.deepEqual(priceFor(fromOnly, 100, 1), { ok: true, total: 100 });
});
