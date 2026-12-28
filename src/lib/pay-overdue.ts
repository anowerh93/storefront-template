/**
 * An online order still waiting for its payment long after it was placed.
 *
 * "Confirming your payment… this usually takes a few seconds" is right while
 * the shopper is on the way back from the gateway. Opened an hour later it is
 * not: nothing is being confirmed, the payment was most likely never made —
 * and nobody here can know that, so the page says only that it has not come.
 */

/** How long after it was placed an unpaid order still reads "Confirming…". */
export const PAY_OVERDUE_MS = 10 * 60 * 1000;

export const PAY_OVERDUE_TITLE = 'Payment not received yet';

/** Never "you have not been charged": a payment can still be on its way. */
export const PAY_OVERDUE_TEXT =
  'This order is waiting for its payment. If you did pay, it will show here once it is confirmed. Please contact the store with your order number before you pay again.';

export function paymentOverdue(o: {
  awaitingPayment: boolean;
  /** The gateway's ?payment= on this page's address (payReturnHint). */
  hint: string | null;
  /** The order's `placed_at` (ISO 8601); null / unreadable = age unknown. */
  placedAt: string | null | undefined;
  /** Epoch ms. */
  now: number;
}): boolean {
  if (!o.awaitingPayment) return false;
  // The gateway took the money, or may have: only our confirmation is late.
  if (o.hint === 'success' || o.hint === 'pending') return false;
  const placed = o.placedAt ? Date.parse(o.placedAt) : NaN;
  return Number.isFinite(placed) && o.now - placed > PAY_OVERDUE_MS;
}
