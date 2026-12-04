// Run: npm test (node:test + Node's built-in type stripping; no extra deps).
// Made-up files only: File / FormData are Node's own globals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AVATAR_STEPS,
  IMAGES_FIELD,
  PHOTO_MAX_BYTES,
  PHOTO_MSG,
  PHOTO_STEPS,
  PHOTOS_MAX,
  RESIZE_LONG_SIDE,
  RESIZE_QUALITY,
  UPLOAD_TARGET_BYTES,
  appendPhotos,
  encodeUnder,
  fieldForKey,
  jpegName,
  photoProblem,
  pickPhotos,
  preparePhoto,
  readReviewReceipt,
  reviewFieldErrors,
  skippedNote,
  type ResizeStep,
} from './review-photos.ts';

const MB = 1024 * 1024;

function file(name: string, type: string, size = 1000): File {
  const f = new File([new Uint8Array(1)], name, { type });
  // A real multi-MB buffer is not needed: the checks only read `size`.
  Object.defineProperty(f, 'size', { value: size });
  return f;
}

const jpg = (n: number, size = 1000) => file(`p${n}.jpg`, 'image/jpeg', size);

// ── type and size checks (same rules as the profile image) ──

test('photoProblem: JPG / PNG / WebP up to 4 MB pass', () => {
  assert.equal(photoProblem(file('a.jpg', 'image/jpeg', PHOTO_MAX_BYTES)), null);
  assert.equal(photoProblem(file('a.png', 'image/png')), null);
  assert.equal(photoProblem(file('a.webp', 'image/webp')), null);
});

test('photoProblem: other types and files over 4 MB are refused', () => {
  assert.equal(photoProblem(file('a.gif', 'image/gif')), 'type');
  assert.equal(photoProblem(file('a.heic', 'image/heic')), 'type');
  assert.equal(photoProblem(file('a.jpg', 'image/jpeg', PHOTO_MAX_BYTES + 1)), 'size');
});

test('photoProblem: a file with no type is judged by its name', () => {
  assert.equal(photoProblem(file('IMG_1.JPEG', '')), null);
  assert.equal(photoProblem(file('IMG_1.heic', '')), 'type');
});

// ── the cap of 4 ──

test('pickPhotos: picking 6 at once keeps the first 4 and says why', () => {
  const picked = [1, 2, 3, 4, 5, 6].map((n) => jpg(n));
  const { accepted, error } = pickPhotos(0, picked);
  assert.equal(PHOTOS_MAX, 4);
  assert.deepEqual(accepted.map((f) => f.name), ['p1.jpg', 'p2.jpg', 'p3.jpg', 'p4.jpg']);
  assert.equal(error, PHOTO_MSG.photosMax);
});

test('pickPhotos: only the room left is filled', () => {
  const { accepted, error } = pickPhotos(3, [jpg(1), jpg(2)]);
  assert.deepEqual(accepted.map((f) => f.name), ['p1.jpg']);
  assert.equal(error, PHOTO_MSG.photosMax);
});

test('pickPhotos: nothing joins a full set', () => {
  const { accepted, error } = pickPhotos(4, [jpg(1)]);
  assert.equal(accepted.length, 0);
  assert.equal(error, PHOTO_MSG.photosMax);
});

test('pickPhotos: within the cap there is no error', () => {
  const { accepted, error } = pickPhotos(1, [jpg(1), jpg(2), jpg(3)]);
  assert.equal(accepted.length, 3);
  assert.equal(error, null);
});

test('pickPhotos: a wrong type is refused, takes no slot, and its message wins', () => {
  const { accepted, error } = pickPhotos(2, [file('a.gif', 'image/gif'), jpg(1), jpg(2), jpg(3)]);
  assert.deepEqual(accepted.map((f) => f.name), ['p1.jpg', 'p2.jpg']);
  assert.equal(error, PHOTO_MSG.photoType);
});

