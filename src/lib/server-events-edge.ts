/**
 * What this site's worker does with the shopping steps a page hands it
 * (POST /api/e, src/pages/api/e.ts): checks that they come from this site,
 * adds what only it knows (the visitor's address and browser, this host, the
 * time), signs the lot with the shop's key and passes it on to the API
 * (StorefrontEventController in myapp). The Meta token never comes near it.
 *
 * Runs in the worker only: never import it from a view.
 */

/** A page's own batch is a few hundred bytes; the API refuses past 16 KB. */
export const MAX_BODY = 12_000;
export const TIMEOUT_MS = 3000;

const text = (value: string | null, max: number) => (value ?? '').slice(0, max);

/** The signed body for the API, or null when this is no batch of our own page. */
export async function handoff(
  request: Request,
  key: string | undefined,
  now: number,
): Promise<{ body: string; signature: string } | null> {
  if (!key) return null;
  const url = new URL(request.url);
  let from = '';
  try {
    from = new URL(request.headers.get('origin') ?? '').host;
  } catch {
    /* no origin, or "null" */
  }
  if (from !== url.host || Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return null;

  const raw = await request.text();
  if (raw === '' || raw.length > MAX_BODY) return null;
  let said: unknown;
  try {
    said = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof said !== 'object' || said === null || !Array.isArray((said as { events?: unknown }).events)) return null;

  const { vid, fbp, fbc, events } = said as Record<string, unknown>;
  const body = JSON.stringify({
    vid,
    fbp,
    fbc,
    events,
    ts: Math.floor(now / 1000),
    ip: text(request.headers.get('cf-connecting-ip'), 45),
    ua: text(request.headers.get('user-agent'), 500),
    host: url.hostname,
  });

  return { body, signature: await sign(body, key) };
}

export async function sign(body: string, key: string): Promise<string> {
  const bytes = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', bytes.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, bytes.encode(body)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
}
