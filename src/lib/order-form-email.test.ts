// Run: npm test (node:test + Node's built-in type stripping; no extra deps).
//
// An order mail goes to the e-mail typed at the checkout. An account's e-mail
// is confirmed by nobody: it can be a stranger's, left on an account its number's
// owner took back by SMS. So no order form is ever filled from the account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('..', import.meta.url));
const files = (readdirSync(src, { recursive: true }) as string[])
  .map((f) => f.replaceAll('\\', '/'))
  .filter((f) => /\.(ts|tsx|astro)$/.test(f) && !f.endsWith('.test.ts'));
const read = (f: string) => readFileSync(`${src}/${f}`, 'utf8');

test("only the account page asks for the account's details", () => {
  assert.deepEqual(files.filter((f) => /['"`]\/customer\/me\b/.test(read(f))).sort(), ['lib/api.ts']);
  assert.deepEqual(files.filter((f) => /\bgetAccount\b/.test(read(f))).sort(), ['lib/api.ts', 'views/account.tsx']);
});

test('the order forms start with no e-mail and nothing writes one into them', () => {
  for (const f of ['views/checkout.tsx', 'views/funnel.tsx']) {
    const code = read(f);
    const starts = [...code.matchAll(/defaultValues:\s*\{([^}]*)\}/g)].map((m) => m[1]);
    assert.equal(starts.length, 1, `${f}: one form, its starting values written out`);
    assert.doesNotMatch(starts[0], /email|\.\.\./, f);
    assert.doesNotMatch(code, /setValue\(\s*['"`]customer_email/, f);
    assert.doesNotMatch(code, /form\.reset\(/, f);
  }
});
