/**
 * The shop's icon, served from the shop's OWN origin at addresses that never
 * change (Dec 2026): /favicon.ico, /icon-48.png, /icon-96.png, /icon-192.png
 * (src/pages). Google showed no favicon for our shops: the icon's address
 * sat on the image CDN and changed every time reply.bd made the set again,
 * and /favicon.ico was a 302 to it. Google wants a multiple of 48 px at an
 * address that does not move.
 *
 * Each route reads the API's `icons` (the PNG set reply.bd makes from the
 * site icon, else the logo) on every request and answers with the CURRENT
 * bytes, so a new icon shows without a rebuild. No 5xx, ever: when the API or
 * the CDN cannot be read the route answers a bundled neutral icon for a few
 * minutes. A shop with no PNG set keeps what it had: its favicon_url's bytes
 * (a 302 for an SVG, as before), and 404 when it has no icon at all.
 *
 * reply.bd's AstroDistBuilder keeps these paths on the worker
 * (WORKER_ROUTES): they have an extension, so they look like static assets.
 *
 * Pure logic apart from fetch: the routes pass the meta loader in, so this
 * file runs under `npm test` without Astro.
 */

/** The fixed routes, one per size (src/pages/icon-{size}.png.ts). */
export const ICON_ROUTE_SIZES = [48, 96, 192] as const;
export type IconRouteSize = (typeof ICON_ROUTE_SIZES)[number];

/** /favicon.ico answers with this size (a multiple of 48, small). */
export const FAVICON_SIZE = 48;

/** The real icon: a day. Google re-reads a favicon rarely. */
export const ICON_MAX_AGE = 86400;

/** The bundled icon and a 404: a few minutes, so the real one comes back soon. */
export const FALLBACK_MAX_AGE = 300;

const META_TIMEOUT_MS = 4000;
const FETCH_TIMEOUT_MS = 4000;
const MAX_BYTES = 1024 * 1024;

