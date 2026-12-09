/**
 * Any path no page of the template answers (src/pages/[...path].astro): an
 * old-platform URL (/product/{id}/{slug}, /product-category/{id}/{slug}, an
 * old image at /public/media/x.jpg) or a page that is gone. The shop's
 * redirect table is asked (the API's /resolve, which also logs the miss into
 * the shop's 404 list on Website → SEO); a row answers a 301 (or its own
 * 302), anything else is a real 404. The lookup is marked `via=catch_all`:
 * the API counts it in buckets of its own, so a scan of one shop never
 * starves the lookups of a renamed product, category or post.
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
