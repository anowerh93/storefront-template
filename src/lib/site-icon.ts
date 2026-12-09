/**
 * The shop's icon, served from the shop's OWN origin at addresses that never
 * change (Dec 2026): /favicon.ico, /icon-48.png, /icon-96.png,
 * /icon-192.png, /icon-512.png and /apple-touch-icon.png (src/pages).
 * Google showed no favicon for our shops: the icon's address sat on the
 * image CDN and changed every time reply.bd made the set again, and
 * /favicon.ico was a 302 to it. Google wants a multiple of 48 px at an
 * address that does not move, and it reads every rel=icon and
 * apple-touch-icon the page offers, so none of them may move.
 *
 * Each route reads the API's `icons` / `touch_icon_url` (the PNG set reply.bd
 * makes from the site icon, else the logo) on every request and answers with
 * the CURRENT bytes, so a new icon shows without a rebuild. It never answers
 * an icon that is not the shop's (a crawler could keep it as the shop's):
 *   - the API cannot be read (error, timeout) → 503 + Retry-After;
 *   - the shop is closed or unknown (402 / 404 / 410) → 404;
 *   - the CDN cannot be read (error, timeout, not an image, too big) → a 302
 *     to the CDN address the API named, so the asker tries it itself;
 *   - a shop with no PNG set keeps what it had: its favicon_url's bytes (a
 *     302 for an SVG, as before), and 404 when it has no icon at all.
 *
 * reply.bd's AstroDistBuilder keeps these paths on the worker
 * (WORKER_ROUTES): they have an extension, so they look like static assets.
 *
 * Pure logic apart from fetch: the routes pass the meta loader in, so this
 * file runs under `npm test` without Astro.
 */

/** The fixed routes, one per size (src/pages/icon-{size}.png.ts). */
export const ICON_ROUTE_SIZES = [48, 96, 192, 512] as const;
export type IconRouteSize = (typeof ICON_ROUTE_SIZES)[number];

/** /favicon.ico answers with this size (a multiple of 48, small). */
export const FAVICON_SIZE = 48;

/** The fixed address of the Apple touch icon (src/pages/apple-touch-icon.png.ts). */
export const TOUCH_ICON_PATH = '/apple-touch-icon.png';

/** The real icon: a day. Google re-reads a favicon rarely. */
export const ICON_MAX_AGE = 86400;

/** A 404 (closed shop, no icon): a few minutes. */
export const MISS_MAX_AGE = 300;

/** The 302 to the CDN when its bytes could not be read here: a minute. */
export const REDIRECT_MAX_AGE = 60;

/** Retry-After of the 503 when the API could not be read. */
export const RETRY_AFTER_SECONDS = 300;

/** API answers that mean "no such shop here" rather than an outage. */
const SHOP_GONE_STATUSES = [402, 404, 410];

const META_TIMEOUT_MS = 4000;
const FETCH_TIMEOUT_MS = 4000;
const MAX_BYTES = 1024 * 1024;

export type IconMeta = {
  icons?: { src: string; sizes: string; type: string }[] | null;
  favicon_url?: string | null;
  touch_icon_url?: string | null;
} | null | undefined;

export type IconSource = { url: string; legacy: boolean };

const isHttpUrl = (value: unknown): value is string =>
  typeof value === 'string' && /^https?:\/\//i.test(value);