test('pickPhotos: a file over 4 MB is passed on, so the resize can shrink it', () => {
  const { accepted, error } = pickPhotos(0, [jpg(1, 9 * MB)]);
  assert.equal(accepted.length, 1);
  assert.equal(error, null);
});

// ── resize, with the fallback to the original ──

test('preparePhoto: the resized JPEG is sent', async () => {
  const small = file('p1.jpg', 'image/jpeg', 300_000);
  const r = await preparePhoto(jpg(1, 9 * MB), async () => small);
  assert.ok('file' in r && r.file === small);
});

test('preparePhoto: a failed resize sends the original when it is 4 MB or less', async () => {
  const orig = jpg(1, 3 * MB);
  const threw = await preparePhoto(orig, async () => {
    throw new Error('decode');
  });
  assert.ok('file' in threw && threw.file === orig);
  const gaveNull = await preparePhoto(orig, async () => null);
  assert.ok('file' in gaveNull && gaveNull.file === orig);
});

test('preparePhoto: a failed resize of a file over 4 MB is the size error', async () => {
  const r = await preparePhoto(jpg(1, 5 * MB), async () => null);
  assert.deepEqual(r, { error: PHOTO_MSG.photoSize });
});

test('preparePhoto: a resize that is still over 4 MB falls back to the same rule', async () => {
  const big = file('p1.jpg', 'image/jpeg', 5 * MB);
  const orig = jpg(1, 2 * MB);
  const r = await preparePhoto(orig, async () => big);
  assert.ok('file' in r && r.file === orig);
  assert.deepEqual(await preparePhoto(jpg(1, 6 * MB), async () => big), { error: PHOTO_MSG.photoSize });
});

test('jpegName: the resized file is named .jpg', () => {
  assert.equal(jpegName('IMG_0001.PNG'), 'IMG_0001.jpg');
  assert.equal(jpegName('a.b.webp'), 'a.b.jpg');
  assert.equal(jpegName('noext'), 'noext.jpg');
});

// ── images[] in the FormData ──

test('appendPhotos: each photo goes up as images[]', () => {
  const fd = new FormData();
  fd.append('author_name', 'Rahim');
  appendPhotos(fd, [jpg(1), jpg(2)]);
  assert.equal(IMAGES_FIELD, 'images[]');
  const sent = fd.getAll('images[]') as File[];
  assert.deepEqual(sent.map((f) => f.name), ['p1.jpg', 'p2.jpg']);
  assert.equal(fd.get('images'), null);
});

test('appendPhotos: never more than 4, and nothing when there are none', () => {
  const fd = new FormData();
  appendPhotos(fd, [1, 2, 3, 4, 5].map((n) => jpg(n)));
  assert.equal(fd.getAll('images[]').length, 4);
  const empty = new FormData();
  appendPhotos(empty, []);
  assert.equal(empty.has('images[]'), false);
});

// ── server errors land on the right field ──

test('fieldForKey: images and images.N map to the customer-photos field', () => {
  assert.equal(fieldForKey('images'), 'images');
  assert.equal(fieldForKey('images.0'), 'images');
  assert.equal(fieldForKey('images.3'), 'images');
  assert.equal(fieldForKey('avatar'), 'avatar');
  assert.equal(fieldForKey('body'), 'body');
  assert.equal(fieldForKey('imagesx'), null);
  assert.equal(fieldForKey('company'), null);
});

test('422: images.N errors show under the customer photos, avatar under the profile image', () => {
  const r = reviewFieldErrors(
    {
      status: 422,
      fields: {
        'images.1': ['The second photo must be an image.'],
        'images.3': ['The fourth photo may not be greater than 4096 kilobytes.'],
        avatar: ['The avatar must be an image.'],
        body: ['Too short.'],
      },
    },
    { avatar: true, images: 4 },
  );
  assert.deepEqual(r?.fields, {
    images: 'The second photo must be an image.',
    avatar: 'The avatar must be an image.',
    body: 'Too short.',
  });
  assert.equal(r?.captcha, false);
});

