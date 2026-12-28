/**
 * TypeScript types mirroring the Reply.BD storefront API responses.
 *
 * Source of truth: app/Http/Controllers/Api/V1/StorefrontController.php
 * (specifically the cached payloads from `show()`, `products()`, `product()`,
 * `categories()`, etc.)
 *
 * Keep these in sync whenever the Laravel API surface changes.
 */

import type { AttributionFields } from './attribution';

// ──────────────────────────────────────────────────────────────
// Storefront metadata (GET /storefronts/{slug})
// ──────────────────────────────────────────────────────────────

export type StorefrontMeta = {
  slug: string;
  /**
   * 'ecommerce' renders the product storefront; 'service' renders the
   * block-based service website (service_home). Optional for backward
   * compatibility with cached API payloads that predate the field.
   */
  business_type?: 'ecommerce' | 'service';
  /**
   * Canonical site origin (custom domain when verified, else subdomain /
   * deployment URL). Used for <link rel="canonical">. Optional for cached
   * payloads that predate the field.
   */
  public_url?: string | null;
  /**
   * Only for a shop whose own domain opens its landing pages alone
   * (lib/landing-domain.ts): `url` = that domain, `front` = the landing page
   * its "/" leads to. A landing-pages-only shop may have `front` alone.
   */
  landing?: { url: string | null; front: string | null } | null;
  name: string;
  /** Short phrase after the site title in the homepage <title>; description fallback. */
  tagline?: string | null;
  logo_url: string | null;
  /** Light/white logo variant for the dark footer; API falls back to logo_url. */
  footer_logo_url?: string | null;
  /** Dedicated site icon; API falls back to the logo when unset. */
  favicon_url?: string | null;
  /**
   * PNG favicon set made from that icon (192 first, then 512, then 48 and
   * 96 from Dec 2026). The upload itself is WebP, which is not one of
   * Google's favicon formats. Empty or absent (an older API, a shop with no
   * set yet) = use favicon_url. Every size, and the touch icon below, is
   * served from the shop's own origin (src/lib/site-icon.ts), never linked at
   * these addresses.
   */
  icons?: { src: string; sizes: string; type: string }[];
  /** 180 px Apple touch icon of that set; null while there is none. */
  touch_icon_url?: string | null;
  theme_color: string | null;
  /** Plain-text excerpt of the About article (meta-description fallbacks only). */
  about: string | null;
  /** Hand-written footer summary — the ONLY text the footer paragraph shows. */
  footer_about?: string | null;
  /** Optional About-page H1; falls back to the store name. */
  about_title?: string | null;
  /** Full About article — sanitized HTML rendered from tenant Markdown. */
  about_html?: string | null;
  /** Optional stacked About-page images (banners / designed sections), in order. */
  about_image_urls?: string[] | null;
  /** First About image — backward-compat alias for about_image_urls[0]. */
  about_image_url?: string | null;
  currency: string;
  whatsapp: string | null;
  email: string | null;
  location: string | null;
  /** Optional Contact-page H1; falls back to "Contact {name}". */
  contact_heading?: string | null;
  /** Optional Contact-page intro line; falls back to the default message. */
  contact_intro?: string | null;
  footer_links: { label: string; url: string }[];
  /** Footer menu columns — API merges defaults, so headings/links are always set. */
  footer_nav?: {
    /** items = tenant-picked categories in picked order (or auto first 6), resolved server-side. */
    department: { visible: boolean; heading: string; items?: { label: string; url: string }[] };
    shop: { visible: boolean; heading: string; links: { label: string; url: string }[] };
    /** WhatsApp newsletter signup box (numbers POST to /subscribers). */
    newsletter?: { visible: boolean; heading: string; text: string };
    /** Footer backdrop: theme default, solid colour, or image (dark-scrimmed). */
    bg?: { type: 'brand' | 'color' | 'image'; color: string | null; image_url: string | null };
  };
  social_links: Record<string, string> | object;
  messenger: { url: string | null; handle: string | null } | null;
  turnstile: { site_key: string | null };
  /**
   * Which payment methods the order forms (checkout AND funnel) may offer, in
   * display order — the tenant's own choice of 'cod' / 'online' (pay the full
   * amount at their gateway) / 'online_advance' (pay an advance at the
   * gateway, the rest on delivery). COD is NOT guaranteed to be present. The
   * shopper never picks a gateway, just a method. Kept a loose string[] on
   * purpose: read it through offeredPaymentMethods() (checkout-extras), which
   * drops values this build doesn't know and falls back to ['cod'] for cached
   * payloads that predate the field.
   */
  payment_methods?: string[];
  /**
   * Amount rule for 'online_advance' — non-null only when that method is
   * offered. Same shape as the manual advance rule (flat amount + an extra at/
   * over a subtotal threshold) but NO wallet numbers: the money goes through
   * the gateway. Display config only — the server stamps the real charge at
   * order create and returns it as `payment.amount`.
   */
  online_advance?: {
    delivery_charge: number;
    threshold: number | null;
    extra_amount: number;
  } | null;
  /**
   * 'manual_full' — the shopper sends the WHOLE order amount to the shop's
   * own bKash / Nagad / Rocket number and types the proof (Transaction ID, or
   * the last 4 digits of the number they paid from). Non-null only when that
   * method is offered (and only to builds that declare the
   * `manual_full_payment` capability); absent on an older API = not offered.
   * Only the numbers the shop saved are present — rendered VERBATIM, never
   * reformatted. No amounts here: the amount to send comes from the
   * payment-quote endpoint (lib/api getPaymentQuote), never from this build.
   */
  manual_full?: {
    numbers: { bkash?: string; nagad?: string; rocket?: string };
    note: string | null;
  } | null;
  shipping: {
    enabled: boolean;
    free_shipping_threshold: number | null;
    /** How a cart mixing free-delivery and ordinary products is charged:
     *  'every' (every line must be free — absent on an older API) or 'any'
     *  (one free line frees the cart). lib/free-delivery. */
    free_delivery_rule?: 'every' | 'any';
    zones: ShippingZone[];
  };
  /** Checkout form extras — tenant-opt-in জেলা/থানা fields, and the optional
   *  প্রবাসী WhatsApp number. Optional for cached payloads that predate a
   *  field (treat absent as disabled). */
  checkout?: { district_enabled: boolean; whatsapp_enabled?: boolean };
  /** Manual bKash/Nagad/Rocket advance policy — null/absent when inactive.
   *  The numbers are rendered VERBATIM (never re-typed or reformatted); the
   *  authoritative amount is stamped server-side at order create, these
   *  charge/threshold/extra values only drive the checkout display. */
  advance_payment?: {
    delivery_charge: number;
    threshold: number | null;
    extra_amount: number;
    numbers: { bkash?: string; nagad?: string; rocket?: string };
    note: string | null;
  } | null;
  seo: {
    title: string | null;
    description: string | null;
    og_image: string | null;
    /** The share image's size in pixels, when the API knows it. */
    og_image_width?: number | null;
    og_image_height?: number | null;
    /** WordPress-style "discourage search engines" (build/demo mode). */
    discourage?: boolean;
  };
  /** `server` = this shop's steps also go to Meta from the server
      (lib/server-events). Absent = no. */
  pixel: { id: string | null; server?: boolean };
  /** Google Tag Manager container id ("GTM-XXXXXXX") — null when unset.
      Optional so builds against an older API (no `gtm` key yet) still work. */
  gtm?: { id: string | null };
  /** Tenant "custom code" — raw HTML/JS the merchant pasted in the dashboard,
      emitted VERBATIM into <head> / right after <body> by Base.astro (Stape
      GTM custom loaders, verification tags, chat widgets). Their code on
      their own origin — never sanitised here. Optional for older-API builds. */
  custom_code?: { head: string | null; body: string | null };
  /** Search-engine ownership codes (Google Search Console / Bing). */
  verification?: { google: string | null; bing: string | null };
  /** IndexNow key — served back at /indexnow-key.txt (public by design). */
  indexnow_key?: string | null;
  /**
   * Per-tenant homepage customization. Present (defaults merged) for
   * e-commerce tenants; NULL for service tenants, who get `service_home`.
   */
  homepage: HomepageConfig | null;
  /** Service-tenant website blocks. NULL for e-commerce tenants. */
  service_home?: ServiceHomeConfig | null;
  /** Service tenant has ≥1 visible team member → show the /team nav link. */
  has_team?: boolean;
  /** Tenant has ≥1 published blog post (BOTH business types) → show /blog nav. */
  has_blog?: boolean;
  /** Enabled default info pages (Terms/Privacy/Refund/Careers) for the footer. */
  info_pages?: InfoPageLink[];
  /** The shop takes reviews only from customers who received the product
      (absent on older APIs = false). */
  reviews_buyers_only?: boolean;
};

