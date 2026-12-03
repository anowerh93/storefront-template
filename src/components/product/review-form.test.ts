// Run: npm test. Renders the real <ReviewForm> to HTML under plain Node:
// esbuild (already installed with Astro / Vite) compiles the .tsx island into
// one ESM file under node_modules/.cache, with npm packages left as imports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');

/** Compiles the island once; each render reuses the module. */
async function buildForm(): Promise<{ ReviewForm: (props: Record<string, unknown>) => unknown }> {
  const outDir = join(root, 'node_modules', '.cache', 'review-form-test');
  mkdirSync(outDir, { recursive: true });
  const outfile = join(outDir, `review-form-${process.pid}.mjs`);
  await build({
    entryPoints: [join(here, 'review-form.tsx')],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    jsx: 'automatic',
    define: { 'import.meta.env': '{}' },
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href);
}

const modP = buildForm();

async function render(extra: Record<string, unknown> = {}): Promise<string> {
  const mod = await modP;
  return renderToStaticMarkup(createElement(mod.ReviewForm as never, { productSlug: 'demo-shirt', siteKey: null, ...extra }));
}

const htmlP = render();
const buyersP = render({ buyersOnly: true });

const BUYERS_NOTE = 'Only customers who received this product can review it. Please use the phone number you ordered with.';

/** The visible text, tags dropped, whitespace collapsed. */
function text(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

test('the fields render in order: name, phone, rating, review, profile image, customer photos', async () => {
  const t = text(await htmlP);
  const order = ['Your name', 'Phone number', 'Your rating', 'Your review', 'Profile image (optional)', 'Customer photos (optional)'];
  let at = -1;
  for (const label of order) {
    const i = t.indexOf(label);
    assert.ok(i > at, `"${label}" should come after the field before it`);
    at = i;
  }
});

test('the phone stays required', async () => {
  const html = await htmlP;
  assert.match(text(html), /Phone number \*/);
  assert.match(html, /id="rv-phone"/);
});

test('both optional upload fields render with their hints', async () => {
  const html = await htmlP;
  const t = text(html);
  assert.ok(t.includes('Your own photo, shown next to your review.'));
  assert.ok(t.includes('Photos of the product you received. Up to 4 (JPG, PNG or WebP).'));
  assert.ok(t.includes('Choose image'));
  assert.ok(t.includes('Add photos'));
  assert.ok(t.includes('0/4'));
  assert.match(html, /id="rv-avatar-btn"/);
  assert.match(html, /id="rv-images-btn"/);
});

test('"Your photo" is gone everywhere', async () => {
  const html = await htmlP;
  assert.ok(!/your photo/i.test(html));
  assert.ok(!/Choose photo|Change photo/.test(html));
});

test('the customer-photos input takes several JPG / PNG / WebP files', async () => {
  const html = await htmlP;
  const inputs = html.match(/<input[^>]*type="file"[^>]*>/g) ?? [];
  assert.equal(inputs.length, 2);
  const multi = inputs.filter((i) => / multiple=""/.test(i));
  assert.equal(multi.length, 1, 'only the customer-photos input is multiple');
  for (const i of inputs) assert.match(i, /accept="image\/jpeg,image\/png,image\/webp"/);
});

test('by default there is no buyers-only note', async () => {
  const html = await htmlP;
  assert.ok(!html.includes('rv-buyers-note'));
  assert.ok(!text(html).includes(BUYERS_NOTE));
});

test('buyersOnly: the note shows, the phone points at it, and the uploads stay', async () => {
  const html = await buyersP;
  assert.match(html, /<p id="rv-buyers-note" class="text-xs text-slate-600">/);
  assert.ok(text(html).includes(BUYERS_NOTE));
  const phone = html.match(/<input[^>]*id="rv-phone"[^>]*>/)?.[0] ?? '';
  const describedBy = phone.match(/aria-describedby="([^"]*)"/)?.[1] ?? '';
  assert.ok(describedBy.split(' ').includes('rv-buyers-note'), describedBy);
  assert.ok(describedBy.split(' ').includes('rv-phone-hint'), describedBy);
  const inputs = html.match(/<input[^>]*type="file"[^>]*>/g) ?? [];
  assert.equal(inputs.length, 2);
});