test('422: an `images` (array) error shows under the customer photos', () => {
  const r = reviewFieldErrors({ status: 422, fields: { images: ['Up to 4 photos.'] } }, { avatar: false, images: 4 });
  assert.deepEqual(r?.fields, { images: 'Up to 4 photos.' });
});

test('422: no field error → captcha flag or the first other message', () => {
  assert.deepEqual(
    reviewFieldErrors({ status: 422, fields: { turnstile_token: ['x'] } }, { avatar: false, images: 0 }),
    { fields: {}, captcha: true, other: null },
  );
  assert.deepEqual(
    reviewFieldErrors({ status: 422, fields: { company: ['nope'] } }, { avatar: false, images: 0 }),
    { fields: {}, captcha: false, other: 'nope' },
  );
});

test('413: the photo-size message under whichever upload was sent', () => {
  const size = PHOTO_MSG.photoSize;
  assert.deepEqual(reviewFieldErrors({ status: 413 }, { avatar: true, images: 0 })?.fields, { avatar: size });
  assert.deepEqual(reviewFieldErrors({ status: 413 }, { avatar: false, images: 2 })?.fields, { images: size });
  assert.deepEqual(reviewFieldErrors({ status: 413 }, { avatar: true, images: 2 })?.fields, { avatar: size, images: size });
  // Nothing attached (as before this change): still the profile image.
  assert.deepEqual(reviewFieldErrors({ status: 413 }, { avatar: false, images: 0 })?.fields, { avatar: size });
});

test('other statuses are not field errors', () => {
  assert.equal(reviewFieldErrors({ status: 500 }, { avatar: false, images: 0 }), null);
  assert.equal(reviewFieldErrors({ status: 422 }, { avatar: false, images: 0 }), null);
});

// ── re-encoding under the upload target ──

test('the upload target sits under the lowest plan cap; the profile image starts at 512 px', () => {
  assert.equal(UPLOAD_TARGET_BYTES, 921_600);
  assert.ok(UPLOAD_TARGET_BYTES < 1024 * 1024);
  assert.equal(AVATAR_STEPS[0].longSide, 512);
  assert.equal(RESIZE_LONG_SIDE, PHOTO_STEPS[0].longSide);
  assert.equal(RESIZE_QUALITY, PHOTO_STEPS[0].quality);
  assert.ok(PHOTO_MAX_BYTES > UPLOAD_TARGET_BYTES);
});

/** A fake encoder: each step's output size comes from `sizes` (null = failed). */
function fakeEncoder(sizes: (number | null | 'throw')[]) {
  const calls: ResizeStep[] = [];
  const encode = async (step: ResizeStep) => {
    const n = sizes[calls.length];
    calls.push(step);
    if (n === 'throw') throw new Error('encode');
    return n == null ? null : { size: n, step };
  };
  return { calls, encode };
}

test('encodeUnder: stops at the first step that fits', async () => {
  const { calls, encode } = fakeEncoder([500_000, 400_000, 300_000, 200_000]);
  const out = await encodeUnder(PHOTO_STEPS, encode);
  assert.equal(calls.length, 1);
  assert.equal(out?.size, 500_000);
  assert.deepEqual(out?.step, PHOTO_STEPS[0]);
});

test('encodeUnder: steps down until one fits', async () => {
  const { calls, encode } = fakeEncoder([2_000_000, 1_200_000, 900_000, 100]);
  const out = await encodeUnder(PHOTO_STEPS, encode);
  assert.equal(calls.length, 3);
  assert.equal(out?.size, 900_000);
  assert.deepEqual(calls, PHOTO_STEPS.slice(0, 3));
});

test('encodeUnder: when none fits, the smallest result (failed steps skipped)', async () => {
  const { calls, encode } = fakeEncoder([3_000_000, null, 1_100_000, 'throw']);
  const out = await encodeUnder(PHOTO_STEPS, encode);
  assert.equal(calls.length, 4);
  assert.equal(out?.size, 1_100_000);
});