/** Footer link to a default info page. `path` is '/pages/{slug}'. */
export type InfoPageLink = {
  key: string;
  title: string;
  slug: string;
  path: string;
  noindex?: boolean;
};

/** A single info page detail (/pages/[slug]). */
export type InfoPageDetail = {
  key: string;
  title: string;
  slug: string;
  /** Server-rendered, sanitized HTML from the Markdown source. */
  body_html: string | null;
  updated_at: string | null;
  seo: { title: string; description: string | null; noindex: boolean };
};

// ──────────────────────────────────────────────────────────────
// Service-tenant website (ServiceSiteConfig::forApi)
// ──────────────────────────────────────────────────────────────

export type ServiceSectionKey =
  | 'hero' | 'about' | 'services' | 'process' | 'clients' | 'portfolio'
  | 'stats' | 'testimonials' | 'faq' | 'contact';

/** Per-section background (same contract as funnel blocks / SectionBg). */
export type ServiceSectionBg = {
  bg_type?: 'none' | 'color' | 'gradient' | 'image';
  bg_color?: string;
  bg_gradient_from?: string;
  bg_gradient_to?: string;
  bg_gradient_angle?: number;
  bg_image_url?: string | null;
};

/** A service in the catalog grid (/services). */
export type ServiceCard = {
  name: string;
  slug: string;
  summary: string | null;
  icon: string | null;
  image_url: string | null;
};

