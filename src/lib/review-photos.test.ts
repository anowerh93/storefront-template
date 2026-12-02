// Run: npm test (node:test + Node's built-in type stripping; no extra deps).
// Made-up files only: File / FormData are Node's own globals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  IMAGES_FIELD,
  PHOTO_MAX_BYTES,
  PHOTO_MSG,
  PHOTOS_MAX,
  appendPhotos,
  fieldForKey,
  jpegName,
  photoProblem,
  pickPhotos,
  preparePhoto,
  reviewFieldErrors,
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