const isSvgUrl = (url: string): boolean => {
  try {
    return /\.svg$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
};

/** The set's PNG addresses by their pixel size ("48x48" → 48). */
export function pngIconsBySize(meta: IconMeta): Map<number, string> {
  const bySize = new Map<number, string>();
  for (const icon of meta?.icons ?? []) {
    if (!icon || !isHttpUrl(icon.src)) continue;
    const match = /^(\d{1,4})x\1$/.exec(String(icon.sizes ?? ''));
    if (match && !bySize.has(Number(match[1]))) bySize.set(Number(match[1]), icon.src);
  }

  return bySize;
}

/**
 * Where a route of this size reads its bytes: the PNG of that size, else the
 * smallest larger one, else the largest; with no PNG set, the old
 * favicon_url (`legacy`); null when the shop has no icon at all.
 */
export function iconSourceFor(meta: IconMeta, size: number): IconSource | null {
  const bySize = pngIconsBySize(meta);
  if (bySize.size > 0) {
    const sizes = [...bySize.keys()].sort((a, b) => a - b);
    const pick = sizes.find((s) => s >= size) ?? sizes[sizes.length - 1];

    return { url: bySize.get(pick)!, legacy: false };
  }

  return isHttpUrl(meta?.favicon_url) ? { url: meta!.favicon_url!, legacy: true } : null;
}

/** The Apple touch icon's bytes come from the set's 180 px PNG; none = 404. */
export function touchSourceFor(meta: IconMeta): IconSource | null {
  return pngIconsBySize(meta).size > 0 && isHttpUrl(meta?.touch_icon_url)
    ? { url: meta!.touch_icon_url!, legacy: false }
    : null;
}

/**
 * The <link rel="icon"> list for Base.astro: the fixed same-origin route for
 * each size the set has (48, 96, 192, 512), then any other PNG on the CDN.
 * Empty when the shop has no PNG set: the page then keeps the single
 * favicon_url link.
 */
export function iconLinks(meta: IconMeta): { href: string; sizes: string }[] {
  const bySize = pngIconsBySize(meta);
  const links: { href: string; sizes: string }[] = [];
  for (const size of ICON_ROUTE_SIZES) {
    if (bySize.has(size)) links.push({ href: `/icon-${size}.png`, sizes: `${size}x${size}` });
  }
  for (const [size, src] of [...bySize.entries()].sort((a, b) => a[0] - b[0])) {
    if (!(ICON_ROUTE_SIZES as readonly number[]).includes(size)) links.push({ href: src, sizes: `${size}x${size}` });
  }

  return links;
}

/** The <link rel="apple-touch-icon"> href for Base.astro, or null for none. */
export function touchIconLink(meta: IconMeta): string | null {
  return touchSourceFor(meta) ? TOUCH_ICON_PATH : null;
}

/** A picture's type from its first bytes; null for anything that is not a raster icon. */
export function sniffImageType(bytes: Uint8Array): string | null {
  const at = (i: number) => bytes[i];
  if (bytes.length >= 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image/png';
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return 'image/gif';
  if (
    bytes.length >= 12 &&
    at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 &&
    at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50
  ) return 'image/webp';
  if (bytes.length >= 4 && at(0) === 0 && at(1) === 0 && at(2) === 1 && at(3) === 0) return 'image/x-icon';

  return null;
}

function imageResponse(bytes: Uint8Array, type: string): Response {
  return new Response(bytes as BodyInit, {
    status: 200,
    headers: {
      'Content-Type': type,
      'Cache-Control': `public, max-age=${ICON_MAX_AGE}`,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function notFound(): Response {
  return new Response('Not found', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': `public, max-age=${MISS_MAX_AGE}` },
  });
}

function unavailable(): Response {
  return new Response('Icon temporarily unavailable', {
    status: 503,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Retry-After': String(RETRY_AFTER_SECONDS),
      'Cache-Control': 'no-store',
    },
  });
}

function redirectTo(url: string, maxAge: number): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: url, 'Cache-Control': `public, max-age=${maxAge}` },
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

/** The API error's HTTP status (ApiError carries one), else null. */
function statusOf(err: unknown): number | null {
  const status = (err as { status?: unknown } | null)?.status;

  return typeof status === 'number' ? status : null;
}

/** The body, or null past MAX_BYTES (read in chunks: a lying Content-Length cannot get past it). */
async function readCapped(res: Response): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_BYTES) return null;
  if (!res.body) return null;

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => {});

      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

async function serveFrom(
  pick: (meta: IconMeta) => IconSource | null,
  loadMeta: () => Promise<IconMeta>,
  fetchImpl: typeof fetch,
): Promise<Response> {
  let meta: IconMeta;
  try {
    meta = await withTimeout(loadMeta(), META_TIMEOUT_MS);
  } catch (err) {
    const status = statusOf(err);

    // A closed or unknown shop has no icon to give; anything else is an
    // outage: ask again later, never answer another picture.
    return status !== null && SHOP_GONE_STATUSES.includes(status) ? notFound() : unavailable();
  }

  const source = pick(meta);
  if (!source) {
    // The shop has no icon at all: as before.
    return notFound();
  }

  // An SVG site icon (no PNG set is made from one) keeps the old 302: an SVG
  // served from the shop's own origin could run script there.
  if (source.legacy && isSvgUrl(source.url)) {
    return redirectTo(source.url, 3600);
  }

  try {
    const res = await fetchImpl(source.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`icon fetch ${res.status}`);
    const bytes = await readCapped(res);
    const type = bytes ? sniffImageType(bytes) : null;
    if (!bytes || !type) throw new Error('not an icon');

    return imageResponse(bytes, type);
  } catch {
    // The CDN could not be read from here: send the asker to the address
    // the API named, briefly, rather than answer another picture.
    return redirectTo(source.url, REDIRECT_MAX_AGE);
  }
}

/**
 * The answer for one icon route. `loadMeta` is the API's store meta
 * (getStorefront, edge-cached a minute); `fetchImpl` is fetch (a test
 * passes its own).
 */
export function serveIcon(
  size: number,
  loadMeta: () => Promise<IconMeta>,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  return serveFrom((meta) => iconSourceFor(meta, size), loadMeta, fetchImpl);
}

/** The answer for /apple-touch-icon.png: the set's 180 px PNG; none = 404. */
export function serveTouchIcon(
  loadMeta: () => Promise<IconMeta>,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  return serveFrom(touchSourceFor, loadMeta, fetchImpl);
}