/** A staff member shown on the /team page. */
export type TeamMember = {
  name: string;
  role: string | null;
  bio: string | null;
  image_url: string | null;
};

/** A registration / approval document shown on the About page (after team). */
export type Certification = {
  /** Optional caption; the image itself is the document. */
  title: string | null;
  image_url: string | null;
};

/** A blog post card on the /blog listing. */
export type BlogPostCard = {
  title: string;
  slug: string;
  excerpt: string | null;
  image_url: string | null;
  published_at: string | null;   // ISO 8601
};

/** A single blog post detail page (/blog/[slug]). */
export type BlogPostDetail = {
  title: string;
  slug: string;
  excerpt: string | null;
  /** Server-rendered, sanitized HTML from the Markdown source. */
  body_html: string | null;
  image_url: string | null;
  published_at: string | null;
  updated_at: string | null;
  seo: { title: string; description: string | null; noindex: boolean };
};

/** A single service detail page (/services/[slug]). */
export type ServiceDetail = {
  name: string;
  slug: string;
  summary: string | null;
  description_html: string | null;
  image_url: string | null;
  gallery_urls: string[];
  faq: { q: string; a: string }[];
  seo: { title: string; description: string | null; noindex: boolean };
};

export type ServiceHomeConfig = {
  section_order: ServiceSectionKey[];
  /** Fade/slide blocks in on scroll (also triggers per-word data-anim). */
  animate?: boolean;
  hero: ServiceSectionBg & {
    visible: boolean;
    eyebrow: string;
    headline: string;
    subheadline: string;
    cta_label: string;
    image_url: string | null;
    // Segunbagicha-style hero additions (optional — older cached payloads omit them).
    services_heading?: string;
    key_services?: string[];
    closing_line?: string;
    premium_label?: string;
    top_note?: string;
    support_label?: string;
    phones?: string[];
    /** Where the consultation card links; blank → the inquiry form (#contact). */
    card_url?: string;
  };
  about: ServiceSectionBg & {
    visible: boolean;
    title: string;
    body: string;
    image_url: string | null;
    highlights: string[];
  };
  services: ServiceSectionBg & {
    visible: boolean;
    title: string;
    subtitle: string;
    items: { icon: string; title: string; body: string }[];
  };
  process: ServiceSectionBg & {
    visible: boolean;
    title: string;
    subtitle: string;
    steps: { icon: string; title: string; body: string }[];
  };
  clients: ServiceSectionBg & {
    visible: boolean;
    title: string;
    logos: { image_url: string; name: string }[];
  };
  portfolio: ServiceSectionBg & {
    visible: boolean;
    title: string;
    subtitle: string;
    items: { image_url: string; caption: string }[];
  };
  stats: ServiceSectionBg & {
    visible: boolean;
    items: { number: string; label: string }[];
  };
  testimonials: ServiceSectionBg & {
    visible: boolean;
    title: string;
    items: { name: string; role: string; body: string; rating: number }[];
  };
  faq: ServiceSectionBg & {
    visible: boolean;
    title: string;
    items: { q: string; a: string }[];
  };
  contact: ServiceSectionBg & {
    visible: boolean;
    title: string;
    subtitle: string;
    button_label: string;
    success_message: string;
  };
};

/**
 * Per-tenant homepage customization. Visibility now lives inside each
 * section (was previously a separate `sections.*.visible` map). Each
 * product-displaying section has its own `product_ids` array — no auto
 * fallback to the default product list.
 */
