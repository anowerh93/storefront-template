/**
 * Reply.BD storefront API client (Astro/Cloudflare Pages port).
 *
 * Two layers:
 *   1. `apiFetch()` — server-side fetch used during Astro's static build AND
 *      from any SSR route running as a Cloudflare Worker.
 *   2. `submitOrder()` — browser-only POST for order placement. Skips cache;
 *      talks straight to the Laravel API.
 *
 * Env vars expected (Astro convention — `PUBLIC_*` is build-time inlined,
 * server-only vars omit the prefix):
 *   PUBLIC_API_BASE        — Reply.BD API root (e.g. https://reply.bd)
 *   PUBLIC_STOREFRONT_SLUG — this tenant's slug
 *
 * Cache strategy difference vs. the Next.js original:
 *   - The previous Next.js version used `fetch(url, { next: { tags, revalidate: 60 } })`
 *     to opt into Next's ISR cache with tag-based invalidation. That whole
 *     subsystem doesn't exist on Astro/CF. Prerendered pages rely on Astro's
 *     BUILD-TIME static generation: fetched once at `astro build`, baked into
 *     HTML, served static from Cloudflare's edge. Freshness happens via a full
 *     CF Pages rebuild triggered by the Laravel revalidate webhook.
 *   - SSR routes (product/category/checkout/funnel pages) fetch per request.
 *     Those reads go through the Workers Cache API (`caches.default`) with a
 *     60s TTL matching Laravel's server-side StorefrontCache — repeat views
 *     within a minute skip the origin round-trip entirely. The cache is
 *     per-colo and the worst-case staleness is 60s edge + 60s StorefrontCache.
 *     Endpoints with side effects or per-customer data (`/resolve` logs 404s;
 *     order lookup returns live status) opt out via `cache: false`.
 *     `caches` only exists on the Workers runtime, so Node (astro dev/build)
 *     transparently bypasses it.
 *   - The `tags` parameter is preserved in the API surface so callers don't
 *     have to change shape, but it's a no-op now. We can wire it up to CF
 *     KV-keyed cache invalidation later if rebuild latency becomes a pain.
 */

import type {
  AbandonedCartInput,
  AccountOrderSummary,
  BlogPostCard,
  BlogPostDetail,
  InfoPageDetail,
  Category,
  CreateOrderInput,
  Customer,
  CustomerAuthResponse,
  ForgotPasswordInput,
  FunnelData,
  HomepageConfig,
  LoginCustomerInput,
  OrderItemInput,
  OrderResponse,
  Paginated,
  ProductCard,
  ProductDetail,
  Certification,
  RegisterCustomerInput,
  ResetPasswordInput,
  ServiceCard,
  ServiceDetail,
  StorefrontMeta,
  SuggestProduct,
  TeamMember,
} from './types';
import { homepageProductIds } from './home-data';
import type { FreeDelivery, FreeDeliveryNow } from './free-delivery';
import { FUNNELS_ONLY } from './funnels-only';
import type { OfferData } from './offer';
import { orderLoginHeader } from './order-login';
import { readReviewReceipt } from './review-photos';
import { BELOW_MINIMUM_CODE, PRICING_VERSION } from './quantity-pricing';
import { visitorId } from './server-events';

const API_BASE = (import.meta.env.PUBLIC_API_BASE ?? '').replace(/\/$/, '');
export const STOREFRONT_SLUG = import.meta.env.PUBLIC_STOREFRONT_SLUG ?? '';

if (typeof window === 'undefined' && !API_BASE) {
  // Server-side, log once. Don't throw — Astro can still render a graceful
  // error page for the visitor instead of crashing the build. Same behaviour
  // as the Next.js original — Vercel build hangs were caused by the value
  // being `undefined` AFTER the warning, not by this line.
  console.warn('[storefront-template] PUBLIC_API_BASE is not set');
}

function buildUrl(path: string, params?: Record<string, string | number | undefined>): string {
  const qs = params
    ? '?' + Object.entries(params)
        .filter(([, v]) => v !== undefined && v !== '')
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join('&')
    : '';
  return `${API_BASE}/api/v1/storefronts/${STOREFRONT_SLUG}${path}${qs}`;
}

/** Edge-cache TTL for API reads, matching Laravel's StorefrontCache (60s). */
const EDGE_CACHE_TTL = 60;

/**
 * The Workers Cache API, when running on the Cloudflare runtime. Node
 * (astro dev / astro build) has no `caches` global → undefined → bypass.
 */
function edgeCache(): { match(url: string): Promise<Response | undefined>; put(url: string, res: Response): Promise<void> } | undefined {
  return (globalThis as { caches?: { default?: any } }).caches?.default;
}

