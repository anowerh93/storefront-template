// Run: npm test (node:test + Node's built-in type stripping; no extra deps).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  domainOrigin,
  forwardOnce,
  frontAnswer,
  frontPath,
  onLandingDomain,
  siteHref,
  slugMiss,
  websiteFor,
  websiteHref,
  withoutPreview,
} from './landing-domain.ts';

const SITE = 'https://demo.shop.reply.bd';
const meta = { public_url: SITE, landing: { url: 'https://example.com', front: 'summer' } };
const noFront = { public_url: SITE, landing: { url: 'https://example.com', front: null } };
/** Every shop that does not use this. */
const plain = { public_url: 'https://example.com' };

const miss = (o: Partial<Parameters<typeof slugMiss>[0]>) =>
  slugMiss({ hostname: 'example.com', search: '', slug: 'old', meta, missing: true, ...o });

test('the domain is the host of landing.url and nothing else', () => {
  assert.equal(onLandingDomain('example.com', meta), true);
  assert.equal(onLandingDomain('EXAMPLE.com', meta), true);
  for (const host of ['demo.shop.reply.bd', 'x.pages.dev', 'www.example.com', 'example.com.evil.test', '']) {
    assert.equal(onLandingDomain(host, meta), false, host);
  }
});

test('without the landing key, or without a domain in it, nothing moves', () => {
  for (const m of [plain, { ...plain, landing: null }, { ...plain, landing: { url: null, front: 'summer' } }, { ...plain, landing: { url: 'nonsense', front: 'summer' } }, null, undefined]) {
    assert.equal(onLandingDomain('example.com', m), false);
    assert.equal(websiteFor('example.com', m, '?utm=1'), null);
    assert.equal(domainOrigin(new URL('https://example.com/summer'), m), null);
    assert.equal(miss({ meta: m }), null);
    assert.equal(miss({ meta: m, forward: '/products/x' }), null);
  }
  assert.equal(siteHref(null, '/products/x'), '/products/x');
  assert.equal(siteHref(undefined, '/'), '/');
});

test('a link to the website carries the page query and site=1', () => {
  assert.equal(websiteHref(SITE, '/products/x', '?utm_source=fb&fbclid=A'), `${SITE}/products/x?utm_source=fb&fbclid=A&site=1`);
  assert.equal(websiteHref(SITE, '/'), `${SITE}/?site=1`);
  assert.equal(websiteHref(SITE + '/', '/products', '?'), `${SITE}/products?site=1`);
  // Said once, also when the visitor's own address already had it.
  assert.equal(websiteHref(SITE, '/products', '?site=1&a=b'), `${SITE}/products?site=1&a=b`);
  // A stored path with a query and a place on the page keeps both.
  assert.equal(websiteHref(SITE, '/products/x?ref=a#size', '?utm=1'), `${SITE}/products/x?ref=a&utm=1&site=1#size`);
});

test('no path leads away from the shop', () => {
  for (const path of ['//evil.com/x/y', '/\\evil.com/x', '\\\\evil.com/x', 'https://evil.com/x', '///evil.com', '@evil.com/x', '.evil.com/x']) {
    const href = websiteHref(SITE, path, '?a=1');
    assert.equal(new URL(href ?? '').host, 'demo.shop.reply.bd', path);
  }
  assert.equal(websiteHref(null, '/products'), null);
  assert.equal(websiteHref('', '/products'), null);
});

test('only a page opened on the domain gets the website to link to', () => {
  assert.deepEqual(websiteFor('example.com', meta, '?utm=1'), { url: SITE, query: '?utm=1' });
  assert.equal(websiteFor('demo.shop.reply.bd', meta, '?utm=1'), null);
  assert.equal(siteHref(websiteFor('example.com', meta, '?utm=1'), '/products/x'), `${SITE}/products/x?utm=1&site=1`);
  // The order page says nothing of its own query (the buyer's phone digits).
  assert.equal(siteHref(websiteFor('example.com', meta), '/products'), `${SITE}/products?site=1`);
});