test('encodeUnder: null only when every step fails', async () => {
  const { calls, encode } = fakeEncoder([null, 'throw', null]);
  assert.equal(await encodeUnder(AVATAR_STEPS, encode), null);
  assert.equal(calls.length, 3);
});

test('encodeUnder: a custom target', async () => {
  const { calls, encode } = fakeEncoder([300, 200, 100]);
  const out = await encodeUnder(AVATAR_STEPS, encode, 150);
  assert.equal(calls.length, 3);
  assert.equal(out?.size, 100);
});

// ── the 201's skipped counts ──

test('readReviewReceipt: reads both counts', () => {
  assert.deepEqual(readReviewReceipt({ data: { status: 'pending', avatar_skipped: true, photos_skipped: 2 } }), {
    status: 'pending',
    avatarSkipped: true,
    photosSkipped: 2,
  });
});

test('readReviewReceipt: an older 2-key 201 reads as nothing skipped', () => {
  assert.deepEqual(readReviewReceipt({ data: { status: 'pending', id: 7 } }), {
    status: 'pending',
    avatarSkipped: false,
    photosSkipped: 0,
  });
});

test('readReviewReceipt: the honeypot fake 201 has the same shape', () => {
  assert.deepEqual(readReviewReceipt({ data: { status: 'pending', avatar_skipped: false, photos_skipped: 0 } }), {
    status: 'pending',
    avatarSkipped: false,
    photosSkipped: 0,
  });
});

test('readReviewReceipt: malformed values read as false / 0', () => {
  for (const [avatar, photos] of [['yes', -1], [1, 1.5], ['true', '2'], [null, Number.NaN]] as const) {
    const r = readReviewReceipt({ data: { status: 'pending', avatar_skipped: avatar, photos_skipped: photos } });
    assert.equal(r.avatarSkipped, false, `avatar_skipped ${String(avatar)}`);
    assert.equal(r.photosSkipped, 0, `photos_skipped ${String(photos)}`);
  }
});

test('readReviewReceipt: no body, or no data, reads as pending with nothing skipped', () => {
  const empty = { status: 'pending', avatarSkipped: false, photosSkipped: 0 };
  assert.deepEqual(readReviewReceipt(null), empty);
  assert.deepEqual(readReviewReceipt(undefined), empty);
  assert.deepEqual(readReviewReceipt({}), empty);
  assert.deepEqual(readReviewReceipt({ data: null }), empty);
  assert.deepEqual(readReviewReceipt('oops'), empty);
});

// ── the thank-you note ──

const SENT = { avatar: true, images: 4 };

test('skippedNote: null when nothing was skipped', () => {
  assert.equal(skippedNote(false, 0, SENT), null);
});

test('skippedNote: the profile image only', () => {
  assert.equal(skippedNote(true, 0, SENT), 'Your profile image could not be added.');
});

test('skippedNote: 1 photo vs several', () => {
  assert.equal(skippedNote(false, 1, SENT), '1 photo could not be added.');
  assert.equal(skippedNote(false, 3, SENT), '3 photos could not be added.');
});

test('skippedNote: both', () => {
  assert.equal(skippedNote(true, 1, SENT), 'Your profile image and 1 photo could not be added.');
  assert.equal(skippedNote(true, 2, SENT), 'Your profile image and 2 photos could not be added.');
});

test('skippedNote: the photo count never exceeds what was sent', () => {
  assert.equal(skippedNote(false, 9, { avatar: false, images: 2 }), '2 photos could not be added.');
  assert.equal(skippedNote(false, 3, { avatar: false, images: 1 }), '1 photo could not be added.');
  assert.equal(skippedNote(false, 3, { avatar: false, images: 0 }), null);
  assert.equal(skippedNote(true, 5, { avatar: true, images: 0 }), 'Your profile image could not be added.');
});
