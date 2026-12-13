// Run: npm test (node:test + Node's built-in type stripping; no extra deps).
// Made-up wallet numbers and Transaction IDs only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  amountChangedText,
  asciiDigits,
  manualClaim,
  manualCheckPending,
  manualClaimError,
  TRX_USED_ADVICE,
  manualFullOffer,
  manualWallets,
  normalizeTrx,
} from './manual-full.ts';

const offer = { numbers: { bkash: '01X00-000001', rocket: '01X000000029' }, note: 'Send Money only' };

test('offered only when listed AND the key is an object with a number', () => {
  assert.deepEqual(manualFullOffer({ payment_methods: ['cod', 'manual_full'], manual_full: offer }), offer);
  // Older API: neither key.
  assert.equal(manualFullOffer({ payment_methods: ['cod', 'online'] }), null);
  assert.equal(manualFullOffer(null), null);
  assert.equal(manualFullOffer({} as never), null);
  // Listed, key missing / null.
  assert.equal(manualFullOffer({ payment_methods: ['manual_full'] }), null);
  assert.equal(manualFullOffer({ payment_methods: ['manual_full'], manual_full: null }), null);
  // Key present, not listed.
  assert.equal(manualFullOffer({ payment_methods: ['cod'], manual_full: offer }), null);
  // Listed, but nowhere to send the money.
  assert.equal(manualFullOffer({ payment_methods: ['manual_full'], manual_full: { numbers: {}, note: null } }), null);
  assert.equal(manualFullOffer({ payment_methods: ['manual_full'], manual_full: { numbers: { nagad: '  ' }, note: null } }), null);
});

test('a blank note is no note', () => {
  assert.equal(manualFullOffer({ payment_methods: ['manual_full'], manual_full: { ...offer, note: '  ' } })?.note, null);
});

test('wallet numbers are kept verbatim, in provider order', () => {
  assert.deepEqual(manualWallets(offer), [
    { key: 'bkash', label: 'bKash', number: '01X00-000001' },
    { key: 'rocket', label: 'Rocket', number: '01X000000029' },
  ]);
  assert.deepEqual(manualWallets({ numbers: { nagad: ' 01X 000 000 03 ' } }), [
    { key: 'nagad', label: 'Nagad', number: ' 01X 000 000 03 ' },
  ]);
  assert.deepEqual(manualWallets(null), []);
});

test('Transaction ID: trim, Bengali digits to ASCII, upper case — nothing else', () => {
  assert.equal(normalizeTrx('  ab১২৩cd৯ '), 'AB123CD9');
  assert.equal(normalizeTrx('x-y z'), 'X-Y Z');
  assert.equal(normalizeTrx(undefined), '');
  assert.equal(asciiDigits('০১২৩৪৫৬৭৮৯'), '0123456789');
});

test('claim: one of the two is enough; a short last-4 holds the button', () => {
  assert.deepEqual(manualClaim({ trx: '', last4: '' }), { ready: false, last4Short: false });
  assert.deepEqual(manualClaim({ trx: ' 9zz0000aa ', last4: '' }), { ready: true, last4Short: false, payment_trx_id: '9ZZ0000AA' });
  assert.deepEqual(manualClaim({ trx: '', last4: '৪৬৭১' }), { ready: true, last4Short: false, advance_sender_last4: '4671' });
  assert.deepEqual(manualClaim({ trx: '', last4: '12' }), { ready: false, last4Short: true });
  assert.deepEqual(manualClaim({ trx: 'ABC', last4: '12' }), { ready: false, last4Short: true, payment_trx_id: 'ABC' });
  assert.deepEqual(manualClaim({ trx: 'ABC', last4: '01X00-000001' }), {
    ready: true,
    last4Short: false,
    payment_trx_id: 'ABC',
    advance_sender_last4: '01X00-000001',
  });
});

test('claim errors map to their field; anything else is not a claim error', () => {
  assert.equal(manualClaimError('payment_trx_used')?.field, 'trx');
  assert.equal(manualClaimError('invalid_payment_trx')?.field, 'trx');
  assert.equal(manualClaimError('invalid_advance_last4')?.field, 'last4');
  assert.equal(manualClaimError('payment_claim_required')?.field, 'claim');
  assert.equal(manualClaimError('amount_changed'), null);
  assert.equal(manualClaimError('toString'), null);
  assert.equal(manualClaimError(undefined), null);
});

test('payment_trx_used shows the API\'s own words, and never sends the shopper to the last 4 digits', () => {
  // The customer's own earlier order holds the ID (myapp #524): a new cart needs a new payment.
  const own = manualClaimError('payment_trx_used', 'This Transaction ID is already on your earlier order.');
  assert.deepEqual(own, {
    field: 'trx',
    text: `This Transaction ID is already on your earlier order. ${TRX_USED_ADVICE}`,
  });
  // Another order's ID: its own wording.
  assert.equal(
    manualClaimError('payment_trx_used', 'This Transaction ID was already used for an order.')?.text,
    `This Transaction ID was already used for an order. ${TRX_USED_ADVICE}`,
  );
  // No usable message (an older backend, the generic fallback, junk): the fixed text.
  const fixed = manualClaimError('payment_trx_used')?.text;
  for (const said of [undefined, null, '', '   ', 'Sorry, your order could not be placed. Please try again in a minute.', 'Transaction ID '.repeat(20)]) {
    assert.equal(manualClaimError('payment_trx_used', said)?.text, fixed);
  }
  assert.ok(!/last 4/i.test(fixed ?? ''), 'the fixed text no longer points to the last-4 field');
  assert.ok(!/last 4/i.test(own?.text ?? ''));
  // Other codes ignore the message: their wording stays ours.
  assert.equal(manualClaimError('invalid_payment_trx', 'Anything about the Transaction ID')?.text, manualClaimError('invalid_payment_trx')?.text);
});

test('amount changed: never asks to pay again', () => {
  const t = amountChangedText({ now: 'Tk 1,250', sent: 'Tk 1,200' });
  assert.match(t, /now Tk 1,250/);
  assert.match(t, /If you already sent Tk 1,200, you can still place the order/);
  assert.doesNotMatch(t, /pay again|send again/i);
  assert.match(amountChangedText({ now: null, sent: 'Tk 1,200' }), /has changed/);
});

test('thank-you note: only while the wallet money falls short of the total', () => {
  const o = (method: string | null, paid: number | undefined, total = 1260) =>
    ({ payment_method: method, advance_paid_amount: paid, total }) as never;
  assert.equal(manualCheckPending(o('manual_full', 0), true), true);
  // The SMS matched in the same request: create said false (no flag), lookup shows the money.
  assert.equal(manualCheckPending(o('manual_full', 1260), false), false);
  assert.equal(manualCheckPending(o('manual_full', 1260), true), false);
  // No flag (reload / lost query), still short: the note stays.
  assert.equal(manualCheckPending(o('manual_full', 0), false), true);
  assert.equal(manualCheckPending(o('manual_full', undefined), false), true);
  // Other methods: only the explicit flag.
  assert.equal(manualCheckPending(o('cod', 0), false), false);
  assert.equal(manualCheckPending(o('cod', 0), true), true);
});
