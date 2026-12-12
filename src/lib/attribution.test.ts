// Run: npm test (node:test + Node's built-in type stripping; no extra deps).
// Every value here is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  browserId,
  cut,
  fbcFromClick,
  FIRST_TOUCH_MS,
  landingPath,
  nextState,
  parseLast,
  parseTouch,
  payloadFrom,
  readCookie,
  referrerHost,
  touchFromPage,
  VISIT_IDLE_MS,
  type AttributionState,
} from './attribution.ts';

const T0 = 1_765_000_000_000; // a fixed "now" (ms)
const SHOP = 'https://shop.example.test';
const EMPTY: AttributionState = { first: null, last: null };

test('cut: trims, drops control and direction marks, cuts by characters', () => {
  assert.equal(cut('  spring_sale  ', 80), 'spring_sale');
  assert.equal(cut('a\u0000b\u202Ec', 80), 'abc');
  assert.equal(cut('', 80), undefined);
  assert.equal(cut('   ', 80), undefined);
  assert.equal(cut(42, 80), undefined);
  // Bangla is cut by characters, never mid-letter.
  const bn = 'অফার'.repeat(40);
  assert.equal(Array.from(cut(bn, 120) ?? '').length, 120);
  // An astral character is one character.
  assert.equal(cut('😀😀😀', 2), '😀😀');
});

test('referrerHost: another site only, host only', () => {
  assert.equal(referrerHost('https://www.google.com/search?q=secret', 'shop.example.test'), 'www.google.com');
  assert.equal(referrerHost('https://l.facebook.com/l.php?u=x', 'shop.example.test'), 'l.facebook.com');
  assert.equal(referrerHost('https://shop.example.test/products/x', 'shop.example.test'), '');
  assert.equal(referrerHost('https://www.shop.example.test/', 'shop.example.test'), '');
  assert.equal(referrerHost('https://shop.example.test/', 'www.shop.example.test'), '');
  assert.equal(referrerHost('', 'shop.example.test'), '');
  assert.equal(referrerHost('not a url', 'shop.example.test'), '');
  assert.equal(referrerHost('file:///C:/x.html', 'shop.example.test'), '');
  assert.equal(referrerHost('https://EXAMPLE.ORG./a', 'shop.example.test'), 'example.org');
  assert.equal(referrerHost('android-app://com.example.app/', 'shop.example.test'), 'com.example.app');
  assert.equal(referrerHost('https://localhost:4321/', 'shop.example.test'), '');
});

test('landingPath: path only, decoded, offer token never kept, cut to 200', () => {
  assert.equal(landingPath('/products/blue-shirt'), '/products/blue-shirt');
  assert.equal(landingPath('/f/summer'), '/f/summer');
  assert.equal(landingPath('/offer/AbCdEfGhIjKlMnOpQrStUvWxYz012345'), '/offer');
  assert.equal(landingPath('/OFFER/AbCdEfGhIjKlMnOpQrStUvWxYz012345'), '/offer');
  assert.equal(landingPath('/%6Fffer/AbCdEfGhIjKlMnOpQrStUvWxYz012345'), '/offer');
  assert.equal(landingPath('/%256Fffer/AbCdEfGhIjKlMnOpQrStUvWxYz012345'), '/offer');
  assert.equal(landingPath('/a%3Fsecret%3D1'), '/a');
  assert.equal(landingPath('/offer'), '/offer');
  assert.equal(landingPath('/offers-page'), '/offers-page');
  assert.equal(landingPath('/x?utm_source=fb#top'), '/x');
  assert.equal(landingPath('//evil.example/x'), '/evil.example/x');
  assert.equal(landingPath('/%E0%A6%85%E0%A6%AB%E0%A6%BE%E0%A6%B0'), '/অফার');
  assert.equal(landingPath('/a%20b'), '/a%20b');
  assert.equal(landingPath('/bad%E0%A6'), '/bad%E0%A6');
  assert.equal(landingPath('relative'), undefined);
  assert.equal(landingPath(undefined), undefined);
  assert.equal(Array.from(landingPath('/' + 'p'.repeat(500)) ?? '').length, 200);
});

