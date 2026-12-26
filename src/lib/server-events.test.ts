import { strict as assert } from 'node:assert';
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';
import { BATCH, contentsOf, flush, FLUSH_MS, pixelBoot, stepLines } from './server-events.ts';
import { handoff, MAX_BODY } from './server-events-edge.ts';
import { pixel } from './pixel.ts';

const VID = 'ab'.repeat(32);

type Fired = unknown[];
let fired: Fired[];
let sent: { url: string; body: { vid?: string; fbp?: string; fbc?: string; events: Record<string, unknown>[] } }[];
let listeners: Record<string, () => void>;

/** A page, as much of it as these files touch. */
function page(over: { server?: boolean; pixel?: boolean; blocked?: boolean; path?: string; cookie?: string; beacon?: boolean } = {}) {
  fired = [];
  sent = [];
  const doc = { cookie: over.cookie ?? '', referrer: '', visibilityState: 'visible', addEventListener: (n: string, f: () => void) => { listeners[n] = f; } };
  const loc = { href: `https://demo-shop.example${over.path ?? '/products/tee'}`, pathname: (over.path ?? '/products/tee').split('?')[0], hostname: 'demo-shop.example', protocol: 'https:' };
  const win = {
    location: loc,
    document: doc,
    addEventListener: (n: string, f: () => void) => { listeners[n] = f; },
    ...(over.pixel === false ? {} : { __rbPixelId: '999000222444' }),
    ...(over.server ? { __rbServer: 1, __rbVid: VID } : {}),
    ...(over.blocked || over.pixel === false ? {} : { fbq: (...a: unknown[]) => { fired.push(JSON.parse(JSON.stringify(a))); } }),
  };
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const take = (url: string, body: string) => { sent.push({ url, body: JSON.parse(body) }); return true; };
  for (const [name, value] of Object.entries({
    window: win, document: doc, location: loc, localStorage: storage, sessionStorage: storage,
    navigator: over.beacon === false ? {} : { sendBeacon: take },
    fetch: async (url: string, init: { body: string }) => { take(url, init.body); return new Response(null, { status: 204 }); },
  })) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

const real = { fetch: globalThis.fetch };
beforeEach(() => { listeners ??= {}; });
afterEach(() => { flush(); globalThis.fetch = real.fetch; });

const cart = [
  { product_id: 7, quantity: 1, variant_index: 0 },
  { product_id: 9, quantity: 3 },
  { product_id: 7, quantity: 2, variant_index: 1 },
];

test('a shop without server events fires exactly what it always fired, and hands nothing on', () => {
  page();
  pixel.viewContent({ id: 7, name: 'Tee', price: 500, currency: 'BDT', offer: 'tok' });
  pixel.addToCart({ id: 7, name: 'Tee', price: 33.335, quantity: 3, variant: 1 });
  pixel.initiateCheckout({ value: 900, numItems: 6, lines: stepLines(cart) });
  pixel.addPaymentInfo({ value: 960, lines: stepLines(cart), zone: 'inside_city' });
  pixel.purchase({ orderNumber: 'A1', value: 960, numItems: 6, contentIds: ['7', '9', '7'], metaEventId: 'Purchase_1_A1', metaContents: [{ id: '7', quantity: 3, item_price: 1 }] });
  flush();

  assert.deepEqual(fired.map((a) => a.slice(0, 4)), [
    ['trackSingle', '999000222444', 'ViewContent', { content_ids: ['7'], content_name: 'Tee', content_type: 'product', value: 500, currency: 'BDT' }],
    ['trackSingle', '999000222444', 'AddToCart', { content_ids: ['7'], content_name: 'Tee', content_type: 'product', value: 100.005, currency: 'BDT' }],
    ['trackSingle', '999000222444', 'InitiateCheckout', { value: 900, num_items: 6, currency: 'BDT' }],
    ['trackSingle', '999000222444', 'AddPaymentInfo', { value: 960, currency: 'BDT' }],
    ['trackSingle', '999000222444', 'Purchase', { content_ids: ['7', '9', '7'], value: 960, num_items: 6, currency: 'BDT', order_id: 'A1' }],
  ]);
  assert.deepEqual(sent, []);
});

test('with server events each step goes both ways under one id, with the products named alike', () => {
  page({ server: true, cookie: `x=1; rbd_vid=${VID}; _fbp=fb.1.1700000000000.99; _fbc=fb.1.1700000000001.AbC_d-1` });
  pixel.viewContent({ id: 7, name: 'Tee', price: 500 });
  pixel.addToCart({ id: 7, name: 'Tee', price: 33.335, quantity: 3, variant: 1 });
  pixel.initiateCheckout({ value: 900, numItems: 6, lines: stepLines(cart) });
  pixel.addPaymentInfo({ value: 960, lines: stepLines(cart), zone: 'inside_city' });
  assert.equal(sent.length, 0, 'not one call a step');
  flush();

  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, '/api/e');
  assert.equal(sent[0].body.vid, VID);
  assert.equal(sent[0].body.fbp, 'fb.1.1700000000000.99');
  assert.equal(sent[0].body.fbc, 'fb.1.1700000000001.AbC_d-1', 'its letters as they are');
  const events = sent[0].body.events;
  assert.deepEqual(events.map((e) => [e.n, e.i]), fired.map((a) => [a[2], (a[4] as { eventID: string }).eventID]));
  assert.deepEqual(events.map((e) => e.c), [[[7, 1]], [[7, 3, 1]], [[7, 1, 0], [9, 3], [7, 2, 1]], [[7, 1, 0], [9, 3], [7, 2, 1]]]);
  assert.deepEqual(events.map((e) => e.z), [undefined, undefined, undefined, 'inside_city']);
  assert.ok(events.every((e) => e.p === '/products/tee' && e.a === 0 && !('value' in e)));

  const contents = [{ id: '7', quantity: 3 }, { id: '9', quantity: 3 }];
  assert.deepEqual(contentsOf(stepLines(cart)), contents);
  assert.deepEqual(fired[2][3], { value: 900, num_items: 6, currency: 'BDT', content_type: 'product', content_ids: ['7', '9'], contents });
  assert.deepEqual(fired[3][3], { value: 960, currency: 'BDT', content_type: 'product', content_ids: ['7', '9'], contents });
  assert.equal((fired[1][3] as { value: number }).value, 100.01, 'whole paisa, as the server says it');
});