async function apiFetch<T>(
  path: string,
  options: {
    params?: Record<string, string | number | undefined>;
    tags?: string[];
    unwrap?: boolean;
    /** Set false for endpoints with side effects or per-customer data. */
    cache?: boolean;
  } = {},
): Promise<T> {
  const url = buildUrl(path, options.params);
  const cache = options.cache === false ? undefined : edgeCache();

  // Edge-cache lookup. Cache failures must never break a render — treat
  // any throw as a miss and fall through to the origin fetch.
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit) {
        const json = await hit.json();
        if (options.unwrap === false) return json as T;
        return (json.data ?? json) as T;
      }
    } catch {
      // miss
    }
  }

  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    // ApiError carries the HTTP status so callers can tell "doesn't exist"
    // (404) apart from "temporarily refused" (429 throttle, 5xx) — the payment
    // order-status page must never render a throttled lookup as "not found".
    // The error code rides along when the body has one (best-effort): the
    // plan gate answers 402 { error: 'storefront_disabled' } — a string,
    // unlike the { error: { code } } envelope elsewhere — so accept both.
    const body = await res.json().catch(() => null);
    const code = typeof body?.error === 'string' ? body.error : body?.error?.code;
    const err = new ApiError(`API ${path} failed: ${res.status} ${res.statusText}`, res.status, code);
    // A landing page's 404 may carry a forward: its owner changed the link
    // and this path is the old one (the API's funnelNotFound).
    const fwd = body?.redirect;
    if (res.status === 404 && typeof fwd?.to === 'string' && typeof fwd?.status === 'number') {
      err.redirect = { to: fwd.to, status: fwd.status };
    }
    throw err;
  }
  // Read as text so the same body can be parsed AND stored: the Laravel API
  // sends `Cache-Control: no-cache, private` (correct for direct browser
  // hits), which cache.put() would refuse to store — so we re-wrap the body
  // in a fresh Response carrying our own TTL instead of storing `res`.
  const text = await res.text();
  const json = JSON.parse(text);

  if (cache) {
    try {
      await cache.put(
        url,
        new Response(text, {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': `public, max-age=${EDGE_CACHE_TTL}`,
          },
        }),
      );
    } catch {
      // best-effort — a full cache or oversized body never breaks the page
    }
  }

  // Two response shapes from Laravel:
  //   - Single resource:  { data: { ... } }              → unwrap
  //   - Paginated list:   { data: [...], meta: {...} }   → keep as-is (caller wants both fields)
  // `unwrap: false` keeps the wrapper. Default unwraps `data` for the singular case.
  if (options.unwrap === false) return json as T;
  return (json.data ?? json) as T;
}

// ──────────────────────────────────────────────────────────────
// Read endpoints (server-side at build time, or SSR'd on the edge)
// ──────────────────────────────────────────────────────────────

export function getStorefront() {
  return apiFetch<StorefrontMeta>('', { tags: ['storefront', 'home'] });
}

/**
 * getStorefront(), but a plan-gated tenant is told apart from an outage.
 * The API answers 402 `storefront_disabled` when the tenant's plan doesn't
 * include the storefront (expired/downgraded) — that's "the shop is closed",
 * a durable state, not "try again in a minute". Callers render an honest
 * closed page for it instead of the generic unreachable fallback.
 */
export type StorefrontGate = { meta: StorefrontMeta | null; closed: boolean };
export async function getStorefrontGated(): Promise<StorefrontGate> {
  try {
    return { meta: await getStorefront(), closed: false };
  } catch (err) {
    const closed = err instanceof ApiError && err.status === 402;
    // A non-gate failure (network, 5xx, throttle) is an outage, not a closed
    // shop — log it here once so pages don't each carry a try/catch just to
    // keep the failure visible in build/worker logs.
    if (!closed) console.warn('[api] getStorefront() failed (outage, not plan gate):', err);
    return { meta: null, closed };
  }
}

/**
 * Each product's free delivery as it is NOW (GET /free-delivery?ids=…), and
 * for a product with variant rows each row's value in row order. A cart line
 * keeps the value it had when it was added and the shop may have changed it
 * since, so the checkout reads it again for its lines (lineFreeDelivery). An
 * id the answer leaves out (not this shop's, not on the website) is ordinary.
 * Throws on any failure: the caller then keeps the ordinary charge, which is
 * never wrong to show (the server decides the total).
 */
export async function getFreeDelivery(ids: number[]): Promise<Map<number, FreeDeliveryNow>> {
  const rows = await apiFetch<{ product_id: number; free_delivery: FreeDelivery; variants?: FreeDelivery[] }[]>(
    '/free-delivery',
    { params: { ids: ids.join(',') }, cache: false },
  );
  if (!Array.isArray(rows)) throw new Error('free-delivery: bad payload');

  return new Map(
    rows.map((r) => [
      Number(r.product_id),
      { value: r.free_delivery ?? null, variants: Array.isArray(r.variants) ? r.variants : null },
    ]),
  );
}

export type ProductSort = 'newest' | 'price_asc' | 'price_desc' | 'name_asc';

export function getProducts(opts: {
  page?: number;
  perPage?: number;
  search?: string;
  category?: string;
  sort?: ProductSort;
  /**
   * Exact-id lookup. Bypasses the list's per_page cap (server bounds it to
   * 100 ids, one page) and keeps the same public-visibility filter.
   */
  ids?: number[];
} = {}) {
  return apiFetch<Paginated<ProductCard>>('/products', {
    params: {
      page: opts.page,
      per_page: opts.perPage,
      search: opts.search,
      category: opts.category,
      sort: opts.sort,
      ids: opts.ids?.length ? opts.ids.join(',') : undefined,
    },
    tags: ['products', 'home'],
    unwrap: false,
  });
}

