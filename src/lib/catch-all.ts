/**
 * Any path no page of the template answers (src/pages/[...path].astro): an
 * old-platform URL (/product/{id}/{slug}, /product-category/{id}/{slug}, an
 * old image at /public/media/x.jpg) or a page that is gone. The shop's
 * redirect table is asked (the API's /resolve, which also logs the miss into
 * the shop's 404 list on Website → SEO); a row answers a 301 (or its own
 * 302), the API's "no redirect" is a real 404. The lookup is marked
 * `via=catch_all`: the API counts it in buckets of its own, so a scan of one
 * shop never starves the lookups of a renamed product, category or post.
 *
 * A lookup that did not happen (throttled, the API down or slow, an answer
 * that is not the API's) is a 503 with Retry-After, never a 404: a 404 tells
 * Google the old URL is gone, and it drops it with the ranking its 301 would
 * have carried. The [slug] pages' fallback (products, categories, blog) asks
 * through the same lookupOutcome() and answerMiss().
 *
 * Kept out of the .astro frontmatter: the live builder's Astro compiler
 * (2.13.x) misreads a regex with "/" in a character class there.
 */

/** What a page that found nothing does with the request. */
export type LookupOutcome =
  | { kind: 'redirect'; to: string; status: 301 | 302 }
  | { kind: 'not_found' }
  | { kind: 'unavailable' };

/** What the catch-all page does with a request. */
export type CatchAllOutcome = LookupOutcome;

/**
 * The redirect row, or null when there is none. Anything thrown is read by
 * isDefinitiveMiss(): the API's own 404 is a miss, everything else a failure.
 */
export type Resolver = (path: string) => Promise<{ to: string; status: number } | null>;

/** How long a lookup may take before the page answers 503 instead. */
export const LOOKUP_TIMEOUT_MS = 4000;

/** Retry-After of that 503, in seconds. */
export const RETRY_AFTER_SECONDS = 300;

/**
 * The API's definitive "no" for /resolve: its 404 envelope with no row for
 * the path (`no_redirect`) or no such shop (`storefront_not_found`). A 404
 * without that envelope (a proxy's, another host's), a 429, a 5xx, a network
 * error or a timeout is a lookup that did not happen.
 */
const DEFINITIVE_MISS_CODES = new Set(['no_redirect', 'storefront_not_found']);

export function isDefinitiveMiss(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const { status, code } = err as { status?: unknown; code?: unknown };

  return status === 404 && typeof code === 'string' && DEFINITIVE_MISS_CODES.has(code);
}

/**
 * Paths never asked about: a build's own files (a stale /_astro chunk after a
 * deploy), Cloudflare's, and what scanners send to every site — dot files, a
 * CMS's or a server's machinery (WordPress plugins, cgi-bin, Spring's
 * actuator, /api/), scripts, config and dump files, and code or font files
 * (an old theme's /assets/app.js). No redirect row is ever made for them:
 * asked, they would fill the shop's 404 list and spend its catch-all lookups
 * (the API's /resolve, throttled per shop) on noise. They get the 404 page
 * all the same. A page or a picture an old platform served is still asked:
 * /product/{id}/{slug}, /public/media/x.jpg, /wp-content/uploads/…/x.jpg (a
 * WooCommerce shop's photos, which Google Images holds).
 */
const NEVER_ASKED_PREFIXES = ['/_astro/', '/_image', '/cdn-cgi/'];
const NEVER_ASKED_FIRST_SEGMENTS = new Set(['api']);
const NEVER_ASKED_SEGMENTS = new Set([
  'wp-admin', 'wp-includes', 'wp-json', 'xmlrpc', 'cgi-bin', 'actuator', 'phpmyadmin',
]);
const NEVER_ASKED_EXTENSIONS = new Set([
  // scripts
  'php', 'php3', 'php4', 'php5', 'php7', 'phtml', 'asp', 'aspx', 'jsp', 'cgi', 'pl', 'py', 'sh',
  // config, dumps, backups, keys
  'env', 'ini', 'conf', 'cfg', 'config', 'yml', 'yaml', 'json', 'xml', 'txt', 'log', 'sql', 'db', 'sqlite',
  'bak', 'old', 'orig', 'save', 'swp', 'zip', 'tar', 'gz', 'tgz', 'rar', '7z', 'pem', 'key',
  // code and fonts
  'js', 'mjs', 'css', 'map', 'woff', 'woff2', 'ttf', 'otf', 'eot',
]);
/** Under /wp-content/ only an uploaded picture is a URL worth keeping. */
const WP_UPLOAD_IMAGE = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif']);

