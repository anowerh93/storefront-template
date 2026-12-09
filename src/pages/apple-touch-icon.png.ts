import type { APIRoute } from 'astro';
import { getStorefront } from '../lib/api';
import { serveTouchIcon } from '../lib/site-icon';

/**
 * /apple-touch-icon.png — the shop's CURRENT 180 px Apple touch icon (the
 * API's `touch_icon_url`), from its own origin at an address that never
 * changes. Base.astro links it, and iOS asks for this path on its own. 404
 * for a shop with no PNG set. See src/lib/site-icon.ts.
 */
export const prerender = false;

export const GET: APIRoute = () => serveTouchIcon(getStorefront);