test('fbc / fbp: Meta shape only, never invented', () => {
  assert.equal(fbcFromClick('IwAR0abc_DEF-1.2', T0), `fb.1.${T0}.IwAR0abc_DEF-1.2`);
  assert.equal(fbcFromClick('', T0), undefined);
  assert.equal(fbcFromClick('has space', T0), undefined);
  assert.equal(fbcFromClick('x'.repeat(241), T0), undefined);
  assert.equal(fbcFromClick('abc', 0), undefined);
  assert.equal(browserId('fb.1.1765000000000.1234567890'), 'fb.1.1765000000000.1234567890');
  assert.equal(browserId(' fb.1.1765000000000.1234567890 '), 'fb.1.1765000000000.1234567890');
  assert.equal(browserId('fb.1.123.456'), undefined);
  assert.equal(browserId('GA1.1.123'), undefined);
  assert.equal(browserId(undefined), undefined);
});

test('readCookie: finds one cookie by exact name', () => {
  const jar = 'a=1; _fbp=fb.1.1765000000000.987654321; x_fbc=nope; _fbc=fb.1.1765000000000.IwAR0x';
  assert.equal(readCookie(jar, '_fbp'), 'fb.1.1765000000000.987654321');
  assert.equal(readCookie(jar, '_fbc'), 'fb.1.1765000000000.IwAR0x');
  assert.equal(readCookie(jar, 'missing'), undefined);
  assert.equal(readCookie('', '_fbp'), undefined);
  assert.equal(readCookie('k=%E0%A6', 'k'), '%E0%A6');
});

test('touchFromPage: utm_*, click kind, referrer host, landing path; never the query', () => {
  const touch = touchFromPage({
    href: `${SHOP}/f/summer?utm_source=facebook&utm_medium=paid&utm_campaign=c-123&utm_content=video_a&fbclid=IwAR0test&gclid=g1`,
    referrer: 'https://m.facebook.com/',
    now: T0,
  });
  assert.deepEqual(touch, {
    ref_host: 'm.facebook.com',
    at: T0,
    utm_source: 'facebook',
    utm_medium: 'paid',
    utm_campaign: 'c-123',
    utm_content: 'video_a',
    click_type: 'fbclid',
    fbc: `fb.1.${T0}.IwAR0test`,
    landing_path: '/f/summer',
  });
  assert.ok(!JSON.stringify(touch).includes('?'));

  const google = touchFromPage({ href: `${SHOP}/?gclid=abc&msclkid=zzz`, referrer: '', now: T0 });
  assert.equal(google.click_type, 'gclid');
  assert.equal(google.fbc, undefined);
  assert.equal(google.ref_host, '');

  const bing = touchFromPage({ href: `${SHOP}/?msclkid=zzz`, referrer: '', now: T0 });
  assert.equal(bing.click_type, undefined, 'the server knows fbclid / gclid / ttclid only');

  const own = touchFromPage({ href: `${SHOP}/checkout`, referrer: `${SHOP}/cart`, now: T0 });
  assert.deepEqual(own, { ref_host: '', at: T0, landing_path: '/checkout' });

  const long = touchFromPage({ href: `${SHOP}/?utm_campaign=${'c'.repeat(300)}`, referrer: '', now: T0 });
  assert.equal(long.utm_campaign?.length, 120);
});

test('nextState: first page view starts the visit and the first touch', () => {
  const page = touchFromPage({ href: `${SHOP}/products/x?utm_source=newsletter`, referrer: '', now: T0 });
  const s = nextState(EMPTY, page, T0);
  assert.equal(s.last?.utm_source, 'newsletter');
  assert.equal(s.last?.landing_path, '/products/x');
  assert.equal(s.last?.seen, T0);
  assert.equal(s.first?.utm_source, 'newsletter');
  assert.equal(s.first?.landing_path, '/products/x');
  assert.ok(!('seen' in (s.first ?? {})));
});