/**
 * Guarantee every product the homepage config references is present in
 * `products`, fetching by id whatever the general list is missing.
 *
 * The general /products list is newest-first and CAPPED by the API (60), so
 * on a bigger catalog an older product the merchant picked for a section
 * silently failed to resolve and vanished from it — and a missing Deals of
 * the Day spotlight was then SUBSTITUTED by a mini card (live 2026-09-06:
 * the dashboard said Sukkari, the site showed Bertini). Zero extra requests
 * for a small shop; one small by-id request for a big one. Fail-soft, and
 * tolerant of an API deploy that doesn't know `ids` yet — it then answers
 * with its first page, which we already hold, so nothing is added (never
 * worse than today).
 */
export async function ensureHomepageProducts(
  home: HomepageConfig | null,
  products: ProductCard[],
): Promise<ProductCard[]> {
  const have = new Set(products.map((p) => p.id));
  const missing = homepageProductIds(home).filter((id) => !have.has(id));
  if (missing.length === 0) return products;

  let fetched: ProductCard[] = [];
  try {
    fetched = (await getProducts({ ids: missing })).data ?? [];
  } catch {
    return products; // fail-soft: render with what we have
  }
  // Only ADD what was actually missing — this is what makes an old API that
  // ignores `ids` (answering with its first page) a no-op, not a duplicate.
  const wanted = new Set(missing);
  const added = fetched.filter((p) => wanted.has(p.id) && !have.has(p.id));
  return added.length ? [...products, ...added] : products;
}

export function getProduct(slug: string) {
  return apiFetch<ProductDetail>(`/products/${encodeURIComponent(slug)}`, {
    tags: ['products', `product:${slug}`],
  });
}

export function getCategories() {
  return apiFetch<Category[]>('/categories', {
    tags: ['categories'],
  });
}

export function getServices() {
  return apiFetch<ServiceCard[]>('/services', { tags: ['services'] });
}

export function getTeam() {
  return apiFetch<TeamMember[]>('/team', { tags: ['team'] });
}

export function getCertifications() {
  return apiFetch<Certification[]>('/certifications', { tags: ['certifications'] });
}

export function getService(slug: string) {
  return apiFetch<ServiceDetail>(`/services/${encodeURIComponent(slug)}`, {
    tags: ['services', `service:${slug}`],
  });
}

export function getBlogPosts(opts: { page?: number; perPage?: number; search?: string } = {}) {
  return apiFetch<Paginated<BlogPostCard>>('/blog', {
    params: { page: opts.page, per_page: opts.perPage, search: opts.search },
    tags: ['blog'],
    unwrap: false,   // keep the pagination meta
  });
}

export function getBlogPost(slug: string) {
  return apiFetch<BlogPostDetail>(`/blog/${encodeURIComponent(slug)}`, {
    tags: ['blog', `blog:${slug}`],
  });
}

/** A default info page (Terms/Privacy/Refund/Careers) by its /pages/{slug}. */
export function getInfoPage(slug: string) {
  return apiFetch<InfoPageDetail>(`/pages/${encodeURIComponent(slug)}`, {
    tags: ['pages', `page:${slug}`],
  });
}

export async function getCategory(
  slug: string,
  opts: { sort?: ProductSort; page?: number } = {},
): Promise<{ category: Category; products: Paginated<ProductCard> }> {
  // The API returns { data: { ...category fields, products: [...] }, meta: {pagination} }
  // — i.e. the category fields are FLAT on `data` with a nested products
  // array, and pagination lives in the sibling top-level `meta`. The page,
  // though, wants { category, products: Paginated }. Reshape here (unwrap:false
  // so we keep the top-level `meta`). Mismatching this is what blanked the
  // category page: `const { category } = res` was undefined → category.name threw.
  const json = await apiFetch<any>(`/categories/${encodeURIComponent(slug)}`, {
    params: { sort: opts.sort, page: opts.page },
    tags: ['categories', `category:${slug}`, 'products'],
    unwrap: false,
  });

  const data: Record<string, any> = json?.data ?? {};
  const { products: items, ...category } = data;
  const list = (items ?? []) as ProductCard[];

  return {
    category: category as Category,
    products: {
      data: list,
      meta: json?.meta ?? {
        current_page: 1,
        last_page: 1,
        per_page: list.length || 24,
        total: list.length,
      },
    } as Paginated<ProductCard>,
  };
}

export function getFunnel(funnelSlug: string) {
  return apiFetch<FunnelData>(`/funnels/${encodeURIComponent(funnelSlug)}`, {
    tags: ['funnels', `funnel:${funnelSlug}`],
  });
}

/**
 * A private offer link (src/lib/offer.ts). NEVER edge-cached: the API answers
 * no-store, the link can be turned off or used up at any minute, and a cached
 * copy keyed on the address would keep the secret token in the cache. A 404
 * (`offer_not_found`) or 410 (`offer_ended`) is thrown as ApiError. `preview`
 * = the shop's own signed look at the page (offerPreview).
 */
export function getOffer(token: string, preview: string | null = null) {
  const query = preview ? `?preview=${encodeURIComponent(preview)}` : '';
  return apiFetch<OfferData>(`/offers/${encodeURIComponent(token)}${query}`, { cache: false });
}

// `image` (product photo / category banner / blog cover) is optional so
// older cached API payloads without the key stay type-honest. `images` (a
// product page's gallery after the main photo, Dec 2026) each become an
// image:image entry too; absent from an older API.
export type SitemapPage = { path: string; lastmod: string | null; image?: string | null; images?: string[] | null };

