import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ShoppingCart, Truck, Minus, Plus, UserPlus, Trash2, Loader2, ShoppingBag, CreditCard } from 'lucide-react';
import type { Category, CreateOrderInput, PaymentMethod, ProductDetail, StorefrontMeta } from '../lib/types';
import { ApiError, getFreeDelivery, orderIdempotencyKey, refreshPaymentMeta, submitOrder, setToken } from '../lib/api';
import { BD_PHONE_RE, getCartKey, useAbandonedCapture } from '../lib/abandoned';
import { attributionFor } from '../lib/attribution';
import { useCart, useCartHydrated, lineCeiling, type CartLine } from '../stores/cart';
import { formatBDT } from '../lib/format';
import {
  belowMinimumText,
  hasPriceTable,
  lineUnitPrice,
  minimumQty,
  minimumText,
  piecesOf,
  priceCart,
  qpLang,
  quantityTableText,
  readQuantityPricing,
} from '../lib/quantity-pricing';
import {
  cartShipsFree,
  deliveryFee,
  lineFreeDelivery,
  variantFreeDelivery,
  type FreeDeliveryNow,
} from '../lib/free-delivery';
import { mintEventId, pixel } from '../lib/pixel';
import { stepLines } from '../lib/server-events';
import { deviceHint, deviceId } from '../lib/device';
import { heldOrderStands } from '../lib/held-pay';
import { Header } from '../components/layout/header';
import { Footer } from '../components/layout/footer';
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
  payCartKey,
  payPauseCopy,
  payPauseFor,
  payWaitClock,
  payWaitSeconds,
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
import {
  AMOUNT_CHANGED_CODE,
  manualClaim,
  manualClaimError,
  manualFullOffer,
  type ManualClaimError,
} from '../lib/manual-full';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Textarea } from '../components/ui/textarea';
import { Button } from '../components/ui/button';
import { RadioGroup, RadioGroupItem } from '../components/ui/radio-group';
import { FitImage } from '../components/ui/fit-image';

/**
 * Checkout page with TWO entry modes, sharing one Billing form + Order Summary:
 *
 *  - Express "buy now" (/checkout?p=slug&v=variantIndex&q=qty): legacy deep
 *    links only — the PDP "Order Now" button now goes through cart mode so a
 *    stacked cart is never hidden. checkout.astro fetches that one product
 *    server-side and passes it as `product`; the summary is a single,
 *    in-memory line (qty editable locally, not persisted to the cart).
 *  - Cart mode: reached from /cart's "Proceed to Checkout" AND the PDP
 *    "Order Now" (/checkout, no params). `product` is null; the summary is the
 *    persisted cart (qty edits and removals write through to the store). The
 *    cart is cleared on success only — an abandoned checkout keeps it intact.
 *
 * Both submit ONE order with an items[] body — the server prices + re-checks
 * stock per line and applies one order-level shipping fee on the combined
 * subtotal. Guest checkout and the opt-in "Create an account?" both work in
 * either mode.
 */
// shipping_zone is required ONLY when the tenant has shipping enabled with
// zones (i.e. the delivery-area selector is actually on screen). When shipping
// is OFF the selector — and its error message — are hidden, so a hard
// requirement would make the form fail validation on a field the shopper can't
// see or fix, and Place Order would silently do nothing. `requireZone` is
// passed from the component so the rule always matches what's rendered.
function makeCheckoutSchema(requireZone: boolean) {
  return z.object({
    customer_name:    z.string().min(2, 'Please enter your full name'),
    customer_address: z.string().min(10, 'Please enter your full delivery address'),
    customer_phone:   z.string().regex(/^(\+?88)?01[3-9]\d{8}$/, 'Enter a valid Bangladeshi mobile number'),
    // Optional — BD COD is phone-first. When blank we send `undefined` (never
    // ''), so the API's `nullable|email` rule treats it as absent rather than a
    // malformed email that would 422 and silently block Place Order.
    customer_email:   z.string().trim().email('Enter a valid email address').optional().or(z.literal('')),
    // Tenant-opt-in জেলা/থানা — free text (the datalist only suggests).
    customer_city:    z.string().max(120).optional(),
    thana:            z.string().max(120).optional(),
    // প্রবাসী WhatsApp — optional; when filled, the API's own rule.
    customer_whatsapp: z.string().max(64).optional().refine(
      (v) => isBlankWhatsApp(v) || normalizeWhatsApp(v) !== null,
      WHATSAPP_INVALID,
    ),
    // Advance flow sender last-4 — optional; when filled it must carry at
    // least 4 digits (Bengali numerals count; the server keeps the last 4).
    advance_sender_last4: z.string().max(32).optional().refine(
      (v) => !v || (v.match(/[0-9০-৯]/g) ?? []).length >= 4,
      'কমপক্ষে ৪টি ডিজিট দিন',
    ),
    shipping_zone:    z.string().optional(),
    notes:            z.string().max(500).optional(),
    // Phase 1 opt-in account creation. Password is only required (min 6) when
    // the "Create an account?" box is ticked — guest checkout is unaffected.
    create_account:   z.boolean().optional(),
    password:         z.string().optional(),
  }).superRefine((val, ctx) => {
    if (requireZone && !(val.shipping_zone && val.shipping_zone.length > 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['shipping_zone'],
        message: 'Choose a delivery area',
      });
    }
    if (val.create_account && (val.password ?? '').length < 6) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['password'],
        message: 'Minimum 6 characters',
      });
    }
  });
}
type FormData = z.infer<ReturnType<typeof makeCheckoutSchema>>;