test('nextState: inner pages keep the visit; idle or a new campaign starts another', () => {
  const ad = touchFromPage({ href: `${SHOP}/f/summer?utm_source=fb&utm_medium=paid&fbclid=IwAR0a`, referrer: 'https://l.facebook.com/', now: T0 });
  let s = nextState(EMPTY, ad, T0);

  // Browsing on: our own pages, no tags — same visit, still the ad.
  const inner = touchFromPage({ href: `${SHOP}/checkout`, referrer: `${SHOP}/f/summer`, now: T0 + 60_000 });
  s = nextState(s, inner, T0 + 60_000);
  assert.equal(s.last?.utm_source, 'fb');
  assert.equal(s.last?.landing_path, '/f/summer');
  assert.equal(s.last?.at, T0);
  assert.equal(s.last?.seen, T0 + 60_000);

  // A reload of the same ad link keeps the visit and its click time.
  const reload = touchFromPage({ href: `${SHOP}/f/summer?utm_source=fb&utm_medium=paid&fbclid=IwAR0a`, referrer: '', now: T0 + 120_000 });
  s = nextState(s, reload, T0 + 120_000);
  assert.equal(s.last?.fbc, `fb.1.${T0}.IwAR0a`);

  // Back two days later, typed in: a new visit (Direct), the first touch stays the ad.
  const later = T0 + 2 * 24 * 3600_000;
  s = nextState(s, touchFromPage({ href: `${SHOP}/`, referrer: '', now: later }), later);
  assert.equal(s.last?.utm_source, undefined);
  assert.equal(s.last?.ref_host, '');
  assert.equal(s.last?.fbc, undefined);
  assert.equal(s.last?.landing_path, '/');
  assert.equal(s.first?.utm_source, 'fb');
  assert.equal(s.first?.click_type, 'fbclid');
  assert.equal(s.first?.fbc, undefined, 'fbc stays with its visit');

  // A new campaign inside an active visit starts another visit.
  const google = touchFromPage({ href: `${SHOP}/?gclid=g2`, referrer: 'https://www.google.com/', now: later + 1000 });
  s = nextState(s, google, later + 1000);
  assert.equal(s.last?.click_type, 'gclid');
  assert.equal(s.last?.ref_host, 'www.google.com');

  // Just within the idle window: kept. Just past it: a new visit.
  const quiet = nextState(s, touchFromPage({ href: `${SHOP}/cart`, referrer: '', now: later + 1000 + VISIT_IDLE_MS }), later + 1000 + VISIT_IDLE_MS);
  assert.equal(quiet.last?.click_type, 'gclid');
  const gone = nextState(s, touchFromPage({ href: `${SHOP}/cart`, referrer: '', now: later + 1001 + VISIT_IDLE_MS }), later + 1001 + VISIT_IDLE_MS);
  assert.equal(gone.last?.click_type, undefined);
});

test('nextState: the first touch lasts 90 days, then the current visit replaces it', () => {
  const s1 = nextState(EMPTY, touchFromPage({ href: `${SHOP}/?utm_source=sms`, referrer: '', now: T0 }), T0);
  const inside = T0 + FIRST_TOUCH_MS;
  assert.equal(nextState(s1, touchFromPage({ href: `${SHOP}/`, referrer: 'https://www.bing.com/', now: inside }), inside).first?.utm_source, 'sms');
  const after = T0 + FIRST_TOUCH_MS + 1;
  const s2 = nextState(s1, touchFromPage({ href: `${SHOP}/`, referrer: 'https://www.bing.com/', now: after }), after);
  assert.equal(s2.first?.utm_source, undefined);
  assert.equal(s2.first?.ref_host, 'www.bing.com');
});

