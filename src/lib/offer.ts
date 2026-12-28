/**
 * Private offer links (myapp ProductOfferLinks): a product at an offer price
 * through a secret address, /offer/<token>, that the shop sends to the people
 * it chooses. A link may have a second, short address too (/offer/eid-3kg,
 * myapp OfferShortLinks); everything here takes either, and calls it the
 * token. The token IS the secret, so:
 *
 *  - it is never put in a canonical, og:url or JSON-LD (Base `privateAddress`);
 *  - the order carries it as `offer_token`, and the `funnel_url` it reports is
 *    built without it (withoutOfferToken) — the API does so again;
 *  - the API prices the order from the link and refuses it (offer_ended /
 *    offer_phone_not_allowed / offer_cart_mixed) rather than ever placing it at
 *    the ordinary price. This page never falls back to the ordinary product.
 */
import type { FunnelBlockConfig, FunnelProduct, ProductVariant, VariantAxisLabels } from './types';
import { sizeOptions } from './variants.ts';

/**
 * Every fixed line of the offer page, in Bangla (the owner's call). What the
 * shop typed — the product's name and description, its page's blocks — is
 * shown as written.
 */
export const OFFER_COPY = {
  badge: 'বিশেষ অফার',
  pctOff: '% ছাড়',
  from: 'থেকে',
  ends: 'অফার শেষ হবে',
  listedOnly: 'এই অফারটি শুধু যাঁদের পাঠানো হয়েছে তাঁদের জন্য। যে মোবাইল নম্বরে অফারটি পেয়েছেন, সেই নম্বর দিয়ে অর্ডার করুন।',
  heading: 'অফার মূল্যে এখনই অর্ডার করুন',
  button: 'অর্ডার কনফার্ম করুন',
  cta: 'অর্ডার করুন',
  days: 'দিন',
  timeLeft: 'অফার শেষ হতে বাকি',
  endedTitle: 'অফারটি শেষ হয়েছে',
  endedBody: 'এই অফারটি এখন আর পাওয়া যাচ্ছে না।',
  endedHome: 'শপে যান',
  /** Beside an option the shop also sells here at its ordinary price. */
  normalPrice: 'এই দাম অফারের নয়',
} as const;

/** The API's own check on a long token's shape (ProductOfferLinks::looksLikeToken):
 *  exactly 32 letters and digits, capitals and small letters told apart. */
export function isOfferToken(token: unknown): token is string {
  if (typeof token !== 'string' || token.length !== 32) return false;
  for (let i = 0; i < token.length; i++) {
    const c = token.charCodeAt(i);
    const digit = c >= 48 && c <= 57;
    const upper = c >= 65 && c <= 90;
    const lower = c >= 97 && c <= 122;
    if (!digit && !upper && !lower) return false;
  }
  return true;
}

/** A short ending's shape (OfferShortLinks::isEnding), in any case: 4 to 30
 *  letters, digits and hyphens, a letter among them, no hyphen at either end. */
const SHORT_CODE = /^(?=[0-9-]*[a-z])[a-z0-9][a-z0-9-]{2,28}[a-z0-9]$/i;

/** What ends the sentence an address stands in: phones make it part of the link. */
const CLOSING_MARKS = '.,)!?।';

/**
 * The token of an address, long or short, as the API is asked about it; '' =
 * neither shape, nothing to ask about. A short one is written in small letters
 * whatever was typed; one closing mark behind either is not part of it. A
 * comma or a question mark an app wrote as %2C / %3F reaches the page so.
 */
export function offerToken(raw: unknown): string {
  if (typeof raw !== 'string' || raw === '') return '';
  const typed = raw.replace(/%(?:2C|3F)$/i, '?');
  const code = CLOSING_MARKS.includes(typed[typed.length - 1]) ? typed.slice(0, -1) : typed;
  if (SHORT_CODE.test(code)) return code.toLowerCase();
  return isOfferToken(code) ? code : '';
}

/**
 * The page's address without the token (`/offer/<token>?a=b` → `/offer?a=b`),
 * for the order's `funnel_url`. Built anew, as the API does
 * (ProductOfferLinks::withoutToken), never by cutting the token out: a short
 * one may be a word of the host ("shop"), and stand in capitals in the
 * address. Only a long one is also cut out of the query. An address that does
 * not read is not reported. No token (a landing page) = the address as it is.
 */
