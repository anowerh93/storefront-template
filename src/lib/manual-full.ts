/**
 * "Pay the full amount by bKash / Nagad / Rocket (manual)" — payment method
 * 'manual_full'. The shopper sends the WHOLE order amount to the shop's own
 * wallet number, then types the proof: the Transaction ID first, or — when
 * they cannot find it — the last 4 digits of the number they paid from. At
 * least one of the two. No screenshot, no upload.
 *
 * What the shopper types is a CLAIM: the shop checks it later. So nothing here
 * ever says "paid" — the thank-you page says MANUAL_CHECK_NOTE.
 *
 * The amount to send is the server's (POST /payment-quote, lib/api
 * getPaymentQuote) and nothing else: this build never works out a figure for
 * this method. The client-side tidying below is for the shopper's eyes and to
 * spare an obvious round trip — the server is the judge of every value.
 *
 * Pure (no React, no DOM), so `npm test` covers it (manual-full.test.ts).
 */
import type { OrderResponse, StorefrontMeta } from './types';

/** The capability a build declares (public/storefront-capabilities.json) so
 *  the API offers it this method. */
export const MANUAL_FULL_CAPABILITY = 'manual_full_payment';

export type ManualFullOffer = NonNullable<StorefrontMeta['manual_full']>;

export type ManualWallet = { key: 'bkash' | 'nagad' | 'rocket'; label: string; number: string };

const WALLETS: readonly { key: ManualWallet['key']; label: string }[] = [
  { key: 'bkash', label: 'bKash' },
  { key: 'nagad', label: 'Nagad' },
  { key: 'rocket', label: 'Rocket' },
];

/**
 * The shop's wallet numbers, one per provider, VERBATIM — never trimmed,
 * reformatted or re-typed (a number is shown exactly as the shop saved it).
 * A provider with no usable string is left out.
 */
export function manualWallets(offer: Pick<ManualFullOffer, 'numbers'> | null | undefined): ManualWallet[] {
  const numbers = offer?.numbers;
  if (!numbers || typeof numbers !== 'object') return [];
  const out: ManualWallet[] = [];
  for (const w of WALLETS) {
    const n = (numbers as Record<string, unknown>)[w.key];
    if (typeof n === 'string' && n.trim() !== '') out.push({ key: w.key, label: w.label, number: n });
  }
  return out;
}

/**
 * The method as this store offers it, or null when it is not on offer:
 * `payment_methods` lists 'manual_full' AND `manual_full` is an object. A
 * payload without either key (an older API) is "not offered". One without a
 * single wallet number to send to is treated the same — the panel would have
 * nowhere to point the shopper.
 */
export function manualFullOffer(
  meta: Pick<StorefrontMeta, 'payment_methods' | 'manual_full'> | null | undefined,
): ManualFullOffer | null {
  if (!meta || !Array.isArray(meta.payment_methods) || !meta.payment_methods.includes('manual_full')) return null;
  const offer = meta.manual_full;
  if (!offer || typeof offer !== 'object') return null;
  if (manualWallets(offer).length === 0) return null;
  return { numbers: offer.numbers, note: typeof offer.note === 'string' && offer.note.trim() !== '' ? offer.note : null };
}

/** Bengali digits (০–৯) → ASCII. */
export function asciiDigits(v: string): string {
  return v.replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09e6));
}

/** The longest Transaction ID worth keeping — wallet IDs run to ~10–12 characters. */
export const TRX_MAX_LENGTH = 40;

/**
 * A typed Transaction ID as it is shown and sent: trimmed, Bengali digits as
 * ASCII, upper case. Nothing else — the server is the judge of the format.
 */
export function normalizeTrx(raw: string | null | undefined): string {
  return asciiDigits(raw ?? '').trim().toUpperCase();
}

/** How many digits (ASCII or Bengali) a typed last-4 carries. */
function digitCount(raw: string): number {
  return (raw.match(/[0-9০-৯]/g) ?? []).length;
}

/**
 * The shopper's claim as the order form reads it. `ready` = at least one of
 * the two is there, so the order button may be pressed. A last-4 needs at
 * least 4 digits (the server keeps the last 4 of a pasted full number, same
 * rule as the COD advance field); one typed but shorter than that is
 * `last4Short` and holds the button — it must not be sent half-typed, nor
 * silently dropped beside a Transaction ID.
 */