test('nextState: a clock that went backwards starts fresh', () => {
  const s1 = nextState(EMPTY, touchFromPage({ href: `${SHOP}/?utm_source=sms`, referrer: '', now: T0 }), T0);
  const s2 = nextState(s1, touchFromPage({ href: `${SHOP}/`, referrer: '', now: T0 - 1000 }), T0 - 1000);
  assert.equal(s2.last?.utm_source, undefined);
  assert.equal(s2.first?.utm_source, undefined);
});

test('parseTouch / parseLast: storage is re-checked, junk is dropped', () => {
  assert.equal(parseTouch('not json'), null);
  assert.equal(parseTouch('null'), null);
  assert.equal(parseTouch('{"ref_host":"x.com"}'), null, 'no time = no touch');
  const t = parseTouch(JSON.stringify({
    at: T0,
    ref_host: 'https://evil.example/path',
    utm_source: 'x'.repeat(200),
    click_type: 'msclkid',
    landing_path: '/offer/AbCdEfGhIjKlMnOpQrStUvWxYz012345?x=1',
    fbc: 'fb.1.1.bad',
    email: 'someone@example.test',
  }));
  assert.deepEqual(t, { at: T0, ref_host: '', utm_source: 'x'.repeat(80), landing_path: '/offer' });
  const last = parseLast(JSON.stringify({ at: T0, seen: T0 + 5, ref_host: 'example.org' }));
  assert.deepEqual(last, { at: T0, seen: T0 + 5, ref_host: 'example.org' });
  assert.equal(parseLast(JSON.stringify({ at: T0, seen: T0 - 5, ref_host: '' }))?.seen, T0);
});

test('payloadFrom: entry and ref_host always go, even with nothing known', () => {
  for (const entry of ['shop', 'landing', 'offer'] as const) {
    const p = payloadFrom(EMPTY, entry);
    assert.deepEqual(p, { entry, ref_host: '' });
    assert.ok('ref_host' in JSON.parse(JSON.stringify(p)), 'an empty ref_host survives JSON');
  }
});

test('payloadFrom: last touch, first_* and Meta ids', () => {
  const first = touchFromPage({ href: `${SHOP}/f/summer?utm_source=fb&utm_medium=paid&utm_campaign=c1&fbclid=IwAR0old`, referrer: 'https://l.facebook.com/', now: T0 });
  let s = nextState(EMPTY, first, T0);
  const later = T0 + 3 * 24 * 3600_000;
  s = nextState(s, touchFromPage({ href: `${SHOP}/products/x?fbclid=IwAR0new`, referrer: 'https://www.facebook.com/', now: later }), later);

  const p = payloadFrom(s, 'shop');
  assert.deepEqual(p, {
    entry: 'shop',
    ref_host: 'www.facebook.com',
    landing_path: '/products/x',
    click_type: 'fbclid',
    first_utm_source: 'fb',
    first_utm_medium: 'paid',
    first_utm_campaign: 'c1',
    first_ref_host: 'l.facebook.com',
    first_click_type: 'fbclid',
    first_landing_path: '/f/summer',
    fbc: `fb.1.${later}.IwAR0new`,
  });

  // Meta's own cookies win for fbc; fbp is the cookie or nothing.
  const withCookies = payloadFrom(s, 'landing', { fbc: 'fb.1.1765000000000.IwAR0cookie', fbp: 'fb.1.1765000000000.123456789' });
  assert.equal(withCookies.fbc, 'fb.1.1765000000000.IwAR0cookie');
  assert.equal(withCookies.fbp, 'fb.1.1765000000000.123456789');
  assert.equal(payloadFrom(s, 'landing', { fbc: 'junk', fbp: 'junk' }).fbc, `fb.1.${later}.IwAR0new`);
  assert.equal(payloadFrom(s, 'landing', { fbp: 'junk' }).fbp, undefined);
  assert.equal(payloadFrom(EMPTY, 'shop').fbp, undefined);

  // Never a full URL or a query string anywhere in what is sent.
  const json = JSON.stringify(withCookies);
  assert.ok(!json.includes('?') && !json.includes('://'));
});
