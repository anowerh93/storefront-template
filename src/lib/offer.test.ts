import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OFFER_COPY,
  offerAsFunnelProduct,
  offerDesign,
  offerPreview,
  offerPriceIsFrom,
  offerUrgency,
  offerTimeLeft,
  withoutOfferToken,
  type OfferData,
} from './offer.ts';

const product = (over: object = {}) => ({
  id: 7, name: 'Test Kettle', price: 1111, regular_price: 1500, currency: 'BDT', image_url: null, gallery_urls: [],
  description_html: null, variants: [], in_stock: true, stock: 5, ...over,
});

const ALL = [
  'hero', 'benefits', 'gallery', 'price', 'urgency', 'order_form', 'why_us', 'reviews',
  'certifications', 'video', 'faq', 'trust_badges', 'related_products',
];

/** A landing page's config as the API sends it, every block shown. */
const config = (over: Record<string, unknown> = {}) => ({
  section_order: ALL,
  font: 'default',
  hero: { visible: true, eyebrow: '', headline: 'Hello', subheadline: '', image_url: null, cta_label: 'Buy now' },
  benefits: { visible: true, title: '', items: [{ title: 'a' }] },
  gallery: { visible: true, image_urls: [] },
  price: { visible: true, note: '' },
  urgency: { visible: true, headline: 'Hurry', stock_text: '', countdown_minutes: 45 },
  order_form: { visible: true, heading: 'Order', button_label: 'Send' },
  why_us: { visible: true, title: '', items: [] },
  reviews: { visible: true, title: '', screenshot_urls: [] },
  certifications: { visible: true, title: '', image_urls: [] },
  video: { visible: true, title: '', youtube_id: null },
  faq: { visible: true, items: [] },
  trust_badges: { visible: true, items: [] },
  related_products: { visible: true, heading: 'More', product_ids: [1] },
  ...over,
});

const offer = (cfg?: unknown, over: object = {}): OfferData => ({
  ends_at: null, only_listed_phones: false, currency: 'BDT', product: product() as OfferData['product'],
  ...(cfg === undefined ? {} : { design: { config: cfg } }), ...over,
}) as OfferData;

test('no design, an older API or an unreadable one = the simple page', () => {
  assert.equal(offerDesign(offer()), null);
  assert.equal(offerDesign(offer(undefined, { design: null })), null);
  for (const bad of [null, 'x', {}, { section_order: 'hero' }, config({ hero: null }), config({ hero: [] }), config({ faq: { items: 'x' } }), config({ benefits: undefined }), config({ gallery: { image_urls: 'x' } })]) {
    assert.equal(offerDesign(offer(bad)), null, JSON.stringify(bad)?.slice(0, 60));
  }
});

test('a design keeps the shop\'s order and words, without related products or a restarting countdown', () => {
  const d = offerDesign(offer(config()))!;
  assert.deepEqual(d.section_order, ALL.filter((k) => k !== 'related_products'));
  assert.equal(d.related_products, undefined);
  assert.equal(d.urgency.countdown_minutes, 0);
  assert.equal(d.hero.cta_label, 'Buy now');
  assert.equal(d.order_form.heading, 'Order');
  assert.equal(d.order_form.button_label, 'Send');
});

test('the order form is always there, and blank lines get the offer\'s own Bangla ones', () => {
  const d = offerDesign(offer(config({
    section_order: ['hero', 'faq', 'no_such_block'],
    hero: { visible: true, headline: '', cta_label: '' },
    order_form: { visible: false, heading: '', button_label: '' },
  })))!;
  assert.deepEqual(d.section_order, ['hero', 'faq', 'order_form']);
  assert.equal(d.order_form.visible, true);
  assert.equal(d.order_form.heading, OFFER_COPY.heading);
  assert.equal(d.order_form.button_label, OFFER_COPY.button);
  assert.equal(d.hero.cta_label, OFFER_COPY.cta);
});

test('the urgency block speaks of an end only on a link that has one', () => {
  const block = (headline: string, stock_text = '') => ({ visible: true, headline, stock_text, countdown_minutes: 0 });
  const end = '2027-01-05T17:59:59Z';
  assert.equal(offerUrgency(block(''), null), null);
  assert.equal(offerUrgency(block(''), end)?.headline, OFFER_COPY.timeLeft);
  assert.deepEqual(offerUrgency(block('', 'Only 5 left'), null), block('Only 5 left'));
  // The shop's own words stay the shop's.
  assert.deepEqual(offerUrgency(block('Hurry', 'Only 5 left'), null), block('Hurry', 'Only 5 left'));
  assert.deepEqual(offerUrgency(block('Hurry'), end), block('Hurry'));
});

test('a block is drawn once, and an old page without the newer blocks still draws', () => {
  const d = offerDesign(offer(config({ section_order: ['hero', 'order_form', 'hero', 'order_form', 3, null], certifications: undefined, video: null })))!;
  assert.deepEqual(d.section_order, ['hero', 'order_form']);
  assert.equal(d.certifications, undefined);
  assert.equal(d.video, undefined);
});