export type HomepageConfig = {
  /** Render order. Sections not in this array render at the end. */
  section_order: HomepageSectionKey[];
  hero: {
    visible: boolean;
    eyebrow: string;
    headline: string;
    image_url: string | null;
    button1: { label: string; url: string };
    button2: { label: string; url: string };
    tiles: { image_url: string | null; url: string }[];
    product_ids: number[];
    /** 'grid' = banner + two side tiles; 'single' = the banner alone, full
     *  width. Optional: an API from before it existed sends nothing, and
     *  anything but 'single' draws the grid (lib/hero-banner.ts). */
    layout?: 'grid' | 'single' | null;
    /** Phone version of the banner (below 640px), both layouts. Used only
     *  while image_url is set. */
    mobile_image_url?: string | null;
  };
  categories: {
    visible: boolean;
    title: string;
    category_ids: number[];
  };
  feature_products: {
    visible: boolean;
    title: string;
    subtitle: string;
    product_ids: number[];
  };
  promo_row: {
    visible: boolean;
    cards: { eyebrow: string; headline?: string; cta_label?: string; tone?: string; product_id: number | null }[];
  };
  trending_products: {
    visible: boolean;
    title: string;
    subtitle: string;
    product_ids: number[];
  };
  brand_strip: {
    visible: boolean;
    items: { name: string; badge: string; detail: string; tone: string }[];
  };
  promo_banner: {
    visible: boolean;
    eyebrow: string;
    headline: string;
    subtitle: string;
    discount: number;
    button_text: string;
    button_url: string;
    gradient: 'purple' | 'rose' | 'emerald' | 'amber' | 'sky' | 'slate';
  };
  most_selling: {
    visible: boolean;
    title: string;
    subtitle: string;
    product_ids: number[];
  };
  card_payment_promo: {
    visible: boolean;
    headline: string;
    body: string;
    button_text: string;
    button_url: string;
  };
  deals_of_day: {
    visible: boolean;
    title: string;
    spotlight_id: number | null;
    product_ids: number[];
  };
  services_row: {
    visible: boolean;
    items: { icon: string; tone: string; title: string; body: string }[];
  };
  trust_badges: {
    visible: boolean;
    items: { icon: string; title: string; body: string }[];
  };
};

export type HomepageSectionKey =
  | 'hero' | 'categories' | 'feature_products' | 'promo_row'
  | 'trending_products' | 'brand_strip' | 'promo_banner'
  | 'most_selling' | 'card_payment_promo' | 'deals_of_day'
  | 'services_row' | 'trust_badges';

export type ShippingZone = {
  code: 'inside_city' | 'outside_city' | string;
  label: string;
  fee: number;
};

// ──────────────────────────────────────────────────────────────
// Products (GET /products, /products/{slug})
// ──────────────────────────────────────────────────────────────

/** Header live-search autosuggest row — deliberately tiny (never a full card). */
export type SuggestProduct = {
  name: string;
  slug: string;
  price: number;
  compare_at_price: number | null;
  image_url: string | null;
};

export type ProductCard = {
  id: number;
  slug: string;
  name: string;
  short_description?: string | null;
  price: number;
  compare_at_price: number | null;
  currency: string;
  image_url: string | null;
  stock_badge?: string | null;
  has_variants?: boolean;
  in_stock: boolean;
  // The product's approved-review aggregate. The product DETAIL payload sends
  // it (the same figures as ProductDetail.reviews.average / .count); card
  // endpoints don't. Absent on an API older than customer reviews.
  rating_avg?: number | null;
  rating_count?: number;
  categories?: { slug: string; name: string }[];
};

export type ProductDetail = ProductCard & {
  brand: string | null;
  warranty: string | null;
  video_url: string | null;
  /** Raw Markdown (kept for fallbacks). */
  support_info: string | null;
  description: string | null;
  /** Server-rendered, sanitized HTML from the Markdown source. */
  specifications_html: string | null;
  support_info_html: string | null;
  description_html: string | null;
  currency: string;
  /** Product's own photos (shown in the buy-box gallery). */
  gallery_urls: string[];
  /** Customer / lifestyle photos (shown in the Galleries tab). */
  customer_gallery_urls: string[];
  variants: ProductVariant[];
  /** The shop's names for the variant axes ("flavor" for color). */
  variant_axis_labels?: VariantAxisLabels | null;
  /** Parent stock for SIMPLE products (PDP qty clamp). Null = untracked /
   *  unlimited; products with variants clamp per-variant instead. */
  stock?: number | null;
  /** Free delivery, the product's own or one of its categories' ('all' /
   *  'inside_city'); null/absent = the ordinary charge (lib/free-delivery). */
  free_delivery?: 'all' | 'inside_city' | null;
  /** Price by quantity: the product's price table and minimum order (read it
   *  through lib/quantity-pricing readQuantityPricing). null / absent = none,
   *  and the product is priced exactly as before. */
  quantity_pricing?: unknown;
  reviews: {
    /** Approved reviews in all, and their average — true aggregates, not the
     *  length of `items` (which is only the reviews the API chose to send). */
    count: number;
    average: number | null;
    items: ProductReview[];
    /** The shop takes reviews from shoppers: show the write form. Absent on an
     *  API older than customer reviews = false. */
    write_enabled?: boolean;
  };
  related_products: ProductCard[];
  funnel: FunnelPayload | null;
  messenger_deep_link: string | null;
  categories: { slug: string; name: string }[];
  seo: {
    title: string | null;
    description: string | null;
    og_image: string | null;
    /** The share image's size in pixels, when the API knows it. */
    og_image_width?: number | null;
    og_image_height?: number | null;
    /** Per-product "Hide from search results" — render robots noindex. */
    noindex?: boolean;
  };
};

