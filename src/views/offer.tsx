/**
 * A private offer link's page (src/pages/offer/[token].astro): the product at
 * the shop's offer price, the ordinary price struck through, and the funnel's
 * own order form carrying the token (see src/lib/offer.ts).
 *
 * One product, one order: the form orders this product alone, so an offer line
 * and an ordinary line never share an order (the API refuses one that tries:
 * offer_cart_mixed). The site's cart is not touched.
 *
 * Never the ordinary product: a link that is unknown, off, not started, ended,
 * used up, or no longer priced renders OfferEnded, nothing else.
 */
import { useEffect } from 'react';
import type { StorefrontMeta } from '../lib/types';
import { formatBDT, discountPct } from '../lib/format';
import { pixel } from '../lib/pixel';
import { FUNNELS_ONLY } from '../lib/funnels-only';
import { bnDigits, offerAsFunnelProduct, offerEndsLabel, type OfferData } from '../lib/offer';
import { OrderForm } from './funnel';

/**
 * Every fixed line of the offer page, in Bangla (the owner's call). What the
 * shop typed — the product's name and description — is shown as written.
 */
export const OFFER_COPY = {
  badge: 'বিশেষ অফার',
  pctOff: '% ছাড়',
  from: 'থেকে',
  ends: 'অফার শেষ হবে',
  listedOnly: 'এই অফারটি শুধু যাঁদের পাঠানো হয়েছে তাঁদের জন্য। যে মোবাইল নম্বরে অফারটি পেয়েছেন, সেই নম্বর দিয়ে অর্ডার করুন।',
  heading: 'অফার মূল্যে এখনই অর্ডার করুন',
  button: 'অর্ডার কনফার্ম করুন',
  endedTitle: 'অফারটি শেষ হয়েছে',
  endedBody: 'এই অফারটি এখন আর পাওয়া যাচ্ছে না।',
  endedHome: 'শপে যান',
} as const;

export function OfferPage({
  offer,
  token,
  meta,
  visitorCountry = null,
}: {
  offer: OfferData | null;
  token: string;
  meta: StorefrontMeta | null;
  visitorCountry?: string | null;
}) {
  const product = offer ? offerAsFunnelProduct(offer) : null;

  useEffect(() => {
    if (product) {
      pixel.viewContent({ id: product.id, name: product.name, price: product.price, currency: product.currency });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product?.id]);

  if (!offer || !product || !meta) return <OfferEnded />;

  const currency = product.currency;
  const regular = product.compare_at_price;
  const pct = discountPct(product.price, regular);
  const ends = offerEndsLabel(offer.ends_at);
  const fromPrice = product.variants.length > 1 && product.variants.some((v) => v.price !== product.price);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:py-12">
      <div className="grid gap-6 sm:grid-cols-2 sm:items-start">
        {product.image_url && (
          <img
            src={product.image_url}
            alt={product.name}
            className="aspect-square w-full rounded-2xl bg-slate-100 object-cover"
            loading="eager"
            decoding="async"
          />
        )}
        <div className="min-w-0">
          <span className="inline-block rounded-full bg-rose-100 px-3 py-1 text-xs font-semibold text-rose-700">
            {OFFER_COPY.badge}
            {pct ? ` · ${bnDigits(pct)}${OFFER_COPY.pctOff}` : ''}
          </span>
          <h1 className="mt-3 text-2xl font-bold text-slate-900 sm:text-3xl">{product.name}</h1>
          <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-3xl font-extrabold text-brand-600" data-offer-price>
              {formatBDT(product.price, { currency })}
              {fromPrice ? ` ${OFFER_COPY.from}` : ''}
            </span>
            {regular && (
              <s className="text-lg text-slate-400" data-regular-price>
                {formatBDT(regular, { currency })}
              </s>
            )}
          </div>
          {ends && (
            <p className="mt-2 text-sm text-slate-600">
              {OFFER_COPY.ends} {ends}
            </p>
          )}
          {offer.only_listed_phones && (
            <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">{OFFER_COPY.listedOnly}</p>
          )}
        </div>
      </div>

      {offer.product.description_html && (
        <div
          className="prose prose-sm mt-8 max-w-none text-slate-600 prose-headings:text-slate-900 prose-a:text-brand-600"
          dangerouslySetInnerHTML={{ __html: offer.product.description_html }}
        />
      )}

      <div className="mt-8">
        <OrderForm
          config={{ visible: true, heading: OFFER_COPY.heading, button_label: OFFER_COPY.button }}
          product={product}
          meta={meta}
          btn={{ bg: '', text: '' }}
          visitorCountry={visitorCountry}
          offerToken={token}
        />
      </div>
    </main>
  );
}

export function OfferEnded() {
  return (
    <main className="mx-auto max-w-md px-4 py-24 text-center">
      <h1 className="text-2xl font-bold text-slate-900">{OFFER_COPY.endedTitle}</h1>
      <p className="mt-2 text-slate-600">{OFFER_COPY.endedBody}</p>
      {!FUNNELS_ONLY && (
        <a href="/" className="mt-6 inline-block rounded-xl bg-brand-600 px-6 py-3 font-semibold text-white">
          {OFFER_COPY.endedHome}
        </a>
      )}
    </main>
  );
}
