// Run: npm test (node:test + Node's built-in type stripping; no extra deps).
// Made-up shop data and example.com addresses only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ICON_MAX_AGE,
  FALLBACK_MAX_AGE,
  fallbackIconBytes,
  iconLinks,
  iconSourceFor,
  serveIcon,
  sniffImageType,
  type IconMeta,
} from './site-icon.ts';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 9]);

const icon = (size: number) => ({ src: `https://cdn.example.com/storefronts/icon/${size}.png`, sizes: `${size}x${size}`, type: 'image/png' });
const fullSet: IconMeta = { icons: [icon(192), icon(512), icon(48), icon(96)], favicon_url: 'https://cdn.example.com/icon.webp' };
const oldSet: IconMeta = { icons: [icon(192), icon(512)], favicon_url: 'https://cdn.example.com/icon.webp' };

function fakeFetch(answers: Record<string, Response | (() => Response)>, seen: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    seen.push(url);
    const answer = answers[url];
    if (!answer) throw new Error(`no answer for ${url}`);

    return typeof answer === 'function' ? answer() : answer;
  }) as typeof fetch;
}

async function bytesOf(res: Response): Promise<Uint8Array> {
  return new Uint8Array(await res.arrayBuffer());
}

test('each size reads its own PNG, else the next larger, else the largest', () => {
  assert.equal(iconSourceFor(fullSet, 48)?.url, icon(48).src);
  assert.equal(iconSourceFor(fullSet, 96)?.url, icon(96).src);
  assert.equal(iconSourceFor(fullSet, 192)?.url, icon(192).src);
  // A set made before the small sizes: the 192 answers for 48 and 96.
  assert.equal(iconSourceFor(oldSet, 48)?.url, icon(192).src);
  assert.equal(iconSourceFor({ icons: [icon(48)] }, 192)?.url, icon(48).src);
  assert.equal(iconSourceFor(oldSet, 48)?.legacy, false);
});

test('no PNG set: the old favicon_url, and no icon at all is null', () => {
  assert.deepEqual(iconSourceFor({ icons: [], favicon_url: 'https://cdn.example.com/icon.webp' }, 48), {
    url: 'https://cdn.example.com/icon.webp',
    legacy: true,
  });
  assert.equal(iconSourceFor({ icons: [] }, 48), null);
  assert.equal(iconSourceFor(null, 48), null);
  assert.equal(iconSourceFor({ icons: [{ src: 'javascript:alert(1)', sizes: '48x48', type: 'image/png' }] }, 48), null);
});

test('the page links the fixed same-origin routes and the 512 on the CDN', () => {
  assert.deepEqual(iconLinks(fullSet), [
    { href: '/icon-48.png', sizes: '48x48' },
    { href: '/icon-96.png', sizes: '96x96' },
    { href: '/icon-192.png', sizes: '192x192' },
    { href: icon(512).src, sizes: '512x512' },
  ]);
  assert.deepEqual(iconLinks(oldSet), [
    { href: '/icon-192.png', sizes: '192x192' },
    { href: icon(512).src, sizes: '512x512' },
  ]);
  assert.deepEqual(iconLinks({ icons: [], favicon_url: 'https://cdn.example.com/icon.webp' }), []);
  assert.deepEqual(iconLinks(undefined), []);
});

test('the route answers 200 with the current bytes, cached a day', async () => {
  const seen: string[] = [];
  const res = await serveIcon(48, async () => fullSet, fakeFetch({ [icon(48).src]: new Response(PNG) }, seen));

  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'image/png');
  assert.equal(res.headers.get('Cache-Control'), `public, max-age=${ICON_MAX_AGE}`);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(res.headers.get('Location'), null);
  assert.deepEqual(await bytesOf(res), PNG);
  assert.deepEqual(seen, [icon(48).src]);
});

test('the type comes from the bytes, not from what the CDN says', async () => {
  const res = await serveIcon(48, async () => fullSet, fakeFetch({
    [icon(48).src]: new Response(PNG, { headers: { 'Content-Type': 'application/octet-stream' } }),
  }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'image/png');
});

test('a failed API, CDN or body is the bundled icon for a few minutes, never a 5xx', async () => {
  const fallback = fallbackIconBytes();
  assert.equal(sniffImageType(fallback), 'image/png');

  const cases: [string, () => Promise<IconMeta>, typeof fetch][] = [
    ['API throws', async () => { throw new Error('402'); }, fakeFetch({})],
    ['CDN 404', async () => fullSet, fakeFetch({ [icon(48).src]: new Response('gone', { status: 404 }) })],
    ['CDN 502', async () => fullSet, fakeFetch({ [icon(48).src]: new Response('bad', { status: 502 }) })],
    ['CDN unreachable', async () => fullSet, fakeFetch({})],
    ['not a picture', async () => fullSet, fakeFetch({ [icon(48).src]: new Response('<html>') })],
    ['too big', async () => fullSet, fakeFetch({ [icon(48).src]: () => new Response(new Uint8Array(2 * 1024 * 1024)) })],
  ];
  for (const [name, loadMeta, fetchImpl] of cases) {
    const res = await serveIcon(48, loadMeta, fetchImpl);
    assert.equal(res.status, 200, name);
    assert.equal(res.headers.get('Content-Type'), 'image/png', name);
    assert.equal(res.headers.get('Cache-Control'), `public, max-age=${FALLBACK_MAX_AGE}`, name);
    assert.deepEqual(await bytesOf(res), fallback, name);
  }
});

test('a shop with no PNG set keeps its old icon; none at all is a 404', async () => {
  const legacy: IconMeta = { icons: [], favicon_url: 'https://cdn.example.com/icon.webp' };
  const res = await serveIcon(48, async () => legacy, fakeFetch({ 'https://cdn.example.com/icon.webp': new Response(WEBP) }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'image/webp');

  // An SVG keeps the old 302: served from the shop's origin it could run script.
  const svg = await serveIcon(48, async () => ({ icons: [], favicon_url: 'https://cdn.example.com/logo.svg' }), fakeFetch({}));
  assert.equal(svg.status, 302);
  assert.equal(svg.headers.get('Location'), 'https://cdn.example.com/logo.svg');

  const none = await serveIcon(48, async () => ({ icons: [], favicon_url: null }), fakeFetch({}));
  assert.equal(none.status, 404);
  assert.equal(none.headers.get('Cache-Control'), `public, max-age=${FALLBACK_MAX_AGE}`);
});

test('the raster types an icon may be', () => {
  assert.equal(sniffImageType(PNG), 'image/png');
  assert.equal(sniffImageType(WEBP), 'image/webp');
  assert.equal(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImageType(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), 'image/gif');
  assert.equal(sniffImageType(new Uint8Array([0, 0, 1, 0, 1, 0])), 'image/x-icon');
  assert.equal(sniffImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(sniffImageType(new Uint8Array([])), null);
});