export function withoutOfferToken(href: string, token?: string): string | undefined {
  if (!token) return href;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  const query = isOfferToken(token) ? url.search.split(token).join('') : url.search;
  return `${url.origin}${url.pathname === '/' ? '/' : '/offer'}${query === '?' ? '' : query}`;
}

export type OfferVariant = {
  index: number;
  label: string;
  color: string | null;
  size: string | null;
  weight: string | null;
  /** The offer price; null = this pack is not on the offer (cannot be ordered here). */
  price: number | null;
  regular_price: number | null;
  on_offer: boolean;
  stock: number | null;
  in_stock: boolean;
  is_default: boolean;
  image_url: string | null;
  free_delivery?: 'all' | 'inside_city' | null;
  /** Not on the offer, but the shop sells it here too, at this ordinary price. Absent = not sold here. */
  sell_price?: number | null;
};

/** GET /storefronts/{slug}/offers/{token} → data (StorefrontOfferController). */
export type OfferData = {
  /** ISO time the offer ends, null = no end date. */
  ends_at: string | null;
  /** Only the phone numbers the shop listed can order. */
  only_listed_phones: boolean;
  currency: string;
  product: {
    id: number;
    name: string;
    /** The offer price (the lowest one when the product has variants). */
    price: number;
    regular_price: number;
    currency: string;
    image_url: string | null;
    gallery_urls: string[];
    description_html: string | null;
    variants: OfferVariant[];
    variant_axis_labels?: VariantAxisLabels | null;
    in_stock: boolean;
    stock: number | null;
    free_delivery?: 'all' | 'inside_city' | null;
  };
  /**
   * The page the shop chose for this link: the blocks of one of its landing
   * pages (myapp OfferDesigns). A skin only: it carries no price. Null, or
   * absent from an older API = the simple page.
   */
  design?: { config: FunnelBlockConfig } | null;
  /** The shop's own lines for the simple page (myapp OfferText). Plain text: written as text, never as HTML. */
  page_text?: string | null;
  /** Set when the shop itself is looking (`?preview=`), also before the link starts or while it is off. */
  preview?: { state: 'live' | 'off' | 'scheduled' } | null;
};

/** The blocks of a landing page that can be drawn on an offer page. Related products are not: they sell at ordinary prices. */
const OFFER_BLOCKS = [
  'hero', 'benefits', 'gallery', 'price', 'urgency', 'order_form', 'why_us',
  'reviews', 'certifications', 'video', 'faq', 'trust_badges',
] as const;

/** Blocks a landing page saved before they existed may lack. */
const OPTIONAL_BLOCKS: readonly string[] = ['certifications', 'video'];

/** Blocks the page reads a list of without asking (`config.x.items.length`). */
const LIST_OF: Record<string, string> = {
  benefits: 'items', why_us: 'items', faq: 'items', trust_badges: 'items', gallery: 'image_urls',
};

const NUMBER_FIELDS: readonly string[] = ['bg_gradient_angle', 'countdown_minutes'];

const FLAG_FIELDS: readonly string[] = ['visible', 'featured'];

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * One value as the blocks may read it: they call `.trim()` on a text and
 * `.map()` on a list without asking, and one that throws takes the whole page
 * down. A number where a text belongs is written out, anything else that does
 * not belong is left out.
 */
function field(key: string, value: unknown): unknown {
  if (key === 'items') {
    return Array.isArray(value)
      ? value.filter((item) => typeof item === 'string' || isFields(item)).map((item) => (isFields(item) ? fields(item) : item))
      : undefined;
  }
  if (key.endsWith('_urls')) {
    return Array.isArray(value) ? value.filter((url) => typeof url === 'string' && url !== '') : undefined;
  }
  if (FLAG_FIELDS.includes(key)) return Boolean(value);
  if (NUMBER_FIELDS.includes(key)) return typeof value === 'number' ? value : undefined;
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' || value === null ? value : undefined;
}

function fields(block: Fields): Fields {
  return Object.fromEntries(Object.entries(block).map(([key, value]) => [key, field(key, value)]));
}

/**
 * The design an offer page is drawn with, or null for the simple page (none
 * chosen, an older API, or blocks this build cannot read: a page that does
 * not draw sells nothing). Made fit for an offer here:
 *  - the order form is always shown, once, whatever the landing page hides;
 *  - a button or heading left blank gets the offer page's own Bangla line;
 *  - no related products, and no countdown from the builder's minutes, which
 *    start again for every visitor (the page counts to `ends_at`).
 */
