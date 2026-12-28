import { useState, useEffect, useRef, useCallback, useMemo, type ReactNode, type CSSProperties, type FormEvent } from 'react';
import useEmblaCarousel from 'embla-carousel-react';
import { useForm, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  ShoppingBag, Truck, Minus, Plus, Check, Clock,
  ShieldCheck, RefreshCw, Headphones, Package, CreditCard, Gift,
  Award, Phone, Heart, Sparkles, BadgeCheck, ThumbsUp,
  ChevronLeft, ChevronRight,
  Leaf, Zap, Brain, Flame, Droplet, Smile, Activity,
  Globe, MessageCircle, HelpCircle,
} from 'lucide-react';
import type { CreateOrderInput, FunnelData, FunnelBlockConfig, FunnelProduct, PaymentMethod, ProductCard, StorefrontMeta } from '../lib/types';
import { ApiError, orderIdempotencyKey, refreshPaymentMeta, submitOrder } from '../lib/api';
import { BD_PHONE_RE, getCartKey, useAbandonedCapture } from '../lib/abandoned';
import { attributionFor } from '../lib/attribution';
import { sizeOptions, optionNames, sizePickerHeading } from '../lib/variants';
import { formatBDT, discountPct } from '../lib/format';
import { cartShipsFree, deliveryFee, variantFreeDelivery } from '../lib/free-delivery';
import { hasPriceTable, lineUnitPrice, minimumQty, minimumText, priceFor, qpLang, quantityTableText, readQuantityPricing } from '../lib/quantity-pricing';
import { mintEventId, pixel } from '../lib/pixel';
import { deviceHint, deviceId } from '../lib/device';
import { serverEventsOn, stepLines } from '../lib/server-events';
import { FitImage } from '../components/ui/fit-image';
import { MessengerCTA } from '../components/layout/messenger-cta';
import { CertSlider } from '../components/ui/cert-slider';
import { heldOrderStands } from '../lib/held-pay';
import { cdnBlurThumb, cdnImage, cdnSrcSet, DETAIL_WIDTHS, DETAIL_SIZES } from '../lib/img';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Textarea } from '../components/ui/textarea';
import { Button } from '../components/ui/button';
import { RadioGroup, RadioGroupItem } from '../components/ui/radio-group';
import {
  AdvancePaymentBox,
  DistrictThanaFields,
  ExpatWhatsAppField,
  ManualFullPaymentBox,
  PaymentMethodPicker,
  advanceAmountFor,
  heldPauseFor,
  isOnlineMethod,
  isPaymentRefusal,
  isTextEntry,
  leavePayReturnNote,
  onlineAdvanceAmountFor,
  onlineAdvanceCoversOrder,
  orderSubmitSignature,
  PAY_PAUSE_BACK_LABEL,
  PAY_WAIT_NOTE,
  payPauseCopy,
  payPauseFor,
  payWaitClock,
  payWaitSeconds,
  codOffered,
  isStockCodCopy,
  paymentMethodsForCart,
  paymentRefusalNotice,
  paymentRetryHint,
  refusalEndsWithCart,
  refusalsForNewCart,
  resolvePaymentMethod,
  useManualQuote,
  usePayWait,
  withPaymentRefusal,
  type HeldPay,
  type PayPause,
  type PaymentRefusal,
  type PlacedOrder,
} from '../components/order/checkout-extras';
import { WHATSAPP_INVALID, isBlankWhatsApp, normalizeWhatsApp } from '../lib/whatsapp';
import { siteHref, type Website } from '../lib/landing-domain';
import { FUNNELS_ONLY } from '../lib/funnels-only';
import { OFFER_COPY, bnDigits, offerOptionWords, offerPriceIsFrom, offerRefusalText, offerTimeLeft, offerUrgency, withoutOfferToken } from '../lib/offer';
import {
  AMOUNT_CHANGED_CODE,
  manualClaim,
  manualClaimError,
  manualFullOffer,
  type ManualClaimError,
} from '../lib/manual-full';

/**
 * Ad funnel landing page (/{slug}). Renders the tenant's block config in
 * `section_order`, with an embedded Cash-on-Delivery order form. Minimal
 * chrome (slim header/footer, no nav) + a sticky mobile CTA — built to
 * convert Facebook-ad traffic. Reuses the checkout order schema + submitOrder.
 */

const ICON_MAP: Record<string, any> = {
  'truck': Truck, 'shield-check': ShieldCheck, 'refresh-cw': RefreshCw, 'headphones': Headphones,
  'package': Package, 'credit-card': CreditCard, 'gift': Gift, 'award': Award, 'clock': Clock,
  'phone': Phone, 'heart': Heart, 'sparkles': Sparkles, 'badge-check': BadgeCheck, 'thumbs-up': ThumbsUp,
  'leaf': Leaf, 'zap': Zap, 'brain': Brain, 'flame': Flame, 'droplet': Droplet, 'smile': Smile, 'activity': Activity,
  'globe': Globe, 'message-circle': MessageCircle, 'help-circle': HelpCircle,
};
function BadgeIcon({ name, className }: { name: string; className?: string }) {
  const C = ICON_MAP[name] || Check;
  return <C className={className} />;
}

/* Render sanitised inline rich-text HTML (bold/underline/highlight/colour/
   data-anim) authored in the dashboard editor. Values are whitelist-sanitised
   server-side (App\Support\RichText), so this is safe. */
function RT({ html, as: Tag = 'span', className }: { html: string; as?: any; className?: string }) {
  return <Tag className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

// shipping_zone is required only when the delivery-area selector is shown
// (shipping enabled + zones). Otherwise the hidden empty field would block the
// order button with no visible error — same guard as checkout.tsx.
function makeOrderSchema(requireZone: boolean) {
  return z.object({
    customer_name:    z.string().min(2, 'Please enter your full name'),
    customer_address: z.string().min(10, 'Please enter your full delivery address'),
    customer_phone:   z.string().regex(/^(\+?88)?01[3-9]\d{8}$/, 'Enter a valid Bangladeshi mobile number'),
    // Tenant-opt-in জেলা/থানা — free text (the datalist only suggests).
    customer_city:    z.string().max(120).optional(),
    thana:            z.string().max(120).optional(),
    // প্রবাসী WhatsApp — optional; when filled, the API's own rule.
    customer_whatsapp: z.string().max(64).optional().refine(
      (v) => isBlankWhatsApp(v) || normalizeWhatsApp(v) !== null,
      WHATSAPP_INVALID,
    ),
    // Advance sender last-4 — optional; ≥4 digits when filled (Bengali ok).
    advance_sender_last4: z.string().max(32).optional().refine(
      (v) => !v || (v.match(/[0-9০-৯]/g) ?? []).length >= 4,
      'কমপক্ষে ৪টি ডিজিট দিন',
    ),
    shipping_zone:    z.string().optional(),
    notes:            z.string().max(500).optional(),
  }).superRefine((val, ctx) => {
    if (requireZone && !(val.shipping_zone && val.shipping_zone.length > 0)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['shipping_zone'], message: 'Choose a delivery area' });
    }
  });
}
type FormData = z.infer<ReturnType<typeof makeOrderSchema>>;

/* Fade/slide a block in as it scrolls into view (funnels are noindex + JS-only
   FB-ad traffic, so a JS-driven reveal is safe). Disabled → renders immediately. */
