import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OFFER_COPY,
  offerAsFunnelProduct,
  offerDesign,
  offerPreview,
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
  for (const bad of [null, 'x', {}, { section_order: 'hero' }, config({ hero: null }), config({ faq: { items: 'x' } }), config({ benefits: undefined })]) {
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

test('every price a block shows is the offer\'s', () => {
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
  assert.equal(offerAsFunnelProduct(offer(config(), { product: product({ variants: [v(1, null, 50)] }) })), null);
});

test('the token is taken out of the address an order reports, also beside a preview', () => {
  const token = 'aB3'.repeat(10) + 'xY';
  assert.equal(withoutOfferToken(`https://shop.example/offer/${token}`, token), 'https://shop.example/offer');
  assert.ok(!withoutOfferToken(`https://shop.example/offer/${token}?preview=1-1-a#funnel-order`, token).includes(token));
});
