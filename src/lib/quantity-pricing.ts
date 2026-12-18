/**
 * Price by quantity — the template's copy of myapp's quantity-pricing rule.
 *
 * A product may carry a price table and a minimum order (product detail and
 * the funnel's product: `quantity_pricing`; cards and lists never carry it).
 * For n pieces of ONE product — n = every piece of it in the cart, all its
 * variants and sizes together:
 *
 *   n < min_order_qty            → not allowed (below_min)
 *   a tier row for exactly n     → that row's total
 *   n ≥ the from-row's qty       → n × its `each`
 *   otherwise                    → the product's own price × n
 *
 * Variant prices are ignored while a table is set (a row or a from-row): the
 * base is the product's own price. A product with a MINIMUM only (no row, no
 * from-row) keeps today's pricing exactly — variant prices included, unit
 * price × quantity per line — and only enforces the minimum. A product with
 * neither (null / absent) is priced exactly as before.
 *
 * The server decides the order's total either way: every order carries
 * `pricing_version: 2` (lib/api submitOrder), the API applies the table only
 * then, refuses an order below the minimum with 422 `below_minimum_qty`, and
 * the order's own totals are what the shopper is shown after it is placed.
 */

export type QuantityTier = { qty: number; total: number };
export type QuantityFrom = { qty: number; each: number };

export type QuantityPricing = {
  min_order_qty: number | null;
  /** Sorted by qty. */
  tiers: QuantityTier[];
  from: QuantityFrom | null;
};

export type QuantityPrice =
  | { ok: true; total: number }
  | { ok: false; reason: 'below_min'; min: number };

/** What every order this build sends says about its pricing (lib/api). */
export const PRICING_VERSION = 2;

/** The order API's refusal of a product below its minimum. */
export const BELOW_MINIMUM_CODE = 'below_minimum_qty';

const isQty = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;
const isMoney = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Round to the paisa: a sum of products of decimals never drifts on screen. */
const paisa = (v: number): number => Math.round(v * 100) / 100;

/**
 * The API's `quantity_pricing`, read defensively: anything that is not the
 * contract's shape is no table at all (null), a malformed row is left out,
 * and the rows are sorted by qty. A table that says nothing (no minimum, no
 * row, no from-row) is no table either.
 */
export function readQuantityPricing(raw: unknown): QuantityPricing | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { min_order_qty?: unknown; tiers?: unknown; from?: unknown };
  const min = isQty(r.min_order_qty) && r.min_order_qty > 1 ? r.min_order_qty : null;
  const tiers = (Array.isArray(r.tiers) ? r.tiers : [])
    .filter((t): t is QuantityTier => !!t && typeof t === 'object' && isQty((t as QuantityTier).qty) && isMoney((t as QuantityTier).total))
    .map((t) => ({ qty: t.qty, total: t.total }))
    .sort((a, b) => a.qty - b.qty);
  const f = r.from as QuantityFrom | null | undefined;
  const from = f && typeof f === 'object' && isQty(f.qty) && isMoney(f.each) ? { qty: f.qty, each: f.each } : null;
  if (min === null && tiers.length === 0 && from === null) return null;
  return { min_order_qty: min, tiers, from };
}

/** Does this product carry a price table (a row or a from-row)? A minimum
 *  alone is no table: the product keeps its own (and its variants') prices. */
export function hasPriceTable(qp: QuantityPricing | null | undefined): boolean {
  return !!qp && (qp.tiers.length > 0 || qp.from !== null);
}

/**
 * The unit price a line is added at: the product's own price while a price
 * table is set (variant prices are ignored), else the variant's, else the
 * product's — exactly as before.
 */
export function lineUnitPrice(
  qp: QuantityPricing | null | undefined,
  productPrice: number,
  variantPrice: number | null | undefined,
): number {
  return hasPriceTable(qp) ? productPrice : variantPrice ?? productPrice;
}