function Reveal({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(!enabled);
  useEffect(() => {
    if (!enabled || shown) return;
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) { setShown(true); io.disconnect(); } },
      { threshold: 0.08, rootMargin: '0px 0px -40px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [enabled, shown]);
  return (
    <div ref={ref} className={`transition-all duration-700 ease-out ${shown ? 'translate-y-0 opacity-100 funnel-revealed' : 'translate-y-6 opacity-0'}`}>
      {children}
    </div>
  );
}

export function FunnelPage({
  funnel,
  meta,
  visitorCountry = null,
  website,
}: {
  funnel: FunnelData | null;
  meta: StorefrontMeta | null;
  /** Cloudflare's country for this visitor (src/lib/geo.ts), null = unknown. */
  visitorCountry?: string | null;
  /** Set on a domain that opens landing pages only: where its website is. */
  website?: Website | null;
}) {
  useEffect(() => {
    if (funnel?.product) {
      pixel.viewContent({ id: funnel.product.id, name: funnel.product.name, price: funnel.product.price });
    }
  }, [funnel]);

  if (!funnel || !meta) return <NotFound website={website} />;

  return (
    <FunnelBlocks
      config={funnel.config}
      product={funnel.product}
      relatedProducts={funnel.related_products ?? []}
      meta={meta}
      visitorCountry={visitorCountry}
      website={website}
    />
  );
}

/**
 * What a private offer link changes in the blocks (views/offer.tsx). Its
 * product already carries the offer's prices (offerAsFunnelProduct), so every
 * block that shows a price shows the offer's.
 */
export type OfferSkin = {
  token: string;
  /** The link's real end, null = none. The only thing a countdown counts to. */
  endsAt: string | null;
  /** The server's clock when the page was made: a visitor's wrong clock must not move the countdown. */
  serverNow: number;
  /** The shop's own look at the page: nothing can be ordered. */
  preview: boolean;
};

/** A landing page's blocks, in the shop's order: the landing page itself, and an offer link that uses it as its design. */
export function FunnelBlocks({
  config,
  product,
  relatedProducts,
  meta,
  visitorCountry,
  offer,
  website,
}: {
  config: FunnelBlockConfig;
  product: FunnelProduct;
  relatedProducts: ProductCard[];
  meta: StorefrontMeta;
  visitorCountry: string | null;
  offer?: OfferSkin;
  website?: Website | null;
}) {
  const order = config.section_order ?? [];
  const fontClass = config.font === 'bengali' ? 'funnel-font-bn' : '';
  const btn: BtnTheme = { bg: (config.button_bg || '').trim(), text: (config.button_text || '').trim() };

  const renderBlock = (key: string) => {
    switch (key) {
      case 'hero':
        return config.hero.visible ? <Hero config={config.hero} product={product} btn={btn} /> : null;
      case 'benefits':
        return config.benefits.visible && config.benefits.items.length ? <Benefits config={config.benefits} /> : null;
      case 'gallery': {
        const imgs = config.gallery.image_urls?.length ? config.gallery.image_urls : product.gallery_urls;
        return config.gallery.visible && imgs.length ? <Gallery images={imgs} name={product.name} /> : null;
      }
      case 'price':
        return config.price.visible ? <PriceBlock config={config.price} product={product} offer={!!offer} /> : null;
      case 'urgency': {
        const urgency = offer ? offerUrgency(config.urgency, offer.endsAt) : config.urgency;
        return config.urgency.visible && urgency
          ? <Urgency config={urgency} timer={offer ? <OfferCountdown endsAt={offer.endsAt} serverNow={offer.serverNow} /> : undefined} />
          : null;
      }
      case 'order_form':
        return config.order_form.visible ? <OrderForm config={config.order_form} product={product} meta={meta} btn={btn} visitorCountry={visitorCountry} offerToken={offer?.token} preview={offer?.preview} /> : null;
      case 'why_us':
        return config.why_us.visible && config.why_us.items.length ? <WhyUs config={config.why_us} /> : null;
      case 'reviews': {
        // Screenshots-only: the block shows when it's visible AND has uploaded
        // review screenshots (product catalog reviews are not used on funnels).
        const hasShots = (config.reviews.screenshot_urls?.length ?? 0) > 0;
        return config.reviews.visible && hasShots ? <Reviews config={config.reviews} /> : null;
      }
      case 'certifications': {
        // Optional chain: cached payloads from before this block existed lack the key.
        const c = config.certifications;
        const hasCerts = (c?.image_urls?.length ?? 0) > 0;
        return c?.visible && hasCerts ? <Certifications config={c} /> : null;
      }
      case 'video': {
        // Optional chain: cached API payloads from before this block existed
        // simply don't have the key.
        const v = config.video;
        return v?.visible && v.youtube_id ? <VideoBlock config={v} /> : null;
      }
      case 'faq':
        return config.faq.visible && config.faq.items.length ? <Faq config={config.faq} /> : null;
      case 'trust_badges': {
        // The builder's stock "Cash on Delivery" badge has no place on a
        // store that has switched COD off (a badge the tenant worded
        // themselves stays).
        const badges = codOffered(meta)
          ? config.trust_badges.items
          : config.trust_badges.items.filter((b) => !isStockCodCopy(b.title));
        return config.trust_badges.visible && badges.length ? <TrustBadges items={badges} /> : null;
      }
      case 'related_products': {
        // Optional chain: payloads cached before this block existed lack the key.
        // The resolved cards ride on the top-level payload, not in config.
        const rp = config.related_products;
        return rp?.visible && relatedProducts.length ? <RelatedProducts heading={rp.heading} products={relatedProducts} btn={btn} website={website} /> : null;
      }
      default:
        return null;
    }
  };

  // The FIRST visible section (normally the hero) must never render hidden:
  // Reveal SSRs its children at opacity-0 until the island hydrates + the
  // IntersectionObserver fires, which makes LCP wait for the FULL JS bundle —
  // that alone cost ~35 PageSpeed points on funnels. Below-fold sections keep
  // the scroll-in animation (they're off-screen at first paint anyway).
  let firstVisibleSection = true;

  return (
    <div className={fontClass}>
      {/* No site header/nav — a funnel is a standalone landing page that opens
          straight into the hero (matches single-product COD landers). */}
      <main className="mx-auto max-w-6xl px-4 sm:px-6 pb-28 sm:pb-10">
        {order.map((key: string) => {
          const node = renderBlock(key);
          if (!node) return null;
          const isFirst = firstVisibleSection;
          firstVisibleSection = false;
          const bg = (config as unknown as Record<string, SectionBgFields>)[key];
          // Every section with a background spans the full viewport width on
          // wide screens (edge-to-edge band, teachek-style); the split hero
          // bleeds even without one. Content re-centres in the max-w-6xl column.
          const hasBg = !!bg && !!bg.bg_type && bg.bg_type !== 'none';
          const bleed = hasBg || (key === 'hero' && config.hero.layout === 'split');
          // SectionBg owns the per-section vertical spacing now (it pads inside
          // the band, so "Top: None" makes the hero flush — no outer wrapper).
          return (
            <Reveal key={key} enabled={config.animate !== false && !isFirst}>
              <SectionBg bg={bg} bleed={bleed}>{node}</SectionBg>
            </Reveal>
          );
        })}
      </main>
      <SlimFooter meta={meta} />
      <StickyCta label={config.hero.cta_label || 'Order Now'} btn={btn} />
      {/* WhatsApp-ONLY on funnels (tenant request: every landing gets it by
          default). No Messenger pill here — ad landings stay single-focus.
          aboveMobileBar lifts it clear of the sticky Order-Now bar. */}
      <MessengerCTA href={null} whatsapp={meta.whatsapp} aboveMobileBar />
    </div>
  );
}

/* ── Footer (minimal) ─────────────────────────────────────────────────── */
function SlimFooter({ meta }: { meta: StorefrontMeta }) {
  return (
    <footer className="border-t border-slate-100 py-8 text-center text-xs text-slate-400">
      <p>© {new Date().getFullYear()} {meta.name}</p>
    </footer>
  );
}

function StickyCta({ label, btn }: { label: string; btn: BtnTheme }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 p-3 backdrop-blur sm:hidden">
      <a href="#funnel-order" className={ctaClass('block w-full rounded-xl py-3 text-center text-base font-bold shadow', btn)} style={ctaStyle(btn)}>{label}</a>
    </div>
  );
}

/* ── Blocks ───────────────────────────────────────────────────────────── */
// Luminance test → pick readable text colour over a coloured background.
function isDarkHex(hex?: string): boolean {
  const m = /^#?([0-9a-fA-F]{6})$/.exec((hex || '').trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) < 140;
}

// Reusable per-section background — one mode at a time (solid colour / gradient
// / image), used to wrap EVERY block. Dark backgrounds get .funnel-dark so the
// CSS whitens text (inline rich-text colours still win); image gets a baked-in
// dark scrim. No background → renders children untouched.
type SectionBgFields = {
  bg_type?: 'none' | 'color' | 'gradient' | 'image' | 'pattern';
  bg_color?: string;
  bg_gradient_from?: string;
  bg_gradient_to?: string;
  bg_gradient_angle?: number;
  bg_image_url?: string | null;
  bg_pattern?: string;
  space_top?: 'none' | 'sm' | 'md' | 'lg';
  space_bottom?: 'none' | 'sm' | 'md' | 'lg';
};

// Per-section spacing presets → the section's OWN top/bottom padding. For a
// section with a background this is the padding INSIDE the band (so "Top: None"
// makes content sit flush at the top); otherwise it's plain vertical spacing.
// Default md is intentionally modest so heroes don't open with a tall gap.
const PAD_TOP: Record<string, string> = { none: 'pt-0', sm: 'pt-4', md: 'pt-8', lg: 'pt-14' };
const PAD_BOTTOM: Record<string, string> = { none: 'pb-0', sm: 'pb-4', md: 'pb-8', lg: 'pb-14' };

// Funnel-wide button (CTA) theme. Blank values fall back to the brand colour
// (via Tailwind classes) / white, so an unconfigured funnel looks unchanged.
type BtnTheme = { bg: string; text: string };
function ctaClass(base: string, b: BtnTheme): string {
  return [
    base,
    b.bg ? '' : 'bg-brand-600 hover:bg-brand-700',
    b.text ? '' : 'text-white',
    (b.bg || b.text) ? 'hover:opacity-90' : '',
  ].filter(Boolean).join(' ');
}
function ctaStyle(b: BtnTheme): CSSProperties | undefined {
  if (!b.bg && !b.text) return undefined;
  const s: CSSProperties = {};
  if (b.bg) s.backgroundColor = b.bg;
  if (b.text) s.color = b.text;
  return s;
}

/** Hex (#rrggbb) → rgba() string at the given alpha (for the pattern's light wash). */
function hexA(hex: string, a: number): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec((hex || '').trim());
  if (!m) return `rgba(15,23,42,${a})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

// Tiled-pattern motifs (100×100 tile). Rendered as a faint, tenant-coloured SVG
// that slowly drifts (.fnl-bg-pattern). leaves/dates/hearts/blossom → organic;
// dots/grid/stars/sparkles → geometric. Keep byte-identical to the dashboard
// preview MOTIFS in myapp resources/views/funnels/builder.blade.php.
const PATTERN_MOTIFS: Record<string, string> = {
  leaves:  "<path d='M50 18c-9 7-9 23 0 30 9-7 9-23 0-30z'/><path d='M22 64c-6 5-6 16 0 21 6-5 6-16 0-21z'/><circle cx='78' cy='30' r='4'/><circle cx='30' cy='86' r='3'/>",
  dots:    "<circle cx='25' cy='25' r='4'/><circle cx='75' cy='75' r='4'/><circle cx='75' cy='25' r='2.5'/><circle cx='25' cy='75' r='2.5'/>",
  grid:    "<path d='M0 50h100M50 0v100'/>",
  dates:   "<ellipse cx='30' cy='34' rx='6.5' ry='12' transform='rotate(-20 30 34)'/><ellipse cx='43' cy='29' rx='6.5' ry='12' transform='rotate(16 43 29)'/><ellipse cx='71' cy='70' rx='6.5' ry='12' transform='rotate(-14 71 70)'/><ellipse cx='84' cy='65' rx='6.5' ry='12' transform='rotate(18 84 65)'/>",
  hearts:  "<path d='M50 71 C31 58 22 46 30 36 C36 29 46 31 50 38 C54 31 64 29 70 36 C78 46 69 58 50 71 Z'/><path d='M84 28 C77 23 73 18 76 14 C78 11 82 12 84 15 C86 12 90 11 92 14 C95 18 91 23 84 28 Z'/>",
  stars:   "<path transform='translate(9 12) scale(0.6)' d='M50 6 L60 38 L94 38 L67 58 L77 90 L50 71 L23 90 L33 58 L6 38 L40 38 Z'/><path transform='translate(60 -2) scale(0.3)' d='M50 6 L60 38 L94 38 L67 58 L77 90 L50 71 L23 90 L33 58 L6 38 L40 38 Z'/>",
  blossom: "<circle cx='50' cy='30' r='8'/><circle cx='67' cy='42' r='8'/><circle cx='61' cy='63' r='8'/><circle cx='39' cy='63' r='8'/><circle cx='33' cy='42' r='8'/><circle cx='50' cy='47' r='6'/><circle cx='86' cy='84' r='4'/>",
  sparkles:"<path d='M50 22 C51.5 41 53 46.5 72 48 C53 49.5 51.5 55 50 74 C48.5 55 47 49.5 28 48 C47 46.5 48.5 41 50 22 Z'/><path d='M82 60 C82.7 68 83.4 70.6 90 72 C83.4 73.4 82.7 76 82 84 C81.3 76 80.6 73.4 74 72 C80.6 70.6 81.3 68 82 60 Z'/>",
  crescent:"<path fill-rule='evenodd' d='M20 50 a30 30 0 1 0 60 0 a30 30 0 1 0 -60 0 M38 50 a26 26 0 1 0 52 0 a26 26 0 1 0 -52 0'/><path transform='translate(70 16) scale(0.17)' d='M50 6 L60 38 L94 38 L67 58 L77 90 L50 71 L23 90 L33 58 L6 38 L40 38 Z'/>",
  honeycomb:"<path d='M50 10 L67.3 20.0 L67.3 40.0 L50 50 L32.7 40.0 L32.7 20.0 Z'/><path d='M30 44 L47.3 54.0 L47.3 74.0 L30 84 L12.7 74.0 L12.7 54.0 Z'/><path d='M70 44 L87.3 54.0 L87.3 74.0 L70 84 L52.7 74.0 L52.7 54.0 Z'/>",
  bottle:  "<rect x='38' y='50' width='24' height='34' rx='7'/><rect x='45' y='40' width='10' height='11'/><rect x='43' y='30' width='14' height='10' rx='2'/><circle cx='50' cy='25' r='2.5'/>",
  chili:   "<path d='M60 32 C64 42 60 58 46 70 C39 76 31 74 33 66 C37 54 50 46 55 36 C56 33 58 32 60 32 Z'/><path d='M60 32 C61 27 64 24 68 24 C67 29 64 32 60 34 Z'/>",
  gift:    "<rect x='30' y='50' width='40' height='30' rx='2'/><rect x='26' y='42' width='48' height='10' rx='2'/><rect x='45' y='42' width='10' height='38'/><path d='M50 42 C43 33 32 34 35 42 C37 47 46 45 50 42 Z'/><path d='M50 42 C57 33 68 34 65 42 C63 47 54 45 50 42 Z'/>",
  palm:    "<path d='M47 86 C47 72 48 60 49 51 L53 51 C54 60 55 72 55 86 Z'/><circle cx='51' cy='50' r='4'/><path d='M51 50 C36 43 22 45 10 60 C20 49 37 49 50 53 Z'/><path d='M51 50 C66 43 80 45 92 60 C82 49 65 49 52 53 Z'/><path d='M50 49 C38 40 27 37 18 38 C30 37 42 43 50 50 Z'/><path d='M52 49 C64 40 75 37 84 38 C72 37 60 43 52 50 Z'/><path d='M50 48 C45 37 41 28 38 20 C47 28 50 38 51 49 Z'/><path d='M52 48 C57 37 61 28 64 20 C55 28 52 38 51 49 Z'/><circle cx='46' cy='54' r='1.8'/><circle cx='44' cy='57' r='1.8'/><circle cx='48' cy='57' r='1.8'/><circle cx='46' cy='60' r='1.6'/><circle cx='56' cy='54' r='1.8'/><circle cx='54' cy='57' r='1.8'/><circle cx='58' cy='57' r='1.8'/><circle cx='56' cy='60' r='1.6'/><ellipse cx='30' cy='74' rx='2.4' ry='4' transform='rotate(20 30 74)'/><ellipse cx='72' cy='72' rx='2.4' ry='4' transform='rotate(-16 72 72)'/><ellipse cx='40' cy='84' rx='2.4' ry='4'/>",
  camel:   "<ellipse cx='45' cy='54' rx='23' ry='11'/><path d='M32 48 C36 28 54 28 58 48 Z'/><path d='M58 54 C60 43 62 34 68 30 L74 34 C70 44 68 50 64 55 Z'/><ellipse cx='73' cy='32' rx='6' ry='4.5'/><path d='M77 30 C82 29 86 32 85 35 C84 37 79 37 76 34 Z'/><path d='M69 28 L71 23 L73.5 28 Z'/><path d='M56 62 L59 82 L55 82 L53 63 Z'/><path d='M50 63 L52 82 L48 82 L47 63 Z'/><path d='M36 62 L38 82 L34 82 L33 63 Z'/><path d='M30 60 L32 82 L28 82 L27 61 Z'/><path d='M23 52 C19 56 19 63 22 68 C23 62 25 56 28 53 Z'/>",
  desert:  "<g transform='translate(60 2) scale(0.24)'><path fill-rule='evenodd' d='M20 50 a30 30 0 1 0 60 0 a30 30 0 1 0 -60 0 M38 50 a26 26 0 1 0 52 0 a26 26 0 1 0 -52 0'/></g><path d='M0 82 C24 74 46 84 70 78 C84 74 94 80 100 78 L100 100 L0 100 Z'/><g transform='translate(0 36) scale(0.42)'><path d='M47 86 C47 72 48 60 49 51 L53 51 C54 60 55 72 55 86 Z'/><circle cx='51' cy='50' r='4'/><path d='M51 50 C36 43 22 45 10 60 C20 49 37 49 50 53 Z'/><path d='M51 50 C66 43 80 45 92 60 C82 49 65 49 52 53 Z'/><path d='M50 49 C38 40 27 37 18 38 C30 37 42 43 50 50 Z'/><path d='M52 49 C64 40 75 37 84 38 C72 37 60 43 52 50 Z'/><path d='M50 48 C45 37 41 28 38 20 C47 28 50 38 51 49 Z'/><path d='M52 48 C57 37 61 28 64 20 C55 28 52 38 51 49 Z'/><circle cx='46' cy='54' r='1.8'/><circle cx='44' cy='57' r='1.8'/><circle cx='48' cy='57' r='1.8'/><circle cx='46' cy='60' r='1.6'/><circle cx='56' cy='54' r='1.8'/><circle cx='54' cy='57' r='1.8'/><circle cx='58' cy='57' r='1.8'/><circle cx='56' cy='60' r='1.6'/></g><g transform='translate(48 42) scale(0.40)'><ellipse cx='45' cy='54' rx='23' ry='11'/><path d='M32 48 C36 28 54 28 58 48 Z'/><path d='M58 54 C60 43 62 34 68 30 L74 34 C70 44 68 50 64 55 Z'/><ellipse cx='73' cy='32' rx='6' ry='4.5'/><path d='M77 30 C82 29 86 32 85 35 C84 37 79 37 76 34 Z'/><path d='M69 28 L71 23 L73.5 28 Z'/><path d='M56 62 L59 82 L55 82 L53 63 Z'/><path d='M50 63 L52 82 L48 82 L47 63 Z'/><path d='M36 62 L38 82 L34 82 L33 63 Z'/><path d='M30 60 L32 82 L28 82 L27 61 Z'/><path d='M23 52 C19 56 19 63 22 68 C23 62 25 56 28 53 Z'/></g>",
};

// Outlined (stroked) motifs vs filled silhouettes — mirror of the dashboard
// preview's STROKE set in builder.blade.php.
const STROKE_MOTIFS = new Set(['grid', 'honeycomb']);

function patternUrl(motif: string, hex: string): string {
  const m = PATTERN_MOTIFS[motif] ?? PATTERN_MOTIFS.leaves;
  const g = STROKE_MOTIFS.has(motif)
    ? `<g stroke='${hex}' stroke-opacity='0.06' stroke-width='2' fill='none'>${m}</g>`
    : `<g fill='${hex}' fill-opacity='0.06'>${m}</g>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='150' height='150' viewBox='0 0 100 100'>${g}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
function SectionBg({ bg, bleed = false, children }: { bg?: SectionBgFields; bleed?: boolean; children: ReactNode }) {
  const t = bg?.bg_type || 'none';
  // Vertical padding comes from the per-section spacing preset (top + bottom
  // independent); horizontal padding is fixed.
  const vy = `${PAD_TOP[bg?.space_top ?? 'md'] ?? PAD_TOP.md} ${PAD_BOTTOM[bg?.space_bottom ?? 'md'] ?? PAD_BOTTOM.md}`;
  // bleed → the background spans the full viewport width (edge-to-edge) and the
  // content is re-centred in a wider container. Used by the split hero so it
  // looks full-width on desktop instead of a narrow centred card.
  const padded = bleed ? `fnl-full-bleed px-4 sm:px-6 ${vy}` : `rounded-3xl px-5 ${vy}`;
  const inner = (node: ReactNode) => (bleed ? <div className="mx-auto max-w-6xl">{node}</div> : node);

  // Pattern: a light wash of the colour + a faint tiled motif that slowly
  // drifts. Two layers (wash + pattern) so text on top stays dark & readable.
  if (t === 'pattern') {
    const color = bg!.bg_color || '#0f172a';
    return (
      <div className={`relative overflow-hidden ${padded}`} style={{ backgroundColor: hexA(color, 0.10) }}>
        <div className="fnl-bg-pattern pointer-events-none absolute inset-0" aria-hidden="true"
             style={{ backgroundImage: patternUrl(bg!.bg_pattern || 'leaves', color), backgroundRepeat: 'repeat' }} />
        <div className="relative">{inner(children)}</div>
      </div>
    );
  }

  let style: CSSProperties = {};
  let dark = false;
  let has = false;
  if (t === 'color') {
    style = { background: bg!.bg_color || '#0f172a' };
    dark = isDarkHex(bg!.bg_color);
    has = true;
  } else if (t === 'gradient') {
    style = { background: `linear-gradient(${bg!.bg_gradient_angle ?? 135}deg, ${bg!.bg_gradient_from || '#6366f1'}, ${bg!.bg_gradient_to || '#f59e0b'})` };
    dark = isDarkHex(bg!.bg_gradient_from);
    has = true;
  } else if (t === 'image' && bg!.bg_image_url) {
    style = {
      // cdnImage: CSS backgrounds bypass srcset, so without this the RAW
      // (up to 1920px) original downloads. 1440w (the banner ladder's top,
      // shared under the shape budget) covers a full-bleed band on desktop;
      // cdnImage passes through untouched when resizing is off.
      backgroundImage: `linear-gradient(rgba(0,0,0,0.45), rgba(0,0,0,0.45)), url(${JSON.stringify(cdnImage(bg!.bg_image_url, 1440))})`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
    };
    dark = true;
    has = true;
  }
  if (!has) {
    // No background — still apply the section's own vertical spacing. bleed
    // also widens the content (split hero) edge-to-edge.
    return bleed
      ? <div className={`fnl-full-bleed px-4 sm:px-6 ${vy}`}><div className="mx-auto max-w-6xl">{children}</div></div>
      : <div className={vy}>{children}</div>;
  }
  return <div className={`${padded} ${dark ? 'funnel-dark' : ''}`} style={style}>{inner(children)}</div>;
}

function Hero({ config, product, btn }: { config: FunnelBlockConfig['hero']; product: FunnelProduct; btn: BtnTheme }) {
  const img = config.image_url || product.image_url;
  const base = 'mt-1 text-2xl font-extrabold leading-tight sm:text-4xl';
  const split = config.layout === 'split';
  const slides = config.slide_urls && config.slide_urls.length > 0 ? config.slide_urls : (img ? [img] : []);

  // headline is sanitized inline HTML (bold/underline/highlight/colour);
  // fall back to the plain product name when empty.
  const html = (config.headline || '').trim();
  const hs = config.headline_style || 'plain';
  const headline = (() => {
    if (hs === 'gradient') {
      const cls = `${base} bg-gradient-to-r from-brand-500 to-amber-500 bg-clip-text text-transparent`;
      return html ? <h1 className={cls} dangerouslySetInnerHTML={{ __html: html }} /> : <h1 className={cls}>{product.name}</h1>;
    }
    if (hs === 'highlight') {
      return (
        <h1 className={base}>
          <span className="box-decoration-clone rounded bg-brand-100 px-2 text-brand-900">
            {html ? <span dangerouslySetInnerHTML={{ __html: html }} /> : product.name}
          </span>
        </h1>
      );
    }
    const cls = `${base} text-slate-900`;
    return html ? <h1 className={cls} dangerouslySetInnerHTML={{ __html: html }} /> : <h1 className={cls}>{product.name}</h1>;
  })();

  // Media: slider (>1 slide) / single image / nothing. The frame (white border)
  // is added by the SPLIT layout; centred shows it plain (unchanged look).
  const media = slides.length > 1
    ? <HeroSlider images={slides} alt={product.name} />
    : slides.length === 1
      ? (
        <div className="relative aspect-[4/3] overflow-hidden rounded-2xl bg-slate-100 ring-1 ring-slate-200">
          {/* fetchPriority: this IS the LCP image of the ad landing page. */}
          <FitImage src={slides[0]} alt={product.name} eager fetchPriority="high" sizes={DETAIL_SIZES} widths={DETAIL_WIDTHS} />
        </div>
      )
      : null;

  const eyebrow = config.eyebrow
    ? <RT as="p" className="text-sm font-semibold uppercase tracking-wide text-brand-600" html={config.eyebrow} />
    : null;
  const cta = (
    <a href="#funnel-order" className={ctaClass('inline-flex items-center gap-2 rounded-xl px-7 py-3 text-base font-bold shadow transition', btn)} style={ctaStyle(btn)}>
      <ShoppingBag className="h-5 w-5" /> <RT html={config.cta_label || 'Order Now'} />
    </a>
  );

  // SPLIT — text + accent-boxed sub on the left, framed image card on the right
  // (stacks on mobile). The white p-2 frame mimics the teachek-style card.
  if (split) {
    return (
      <section className="grid items-center gap-8 lg:min-h-[560px] lg:grid-cols-2">
        <div className="text-center lg:text-left">
          {eyebrow}
          {headline}
          {config.subheadline && (
            <div className="mx-auto mt-4 max-w-xl rounded-r-xl border-l-4 border-brand-500 bg-white px-4 py-3 text-left shadow-sm lg:mx-0">
              <p className="text-slate-600" dangerouslySetInnerHTML={{ __html: config.subheadline }} />
            </div>
          )}
          <div className="mt-6 flex justify-center lg:justify-start">{cta}</div>
        </div>
        {media && (
          <div className="rounded-2xl bg-white p-2 shadow-lg ring-1 ring-slate-200">
            <div className="overflow-hidden rounded-xl">{media}</div>
          </div>
        )}
      </section>
    );
  }

  // CENTERED (default — unchanged)
  return (
    <section className="text-center">
      {eyebrow}
      {headline}
      {config.subheadline && <p className="mx-auto mt-3 max-w-2xl text-slate-600" dangerouslySetInnerHTML={{ __html: config.subheadline }} />}
      {media && <div className="mx-auto mt-5 max-w-2xl">{media}</div>}
      <div className="mt-5">{cta}</div>
    </section>
  );
}

/* Auto-fading hero image slider (client island, so JS is fine).
   Slides 2..n are stacked absolutely INSIDE the visible hero box, so
   loading="lazy" never defers them (they intersect the viewport at load) —
   every slide used to download during the LCP window. Fix: SSR/first-paint
   renders ONLY slide 1 (the LCP); the rest mount after hydration, off the
   critical path. Non-JS ad traffic simply sees slide 1 — the slider needs JS
   to advance anyway. */
function HeroSlider({ images, alt }: { images: string[]; alt: string }) {
  const [i, setI] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  useEffect(() => {
    if (images.length <= 1) return;
    const t = setInterval(() => setI((p) => (p + 1) % images.length), 3500);
    return () => clearInterval(t);
  }, [images.length]);
  return (
    <div className="relative aspect-[4/3] overflow-hidden rounded-2xl bg-slate-100 ring-1 ring-slate-200">
      {images.map((src, idx) => (
        (idx === 0 || hydrated) ? (
          <img key={idx} src={src} srcSet={cdnSrcSet(src, DETAIL_WIDTHS)} sizes={cdnSrcSet(src, DETAIL_WIDTHS) ? DETAIL_SIZES : undefined} alt={alt}
               loading={idx === 0 ? 'eager' : 'lazy'} decoding="async" fetchPriority={idx === 0 ? 'high' : undefined}
               className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-700 ${idx === i ? 'opacity-100' : 'opacity-0'}`} />
        ) : null
      ))}
      <div className="absolute inset-x-0 bottom-3 flex justify-center gap-1.5">
        {images.map((_, idx) => (
          <button key={idx} type="button" aria-label={`Slide ${idx + 1}`} onClick={() => setI(idx)}
                  className={`h-2 rounded-full transition-all ${idx === i ? 'w-5 bg-white' : 'w-2 bg-white/60'}`} />
        ))}
      </div>
    </div>
  );
}

/* Image-based review screenshots — a 3D COVERFLOW carousel (the teachek look):
   centre card upright + prominent, side cards rotate back in perspective. Built
   on Embla (already a dependency) so it drags with a mouse on desktop AND swipes
   on touch. Cards are a FIXED height so Embla's geometry is stable even while
   the tall screenshots are still loading (the earlier loop drifted off-screen
   exactly because lazy images mis-measured the slides). No loop — autoplay wraps
   back to the start; the 3D transform is tweened from scroll progress. */
function ReviewScreenshots({ images }: { images: string[] }) {
  const [emblaRef, emblaApi] = useEmblaCarousel({ align: 'center', containScroll: false });
  const cards = useRef<HTMLElement[]>([]);
  const factor = useRef(1);

  const tween = useCallback((api: any) => {
    const engine = api.internalEngine();
    const progress = api.scrollProgress();
    api.scrollSnapList().forEach((snap: number, snapIndex: number) => {
      const diff = snap - progress;
      engine.slideRegistry[snapIndex].forEach((slideIndex: number) => {
        const node = cards.current[slideIndex];
        if (!node) return;
        const d = diff * factor.current;                 // ~0 centre, ±1 neighbour
        const c = Math.max(-1.6, Math.min(1.6, d));
        // teachek look: centre card flat + upright, neighbours rotate back ~45°
        // in REAL perspective (the slide wrapper is preserve-3d, so this no longer
        // flattens). translateZ pushes them back; perspective does the shrinking,
        // so the scale nudge stays small. Cards stay bright; a dark shade gives the
        // Swiper-style "slideShadows" depth cue.
        node.style.transform = `rotateY(${c * -45}deg) translateZ(${-Math.abs(c) * 90}px) scale(${1 - Math.min(Math.abs(d), 1) * 0.05})`;
        node.style.opacity = '1';
        node.style.zIndex = String(100 - Math.round(Math.abs(d) * 10));
        const shade = node.querySelector('.cf-shade') as HTMLElement | null;
        if (shade) shade.style.opacity = (Math.min(Math.abs(d), 1) * 0.32).toFixed(3);
      });
    });
  }, []);

  useEffect(() => {
    if (!emblaApi) return;
    const apply = () => {
      cards.current = emblaApi.slideNodes().map((s: HTMLElement) => s.querySelector('.cf-card') as HTMLElement);
      factor.current = Math.max(1, emblaApi.scrollSnapList().length - 1);
      tween(emblaApi);
    };
    apply();
    emblaApi.on('reInit', apply);
    emblaApi.on('scroll', () => tween(emblaApi));

    // Re-measure once the lazy screenshots have loaded (Embla sizes the snaps
    // at init, before tall images give the slides their real height).
    const imgs = Array.from(emblaApi.rootNode().querySelectorAll('img')) as HTMLImageElement[];
    let pending = imgs.length;
    const onOne = () => { if (--pending <= 0) emblaApi.reInit(); };
    imgs.forEach((img) => { if (img.complete) onOne(); else img.addEventListener('load', onOne, { once: true }); });

    // Open balanced (middle card centred), then auto-advance; wrap at the end.
    emblaApi.scrollTo(Math.floor(emblaApi.slideNodes().length / 2), true);
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = () => { if (emblaApi.canScrollNext()) emblaApi.scrollNext(); else emblaApi.scrollTo(0); };
    const start = () => { if (!timer) timer = setInterval(tick, 3000); };
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    start();
    emblaApi.on('pointerDown', stop);
    emblaApi.on('pointerUp', start);
    const root = emblaApi.rootNode();
    root.addEventListener('mouseenter', stop);
    root.addEventListener('mouseleave', start);
    return () => { stop(); root.removeEventListener('mouseenter', stop); root.removeEventListener('mouseleave', start); };
  }, [emblaApi, tween]);

  // One image → no carousel, just a centred card. (After the hooks so the
  // Rules of Hooks hold; Embla simply never mounts since emblaRef is unused.)
  if (images.length === 1) {
    return (
      <div className="mx-auto max-w-xs">
        <div className="relative aspect-[4/5] overflow-hidden rounded-2xl bg-slate-100 shadow-xl ring-1 ring-slate-200">
          {/* lazy: decorative blur layer, below the fold — an eager <img> also
              makes React 19's SSR emit a head preload competing with the hero. */}
          <img src={cdnBlurThumb(images[0])} aria-hidden="true" loading="lazy" decoding="async" className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-2xl" />
          <img src={images[0]} srcSet={cdnSrcSet(images[0])} sizes={cdnSrcSet(images[0]) ? '(min-width: 640px) 420px, 90vw' : undefined} alt="Customer review" loading="lazy" className="relative z-[1] h-full w-full object-contain" />
        </div>
      </div>
    );
  }

  return (
    // Full-bleed band, but the cards live in a centred container capped to the
    // SAME width as every other funnel section (max-w-6xl) so the 3 cards line
    // up flush with the hero / order form / etc. on wide screens instead of
    // spreading wider. Full-bleed only lets the rotated side cards breathe past
    // the column on narrower screens without clipping.
    <div className="fnl-full-bleed">
      <div className="relative mx-auto max-w-6xl px-4 sm:px-6">
        <div className="overflow-hidden" ref={emblaRef} style={{ perspective: '1300px' }}>
          <div className="flex" style={{ transformStyle: 'preserve-3d' }}>
            {images.map((src, i) => (
              <div key={i} className="relative min-w-0 shrink-0 grow-0 basis-[82%] cursor-grab px-2.5 active:cursor-grabbing sm:basis-1/2 lg:basis-[30%]"
                   style={{ transformStyle: 'preserve-3d' }}>
              {/* lg cards are <1/3 width so the 3 cards sit centred WITH side
                  margin — the rotated side cards then stay fully inside the
                  overflow-hidden window instead of being sliced flat at the
                  edges (the earlier "cropping"). */}
              {/* aspect-ratio (not a fixed px height) keeps cards a uniform shape
                  AND gives Embla a stable size before images load. The full
                  screenshot shows via object-contain over a blurred self-fill,
                  so nothing is cropped regardless of the upload's dimensions. */}
              <div className="cf-card relative aspect-[4/5] overflow-hidden rounded-2xl bg-slate-100 shadow-2xl ring-1 ring-slate-200 will-change-transform"
                   style={{ transformOrigin: 'center center' }}>
                <img src={cdnBlurThumb(src)} aria-hidden="true" draggable={false} loading="lazy" decoding="async" className="pointer-events-none absolute inset-0 h-full w-full scale-110 select-none object-cover opacity-50 blur-2xl" />
                <img src={src} srcSet={cdnSrcSet(src)} sizes={cdnSrcSet(src) ? '(min-width: 640px) 300px, 45vw' : undefined} alt={`Customer review ${i + 1}`} loading="lazy" draggable={false} className="relative z-[1] h-full w-full select-none object-contain" />
                <div className="cf-shade pointer-events-none absolute inset-0 z-[2] bg-slate-900" style={{ opacity: 0 }} />
              </div>
            </div>
          ))}
        </div>
      </div>

      <button type="button" aria-label="Previous reviews" onClick={() => emblaApi?.scrollPrev()}
              className="absolute left-3 top-1/2 z-[200] hidden -translate-y-1/2 items-center justify-center rounded-full bg-white/95 p-2.5 text-slate-700 shadow-lg ring-1 ring-slate-200 transition hover:bg-white sm:flex">
        <ChevronLeft className="h-5 w-5" />
      </button>
      <button type="button" aria-label="Next reviews" onClick={() => emblaApi?.scrollNext()}
              className="absolute right-3 top-1/2 z-[200] hidden -translate-y-1/2 items-center justify-center rounded-full bg-white/95 p-2.5 text-slate-700 shadow-lg ring-1 ring-slate-200 transition hover:bg-white sm:flex">
        <ChevronRight className="h-5 w-5" />
      </button>
      </div>
    </div>
  );
}

// Benefit tile palette — soft tinted card + a darker icon-tile, keyed by
// `tone`. `featured` is the DARK background the wide last card uses (white
// text on all of them): the tone select applies there too — emerald (the
// default) keeps the tenant-brand dark, so existing funnels look unchanged.
const BENEFIT_TONES: Record<string, { bg: string; tile: string; featured: string }> = {
  amber:   { bg: 'bg-amber-50',  tile: 'bg-amber-100 text-amber-700',   featured: 'bg-amber-700' },
  emerald: { bg: 'bg-brand-50',  tile: 'bg-brand-100 text-brand-700',   featured: 'bg-brand-700' },
  rose:    { bg: 'bg-rose-50',   tile: 'bg-rose-100 text-rose-600',     featured: 'bg-rose-700' },
  sky:     { bg: 'bg-sky-50',    tile: 'bg-sky-100 text-sky-700',       featured: 'bg-sky-700' },
  purple:  { bg: 'bg-purple-50', tile: 'bg-purple-100 text-purple-700', featured: 'bg-purple-700' },
  slate:   { bg: 'bg-slate-50',  tile: 'bg-slate-100 text-slate-700',   featured: 'bg-slate-700' },
};
type BenefitItem = { icon?: string; tone?: string; title?: string; body?: string; featured?: boolean; featured_width?: string };
// Back-compat: legacy benefits were plain strings → render as a title-only card.
function normBenefit(b: string | BenefitItem): BenefitItem {
  return typeof b === 'string' ? { icon: 'sparkles', tone: 'emerald', title: b, body: '' } : (b || {});
}
function Benefits({ config }: { config: FunnelBlockConfig['benefits'] }) {
  const items = (config.items as (string | BenefitItem)[])
    .map(normBenefit)
    .filter((b) => (b.title || '').trim() !== '' || (b.body || '').trim() !== '');
  if (!items.length) return null;
  return (
    <section>
      {config.title && <RT as="h2" className="mb-6 text-center text-2xl font-extrabold text-slate-900 sm:text-3xl" html={config.title} />}
      <div className="mx-auto grid max-w-5xl gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((b, i) => {
          // Featured is OPT-IN per card (builder checkbox) — nothing is
          // featured by default. A featured card is dark-highlighted at
          // NORMAL card width unless a width was explicitly chosen:
          // 'two_thirds' spans 2 of the lg 3 columns, 'full' the whole row
          // (sm's 2-col grid makes either wide option a full row).
          const featured = !!b.featured;
          const wide =
            b.featured_width === 'two_thirds' ? 'sm:col-span-2 lg:col-span-2'
            : b.featured_width === 'full' ? 'sm:col-span-2 lg:col-span-3'
            : null;
          const tone = BENEFIT_TONES[b.tone || 'emerald'] ?? BENEFIT_TONES.emerald;
          if (featured && wide) {
            return (
              <div key={i} className={`flex items-center gap-5 rounded-2xl ${tone.featured} p-6 text-white shadow-sm ${wide}`}>
                <div className="inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-white/15">
                  <BadgeIcon name={b.icon || 'sparkles'} className="h-7 w-7 text-white" />
                </div>
                <div>
                  {b.title && <RT as="h3" className="text-lg font-bold leading-snug" html={b.title} />}
                  {b.body && <RT as="p" className="mt-1 text-sm text-white/85" html={b.body} />}
                </div>
              </div>
            );
          }
          // Normal-width featured: same size/structure as a regular card,
          // just dark-highlighted.
          if (featured) {
            return (
              <div key={i} className={`flex items-start gap-4 rounded-2xl ${tone.featured} p-6 text-white shadow-sm`}>
                <div className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/15">
                  <BadgeIcon name={b.icon || 'sparkles'} className="h-6 w-6 text-white" />
                </div>
                <div className="min-w-0">
                  {b.title && <RT as="h3" className="font-bold leading-snug" html={b.title} />}
                  {b.body && <RT as="p" className="mt-1 text-sm text-white/85" html={b.body} />}
                </div>
              </div>
            );
          }
          // Same icon-beside-text row as the featured card (tenant request:
          // the stacked icon-above-title version read as a broken line).
          // items-start, not center: with a multi-line body the icon should
          // hang with the TITLE line, not float mid-card.
          return (
            <div key={i} className={`flex items-start gap-4 rounded-2xl ${tone.bg} p-6 ring-1 ring-black/5`}>
              <div className={`inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${tone.tile}`}>
                <BadgeIcon name={b.icon || 'sparkles'} className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                {b.title && <RT as="h3" className="font-bold leading-snug text-slate-900" html={b.title} />}
                {b.body && <RT as="p" className="mt-1 text-sm text-slate-600" html={b.body} />}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Gallery({ images, name }: { images: string[]; name: string }) {
  return (
    <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {images.slice(0, 8).map((src, i) => (
        <div key={i} className="relative aspect-square overflow-hidden rounded-xl bg-slate-100 ring-1 ring-slate-200">
          <img src={src} srcSet={cdnSrcSet(src)} sizes={cdnSrcSet(src) ? '(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw' : undefined} alt={`${name} — photo ${i + 1}`} loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
        </div>
      ))}
    </section>
  );
}

function PriceBlock({ config, product, offer = false }: { config: FunnelBlockConfig['price']; product: FunnelProduct; offer?: boolean }) {
  const off = discountPct(product.price, product.compare_at_price);
  const from = offer && offerPriceIsFrom(product);
  return (
    <section className="text-center">
      <div className="inline-flex flex-wrap items-baseline justify-center gap-3 rounded-2xl bg-brand-50 px-6 py-4 ring-1 ring-brand-100">
        <span className="text-3xl font-extrabold text-rose-600">{formatBDT(product.price, { currency: product.currency })}{from && ` ${OFFER_COPY.from}`}</span>
        {product.compare_at_price && product.compare_at_price > product.price && (
          <span className="text-lg text-slate-500 line-through">{formatBDT(product.compare_at_price, { currency: product.currency })}</span>
        )}
        {off && <span className="rounded-full bg-rose-600 px-2.5 py-1 text-xs font-bold text-white">{offer ? `${bnDigits(off)}${OFFER_COPY.pctOff}` : <>Save {off}%</>}</span>}
      </div>
      {config.note && <RT as="p" className="mt-2 text-sm text-slate-500" html={config.note} />}
    </section>
  );
}

/**
 * Counts to the offer link's own end; nothing when it has none. The first draw
 * is the server's, so it hydrates as sent. From then on the visitor's clock
 * only measures the time since this page arrived, whatever it says itself.
 */
function OfferCountdown({ endsAt, serverNow }: { endsAt: string | null; serverNow: number }) {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (!endsAt) return;
    const [nav] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    const arrived = Date.now() - (performance.now() - (nav?.responseStart ?? 0));
    const tick = () => setNow(serverNow + (Date.now() - arrived));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [endsAt, serverNow]);
  const left = offerTimeLeft(endsAt, now);
  return left ? <p role="timer" aria-label={`${OFFER_COPY.ends}: ${left}`} className="mt-2 text-2xl font-extrabold tabular-nums text-amber-900" data-offer-countdown>{left}</p> : null;
}

/** `timer` (an offer page) stands in for the builder's own countdown, which starts again for every visitor. */
function Urgency({ config, timer }: { config: FunnelBlockConfig['urgency']; timer?: ReactNode }) {
  const [left, setLeft] = useState((config.countdown_minutes || 0) * 60);
  useEffect(() => {
    if (!config.countdown_minutes) return;
    const t = setInterval(() => setLeft((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(t);
  }, [config.countdown_minutes]);
  const hh = String(Math.floor(left / 3600)).padStart(2, '0');
  const mm = String(Math.floor((left % 3600) / 60)).padStart(2, '0');
  const ss = String(left % 60).padStart(2, '0');
  return (
    <section className="rounded-2xl bg-amber-50 px-5 py-4 text-center ring-1 ring-amber-200">
      <p className="flex items-center justify-center gap-2 font-bold text-amber-900"><Clock className="h-5 w-5" /> <RT html={config.headline} /></p>
      {config.stock_text && <RT as="p" className="mt-1 text-sm text-amber-700" html={config.stock_text} />}
      {timer ?? (config.countdown_minutes > 0 && <p className="mt-2 text-2xl font-extrabold tabular-nums text-amber-900">{hh}:{mm}:{ss}</p>)}
    </section>
  );
}

function WhyUs({ config }: { config: FunnelBlockConfig['why_us'] }) {
  return (
    <section>
      {config.title && <RT as="h2" className="mb-4 text-center text-xl font-bold text-slate-900" html={config.title} />}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {config.items.map((w, i) => (
          <div key={i} className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
            <RT as="p" className="font-semibold text-slate-900" html={w.title} />
            {w.body && <RT as="p" className="mt-1 text-sm text-slate-600" html={w.body} />}
          </div>
        ))}
      </div>
    </section>
  );
}

/* ── Video (YouTube lite embed) ───────────────────────────────────────────
   The heavy YouTube player only loads when the visitor taps play — until then
   it's just the thumbnail (img.youtube.com always serves hqdefault) with a
   play button, so the ad lander stays fast. The embed uses youtube-nocookie
   and the API-validated video id, never a raw pasted URL. */
function VideoBlock({ config }: { config: NonNullable<FunnelBlockConfig['video']> }) {
  const [playing, setPlaying] = useState(false);
  const id = config.youtube_id as string;
  return (
    <section className="mx-auto max-w-2xl">
      {config.title && <RT as="h2" className="mb-4 text-center text-xl font-bold text-slate-900" html={config.title} />}
      <div className="relative aspect-video overflow-hidden rounded-2xl bg-slate-900 shadow-md ring-1 ring-slate-200">
        {playing ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`}
            title={config.title || 'Video'}
            className="absolute inset-0 h-full w-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
          />
        ) : (
          <button type="button" onClick={() => setPlaying(true)} aria-label="Play video" className="group absolute inset-0 h-full w-full cursor-pointer">
            <img src={`https://img.youtube.com/vi/${id}/hqdefault.jpg`} alt="" loading="lazy"
                 className="absolute inset-0 h-full w-full object-cover transition group-hover:scale-[1.02]" />
            <span className="absolute inset-0 bg-black/10 transition group-hover:bg-black/20" aria-hidden="true" />
            <span className="absolute left-1/2 top-1/2 grid h-14 w-20 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-2xl bg-red-600 shadow-lg transition group-hover:scale-105" aria-hidden="true">
              <span className="ml-1 inline-block border-y-[10px] border-l-[17px] border-y-transparent border-l-white" />
            </span>
          </button>
        )}
      </div>
    </section>
  );
}

// Funnel reviews = the curated screenshot carousel ONLY. The product's catalog
// text reviews are deliberately NOT shown here — a funnel is a single-product ad
// lander, and pulling in generic store reviews (often unrelated to this product)
// reads as noise. Upload review screenshots for social proof instead.
function Reviews({ config }: { config: FunnelBlockConfig['reviews'] }) {
  const shots = config.screenshot_urls ?? [];
  if (shots.length === 0) return null;
  return (
    <section>
      {config.title && (
        <div className="mb-6 text-center">
          <RT as="h2" className="text-2xl font-extrabold text-slate-900 sm:text-3xl" html={config.title} />
          {/* teachek-style accent underline under the section title */}
          <div className="mx-auto mt-2 h-1 w-16 rounded-full bg-brand-500" />
        </div>
      )}
      <ReviewScreenshots images={shots} />
    </section>
  );
}

function Certifications({ config }: { config: NonNullable<FunnelBlockConfig['certifications']> }) {
  const imgs = config.image_urls ?? [];
  if (imgs.length === 0) return null;
  return (
    <section>
      {config.title && (
        <div className="mb-6 text-center">
          <RT as="h2" className="text-2xl font-extrabold text-slate-900 sm:text-3xl" html={config.title} />
          <div className="mx-auto mt-2 h-1 w-16 rounded-full bg-brand-500" />
        </div>
      )}
      <CertSlider items={imgs.map((url) => ({ url }))} />
    </section>
  );
}

function Faq({ config }: { config: FunnelBlockConfig['faq'] }) {
  return (
    <section>
      <h2 className="mb-4 text-center text-xl font-bold text-slate-900">FAQ</h2>
      <div className="mx-auto grid max-w-4xl items-start gap-3 sm:grid-cols-2">
        {config.items.map((f, i) => (
          <details key={i} className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
            <summary className="cursor-pointer font-semibold text-slate-900"><RT html={f.q} /></summary>
            <RT as="p" className="mt-2 text-sm leading-relaxed text-slate-600" html={f.a} />
          </details>
        ))}
      </div>
    </section>
  );
}

function TrustBadges({ items }: { items: { icon: string; title: string }[] }) {
  return (
    <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {items.map((b, i) => (
        <div key={i} className="flex flex-col items-center gap-1.5 rounded-xl bg-white p-4 text-center ring-1 ring-slate-200">
          <BadgeIcon name={b.icon} className="h-6 w-6 text-brand-600" />
          <RT className="text-xs font-medium text-slate-700" html={b.title} />
        </div>
      ))}
    </section>
  );
}

// Cross-sell row at the bottom of the funnel: the merchant's hand-picked
// products (resolved server-side, in pick order). Each card links to that
// product's own storefront page — the funnel stays single-focus above.
function RelatedProducts({ heading, products, btn, website }: { heading: string; products: ProductCard[]; btn: BtnTheme; website?: Website | null }) {
  return (
    <section>
      <RT as="h2" className="mb-4 text-center text-xl font-bold text-slate-900 sm:text-2xl" html={heading || 'You may also like'} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
        {products.slice(0, 8).map((p) => {
          const off = discountPct(p.price, p.compare_at_price);
          return (
            <a
              key={p.id}
              href={siteHref(website, `/products/${p.slug}`)}
              className="group flex flex-col overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200 transition hover:shadow-lg hover:ring-brand-300"
            >
              <div className="relative aspect-square overflow-hidden bg-slate-50">
                {p.image_url ? (
                  <img
                    src={cdnImage(p.image_url, 192)}
                    srcSet={cdnSrcSet(p.image_url)}
                    sizes="(min-width: 1024px) 260px, 45vw"
                    alt={p.name}
                    loading="lazy"
                    className="absolute inset-0 h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                  />
                ) : null}
                {off ? (
                  <span className="absolute left-2 top-2 rounded-full bg-rose-600 px-2 py-0.5 text-[11px] font-bold text-white">-{off}%</span>
                ) : null}
              </div>
              <div className="flex flex-1 flex-col p-3">
                <h3 className="line-clamp-2 text-sm font-semibold text-slate-900">{p.name}</h3>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-base font-bold text-slate-900">{formatBDT(p.price, { currency: p.currency })}</span>
                  {p.compare_at_price && p.compare_at_price > p.price ? (
                    <span className="text-xs text-slate-400 line-through">{formatBDT(p.compare_at_price, { currency: p.currency })}</span>
                  ) : null}
                </div>
                <span className={ctaClass('mt-3 block rounded-xl py-2 text-center text-sm font-bold', btn)} style={ctaStyle(btn)}>
                  Buy now
                </span>
              </div>
            </a>
          );
        })}
      </div>
    </section>
  );
}

/* ── Order form — reuses the checkout schema, payment picker + submitOrder ── */
/**
 * The funnel's order form. Also the private offer page's (views/offer.tsx):
 * with `offerToken` the order carries the link's token and the API prices it
 * from the link (never from these figures), the abandoned-cart beacon stays
 * off (the call list would place it at the ordinary price, and its page
 * address would keep the token), and the token never rides in funnel_url.
 * `preview` (the shop looking at its own offer page): nothing is ever sent.
 */
export function OrderForm({ config, product, meta, btn, visitorCountry, offerToken, preview = false }: { config: FunnelBlockConfig['order_form']; product: FunnelProduct; meta: StorefrontMeta; btn: BtnTheme; visitorCountry: string | null; offerToken?: string; preview?: boolean }) {
  // Price by quantity (lib/quantity-pricing): the product's table and minimum.
  // With a price table the packs' own prices are ignored (the product's price
  // is the base); a minimum alone keeps today's prices. Either way the
  // quantity starts at — and never goes under — the minimum. An offer link's
  // product carries none: the link prices the order.
  const qp = readQuantityPricing(product.quantity_pricing);
  const priceTable = hasPriceTable(qp);
  const minQty = minimumQty(qp);
  const qpWords = qpLang(product.name, meta.name);
  const qpTable = quantityTableText(qp, qpWords, product.currency);
  const qpMinimum = minimumText(qp, qpWords);
  const [qty, setQty] = useState(minQty);
  // Open on the merchant's pre-selected "default pack" (e.g. 3KG) when one is
  // flagged; otherwise fall back to the first variant (old products, none set).
  const [variantIdx, setVariantIdx] = useState<number | null>(
    (product.variants.find((v) => v.is_default) ?? product.variants[0])?.index ?? null,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The order button's lock after a 409 payment_unresolved (see usePayWait);
  // `waitLeft`, below, is what is left of it for the method now selected.
  const payWait = usePayWait();
  // The shopper's own payment pick (null until they choose); the method in
  // force is derived below so it is always one the store offers for this
  // order. Same contract as checkout.tsx.
  const [pickedMethod, setPickedMethod] = useState<PaymentMethod | null>(null);
  // After the order API REFUSED a payment method (422): the store's payment
  // options as re-read from the browser, the methods refused since (each with
  // its code — about the store, or only about this pack / quantity), and the
  // line that says what changed. Same contract as checkout.tsx.
  const [payMeta, setPayMeta] = useState<Awaited<ReturnType<typeof refreshPaymentMeta>>>(null);
  const [refusals, setRefusals] = useState<PaymentRefusal[]>([]);
  const [payNotice, setPayNotice] = useState<{ text: string; code: string } | null>(null);
  // The gateway is about to take money for something the screen does not say
  // (see payPauseFor — another amount, or an order an earlier submit placed):
  // the order's payment link, held until the shopper has read which order and
  // how much, and tapped through. `heldPay` keeps the link when the shopper
  // steps back (PAY_PAUSE_BACK_LABEL) and the box is hidden; `placedAs` is the
  // order this form placed, as sent. Same contract as checkout.tsx.
  const [payConfirm, setPayConfirm] = useState<PayPause | null>(null);
  const payBox = useRef<HTMLDivElement>(null);
  const orderBtn = useRef<HTMLButtonElement>(null);
  const steppedBack = useRef(false);
  const heldPay = useRef<HeldPay | null>(null);
  const placedAs = useRef<PlacedOrder | null>(null);
  // 'manual_full' (lib/manual-full): the shopper's claim, the API's answer
  // about it, and the amount shown before a 409 amount_changed. Plain state
  // for the life of the form — never stored, never in a beacon or a pixel.
  // Same contract as checkout.tsx.
  const [mfTrx, setMfTrx] = useState('');
  const [mfLast4, setMfLast4] = useState('');
  const [mfError, setMfError] = useState<ManualClaimError | null>(null);
  const [mfChangedFrom, setMfChangedFrom] = useState<number | null>(null);

  const zones = meta.shipping?.zones ?? [];
  const requireZone = !!(meta.shipping?.enabled && zones.length > 0);
  const schema = useMemo(() => makeOrderSchema(requireZone), [requireZone]);
  const form = useForm<FormData>({ resolver: zodResolver(schema), defaultValues: { shipping_zone: zones[0]?.code ?? '' } });

  const variant = (variantIdx != null ? product.variants.find((v) => v.index === variantIdx) : null) ?? null;
  // A row whose size is a comma list ("M, L, XL" — one row per colour) needs
  // the ONE size chosen, or the order records the whole range.
  const sizeOpts = sizeOptions(variant?.size);
  // Picker captions: the row's real axis ("Maroon"), never the combined
  // "Color: Maroon · Size: M, L, XL" label — the size range is the separate
  // "Choose size" chips' job.
  const optionCaptions = optionNames(product.variants);
  // One option on an offer page is nothing to choose: it is said in words.
  const onlyOption = offerToken && product.variants.length === 1 ? product.variants[0] : null;
  const onlyOptionWords = onlyOption && offerOptionWords(onlyOption);
  const [sizeChoice, setSizeChoice] = useState<string | null>(null);
  useEffect(() => setSizeChoice(null), [variantIdx]);
  const sizeMissing = sizeOpts.length > 0 && !sizeChoice;
  const unitPrice = lineUnitPrice(qp, product.price, variant?.price);

  // One begin_checkout/InitiateCheckout per funnel visit — a failed submit
  // (network error, out-of-stock) re-runs onSubmit on retry and would
  // otherwise re-push the event each click.
  const beganCheckout = useRef(false);
  const sentPaymentInfo = useRef(false);
  // Synchronous re-entrancy guard + per-mount Idempotency-Key part — same
  // rationale as checkout.tsx: `disabled={submitting}` can't stop a rapid
  // double-tap (async zod validation), and the key collapses racing/replayed
  // submits to ONE order server-side (one order, one Purchase).
  const inflight = useRef(false);
  const idemKey = useRef(mintEventId());
  const inStock = variant ? variant.in_stock : product.in_stock;

  // Coming BACK from the order page restores this island from bfcache with
  // submitting=true baked in — the order button would be stuck on "Placing
  // order…" forever. Same fix as checkout.tsx. A restored-page resubmit of
  // the same funnel order collapses server-side via the Idempotency-Key. A
  // held payment link (payConfirm / heldPay) goes too — it has been used.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        inflight.current = false;
        setSubmitting(false);
        setPayConfirm(null);
        heldPay.current = null;
      }
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  const selectedZone = form.watch('shipping_zone');
  const zone = zones.find((z) => z.code === selectedZone);
  const qpPrice = priceTable ? priceFor(qp, product.price, qty) : null;
  const subtotal = qpPrice?.ok ? qpPrice.total : unitPrice * qty;
  // The funnel's one product, on the picked pack: free when that pack (or its
  // product) is free to the zone (lib/free-delivery), else the zone's fee
  // unless the threshold is reached.
  const freeLines = [{ free_delivery: variantFreeDelivery(variant, product.free_delivery) }];
  const shippingFee = deliveryFee(meta.shipping, freeLines, zone, subtotal);
  const total = subtotal + shippingFee;
  // How this order is paid: whichever of COD / pay online / pay an advance
  // online the store offers (meta.payment_methods — COD is not guaranteed).
  // `liveMeta` = the page's meta with its payment part as last re-read (see
  // payMeta); `refused` takes out what the order API has since turned down.
  const liveMeta = payMeta ? { ...meta, ...payMeta } : meta;
  const refused = refusals.map((r) => r.method);
  const payMethods = paymentMethodsForCart(liveMeta, subtotal, total, refused);
  const payMethod = resolvePaymentMethod(pickedMethod, payMethods, onlineAdvanceCoversOrder(liveMeta, subtotal, total));
  const payOnline = isOnlineMethod(payMethod);
  const waitLeft = payWait.leftFor(payMethod);
  const onlineAdvance = onlineAdvanceAmountFor(liveMeta, subtotal, total);
  const payNowAdvance = payMethod === 'online_advance' && onlineAdvance < total;
  // The funnel's one line, exactly as the order POST sends it — also the
  // payment-quote body for 'manual_full'.
  const orderItems = [{
    product_id: product.id,
    variant_index: variant ? variant.index : null,
    ...(sizeChoice ? { variant: { size: sizeChoice } } : {}),
    quantity: qty,
  }];
  // 'manual_full': the shop's numbers and the server's amount for THIS pack,
  // size, quantity, delivery area (and offer link) — asked again on every
  // change, only while the method is selected. Same contract as checkout.tsx.
  const manualOffer = payMethod === 'manual_full' ? manualFullOffer(liveMeta) : null;
  const mfQuote = useManualQuote(
    manualOffer && !preview
      ? {
          items: orderItems,
          shipping_zone: selectedZone || undefined,
          ...(offerToken ? { offer_token: offerToken } : {}),
        }
      : null,
  );
  const mfClaim = manualClaim({ trx: mfTrx, last4: mfLast4 });
  const mfAmount = mfQuote.quote.status === 'ready' ? mfQuote.quote.amount : null;
  const manualBlocked = payMethod === 'manual_full' && (mfAmount === null || !mfClaim.ready);
  useEffect(() => {
    if (payMethod !== 'manual_full') {
      setMfError(null);
      setMfChangedFrom(null);
    }
  }, [payMethod]);
  // The builder's stock heading promises Cash on Delivery; on a store that
  // does not offer it that stock text is dropped (the tenant's own wording
  // is kept as written).
  const takesCod = payMethods.includes('cod');
  const orderHeading = config.heading && (takesCod || !isStockCodCopy(config.heading))
    ? config.heading
    : offerToken ? OFFER_COPY.heading
    : takesCod ? 'Order now — Cash on Delivery' : 'Order now';
  // A COD-only store keeps the form exactly as it was — the picker only
  // appears when there is a choice to make or COD is not what's on offer.
  const showPayPicker = payMethods.length > 1 || payMethods[0] !== 'cod';
  // The manual wallet advance is a COD thing (the online methods collect
  // their money at the gateway) and applies only when the policy owes
  // something for THIS subtotal. A zero-charge, threshold-only policy makes
  // the box appear/vanish as the qty stepper crosses the threshold; gate on
  // the computed amount so the box (and the last-4 requirement) tracks that.
  // Absent on old cached payloads → box simply hidden.
  const codHasAdvance = !!(liveMeta.advance_payment && advanceAmountFor(liveMeta.advance_payment, subtotal) > 0);
  const advancePolicy = payMethod === 'cod' ? liveMeta.advance_payment ?? null : null;
  const advance = advancePolicy && advanceAmountFor(advancePolicy, subtotal) > 0 ? advancePolicy : null;
  const districtEnabled = !!meta.checkout?.district_enabled;
  const whatsappEnabled = !!meta.checkout?.whatsapp_enabled;

  // An advance refused for one order can be right for another (the rule did
  // not owe one at that subtotal), so THAT refusal — and the line about it —
  // ends with the pack / quantity it was made for. A method the STORE does
  // not offer stays off the picker whatever is ordered — same contract as
  // checkout.tsx.
  useEffect(() => {
    setRefusals(refusalsForNewCart);
    setPayNotice((n) => (n && refusalEndsWithCart(n.code) ? null : n));
  }, [variantIdx, qty]);
  // A held payment link (payConfirm) belongs to the order exactly as it was
  // sent. Change the pack, the quantity, how it is paid or where it goes, and
  // the normal button comes back — the next submit goes through the server's
  // own dedup (same order + method → the same order, its link renewed).
  useEffect(() => {
    setPayConfirm(null);
  }, [variantIdx, qty, sizeChoice, payMethod, selectedZone]);
  // …and so does any edit to the form itself (name, phone, address, note) —
  // the link is not lost (heldPay). Same contract as checkout.tsx.
  useEffect(() => {
    const sub = form.watch(() => setPayConfirm(null));
    return () => sub.unsubscribe();
  }, [form]);
  // The box replaces the button that was just pressed, which has already
  // dropped the focus: the box is an alert and takes the focus itself (not
  // the button — a second Enter must not skip the figure), never out of a
  // field the shopper is typing in. Stepping back (PAY_PAUSE_BACK_LABEL)
  // unmounts the link that was pressed: the focus then goes to the order
  // button that returns in its place — for that press only. Same contract as
  // checkout.tsx.
  useEffect(() => {
    if (payConfirm) {
      steppedBack.current = false;
      if (!isTextEntry(document.activeElement)) payBox.current?.focus();
      return;
    }
    if (steppedBack.current) {
      steppedBack.current = false;
      orderBtn.current?.focus();
    }
  }, [payConfirm]);

  // When the advance box leaves the screen (qty drops back under the threshold),
  // drop any half-typed last-4 so a stale value in a now-hidden field can't fail
  // the ≥4-digit rule and dead-end the order button (hidden-required-field class).
  useEffect(() => {
    if (!advance) {
      form.setValue('advance_sender_last4', '');
      form.clearErrors('advance_sender_last4');
    }
  }, [!advance]);

  // The checkout step, once per visit. A landing page has no checkout page to
  // enter: for a shop with server events it is the first thing the shopper
  // types into the form (startedTyping), for every other shop the first press
  // of the order button, as it always was.
  const beginCheckout = () => {
    if (beganCheckout.current) return;
    beganCheckout.current = true;
    pixel.initiateCheckout({
      value: subtotal,
      numItems: qty,
      currency: product.currency,
      items: [{ item_id: product.id.toString(), item_name: product.name, price: unitPrice, quantity: qty }],
      lines: stepLines(orderItems),
      offer: offerToken,
    });
  };
  const startedTyping = (e: FormEvent<HTMLFormElement>) => {
    if (serverEventsOn() && isTextEntry(e.target as Element)) beginCheckout();
  };

  // ── Abandoned Cart Recovery (same contract as checkout.tsx) ──
  // A valid phone starts the beacon; pack / size / qty changes re-send it;
  // page-leave flushes it. Funnels are single-product → a 1-line cart.
  const abandoned = useAbandonedCapture(() => {
    if (offerToken) return null;
    const v = form.getValues();
    const phone = (v.customer_phone ?? '').trim();
    if (!BD_PHONE_RE.test(phone)) return null;
    return {
      cart_key: getCartKey(),
      source: 'funnel',
      customer_phone: phone,
      customer_name: v.customer_name?.trim() || undefined,
      address: v.customer_address?.trim() || undefined,
      customer_city: districtEnabled ? v.customer_city?.trim() || undefined : undefined,
      thana: districtEnabled ? v.thana?.trim() || undefined : undefined,
      items: [{
        product_id: product.id,
        variant_index: variant ? variant.index : null,
        ...(sizeChoice ? { variant: { size: sizeChoice } } : {}),
        quantity: qty,
      }],
      funnel_url: typeof window !== 'undefined' ? window.location.href : undefined,
      // Where the shopper came from (the visit's utm_* included): always
      // sent. Never an offer here: its beacon is off (above).
      ...attributionFor('landing'),
    };
  });
  useEffect(() => {
    const sub = form.watch(() => abandoned.touch());
    return () => sub.unsubscribe();
  }, [form, abandoned.touch]);
  useEffect(() => {
    abandoned.touch();
  }, [variantIdx, qty, sizeChoice, abandoned.touch]);

  // While an order is being sent (`submitting` — it also spans the re-read of
  // the payment options after a refusal) the pack, the size, the quantity, the
  // delivery area and the payment method are locked — same contract as
  // checkout.tsx: what comes back is about the order AS SENT.
  async function onSubmit(values: FormData) {
    if (preview) return; // the button is disabled — belt and braces
    if (sizeMissing) return; // the button is disabled — belt and braces
    if (inflight.current) return;
    if (waitLeft > 0) return; // locked — see usePayWait
    // 'manual_full' without the server's amount or a claim — held (manualBlocked).
    const manual = payMethod === 'manual_full';
    if (manual && (mfAmount === null || !mfClaim.ready)) return;
    const input: CreateOrderInput = {
      customer_name:  values.customer_name,
      customer_phone: values.customer_phone,
      address:        values.customer_address,
      customer_city:  districtEnabled ? values.customer_city || undefined : undefined,
      thana:          districtEnabled ? values.thana || undefined : undefined,
      customer_whatsapp: whatsappEnabled && !isBlankWhatsApp(values.customer_whatsapp)
        ? values.customer_whatsapp?.trim()
        : undefined,
      device_id:      deviceId() || undefined,
      device_hint:    deviceHint(),
      // The COD advance box's last-4 — or, for 'manual_full', the last-4
      // fallback of the shopper's claim.
      advance_sender_last4: advance
        ? values.advance_sender_last4 || undefined
        : manual
          ? mfClaim.advance_sender_last4
          : undefined,
      shipping_zone:  values.shipping_zone || undefined,
      notes:          values.notes,
      // Funnels are single-product by design — a 1-element items[] cart.
      // `variant.size` = the ONE size chosen for a size-range row, so the
      // order records "L", never the whole "M, L, XL" list.
      items: orderItems,
      // Where the shopper came from: the visit's utm_* (the ad's, also when
      // it landed on another page first), referrer host, landing path (an
      // offer link's as "/offer"), first touch, Meta ids. `entry` + `ref_host`
      // always: a funnel page is "landing", a private offer link "offer".
      ...attributionFor(offerToken ? 'offer' : 'landing'),
      funnel_url:     typeof window !== 'undefined' ? withoutOfferToken(window.location.href, offerToken) : undefined,
      ...(offerToken ? { offer_token: offerToken } : {}),
      // Abandoned Cart Recovery: read BEFORE markOrdered() rotates the key.
      cart_key:       getCartKey(),
      // ALWAYS explicit — an omitted method means "COD" to the server, which
      // a store that has switched COD off rightly rejects.
      payment_method: payMethod,
      // 'manual_full': the Transaction ID (when given) and the amount the
      // shopper was shown — the server's own quote.
      ...(manual
        ? {
            ...(mfClaim.payment_trx_id ? { payment_trx_id: mfClaim.payment_trx_id } : {}),
            quoted_amount: mfAmount ?? undefined,
          }
        : {}),
    };
    // A payment link the shopper stepped back from and then changed nothing
    // about is offered again as it is — no request, never a second order
    // (see heldPauseFor; same contract as checkout.tsx).
    const sig = orderSubmitSignature(input);
    const held = heldPauseFor(heldPay.current, sig, Date.now());
    if (held) {
      setError(null);
      setPayNotice(null);
      setPayConfirm(held);
      return;
    }
    // The server is about to be asked, and it gives the held link's unpaid
    // order up for a new one, so the link goes first (see HeldPay; same
    // contract as checkout.tsx).
    const heldBefore = heldPay.current;
    heldPay.current = null;
    inflight.current = true;
    setSubmitting(true);
    setError(null);
    setPayNotice(null);
    setMfError(null);
    // GA4 item for the dataLayer half of the tracking calls (GTM tenants) —
    // funnels are single-product by design.
    const ga4Items = [{ item_id: product.id.toString(), item_name: product.name, price: unitPrice, quantity: qty }];
    try {
      beginCheckout();
      // The payment choice is made on this same form — same once-per-visit
      // guard, so a failed submit's retry doesn't re-push it.
      if (!sentPaymentInfo.current) {
        sentPaymentInfo.current = true;
        pixel.addPaymentInfo({ value: total, currency: product.currency, paymentType: payMethod, items: ga4Items, lines: stepLines(orderItems), zone: zone?.code, offer: offerToken });
      }
      const orderRes = await submitOrder(input, orderIdempotencyKey(idemKey.current, {
        customer_phone: values.customer_phone,
        items: [{
          product_id: product.id,
          variant_index: variant ? variant.index : null,
          ...(sizeChoice ? { variant: { size: sizeChoice } } : {}),
          quantity: qty,
        }],
      }));
      // What this form placed, as sent: a later `duplicate` answer for the
      // same order is compared with it (see payPauseFor).
      if (!orderRes.duplicate) placedAs.current = { orderNumber: orderRes.order_number, sig };
      // Order exists — stop further beacons (the redirect's page-leave flush
      // would resurrect the just-recovered row) and rotate the cart key.
      abandoned.markOrdered();
      const last4 = values.customer_phone.slice(-4);

      // ── Online payment: hand the browser to the gateway ──
      // Same contract as checkout.tsx. The order is parked awaiting payment;
      // the gateway bounces back to /order/{number}?payment=… with NO phone
      // param, so stash the last-4 for the order page. No client Purchase
      // pixel here — the order isn't paid yet (the server fires CAPI on
      // confirmation and the order page fires the browser/GA4 push, reading
      // the pay-track stash below). No cart note: this order never used the
      // cart, so confirming it must not empty one (see payCartKey).
      if (orderRes.payment?.redirect_url) {
        // This landing page (ad params and all), so the order page can offer
        // "Try again" if this payment does not go through (see payReturnKey).
        // Its own try — a throw here must not lose the stashes below.
        try {
          leavePayReturnNote(orderRes.order_number, window.location, localStorage, Date.now());
        } catch {
          /* storage blocked — the order page offers no "Try again" */
        }
        try {
          sessionStorage.setItem(`replybd:pay-phone:${orderRes.order_number}`, last4);
          // Written LAST: it's the only throw point that matters, and the
          // stashes above must not be lost to it.
          sessionStorage.setItem(
            `replybd:pay-track:${orderRes.order_number}`,
            JSON.stringify({
              phone: values.customer_phone,
              items: ga4Items,
              metaEventId: orderRes.meta_event_id ?? undefined,
            }),
          );
        } catch {
          /* storage blocked — the order page falls back to its lookup form */
        }
        // The server stamped a different charge than the pay button promised:
        // hold the link and show the real figure first — same contract as
        // checkout.tsx. The order and the stashes above stand either way;
        // nothing is paid yet, so still no Purchase pixel. An order an
        // EARLIER submit placed (the 90s dedup answering a resubmit) is said
        // to be that, and pauses even at an unchanged amount when this form
        // knows it sent it with other details.
        const pause = payPauseFor({
          url: orderRes.payment.redirect_url,
          orderNumber: orderRes.order_number,
          duplicate: orderRes.duplicate === true,
          promised: payNowAdvance ? onlineAdvance : total,
          serverAmount: orderRes.payment.amount,
          promisedTotal: total,
          orderTotal: orderRes.total,
          method: payMethod,
          sig,
          placed: placedAs.current,
        });
        // A link the server has just issued outdates any held from before.
        heldPay.current = pause && !pause.earlier ? { sig, at: Date.now(), method: payMethod, pause } : null;
        if (pause) {
          setPayConfirm(pause);
          inflight.current = false;
          setSubmitting(false);
          return;
        }
        window.location.href = orderRes.payment.redirect_url;
        return;
      }

      // A replay of an order that is already CANCELLED (the dedup window
      // answering for an attempt the gateway declined) is not "your order was
      // placed" — say so and let the shopper order again.
      if (orderRes.duplicate && orderRes.status === 'canceled') {
        setError('Your earlier attempt at this order was cancelled. Please wait a minute and place the order again.');
        inflight.current = false;
        setSubmitting(false);
        return;
      }

      // Online requested but NO payment link came back — never the COD
      // success path (no placed=1, no Purchase pixel):
      //  - a replay of an order still awaiting payment whose gateway re-init
      //    failed → say so and let the shopper retry;
      //  - a replay of an order that already resolved → the order page shows
      //    the REAL payment outcome.
      if (payOnline) {
        if (orderRes.status === 'awaiting_payment') {
          setError(paymentRetryHint(payMethods));
          inflight.current = false;
          setSubmitting(false);
          return;
        }
        try {
          sessionStorage.setItem(`replybd:pay-phone:${orderRes.order_number}`, last4);
        } catch { /* falls back to the lookup form */ }
        window.location.href = `/order/${orderRes.order_number}?phone=${last4}`;
        return;
      }

      // A manual payment is a claim the shop has yet to check: the thank-you
      // page says so, never "paid" — unless the API says the shop's payment
      // SMS already matched it (same as checkout.tsx).
      const checkFlag = orderRes.payment_check_pending === true ? '&check=1' : '';
      const dest = `/order/${orderRes.order_number}?placed=1&phone=${last4}${checkFlag}`;
      // duplicate:true = the dedup window / Idempotency-Key replayed an
      // existing order — don't double-count the purchase.
      if (orderRes.duplicate) {
        window.location.href = dest;
        return;
      }
      pixel.purchase({
        orderNumber: orderRes.order_number,
        value: orderRes.total,
        numItems: qty,
        currency: orderRes.currency,
        contentIds: [product.id.toString()],
        items: ga4Items,
        metaEventId: orderRes.meta_event_id ?? null,
        metaContents: orderRes.meta_contents ?? null,
        // Customer block for GTM — funnels collect no email, so that key is
        // simply absent from the push.
        customer: {
          name: values.customer_name,
          phone: values.customer_phone,
          address: values.customer_address,
          shippingMethod: zone?.label ?? null,
        },
        // Deferred redirect — same rationale as checkout.tsx: an immediate
        // navigation cancels non-beacon GTM tag requests, zero-firing the
        // purchase on slow WebViews. Capped ≤700ms inside pushGa4.
        onFlushed: () => { window.location.href = dest; },
      });
    } catch (e) {
      // Refused before anything was placed: the unpaid order still stands,
      // and with it a held pay link (same contract as checkout.tsx).
      if (e instanceof ApiError && heldOrderStands(e.status, e.code)) heldPay.current = heldBefore;
      // The store no longer offers this payment method (or, for an advance,
      // owes none on this order) — same handling as checkout.tsx: re-read the
      // options from the browser, take the refused method out of the picker
      // and say what changed, right where the picker is. The order is NEVER
      // sent again from here. Could not re-read, or nothing else to offer →
      // the server's own message below, exactly as before.
      if (e instanceof ApiError && isPaymentRefusal(e.code)) {
        const code = e.code ?? '';
        const fresh = await refreshPaymentMeta();
        const refusalsNow = withPaymentRefusal(refusals, payMethod, code);
        const notice = fresh
          ? paymentRefusalNotice(
              code,
              payMethod,
              paymentMethodsForCart(fresh, subtotal, total, refusalsNow.map((r) => r.method)),
              onlineAdvanceCoversOrder(fresh, subtotal, total),
            )
          : null;
        if (fresh && notice) {
          setPayMeta(fresh);
          setRefusals(refusalsNow);
          setPickedMethod(null);
          setPayNotice({ text: notice, code });
          inflight.current = false;
          setSubmitting(false);
          return;
        }
      }
      // An earlier online payment for this order is still being checked (409
      // payment_unresolved) — same handling as checkout.tsx: lock the button
      // for as long as the API asks, for the refused method only, and say why
      // under it. Never sent again from here.
      const wait = e instanceof ApiError ? payWaitSeconds(e.code, e.retryAfter) : 0;
      if (wait > 0) {
        // Nothing was given up after all: put a held pay link back (same
        // contract as checkout.tsx).
        heldPay.current = heldBefore;
        payWait.start(wait, payMethod);
        inflight.current = false;
        setSubmitting(false);
        return;
      }
      // 'manual_full': 409 amount_changed (the shopper may have sent the old
      // amount already — never ask them to pay again) or the claim turned
      // down — same handling as checkout.tsx.
      if (manual && e instanceof ApiError) {
        if (e.code === AMOUNT_CHANGED_CODE) {
          const shown = mfAmount;
          setMfChangedFrom((prev) => prev ?? shown);
          if (typeof e.amount === 'number' && e.amount > 0) mfQuote.replace(e.amount);
          else mfQuote.retry();
          inflight.current = false;
          setSubmitting(false);
          return;
        }
        const claimError = manualClaimError(e.code, e.message);
        if (claimError) {
          setMfError(claimError);
          inflight.current = false;
          setSubmitting(false);
          return;
        }
      }
      // On the offer page the API's offer refusals are shown in Bangla, by
      // code (the API's own messages stay English).
      const offerRefusal = offerToken && e instanceof ApiError ? offerRefusalText(e.code) : null;
      setError(offerRefusal ?? (e instanceof Error ? e.message : 'Something went wrong. Please try again.'));
      inflight.current = false;
      setSubmitting(false);
    }
  }

  // "Continue to payment" on the pause box: the browser is leaving for the
  // gateway — lock the order and say so, as the straight redirect does. Nothing
  // is sent; the tap only follows the held link. Same contract as checkout.tsx.
  function continueToPayment(url: string) {
    if (inflight.current) return;
    inflight.current = true;
    setSubmitting(true);
    window.location.href = url;
  }

  // Safety net: if validation blocks submit on a field that isn't on screen
  // (e.g. a hidden shipping_zone when shipping is off), the inline message never
  // renders and the order button looks dead. Name the offending field(s) at the
  // top of the form so the shopper always gets feedback. Same as checkout.tsx.
  function onInvalid(errors: FieldErrors<FormData>) {
    const labels: Record<string, string> = {
      customer_name:    'full name',
      customer_address: 'delivery address',
      customer_phone:   'phone number',
      customer_city:    'জেলা',
      thana:            'থানা',
      customer_whatsapp: 'হোয়াটসঅ্যাপ নাম্বার',
      advance_sender_last4: 'অগ্রিম পেমেন্টের শেষ ৪ ডিজিট',
      shipping_zone:    'delivery area',
      notes:            'order notes',
    };
    const names = Object.keys(errors).map((k) => labels[k] ?? k);
    setError(
      names.length
        ? `Please check your ${names.join(', ')} before placing the order.`
        : 'Please check your details before placing the order.',
    );
  }

  const pauseCopy = payConfirm ? payPauseCopy(payConfirm, product.currency) : null;

  return (
    <section id="funnel-order" className="mx-auto max-w-2xl scroll-mt-4 rounded-2xl bg-white p-5 ring-1 ring-slate-200 sm:p-6">
      <RT as="h2" className="text-center text-lg font-bold text-slate-900" html={orderHeading} />

      <form onSubmit={form.handleSubmit(onSubmit, onInvalid)} onInput={startedTyping} className="mt-4 space-y-4">
        {error && <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>}

        {onlyOptionWords && (
          <p data-offer-option className="text-center text-base font-semibold text-slate-900 [overflow-wrap:anywhere]">{onlyOptionWords}</p>
        )}

        {product.variants.length > 0 && !onlyOption && (
          <div>
            <Label>{product.variants.length > 1 ? 'Choose your pack' : 'Option'}</Label>
            <div className="mt-1.5 grid gap-2">
              {product.variants.map((v, i) => {
                // With a price table the packs share the table's price: no
                // price of their own is shown.
                const vp = v.price ?? product.price;
                const vc = v.compare_at_price ?? product.compare_at_price;
                const off = discountPct(vp, vc);
                const selected = variantIdx === v.index;
                return (
                  <button type="button" key={v.index} disabled={!v.in_stock || submitting} onClick={() => setVariantIdx(v.index)}
                          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-3 text-left transition ${selected ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-500' : 'border-slate-300 hover:border-slate-400'} ${!v.in_stock ? 'cursor-not-allowed opacity-40' : ''}`}>
                    <span className="flex items-center gap-2">
                      <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${selected ? 'border-brand-500' : 'border-slate-300'}`}>
                        {selected && <span className="h-2 w-2 rounded-full bg-brand-500" />}
                      </span>
                      <span className="text-sm font-semibold text-slate-900">
                        {optionCaptions[i]}
                        {v.normal_price && <span data-normal-price className="mt-0.5 block text-xs font-medium text-amber-700">{OFFER_COPY.normalPrice}</span>}
                      </span>
                    </span>
                    {!priceTable && <span className="shrink-0 text-right">
                      <span className="block">
                        <span className="text-sm font-bold text-rose-600">{formatBDT(vp, { currency: product.currency })}</span>
                        {vc && vc > vp && <span className="ml-1 text-xs text-slate-500 line-through">{formatBDT(vc, { currency: product.currency })}</span>}
                        {off && <span className="ml-1 rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-600">-{off}%</span>}
                      </span>
                      {vc && vc > vp && (
                        <span className="mt-0.5 block text-[11px] font-semibold text-emerald-600">Save {formatBDT(vc - vp, { currency: product.currency })}</span>
                      )}
                    </span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Size sub-picker: the selected row carries a size RANGE ("M, L, XL"
            — one row per colour), so the ONE size must be chosen here or the
            order can't record it. */}
        {sizeOpts.length > 0 && (
          <div>
            <Label>{sizePickerHeading(product.variant_axis_labels)}</Label>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {sizeOpts.map((s) => (
                <button
                  key={s}
                  type="button"
                  disabled={submitting}
                  onClick={() => setSizeChoice(s)}
                  className={`min-w-[3rem] rounded-xl border px-4 py-2 text-sm font-semibold transition ${sizeChoice === s ? 'border-brand-500 bg-brand-50 text-brand-700 ring-1 ring-brand-500' : 'border-slate-300 text-slate-700 hover:border-slate-400'}`}
                >
                  {s}
                </button>
              ))}
            </div>
            {sizeMissing && <p className="mt-1.5 text-xs text-slate-500">Please select a size to order.</p>}
          </div>
        )}

        <div>
          <Label htmlFor="f-name">Full Name <span className="text-rose-500">*</span></Label>
          <Input id="f-name" placeholder="Your name" {...form.register('customer_name')} className="mt-1.5" />
          {form.formState.errors.customer_name && <p className="mt-1 text-xs text-rose-600">{form.formState.errors.customer_name.message}</p>}
        </div>
        <div>
          <Label htmlFor="f-phone">Phone <span className="text-rose-500">*</span></Label>
          <Input id="f-phone" placeholder="01XXXXXXXXX" inputMode="tel" {...form.register('customer_phone')} className="mt-1.5" />
          {form.formState.errors.customer_phone && <p className="mt-1 text-xs text-rose-600">{form.formState.errors.customer_phone.message}</p>}
        </div>
        <div>
          <Label htmlFor="f-address">Address <span className="text-rose-500">*</span></Label>
          <Textarea id="f-address" placeholder="House/road, area, district…" {...form.register('customer_address')} className="mt-1.5" />
          {form.formState.errors.customer_address && <p className="mt-1 text-xs text-rose-600">{form.formState.errors.customer_address.message}</p>}
        </div>
        {districtEnabled && (
          <DistrictThanaFields
            idPrefix="f"
            districtField={form.register('customer_city')}
            thanaField={form.register('thana')}
          />
        )}
        {whatsappEnabled && (
          <ExpatWhatsAppField
            idPrefix="f"
            field={form.register('customer_whatsapp')}
            error={form.formState.errors.customer_whatsapp?.message}
            abroad={visitorCountry !== null && visitorCountry !== 'BD'}
          />
        )}
        <div>
          <Label htmlFor="f-notes">Order Notes <span className="font-normal text-slate-400">(optional)</span></Label>
          <Textarea id="f-notes" placeholder="Special notes for delivery, etc." {...form.register('notes')} className="mt-1.5" />
        </div>

        {meta.shipping?.enabled && zones.length > 0 && (
          <div>
            <Label className="flex items-center gap-2"><Truck className="h-4 w-4" /> Delivery area</Label>
            <RadioGroup value={selectedZone} onValueChange={(v) => form.setValue('shipping_zone', v)} disabled={submitting} className="mt-1.5 grid grid-cols-2 gap-2">
              {zones.map((z) => (
                <label key={z.code} className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 transition ${selectedZone === z.code ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:border-slate-300'}`}>
                  <RadioGroupItem value={z.code} />
                  <span className="text-sm font-medium text-slate-900">{z.label}</span>
                  {cartShipsFree(freeLines, z.code, meta?.shipping?.free_delivery_rule) && (
                    <span data-free-zone className="ml-auto text-xs font-semibold text-brand-600">Free</span>
                  )}
                </label>
              ))}
            </RadioGroup>
            {form.formState.errors.shipping_zone && <p className="mt-1 text-xs text-rose-600">{form.formState.errors.shipping_zone.message}</p>}
          </div>
        )}

        <div className="flex items-center justify-between border-t border-slate-100 pt-4">
          <span className="text-sm font-medium text-slate-700">Quantity</span>
          <div className="flex items-center overflow-hidden rounded-lg border border-slate-300">
            <button type="button" onClick={() => setQty(Math.max(minQty, qty - 1))} disabled={submitting || qty <= minQty} aria-label="Decrease" className="px-2 py-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"><Minus className="h-3.5 w-3.5" /></button>
            <span className="w-8 text-center text-sm font-semibold tabular-nums">{qty}</span>
            <button type="button" onClick={() => setQty(qty + 1)} disabled={submitting} aria-label="Increase" className="px-2 py-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"><Plus className="h-3.5 w-3.5" /></button>
          </div>
        </div>
        {qp && (qpTable || qpMinimum) && (
          <div data-quantity-pricing className="-mt-2 space-y-0.5 text-right text-xs text-slate-600">
            {qpTable && <p className="font-semibold text-slate-900">{qpTable}</p>}
            {qpMinimum && <p className="font-semibold text-amber-700">{qpMinimum}</p>}
          </div>
        )}

        {/* A refused payment method: said HERE, where the picker changed (the
            error box is at the top of a long form). Outside the picker's own
            gate — a store left with COD alone shows no picker, and still owes
            the shopper the explanation. */}
        {payNotice && (
          <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{payNotice.text}</div>
        )}

        {showPayPicker && (
          <PaymentMethodPicker
            name="f-payment-method"
            methods={payMethods}
            value={payMethod}
            onChange={setPickedMethod}
            codHasAdvance={codHasAdvance}
            advanceAmount={onlineAdvance}
            total={total}
            currency={product.currency}
            disabled={submitting}
          />
        )}

        {manualOffer && (
          <ManualFullPaymentBox
            idPrefix="f"
            offer={manualOffer}
            // A preview asks the API for nothing: the form's own total stands in.
            quote={preview ? { status: 'ready', amount: total } : mfQuote.quote}
            onRetryQuote={mfQuote.retry}
            currency={product.currency}
            trx={mfTrx}
            onTrxChange={(v) => {
              setMfTrx(v);
              if (mfError && mfError.field !== 'last4') setMfError(null);
            }}
            last4={mfLast4}
            onLast4Change={(v) => {
              setMfLast4(v);
              if (mfError && mfError.field !== 'trx') setMfError(null);
            }}
            error={mfError}
            amountChangedFrom={mfChangedFrom}
          />
        )}

        {advance && (
          <AdvancePaymentBox
            idPrefix="f"
            advance={advance}
            subtotal={subtotal}
            currency={product.currency}
            last4Field={form.register('advance_sender_last4')}
            last4Error={form.formState.errors.advance_sender_last4?.message}
          />
        )}

        <div className="space-y-1.5 text-sm">
          <div className="flex justify-between text-slate-600"><span>Subtotal</span><span>{formatBDT(subtotal, { currency: product.currency })}</span></div>
          {meta.shipping?.enabled && (
            <div className="flex justify-between text-slate-600">
              <span>Shipping</span>
              <span>{shippingFee === 0 ? <span className="font-semibold text-brand-600">Free</span> : formatBDT(shippingFee, { currency: product.currency })}</span>
            </div>
          )}
          <div className="flex items-baseline justify-between border-t border-slate-100 pt-2">
            <span className="font-bold text-slate-900">Total</span>
            <span className="text-xl font-bold text-rose-600">{formatBDT(total, { currency: product.currency })}</span>
          </div>
        </div>

        {/* The gateway will take money for something the button did not say
            (see payPauseFor): which order, the real figure, and one tap to go
            on with it — in place of the order button. An alert that takes the
            focus (see the payBox effect); the button is described by it. */}
        {payConfirm && pauseCopy ? (
          <>
            <div
              ref={payBox}
              id="f-pay-pause"
              role="alert"
              tabIndex={-1}
              className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              {pauseCopy.lead}{' '}
              <span className="font-bold">{formatBDT(payConfirm.amount, { currency: product.currency })}</span>
              {pauseCopy.tail}
            </div>
            <Button type="button" variant="brand" size="lg" className={`w-full shadow-md${(btn.bg || btn.text) ? ' hover:opacity-90' : ''}`} style={ctaStyle(btn)} aria-describedby="f-pay-pause" disabled={submitting} onClick={() => continueToPayment(payConfirm.url)}>
              <CreditCard className="h-4 w-4" />
              {submitting ? 'Starting payment…' : `Continue to payment — ${formatBDT(payConfirm.amount, { currency: product.currency })}`}
            </Button>
            <Button type="button" variant="link" className="w-full" disabled={submitting} onClick={() => { steppedBack.current = true; setPayConfirm(null); }}>
              {PAY_PAUSE_BACK_LABEL}
            </Button>
          </>
        ) : (
          <>
            <Button ref={orderBtn} type="submit" variant="brand" size="lg" className={`w-full shadow-md${(btn.bg || btn.text) ? ' hover:opacity-90' : ''}`} style={ctaStyle(btn)} aria-describedby={preview ? 'f-preview' : inStock && waitLeft > 0 ? 'f-pay-wait' : undefined} disabled={preview || !inStock || submitting || sizeMissing || waitLeft > 0 || manualBlocked}>
              {payOnline ? <CreditCard className="h-4 w-4" /> : <ShoppingBag className="h-4 w-4" />}
              {submitting
                ? (payOnline ? 'Starting payment…' : 'Placing order…')
                : !inStock
                  ? 'Out of stock'
                  : waitLeft > 0
                    ? `Try again in ${payWaitClock(waitLeft)}`
                    : payNowAdvance
                      ? `Pay Advance — ${formatBDT(onlineAdvance, { currency: product.currency })}`
                      : payOnline
                        ? `Pay Now — ${formatBDT(total, { currency: product.currency })}`
                        : <RT html={config.button_label || 'Confirm Order'} />}
            </Button>
            {preview && (
              <p id="f-preview" className="text-center text-sm text-slate-500">This is a preview: no order can be placed here.</p>
            )}
            {/* Why the button is locked (usePayWait) — also after a reload,
                when the answer that locked it is gone. Not under "Out of
                stock": that button shows no timer to wait for. */}
            {inStock && waitLeft > 0 && (
              <p id="f-pay-wait" role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                {PAY_WAIT_NOTE}
              </p>
            )}
          </>
        )}
      </form>
    </section>
  );
}

function NotFound({ website }: { website?: Website | null }) {
  return (
    <main className="mx-auto max-w-md px-4 py-24 text-center">
      <h1 className="text-2xl font-bold text-slate-900">Page not found</h1>
      <p className="mt-2 text-slate-600">This page doesn't exist or is no longer available.</p>
      {!FUNNELS_ONLY && <a href={siteHref(website, '/')} className="mt-6 inline-block rounded-xl bg-brand-600 px-6 py-3 font-semibold text-white">Go home</a>}
    </main>
  );
}