/**
 * The shop's own names for the three variant axes, resolved by the API
 * (myapp Product::variantAxisLabels()), e.g. {color: "flavor", size: "Size",
 * weight: "Weight"}. Display only: the variant keys stay color / size /
 * weight. Absent / null on an API older than renamed axes, and any axis may
 * be blank: read it through lib/variants axisName(), which falls back.
 */
export type VariantAxisLabels = { color?: string; size?: string; weight?: string };

// Matches the storefront API's variant shape exactly (StorefrontController::
// variants()). The API keys each variant by its array `index` (used as the
// stable identity AND submitted as `variant_index` when ordering) and a
// composed `label` ("Red / XL"); there is no `id` / `name`.
export type ProductVariant = {
  index: number;
  label: string;
  color: string | null;
  size: string | null;
  weight: string | null;
  price: number | null;
  compare_at_price: number | null;
  stock: number | null;
  in_stock: boolean;
  // Pre-selected "default pack" — the order forms open on this variant instead
  // of the first. At most one variant is flagged; none flagged = use the first.
  is_default: boolean;
  image_url: string | null;
  // Free delivery on THIS variant: its own setting or its product's (own or a
  // category's), the better of the two (myapp FreeDelivery::variantValue).
  // Absent from an API older than the per-variant setting: read the product's.
  free_delivery?: 'all' | 'inside_city' | null;
  // Only on a private offer page (lib/offer): not on the offer, sold there at
  // its ordinary price, and marked so in the picker.
  normal_price?: true;
};

// Matches StorefrontController::reviewPayload() exactly — the previous
// shape (`author`, `title`) never existed on the API and left review
// author names rendering blank on the PDP.
export type ProductReview = {
  id: number;
  author_name: string;
  location: string | null;
  avatar_url: string | null;
  rating: number;
  body: string;
  /** Owner-uploaded photos (a shopper uploads only their own avatar). */
  images: string[];
  is_featured: boolean;
  /** The reviewer's phone has a delivered order of this product (worked out
   *  by the API). Absent on an older API = false. */
  verified_purchase?: boolean;
  created_at: string;
};

/**
 * Long-form landing page payload — present on products configured for the
 * funnel layout. When non-null the PDP renders a single-column landing
 * (hero + benefits + FAQ + sticky CTA) instead of the standard two-column
 * gallery + buy-box layout.
 */
export type FunnelPayload = {
  headline: string | null;
  subheadline: string | null;
  /** Key selling points. The API normalises to {icon, title}; legacy cached
   *  payloads may still contain plain strings. */
  benefits: ({ icon?: string; title: string } | string)[];
  faq: { q: string; a: string }[];
};

// ──────────────────────────────────────────────────────────────
// Funnels (GET /storefronts/{slug}/funnels/{funnelSlug})
// ──────────────────────────────────────────────────────────────

export type FunnelReview = {
  id: number;
  author_name: string;
  location: string | null;
  avatar_url: string | null;
  rating: number;
  body: string;
  images: string[];
  is_featured: boolean;
  created_at: string | null;
};

export type FunnelProduct = {
  id: number;
  slug: string;
  name: string;
  price: number;
  compare_at_price: number | null;
  currency: string;
  image_url: string | null;
  gallery_urls: string[];
  variants: ProductVariant[];
  /** The shop's names for the variant axes ("flavor" for color). */
  variant_axis_labels?: VariantAxisLabels | null;
  in_stock: boolean;
  stock_badge?: string | null;
  /** Free delivery ('all' / 'inside_city'); null/absent = the ordinary charge. */
  free_delivery?: 'all' | 'inside_city' | null;
  /** Price by quantity (as ProductDetail.quantity_pricing); null / absent = none. */
  quantity_pricing?: unknown;
  reviews: { count: number; average: number | null; items: FunnelReview[] };
};

