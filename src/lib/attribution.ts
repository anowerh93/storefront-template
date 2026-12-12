/**
 * Where a shopper came from — the ONE place that reads and keeps it (myapp
 * App\Support\AttributionInput + OrderOrigin, the orders "Origin" column).
 * The server classifies ("Ad: Facebook", "Organic: Google", "Direct", …);
 * this file only reports what the visit looked like.
 *
 *  - captureVisit() runs on every page view (layouts/Base.astro). The FIRST
 *    page view of a visit reads the utm_* params, the click id's KIND
 *    (fbclid / gclid / ttclid), the referrer's host (another site's only) and
 *    the landing path. A visit ends after VISIT_IDLE_MS without a page view;
 *    a page that arrives with a campaign tag or a click id starts a new one.
 *  - "last" = this visit, "first" = the first visit we saw, kept
 *    FIRST_TOUCH_MS. Both in localStorage; every read and write is wrapped —
 *    blocked storage means this page's own view is all we know.
 *  - attributionFor(entry) is what the order POST (checkout + funnel form)
 *    and the abandoned-cart beacon carry. It ALWAYS has `entry` and
 *    `ref_host` ("" = no referrer, or our own host): the server reads an
 *    order as "Direct" only when one of its attribution keys arrives, and as
 *    "Unknown" otherwise.
 *
 * Privacy: never a full URL and never a query string. The landing page is its
 * path only (an offer link's as "/offer": its token is a secret), the
 * referrer its host only, a click id its kind only. The one exception is
 * Meta's `fbc` (fb.1.{ms}.{fbclid}), built the way Meta documents for its
 * Conversions API and kept with this visit only — the server keeps it for
 * the Purchase event alone. `fbp` is only ever Meta's own `_fbp` cookie,
 * never made up here. Nothing about the shopper (name, phone, address) is
 * read or kept.
 *
 * No DOM or framework imports: the pure functions are unit-tested under
 * node (attribution.test.ts).
 */

export type Entry = 'shop' | 'landing' | 'offer';
export type ClickType = 'fbclid' | 'gclid' | 'ttclid';

/** The server's limits (AttributionInput::UTM_MAX, CONTENT_MAX, HOST_MAX, PATH_MAX). */
export const LIMITS = {
  utm_source: 80,
  utm_medium: 80,
  utm_campaign: 120,
  utm_content: 120,
  host: 100,
  path: 200,
} as const;

/** AttributionInput::CLICK_TYPES — the server drops any other kind. Order matters: the first present wins. */
export const CLICK_TYPES: readonly ClickType[] = ['fbclid', 'gclid', 'ttclid'];

export const VISIT_IDLE_MS = 30 * 60 * 1000;
export const FIRST_TOUCH_MS = 90 * 24 * 60 * 60 * 1000;

export const STORAGE_FIRST = 'replybd:attr:first';
export const STORAGE_LAST = 'replybd:attr:last';

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'] as const;

/** Meta's cookie shape — the server's own check (AttributionInput::BROWSER_ID_PATTERN). */
const BROWSER_ID = /^fb\.\d\.\d{10,16}\.[A-Za-z0-9_\-.]{1,240}$/;
/** An fbclid that fits that shape once built into fbc. */
const FBCLID = /^[A-Za-z0-9_\-.]{1,240}$/;
/** What the server strips: control characters, direction marks, BOM (ZWJ / ZWNJ stay, for Bangla). */
const UNSAFE = /[\u0000-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩﻿]/g;
const HOSTNAME = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;
const WHITESPACE = /\s/;
const LEADING_WWW = /^www\./;
const TRAILING_DOTS = /\.+$/;
const LEADING_SLASHES = /^\/{2,}/;

/** One visit, as reported. `at` = when it began (ms). */
export type Touch = {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  /** "" = no referrer, or one of our own pages. */
  ref_host: string;
  landing_path?: string;
  click_type?: ClickType;
  /** Meta's fbc for this visit's fbclid (last touch only). */
  fbc?: string;
  at: number;
};

export type LastTouch = Touch & { seen: number };