export function offerDesign(offer: OfferData): FunnelBlockConfig | null {
  const raw: unknown = offer.design?.config;
  if (!isFields(raw) || !Array.isArray(raw.section_order)) return null;

  const clean: Record<string, Fields> = {};
  for (const key of OFFER_BLOCKS) {
    const block = raw[key];
    if (isFields(block)) clean[key] = fields(block);
    else if (!OPTIONAL_BLOCKS.includes(key)) return null;
    if (LIST_OF[key] && !Array.isArray(clean[key][LIST_OF[key]])) return null;
  }

  const order = [...new Set<string>(raw.section_order)].filter((key) => (OFFER_BLOCKS as readonly string[]).includes(key));
  if (!order.includes('order_form')) order.push('order_form');

  const { hero, order_form: form } = clean;
  return {
    ...clean,
    section_order: order,
    animate: raw.animate !== false,
    font: raw.font === 'bengali' ? 'bengali' : 'default',
    button_bg: typeof raw.button_bg === 'string' ? raw.button_bg : '',
    button_text: typeof raw.button_text === 'string' ? raw.button_text : '',
    hero: { ...hero, cta_label: hero.cta_label || OFFER_COPY.cta },
    urgency: { ...clean.urgency, countdown_minutes: 0 },
    order_form: {
      ...form,
      visible: true,
      heading: form.heading || OFFER_COPY.heading,
      button_label: form.button_label || OFFER_COPY.button,
    },
  } as unknown as FunnelBlockConfig;
}

/**
 * The urgency block as an offer page draws it, or null for none. The page's
 * own timer brings its own line when the shop wrote none, and only on a link
 * with an end: without one there is nothing to count and nothing to say.
 */
export function offerUrgency(config: FunnelBlockConfig['urgency'], endsAt: string | null): FunnelBlockConfig['urgency'] | null {
  if (config.headline) return config;
  if (endsAt) return { ...config, headline: OFFER_COPY.timeLeft };
  return config.stock_text ? { ...config, headline: config.stock_text, stock_text: '' } : null;
}

/** Whether the price shown is only the cheapest option's ("৳900 থেকে"). An option sold here at its ordinary price is no part of the offer. */
export function offerPriceIsFrom(product: FunnelProduct): boolean {
  return product.variants.some((v) => !v.normal_price && v.price !== product.price);
}

/** The shop's own text, or null when there is nothing to show (none, an older API). */
export function offerPageText(offer: OfferData): string | null {
  const text: unknown = offer.page_text;
  return typeof text === 'string' && text.trim() !== '' ? text.trim() : null;
}

/**
 * The words of an offer's one option ("Red · 3 KG"), said in place of a picker
 * with a single button. Said, not dropped: a page design's own headline stands
 * where the product's name would, and nothing else names the pack. A list of
 * sizes is left out: the size choice follows it. "1,000 g" is no list, as
 * the API reads it (OfferOptions::members). Null = nothing to say.
 */
export function offerOptionWords(variant: ProductVariant): string | null {
  const sizes = sizeOptions(variant.size).length > 0 && !/\p{Nd},\p{Nd}/u.test(variant.size ?? '');
  const words = [variant.color, sizes ? null : variant.size, variant.weight]
    .map((word) => String(word ?? '').trim())
    .filter((word) => word !== '');
  if (words.length > 0) return words.join(' · ');
  const label = sizes ? '' : variant.label.trim();
  return label === '' || label === '—' ? null : label;
}

/** The page's `preview` value when it has the API's shape (until-design-signature), else null: not asked about. */
export function offerPreview(value: string | null): string | null {
  return value !== null && /^[0-9]{1,12}-[0-9]{1,18}-[a-f0-9]{40}$/.test(value) ? value : null;
}