/** Longest path the API keeps (StorefrontRedirects::normalizePath). */
const MAX_PATH = 191;

/** Deeper than any page an old platform served (a nested WooCommerce category is 4). */
const MAX_SEGMENTS = 8;

export function shouldAsk(pathname: string): boolean {
  if (!pathname.startsWith('/') || pathname.length > MAX_PATH) return false;
  const lower = pathname.toLowerCase();
  if (NEVER_ASKED_PREFIXES.some((prefix) => lower.startsWith(prefix))) return false;

  const segments = lower.split('/').filter(Boolean);
  if (segments.length === 0 || segments.length > MAX_SEGMENTS) return false;
  if (NEVER_ASKED_FIRST_SEGMENTS.has(segments[0])) return false;
  if (segments.some((segment) => segment.startsWith('.') || NEVER_ASKED_SEGMENTS.has(segment))) return false;

  const last = segments[segments.length - 1];
  const dot = last.lastIndexOf('.');
  const extension = dot > 0 ? last.slice(dot + 1) : '';
  if (extension && NEVER_ASKED_EXTENSIONS.has(extension)) return false;

  if (segments.includes('wp-content')) {
    return segments[0] === 'wp-content' && segments[1] === 'uploads' && WP_UPLOAD_IMAGE.has(extension);
  }

  return true;
}

/**
 * A stored target is followed only as a local path: never "//host" or
 * "/\host" (a poisoned to_path must not become an open redirect), and never
 * the path asked for (a loop).
 */
export function localTarget(to: string | undefined | null, pathname: string): string | null {
  if (!to || !to.startsWith('/')) return null;
  const second = to.charAt(1);
  if (second === '/' || second === '\\') return null;
  const bare = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
  if (bare(to.split(/[?#]/)[0]) === bare(pathname)) return null;

  return to;
}

/** The old link's query string (utm_*, fbclid) goes along; "&" when the target has one. */
export function withSearch(to: string, search: string): string {
  const query = search.startsWith('?') ? search.slice(1) : search;
  if (!query) return to;

  return to + (to.includes('?') ? '&' : '?') + query;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('redirect lookup timed out')), ms);
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Ask the redirect table about one path. A row is followed (as a local path
 * only), the API's "no redirect" is not_found, and a lookup that did not
 * happen is unavailable — never an error page: the API being down must not
 * turn every old link into a 500.
 */
export async function lookupOutcome(
  pathname: string,
  search: string,
  resolve: Resolver,
  timeoutMs: number = LOOKUP_TIMEOUT_MS,
): Promise<LookupOutcome> {
  let found: { to: string; status: number } | null;
  try {
    found = await withTimeout(resolve(pathname), timeoutMs);
  } catch (err) {
    return isDefinitiveMiss(err) ? { kind: 'not_found' } : { kind: 'unavailable' };
  }

  const to = localTarget(found?.to, pathname);
  if (!to) return { kind: 'not_found' };

  return { kind: 'redirect', to: withSearch(to, search), status: found?.status === 302 ? 302 : 301 };
}

/** Decide a request to the catch-all: a path it never asks about is a plain 404. */
export async function catchAllOutcome(
  pathname: string,
  search: string,
  resolve: Resolver,
  timeoutMs: number = LOOKUP_TIMEOUT_MS,
): Promise<CatchAllOutcome> {
  if (!shouldAsk(pathname)) return { kind: 'not_found' };

  return lookupOutcome(pathname, search, resolve, timeoutMs);
}

/**
 * The status and headers of a page that found nothing: 503, Retry-After and
 * no-store when the lookup did not happen (no cache may keep it), else a real
 * 404 as before.
 */
export function missResponse(outcome: { kind: string }): { status: 404 | 503; headers: Record<string, string> } {
  if (outcome.kind === 'unavailable') {
    return { status: 503, headers: { 'Retry-After': String(RETRY_AFTER_SECONDS), 'Cache-Control': 'no-store' } };
  }

  return { status: 404, headers: {} };
}

/** Put missResponse() on a page's response (Astro.response). */
export function answerMiss(response: { status?: number; headers: Headers }, outcome: { kind: string }): void {
  const { status, headers } = missResponse(outcome);
  response.status = status;
  for (const [name, value] of Object.entries(headers)) {
    response.headers.set(name, value);
  }
}
