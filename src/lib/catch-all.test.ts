// Run: npm test (node:test + Node's built-in type stripping; no extra deps).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  answerMiss,
  catchAllOutcome,
  localTarget,
  lookupOutcome,
  missResponse,
  RETRY_AFTER_SECONDS,
  shouldAsk,
  withSearch,
  type Resolver,
} from './catch-all.ts';

/** What apiFetch throws: ApiError carries the HTTP status and the envelope's code. */
function apiError(status: number, code?: string): Error & { status: number; code?: string } {
  return Object.assign(new Error(`API /resolve failed: ${status}`), { status, code });
}

function failing(err: unknown): Resolver {
  return async () => {
    throw err;
  };
}

function resolver(table: Record<string, { to: string; status: number }>): Resolver & { asked: string[] } {
  const asked: string[] = [];
  const fn = (async (path: string) => {
    asked.push(path);
    return table[path] ?? null;
  }) as Resolver & { asked: string[] };
  fn.asked = asked;
  return fn;
}

test('a redirect row answers a 301 to the new page, the query string along', async () => {
  const resolve = resolver({ '/product/123/blue-panjabi': { to: '/products/blue-panjabi', status: 301 } });
  const outcome = await catchAllOutcome('/product/123/blue-panjabi', '?utm_source=fb', resolve);
  assert.deepEqual(outcome, { kind: 'redirect', to: '/products/blue-panjabi?utm_source=fb', status: 301 });
  assert.deepEqual(resolve.asked, ['/product/123/blue-panjabi']);
});

test('a 302 row keeps its own status; anything else is a 301', async () => {
  const resolve = resolver({
    '/product-category/9/shirts': { to: '/categories/shirts', status: 302 },
    '/public/media/old.jpg': { to: '/products/panjabi', status: 307 },
  });
  assert.deepEqual(await catchAllOutcome('/product-category/9/shirts', '', resolve), { kind: 'redirect', to: '/categories/shirts', status: 302 });
  assert.deepEqual(await catchAllOutcome('/public/media/old.jpg', '', resolve), { kind: 'redirect', to: '/products/panjabi', status: 301 });
});

test('no row is a 404, and the path was asked (the API logs the miss)', async () => {
  const resolve = resolver({});
  assert.deepEqual(await catchAllOutcome('/public/media/2024/x.jpg', '', resolve), { kind: 'not_found' });
  assert.deepEqual(resolve.asked, ['/public/media/2024/x.jpg']);
});

test("the API's own 404 is a real miss: no row, or no such shop", async () => {
  for (const code of ['no_redirect', 'storefront_not_found']) {
    assert.deepEqual(await catchAllOutcome('/product/1/x', '', failing(apiError(404, code))), { kind: 'not_found' }, code);
  }
});

test('a throttled lookup is unavailable (a 503), never a 404', async () => {
  assert.deepEqual(await catchAllOutcome('/product/1/x', '', failing(apiError(429, 'too_many_requests'))), { kind: 'unavailable' });
  assert.deepEqual(await catchAllOutcome('/product/1/x', '', failing(apiError(429))), { kind: 'unavailable' });
});

test('an API error (5xx) is unavailable', async () => {
  for (const status of [500, 502, 503, 504]) {
    assert.deepEqual(await catchAllOutcome('/product/1/x', '', failing(apiError(status))), { kind: 'unavailable' }, String(status));
  }
});

test('a network failure is unavailable', async () => {
  assert.deepEqual(await catchAllOutcome('/product/1/x', '', failing(new TypeError('fetch failed'))), { kind: 'unavailable' });
  assert.deepEqual(await catchAllOutcome('/product/1/x', '', failing('not even an Error')), { kind: 'unavailable' });
});

test('a lookup that takes too long is unavailable', async () => {
  const hanging: Resolver = () => new Promise(() => {});
  assert.deepEqual(await catchAllOutcome('/product/1/x', '', hanging, 20), { kind: 'unavailable' });

  // In time, the answer stands.
  const slow: Resolver = () => new Promise((resolve) => setTimeout(() => resolve({ to: '/products/x', status: 301 }), 5));
  assert.deepEqual(await catchAllOutcome('/product/1/x', '', slow, 200), { kind: 'redirect', to: '/products/x', status: 301 });
});

test("a 404 that is not the API's (no envelope, another code) is unavailable", async () => {
  assert.deepEqual(await catchAllOutcome('/product/1/x', '', failing(apiError(404))), { kind: 'unavailable' });
  assert.deepEqual(await catchAllOutcome('/product/1/x', '', failing(apiError(404, 'route_not_found'))), { kind: 'unavailable' });
});

