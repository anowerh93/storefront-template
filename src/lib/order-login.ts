/**
 * The signed-in shopper's login on an order request.
 *
 * Without it the API cannot know whose order it is: only the order that MADE
 * the account was ever in it, and every later one was missing from the
 * shopper's order list. The API decides what the login is worth (it counts
 * only when the phone number typed on the form is the account's own), so the
 * form sends it and says nothing about it.
 *
 * It must never cost an order. A value that is not a login the API could have
 * issued (64 letters and digits) is left out: a header a browser refuses
 * would stop the request itself. An expired one is a guest order over there,
 * never an error, and an order's error never clears it (authFetch does that
 * for the account pages).
 */
const LOGIN_TOKEN = /^[A-Za-z0-9]{64}$/;

/**
 * The headers to add to POST /orders. `funnelsOnly` = a landing-pages-only
 * build: such a shop has no customer accounts, and a login still in the
 * browser is left from the time it had a website.
 */
export function orderLoginHeader(token: string | null | undefined, funnelsOnly: boolean): { Authorization?: string } {
  if (funnelsOnly || typeof token !== 'string' || !LOGIN_TOKEN.test(token)) return {};
  return { Authorization: `Bearer ${token}` };
}
