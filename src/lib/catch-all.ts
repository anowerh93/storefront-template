/**
 * Any path no page of the template answers (src/pages/[...path].astro): an
 * old-platform URL (/product/{id}/{slug}, /product-category/{id}/{slug}, an
 * old image at /public/media/x.jpg) or a page that is gone. The shop's
 * redirect table is asked (the API's /resolve, which also logs the miss into
 * the shop's 404 list on Website → SEO); a row answers a 301 (or its own
 * 302), anything else is a real 404.
 *
 * Kept out of the .astro frontmatter: the live builder's Astro compiler
 * (2.13.x) misreads a regex with "/" in a character class there.
 */

/** What the catch-all page does with a request. */
export type CatchAllOutcome =
  | { kind: 'redirect'; to: string; status: 301 | 302 }
  | { kind: 'not_found' };

export type Resolver = (path: string) => Promise<{ to: string; status: number } | null>;

/**
 * Paths never asked about: a build's own files (a stale /_astro chunk after a
 * deploy), Cloudflare's, and the probes scanners send to every site (dot
 * files, server scripts). They would fill the shop's 404 list and spend the
 * throttled /resolve on noise; they get the 404 page all the same.
 */
const NEVER_ASKED_PREFIXES = ['/_astro/', '/_image', '/cdn-cgi/', '/wp-admin/', '/wp-includes/'];
const SCRIPT_EXTENSIONS = new Set(['php', 'asp', 'aspx', 'jsp', 'cgi', 'env', 'ini', 'sql', 'bak', 'log', 'sh', 'yml', 'yaml']);

/** Longest path the API keeps (StorefrontRedirects::normalizePath). */
const MAX_PATH = 191;

export function shouldAsk(pathname: string): boolean {
  if (!pathname.startsWith('/') || pathname.length > MAX_PATH) return false;
  const lower = pathname.toLowerCase();
  if (NEVER_ASKED_PREFIXES.some((prefix) => lower.startsWith(prefix))) return false;

  const segments = lower.split('/').filter(Boolean);
  if (segments.length === 0) return false;
  if (segments.some((segment) => segment.startsWith('.'))) return false;

  const last = segments[segments.length - 1];
  const dot = last.lastIndexOf('.');
  if (dot > 0 && SCRIPT_EXTENSIONS.has(last.slice(dot + 1))) return false;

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

/**
 * Decide a request. The resolver's failure is a 404, never an error page:
 * the API being down must not turn every old link into a 500.
 */
export async function catchAllOutcome(pathname: string, search: string, resolve: Resolver): Promise<CatchAllOutcome> {
  if (!shouldAsk(pathname)) return { kind: 'not_found' };

  let found: { to: string; status: number } | null = null;
  try {
    found = await resolve(pathname);
  } catch {
    found = null;
  }

  const to = localTarget(found?.to, pathname);
  if (!to) return { kind: 'not_found' };

  return { kind: 'redirect', to: withSearch(to, search), status: found?.status === 302 ? 302 : 301 };
}