test('a miss answers 404; a lookup that did not happen answers 503, Retry-After and no-store', () => {
  assert.deepEqual(missResponse({ kind: 'not_found' }), { status: 404, headers: {} });
  assert.deepEqual(missResponse({ kind: 'unavailable' }), {
    status: 503,
    headers: { 'Retry-After': String(RETRY_AFTER_SECONDS), 'Cache-Control': 'no-store' },
  });
  assert.equal(RETRY_AFTER_SECONDS, 300);

  const page503: { status?: number; headers: Headers } = { headers: new Headers() };
  answerMiss(page503, { kind: 'unavailable' });
  assert.equal(page503.status, 503);
  assert.equal(page503.headers.get('retry-after'), '300');
  assert.equal(page503.headers.get('cache-control'), 'no-store');

  const page404: { status?: number; headers: Headers } = { headers: new Headers() };
  answerMiss(page404, { kind: 'not_found' });
  assert.equal(page404.status, 404);
  assert.equal(page404.headers.get('retry-after'), null);
});

test("the [slug] pages' fallback asks every path and tells a miss from a failure", async () => {
  // lookupOutcome() has no never-ask list: /products/{slug} is always asked.
  const resolve = resolver({ '/products/old-slug': { to: '/products/new-slug', status: 301 } });
  assert.deepEqual(await lookupOutcome('/products/old-slug', '', resolve), { kind: 'redirect', to: '/products/new-slug', status: 301 });
  assert.deepEqual(await lookupOutcome('/products/gone', '', resolve), { kind: 'not_found' });
  assert.deepEqual(resolve.asked, ['/products/old-slug', '/products/gone']);

  assert.deepEqual(await lookupOutcome('/categories/x', '', failing(apiError(404, 'no_redirect'))), { kind: 'not_found' });
  assert.deepEqual(await lookupOutcome('/categories/x', '', failing(apiError(429))), { kind: 'unavailable' });
  assert.deepEqual(await lookupOutcome('/blog/x', '', failing(apiError(500))), { kind: 'unavailable' });
  assert.deepEqual(await lookupOutcome('/blog/x', '', failing(new TypeError('fetch failed'))), { kind: 'unavailable' });
});

test('a path never asked is a plain 404, whatever the API would say', async () => {
  assert.deepEqual(await catchAllOutcome('/wp-json/wp/v2/users', '', failing(apiError(429))), { kind: 'not_found' });
});

test('a target that leaves the site or loops is not followed', async () => {
  for (const to of ['//evil.example/x', '/\\evil.example', 'https://evil.example/', '', '/old/page', '/old/page/']) {
    const outcome = await catchAllOutcome('/old/page', '', resolver({ '/old/page': { to, status: 301 } }));
    assert.deepEqual(outcome, { kind: 'not_found' }, to);
  }
  assert.equal(localTarget('/new?x=1', '/old'), '/new?x=1');
});

test('build files, Cloudflare paths and scanner probes are never asked', async () => {
  for (const path of ['/_astro/index.abc123.js', '/cdn-cgi/l/email-protection', '/.env', '/.git/config',
    '/wp-admin/setup-config.php', '/vendor/phpunit/eval-stdin.php', '/backup/db.sql', '/', '/' + 'a'.repeat(200)]) {
    const resolve = resolver({});
    assert.deepEqual(await catchAllOutcome(path, '', resolve), { kind: 'not_found' }, path);
    assert.deepEqual(resolve.asked, [], path);
  }
  for (const path of ['/product/123/slug', '/public/media/a.jpg', '/wp-content/uploads/2024/05/a.webp', '/%E0%A6%95/x']) {
    assert.equal(shouldAsk(path), true, path);
  }
});

test('a scan makes no API call: plugins, cgi-bin, actuator, /api/, probe files', async () => {
  const scan = [
    '/wp-content/plugins/contact-form-7/readme.txt',
    '/wp-content/themes/twentytwenty/style.css',
    '/wp-content/debug.log',
    '/wp-content/uploads/2024/05/shell.php',
    '/wp-content/uploads/backup.zip',
    '/wp-json/wp/v2/users',
    '/blog/xmlrpc',
    '/cgi-bin/luci/admin',
    '/actuator/health',
    '/manage/actuator/env',
    '/api/v1/users',
    '/api/graphql',
    '/static/js/main.abc123.js',
    '/assets/css/theme.css',
    '/assets/fonts/x.woff2',
    '/config/database.yml',
    '/site/backup.tar.gz',
    '/old/dump.sql',
    '/backup/site.bak',
    '/sites/default/settings.txt',
    '/feeds/old-sitemap.xml',
    '/app/prod.env',
    '/admin/phpmyadmin/index',
    '/a/b/c/d/e/f/g/h/i',
  ];
  for (const path of scan) {
    const resolve = resolver({});
    assert.deepEqual(await catchAllOutcome(path, '', resolve), { kind: 'not_found' }, path);
    assert.deepEqual(resolve.asked, [], path);
  }
  // What an old platform served is still asked.
  for (const path of ['/product-category/a/b/c/', '/assets/images/old-banner.jpg', '/static/media/photo.webp',
    '/wp-content/uploads/2023/11/panjabi-1.jpeg', '/shop/apis/old']) {
    assert.equal(shouldAsk(path), true, path);
  }
});

test('withSearch joins with & when the target has a query', () => {
  assert.equal(withSearch('/a', ''), '/a');
  assert.equal(withSearch('/a', '?b=1'), '/a?b=1');
  assert.equal(withSearch('/a?x=1', '?b=1'), '/a?x=1&b=1');
});
