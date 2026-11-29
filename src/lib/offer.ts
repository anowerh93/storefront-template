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
import type { FunnelProduct, ProductVariant, VariantAxisLabels } from './types';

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
};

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
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Dhaka' });
  } catch {
    return null;
  }
}