/** The price of n pieces of one product with this table (see the header). */
export function priceFor(qp: QuantityPricing | null | undefined, basePrice: number, n: number): QuantityPrice {
  if (!qp) return { ok: true, total: basePrice * n };
  const min = qp.min_order_qty;
  if (min != null && n < min) return { ok: false, reason: 'below_min', min };
  // A minimum alone: today's price, exactly.
  if (!hasPriceTable(qp)) return { ok: true, total: basePrice * n };
  const exact = qp.tiers.find((t) => t.qty === n);
  if (exact) return { ok: true, total: exact.total };
  if (qp.from && n >= qp.from.qty) return { ok: true, total: paisa(qp.from.each * n) };
  return { ok: true, total: paisa(basePrice * n) };
}

/** The smallest quantity a picker may show (1 without a minimum). */
export function minimumQty(qp: QuantityPricing | null | undefined): number {
  return qp?.min_order_qty && qp.min_order_qty > 1 ? qp.min_order_qty : 1;
}

/* ── Carts ──────────────────────────────────────────────────────────────── */

/** The part of a cart line this file reads. `unit_price` of a line on a
 *  product with a price table is the product's own price (the base); with a
 *  minimum only it is the line's own (variant) price, as before. */
export type PricedLineInput = {
  product_id: number;
  unit_price: number;
  quantity: number;
  quantity_pricing?: QuantityPricing | null;
};

export type BelowMinimum = { product_id: number; min: number; have: number };

export type PricedCart = {
  /** Each line's total, in the order of the lines given. */
  lineTotals: number[];
  subtotal: number;
  /** Products below their minimum (their lines are priced at base × n). */
  belowMin: BelowMinimum[];
};

/**
 * A cart's line totals and subtotal. A line without a table is priced as it
 * always was (unit price × quantity). The lines of a product with a table are
 * priced together — all its pieces, whatever the variant — and the product's
 * total is spread over its lines in proportion to their pieces, whole paisa,
 * the remainder on its last line, so the lines add up to it exactly. The
 * table is read off the product's first line that carries one. A product with
 * a minimum only keeps its lines' own totals; its pieces are only counted
 * against the minimum.
 */
export function priceCart<L extends PricedLineInput>(lines: L[]): PricedCart {
  const lineTotals = lines.map((l) => l.unit_price * l.quantity);
  const belowMin: BelowMinimum[] = [];
  let spreadAny = false;

  const groups = new Map<number, number[]>();
  lines.forEach((l, i) => {
    if (!l.quantity_pricing) return;
    const g = groups.get(l.product_id);
    if (g) g.push(i);
    else groups.set(l.product_id, [i]);
  });
  // A product line added without a table (an older cart line) beside one
  // with it is the same product: it joins the group.
  lines.forEach((l, i) => {
    const g = groups.get(l.product_id);
    if (g && !g.includes(i)) g.push(i);
  });

  for (const [productId, idx] of groups) {
    idx.sort((a, b) => a - b);
    const first = lines[idx.find((i) => lines[i].quantity_pricing) ?? idx[0]];
    const qp = first.quantity_pricing ?? null;
    const n = idx.reduce((s, i) => s + lines[i].quantity, 0);
    if (!hasPriceTable(qp)) {
      // A minimum only: the lines keep their own totals.
      const min = qp?.min_order_qty;
      if (min != null && n < min) belowMin.push({ product_id: productId, min, have: n });
      continue;
    }
    spreadAny = true;
    const price = priceFor(qp, first.unit_price, n);
    let total: number;
    if (price.ok) {
      total = price.total;
    } else {
      belowMin.push({ product_id: productId, min: price.min, have: n });
      total = paisa(first.unit_price * n);
    }
    spread(total, idx.map((i) => lines[i].quantity)).forEach((t, k) => {
      lineTotals[idx[k]] = t;
    });
  }

  const sum = lineTotals.reduce((s, t) => s + t, 0);
  // Whole paisa once a table spread a total over lines; a cart without one
  // sums exactly as it always did.
  return { lineTotals, subtotal: spreadAny ? paisa(sum) : sum, belowMin };
}

/** `total` over lines of these piece counts: proportional, whole paisa, the
 *  remainder on the last line. */