/**
 * Page inventory for sitemap.xml. Paths only — the SSR route prefixes its
 * own request origin so URLs match whichever host the crawler fetched from.
 * Empty when the tenant has "Discourage search engines" on.
 */
export function getSitemap() {
  return apiFetch<{ pages: SitemapPage[] }>('/sitemap');
}

/**
 * Redirect lookup for missed pages (slug renames leave 301s behind on the
 * Laravel side). Returns null on no-redirect / API failure — callers fall
 * through to their normal 404 render. The miss itself is recorded in the
 * tenant's 404 log server-side by this same call.
 */
export async function resolvePath(path: string): Promise<{ to: string; status: number } | null> {
  try {
    return await lookupRedirect(path);
  } catch {
    return null;
  }
}

/**
 * The raw /resolve call: the redirect row, or the ApiError thrown — a 404
 * `no_redirect` when there is no row, anything else when the lookup did not
 * happen. Pages that must tell the two apart (a 404 vs a 503) pass this to
 * lookupOutcome() (src/lib/catch-all.ts); resolvePath() above folds both
 * into null.
 *
 * cache:false — every call has a server-side effect (404 logging / redirect
 * hit counting), and a cached miss would mask a redirect the tenant just
 * created. `via: 'catch_all'` (src/pages/[...path].astro) puts the lookup in
 * the API's own per-shop buckets for those, apart from the product /
 * category / post lookups.
 */
export function lookupRedirect(path: string, via?: 'catch_all'): Promise<{ to: string; status: number }> {
  return apiFetch<{ to: string; status: number }>('/resolve', { params: { path, via }, cache: false });
}

export function getMessengerLink(opts: { productId?: number; variant?: string } = {}) {
  return apiFetch<{ url: string }>('/messenger-link', {
    params: { product_id: opts.productId, variant: opts.variant },
    tags: ['storefront'],
  });
}

export function lookupOrder(orderNumber: string, phoneLast4: string) {
  // cache:false — live order status, and it's one customer's private data;
  // an edge-cached copy could be served to a different visitor in the colo.
  return apiFetch<OrderResponse>(`/orders/${encodeURIComponent(orderNumber)}`, {
    params: { phone: phoneLast4 },
    cache: false,
  });
}

/**
 * Consume the server-side purchase-tracking latch after the order-status page
 * pushed the GA4 purchase — so no other device/visit ever pushes it again.
 * Guest calls verify with the phone last-4 (same guard as lookupOrder);
 * with a customer token and no phone the authed twin is used instead.
 * Fire-and-forget by design: never throws (a failed consume only risks the
 * cross-device localStorage flag being the sole guard, which was the status
 * quo before the latch existed).
 */
export async function markPurchaseTracked(orderNumber: string, phoneLast4?: string): Promise<void> {
  try {
    if (phoneLast4) {
      await fetch(buildUrl(`/orders/${encodeURIComponent(orderNumber)}/purchase-tracked`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ phone: phoneLast4 }),
        cache: 'no-store',
      });
      return;
    }
    const token = getToken();
    if (!token) return;
    await fetch(buildUrl(`/customer/orders/${encodeURIComponent(orderNumber)}/purchase-tracked`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
      cache: 'no-store',
    });
  } catch {
    /* best-effort — see doc block */
  }
}

// ──────────────────────────────────────────────────────────────
// Live-search autosuggest (browser-side)
// ──────────────────────────────────────────────────────────────

/**
 * Header search suggestions. Browser-only, fired per (debounced) keystroke —
 * pass an AbortSignal so a stale in-flight request never overwrites a newer
 * response. HTTP/parse errors REJECT (throw) — the SearchBox caller catches,
 * keeps the previous rows, and stays quiet. Only a genuine 200 with a data
 * array may settle a query, so a 429/500 can never masquerade as an
 * authoritative "No products found" to a shopper. The plain form submit to
 * /products always still works.
 */
export async function suggestProducts(q: string, signal?: AbortSignal): Promise<SuggestProduct[]> {
  const res = await fetch(buildUrl('/products/suggest', { q }), {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal,
  });
  if (!res.ok) throw new Error(`suggest failed: ${res.status}`);
  const json = await res.json().catch(() => null);
  if (!Array.isArray(json?.data)) throw new Error('suggest: bad payload');
  return json.data as SuggestProduct[];
}

// ──────────────────────────────────────────────────────────────
// Write endpoint (browser-side)
// ──────────────────────────────────────────────────────────────

/**
 * Compose the checkout's Idempotency-Key: a PER-BROWSER stable seed + a hash
 * of the submitted content (phone + lines). The server treats the header as
 * the full dedup identity (it REPLACES the content fingerprint), so the seed
 * must be shared across tabs — a per-mount seed would let two tabs with the
 * same cart create two real orders. With the browser-stable seed:
 * double-tap, bfcache resubmit, and a second tab all produce the SAME key
 * for the same cart (→ one order, one Purchase, matching the old
 * fingerprint semantics), while an EDITED cart changes the content part and
 * rightly creates a new order. An intentional identical reorder works after
 * the server's 90s window — also unchanged. `mountFallback` covers blocked
 * localStorage (private mode): per-mount is the best identity available.
 */
