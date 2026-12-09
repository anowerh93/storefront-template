import type { APIRoute } from 'astro';
import { getStorefront } from '../lib/api';
import { serveIcon } from '../lib/site-icon';

/**
 * /icon-512.png — the shop's CURRENT 512 px PNG icon, from its own origin at an
 * address that never changes (Base.astro links it). SSR, so a new icon shows
 * without a redeploy. See src/lib/site-icon.ts for what a failure answers.
 */
export const prerender = false;

export const GET: APIRoute = () => serveIcon(512, getStorefront);