test('og:url names the domain on the domain only', () => {
  assert.equal(domainOrigin(new URL('https://example.com/summer?utm_source=fb'), meta), 'https://example.com');
  assert.equal(domainOrigin(new URL('https://demo.shop.reply.bd/summer'), meta), null);
  // A website page opened there by the flag is shared as the website's.
  assert.equal(domainOrigin(new URL('https://example.com/products/tee?a=1&site=1'), meta), null);
});

test('the preview signature is left out of a link, everything else stays as written', () => {
  assert.equal(withoutPreview('?utm_source=a%20b'), '?utm_source=a%20b');
  assert.equal(withoutPreview('?preview=abc&utm_source=fb'), '?utm_source=fb');
  assert.equal(withoutPreview('?preview=abc'), '');
  assert.equal(withoutPreview(''), '');
});

test('the front page keeps the query; a front that is no link is none', () => {
  assert.equal(frontPath(meta, '?utm_source=fb&fbclid=A%2B'), '/summer?utm_source=fb&fbclid=A%2B');
  assert.equal(frontPath(noFront, '?a=1'), null);
  for (const front of ['', '/evil.com', 'a/b', '../x', 'a?b', 'a.b']) {
    assert.equal(frontPath({ ...meta, landing: { url: null, front } }, ''), null, front);
  }
});

test('a word that is no landing page leads to the front page', () => {
  assert.equal(miss({ search: '?utm=1' }), '/summer?utm=1');
  // Never to itself, never for a file, never when the read failed.
  assert.equal(miss({ slug: 'summer' }), null);
  assert.equal(miss({ slug: 'ads.txt' }), null);
  assert.equal(miss({ missing: false }), null);
  assert.equal(miss({ meta: noFront }), null);
  assert.equal(miss({ hostname: 'demo.shop.reply.bd' }), null);
});

test('a stored forward to a website page goes to the website, one to a landing page stays', () => {
  assert.equal(miss({ forward: '/products/x', search: '?utm=1' }), `${SITE}/products/x?utm=1&site=1`);
  assert.equal(miss({ forward: '/products/x/' }), `${SITE}/products/x/?site=1`);
  assert.equal(miss({ forward: '/new' }), null);
  assert.equal(miss({ forward: '/new/' }), null);
  // Not followed as a local path at all: the front page, as without one.
  assert.equal(miss({ forward: '//evil.com/x/y' }), '/summer');
  // On the website's own address the page forwards as it always did.
  assert.equal(miss({ hostname: 'demo.shop.reply.bd', forward: '/products/x' }), null);
});

test('no forward is kept by a browser or a cache', () => {
  const res = forwardOnce('/summer');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), '/summer');
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
});

test('/api/front: 302 to the front page on the domain, 404 everywhere else', async () => {
  const ask = (url: string, load: () => Promise<any>, ms?: number) => frontAnswer(new URL(url), load, ms);

  const hit = await ask('https://example.com/api/front?utm_source=fb', async () => meta);
  assert.equal(hit.status, 302);
  assert.equal(hit.headers.get('Location'), '/summer?utm_source=fb');
  assert.equal(hit.headers.get('Cache-Control'), 'no-store');

  const none: [string, string, () => Promise<any>][] = [
    ['another host', 'https://demo.shop.reply.bd/api/front', async () => meta],
    ['no page', 'https://example.com/api/front', async () => noFront],
    ['a shop that does not use this', 'https://example.com/api/front', async () => plain],
    ['a closed shop', 'https://example.com/api/front', async () => { throw Object.assign(new Error('402'), { status: 402 }); }],
    ['the API down', 'https://example.com/api/front', async () => { throw new TypeError('fetch failed'); }],
  ];
  for (const [name, url, load] of none) {
    const res = await ask(url, load);
    assert.equal(res.status, 404, name);
    assert.equal(res.headers.get('Cache-Control'), 'no-store', name);
  }
});

test('/api/front does not wait for a slow API', async () => {
  const started = Date.now();
  const res = await frontAnswer(new URL('https://example.com/api/front'), () => new Promise((resolve) => setTimeout(() => resolve(meta), 1500)), 30);
  assert.equal(res.status, 404);
  assert.ok(Date.now() - started < 1000);
});