export function orderIdempotencyKey(
  mountFallback: string,
  input: { customer_phone: string; items: { product_id: number; variant_index: number | null; variant?: { size?: string | null } | null; quantity: number }[] },
): string {
  let seed: string | null = null;
  try {
    seed = localStorage.getItem('replybd:idem-seed');
    if (!seed) {
      seed = mountFallback;
      localStorage.setItem('replybd:idem-seed', seed);
    }
  } catch {
    seed = mountFallback;
  }
  const s = input.customer_phone + '|' + JSON.stringify(input.items);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return seed + '-' + (h >>> 0).toString(36);
}

/**
 * Submit a checkout. Called from the browser, so uses `cache: 'no-store'`
 * and reads the API base from `import.meta.env.PUBLIC_*` (Vite inlines
 * these at build time, same way Next.js inlined `NEXT_PUBLIC_*`).
 *
 * `idempotencyKey` (see orderIdempotencyKey) rides as the server's
 * `Idempotency-Key` header: concurrent double-taps and bfcache resubmits
 * collapse to ONE order server-side even beyond the fingerprint window —
 * which is what keeps the Purchase event count at exactly one per real order.
 */
export async function submitOrder(input: CreateOrderInput, idempotencyKey?: string): Promise<OrderResponse> {
  const url = buildUrl('/orders');
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      ...(input.cf_turnstile_response ? { 'cf-turnstile-response': input.cf_turnstile_response } : {}),
      // A signed-in shopper's order goes into their account (lib/order-login).
      // Added here and not through authFetch: an order goes out with or
      // without a login, and what the API answers it says nothing about one.
      ...orderLoginHeader(getToken(), FUNNELS_ONLY),
    },
    // Every order says this build prices quantity tables (lib/quantity-
    // pricing): the API applies a product's table only then. One place, so
    // the checkout, the funnel form and the offer page all send it. The
    // visitor's id for Meta goes the same way (undefined = left out).
    body: JSON.stringify({ ...input, pricing_version: PRICING_VERSION, visitor_id: visitorId() }),
    cache: 'no-store',
  });
  // Parse defensively: an HTML error page (502, maintenance) would make
  // res.json() throw a raw "not valid JSON" parse error into the shopper's
  // error box. Shoppers get plain language; status codes stay internal.
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    // The API's error envelope is { error: { code, message } } — json.error is
    // an OBJECT, so it must never be fed to new Error() directly (the shopper
    // would see "[object Object]" instead of e.g. the online_unavailable /
    // payment_init_failed guidance to fall back to Cash on Delivery).
    const msg =
      json?.message ??
      json?.error?.message ??
      (typeof json?.error === 'string' ? json.error : undefined) ??
      'Sorry, your order could not be placed. Please try again in a minute.';
    // ApiError (an Error — existing `e.message` callers are unaffected), so
    // the status and the server's error code travel with it. The order forms
    // act on three codes — 'cod_unavailable' / 'online_unavailable' /
    // 'advance_unavailable' (the store's payment options changed under an
    // open page): they re-read the options (refreshPaymentMeta) and say what
    // changed — and on 'payment_unresolved' (an earlier online payment for
    // this cart is still being checked): they lock the order button for the
    // `retry_after` seconds that come with it (payWaitSeconds). Everything
    // else is shown as the server's message.
    // A refusal may also name its code as a plain string — 422
    // { error: 'below_minimum_qty', message, product_id, min_order_qty }
    // (a product under its minimum order): the shopper sees its message.
    const err = new ApiError(
      msg,
      res.status,
      typeof json?.error?.code === 'string'
        ? json.error.code
        : json?.error === BELOW_MINIMUM_CODE
          ? BELOW_MINIMUM_CODE
          : undefined,
      typeof json?.error?.retry_after === 'number' ? json.error.retry_after : undefined,
    );
    // 409 amount_changed ('manual_full'): the amount the shopper must send
    // NOW. In the error envelope like retry_after; a top-level copy is read
    // too. Anything but a finite number is no amount at all.
    const amount = json?.error?.amount ?? json?.amount;
    if (typeof amount === 'number' && Number.isFinite(amount)) err.amount = amount;
    throw err;
  }
  if (!json) {
    throw new Error('Sorry, your order could not be placed. Please try again in a minute.');
  }
  return (json.data ?? json) as OrderResponse;
}

/** The cart part of an order — exactly the fields the order POST sends. */
export type PaymentQuoteInput = {
  items: OrderItemInput[];
  shipping_zone?: string;
  offer_token?: string;
};

/** What the shopper must send for a 'manual_full' order, as the server prices it. */
export type PaymentQuote = { amount: number; subtotal: number; delivery: number };

/** How long a quote may take before the panel offers a retry. */
const PAYMENT_QUOTE_TIMEOUT_MS = 10000;

/**
 * POST /payment-quote — the amount to send for a 'manual_full' order: the
 * SAME cart fields the order POST carries, priced by the server (items,
 * delivery, an offer link). The only figure the manual panel ever shows.
 * Throws on anything but a 200 with a positive, finite `amount` — the panel
 * then shows no amount, blocks the order button and offers a retry.
 */
