/**
 * Private offer links (myapp ProductOfferLinks): a product at an offer price
 * through a secret address, /offer/<token>, that the shop sends to the people
 * it chooses. The token IS the secret, so:
 *
 *  - it is never put in a canonical, og:url or JSON-LD (Base `privateAddress`);
 *  - the order carries it as `offer_token`, and the `funnel_url` it reports is
 *    stripped of it (withoutOfferToken) — the API strips it again;
 *  - the API prices the order from the link and refuses it (offer_ended /
 *    offer_phone_not_allowed / offer_cart_mixed) rather than ever placing it at
 *    the ordinary price. This page never falls back to the ordinary product.
 */
import type { FunnelBlockConfig, FunnelProduct, ProductVariant, VariantAxisLabels } from './types';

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
} as const;

/** The API's own check on a token's shape (ProductOfferLinks::looksLikeToken):
 *  exactly 32 letters and digits. Anything else is not asked about. */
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

/** The page's address with the token taken out (`/offer/<token>` → `/offer`),
 *  for the order's `funnel_url`. No token = the address as it is. */
export function withoutOfferToken(href: string, token?: string): string {
  if (!token) return href;
  return href.split(token).join('').replace('/offer/?', '/offer?').replace(/\/offer\/$/, '/offer');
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

/** Whether the price shown is only the cheapest option's ("৳900 থেকে"). */
export function offerPriceIsFrom(product: FunnelProduct): boolean {
  return product.variants.some((v) => v.price !== product.price);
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
 * not on the offer are left out (the API would refuse them); null when no
 * pack is left — the page then says the offer has ended.
 */
export function offerAsFunnelProduct(offer: OfferData): FunnelProduct | null {
  const p = offer.product;
  const variants: ProductVariant[] = p.variants
    .filter((v) => v.on_offer && v.price !== null && v.price > 0)
    .map((v) => ({
      index: v.index,
      label: v.label,
      color: v.color,
      size: v.size,
      weight: v.weight,
      price: v.price,
      compare_at_price: v.regular_price !== null && v.price !== null && v.regular_price > v.price ? v.regular_price : null,
      stock: v.stock,
      in_stock: v.in_stock,
      is_default: false,
      image_url: v.image_url,
      free_delivery: v.free_delivery ?? null,
    }));

  if (p.variants.length > 0 && variants.length === 0) return null;
  if (!(p.price > 0)) return null;

  // The shop's default pack only when it is on the offer; else the first.
  const def = p.variants.find((v) => v.is_default);
  const pick = variants.find((v) => v.index === def?.index) ?? variants[0];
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