export function CheckoutPage({
  product,
  meta,
  categories = [],
  variantIndex,
  qty: initialQty,
  expressAttempt = false,
  visitorCountry = null,
}: {
  product: ProductDetail | null;
  meta: StorefrontMeta | null;
  /** Feeds the header's category menus. */
  categories?: Category[];
  variantIndex: number | null;
  qty: number;
  /** Cloudflare's country for this visitor (src/lib/geo.ts), null = unknown. */
  visitorCountry?: string | null;
  /** True when the URL carried ?p= (a "buy now"), even if the product fetch
   *  failed — lets us show "Nothing to check out" instead of silently showing
   *  the persisted cart for an express click. */
  expressAttempt?: boolean;
}) {
  const isExpress = !!product;

  const hydrated = useCartHydrated();
  const cartItems = useCart((s) => s.items);
  const setCartQty = useCart((s) => s.setQty);
  const removeCartLine = useCart((s) => s.removeFromCart);
  const clearCart = useCart((s) => s.clear);

  // A buy-now product's price table, as the page's product detail has it now
  // (lib/quantity-pricing); its quantity never starts under its minimum.
  const expressQp = product ? readQuantityPricing(product.quantity_pricing) : null;
  const [expressQty, setExpressQty] = useState(Math.max(minimumQty(expressQp), initialQty || 1));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The order button's lock after a 409 payment_unresolved (see usePayWait);
  // `waitLeft`, below, is what is left of it for the method now selected.
  const payWait = usePayWait();
  // Synchronous re-entrancy guard: `disabled={submitting}` alone can't stop a
  // rapid double-tap — react-hook-form's async zod validation resolves in a
  // microtask, so two taps both reach onSubmit before setSubmitting(true)
  // re-renders the button. A ref is checked/set synchronously at entry.
  const inflight = useRef(false);
  // Mount part of the Idempotency-Key (see orderIdempotencyKey): the two
  // racing submits above (and a bfcache resubmit of the unchanged cart)
  // then collapse to the SAME order server-side — one order, one Purchase.
  const idemKey = useRef(mintEventId());
  const [createAccount, setCreateAccount] = useState(false);
  // How the shopper pays. The STORE decides which methods exist (meta
  // payment_methods — COD is not guaranteed); this is only the shopper's own
  // pick, null until they choose. The method actually in force (`payMethod`,
  // derived below) is always one the store offers for THIS cart. The shopper
  // never picks WHICH gateway — the server routes to the store's own
  // connected account (SSLCommerz / EPS / aamarPay / shurjoPay).
  const [pickedMethod, setPickedMethod] = useState<PaymentMethod | null>(null);
  // After the order API REFUSED a payment method (422 — see
  // paymentRefusalNotice): the store's payment options as re-read from the
  // browser (null = the page's own meta is all there is), the methods refused
  // since — each with the code it was refused with, which says whether it is
  // about the store or only about this cart — and the line that says what
  // changed. They feed the payment picker and nothing else.
  const [payMeta, setPayMeta] = useState<Awaited<ReturnType<typeof refreshPaymentMeta>>>(null);
  const [refusals, setRefusals] = useState<PaymentRefusal[]>([]);
  const [payNotice, setPayNotice] = useState<{ text: string; code: string } | null>(null);
  // The gateway is about to take money for something the screen does not say
  // (see payPauseFor — another amount, or an order an earlier submit placed):
  // the order exists, and its payment link is held here until the shopper has
  // read which order and how much, and tapped through.
  const [payConfirm, setPayConfirm] = useState<PayPause | null>(null);
  // The box itself — it takes the focus when it appears — and the order button
  // that comes back in its place when the shopper steps back from it (see the
  // focus effect below).
  const payBox = useRef<HTMLDivElement>(null);
  const orderBtn = useRef<HTMLButtonElement>(null);
  const steppedBack = useRef(false);
  // Stepping back (PAY_PAUSE_BACK_LABEL) hides that box but must not throw the
  // link away: it is kept with the order it was for (heldPauseFor), so the pay
  // button pressed again with nothing changed offers it again instead of
  // asking the server for what would, after its 90s dedup window, be a second
  // order.
  const heldPay = useRef<HeldPay | null>(null);
  // The order this page placed, as sent — what a later `duplicate` answer is
  // compared with.
  const placedAs = useRef<PlacedOrder | null>(null);
  // 'manual_full' (lib/manual-full): the shopper's claim — the Transaction
  // ID, or the last 4 digits of the number they paid from. Plain state for
  // the life of the form: never stored, never in a beacon or a pixel. Then
  // the order API's answer about it, said at its field, and — after a 409
  // amount_changed — the amount the shopper had been shown (they may have
  // sent it already: the panel never asks them to pay again).
  const [mfTrx, setMfTrx] = useState('');
  const [mfLast4, setMfLast4] = useState('');
  const [mfError, setMfError] = useState<ManualClaimError | null>(null);
  const [mfChangedFrom, setMfChangedFrom] = useState<number | null>(null);

  // Coming BACK from the gateway (shopper changed their mind, wants COD, or
  // the gateway page stalled) restores this page from bfcache with its React
  // state intact — including submitting=true from the redirect, which would
  // leave the button permanently stuck on "Starting payment…". Reset it.
  // Resubmitting is safe: the 90s dedup window replays the SAME order and
  // renews the SAME gateway session (order-stable transaction id), never a
  // second payable one. A held payment link (payConfirm / heldPay) goes too —
  // it has been used; the resubmit fetches the renewed one.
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

  const zones = meta?.shipping?.zones ?? [];
  // Only require a delivery zone when the selector is actually shown (shipping
  // enabled + zones exist) — otherwise an empty hidden field blocks submit.
  const requireZone = !!(meta?.shipping?.enabled && zones.length > 0);
  const schema = useMemo(() => makeCheckoutSchema(requireZone), [requireZone]);
  const form = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: { shipping_zone: zones[0]?.code ?? '', create_account: false },
  });

  // Express mode → one in-memory line derived from the product/variant/qty.
  const expressLine = useMemo<CartLine | null>(() => {
    if (!product) return null;
    // Resolve by the variant's stable `.index` (what the PDP puts in ?v=), NOT
    // by array position — they differ for a non-sequential variants array.
    const variant =
      (variantIndex != null ? product.variants.find((v) => v.index === variantIndex) : null) ??
      product.variants[0] ??
      null;
    return {
      product_id:    product.id,
      slug:          product.slug,
      name:          product.name,
      image_url:     product.gallery_urls?.[0] ?? product.image_url ?? null,
      variant_index: variant ? variant.index : null,
      // Legacy ?p&v&q deep links carry no size choice — degraded (range) line.
      variant_choice: null,
      variant_label: variant ? variant.label : null,
      // With a price table, variant prices are ignored: the product's own price.
      unit_price:    lineUnitPrice(expressQp, product.price, variant?.price),
      quantity:      expressQty,
      max_stock:     variant ? variant.stock : null,
      currency:      product.currency,
      free_delivery: variantFreeDelivery(variant, product.free_delivery),
      ...(expressQp ? { quantity_pricing: expressQp } : {}),
    };
  }, [product, variantIndex, expressQty]);

  const lines: CartLine[] = isExpress ? (expressLine ? [expressLine] : []) : cartItems;
  // The cart priced: a product with a price table on all its pieces together
  // (lib/quantity-pricing), every other line as unit price × quantity — the
  // same sum as before for a cart without one. Display only: the order's own
  // totals come from the server. A product below its minimum holds the order.
  const priced = priceCart(lines);
  const belowMinTexts = priced.belowMin.map((b) => {
    const name = lines.find((l) => l.product_id === b.product_id)?.name ?? '';
    return belowMinimumText(name, b.min, b.have, qpLang(name, meta?.name));
  });

  // Each line's free delivery as it is NOW, read from the API (a cart line
  // keeps the value it had when it was added; the shop may have turned it off
  // since): its variant's when it is on one, else its product's. Until the
  // answer arrives, or if it cannot be read, every line counts as ordinary:
  // the checkout shows the ordinary charge, never "Free" for an order the
  // server charges. Above the early returns (hook count).
  const [freeNow, setFreeNow] = useState<Map<number, FreeDeliveryNow> | null>(null);
  const freeIds = Array.from(new Set(lines.map((l) => l.product_id))).sort((a, b) => a - b).join(',');
  const shippingOn = !!meta?.shipping?.enabled;
  useEffect(() => {
    setFreeNow(null);
    if (!shippingOn || freeIds === '') return;
    let live = true;
    getFreeDelivery(freeIds.split(',').map(Number))
      .then((map) => { if (live) setFreeNow(map); })
      .catch(() => { /* stays ordinary */ });
    return () => { live = false; };
  }, [freeIds, shippingOn]);
  const freeLines = lines.map((l) => ({
    free_delivery: lineFreeDelivery(freeNow?.get(l.product_id), l.variant_index),
  }));

  // GA4 begin_checkout / Meta InitiateCheckout — once per checkout ENTRY (the
  // standard funnel step), not per Place-Order click. MUST sit above every
  // early return below: cart-mode's "!hydrated" loading return otherwise
  // changes the hook count between renders and React unmounts the island —
  // this exact mistake shipped a blank live /checkout page (July 2026).
  // Values are computed inside the effect because subtotal/currency are only
  // derived after the early returns.
  const beganCheckout = useRef(false);
  const sentCheckoutSteps = useRef(false);
  useEffect(() => {
    if (beganCheckout.current || lines.length === 0) return;
    if (!isExpress && !hydrated) return; // wait for the real cart, not the SSR-empty one
    beganCheckout.current = true;
    pixel.initiateCheckout({
      value: priced.subtotal,
      numItems: lines.reduce((n, l) => n + l.quantity, 0),
      currency: meta?.currency,
      items: lines.map((l) => ({
        item_id: l.product_id.toString(),
        item_name: l.name,
        price: l.unit_price,
        quantity: l.quantity,
      })),
      lines: stepLines(lines),
    });
  }, [hydrated, lines.length]);

  // Whether the advance box is actually on screen: COD + an active policy
  // whose computed amount for THIS subtotal is > 0. A policy with a zero
  // delivery charge + a threshold-only extra makes the box appear and vanish
  // as the cart subtotal crosses the threshold (qty steppers, line removal) —
  // so this is derived, not just `meta.advance_payment != null`. Computed
  // from `lines` (available pre-early-return) so the clear-effect below can
  // sit above the hook-count guard, same discipline as the GA4 effect.
  const advanceSubtotalLive = priced.subtotal;
  // The methods offerable for this cart and the one in force. Plain derived
  // values (no hooks) computed HERE because the advance box below depends on
  // the method and must stay above the early returns.
  // The total as far as it is known up here (no delivery zone picked yet =
  // no fee) — only so an advance that would equal the whole order is not
  // shown as a second "Pay Online" next to the real one.
  const zoneLive = zones.find((z) => z.code === form.watch('shipping_zone'));
  // Free when every line is free to the zone (lib/free-delivery), else the
  // zone's fee unless the threshold is reached.
  const shippingLive = deliveryFee(meta?.shipping, freeLines, zoneLive, advanceSubtotalLive);
  // The page's meta with its payment part as last re-read (see payMeta), and
  // the picker minus whatever the order API has refused.
  const liveMeta = meta && payMeta ? { ...meta, ...payMeta } : meta;
  const refused = refusals.map((r) => r.method);
  const payMethods = paymentMethodsForCart(liveMeta, advanceSubtotalLive, advanceSubtotalLive + shippingLive, refused);
  const payMethod = resolvePaymentMethod(
    pickedMethod,
    payMethods,
    onlineAdvanceCoversOrder(liveMeta, advanceSubtotalLive, advanceSubtotalLive + shippingLive),
  );
  // The cart part of the order, exactly as the order POST sends it — also the
  // payment-quote body for 'manual_full'. The size choice is part of it: the
  // order records "L", never the whole "M, L, XL" list.
  const orderItems = lines.map((l) => ({
    product_id:    l.product_id,
    variant_index: l.variant_index,
    ...(l.variant_choice?.size ? { variant: { size: l.variant_choice.size } } : {}),
    quantity:      l.quantity,
  }));
  // 'manual_full': the shop's numbers, and the server's amount for THIS cart
  // and delivery area — asked again on every change of either, and only
  // while the method is selected. Above the early returns (hook count).
  const manualOffer = payMethod === 'manual_full' ? manualFullOffer(liveMeta) : null;
  const mfQuote = useManualQuote(
    manualOffer && orderItems.length > 0
      ? { items: orderItems, shipping_zone: form.watch('shipping_zone') || undefined }
      : null,
  );
  const mfClaim = manualClaim({ trx: mfTrx, last4: mfLast4 });
  // Leaving the method drops what was said about it (what was typed stays,
  // for the life of the form, should the shopper come back to it).
  useEffect(() => {
    if (payMethod !== 'manual_full') {
      setMfError(null);
      setMfChangedFrom(null);
    }
  }, [payMethod]);
  const advancePolicy = payMethod === 'cod' ? liveMeta?.advance_payment ?? null : null;
  const advanceVisible = !!(advancePolicy && advanceAmountFor(advancePolicy, advanceSubtotalLive) > 0);
  // When the box leaves the screen (payment switch, or the subtotal drops back
  // under the threshold), drop any half-typed last-4 so a stale value in a
  // now-hidden field can't fail the ≥4-digit rule and dead-end Place Order —
  // the hidden-required-field bug class this file already guards for payMethod.
  useEffect(() => {
    if (!advanceVisible) {
      form.setValue('advance_sender_last4', '');
      form.clearErrors('advance_sender_last4');
    }
  }, [advanceVisible]);

  // ── Abandoned Cart Recovery ──
  // Once a valid phone is typed, beacon the partial form + cart (debounced on
  // every change, flushed on page-leave) so the shop can call the shopper if
  // they never place the order. Hooks — so they sit ABOVE the early returns
  // below, same discipline as the GA4 effect. `lines` re-derives per render;
  // the signature keeps the cart effect keyed on real changes only.
  const districtOn = !!meta?.checkout?.district_enabled;
  const abandoned = useAbandonedCapture(() => {
    const v = form.getValues();
    const phone = (v.customer_phone ?? '').trim();
    if (!BD_PHONE_RE.test(phone) || lines.length === 0) return null;
    return {
      cart_key: getCartKey(),
      source: 'checkout',
      customer_phone: phone,
      customer_name: v.customer_name?.trim() || undefined,
      customer_email: v.customer_email?.trim() || undefined,
      address: v.customer_address?.trim() || undefined,
      customer_city: districtOn ? v.customer_city?.trim() || undefined : undefined,
      thana: districtOn ? v.thana?.trim() || undefined : undefined,
      items: lines.map((l) => ({
        product_id: l.product_id,
        variant_index: l.variant_index,
        ...(l.variant_choice?.size ? { variant: { size: l.variant_choice.size } } : {}),
        quantity: l.quantity,
      })),
      funnel_url: typeof window !== 'undefined' ? window.location.href : undefined,
      // Where the shopper came from (this visit's utm_* too): always sent.
      ...attributionFor('shop'),
    };
  });
  useEffect(() => {
    const sub = form.watch(() => abandoned.touch());
    return () => sub.unsubscribe();
  }, [form, abandoned.touch]);
  const linesSig = lines.map((l) => `${l.product_id}:${l.variant_index ?? '-'}:${l.variant_choice?.size ?? ''}:${l.quantity}`).join('|');
  useEffect(() => {
    abandoned.touch();
  }, [linesSig, abandoned.touch]);
  // An advance refused for one cart can be right for another (the rule did
  // not owe one at that subtotal), so THAT refusal — and the line about it —
  // ends with the cart it was made for. A method the STORE does not offer
  // stays off the picker whatever is in the cart: the re-read options can be
  // a minute stale, and the refusal is then all that keeps the selection from
  // sliding back onto the method the server just turned down. Above the early
  // returns, like every hook here.
  useEffect(() => {
    setRefusals(refusalsForNewCart);
    setPayNotice((n) => (n && refusalEndsWithCart(n.code) ? null : n));
  }, [linesSig]);
  // A held payment link (payConfirm) belongs to the order exactly as it was
  // sent. Change what is ordered, how it is paid or where it goes, and the
  // normal button comes back — the next submit goes through the server's own
  // dedup (same cart + method → the same order, its link renewed).
  useEffect(() => {
    setPayConfirm(null);
  }, [linesSig, payMethod, zoneLive?.code]);
  // …and so does any edit to the form itself (name, phone, address, note): a
  // box that says "continue to payment" must not sit over fields that no
  // longer say what the order does. The link is not lost (heldPay): with the
  // field put back, the pay button brings the same box back; with it left
  // changed, the server is asked and the box says which order it has
  // (payPauseFor).
  useEffect(() => {
    const sub = form.watch(() => setPayConfirm(null));
    return () => sub.unsubscribe();
  }, [form]);
  // The box takes the place of the button that was just pressed — and that
  // button, disabled while the order was being sent, has already dropped the
  // focus (to <body>). A keyboard or screen-reader user would be left with
  // nothing focused and nothing said, on a page that now needs a second,
  // different press. So the box is an alert (read out when it appears) and
  // takes the focus, which makes "Continue to payment" the next Tab stop. To
  // the BOX, not the button: Enter held down or pressed twice must not carry
  // the shopper to the gateway past the figure they are here to read. And
  // never out of a field they are typing in (isTextEntry).
  // The way out has the same hole the other way round: PAY_PAUSE_BACK_LABEL
  // unmounts the very link that was pressed. The focus then goes to the order
  // button that returns in its place, so the picker, the delivery area and
  // the quantities are one Shift+Tab away instead of a whole page of Tabs.
  // Only for that press — a box dropped by an edit leaves the focus where the
  // shopper is editing. Above the early returns, like every hook here.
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

  // ── Empty / loading states ──
  // An express attempt whose product failed to load shows "Nothing to check
  // out" — NOT cart mode (which would surface the shopper's persisted cart for
  // a buy-now click).
  if (!meta || (expressAttempt && !product)) {
    return (
      <>
        {meta && <Header meta={meta} categories={categories} />}
        <main className="mx-auto max-w-xl px-4 py-24 text-center">
          <h1 className="text-2xl font-bold text-slate-900">Nothing to check out</h1>
          <p className="mt-2 text-slate-600">We couldn't find that product. It may have been removed.</p>
          <a href="/products" className="mt-6 inline-flex items-center gap-2 rounded-xl bg-brand-600 px-6 py-3 font-semibold text-white hover:bg-brand-700">
            Browse products
          </a>
        </main>
        {meta && <Footer meta={meta} />}
      </>
    );
  }

  if (!isExpress && !hydrated) {
    return (
      <>
        <Header meta={meta} categories={categories} />
        <main className="mx-auto max-w-5xl px-4 py-24 text-center">
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-slate-400" />
          <p className="mt-4 text-sm text-slate-500">Loading your cart…</p>
        </main>
        <Footer meta={meta} />
      </>
    );
  }

  if (!isExpress && lines.length === 0) {
    return (
      <>
        <Header meta={meta} categories={categories} />
        <main className="mx-auto max-w-xl px-4 py-24 text-center">
          <ShoppingBag className="mx-auto h-10 w-10 text-slate-300" />
          <h1 className="mt-3 text-2xl font-bold text-slate-900">Your cart is empty</h1>
          <p className="mt-2 text-slate-600">Add a product before checking out.</p>
          <a href="/products" className="mt-6 inline-flex items-center gap-2 rounded-xl bg-brand-600 px-6 py-3 font-semibold text-white hover:bg-brand-700">
            Browse products
          </a>
        </main>
        <Footer meta={meta} />
      </>
    );
  }

  const currency = meta.currency;
  const selectedZone = form.watch('shipping_zone');
  const pauseCopy = payConfirm ? payPauseCopy(payConfirm, currency) : null;
  const zone = zones.find((z) => z.code === selectedZone);
  const subtotal = priced.subtotal;
  // Advance applies to COD only, and only when the policy owes something for
  // THIS subtotal (advanceVisible, computed above) — a zero-amount policy row
  // must not render the box or promise an advance in the COD copy.
  const advance = advanceVisible ? advancePolicy : null;
  // Whether a COD order at this subtotal carries an advance — used for the COD
  // OPTION copy, which describes Cash-on-Delivery regardless of which method is
  // currently selected (so it must not gate on payMethod like `advance` does).
  const codAdvancePolicy = liveMeta?.advance_payment ?? null;
  const codHasAdvance = !!(codAdvancePolicy && advanceAmountFor(codAdvancePolicy, subtotal) > 0);
  const districtEnabled = !!meta.checkout?.district_enabled;
  const whatsappEnabled = !!meta.checkout?.whatsapp_enabled;
  // The same rule the order API applies: free when every line is free to the
  // zone, else the zone's fee unless the threshold is reached.
  const shippingFee = deliveryFee(meta.shipping, freeLines, zone, subtotal);
  const total = subtotal + shippingFee;
  // Gateway money for the two online methods: the full total, or — for
  // 'online_advance' — the store's advance for this cart (the rest is paid on
  // delivery). Display only; the server stamps the real charge.
  const payOnline = isOnlineMethod(payMethod);
  const waitLeft = payWait.leftFor(payMethod);
  const onlineAdvance = onlineAdvanceAmountFor(liveMeta, subtotal, total);
  const payNowAdvance = payMethod === 'online_advance' && onlineAdvance < total;
  const numItems = lines.reduce((n, l) => n + l.quantity, 0);
  // 'manual_full' holds the button until the server's amount is on screen
  // AND the shopper has given a Transaction ID or a last-4.
  const mfAmount = mfQuote.quote.status === 'ready' ? mfQuote.quote.amount : null;
  const manualBlocked = payMethod === 'manual_full' && (mfAmount === null || !mfClaim.ready);

  // While an order is being sent (`submitting` — it also spans the re-read of
  // the payment options after a refusal) the lines, the delivery area and the
  // payment method are locked. Whatever comes back — a held payment link, a
  // refusal and its notice, the redirect to the gateway — is about the order
  // AS SENT; an edit made in between would leave it on screen beside a cart
  // it does not describe, with nothing left to clear it.
  // Express mode edits a local qty; cart mode writes through to the store.
  function changeQty(line: CartLine, next: number) {
    // A product with a minimum: its pieces, all its lines together, never go
    // under it by a stepper (removing a line still can — the order is then held).
    const floor = line.quantity_pricing
      ? Math.max(1, line.quantity + minimumQty(line.quantity_pricing) - piecesOf(lines, line.product_id))
      : 1;
    if (next < line.quantity && next < floor) return;
    const clamped = Math.min(Math.max(1, next), lineCeiling(line.max_stock));
    if (isExpress) setExpressQty(clamped);
    else setCartQty(line.product_id, line.variant_index, clamped, line.variant_choice);
  }

  // "Continue to payment" on the pause box. The browser is leaving for the
  // gateway, and on a phone that takes seconds: lock the order and say so,
  // exactly as the straight redirect does (it leaves `submitting` set).
  // Without this the tap looked dead, and everything — the payment picker
  // included — stayed live under a gateway page that was already loading; a
  // shopper who then picked another method would have had this very order
  // cancelled while its payment page opened. Nothing is sent from here: the
  // tap only follows the held link. Released the way the straight redirect
  // is — by the bfcache restore above.
  function continueToPayment(url: string) {
    if (inflight.current) return;
    inflight.current = true;
    setSubmitting(true);
    window.location.href = url;
  }

  async function onSubmit(values: FormData) {
    if (lines.length === 0) return;
    if (inflight.current) return;
    // A product below its minimum order: the button is held and the line says
    // why — this is for a submit that does not come from it.
    if (belowMinTexts.length > 0) {
      setError(belowMinTexts.join(' '));
      return;
    }
    // Locked by the API's "still checking your earlier payment" — the button
    // is disabled too; this is for a submit that does not come from it.
    if (waitLeft > 0) return;
    // 'manual_full' without the server's amount or a claim — the button is
    // held too (manualBlocked).
    const manual = payMethod === 'manual_full';
    if (manual && (mfAmount === null || !mfClaim.ready)) return;
    const input: CreateOrderInput = {
      customer_name:  values.customer_name,
      customer_phone: values.customer_phone,
      customer_email: values.customer_email || undefined,
      address:        values.customer_address,
      customer_city:  districtEnabled ? values.customer_city || undefined : undefined,
      thana:          districtEnabled ? values.thana || undefined : undefined,
      customer_whatsapp: whatsappEnabled && !isBlankWhatsApp(values.customer_whatsapp)
        ? values.customer_whatsapp?.trim()
        : undefined,
      device_id:      deviceId() || undefined,
      device_hint:    deviceHint(),
      // Only when the advance box was actually on screen (COD + policy) — or,
      // for 'manual_full', the last-4 fallback of the shopper's claim.
      advance_sender_last4: advance
        ? values.advance_sender_last4 || undefined
        : manual
          ? mfClaim.advance_sender_last4
          : undefined,
      shipping_zone:  values.shipping_zone || undefined,
      notes:          values.notes,
      // The ONE size chosen on the PDP for a size-range row — the order
      // records "L", never the whole "M, L, XL" list. Omitted when no choice
      // exists (legacy line / no range), keeping the old payload.
      items: orderItems,
      funnel_url:     typeof window !== 'undefined' ? window.location.href : undefined,
      // Where the shopper came from: the visit's utm_*, referrer host,
      // landing path, first touch, Meta ids. `entry` + `ref_host` always.
      ...attributionFor('shop'),
      // Abandoned Cart Recovery: read BEFORE markOrdered() rotates the key.
      cart_key:       getCartKey(),
      // Only sent when the box is ticked → guest checkout is unchanged otherwise.
      ...(values.create_account ? { create_account: true, password: values.password } : {}),
      // ALWAYS explicit. An omitted method means "COD" to the server (how
      // pre-picker builds asked for it) — which a store that has switched
      // COD off rightly rejects.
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
    // The order exactly as the form has it now. A payment link the shopper
    // stepped back from (PAY_PAUSE_BACK_LABEL) and then changed nothing about is
    // offered again as it is — no request, so never a second order.
    const sig = orderSubmitSignature(input);
    const held = heldPauseFor(heldPay.current, sig, Date.now());
    if (held) {
      setError(null);
      setPayNotice(null);
      setPayConfirm(held);
      return;
    }
    // The server is about to be asked, and it gives the held link's unpaid
    // order up for a new one — whatever then becomes of the answer — so the
    // link goes first (see HeldPay). Below the check above: an unchanged
    // press never gets here.
    const heldBefore = heldPay.current;
    heldPay.current = null;
    inflight.current = true;
    setSubmitting(true);
    setError(null);
    setPayNotice(null);
    setMfError(null);
    // GA4 items for the dataLayer half of the tracking calls (GTM tenants).
    const ga4Items = lines.map((l) => ({
      item_id: l.product_id.toString(),
      item_name: l.name,
      price: l.unit_price,
      quantity: l.quantity,
    }));
    // GA4 checkout-step events at submit (validation passed = the shopper
    // committed to these choices). Once per visit — a failed submit's retry
    // must not re-push them.
    if (!sentCheckoutSteps.current) {
      sentCheckoutSteps.current = true;
      if (requireZone && zone) {
        pixel.addShippingInfo({ value: total, currency, shippingTier: zone.label, items: ga4Items });
      }
      pixel.addPaymentInfo({ value: total, currency, paymentType: payMethod, items: ga4Items, lines: stepLines(lines), zone: zone?.code });
    }
    try {
      const order = await submitOrder(input, orderIdempotencyKey(idemKey.current, {
        customer_phone: values.customer_phone,
        // The size choice is part of the intent: ordering M after L within
        // the dedup window must mint a new key, not replay the L order.
        items: lines.map((l) => ({
          product_id: l.product_id,
          variant_index: l.variant_index,
          ...(l.variant_choice?.size ? { variant: { size: l.variant_choice.size } } : {}),
          quantity: l.quantity,
        })),
      }));
      // What this page placed, as sent: a later `duplicate` answer for the
      // same order is compared with it (see payPauseFor).
      if (!order.duplicate) placedAs.current = { orderNumber: order.order_number, sig };
      // Account provisioned alongside the order → auto-login by storing the
      // token. If the phone already had an account (account_exists), no token
      // comes back — pass a flag so the success page nudges them to log in.
      if (order.customer?.token) {
        setToken(order.customer.token);
      }
      // The order exists — stop every further abandoned-cart beacon (the
      // page-leave flush on the redirect below would otherwise resurrect the
      // just-recovered row) and rotate the key for the next checkout.
      abandoned.markOrdered();
      const last4 = values.customer_phone.slice(-4);
      const wasOnline = payOnline;

      // ── Online payment: hand the browser to the gateway ──
      // The order is parked awaiting payment; the gateway page collects
      // bKash/Nagad/card and bounces back to /order/{number}?payment=…. The
      // return URL carries NO phone param, so stash the last-4 (and the
      // account-exists nudge) for the order page (same browser comes back —
      // it's a redirect flow). The CART IS NOT CLEARED here: it's the resume
      // mechanism if the shopper backs out of the gateway — resubmitting
      // replays the same order + same gateway session (no double charge). The
      // order page clears it once the payment is confirmed.
      // No client-side Purchase pixel here: the order isn't paid yet — firing
      // now would count abandoned payment attempts as sales. On confirmation
      // the server fires CAPI Purchase (Meta) and the order page fires the
      // GA4 purchase push (reading the pay-track stash set below).
      if (order.payment?.redirect_url) {
        // This order was built from the cart: leave the note that lets the
        // order page empty it once the payment confirms (see payCartKey). A
        // buy-now checkout never touched the cart and leaves none. Its own
        // try — a throw here must not lose the stashes below.
        if (!isExpress) {
          try {
            localStorage.setItem(payCartKey(order.order_number), '1');
          } catch {
            /* storage blocked — the cart badge lingers after payment */
          }
        }
        // Where the shopper ordered from (cart or buy-now URL), so the order
        // page can offer "Try again" if this payment does not go through
        // (see payReturnKey). Its own try, for the same reason.
        try {
          leavePayReturnNote(order.order_number, window.location, localStorage, Date.now());
        } catch {
          /* storage blocked — the order page offers no "Try again" */
        }
        try {
          sessionStorage.setItem(`replybd:pay-phone:${order.order_number}`, last4);
          if (order.account_exists && !order.customer?.token) {
            sessionStorage.setItem(`replybd:pay-acct:${order.order_number}`, '1');
          }
          // Everything the order page's purchase pixel needs once the payment
          // is CONFIRMED (see the note above): phone/email (the lookup API
          // never echoes them), the GA4 item rows (the lookup API returns
          // names only — stashing keeps item_id identity consistent with every
          // other event), and the server CAPI event id (lets the order page
          // fire a dedup-PAIRED browser fbq Purchase instead of skipping Meta).
          // Its presence also marks this tab as the buyer's own gateway
          // round-trip; the order page deletes it after the one-shot push.
          // Written LAST in this block: it's the only new throw point, and the
          // older pay-phone/pay-acct stashes must not be lost to it.
          sessionStorage.setItem(
            `replybd:pay-track:${order.order_number}`,
            JSON.stringify({
              phone: values.customer_phone,
              email: values.customer_email || undefined,
              items: ga4Items,
              metaEventId: order.meta_event_id ?? undefined,
            }),
          );
        } catch {
          /* storage blocked — the order page falls back to its lookup form */
        }
        // The server stamped a different charge than the pay button promised
        // (a price, delivery fee or advance rule that changed after this page
        // or cart was loaded): never hand the shopper to the gateway on a
        // figure they have not seen. The order and the stashes above stand
        // either way — hold the link and let them tap through, or change the
        // order. Nothing is paid yet: no Purchase pixel, the cart stays.
        // The same goes for an order an EARLIER submit placed (the server's
        // 90s dedup answers a resubmit with it, whatever was edited since
        // except the items): the box then says so instead of "prices were
        // updated" — and it appears even at an unchanged amount when this page
        // knows it sent that order with other details.
        const pause = payPauseFor({
          url: order.payment.redirect_url,
          orderNumber: order.order_number,
          duplicate: order.duplicate === true,
          promised: payNowAdvance ? onlineAdvance : total,
          serverAmount: order.payment.amount,
          promisedTotal: total,
          orderTotal: order.total,
          method: payMethod,
          sig,
          placed: placedAs.current,
        });
        // A link the server has just issued outdates any held from before;
        // only one for the form as it stands is worth keeping.
        heldPay.current = pause && !pause.earlier ? { sig, at: Date.now(), method: payMethod, pause } : null;
        if (pause) {
          setPayConfirm(pause);
          inflight.current = false;
          setSubmitting(false);
          return;
        }
        window.location.href = order.payment.redirect_url;
        return;
      }

      // A replay of an order that is already CANCELLED (the dedup window
      // answering for an attempt the gateway declined) is not "your order was
      // placed": keep the cart and say so, so the shopper can order again.
      if (order.duplicate && order.status === 'canceled') {
        setError('Your earlier attempt at this order was cancelled. Please wait a minute and place the order again.');
        inflight.current = false;
        setSubmitting(false);
        return;
      }

      // Online requested but NO payment link came back. Two shapes, neither
      // of which may fall into the COD success path:
      //  - a 90s-dedup replay of an order still awaiting payment whose
      //    gateway re-init failed (the server falls through without a link)
      //    → surface an error so the shopper can retry, don't fake success;
      //  - a replay of an order that already resolved (paid / cancelled)
      //    → send them to the order page, whose banners show the REAL payment
      //    outcome. Never placed=1, and never the client Purchase pixel — the
      //    server CAPI reports online purchases on confirm; firing here would
      //    double-count a paid order or invent a purchase for an unpaid one.
      if (wasOnline) {
        if (order.status === 'awaiting_payment') {
          setError(paymentRetryHint(payMethods));
          inflight.current = false;
          setSubmitting(false);
          return;
        }
        try {
          sessionStorage.setItem(`replybd:pay-phone:${order.order_number}`, last4);
        } catch { /* falls back to the lookup form */ }
        if (!isExpress) clearCart();
        window.location.href = `/order/${order.order_number}?phone=${last4}`;
        return;
      }

      const acctFlag = order.account_exists && !order.customer?.token ? '&account_exists=1' : '';
      // A manual payment is a claim the shop has yet to check: the thank-you
      // page says so ("We will confirm your order after checking the
      // payment"), never "paid". The API says false when the shop's payment
      // SMS already matched the order in this very request (and leaves the
      // key out of a duplicate replay of such an order): no note then.
      const checkFlag = order.payment_check_pending === true ? '&check=1' : '';
      const dest = `/order/${order.order_number}?placed=1&phone=${last4}${acctFlag}${checkFlag}`;
      // duplicate:true = the 90s-dedup window (or the Idempotency-Key)
      // replayed an EXISTING order (bfcache back + resubmit, double-tap) —
      // firing purchase again would double-count.
      if (order.duplicate) {
        if (!isExpress) clearCart();
        window.location.href = dest;
        return;
      }
      pixel.purchase({
        orderNumber: order.order_number,
        value: order.total,
        numItems,
        currency: order.currency,
        contentIds: lines.map((l) => l.product_id.toString()),
        items: ga4Items,
        metaEventId: order.meta_event_id ?? null,
        metaContents: order.meta_contents ?? null,
        // Customer block for GTM (form state is still in scope here) — the
        // marketer maps customer.first_name/…/shipping_method on this event.
        customer: {
          name: values.customer_name,
          phone: values.customer_phone,
          email: values.customer_email || null,
          address: values.customer_address,
          shippingMethod: zone?.label ?? null,
        },
        // Deferred redirect: dataLayer.push only ENQUEUES — GTM tags fire
        // async, and non-beacon transports (custom-HTML Meta tags, older GA)
        // are cancelled by an immediate navigation, zero-firing the purchase
        // on exactly the slow Android WebViews our ad traffic lives in.
        // onFlushed runs after the container processed the message (or a
        // ≤700ms cap) — imperceptible, and tracking can never hold the
        // shopper hostage.
        onFlushed: () => { window.location.href = dest; },
      });
      // Cart-mode order succeeded → empty the cart so the badge clears
      // (synchronous — runs before the deferred navigation fires).
      if (!isExpress) clearCart();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Something went wrong. Please try again.';
      // Refused before anything was placed: the unpaid order still stands,
      // and with it the link the shopper had stepped back from.
      if (e instanceof ApiError && heldOrderStands(e.status, e.code)) heldPay.current = heldBefore;
      // An earlier online payment for this cart is still being checked (409
      // payment_unresolved): nothing was placed, nothing cancelled. Lock the
      // button for as long as the API asks — until then every press is
      // answered the same way and counts against the form's rate limit — and
      // say why right under it (PAY_WAIT_NOTE). Only for the method that was
      // refused: the one the shopper started with still goes through, to
      // their own order. The order is never sent again from here: the
      // shopper presses when the timer ends.
      const wait = e instanceof ApiError ? payWaitSeconds(e.code, e.retryAfter) : 0;
      if (wait > 0) {
        // Nothing was given up after all: a pay link the shopper had stepped
        // back from is still their order's. Put it back, so choosing that
        // method again offers it as it is — no request, no submit spent.
        heldPay.current = heldBefore;
        payWait.start(wait, payMethod);
        inflight.current = false;
        setSubmitting(false);
        return;
      }
      // The store no longer offers this payment method (or, for an advance,
      // owes none on this cart): re-read its options from the browser, take
      // the refused method out of the picker and say what changed, right
      // above the picker. The order is NEVER sent again from here — the
      // shopper presses the button themselves, on a method they can see.
      // Could not re-read, or nothing else to offer → the server's own
      // message below, exactly as before.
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
      // 'manual_full': the amount the shopper was shown is no longer the
      // order's (409 amount_changed). They may have sent it already — never
      // ask them to pay again: show the new amount (the API's, or a fresh
      // quote), say the shop settles the difference, keep what they typed and
      // let them press again (that press sends the new amount). Or the API
      // turned the claim down (Transaction ID used / malformed, no claim):
      // said at its field, the rest of the form as it was.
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
      // 422 password_required (create_account set without a password) — the
      // client-side zod check normally prevents this, but surface it on the
      // password field as a belt-and-suspenders if the server rejects.
      if (values.create_account && /password/i.test(msg)) {
        form.setError('password', { type: 'server', message: 'Minimum 6 characters' });
      } else {
        setError(msg);
      }
      inflight.current = false;
      setSubmitting(false);
    }
  }

  // Safety net: react-hook-form silently no-ops the submit when validation
  // fails. If the failing field isn't on screen (e.g. a hidden shipping_zone),
  // its inline message never renders and "Place Order" looks dead with no
  // feedback. Surface a top-level message naming the offending field(s) so the
  // shopper is never stuck guessing — guards the whole hidden-required-field
  // bug class, not just shipping_zone.
  function onInvalid(errors: FieldErrors<FormData>) {
    const labels: Record<string, string> = {
      customer_name:    'full name',
      customer_address: 'delivery address',
      customer_phone:   'phone number',
      customer_email:   'email address',
      customer_city:    'জেলা',
      thana:            'থানা',
      customer_whatsapp: 'হোয়াটসঅ্যাপ নাম্বার',
      advance_sender_last4: 'অগ্রিম পেমেন্টের শেষ ৪ ডিজিট',
      shipping_zone:    'delivery area',
      password:         'password',
      notes:            'order notes',
    };
    const names = Object.keys(errors).map((k) => labels[k] ?? k);
    setError(
      names.length
        ? `Please check your ${names.join(', ')} before placing the order.`
        : 'Please check your details before placing the order.',
    );
  }

  return (
    <>
      <Header meta={meta} categories={categories} />
      <main className="bg-slate-50 py-8">
        <div className="mx-auto max-w-5xl px-4 sm:px-6">
          {/* Secure Checkout banner */}
          <div className="mb-6 flex items-center gap-3 rounded-2xl bg-indigo-700 px-6 py-4 text-white shadow-sm">
            <ShoppingCart className="h-5 w-5" />
            <span className="text-lg font-bold">Secure Checkout</span>
          </div>

          <form onSubmit={form.handleSubmit(onSubmit, onInvalid)} className="grid lg:grid-cols-[1fr_380px] gap-6 items-start">
            {/* ── LEFT: Billing details ── */}
            <div className="rounded-2xl bg-white ring-1 ring-slate-200 p-6">
              <h2 className="border-b border-slate-100 pb-3 text-lg font-bold text-slate-900">Billing Details</h2>

              {error && (
                <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>
              )}

              <div className="mt-4 space-y-4">
                <div>
                  <Label htmlFor="co-name">Full Name <span className="text-rose-500">*</span></Label>
                  <Input id="co-name" placeholder="Enter your full name" {...form.register('customer_name')} className="mt-1.5" />
                  {form.formState.errors.customer_name && <p className="mt-1 text-xs text-rose-600">{form.formState.errors.customer_name.message}</p>}
                </div>
                <div>
                  <Label htmlFor="co-address">Address <span className="text-rose-500">*</span></Label>
                  <Textarea id="co-address" placeholder="House/road, area, district…" {...form.register('customer_address')} className="mt-1.5" />
                  {form.formState.errors.customer_address && <p className="mt-1 text-xs text-rose-600">{form.formState.errors.customer_address.message}</p>}
                </div>
                {districtEnabled && (
                  <DistrictThanaFields
                    idPrefix="co"
                    districtField={form.register('customer_city')}
                    thanaField={form.register('thana')}
                  />
                )}
                <div>
                  <Label htmlFor="co-phone">Phone <span className="text-rose-500">*</span></Label>
                  <Input id="co-phone" placeholder="01XXXXXXXXX" inputMode="tel" {...form.register('customer_phone')} className="mt-1.5" />
                  {form.formState.errors.customer_phone && <p className="mt-1 text-xs text-rose-600">{form.formState.errors.customer_phone.message}</p>}
                </div>
                <div>
                  <Label htmlFor="co-email">Email <span className="font-normal text-slate-400">(optional)</span></Label>
                  <Input id="co-email" type="email" placeholder="you@example.com" inputMode="email" autoComplete="email" {...form.register('customer_email')} className="mt-1.5" />
                  {form.formState.errors.customer_email && <p className="mt-1 text-xs text-rose-600">{form.formState.errors.customer_email.message}</p>}
                </div>
                {/* After the Bangladeshi phone it sits beside, before the notes. */}
                {whatsappEnabled && (
                  <ExpatWhatsAppField
                    idPrefix="co"
                    field={form.register('customer_whatsapp')}
                    error={form.formState.errors.customer_whatsapp?.message}
                    abroad={visitorCountry !== null && visitorCountry !== 'BD'}
                  />
                )}
                <div>
                  <Label htmlFor="co-notes">Order Notes <span className="font-normal text-slate-400">(optional)</span></Label>
                  <Textarea id="co-notes" placeholder="Special notes for delivery, etc." {...form.register('notes')} className="mt-1.5" />
                </div>

                {/* ── Opt-in account creation ── */}
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <label htmlFor="co-create-account" className="flex cursor-pointer items-start gap-3">
                    <input
                      id="co-create-account"
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                      {...form.register('create_account', {
                        onChange: (e) => {
                          setCreateAccount(e.target.checked);
                          if (!e.target.checked) form.clearErrors('password');
                        },
                      })}
                    />
                    <span>
                      <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                        <UserPlus className="h-4 w-4 text-brand-600" /> Create an account?
                      </span>
                      <span className="mt-0.5 block text-xs text-slate-500">
                        Track all your orders in one place — no need to enter your phone next time.
                      </span>
                    </span>
                  </label>

                  {createAccount && (
                    <div className="mt-3">
                      <Label htmlFor="co-password">Password <span className="text-rose-500">*</span></Label>
                      <Input
                        id="co-password"
                        type="password"
                        placeholder="Minimum 6 characters"
                        autoComplete="new-password"
                        {...form.register('password')}
                        className="mt-1.5"
                      />
                      {form.formState.errors.password && <p className="mt-1 text-xs text-rose-600">{form.formState.errors.password.message}</p>}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* ── RIGHT: Order summary + COD + Place Order ── */}
            <div className="space-y-6 lg:sticky lg:top-6">
              <div className="rounded-2xl bg-white ring-1 ring-slate-200 p-6">
                <h2 className="border-b border-slate-100 pb-3 text-lg font-bold text-slate-900">Order Summary</h2>

                {/* Product lines */}
                <ul className="divide-y divide-slate-100">
                  {lines.map((l, i) => {
                    const qp = l.quantity_pricing ?? null;
                    const lang = qpLang(l.name, meta.name);
                    const tableText = quantityTableText(qp, lang, currency);
                    const minText = minimumText(qp, lang);
                    const atFloor = qp ? piecesOf(lines, l.product_id) - 1 < minimumQty(qp) : false;
                    return (
                    <li key={`${l.product_id}:${l.variant_index ?? '-'}:${l.variant_choice?.size ?? '-'}`} className="flex items-start gap-3 py-4">
                      <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-slate-100 ring-1 ring-slate-200">
                        {/* sizes: fixed 64px thumb — see cart.tsx. */}
                        {l.image_url && <FitImage src={l.image_url} alt={l.name} sizes="64px" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-slate-900 line-clamp-2">{l.name}</p>
                        {l.variant_label && <p className="text-xs text-slate-500">{l.variant_label}</p>}
                        {hasPriceTable(qp) ? (
                          <div data-quantity-pricing className="mt-0.5 text-xs text-slate-600">
                            <p className="text-sm font-semibold text-rose-600">{formatBDT(priced.lineTotals[i], { currency })}</p>
                            {tableText && <p>{tableText}</p>}
                            {minText && <p>{minText}</p>}
                          </div>
                        ) : (
                          <>
                            <p className="mt-0.5 text-sm font-semibold text-rose-600">{formatBDT(l.unit_price, { currency })}</p>
                            {minText && <p data-quantity-pricing className="text-xs text-slate-600">{minText}</p>}
                          </>
                        )}
                        {!isExpress && (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => removeCartLine(l.product_id, l.variant_index, l.variant_choice)}
                            className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-slate-400 hover:text-rose-600 disabled:pointer-events-none disabled:opacity-40"
                          >
                            <Trash2 className="h-3 w-3" /> Remove
                          </button>
                        )}
                      </div>
                      {/* qty stepper */}
                      <div className="flex items-center overflow-hidden rounded-lg border border-slate-300">
                        <button type="button" onClick={() => changeQty(l, l.quantity - 1)} disabled={submitting || l.quantity <= 1 || atFloor} aria-label="Decrease quantity" className="px-2 py-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"><Minus className="h-3.5 w-3.5" /></button>
                        <span className="w-8 text-center text-sm font-semibold tabular-nums">{l.quantity}</span>
                        <button type="button" onClick={() => changeQty(l, l.quantity + 1)} disabled={submitting || l.quantity >= lineCeiling(l.max_stock)} aria-label="Increase quantity" className="px-2 py-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"><Plus className="h-3.5 w-3.5" /></button>
                      </div>
                    </li>
                    );
                  })}
                </ul>

                {/* Shipping method */}
                {meta.shipping?.enabled && zones.length > 0 && (
                  <div className="border-t border-slate-100 pt-4">
                    <p className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      <Truck className="h-4 w-4" /> Shipping Method
                    </p>
                    <RadioGroup value={selectedZone} onValueChange={(v) => form.setValue('shipping_zone', v)} disabled={submitting} className="grid grid-cols-2 gap-2">
                      {zones.map((z) => (
                        <label key={z.code} className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 cursor-pointer transition ${selectedZone === z.code ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:border-slate-300'}`}>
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

                {/* Totals */}
                <div className="mt-4 space-y-1.5 border-t border-slate-100 pt-4 text-sm">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal <span className="text-slate-400">({numItems} item{numItems === 1 ? '' : 's'})</span></span>
                    <span>{formatBDT(subtotal, { currency })}</span>
                  </div>
                  {meta.shipping?.enabled && (
                    <div className="flex justify-between text-slate-600">
                      <span>Shipping</span>
                      <span>{shippingFee === 0 ? <span className="font-semibold text-brand-600">Free</span> : formatBDT(shippingFee, { currency })}</span>
                    </div>
                  )}
                  <div className="flex items-baseline justify-between border-t border-slate-100 pt-2">
                    <span className="font-bold text-slate-900">Total</span>
                    <span className="text-xl font-bold text-rose-600">{formatBDT(total, { currency })}</span>
                  </div>
                </div>
              </div>

              {/* Payment method + Place Order */}
              <div className="rounded-2xl bg-white ring-1 ring-slate-200 p-6">
                {/* A refused payment method: said HERE, on the picker it
                    changed — the error box sits a screen above on a phone. */}
                {payNotice && (
                  <div role="alert" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{payNotice.text}</div>
                )}
                <PaymentMethodPicker
                  name="payment_method"
                  methods={payMethods}
                  value={payMethod}
                  onChange={setPickedMethod}
                  codHasAdvance={codHasAdvance}
                  advanceAmount={onlineAdvance}
                  total={total}
                  currency={currency}
                  disabled={submitting}
                />

                {manualOffer && (
                  <div className="mt-4">
                    <ManualFullPaymentBox
                      idPrefix="co"
                      offer={manualOffer}
                      quote={mfQuote.quote}
                      onRetryQuote={mfQuote.retry}
                      currency={currency}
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
                  </div>
                )}

                {advance && (
                  <div className="mt-4">
                    <AdvancePaymentBox
                      idPrefix="co"
                      advance={advance}
                      subtotal={subtotal}
                      currency={currency}
                      last4Field={form.register('advance_sender_last4')}
                      last4Error={form.formState.errors.advance_sender_last4?.message}
                    />
                  </div>
                )}

                <p className="mt-4 text-xs text-slate-500">
                  Your details are used only to process and deliver this order.
                </p>

                {/* The gateway will take money for something the button did
                    not say (see payPauseFor): which order, the real figure,
                    and one tap to go on with it — in place of the order
                    button. An alert that takes the focus (see the payBox
                    effect); the button is described by it. */}
                {payConfirm && pauseCopy ? (
                  <>
                    <div
                      ref={payBox}
                      id="co-pay-pause"
                      role="alert"
                      tabIndex={-1}
                      className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                    >
                      {pauseCopy.lead}{' '}
                      <span className="font-bold">{formatBDT(payConfirm.amount, { currency })}</span>
                      {pauseCopy.tail}
                    </div>
                    <Button type="button" variant="brand" size="lg" className="mt-4 w-full shadow-md" aria-describedby="co-pay-pause" disabled={submitting} onClick={() => continueToPayment(payConfirm.url)}>
                      <CreditCard className="h-4 w-4" />
                      {submitting ? 'Starting payment…' : `Continue to payment — ${formatBDT(payConfirm.amount, { currency })}`}
                    </Button>
                    <Button type="button" variant="link" className="mt-2 w-full" disabled={submitting} onClick={() => { steppedBack.current = true; setPayConfirm(null); }}>
                      {PAY_PAUSE_BACK_LABEL}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button ref={orderBtn} type="submit" variant="brand" size="lg" className="mt-4 w-full shadow-md" aria-describedby={waitLeft > 0 ? 'co-pay-wait' : undefined} disabled={submitting || lines.length === 0 || waitLeft > 0 || manualBlocked || belowMinTexts.length > 0}>
                      {payOnline ? <CreditCard className="h-4 w-4" /> : <ShoppingCart className="h-4 w-4" />}
                      {submitting
                        ? (payOnline ? 'Starting payment…' : 'Placing order…')
                        : waitLeft > 0
                          ? `Try again in ${payWaitClock(waitLeft)}`
                          : payNowAdvance
                            ? `Pay Advance — ${formatBDT(onlineAdvance, { currency })}`
                            : payOnline
                              ? `Pay Now — ${formatBDT(total, { currency })}`
                              : payMethod === 'manual_full'
                                // Only ever the server's figure for this method.
                                ? mfAmount !== null
                                  ? `Place Order — ${formatBDT(mfAmount, { currency })}`
                                  : 'Place Order'
                                : `Place Order — ${formatBDT(total, { currency })}`}
                    </Button>
                    {/* A product below its minimum order (lib/quantity-pricing). */}
                    {belowMinTexts.length > 0 && (
                      <div role="alert" data-below-minimum className="mt-2 space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                        {belowMinTexts.map((t) => <p key={t}>{t}</p>)}
                      </div>
                    )}
                    {/* Why the button is locked (usePayWait) — also after a
                        reload, when the answer that locked it is gone. */}
                    {waitLeft > 0 && (
                      <p id="co-pay-wait" role="alert" className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                        {PAY_WAIT_NOTE}
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>
          </form>
        </div>
      </main>
      <Footer meta={meta} />
    </>
  );
}