export type IconMeta = {
  icons?: { src: string; sizes: string; type: string }[] | null;
  favicon_url?: string | null;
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

/**
 * The <link rel="icon"> list for Base.astro: the fixed same-origin route for
 * each size the set has (48, 96, 192), then any other PNG (the 512) on the
 * CDN as before. Empty when the shop has no PNG set: the page then keeps the
 * single favicon_url link.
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

/** A neutral bag on a slate square, 96 px PNG: answered when the shop's icon cannot be read. */
const FALLBACK_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAAACXBIWXMAAA7EAAAOxAGVKw4bAAAEj0lEQVR42u2dT2ibZRzHP8lkHtpCPQSzCJJBLdIiK4SeemhykIlYNxk56CXtwRZW6GznmF7sogcRysoGE/TS9mLBIHSuKPVg3oFzYH2xBa0wFbpLE8nBQJIduoMeko40ed/a/H0T8v2cSpM8b/L9vO/v/T1PSR8XFRIIhXuB88Ao4AeGgF46FwNIA3eBNTMe263kxa4Kgg8ClwrhC3u2gBtmPLZcFwGBUNgPLAFBZVsRu8CEGY8ZVQsIhMLvAIvKsiaWgVkzHktXJCAQCi8B48qvbmUpZCXBpfCdleBS+M5KcFvUfIXfOIYKDc0TTpR0O98qo4bzou/04MPE7s5W6RWwpGyaxmJhQpsXUJhkqc9vHr3ATPEVcEmZNJ1ZAFfhUvhHeTjCG260tuMk59zkVzWFMwTd5JeUhTP43YXJgXAIN539x5SWECAc5Kl2erM+r4fRkWEAVr/65tBjb154lUQyRSb3CHPrt7b5TK5AKPxvOwQ/f3U6//OzHgBOeT2HnpPJ5kgkU/T3+VnfMLizcbctRLS8gMlImMlIuKrXGvc2iX7yKZlsTveAarh29WLV4QMER4b57Po8Pd1dElBN+K+dDdY8Tn+fv6UltKSAyUi4LuEXS1j46Iq6oOMQGBr837KTSKa4s2GUlZtTXo/tmR44M8BkJMznKzEJsKOnu4vLFyNHBr/3dwrjh5/K2tBMNkdPdxeTkTCJZKqsSzpoVdc3DPaSqZb5zCd8pwevtcqbuTD2MmOvWJeeTDbH8uoaK6tr3N/cLnv819//4MFfD9nffwwu8D//XNlznj55EnBxf3NLAqxKz/uzbxdCOsz6hsHMex9jbu+QyT6yHWN//zHm9g7fxX98UvtLx3tp4AXM7R0SLXIVtMQ8wOf18PUXtyzP+nc/WKh6QuXzelj48Ar9ff6yx15/a7olSlFLdEFz0+OW4U/NRWuaze4lU0zNRS3PdqtjdqQAn9dDsLC+U8z1Wys8+HO35vEz2Zxl5xMcGcZncaPuOAGjFuEfLCPUC7ux7I7dUQLGLCZcxr3Nuq7fZLI5SwljdZzsta0AqxtkPUrPcca0OnZHCQgMDVr+3tzeqfux7Ma0ew8d1QV1Mk1ZirBb27HrQsbOjhI4M1D3bqvSYzVj2aIpE7Gfv/+yLc/OWuchKkFtgARIgAQICZAAIQESICRAAoQESICQAAkQEiABQgIkQEiABAgJkAAhARIgJEAChARIgJAACRASIAFCAiRASIAEiBpoyrckp+aibRlOI74w7oiAdvpHqipBEiAkoMMEGIrBWQFpxeAYaTf5naCFMxhuYE05OMZtF0AgFP4F7SXjBM8cdEE3lEXTWTbjsbQboLAB/a4yaSrR0nnAhDJpGvNmPLZ7SIAZjxnkN6AXjWULuGk3E54tPEE0qO8HJoq3NLfaU74XiKsrakj4ITMeO3SCu6yeKQnNCd+qBB3cD9JASJO0utV8y/Btr4CSq2EcWER7TlbV7QA3i2t+xQKKStJM4SYtEceYZAHRg1bzKFyVjhwIhc8D54Ag2ou4uMYbwG1g7agzvpT/ADDPbmYxgz/qAAAAAElFTkSuQmCC';

export function fallbackIconBytes(): Uint8Array {
  const raw = atob(FALLBACK_PNG_BASE64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);

  return bytes;
}

function imageResponse(bytes: Uint8Array, type: string, maxAge: number): Response {
  return new Response(bytes as BodyInit, {
    status: 200,
    headers: {
      'Content-Type': type,
      'Cache-Control': `public, max-age=${maxAge}`,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export function fallbackIconResponse(): Response {
  return imageResponse(fallbackIconBytes(), 'image/png', FALLBACK_MAX_AGE);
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

/**
 * The answer for one icon route. `loadMeta` is the API's store meta
 * (getStorefront, edge-cached a minute); `fetchImpl` is fetch (a test
 * passes its own).
 */
export async function serveIcon(
  size: number,
  loadMeta: () => Promise<IconMeta>,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  let meta: IconMeta;
  try {
    meta = await withTimeout(loadMeta(), META_TIMEOUT_MS);
  } catch {
    // API unreachable, slow, or the shop closed: never a 5xx.
    return fallbackIconResponse();
  }

  const source = iconSourceFor(meta, size);
  if (!source) {
    // The shop has no icon at all: as before.
    return new Response('Not found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': `public, max-age=${FALLBACK_MAX_AGE}` },
    });
  }

  // An SVG site icon (no PNG set is made from one) keeps the old 302: an SVG
  // served from the shop's own origin could run script there.
  if (source.legacy && isSvgUrl(source.url)) {
    return new Response(null, {
      status: 302,
      headers: { Location: source.url, 'Cache-Control': 'public, max-age=3600' },
    });
  }

  try {
    const res = await fetchImpl(source.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`icon fetch ${res.status}`);
    const bytes = await readCapped(res);
    const type = bytes ? sniffImageType(bytes) : null;
    if (!bytes || !type) throw new Error('not an icon');

    return imageResponse(bytes, type, ICON_MAX_AGE);
  } catch {
    return fallbackIconResponse();
  }
}