export async function getPaymentQuote(input: PaymentQuoteInput, signal?: AbortSignal): Promise<PaymentQuote> {
  const abort = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = abort ? setTimeout(() => abort.abort(), PAYMENT_QUOTE_TIMEOUT_MS) : null;
  const onOuterAbort = () => abort?.abort();
  signal?.addEventListener('abort', onOuterAbort);
  try {
    const res = await fetch(buildUrl('/payment-quote'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      // Priced like the order it stands for: the same pricing_version.
      body: JSON.stringify({ ...input, pricing_version: PRICING_VERSION }),
      cache: 'no-store',
      signal: abort?.signal ?? signal,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      throw new ApiError(
        `API /payment-quote failed: ${res.status}`,
        res.status,
        typeof json?.error?.code === 'string' ? json.error.code : undefined,
      );
    }
    const data = json?.data ?? json;
    const amount = data?.amount;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      throw new Error('payment-quote: no amount');
    }
    return {
      amount,
      subtotal: typeof data.subtotal === 'number' ? data.subtotal : NaN,
      delivery: typeof data.delivery === 'number' ? data.delivery : NaN,
    };
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onOuterAbort);
  }
}

/** How long the order forms wait for the re-read below before falling back
 *  to the server's own message — the order button is held meanwhile. */
const PAYMENT_META_TIMEOUT_MS = 8000;

/**
 * The payment part of the storefront meta, re-read from the BROWSER after the
 * order API refused a payment method. The page's own copy came through the
 * SSR edge cache (60s, keyed by URL, not bumped by a settings save), so the
 * "refresh the page" the server advises can serve the same stale picker.
 *
 * The API marks this route `public, s-maxage=60, stale-while-revalidate=300`
 * for a CDN, and `cache: 'no-store'` only skips the BROWSER's cache. A shared
 * copy of the bare URL would be minutes old — and, having been filled by the
 * SSR worker (which sends no Origin), would carry no CORS header at all, so
 * this fetch would simply fail. Hence the one-off `fresh` query: a URL no
 * cache has seen (the API ignores the parameter). What it cannot skip is the
 * API's own 60s payload cache — the caller's refusal list covers that.
 *
 * Never throws: null means "could not find out" (network, throttle, timeout,
 * a payload without the field) and the caller keeps what it has.
 */
export async function refreshPaymentMeta(): Promise<Pick<
  StorefrontMeta,
  'payment_methods' | 'online_advance' | 'advance_payment' | 'manual_full'
> | null> {
  const abort = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = abort ? setTimeout(() => abort.abort(), PAYMENT_META_TIMEOUT_MS) : null;
  try {
    const res = await fetch(buildUrl('', { fresh: Date.now() }), {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: abort?.signal,
    });
    if (!res.ok) return null;
    const json = await res.json();
    const data = json?.data ?? json;
    if (!data || !Array.isArray(data.payment_methods)) return null;
    return {
      payment_methods: data.payment_methods,
      online_advance: data.online_advance ?? null,
      advance_payment: data.advance_payment ?? null,
      // Absent on an older API = not offered.
      manual_full: data.manual_full ?? null,
    };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ──────────────────────────────────────────────────────────────
// Abandoned Cart Recovery (POST /storefronts/{slug}/abandoned-carts)
// ──────────────────────────────────────────────────────────────

/**
 * Beacon the shopper's PARTIAL checkout so the shop can call them if they
 * leave without ordering. Fire-and-forget from lib/abandoned.ts — the caller
 * swallows errors. `keepalive` lets the page-leave flush outlive the
 * navigation (a plain fetch is cancelled by it); the body is tiny, far under
 * the 64KB keepalive cap. No Turnstile: there's no token at blur time — the
 * API relies on honeypot + throttle + a valid-phone gate instead.
 */
export async function captureAbandonedCart(input: AbandonedCartInput, keepalive = false): Promise<void> {
  const res = await fetch(buildUrl('/abandoned-carts'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
    cache: 'no-store',
    keepalive,
  });
  if (!res.ok) throw new Error(`abandoned_cart_${res.status}`);
}

// ──────────────────────────────────────────────────────────────
// Service-tenant inquiry form (POST /storefronts/{slug}/leads)
// ──────────────────────────────────────────────────────────────

export type CreateLeadInput = {
  customer_name: string;
  customer_phone: string;
  customer_email?: string;
  /** Which service the visitor is asking about (from the services block). */
  service?: string;
  message?: string;
  source_url?: string;
  /** Honeypot — leave empty; bots fill it. */
  company?: string;
  cf_turnstile_response?: string;
};

/**
 * Submit a website inquiry (service tenants). Same defensive parsing and
 * plain-language errors as submitOrder — shoppers never see status codes.
 */
export async function submitLead(input: CreateLeadInput): Promise<{ ok: boolean }> {
  const url = buildUrl('/leads');
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(input.cf_turnstile_response ? { 'cf-turnstile-response': input.cf_turnstile_response } : {}),
    },
    body: JSON.stringify(input),
    cache: 'no-store',
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    // Same envelope note as submitOrder: json.error is an object, never a string.
    const msg =
      json?.message ??
      json?.error?.message ??
      (typeof json?.error === 'string' ? json.error : undefined) ??
      'Sorry, your inquiry could not be sent. Please try again in a minute.';
    throw new Error(msg);
  }
  return { ok: true };
}

// ──────────────────────────────────────────────────────────────
// Storefront contact form (POST /storefronts/{slug}/contact)
// ──────────────────────────────────────────────────────────────