export type FunnelBlockConfig = {
  section_order: string[];
  animate?: boolean;
  /** Body font for the funnel: default (Inter) or Bengali (Hind Siliguri). */
  font?: 'default' | 'bengali';
  /** Funnel-wide button theme — applied to every CTA. Blank = brand / white. */
  button_bg?: string;
  button_text?: string;
  hero: {
    visible: boolean;
    /** centered (default) or split: text + accent-boxed sub on the left, framed image on the right. */
    layout?: 'centered' | 'split';
    eyebrow: string;
    headline: string;
    headline_style?: 'plain' | 'gradient' | 'highlight';
    subheadline: string;
    image_url: string | null;
    /** Optional hero image slider — >1 slide → auto-fading carousel (falls back to image_url). */
    slide_urls?: string[];
    cta_label: string;
    // Full-section background (one mode at a time)
    bg_type?: 'none' | 'color' | 'gradient' | 'image';
    bg_color?: string;
    bg_gradient_from?: string;
    bg_gradient_to?: string;
    bg_gradient_angle?: number;
    bg_image_url?: string | null;
  };
  benefits: { visible: boolean; title: string; items: (string | { icon?: string; tone?: string; title?: string; body?: string })[] };
  gallery: { visible: boolean; image_urls: string[] };
  price: { visible: boolean; note: string };
  urgency: { visible: boolean; headline: string; stock_text: string; countdown_minutes: number };
  order_form: { visible: boolean; heading: string; button_label: string };
  why_us: { visible: boolean; title: string; items: { title: string; body: string }[] };
  reviews: { visible: boolean; title: string; screenshot_urls?: string[] };
  /** Registration / approval document scans → swipeable slider. */
  certifications?: { visible: boolean; title: string; image_urls?: string[] };
  /** YouTube lite-embed section — the API exposes only the validated video id. */
  video?: { visible: boolean; title: string; youtube_id?: string | null };
  faq: { visible: boolean; items: { q: string; a: string }[] };
  trust_badges: { visible: boolean; items: { icon: string; title: string }[] };
  /** Cross-sell row of hand-picked products. Config holds the heading + ids;
   *  the resolved cards ride on FunnelData.related_products. */
  related_products?: { visible: boolean; heading: string; product_ids?: number[] };
};

export type FunnelData = {
  slug: string;
  name: string;
  goal: string;
  config: FunnelBlockConfig;
  product: FunnelProduct;
  /** Resolved cards for the related_products block, in the merchant's picked
   *  order. Absent on payloads cached before this block existed. */
  related_products?: ProductCard[];
};

export type Paginated<T> = {
  data: T[];
  meta: {
    current_page: number;
    per_page: number;
    total: number;
    last_page: number;
  };
};

// ──────────────────────────────────────────────────────────────
// Categories
// ──────────────────────────────────────────────────────────────

export type Category = {
  id: number;
  slug: string;
  name: string;
  description?: string | null;
  /** Uploaded category image; storefront falls back to a generated tile/icon when null. */
  image_url?: string | null;
  product_count: number;
  /** Present on the category DETAIL payload (flat on data). */
  noindex?: boolean;
};

// ──────────────────────────────────────────────────────────────
// Orders (POST /orders, GET /orders/{number})
// ──────────────────────────────────────────────────────────────

/** One product line of an order (Phase 2 cart). variant_index is the API's
 *  positional variant identity; null/omitted for variant-less products.
 *  `variant` is the shopper's specific choice WITHIN that row — a row whose
 *  size is a comma list ("M, L, XL") gets a size sub-picker on the PDP and
 *  the ONE chosen member rides here so the order records "L", not the range.
 *  Omitted entirely when no choice was made (legacy payload, unchanged). */
export type OrderItemInput = {
  product_id: number;
  variant_index?: number | null;
  variant?: { size?: string | null } | null;
  quantity: number;
};

/**
 * Abandoned Cart Recovery — the PARTIAL checkout beaconed to
 * POST /storefronts/{slug}/abandoned-carts once a valid phone is typed
 * (lib/abandoned.ts). Mirrors StorefrontAbandonedCartController's rules:
 * phone + ≥1 item are required, everything else is whatever's filled so far.
 */
export type AbandonedCartInput = {
  cart_key: string;
  source: 'checkout' | 'funnel';
  customer_phone: string;
  customer_name?: string;
  customer_email?: string;
  address?: string;
  customer_city?: string;
  thana?: string;
  items: OrderItemInput[];
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  funnel_url?: string;
  /* + where the shopper came from (lib/attribution): `entry` and `ref_host`
     always, the rest when known — the API's order "Origin". */
} & AttributionFields;