export function spread(total: number, pieces: number[]): number[] {
  if (pieces.length === 0) return [];
  if (pieces.length === 1) return [total];
  const cents = Math.round(total * 100);
  const n = pieces.reduce((s, p) => s + p, 0);
  const out: number[] = [];
  let given = 0;
  pieces.forEach((p, k) => {
    if (k === pieces.length - 1) {
      out.push((cents - given) / 100);
      return;
    }
    const share = n > 0 ? Math.floor((cents * p) / n) : 0;
    given += share;
    out.push(share / 100);
  });
  return out;
}

/** Pieces of one product in the cart, all its lines together. */
export function piecesOf(lines: { product_id: number; quantity: number }[], productId: number): number {
  return lines.reduce((s, l) => (l.product_id === productId ? s + l.quantity : s), 0);
}

/* ── Words ──────────────────────────────────────────────────────────────── */

export type QpLang = 'bn' | 'en';

/** 2026 → ২০২৬ */
const bn = (s: string): string => s.replace(/[0-9]/g, (c) => '০১২৩৪৫৬৭৮৯'[Number(c)]);

const BENGALI_LETTER = /[ঀ-৿]/;

/**
 * The shop's script for the table's words: Bangla when any of these texts
 * (the product's name, the shop's name) is written in Bengali letters, else
 * English. The template has no language setting of its own.
 */
export function qpLang(...texts: (string | null | undefined)[]): QpLang {
  return texts.some((t) => typeof t === 'string' && BENGALI_LETTER.test(t)) ? 'bn' : 'en';
}

/** A figure as the shop's money: "৳1,200" / "১,২০০ টাকা" (another currency
 *  keeps its symbol). Decimals only when there are any, like formatBDT. */
function money(v: number, lang: QpLang, currency = 'BDT'): string {
  const code = currency.toUpperCase();
  const decimals = Number.isInteger(v) ? 0 : 2;
  const body = v.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  if (lang === 'bn') return code === 'BDT' ? `${bn(body)} টাকা` : `${symbolOf(code)}${bn(body)}`;
  return `${symbolOf(code)}${body}`;
}

const SYMBOLS: Record<string, string> = {
  BDT: '৳', USD: '$', INR: '₹', EUR: '€', GBP: '£', PKR: '₨', NPR: '₨', LKR: 'Rs ',
};
const symbolOf = (code: string): string => SYMBOLS[code] ?? `${code} `;

const pcs = (n: number, lang: QpLang): string => (lang === 'bn' ? `${bn(String(n))} পিস` : `${n} ${n === 1 ? 'pc' : 'pcs'}`);

/**
 * The table in words, or null when it has no row:
 *   bn: "৩ পিস ৩২০ টাকা · ৪ পিস ৪০০ টাকা · ৬+ প্রতি পিস ১০০ টাকা"
 *   en: "3 pcs ৳320 · 4 pcs ৳400 · 6+ ৳100 each"
 */
export function quantityTableText(qp: QuantityPricing | null | undefined, lang: QpLang, currency?: string): string | null {
  if (!qp) return null;
  const parts = qp.tiers.map((t) => `${pcs(t.qty, lang)} ${money(t.total, lang, currency)}`);
  if (qp.from) {
    parts.push(
      lang === 'bn'
        ? `${bn(String(qp.from.qty))}+ প্রতি পিস ${money(qp.from.each, lang, currency)}`
        : `${qp.from.qty}+ ${money(qp.from.each, lang, currency)} each`,
    );
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** "সর্বনিম্ন ৩ পিস" / "Minimum 3 pcs", or null without a minimum. */
export function minimumText(qp: QuantityPricing | null | undefined, lang: QpLang): string | null {
  const min = qp?.min_order_qty;
  if (!min || min <= 1) return null;
  return lang === 'bn' ? `সর্বনিম্ন ${pcs(min, 'bn')}` : `Minimum ${pcs(min, 'en')}`;
}

/** The line that holds a checkout back below a product's minimum. */
export function belowMinimumText(name: string, min: number, have: number, lang: QpLang): string {
  return lang === 'bn'
    ? `"${name}" সর্বনিম্ন ${pcs(min, 'bn')} অর্ডার করতে হবে (এখন ${pcs(have, 'bn')})।`
    : `"${name}" has a minimum order of ${pcs(min, 'en')} (you have ${pcs(have, 'en')}).`;
}
