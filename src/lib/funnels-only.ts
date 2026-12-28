/**
 * "Ad landing pages only" builds (reply.bd plans with funnels and no website).
 *
 * reply.bd builds such a store with PUBLIC_FUNNELS_ONLY=1, and only from a
 * build that declares the `funnels_only` capability
 * (public/storefront-capabilities.json). The API answers that store's
 * funnel, order and order-lookup calls and refuses everything else (402),
 * so this build serves the same set of pages and nothing more:
 *   - the funnel at /{slug}, and the /f/{slug} redirect to it;
 *   - the order page /order/{number} (thank-you, tracking, payment return);
 *   - /api/e, where a page hands on its shopping steps (lib/server-events.ts);
 *   - /api/front, the front page of a domain (lib/landing-domain.ts);
 *   - robots.txt and the icons (/favicon.ico, /icon-{48,96,192,512}.png,
 *     /apple-touch-icon.png);
 *   - "/", as a page with the shop's name and the head it configured
 *     (src/funnels-only/root.astro): Google and Bing verify a domain there.
 *     A shop that picked a landing page for "/" gets a forward to it instead.
 * Every other route answers a plain 404 (src/middleware.ts). The catalogue
 * pages are never prerendered either (astro.config.mjs), so a build makes no
 * catalogue call.
 *
 * A full website build leaves the variable unset, and none of this runs.
 */
export const FUNNELS_ONLY: boolean = import.meta.env.PUBLIC_FUNNELS_ONLY === '1';

/**
 * The route "/" is rewritten to on such a build (src/middleware.ts). It is
 * injected by astro.config.mjs, which spells the same path: keep the two
 * equal.
 */
export const FUNNELS_ONLY_ROOT_ROUTE = '/__landing-root';

/**
 * Astro route patterns (context.routePattern) a landing-pages-only build
 * serves. A static route ("/about", "/cart") wins over "/[slug]" in Astro's
 * routing, so it is matched by its own pattern and refused here.
 */
export const FUNNELS_ONLY_ROUTES: readonly string[] = [
  '/[slug]',
  '/f/[slug]',
  '/order/[number]',
  '/api/e',
  '/api/front',
  '/robots.txt',
  '/favicon.ico',
  '/icon-48.png',
  '/icon-96.png',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
  '/404',
  FUNNELS_ONLY_ROOT_ROUTE,
];

export function funnelsOnlyServes(routePattern: string): boolean {
  return FUNNELS_ONLY_ROUTES.includes(routePattern);
}
