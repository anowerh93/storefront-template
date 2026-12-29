/**
 * May a payment link the shopper stepped back from be offered again after the
 * order API refused a request?
 *
 * Both order forms drop the link before every request (see HeldPay): the API
 * may give its unpaid order up for the one it is asked to place. These answers
 * say that it did not:
 *  - 429 — the rate limit or the shop's own guard, before anything is written;
 *  - 422 — the cart, the method or the offer was refused; one that comes out
 *    of placing the order rolls the give-up back with it. Except
 *    'payment_init_failed': the new order had been placed by then.
 * Everything else (a 409 other than 'payment_unresolved', which the forms
 * handle themselves, a 5xx, no answer at all) leaves it unknown: stay without
 * the link rather than send money to a cancelled order.
 */
export function heldOrderStands(status: number, code: string | null | undefined): boolean {
  return status === 429 || (status === 422 && code !== 'payment_init_failed');
}
