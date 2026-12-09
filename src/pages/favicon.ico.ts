import type { APIRoute } from 'astro';
import { getStorefront } from '../lib/api';
import { FAVICON_SIZE, serveIcon } from '../lib/site-icon';

/**
 * /favicon.ico — browsers and crawlers ask for it whatever the page's
 * <link rel="icon"> says. SSR (like robots.txt) so a new icon works without a
 * redeploy: 200 with the shop's CURRENT 48 px PNG's bytes (the API's
 * `icons`), from this very origin. It was a 302 to the image CDN, whose
 * address changed with every new icon, and Google kept no favicon. See
 * src/lib/site-icon.ts for the fallbacks (never a 5xx).
 */
export const prerender = false;

export const GET: APIRoute = () => serveIcon(FAVICON_SIZE, getStorefront);
