import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { handoff, TIMEOUT_MS } from '../../lib/server-events-edge';

/**
 * The shop's own address for its shopping steps (lib/server-events.ts sends
 * them, lib/server-events-edge.ts checks and signs them). reply.bd gives
 * STOREFRONT_EVENTS_KEY to a shop whose steps may go out from the server and
 * to no other: without it nothing is passed on.
 *
 * Always answers 204: the page reads no answer, and whoever else calls learns
 * nothing.
 */
export const prerender = false;

const API_BASE = (import.meta.env.PUBLIC_API_BASE ?? '').replace(/\/$/, '');
const SLUG = import.meta.env.PUBLIC_STOREFRONT_SLUG ?? '';

export const POST: APIRoute = async ({ request }) => {
  try {
    const passed = await handoff(request, getSecret('STOREFRONT_EVENTS_KEY'), Date.now());
    if (passed) {
      await fetch(`${API_BASE}/api/v1/storefronts/${encodeURIComponent(SLUG)}/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Shop-Signature': passed.signature },
        body: passed.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    }
  } catch {
    /* the browser's own event still counts */
  }
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
};