test('a sale repeats the server\'s own list and is never handed on', () => {
  page({ server: true });
  const metaContents = [{ id: '7', quantity: 3, item_price: 500 }];
  pixel.purchase({ orderNumber: 'A1', value: 1500, numItems: 3, contentIds: ['7', '7'], metaEventId: 'Purchase_1_A1', metaContents });
  pixel.pageView();
  flush();
  assert.deepEqual(fired[0].slice(2), ['Purchase', { content_type: 'product', content_ids: ['7'], contents: metaContents, value: 1500, currency: 'BDT', order_id: 'A1' }, { eventID: 'Purchase_1_A1' }]);
  assert.deepEqual(sent, []);
});

test('a blocked pixel still hands the step on', () => {
  page({ server: true, blocked: true });
  pixel.viewContent({ id: 7, name: 'Tee', price: 500 });
  flush();
  assert.equal(fired.length, 0);
  assert.equal(sent[0].body.events[0].n, 'ViewContent');
});

test('a page without our pixel (a preview, a closed shop) hands nothing on', () => {
  page({ pixel: false });
  pixel.viewContent({ id: 7, name: 'Tee', price: 500 });
  flush();
  assert.deepEqual(sent, []);
});

test('leaving the page sends what waits; a second alone does too; a long run is cut in batches', async () => {
  page({ server: true });
  pixel.addToCart({ id: 7, name: 'Tee', price: 1, quantity: 1 });
  listeners.pagehide();
  assert.equal(sent.length, 1);
  pixel.viewContent({ id: 7, name: 'Tee', price: 1 });
  await new Promise((done) => setTimeout(done, FLUSH_MS + 150));
  assert.equal(sent.length, 2);
  assert.equal(sent[1].body.events[0].a, 1, 'a second ago');
  for (let i = 0; i < BATCH + 1; i++) pixel.viewContent({ id: 7, name: 'Tee', price: 1 });
  assert.deepEqual([sent.length, sent[2].body.events.length], [3, BATCH]);
});