test('a value the blocks would trip over is written out or left out', () => {
  const d = offerDesign(offer(config({
    button_bg: 123,
    button_text: ['x'],
    hero: { visible: true, headline: 5, subheadline: { a: 1 }, cta_label: { a: 1 }, bg_type: 'color', bg_color: ['#000'], bg_gradient_angle: '90', image_url: null },
    benefits: { visible: true, title: 'T', items: [null, 'plain', { title: 5, body: ['x'], featured: 0 }, { title: true, featured: true }, 7] },
    why_us: { visible: true, title: '', items: [null, { title: 'w', body: 'b' }] },
    faq: { visible: 0, items: [null, { q: 'q', a: 'a' }] },
    trust_badges: { visible: true, items: [null, { icon: 'truck', title: 5 }] },
    gallery: { visible: true, image_urls: ['/a.webp', null, 4, ''] },
    reviews: { visible: true, title: '', screenshot_urls: 'x' },
    certifications: { visible: true, title: '', image_urls: 'x' },
    order_form: { visible: true, heading: { a: 1 }, button_label: 7 },
  })))!;
  assert.equal(d.button_bg, '');
  assert.equal(d.button_text, '');
  assert.equal(d.hero.headline, '5');
  assert.equal(d.hero.subheadline, undefined);
  assert.equal(d.hero.cta_label, OFFER_COPY.cta);
  assert.equal(d.hero.bg_color, undefined);
  assert.equal(d.hero.bg_gradient_angle, undefined);
  assert.equal(d.hero.image_url, null);
  assert.deepEqual(d.benefits.items, ['plain', { title: '5', body: undefined, featured: false }, { title: undefined, featured: true }]);
  assert.deepEqual(d.why_us.items, [{ title: 'w', body: 'b' }]);
  assert.deepEqual(d.faq.items, [{ q: 'q', a: 'a' }]);
  assert.equal(d.faq.visible, false);
  assert.deepEqual(d.trust_badges.items, [{ icon: 'truck', title: '5' }]);
  assert.deepEqual(d.gallery.image_urls, ['/a.webp']);
  assert.equal(d.reviews.screenshot_urls, undefined);
  assert.equal(d.certifications?.image_urls, undefined);
  assert.equal(d.order_form.heading, OFFER_COPY.heading);
  assert.equal(d.order_form.button_label, '7');
});

test('a design the builder saved comes through as saved', () => {
  const hero = { visible: true, layout: 'split', eyebrow: 'e', headline: '<strong>h</strong>', headline_style: 'plain', subheadline: 's', image_url: '/h.webp', slide_urls: ['/1.webp'], cta_label: 'Buy', bg_type: 'gradient', bg_color: '#fff', bg_gradient_from: '#000', bg_gradient_to: '#111', bg_gradient_angle: 90, bg_image_url: null };
  const d = offerDesign(offer(config({ hero, font: 'bengali', animate: false, button_bg: '#be185d', button_text: '#fff' })))!;
  assert.deepEqual(d.hero, hero);
  assert.deepEqual([d.font, d.animate, d.button_bg, d.button_text], ['bengali', false, '#be185d', '#fff']);
});

test('the landing page\'s own object is left as it was', () => {
  const cfg = config();
  offerDesign(offer(cfg));
  assert.equal(cfg.urgency.countdown_minutes, 45);
  assert.equal(cfg.section_order.length, ALL.length);
});

test('the countdown runs to the real end only, in Bangla, and stops at zero', () => {
  const end = '2026-12-31T17:59:59.000Z';
  const at = (seconds: number) => new Date(end).getTime() - seconds * 1000;
  assert.equal(offerTimeLeft(end, at(3 * 86400 + 5 * 3600 + 12 * 60 + 9)), '৩ দিন ০৫:১২:০৯');
  assert.equal(offerTimeLeft(end, at(59)), '০০:০০:৫৯');
  assert.equal(offerTimeLeft(end, at(-500)), '০০:০০:০০');
  assert.equal(offerTimeLeft(null, 0), null);
  assert.equal(offerTimeLeft('not a date', 0), null);
});

test('only a preview value of the API\'s shape is passed on', () => {
  const good = `1798000000-12-${'a'.repeat(40)}`;
  assert.equal(offerPreview(good), good);
  for (const bad of [null, '', '1', `${good}x`, `${good}&a=b`, `1-1-${'A'.repeat(40)}`]) assert.equal(offerPreview(bad), null);
});

test('the product the blocks are given carries the offer\'s prices only', () => {
  const p = offerAsFunnelProduct(offer(config()))!;
  assert.equal(p.price, 1111);
  assert.equal(p.compare_at_price, 1500);
  assert.equal(p.quantity_pricing, undefined);
  const v = (index: number, price: number | null, regular: number) => ({
    index, label: `v${index}`, color: null, size: null, weight: null, price, regular_price: regular, on_offer: price !== null,
    stock: 3, in_stock: true, is_default: false, image_url: null,
  });
  const packs = offerAsFunnelProduct(offer(config(), { product: product({ variants: [v(0, 900, 1000), v(1, null, 50), v(2, 1080, 1200)] }) }))!;
  assert.deepEqual(packs.variants.map((x) => x.price), [900, 1080]);
  assert.equal(offerPriceIsFrom(packs), true);
  assert.equal(offerPriceIsFrom(p), false);
  assert.equal(offerAsFunnelProduct(offer(config(), { product: product({ variants: [v(1, null, 50)] }) })), null);
});

test('the token is taken out of the address an order reports, also beside a preview', () => {
  const token = 'aB3'.repeat(10) + 'xY';
  assert.equal(withoutOfferToken(`https://shop.example/offer/${token}`, token), 'https://shop.example/offer');
  assert.ok(!withoutOfferToken(`https://shop.example/offer/${token}?preview=1-1-a#funnel-order`, token).includes(token));
});
