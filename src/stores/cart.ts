import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { persist, createJSONStorage, type StateStorage } from 'zustand/middleware';
import { STOREFRONT_SLUG } from '../lib/api';
import type { FreeDelivery } from '../lib/free-delivery';
import { hasPriceTable, priceCart, type QuantityPricing } from '../lib/quantity-pricing';

/**
 * Client-side multi-product cart (Phase 2).
 *
 * One order can contain many products, so the storefront keeps a cart in
 * localStorage and submits it as items[] at checkout. The store holds
 * DENORMALIZED line data (name, image, price, variant label) so the cart page
 * and the checkout Order Summary render without re-fetching products — the
 * server still re-prices and re-checks stock per line at submit, so a stale
 * client price/stock can never ship the wrong total or oversell.
 *
 * Slug-scoped like the auth token (`sf_cart_${slug}`) so two Reply.BD
 * storefronts on a shared device never cross-contaminate carts. SSR-safe:
 * there is no localStorage during Astro build or on the Cloudflare edge, so we
 * skip hydration on the server and rehydrate after mount (useCartHydrated) —
 * the same deferral the header uses for the auth token, which avoids a React
 * hydration mismatch between the static HTML (empty cart) and the client.
 */
export type CartLine = {
  product_id: number;
  slug: string;
  name: string;
  image_url: string | null;
  /** Positional variant identity (matches the API's variant_index); null = no variant. */
  variant_index: number | null;
  /** The shopper's specific choice WITHIN the row (size sub-picker for
   *  "M, L, XL" rows) — part of the line identity: two sizes of one row are
   *  different physical items. null/undefined = no choice (legacy lines from
   *  a persisted cart predating this field rehydrate as undefined). */
  variant_choice?: { size: string } | null;
  variant_label: string | null;
  unit_price: number;
  quantity: number;
  /** null = unlimited stock; a number caps the quantity. */
  max_stock: number | null;
  currency: string;
  /** The line's free delivery when it was added ('all' / 'inside_city'): its
   *  variant's, else its product's. The checkout does NOT price from it: it
   *  re-reads every line's value
   *  (getFreeDelivery), since the shop may have changed it since. The server
   *  decides the order's total either way (lib/free-delivery). */
  free_delivery?: FreeDelivery;
  /** Price by quantity: the product's table when the line was added (or when
   *  any line of the same product was added since — see withProductTable).
   *  With a price table, `unit_price` is the product's own price (variant
   *  prices are ignored) and the product's lines are priced together (lib/
   *  quantity-pricing priceCart); with a minimum only, the lines keep their
   *  own prices and only their pieces are counted against it. Absent = none,
   *  priced as before. The order's totals come from the server either way. */
  quantity_pricing?: QuantityPricing | null;
};

/** Everything needed to add a line except its quantity. */
export type AddCartInput = Omit<CartLine, 'quantity'>;

interface CartState {
  items: CartLine[];
  /** Add a line, or bump an existing (product_id, variant_index, choice) line's quantity. */
  addToCart: (line: AddCartInput, qty?: number) => void;
  removeFromCart: (productId: number, variantIndex: number | null, choice?: CartLine['variant_choice']) => void;
  setQty: (productId: number, variantIndex: number | null, qty: number, choice?: CartLine['variant_choice']) => void;
  clear: () => void;
}

/** The API caps a single product line at 20 units (StorefrontOrderController).
 *  Mirror it client-side so a stepper never builds a line the server rejects. */
export const MAX_LINE_QTY = 20;

/** Effective per-line ceiling: the lesser of tracked stock and MAX_LINE_QTY
 *  (null/0 stock = unlimited, so just the cap). Shared by every qty stepper. */
export const lineCeiling = (maxStock: number | null): number =>
  maxStock != null && maxStock > 0 ? Math.min(maxStock, MAX_LINE_QTY) : MAX_LINE_QTY;

/** Normalized identity of a line's size choice ('' = no choice). */
export const choiceKey = (c: CartLine['variant_choice']): string =>
  c?.size?.trim().toLowerCase() ?? '';

/** A cart line is identified by (product_id, variant_index, size choice). */
const sameLine = (
  l: CartLine,
  productId: number,
  variantIndex: number | null,
  choice: CartLine['variant_choice'],
): boolean =>
  l.product_id === productId &&
  (l.variant_index ?? null) === (variantIndex ?? null) &&
  choiceKey(l.variant_choice) === choiceKey(choice);