export type CreateOrderInput = {
  customer_name: string;
  customer_phone: string;
  customer_email?: string | null;
  address: string;
  customer_city?: string | null;
  /** থানা (sub-district) — sent only when meta.checkout.district_enabled. */
  thana?: string | null;
  /** প্রবাসী shopper's WhatsApp, as typed (the API normalizes it) — sent
   *  only when meta.checkout.whatsapp_enabled and filled. Never a substitute
   *  for customer_phone: delivery, courier and SMS stay on that. */
  customer_whatsapp?: string | null;
  /** This browser's device id (lib/device) — the store's fake-order guard:
   *  one order per device until the store handles it, and "Block device".
   *  Always sent; the API ignores it while the store's switch is off. */
  device_id?: string;
  /** This visitor's id for Meta (lib/server-events), so that the sale the
   *  server sends names the visitor the pixel saw. Set by submitOrder itself,
   *  for a shop with server events only. */
  visitor_id?: string;
  /** Screen / cores / timezone (lib/device deviceHint) — the API's
   *  "probably the same phone in another browser" label, never a refusal. */
  device_hint?: import('./device').DeviceHint;
  /** Advance flow: last 4 digits of the wallet number the customer sent —
   *  or will send — money from. Optional; Bengali numerals fine (the server
   *  normalizes, and reduces a pasted full number to its last 4). */
  advance_sender_last4?: string | null;
  shipping_zone?: string;       // 'inside_city' | 'outside_city'
  notes?: string;
  // Multi-product cart. The API also still accepts the legacy flat
  // product_id/variant_index/quantity shape (funnel "buy now"), but the
  // storefront standardizes on items[] — a single "buy now" is a 1-element cart.
  items: OrderItemInput[];
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  funnel_url?: string;
  /** Abandoned Cart Recovery: the browser's anonymous cart key (lib/abandoned).
   *  Lets the API flip the matching call-list row to "recovered" precisely;
   *  the phone is the fallback matcher when it's absent. */
  cart_key?: string;
  // Cloudflare Turnstile token from the widget
  cf_turnstile_response?: string;
  // Phase 1 customer accounts (opt-in at checkout): when create_account is set
  // the API also provisions an account from the order and returns a token in
  // `OrderResponse.customer`. Requires `password` (min 6) — a 422 with
  // error.code === 'password_required' comes back if it's missing.
  create_account?: boolean;
  password?: string;
  // How the shopper pays — ALWAYS sent explicitly by this build (an omitted
  // field is how pre-picker builds said "COD", and the server treats it so).
  // Only a method the meta advertises (payment_methods) is accepted: the
  // server 422s with error.code 'cod_unavailable' / 'online_unavailable'
  // otherwise and never silently switches method. For the two online methods
  // the response carries `payment.redirect_url` to the gateway's hosted
  // checkout and `payment.amount` (what it will charge).
  payment_method?: PaymentMethod;
  /** 'manual_full' only: the Transaction ID the shopper typed (trimmed,
   *  Bengali digits → ASCII, upper-cased — the server is the judge). The
   *  last-4 fallback rides in `advance_sender_last4`; at least one of the two
   *  is sent. A claim the shop checks later, never proof of payment. */
  payment_trx_id?: string;
  /** 'manual_full' only: the amount the shopper was shown (the server's own
   *  quote) — the API answers 409 amount_changed when it no longer matches. */
  quoted_amount?: number;
  /** A private offer link's token (views/offer.tsx): the API prices the order
   *  from the link, and refuses it (422 offer_ended / offer_phone_not_allowed /
   *  offer_cart_mixed) rather than ever placing it at the ordinary price. */
  offer_token?: string;
  /** Price by quantity: this build prices a product's price table (lib/
   *  quantity-pricing), and the API applies the table only when an order says
   *  so. Set by submitOrder itself on EVERY order — never by a form. */
  pricing_version?: number;
  /* + where the shopper came from (lib/attribution): `entry` and `ref_host`
     always, the rest when known — the API's order "Origin". */
} & AttributionFields;

/** 'online' = full amount at the gateway; 'online_advance' = an advance at
 *  the gateway, the rest on delivery; 'manual_full' = the full amount sent by
 *  hand to the shop's bKash / Nagad / Rocket number, checked by the shop. */
export type PaymentMethod = 'cod' | 'online' | 'online_advance' | 'manual_full';