test('no beacon in this browser: a plain request; a private offer\'s address and token', () => {
  page({ server: true, beacon: false, path: '/offer/AbC123xyz?phone=01712345678' });
  pixel.viewContent({ id: 7, name: 'Tee', price: 1, offer: 'AbC123xyz' });
  flush();
  assert.deepEqual([sent[0].body.events[0].p, sent[0].body.events[0].o], ['/offer', 'AbC123xyz']);
  assert.ok(!JSON.stringify(sent).includes('01712345678'));
});

test('something broken never reaches the shop', () => {
  page({ server: true });
  Object.defineProperty(globalThis, 'navigator', { value: { sendBeacon: () => { throw new Error('no'); } }, configurable: true, writable: true });
  pixel.viewContent({ id: 7, name: 'Tee', price: 1 });
  assert.doesNotThrow(flush);
});

test('the boot script: as it always was, or with one lasting visitor id', () => {
  assert.equal(pixelBoot('999', false), `window.__rbPixelId="999";fbq('init',"999");fbq('trackSingle',"999",'PageView');`);

  const run = (cookie: string, blocked = false) => {
    let jar = cookie;
    const calls: unknown[][] = [];
    const doc = blocked
      ? { get cookie(): string { throw new Error('blocked'); } }
      : { get cookie() { return jar; }, set cookie(v: string) { jar = (jar ? `${jar}; ` : '') + v.split(';')[0]; written.push(v); } };
    const written: string[] = [];
    const win: Record<string, unknown> = {};
    new Function('window', 'document', 'location', 'fbq', pixelBoot('999', true))(win, doc, { protocol: 'https:' }, (...a: unknown[]) => calls.push(a));
    return { win, calls, written };
  };
  const first = run('a=b');
  const id = first.win.__rbVid as string;
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.deepEqual(first.calls, [['init', '999', { external_id: id }], ['trackSingle', '999', 'PageView']]);
  assert.deepEqual(first.written, [`rbd_vid=${id}; Max-Age=15552000; Path=/; SameSite=Lax; Secure`]);
  assert.equal(first.win.__rbServer, 1);

  const again = run(`a=b; rbd_vid=${id}; c=d`);
  assert.equal(again.win.__rbVid, id);
  assert.deepEqual(again.written, [], 'kept, never renewed');
  assert.notEqual(run('rbd_vid=short').win.__rbVid, 'short');
  const none = run('', true);
  assert.equal(none.win.__rbVid, '');
  assert.deepEqual(none.calls[0], ['init', '999'], 'cookies blocked: no id');
});

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request('https://demo-shop.example/api/e', {
    method: 'POST',
    body,
    headers: { origin: 'https://demo-shop.example', 'user-agent': 'Phone', 'cf-connecting-ip': '103.4.145.10', ...headers },
  });

test('the worker adds what it knows and signs exactly what it passes on', async () => {
  const passed = await handoff(post(JSON.stringify({ vid: VID, fbp: 'p', events: [{ n: 'ViewContent' }], ip: '1.1.1.1', host: 'evil.test', ts: 1, value: 5 })), 'key', 1_800_000_000_999);
  assert.ok(passed);
  assert.deepEqual(JSON.parse(passed.body), { vid: VID, fbp: 'p', events: [{ n: 'ViewContent' }], ts: 1_800_000_000, ip: '103.4.145.10', ua: 'Phone', host: 'demo-shop.example' });
  assert.equal(passed.signature, createHmac('sha256', 'key').update(passed.body).digest('hex'));
});

test('the worker passes on nothing that is not its own page\'s batch', async () => {
  const good = JSON.stringify({ events: [{}] });
  for (const [what, request, key] of [
    ['no key', post(good), undefined],
    ['another site', post(good, { origin: 'https://evil.test' }), 'key'],
    ['no origin', post(good, { origin: 'null' }), 'key'],
    ['no JSON', post('x'), 'key'],
    ['nothing', post(''), 'key'],
    ['no events', post('{"events":1}'), 'key'],
    ['null', post('null'), 'key'],
    ['too big', post(JSON.stringify({ events: [], pad: 'x'.repeat(MAX_BODY) })), 'key'],
  ] as const) assert.equal(await handoff(request, key, 1), null, what);
});
