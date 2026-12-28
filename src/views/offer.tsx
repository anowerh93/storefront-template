/**
 * A private offer link's page (src/pages/offer/[token].astro): the product at
 * the shop's offer price, the ordinary price struck through, and the funnel's
 * own order form carrying the token (see src/lib/offer.ts).
 *
 * One product, one order: the form orders this product alone, so an offer line
 * and an ordinary line never share an order (the API refuses one that tries:
 * offer_cart_mixed). The site's cart is not touched.
 *
 * The shop may choose one of its landing pages as the link's design (offer.design,
 * src/lib/offer.ts offerDesign): those blocks are drawn at the offer's prices,
 * under a strip that always says when the offer ends and whether only listed
 * numbers can order. No design, or one this build cannot read = the simple
 * page below, which alone carries the shop's own text (offer.page_text).
 *
 * Never the ordinary product: a link that is unknown, off, not started, ended,
 * used up, or no longer priced renders OfferEnded, nothing else.
 */
import { useEffect } from 'react';
import type { StorefrontMeta } from '../lib/types';
import { formatBDT, discountPct } from '../lib/format';
import { pixel } from '../lib/pixel';
import { siteHref, type Website } from '../lib/landing-domain';
import { FUNNELS_ONLY } from '../lib/funnels-only';
import { OFFER_COPY, bnDigits, offerAsFunnelProduct, offerDesign, offerEndsLabel, offerPageText, offerPriceIsFrom, type OfferData } from '../lib/offer';
import { FunnelBlocks, OrderForm } from './funnel';

export function OfferPage({
  offer,
  token,
  meta,
  visitorCountry = null,
  serverNow,
  website,
}: {
  offer: OfferData | null;
  token: string;
  meta: StorefrontMeta | null;
  visitorCountry?: string | null;
  /** The server's clock when the page was made (ms). */
  serverNow: number;
  /** Set on a domain that opens landing pages only: where its website is. */
  website?: Website | null;
}) {
  const product = offer ? offerAsFunnelProduct(offer) : null;

  useEffect(() => {
    if (product) {
      pixel.viewContent({ id: product.id, name: product.name, price: product.price, currency: product.currency, offer: token });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product?.id]);

  if (!offer || !product || !meta) return <OfferEnded website={website} />;

  const currency = product.currency;
  const regular = product.compare_at_price;
  const pct = discountPct(product.price, regular);
  const ends = offerEndsLabel(offer.ends_at);
  const fromPrice = offerPriceIsFrom(product);
  const preview = !!offer.preview;
  const design = offerDesign(offer);
  const text = offerPageText(offer);

  if (design) {
    return (
      <>
        {offer.preview && <PreviewBar state={offer.preview.state} />}
        <aside aria-label={OFFER_COPY.badge} className={`border-b border-rose-100 bg-rose-50 px-4 py-3 text-center${design.font === 'bengali' ? ' funnel-font-bn' : ''}`} data-offer-strip>
          <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm font-semibold text-rose-700">
            <span>
              {OFFER_COPY.badge}
              {pct ? ` · ${bnDigits(pct)}${OFFER_COPY.pctOff}` : ''}
            </span>
            {ends && <span className="font-medium text-slate-700">{OFFER_COPY.ends} {ends}</span>}
          </p>
          {offer.only_listed_phones && (
            <p className="mx-auto mt-1 max-w-2xl text-sm text-amber-800">{OFFER_COPY.listedOnly}</p>
          )}
        </aside>
        <FunnelBlocks
          config={design}
          product={product}
          relatedProducts={[]}
          meta={meta}
          visitorCountry={visitorCountry}
          offer={{ token, endsAt: offer.ends_at, serverNow, preview }}
        />
      </>
    );
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:py-12">
      {offer.preview && (
        <div className="mb-6 overflow-hidden rounded-xl">
          <PreviewBar state={offer.preview.state} />
        </div>
      )}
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
          {text && (
            <p className="mt-2 whitespace-pre-line text-slate-700 [overflow-wrap:anywhere]" data-offer-text>{text}</p>
          )}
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
          preview={preview}
        />
      </div>
    </main>
  );
}

/**
 * The shop's own look at the page (`?preview=`), in the dashboard's language.
 * The address is good for half an hour and nobody can order on it: the bar
 * says which one to send, should the shop copy it from the browser.
 */
function PreviewBar({ state }: { state: string }) {
  return (
    <aside aria-label="Preview" className="bg-slate-900 px-4 py-2 text-center text-sm text-white" data-offer-preview={state}>
      <strong>Preview.</strong>{' '}
      {state === 'off' && 'This link is off: turn it on before you send it. '}
      {state === 'scheduled' && 'This link has not started yet. '}
      Do not send this address: use “Copy link” on the product&apos;s page.
    </aside>
  );
}

export function OfferEnded({ website }: { website?: Website | null }) {
  return (
    <main className="mx-auto max-w-md px-4 py-24 text-center">
      <h1 className="text-2xl font-bold text-slate-900">{OFFER_COPY.endedTitle}</h1>
      <p className="mt-2 text-slate-600">{OFFER_COPY.endedBody}</p>
      {!FUNNELS_ONLY && (
        <a href={siteHref(website, '/')} className="mt-6 inline-block rounded-xl bg-brand-600 px-6 py-3 font-semibold text-white">
          {OFFER_COPY.endedHome}
        </a>
      )}
    </main>
  );
}