export function manualClaim(o: { trx: string; last4: string }): {
  ready: boolean;
  last4Short: boolean;
  payment_trx_id?: string;
  advance_sender_last4?: string;
} {
  const trx = normalizeTrx(o.trx);
  const last4Raw = asciiDigits(o.last4 ?? '').trim();
  const last4Short = last4Raw !== '' && digitCount(last4Raw) < 4;
  const last4Ok = last4Raw !== '' && !last4Short;
  return {
    ready: (trx !== '' || last4Ok) && !last4Short,
    last4Short,
    ...(trx !== '' ? { payment_trx_id: trx } : {}),
    ...(last4Ok ? { advance_sender_last4: last4Raw } : {}),
  };
}

/** Said on the thank-you page and in the panel: the shop checks first. */
export const MANUAL_CHECK_NOTE = 'We will confirm your order after checking the payment.';

/**
 * Is a just-placed order's manual full payment still to be checked by the
 * shop? `flagged` = the order form's ?check=1 (the create answer's
 * payment_check_pending). The order data has the last word: a 'manual_full'
 * order whose recorded wallet money (`advance_paid_amount`) covers its total
 * has been matched — the API's own rule — and gets no "after checking" note.
 * A 'manual_full' order without the flag (a reload, a lost query) still owes
 * the note while that money falls short.
 */
export function manualCheckPending(
  order: Pick<OrderResponse, 'payment_method' | 'advance_paid_amount' | 'total'>,
  flagged: boolean,
): boolean {
  const manual = order.payment_method === 'manual_full';
  const settled =
    manual &&
    typeof order.advance_paid_amount === 'number' &&
    Math.round(order.advance_paid_amount * 100) >= Math.round(order.total * 100);
  return !settled && (flagged || manual);
}

/** The order API's answers about the claim, and where each is said. */
export type ManualClaimError = { field: 'trx' | 'last4' | 'claim'; text: string };

/**
 * Said after the API's own words on a 409 payment_trx_used. It never points
 * to the last-4 field instead: since myapp #524 the same 409 also answers a
 * customer whose EARLIER order holds this Transaction ID and who is placing
 * another cart ("This Transaction ID is already on your earlier order.").
 * Switching to the last 4 digits would let one payment back two orders.
 */
export const TRX_USED_ADVICE = 'Each order needs its own payment and its own Transaction ID.';

export const MANUAL_CLAIM_ERRORS: Record<string, ManualClaimError> = {
  payment_claim_required: {
    field: 'claim',
    text: 'Please enter the Transaction ID, or the last 4 digits of the number you paid from.',
  },
  invalid_payment_trx: {
    field: 'trx',
    text: 'This Transaction ID does not look right. Please check it in your payment SMS or app.',
  },
  invalid_advance_last4: {
    field: 'last4',
    text: 'Please enter the last 4 digits of the number you paid from.',
  },
  payment_trx_used: {
    field: 'trx',
    text: `This Transaction ID was already used for an order. ${TRX_USED_ADVICE}`,
  },
};

/** Longest server message shown as it is; anything longer is not a sentence for a shopper. */
const SERVER_MESSAGE_MAX = 200;

/**
 * The claim error for an order API code, or null for any other answer.
 * `serverMessage` = the API's `error.message`: for payment_trx_used it is
 * shown first (the API words the two cases differently: another order's ID,
 * or the customer's own earlier order), then TRX_USED_ADVICE. Without a
 * usable message (an older backend) the fixed text stands.
 */
export function manualClaimError(code: string | null | undefined, serverMessage?: string | null): ManualClaimError | null {
  const known = (code && Object.prototype.hasOwnProperty.call(MANUAL_CLAIM_ERRORS, code) ? MANUAL_CLAIM_ERRORS[code] : null) ?? null;
  if (!known || code !== 'payment_trx_used') return known;

  const said = typeof serverMessage === 'string' ? serverMessage.trim() : '';
  if (said === '' || said.length > SERVER_MESSAGE_MAX || !said.toLowerCase().includes('transaction id')) return known;

  return { field: known.field, text: `${said} ${TRX_USED_ADVICE}` };
}

/** The 409 the order API gives when the amount the shopper was shown is no longer the order's. */
export const AMOUNT_CHANGED_CODE = 'amount_changed';

/**
 * The line after a 409 amount_changed, around the two figures (already
 * formatted). The shopper may ALREADY have sent the old amount: never ask them
 * to pay again — the order can still be placed and the shop settles the
 * difference. `now` is null while the new amount is not known yet.
 */
export function amountChangedText(o: { now: string | null; sent: string }): string {
  const lead = o.now ? `The price of this order is now ${o.now}.` : 'The price of this order has changed.';
  return `${lead} If you already sent ${o.sent}, you can still place the order — the shop will settle the difference with you. What you typed is kept — just press the order button again.`;
}