export type AttributionState = { first: Touch | null; last: LastTouch | null };

/** What the order and cart endpoints read (AttributionInput::FIELDS, plus utm_*). */
export type AttributionFields = {
  entry: Entry;
  ref_host: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  landing_path?: string;
  click_type?: ClickType;
  first_utm_source?: string;
  first_utm_medium?: string;
  first_utm_campaign?: string;
  first_ref_host?: string;
  first_click_type?: ClickType;
  first_landing_path?: string;
  fbc?: string;
  fbp?: string;
};

/** One line of text: no control or direction marks, trimmed, cut by characters (never mid-letter). */
export function cut(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.replace(UNSAFE, '').trim();
  if (clean === '') return undefined;
  const chars = Array.from(clean);
  return chars.length > max ? chars.slice(0, max).join('').trim() || undefined : clean;
}

/** A hostname as the server accepts it (AttributionInput::host), or undefined. */
export function cleanHost(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const host = value.trim().toLowerCase().replace(TRAILING_DOTS, '');
  return host.length > 0 && host.length <= LIMITS.host && HOSTNAME.test(host) ? host : undefined;
}

function bareHost(host: string): string {
  return host.toLowerCase().replace(TRAILING_DOTS, '').replace(LEADING_WWW, '');
}

/**
 * The referrer's host when it is another site, else "". Our own host (with or
 * without "www.") is no referrer; the server also drops the shop's other
 * hosts and the payment gateways'.
 */
export function referrerHost(referrer: unknown, ownHost: string): string {
  if (typeof referrer !== 'string' || referrer === '') return '';
  let url: URL;
  try {
    url = new URL(referrer);
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'android-app:') return '';
  const host = cleanHost(url.hostname);
  if (!host) return '';
  return ownHost && bareHost(host) === bareHost(ownHost) ? '' : host;
}

/** Percent-decoded while it changes and decodes, at most three times — as the server does ("%256F" too). */
function decodePath(path: string): string {
  let value = path;
  for (let i = 0; i < 3 && value.includes('%'); i++) {
    let next: string;
    try {
      next = decodeURIComponent(value);
    } catch {
      break;
    }
    if (next === value) break;
    value = next;
  }
  return value;
}

function beforeQuery(path: string): string {
  return path.split('?')[0].split('#')[0];
}

/** A private offer link's page (ProductOfferLinks::PATH), with or without its token. */
function isOfferPath(path: string): boolean {
  const p = path.toLowerCase();
  return p === '/offer' || p.startsWith('/offer/');
}

/** The landing page as a path only, decoded, an offer link's as "/offer", cut to the server's limit. */
export function landingPath(pathname: unknown): string | undefined {
  if (typeof pathname !== 'string' || !pathname.startsWith('/')) return undefined;
  // A pathname never carries a query, but a stray "?" / "#" (an encoded one
  // too, once decoded) must never go out.
  let path = beforeQuery(pathname);
  const decoded = beforeQuery(decodePath(path));
  if (isOfferPath(path) || isOfferPath(decoded)) return '/offer';
  // Whitespace would fail the server's check once decoded: keep it encoded.
  path = WHITESPACE.test(decoded) ? path : decoded;
  // "//x" would read as a host to the server: one leading slash.
  path = path.replace(UNSAFE, '').replace(LEADING_SLASHES, '/');
  return path.startsWith('/') ? cut(path, LIMITS.path) : undefined;
}

/** Meta's fbc for a click (fb.1.{creation ms}.{fbclid}), or undefined when it would not pass the server's check. */
export function fbcFromClick(fbclid: unknown, clickMs: number): string | undefined {
  if (typeof fbclid !== 'string' || !FBCLID.test(fbclid) || !Number.isFinite(clickMs) || clickMs <= 0) return undefined;
  const fbc = `fb.1.${Math.floor(clickMs)}.${fbclid}`;
  return browserId(fbc);
}

/** An fbc / fbp that passes the server's check, or undefined. */
export function browserId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  return v.length <= 255 && BROWSER_ID.test(v) ? v : undefined;
}

