/**
 * A shop whose own domain opens its landing pages only, while its website
 * stays at {slug}.shop.reply.bd (the app's App\Support\ShopAddress).
 *
 * The API's meta then carries `landing`: { url, front }. `url` is the domain,
 * `front` the landing page that "/" and every website page on the domain
 * leads to. `public_url` is the subdomain, so the domain is a mirror for
 * search engines (lib/mirror.ts) and never indexed. A landing-pages-only shop
 * that picked a page for "/" has `front` alone. No `landing` = nothing here
 * changes anything.
 *
 * The worker the app wraps around the build knows hosts and paths only
 * (App\Services\LandingDomainWorker). It asks /api/front for the page.
 *
 * Every forward here is a 302 with no-store: a browser keeps a 301 for good,
 * and the shop may change its mind.
 */
import type { StorefrontMeta } from './types';
import { isLocalForward } from './funnel-forward.ts';
import { withTimeout } from './catch-all.ts';

type Meta = Pick<StorefrontMeta, 'public_url' | 'landing'> | null | undefined;

/**
 * On a link from the domain to the website. A browser may still hold the old
 * permanent forward subdomain → domain: it then comes back to the domain with
 * this in the query, and the worker lets the website open there instead of
 * sending it round again.
 */
export const SITE_FLAG = 'site=1';

/** How long /api/front waits for the shop's data before the visitor goes to the website. */
export const FRONT_TIMEOUT_MS = 2000;

const hostOf = (url: string | null | undefined): string => {
  try {
    return new URL(url ?? '').hostname.toLowerCase();
  } catch {
    return '';
  }
};

/** This request came to the domain that opens landing pages only. */
export function onLandingDomain(hostname: string, meta: Meta): boolean {
  const domain = hostOf(meta?.landing?.url);
  return domain !== '' && hostname.toLowerCase() === domain;
}

/** The front page's address with the visitor's query (utm, fbclid), or null without one. */
export function frontPath(meta: Meta, search: string): string | null {
  const front = meta?.landing?.front;
  return typeof front === 'string' && /^[a-z0-9-]+$/i.test(front) ? '/' + front + search : null;
}

/**
 * A website page's address, for a link from the domain. `path` may be a
 * stored forward's: it is set as the website's own path, never joined to it as
 * a URL ("//other.example/x" must not lead away from the shop).
 */
export function websiteHref(publicUrl: string | null | undefined, path: string, query = ''): string | null {
  let url: URL;
  try {
    url = new URL(publicUrl ?? '');
  } catch {
    return null;
  }
  const [beforeHash, ...hash] = path.split('#');
  const [pathname, ...ownQuery] = beforeHash.split('?');
  const parts = [ownQuery.join('?'), query.replace(/^\?/, '')].filter(Boolean);
  if (!parts.join('&').split('&').includes(SITE_FLAG)) parts.push(SITE_FLAG);
  url.pathname = pathname;
  url.search = parts.join('&');
  url.hash = hash.join('#');
  return url.href;
}

/** What a view needs to link to the website from a page on the domain. */
export type Website = { url: string; query: string };

/**
 * Null on every other address: links then stay relative, as they always were.
 * Worked out in the .astro page and passed to the view, so the server and the
 * browser draw the same link. `search` = what such a link takes along; the
 * order page passes nothing (its own query holds the buyer's phone digits).
 */
export function websiteFor(hostname: string, meta: Meta, search = ''): Website | null {
  return meta?.public_url && onLandingDomain(hostname, meta) ? { url: meta.public_url, query: search } : null;
}

/** A website page's link: on the website from the domain, else the path itself. */
export function siteHref(website: Website | null | undefined, path: string): string {
  return (website && websiteHref(website.url, path, website.query)) || path;
}

/** The query without the shop's preview signature, which is for that one page. */
export function withoutPreview(search: string): string {
  const query = new URLSearchParams(search);
  if (!query.has('preview')) return search;
  query.delete('preview');
  return query.size > 0 ? '?' + query.toString() : '';
}

/**
 * og:url's origin: the domain for a page opened on it, else null (the
 * website's). A website page that opens there because of SITE_FLAG keeps the
 * website's: on the domain its address leads to the front page.
 */
export function domainOrigin(url: URL, meta: Meta): string | null {
  if (!onLandingDomain(url.hostname, meta) || url.search.slice(1).split('&').includes(SITE_FLAG)) return null;
  return (meta?.landing?.url ?? '').replace(/\/+$/, '');
}

/** A 302 no browser or cache keeps. */
export function forwardOnce(to: string): Response {
  return new Response(null, { status: 302, headers: { Location: to, 'Cache-Control': 'no-store' } });
}

/**
 * Where /{slug} goes on the domain when it opened no landing page; null = as
 * on every other address.
 *  - A stored forward to a website page (/products/x) goes to the website.
 *    One to another one-word link stays on the domain.
 *  - A word the API knows no landing page for (`missing`: its own 404, never a
 *    failed read) goes to the front page, but never to itself: the shop's data
 *    is kept for a minute, so a front page just unpublished is still named.
 *    A word with a dot (/ads.txt) is a file somebody looks for.
 */
export function slugMiss(o: {
  hostname: string;
  search: string;
  slug: string;
  meta: Meta;
  forward?: string;
  missing: boolean;
}): string | null {
  if (!onLandingDomain(o.hostname, o.meta)) return null;
  if (isLocalForward(o.forward, o.slug)) {
    const words = o.forward.split(/[?#]/)[0].split('/').filter(Boolean);
    return words.length > 1 ? websiteHref(o.meta?.public_url, o.forward, o.search) : null;
  }
  if (!o.missing || o.slug.includes('.') || o.meta?.landing?.front === o.slug) return null;
  return frontPath(o.meta, o.search);
}

/** GET /api/front: the front page of the domain, or 404 (the worker then opens the website). */
export async function frontAnswer(
  url: URL,
  load: () => Promise<Meta>,
  timeoutMs: number = FRONT_TIMEOUT_MS,
): Promise<Response> {
  const meta = await withTimeout(load(), timeoutMs).catch(() => null);
  const to = onLandingDomain(url.hostname, meta) ? frontPath(meta, url.search) : null;
  return to
    ? forwardOnce(to)
    : new Response('Not found\n', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store' },
      });
}