/** "৩ দিন ০৫:১২:০৯" until the link's own last moment, at `now` (ms); null = no end date. Never under zero. */
export function offerTimeLeft(endsAt: string | null, now: number): string | null {
  if (!endsAt) return null;
  const end = new Date(endsAt).getTime();
  if (Number.isNaN(end)) return null;
  const left = Math.max(0, Math.floor((end - now) / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  const days = Math.floor(left / 86400);
  const clock = `${two(Math.floor((left % 86400) / 3600))}:${two(Math.floor((left % 3600) / 60))}:${two(left % 60)}`;
  return bnDigits(days > 0 ? `${days} ${OFFER_COPY.days} ${clock}` : clock);
}

/**
 * The offer as the order form's product: each pack at its offer price with
 * the ordinary price as the struck-through `compare_at_price`. Packs that are
 * not on the offer are left out (the API would refuse them), unless the shop
 * sells them here at their ordinary price (`sell_price`): those are marked
 * `normal_price`, strike nothing through and are never the one picked first.
 * Null when no pack is on the offer — the page then says it has ended.
 */
export function offerAsFunnelProduct(offer: OfferData): FunnelProduct | null {
  const p = offer.product;
  const variants: ProductVariant[] = p.variants.flatMap((v) => {
    const onOffer = v.on_offer && v.price !== null && v.price > 0;
    const price = onOffer ? v.price : v.on_offer ? null : v.sell_price;
    if (typeof price !== 'number' || !(price > 0)) return [];
    return [{
      index: v.index,
      label: v.label,
      color: v.color,
      size: v.size,
      weight: v.weight,
      price,
      // Its own price when it is not on the offer: null would fall back to
      // the offer's struck-through price in the picker (views/funnel.tsx).
      compare_at_price: !onOffer ? price : v.regular_price !== null && v.regular_price > price ? v.regular_price : null,
      stock: v.stock,
      in_stock: v.in_stock,
      is_default: false,
      image_url: v.image_url,
      free_delivery: v.free_delivery ?? null,
      ...(onOffer ? {} : { normal_price: true as const }),
    }];
  });
  const offered = variants.filter((v) => !v.normal_price);

  if (p.variants.length > 0 && offered.length === 0) return null;
  if (!(p.price > 0)) return null;

  // The shop's default pack only when it is on the offer; else the first.
  const def = p.variants.find((v) => v.is_default);
  const pick = offered.find((v) => v.index === def?.index) ?? offered[0];
  if (pick) pick.is_default = true;

  return {
    id: p.id,
    slug: '',
    name: p.name,
    price: p.price,
    compare_at_price: p.regular_price > p.price ? p.regular_price : null,
    currency: p.currency || offer.currency,
    image_url: p.image_url,
    gallery_urls: p.gallery_urls ?? [],
    variants,
    variant_axis_labels: p.variant_axis_labels ?? null,
    in_stock: variants.length > 0 ? variants.some((v) => v.in_stock) : p.in_stock,
    free_delivery: p.free_delivery ?? null,
    reviews: { count: 0, average: null, items: [] },
  };
}

/** "Offer ends 30 Nov 2026" — the last day on the shop's (Dhaka) calendar. */
export function offerEndsLabel(endsAt: string | null): string | null {
  if (!endsAt) return null;
  const d = new Date(endsAt);
  if (Number.isNaN(d.getTime())) return null;
  try {
    // The day in Dhaka, read as plain numbers (every ICU build has those),
    // then written out in Bangla here: never trust a runtime's 'bn' locale
    // data to be there (a missing one falls back to English in silence).
    const parts = new Intl.DateTimeFormat('en-GB', {
      day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'Asia/Dhaka',
    }).formatToParts(d);
    const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const day = part('day');
    const month = part('month');
    const year = part('year');
    if (!day || !month || !year || month > 12) return null;
    return `${bnDigits(day)} ${BN_MONTHS[month - 1]} ${bnDigits(year)}`;
  } catch {
    return null;
  }
}

const BN_MONTHS = [
  'জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন',
  'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর',
] as const;

/** 2026 → ২০২৬ */
export function bnDigits(n: number | string): string {
  return String(n).replace(/[0-9]/g, (c) => '০১২৩৪৫৬৭৮৯'[Number(c)]);
}

/**
 * The order API's offer refusals, in Bangla, by code. The API's own messages
 * are English and stay as they are; the offer page shows these instead. Any
 * other code is not an offer refusal (null: the form's usual handling).
 */
export const OFFER_REFUSALS: Record<string, string> = {
  offer_ended: 'দুঃখিত, এই অফারটি শেষ হয়ে গেছে।',
  offer_phone_not_allowed:
    'এই অফারটি শুধু যাঁদের পাঠানো হয়েছে তাঁদের জন্য। যে মোবাইল নম্বরে অফারটি পেয়েছেন, সেই নম্বরটি দিন।',
  offer_cart_mixed: 'এই অফারে শুধু এই পণ্যটিই অর্ডার করা যায়। অন্য পণ্য আলাদা করে অর্ডার করুন।',
};

export function offerRefusalText(code: string | undefined): string | null {
  return code && Object.prototype.hasOwnProperty.call(OFFER_REFUSALS, code) ? OFFER_REFUSALS[code] : null;
}