export type CreateContactInput = {
  customer_name: string;
  customer_phone: string;
  customer_email?: string;
  message: string;
  source_url?: string;
  /** Honeypot — leave empty; bots fill it. */
  company?: string;
  cf_turnstile_response?: string;
};

/**
 * Submit a storefront contact message (emails the shop owner). Same defensive
 * parsing + plain-language errors as submitOrder / submitLead.
 */
export async function submitContact(input: CreateContactInput): Promise<{ ok: boolean }> {
  const url = buildUrl('/contact');
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(input.cf_turnstile_response ? { 'cf-turnstile-response': input.cf_turnstile_response } : {}),
    },
    body: JSON.stringify(input),
    cache: 'no-store',
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const msg =
      json?.message ??
      json?.error?.message ??
      (typeof json?.error === 'string' ? json.error : undefined) ??
      'Sorry, your message could not be sent. Please try again in a minute.';
    throw new Error(msg);
  }
  return { ok: true };
}

// ──────────────────────────────────────────────────────────────
// Product reviews (POST /storefronts/{slug}/products/{productSlug}/reviews)
// ──────────────────────────────────────────────────────────────

/**
 * Submit a shopper's review of a product. Multipart, because the reviewer may
 * attach their own profile image (`avatar`) and up to 4 customer photos of the
 * product (`images[]`); the caller builds the FormData (`author_name`,
 * `customer_phone`, `rating`, `body`, optional `avatar` and `images[]`, the
 * `company` honeypot, `turnstile_token`). The Turnstile token also rides the
 * `cf-turnstile-response` header, like every other public form here. No
 * Content-Type header: the browser writes the multipart boundary itself.
 *
 * The review waits for the shop's approval: a 201's `data` is
 * `{ status: 'pending', avatar_skipped?: bool, photos_skipped?: int }`, never
 * a published review. The two counts say which uploads the shop did not keep
 * (the honeypot's fake 201 carries them too); an older API sends neither,
 * read as false / 0 (`readReviewReceipt`). Every refusal is thrown as an ApiError carrying
 * the status, the error code (`already_reviewed`, `reviews_disabled`,
 * `reviews_pending_full`, `turnstile_failed`, the 403 `buyers_only` when the
 * shop takes reviews only from buyers of the product … — a bare string or the
 * `{ error: { code } }` envelope, both read) and Laravel's 422 field errors,
 * so the form can say exactly what to fix. A network failure is the fetch's
 * own TypeError.
 */
export async function submitReview(
  productSlug: string,
  formData: FormData,
): Promise<{ ok: true; status: string; avatarSkipped: boolean; photosSkipped: number }> {
  const url = buildUrl(`/products/${encodeURIComponent(productSlug)}/reviews`);
  const token = formData.get('turnstile_token');
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      ...(typeof token === 'string' && token ? { 'cf-turnstile-response': token } : {}),
    },
    body: formData,
    cache: 'no-store',
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const code =
      typeof json?.error === 'string'
        ? json.error
        : typeof json?.error?.code === 'string'
          ? json.error.code
          : undefined;
    const msg =
      json?.error?.message ??
      json?.message ??
      code ??
      'Sorry, your review could not be sent. Please try again in a minute.';
    const fields =
      json?.errors && typeof json.errors === 'object' && !Array.isArray(json.errors)
        ? (json.errors as Record<string, string[]>)
        : undefined;
    throw new ApiError(String(msg), res.status, code, undefined, fields);
  }
  const receipt = readReviewReceipt(json);
  return { ok: true, status: receipt.status, avatarSkipped: receipt.avatarSkipped, photosSkipped: receipt.photosSkipped };
}

// ──────────────────────────────────────────────────────────────
// Customer accounts (Phase 1) — bearer-token auth, browser-only
// ──────────────────────────────────────────────────────────────

/**
 * Token is scoped to THIS tenant's slug so the same browser visiting two
 * Reply.BD storefronts (rare, but possible on a shared device) never leaks one
 * tenant's token to another. localStorage is per-origin already, but the slug
 * key is belt-and-suspenders and keeps the contract explicit.
 */
const TOKEN_KEY = `sf_token_${STOREFRONT_SLUG}`;

/**
 * SSR-safe: there's no `window`/`localStorage` during Astro build or on the
 * edge. Call it inside a try: with storage blocked, some browsers throw on
 * reading `window.localStorage` itself, and an order asks for the login too.
 */
function hasStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function getToken(): string | null {
  try {
    if (!hasStorage()) return null;
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string): void {
  try {
    if (!hasStorage()) return;
    window.localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // private-mode / quota — nothing we can do; the session just won't persist.
  }
}

export function clearToken(): void {
  try {
    if (!hasStorage()) return;
    window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

/** Thrown when an authed request comes back 401 — the caller redirects to /login. */
export class UnauthenticatedError extends Error {
  constructor(message = 'Your session has expired. Please log in again.') {
    super(message);
    this.name = 'UnauthenticatedError';
  }
}

/**
 * Authenticated browser fetch. Adds the bearer token, skips all caching (every
 * call is per-customer, live data), and parses defensively the same way as
 * submitOrder. On 401 it clears the stored token and throws
 * UnauthenticatedError so the caller can bounce to /login. Any other refusal
 * is an ApiError: its status tells "this account has no such order" (404)
 * from "the API is busy".
 */
async function authFetch<T>(
  path: string,
  options: { method?: string; body?: unknown; params?: Record<string, string | number | undefined> } = {},
): Promise<T> {
  const token = getToken();
  if (!token) throw new UnauthenticatedError('You are not logged in.');

  const url = buildUrl(path, options.params);
  const res = await fetch(url, {
    method: options.method ?? 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    cache: 'no-store',
  });

  if (res.status === 401) {
    clearToken();
    throw new UnauthenticatedError();
  }

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = json?.error?.message ?? json?.message ?? 'Something went wrong. Please try again.';
    throw new ApiError(
      String(msg),
      res.status,
      typeof json?.error?.code === 'string' ? json.error.code : undefined,
    );
  }
  // `unwrap: false` style handled by the caller — return the whole envelope so
  // list endpoints can read `meta` too.
  return json as T;
}

/**
 * Unwraps Laravel's `{ data, error }` envelope for the customer auth endpoints,
 * surfacing `error.code` on the thrown Error (so callers can branch on
 * 'registration_failed' / 'invalid_credentials' / 'password_required') and
 * applying the same defensive JSON parse as submitOrder.
 */
export class ApiError extends Error {
  code?: string;
  status: number;
  /** `error.retry_after` (seconds), when the API sent one. */
  retryAfter?: number;
  /** Laravel's 422 `errors` ({ field: [message, …] }), when the API sent them. */
  fields?: Record<string, string[]>;
  /** A 404's forward (`redirect: { to, status }`), when the API sent one. */
  redirect?: { to: string; status: number };
  /** 409 amount_changed: the amount to send now, when the API sent one. */
  amount?: number;
  constructor(message: string, status: number, code?: string, retryAfter?: number, fields?: Record<string, string[]>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.fields = fields;
  }
}

async function postAuth<T>(
  path: string,
  body: Record<string, unknown>,
  turnstileToken?: string,
): Promise<T> {
  const url = buildUrl(path);
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(turnstileToken ? { 'cf-turnstile-response': turnstileToken } : {}),
    },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const code: string | undefined = json?.error?.code;
    const msg =
      json?.error?.message ??
      json?.message ??
      // Laravel validation errors → first field message.
      (json?.errors ? Object.values(json.errors).flat()[0] : undefined) ??
      'Something went wrong. Please try again.';
    throw new ApiError(String(msg), res.status, code);
  }
  return (json?.data ?? json) as T;
}

export function registerCustomer(input: RegisterCustomerInput): Promise<CustomerAuthResponse> {
  return postAuth<CustomerAuthResponse>(
    '/customer/register',
    {
      name: input.name,
      phone: input.phone,
      email: input.email || undefined,
      password: input.password,
    },
    input.cf_turnstile_response,
  );
}

export function loginCustomer(input: LoginCustomerInput): Promise<CustomerAuthResponse> {
  return postAuth<CustomerAuthResponse>(
    '/customer/login',
    { identifier: input.identifier, password: input.password },
    input.cf_turnstile_response,
  );
}

/**
 * Step 1 of password reset: mail/SMS a 6-digit code to the account matching
 * `identifier`. The API always answers generically (anti-enumeration), so a
 * resolved promise means "request accepted", NOT "an account exists".
 */
export function forgotPassword(input: ForgotPasswordInput): Promise<{ ok: boolean; message: string }> {
  return postAuth<{ ok: boolean; message: string }>(
    '/customer/password/forgot',
    { channel: input.channel, identifier: input.identifier },
    input.cf_turnstile_response,
  );
}

/**
 * Step 2: verify the code + set the new password. On success the API returns a
 * fresh token + customer (auto-login), same shape as login. A bad/expired code
 * throws an ApiError('reset_failed').
 */
export function resetPassword(input: ResetPasswordInput): Promise<CustomerAuthResponse> {
  return postAuth<CustomerAuthResponse>(
    '/customer/password/reset',
    { identifier: input.identifier, code: input.code, password: input.password },
    input.cf_turnstile_response,
  );
}

/**
 * Log out: best-effort token revocation server-side, then always clear the
 * local token (so a network failure still logs the customer out of this
 * device). Never throws — logout should always "work" from the user's view.
 */
export async function logoutCustomer(): Promise<void> {
  const token = getToken();
  if (token) {
    try {
      await authFetch('/customer/logout', { method: 'POST', body: {} });
    } catch {
      // ignore — clearing the local token below is what matters.
    }
  }
  clearToken();
}

/**
 * For the account page only. Never fill an order form from it: nobody confirms
 * an account's e-mail, so it can be a stranger's (whoever registered the number
 * first), and the order mail, with name, address and items, would go to them.
 * Pinned by order-form-email.test.ts.
 */
export async function getAccount(): Promise<Customer> {
  const json = await authFetch<{ data: Customer }>('/customer/me');
  return json.data;
}

export async function getMyOrders(page?: number): Promise<Paginated<AccountOrderSummary>> {
  const json = await authFetch<Paginated<AccountOrderSummary>>('/customer/orders', {
    params: { page },
  });
  // The list envelope already carries { data, meta } — return as-is.
  return json;
}

export async function getMyOrder(orderNumber: string): Promise<OrderResponse> {
  const json = await authFetch<{ data: OrderResponse }>(
    `/customer/orders/${encodeURIComponent(orderNumber)}`,
  );
  return json.data;
}