/**
 * A product's table is the product's, not the line's: adding a line brings
 * every line of that product to the table it carries now (and to its base
 * price), so the cart never prices one product by two tables. A product that
 * had no table and still has none is left exactly as it was.
 */
function withProductTable(items: CartLine[], line: AddCartInput): CartLine[] {
  const qp = line.quantity_pricing ?? null;
  const touched = qp !== null || items.some((l) => l.product_id === line.product_id && l.quantity_pricing);
  if (!touched) return items;
  return items.map((l) => {
    if (l.product_id !== line.product_id) return l;
    const { quantity_pricing: _old, ...rest } = l;
    if (!qp) return rest;
    // A price table prices every line from the product's own price; a minimum
    // alone leaves each line's own (variant) price as it is.
    return hasPriceTable(qp) ? { ...rest, unit_price: line.unit_price, quantity_pricing: qp } : { ...rest, quantity_pricing: qp };
  });
}

/** Clamp to >= 1 and <= the per-line ceiling (stock and the 20-unit cap). */
const clampQty = (qty: number, max: number | null): number =>
  Math.min(Math.max(1, Math.floor(qty)), lineCeiling(max));

// SSR-safe storage: no window/localStorage during build or on the edge.
const noopStorage: StateStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
// Blocked storage: some browsers throw on reading `window.localStorage` itself,
// some have none, and a full one throws on writing. Left to throw, `persist`
// sets no store up at all and every page with the header went blank, or "Add to
// cart" did nothing; now the cart lasts for the page.
const quiet = <T>(run: () => T, otherwise: T): T => {
  try {
    return run();
  } catch {
    return otherwise;
  }
};
const storage = createJSONStorage<{ items: CartLine[] }>(() => {
  const local = quiet(() => (typeof window === 'undefined' ? null : window.localStorage), null);
  if (!local) return noopStorage;
  return {
    getItem: (name) => quiet(() => local.getItem(name), null),
    setItem: (name, value) => quiet(() => local.setItem(name, value), undefined),
    removeItem: (name) => quiet(() => local.removeItem(name), undefined),
  };
});

export const useCart = create<CartState>()(
  persist(
    (set) => ({
      items: [],

      addToCart: (line, qty = 1) =>
        set((state) => {
          const exists = state.items.some((l) => sameLine(l, line.product_id, line.variant_index, line.variant_choice));
          if (exists) {
            return {
              items: withProductTable(
                state.items.map((l) =>
                  sameLine(l, line.product_id, line.variant_index, line.variant_choice)
                    ? { ...l, ...line, quantity: clampQty(l.quantity + qty, line.max_stock) }
                    : l,
                ),
                line,
              ),
            };
          }
          return { items: withProductTable([...state.items, { ...line, quantity: clampQty(qty, line.max_stock) }], line) };
        }),

      removeFromCart: (productId, variantIndex, choice = null) =>
        set((state) => ({
          items: state.items.filter((l) => !sameLine(l, productId, variantIndex, choice)),
        })),

      setQty: (productId, variantIndex, qty, choice = null) =>
        set((state) => ({
          items: state.items.map((l) =>
            sameLine(l, productId, variantIndex, choice) ? { ...l, quantity: clampQty(qty, l.max_stock) } : l,
          ),
        })),

      clear: () => set({ items: [] }),
    }),
    {
      name: `sf_cart_${STOREFRONT_SLUG}`,
      storage,
      // Don't read localStorage during SSR/first render — rehydrate after mount.
      skipHydration: true,
    },
  ),
);

/** Total units in the cart. */
export const cartCount = (items: CartLine[]): number =>
  items.reduce((n, l) => n + l.quantity, 0);

/** Sum of line subtotals (display only — the server is the source of truth).
 *  A product with a price table is priced on all its pieces together
 *  (lib/quantity-pricing); every other line is unit price × quantity. */
export const cartSubtotal = (items: CartLine[]): number => priceCart(items).subtotal;

/**
 * Rehydrate the persisted cart once we're on the client, and report when it's
 * done. Cart-aware islands gate their first meaningful render on this so the
 * static (empty-cart) HTML and the hydrated client agree — no flash, no
 * hydration error. Safe to call from multiple islands; rehydrate() is idempotent.
 */
export function useCartHydrated(): boolean {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    const unsub = useCart.persist.onFinishHydration(() => setHydrated(true));
    void useCart.persist.rehydrate();
    if (useCart.persist.hasHydrated()) setHydrated(true);
    return unsub;
  }, []);
  return hydrated;
}