/** One cookie's value from a `document.cookie` string, or undefined. */
export function readCookie(cookies: unknown, name: string): string | undefined {
  if (typeof cookies !== 'string' || cookies === '') return undefined;
  for (const part of cookies.split(';')) {
    const at = part.indexOf('=');
    if (at < 0 || part.slice(0, at).trim() !== name) continue;
    const raw = part.slice(at + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return undefined;
}

/** What this page view says about the visit: its URL's tags, its referrer, its path. */
export function touchFromPage(page: { href: string; referrer: string; now: number }): Touch {
  let url: URL | null = null;
  try {
    url = new URL(page.href);
  } catch {
    url = null;
  }
  const touch: Touch = { ref_host: referrerHost(page.referrer, url?.hostname ?? ''), at: page.now };
  if (!url) return touch;
  const q = url.searchParams;
  for (const key of UTM_KEYS) {
    const value = cut(q.get(key), LIMITS[key]);
    if (value !== undefined) touch[key] = value;
  }
  const click = CLICK_TYPES.find((type) => (q.get(type) ?? '').trim() !== '');
  if (click) touch.click_type = click;
  const fbc = fbcFromClick((q.get('fbclid') ?? '').trim(), page.now);
  if (fbc) touch.fbc = fbc;
  const path = landingPath(url.pathname);
  if (path !== undefined) touch.landing_path = path;
  return touch;
}

/** A page that arrived from a campaign: a utm_* tag or a click id. */
export function hasCampaign(touch: Touch): boolean {
  return UTM_KEYS.some((key) => touch[key] !== undefined) || touch.click_type !== undefined;
}

/** The fbclid inside an fbc (fb.1.{ms}.{fbclid} — the id may hold dots). */
function clickIdOf(fbc: string | undefined): string | undefined {
  return fbc === undefined ? undefined : fbc.split('.').slice(3).join('.');
}

function sameCampaign(a: Touch, b: Touch): boolean {
  return UTM_KEYS.every((key) => a[key] === b[key]) && a.click_type === b.click_type && clickIdOf(a.fbc) === clickIdOf(b.fbc);
}

/**
 * The state after a page view. A new visit starts when there is none, when
 * the last one went quiet for VISIT_IDLE_MS, or when this page arrived with
 * a campaign tag / click id of its own (a reload of the same ad link keeps
 * the visit). The first touch is kept FIRST_TOUCH_MS, then replaced by the
 * current visit.
 */
export function nextState(prev: AttributionState, page: Touch, now: number): AttributionState {
  const prevLast = prev.last;
  const keep = prevLast !== null
    && now >= prevLast.at
    && now - prevLast.seen <= VISIT_IDLE_MS
    && (!hasCampaign(page) || sameCampaign(prevLast, page));
  const last: LastTouch = keep ? { ...prevLast, seen: now } : { ...page, at: now, seen: now };

  const prevFirst = prev.first;
  if (prevFirst !== null && now >= prevFirst.at && now - prevFirst.at <= FIRST_TOUCH_MS) {
    return { first: prevFirst, last };
  }
  // The first touch is this visit, without the visit-only fbc.
  const { seen: _seen, fbc: _fbc, ...visit } = last;
  return { first: visit, last };
}

/** A stored touch read back with every field checked again (storage can hold anything). */
export function parseTouch(raw: unknown): Touch | null {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (typeof d.at !== 'number' || !Number.isFinite(d.at) || d.at <= 0) return null;
  const touch: Touch = { ref_host: cleanHost(d.ref_host) ?? '', at: d.at };
  for (const key of UTM_KEYS) {
    const value = cut(d[key], LIMITS[key]);
    if (value !== undefined) touch[key] = value;
  }
  if (typeof d.click_type === 'string' && (CLICK_TYPES as readonly string[]).includes(d.click_type)) {
    touch.click_type = d.click_type as ClickType;
  }
  const path = landingPath(d.landing_path);
  if (path !== undefined) touch.landing_path = path;
  const fbc = browserId(d.fbc);
  if (fbc) touch.fbc = fbc;
  return touch;
}

export function parseLast(raw: unknown): LastTouch | null {
  const touch = parseTouch(raw);
  if (!touch) return null;
  let seen = touch.at;
  try {
    const d = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>;
    if (typeof d.seen === 'number' && Number.isFinite(d.seen) && d.seen >= touch.at) seen = d.seen;
  } catch {
    /* parseTouch already read it */
  }
  return { ...touch, seen };
}

/**
 * The fields an order / cart request carries. `entry` and `ref_host` are
 * ALWAYS there (the server's "the storefront reported this visit"); the rest
 * only when known. fbc: Meta's `_fbc` cookie, else this visit's click. fbp:
 * Meta's `_fbp` cookie, or nothing.
 */
export function payloadFrom(
  state: AttributionState,
  entry: Entry,
  cookies: { fbc?: string; fbp?: string } = {},
): AttributionFields {
  const last = state.last;
  const out: AttributionFields = { entry, ref_host: last?.ref_host ?? '' };
  if (last) {
    for (const key of UTM_KEYS) {
      if (last[key] !== undefined) out[key] = last[key];
    }
    if (last.landing_path !== undefined) out.landing_path = last.landing_path;
    if (last.click_type !== undefined) out.click_type = last.click_type;
  }
  const first = state.first;
  if (first) {
    if (first.utm_source !== undefined) out.first_utm_source = first.utm_source;
    if (first.utm_medium !== undefined) out.first_utm_medium = first.utm_medium;
    if (first.utm_campaign !== undefined) out.first_utm_campaign = first.utm_campaign;
    if (first.ref_host !== '') out.first_ref_host = first.ref_host;
    if (first.click_type !== undefined) out.first_click_type = first.click_type;
    if (first.landing_path !== undefined) out.first_landing_path = first.landing_path;
  }
  const fbc = browserId(cookies.fbc) ?? browserId(last?.fbc);
  if (fbc) out.fbc = fbc;
  const fbp = browserId(cookies.fbp);
  if (fbp) out.fbp = fbp;
  return out;
}

// ── Browser side ──────────────────────────────────────────────

/** This page's state: also all there is when storage is blocked. */
let pageState: AttributionState | null = null;

function load(): AttributionState {
  let first: Touch | null = null;
  let last: LastTouch | null = null;
  try {
    first = parseTouch(localStorage.getItem(STORAGE_FIRST));
  } catch {
    /* storage blocked */
  }
  try {
    last = parseLast(localStorage.getItem(STORAGE_LAST));
  } catch {
    /* storage blocked */
  }
  return { first, last };
}

function save(state: AttributionState): void {
  try {
    if (state.first) localStorage.setItem(STORAGE_FIRST, JSON.stringify(state.first));
  } catch {
    /* storage blocked or full */
  }
  try {
    if (state.last) localStorage.setItem(STORAGE_LAST, JSON.stringify(state.last));
  } catch {
    /* storage blocked or full */
  }
}

/** Record this page view (once per page). Never throws. */
export function captureVisit(now: number = Date.now()): void {
  if (typeof window === 'undefined' || pageState !== null) return;
  try {
    const page = touchFromPage({ href: location.href, referrer: document.referrer, now });
    pageState = nextState(load(), page, now);
    save(pageState);
  } catch {
    pageState = { first: null, last: null };
  }
}

/**
 * What the order POST and the cart beacon send for this visit. `entry`:
 * shop (the storefront's checkout), landing (a funnel page, /f/… or /{slug}),
 * offer (a private offer link). Never throws.
 */
export function attributionFor(entry: Entry): AttributionFields {
  if (typeof window === 'undefined') return { entry, ref_host: '' };
  try {
    captureVisit();
    let cookies = '';
    try {
      cookies = document.cookie;
    } catch {
      /* cookies blocked */
    }
    return payloadFrom(pageState ?? { first: null, last: null }, entry, {
      fbc: readCookie(cookies, '_fbc'),
      fbp: readCookie(cookies, '_fbp'),
    });
  } catch {
    return { entry, ref_host: '' };
  }
}