export type OrderResponse = {
  order_number: string;
  status: string;            // 'pending' | 'on_hold' | 'confirmed' | 'shipped' | 'delivered' | 'canceled' | 'returned'
  status_label?: string;
  subtotal: number;
  shipping_fee: number;
  total: number;
  currency: string;
  /** Server-STAMPED advance for this order (COD + active policy only; null/
   *  absent otherwise). `due` is already 0 when the money had arrived before
   *  the order and the ledger auto-matched at creation. */
  advance?: { expected: number; due: number } | null;
  // From POST /orders:
  message?: string;
  duplicate?: boolean;
  /** Server CAPI Purchase dedup key (`Purchase_{tenant}_{order}`) — pass as
      fbq eventID AND as the dataLayer `event_id` so Meta collapses the
      browser + server + GTM-tag fires into one. On BOTH the create response
      and the GET lookups, so the order-status page always has it. */
  meta_event_id?: string | null;
  /** The products as the server's own Purchase names them. Only for a shop
   *  with server events (lib/server-events): the browser's fire repeats it. */
  meta_contents?: { id: string; quantity: number; item_price: number }[];
  /** From POST /orders, 'manual_full' only: the shop has yet to check the
   *  payment the shopper says they sent — the thank-you page says "We will
   *  confirm your order after checking the payment", never "paid". */
  payment_check_pending?: boolean;
  /** From GET /orders — server truth: some browser already pushed (or, for
      COD, the checkout owns) this order's GA4 purchase. The order-status
      fallback push is gated on this being false, then consumes it via
      markPurchaseTracked(). */
  purchase_tracked?: boolean;
  // Present when the order was placed with an online payment method (also on
  // a `duplicate` replay of an order still awaiting its payment — the same
  // gateway session is renewed, never a second payable one). Redirect the
  // shopper's browser to `redirect_url` to complete payment. `amount` is
  // what the gateway will charge (the advance for 'online_advance'); absent
  // on an API that predates it.
  payment?: { method: string; redirect_url: string; amount?: number };
  // From GET /orders/{number} — lets the tracking page show the payment state
  // and poll while an online order is still awaiting gateway confirmation.
  // 'cod' | 'online' | 'online_advance' and
  // 'unpaid' | 'paid' | 'partially_paid' | 'failed' | 'refunded'.
  payment_method?: string | null;
  payment_status?: string | null;
  // From GET /orders/{number} — the money the gateway captured and what is
  // left for the rider to collect (server-computed; never derive these from
  // payment_status — a short or review-parked payment is 'paid' with a
  // remainder). `online_charge_amount` = what the gateway is to collect for
  // an online order (null for COD). All absent on an API that predates them.
  online_paid_amount?: number;
  due_on_delivery?: number;
  online_charge_amount?: number | null;
  // From GET /orders/{number} — a manual wallet advance (bKash / Nagad /
  // Rocket) the store recorded on the order: money received OUTSIDE the
  // gateway, so never part of `online_paid_amount`, and already taken off
  // `due_on_delivery`. 0 when none; absent on an API that predates it.
  advance_paid_amount?: number;
  // Phase 1: present when the order was placed with `create_account: true`.
  // `customer.token` → auto-login the new account. `account_exists: true` means
  // the phone already has an account (no token issued) — invite them to log in.
  customer?: { token: string; id: number; name: string; phone: string; email: string | null };
  account_exists?: boolean;
  // From GET /orders/{number}:
  placed_at?: string;
  customer_name?: string;
  customer_email?: string | null;
  address?: string;
  shipping_zone?: string | null;
  // Post-placement, customer-facing status milestones (oldest-first). Placement
  // itself is rendered from `placed_at`; internal verification states are
  // filtered out server-side. Each: a status + ISO timestamp.
  timeline?: { status: string; at: string }[];
  items?: {
    product_name: string;
    variant: string | null;
    quantity: number;
    unit_price: number;
    subtotal: number;
  }[];
};

// ──────────────────────────────────────────────────────────────
// Customer accounts (Phase 1) — POST /customer/* + GET /customer/*
// ──────────────────────────────────────────────────────────────

/** The authenticated customer (GET /customer/me, login/register payloads). */
export type Customer = {
  id: number;
  name: string;
  phone: string;
  email: string | null;
  /** Only present on GET /customer/me. */
  email_verified?: boolean;
  created_at?: string;
};

export type RegisterCustomerInput = {
  name: string;
  phone: string;
  email?: string | null;
  password: string;
  /** Cloudflare Turnstile token — sent via the cf-turnstile-response header. */
  cf_turnstile_response?: string;
};

export type LoginCustomerInput = {
  /** Phone OR email. */
  identifier: string;
  password: string;
  /** Cloudflare Turnstile token — sent via the cf-turnstile-response header. */
  cf_turnstile_response?: string;
};

/** Result of register/login — token to persist + the customer. */
export type CustomerAuthResponse = {
  token: string;
  customer: Customer;
  /** register only: orders auto-linked to the new account by matching phone. */
  claimed_orders?: number;
};

/** Step 1 of password reset — request a code by email or SMS. */
export type ForgotPasswordInput = {
  channel: 'email' | 'sms';
  /** Phone OR email — used to find the account; the code goes to the channel. */
  identifier: string;
  /** Cloudflare Turnstile token — sent via the cf-turnstile-response header. */
  cf_turnstile_response?: string;
};

/** Step 2 of password reset — verify the code + set a new password. */
export type ResetPasswordInput = {
  identifier: string;
  code: string;
  password: string;
  /** Cloudflare Turnstile token — sent via the cf-turnstile-response header. */
  cf_turnstile_response?: string;
};

/** A row in the account order history (GET /customer/orders). */
export type AccountOrderSummary = {
  order_number: string;
  status: string;
  status_label: string;
  placed_at: string | null;
  total: number;
  currency: string;
  item_count: number;
};
