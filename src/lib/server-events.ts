/**
 * The shopping steps' second copy, for Meta (myapp App\Support\WebsiteEvents).
 *
 * Every step lib/pixel.ts fires (ViewContent, AddToCart, InitiateCheckout,
 * AddPaymentInfo) is also handed to this site's own POST /api/e
 * (src/pages/api/e.ts), under the SAME event id, and from there to the API,
 * which sends it to Meta from the server. Meta keeps one of the two, and a
 * step still counts when the pixel's script is blocked.
 *
 *  - Only while the API says so (`meta.pixel.server`): Base.astro then prints
 *    pixelBoot(…, true), which sets `window.__rbServer`. Without it nothing
 *    here does anything and the pixel is as it always was.
 *  - A step names the products and how many, never a price: the server works
 *    out the value from the shop's own products (WebsiteSteps.php, whose sums
 *    are the ones the callers of lib/pixel.ts show: change them together).
 *  - Purchase and PageView never go this way: the server sends the Purchase
 *    with the order itself.
 *  - Sent in small batches, a second after the first one waits, or when the
 *    page is left. Fire and forget: no answer is read, nothing is tried
 *    again, nothing here can throw into a checkout.
 *  - The visitor's id is random, 64 hex digits (the shape Meta's script sends
 *    on as it is, so browser and server name one visitor alike), in the
 *    first-party cookie `rbd_vid` for VISITOR_DAYS. It is not the fake-order
 *    guard's device id (lib/device). Cookies blocked = no id at all.
 *
 * No framework imports: unit-tested under node (server-events.test.ts).
 */

import { attributionFor, landingPath } from './attribution.ts';

declare global {
  interface Window {
    /** 1 = this shop's steps also go out from the server (Base.astro). */
    __rbServer?: 1;
    /** This visitor's random id, '' when cookies are blocked. */
    __rbVid?: string;
  }
}

export const VISITOR_COOKIE = 'rbd_vid';
export const VISITOR_DAYS = 180;
const VISITOR = /^[0-9a-f]{64}$/;

export const ENDPOINT = '/api/e';
export const FLUSH_MS = 1000;
/** The API takes 20 events a call, 30 lines an event (StorefrontEventController). */
export const BATCH = 10;
const MAX_LINES = 30;

export type StepName = 'ViewContent' | 'AddToCart' | 'InitiateCheckout' | 'AddPaymentInfo';
/** A product, how many, and the row of it that was picked. */
export type StepLine = { id: number; quantity: number; variant?: number | null };
export type StepMore = { zone?: string | null; offer?: string | null };
export type Step = { n: StepName; i: string; at: number; p?: string; c: (number | null)[][]; z?: string; o?: string };

/**
 * The end of Base.astro's pixel snippet: our pixel's id, its init and the page
 * view. `server` off = exactly what it always was. Plain ES5, inline: it runs
 * on old WebViews, before anything else.
 */
export function pixelBoot(pixelId: string, server: boolean): string {
  const id = JSON.stringify(pixelId);
  if (!server) {
    return `window.__rbPixelId=${id};fbq('init',${id});fbq('trackSingle',${id},'PageView');`;
  }
  return `window.__rbPixelId=${id};window.__rbServer=1;window.__rbVid=(function(){try{var m=document.cookie.match(/(?:^|;\\s*)${VISITOR_COOKIE}=([0-9a-f]{64})(?:;|$)/);if(m)return m[1];var b=crypto.getRandomValues(new Uint8Array(32)),s='',i=0;for(;i<32;i++)s+=('0'+b[i].toString(16)).slice(-2);document.cookie='${VISITOR_COOKIE}='+s+'; Max-Age=${VISITOR_DAYS * 86400}; Path=/; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'');return document.cookie.indexOf('${VISITOR_COOKIE}='+s)>-1?s:''}catch(e){return ''}})();window.__rbVid?fbq('init',${id},{external_id:window.__rbVid}):fbq('init',${id});fbq('trackSingle',${id},'PageView');`;
}

export function serverEventsOn(): boolean {
  return typeof window !== 'undefined' && window.__rbServer === 1;
}

/** This visitor's id for the order POST, so the sale names the same visitor. */
export function visitorId(): string | undefined {
  const id = serverEventsOn() ? window.__rbVid : undefined;
  return id && VISITOR.test(id) ? id : undefined;
}

/** The cart's (or the order's) rows as a step names them. */
export function stepLines(lines: { product_id: number; quantity: number; variant_index?: number | null }[]): StepLine[] {
  return lines.map((l) => ({ id: l.product_id, quantity: l.quantity, variant: l.variant_index }));
}

/** One entry per product, in the cart's order: how the server lists them too. */
export function contentsOf(lines: StepLine[]): { id: string; quantity: number }[] {
  const of = new Map<number, number>();
  for (const l of lines) of.set(l.id, (of.get(l.id) ?? 0) + l.quantity);
  return Array.from(of, ([id, quantity]) => ({ id: id.toString(), quantity }));
}

/** The product fields Meta takes with a step or a sale. */
export function contentFields<T extends { id: string }>(contents: T[]): Record<string, unknown> {
  return contents.length === 0
    ? {}
    : { content_type: 'product', content_ids: contents.map((c) => c.id), contents };
}

/** A step as the API reads it. */
export function stepOf(n: StepName, i: string, lines: StepLine[], more: StepMore, at: number, pathname: string): Step {
  return {
    n,
    i,
    at,
    p: landingPath(pathname),
    c: lines.slice(0, MAX_LINES).map((l) => (l.variant == null ? [l.id, l.quantity] : [l.id, l.quantity, l.variant])),
    ...(more.zone ? { z: more.zone } : {}),
    ...(more.offer ? { o: more.offer } : {}),
  };
}

/**
 * The body of POST /api/e. `a` = seconds ago: a phone's own clock may be wrong.
 * fbp / fbc are the ones the order would carry (lib/attribution): the pixel's
 * own cookies, or with the pixel blocked the ad click this visit began with.
 */
export function bodyOf(steps: Step[], now: number, who: { vid?: string; fbp?: string; fbc?: string }): string {
  return JSON.stringify({
    ...who,
    events: steps.map(({ at, ...step }) => ({ ...step, a: Math.max(0, Math.round((now - at) / 1000)) })),
  });
}

let waiting: Step[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let listening = false;

function send(body: string): void {
  // A beacon outlives the page ("Order Now" leaves it at once). Plain text:
  // old Chromes refuse a beacon with a JSON type.
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function' && navigator.sendBeacon(ENDPOINT, body)) {
    return;
  }
  void fetch(ENDPOINT, { method: 'POST', body, keepalive: true }).catch(() => {});
}

export function flush(): void {
  try {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    while (waiting.length > 0) {
      const steps = waiting.slice(0, BATCH);
      waiting = waiting.slice(BATCH);
      const { fbp, fbc } = attributionFor('shop');
      send(bodyOf(steps, Date.now(), { vid: visitorId(), fbp, fbc }));
    }
  } catch {
    waiting = [];
  }
}

/** Hand a step on. Does nothing for a shop without server events. */
export function queueStep(n: StepName, i: string, lines: StepLine[], more: StepMore = {}): void {
  try {
    if (!serverEventsOn() || lines.length === 0) return;
    waiting.push(stepOf(n, i, lines, more, Date.now(), location.pathname));
    if (!listening) {
      listening = true;
      window.addEventListener('pagehide', flush);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flush();
      });
    }
    if (waiting.length >= BATCH) flush();
    else if (timer === null) timer = setTimeout(flush, FLUSH_MS);
  } catch {
    /* tracking must never break the shop */
  }
}
