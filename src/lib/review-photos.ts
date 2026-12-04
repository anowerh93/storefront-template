/**
 * The review form's file rules and refusal mapping, kept free of React, the
 * DOM and `import.meta.env` so `npm test` can run them under plain Node.
 *
 * Two optional uploads ride on a review (POST …/products/{slug}/reviews):
 *   - `avatar`   — the shopper's own profile image, shown next to the review;
 *   - `images[]` — up to 4 customer photos of the product they received.
 * Both follow the API's rules: JPG / PNG / WebP, 4 MB each (Laravel's
 * `max:4096`, in kilobytes). That 4 MB is only the hard limit: the browser
 * re-encodes both as JPEG (photos from 1600 px, the profile image from
 * 512 px), stepping the size / quality down until the file is at most
 * UPLOAD_TARGET_BYTES, so it also fits under the lowest plan's per-file cap.
 * The API may still skip a file it will not keep; the 201 says how many
 * (`avatar_skipped`, `photos_skipped`), read by `readReviewReceipt`.
 */

/** The hard per-file limit (the API's `max:4096`). */
export const PHOTO_MAX_BYTES = 4 * 1024 * 1024;
/** What each re-encoded upload aims for: under the lowest active plan cap (1 MiB). */
export const UPLOAD_TARGET_BYTES = 900 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const PHOTO_ACCEPT = PHOTO_TYPES.join(',');
/** How many customer photos one review may carry. */
export const PHOTOS_MAX = 4;

/** One re-encode attempt: the long side at most `longSide` px, at JPEG `quality`. */
export type ResizeStep = { longSide: number; quality: number };
/** Customer photos: tried in order until one is at most UPLOAD_TARGET_BYTES. */
export const PHOTO_STEPS: ResizeStep[] = [
  { longSide: 1600, quality: 0.85 },
  { longSide: 1600, quality: 0.75 },
  { longSide: 1280, quality: 0.75 },
  { longSide: 1024, quality: 0.7 },
];
/** The profile image (shown small, next to the review). */
export const AVATAR_STEPS: ResizeStep[] = [
  { longSide: 512, quality: 0.85 },
  { longSide: 512, quality: 0.7 },
  { longSide: 384, quality: 0.7 },
];
/** The first step of PHOTO_STEPS (kept for callers). */
export const RESIZE_LONG_SIDE = PHOTO_STEPS[0].longSide;
export const RESIZE_QUALITY = PHOTO_STEPS[0].quality;

/**
 * Runs `encode` for each step in order and returns the first result of at
 * most `target` bytes. When none fits, the smallest result any step gave;
 * null only when every step failed (gave null or threw).
 */
export async function encodeUnder<T extends { size: number }>(
  steps: ResizeStep[],
  encode: (step: ResizeStep) => Promise<T | null>,
  target = UPLOAD_TARGET_BYTES,
): Promise<T | null> {
  let smallest: T | null = null;
  for (const step of steps) {
    let out: T | null = null;
    try {
      out = await encode(step);
    } catch {
      out = null;
    }
    if (!out) continue;
    if (out.size <= target) return out;
    if (!smallest || out.size < smallest.size) smallest = out;
  }
  return smallest;
}

/** What the review's 201 says, read defensively (an older API sends neither count). */
export type ReviewReceipt = { status: string; avatarSkipped: boolean; photosSkipped: number };

/**
 * Reads the 201's `data`: `{ status, avatar_skipped?, photos_skipped? }`.
 * Missing or malformed counts read as false / 0, so nothing is reported.
 */
export function readReviewReceipt(json: unknown): ReviewReceipt {
  const raw = json && typeof json === 'object' ? (json as { data?: unknown }).data : undefined;
  const data: Record<string, unknown> = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const n = data.photos_skipped;
  return {
    status: typeof data.status === 'string' ? data.status : 'pending',
    avatarSkipped: data.avatar_skipped === true,
    photosSkipped: typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0,
  };
}

/**
 * The thank-you screen's note about uploads the shop did not keep, or null
 * when nothing was skipped. The photo count never exceeds what was sent.
 */
export function skippedNote(
  avatarSkipped: boolean,
  photosSkipped: number,
  sent: { avatar: boolean; images: number },
): string | null {
  const photos = Math.max(0, Math.min(Number.isInteger(photosSkipped) ? photosSkipped : 0, sent.images));
  const photoWords = photos === 1 ? '1 photo' : `${photos} photos`;
  if (avatarSkipped && photos > 0) return `Your profile image and ${photoWords} could not be added.`;
  if (avatarSkipped) return 'Your profile image could not be added.';
  if (photos > 0) return `${photoWords} could not be added.`;
  return null;
}

const PHOTO_EXT = /\.(jpe?g|png|webp)$/i;

export type ReviewField = 'author_name' | 'customer_phone' | 'rating' | 'body' | 'avatar' | 'images';
export type ReviewFieldErrors = Partial<Record<ReviewField, string>>;

/** Order the fields appear in (and the first error in this order gets focus). */
export const REVIEW_FIELD_ORDER: ReviewField[] = ['author_name', 'customer_phone', 'rating', 'body', 'avatar', 'images'];

export const PHOTO_MSG = {
  check: 'Please check the highlighted fields.',
  photoType: 'Please choose a JPG, PNG or WebP photo.',
  photoSize: 'The photo must be 4 MB or smaller.',
  /** NEW wording — awaiting the owner's approval (see the PR). */
  photosMax: `You can add up to ${PHOTOS_MAX} photos.`,
};

/** The parts of a File the checks read (a real File satisfies it). */
export type PhotoLike = { name: string; type: string; size: number };

/** Why a picked file cannot be sent, or null when it can. */
export function photoProblem(f: PhotoLike): 'type' | 'size' | null {
  // Some Android pickers report no type at all: judge those by the name.
  const typeOk = f.type ? PHOTO_TYPES.includes(f.type) : PHOTO_EXT.test(f.name);
  if (!typeOk) return 'type';
  if (f.size > PHOTO_MAX_BYTES) return 'size';
  return null;
}

export function problemMessage(p: 'type' | 'size'): string {
  return p === 'type' ? PHOTO_MSG.photoType : PHOTO_MSG.photoSize;
}

/**
 * Which of the newly picked files may join the `have` already chosen: the
 * ones of an accepted type, in order, up to the cap. `error` is the message
 * for the customer-photos field when anything was left out (a wrong type wins
 * over the cap), else null. Size is judged after resizing (`preparePhoto`).
 */
export function pickPhotos<T extends PhotoLike>(have: number, picked: T[], max = PHOTOS_MAX): { accepted: T[]; error: string | null } {
  const room = Math.max(0, max - have);
  const accepted: T[] = [];
  let wrongType = false;
  let overCap = false;
  for (const f of picked) {
    const p = photoProblem(f);
    // A too-big file may still shrink under the limit when resized: let the
    // resize step decide (it refuses it when it cannot shrink it).
    if (p === 'type') {
      wrongType = true;
      continue;
    }
    if (accepted.length >= room) {
      overCap = true;
      continue;
    }
    accepted.push(f);
  }
  const error = wrongType ? PHOTO_MSG.photoType : overCap ? PHOTO_MSG.photosMax : null;
  return { accepted, error };
}

/**
 * Shrinks one upload — a customer photo or the profile image (the caller
 * passes the matching steps to `resize`). `resize` returns the JPEG (or
 * throws / returns null when the browser cannot decode or encode it). When
 * resizing fails, the original goes up if it is within the 4 MB limit;
 * otherwise the result is the size error.
 */
export async function preparePhoto<T extends PhotoLike>(
  file: T,
  resize: (file: T) => Promise<T | null>,
): Promise<{ file: T } | { error: string }> {
  let out: T | null = null;
  try {
    out = await resize(file);
  } catch {
    out = null;
  }
  if (out && out.size <= PHOTO_MAX_BYTES) return { file: out };
  if (photoProblem(file) === null) return { file };
  return { error: PHOTO_MSG.photoSize };
}

/** The `images[]` FormData field the API reads. */
export const IMAGES_FIELD = 'images[]';

/** Appends the customer photos to the review's FormData as `images[]`. */
export function appendPhotos(fd: FormData, photos: File[]): void {
  for (const p of photos.slice(0, PHOTOS_MAX)) fd.append(IMAGES_FIELD, p, p.name);
}

/** What the caller knows about a failed submit (a structural `ApiError`). */
export type ReviewFailureInput = {
  status: number;
  code?: string;
  fields?: Record<string, unknown>;
};

/**
 * Field errors for a 413 / 422, or null when the refusal is not about fields
 * (the caller maps those to a form-level message).
 *
 * A 413 comes from a proxy in front of the API, before Laravel sees the
 * request: it shows the photo-size message under whichever upload was sent
 * (the profile image when nothing else was).
 */
export function reviewFieldErrors(
  err: ReviewFailureInput,
  sent: { avatar: boolean; images: number },
): { fields: ReviewFieldErrors; captcha: boolean; other: string | null } | null {
  if (err.status === 413) {
    const fields: ReviewFieldErrors = {};
    if (sent.avatar || sent.images === 0) fields.avatar = PHOTO_MSG.photoSize;
    if (sent.images > 0) fields.images = PHOTO_MSG.photoSize;
    return { fields, captcha: false, other: null };
  }
  if (err.status !== 422 || !err.fields) return null;

  const fields: ReviewFieldErrors = {};
  let other: string | null = null;
  let captcha = false;
  for (const [key, list] of Object.entries(err.fields)) {
    const first = Array.isArray(list) ? list[0] : undefined;
    if (!first) continue;
    const field = fieldForKey(key);
    if (field) fields[field] ??= String(first);
    else if (key === 'turnstile_token') captcha = true;
    else other ??= String(first);
  }
  return { fields, captcha, other };
}

/** `images`, `images.2` (Laravel's per-file key) → `images`; known fields as-is. */
export function fieldForKey(key: string): ReviewField | null {
  if (key === 'images' || key.startsWith('images.')) return 'images';
  return (REVIEW_FIELD_ORDER as string[]).includes(key) ? (key as ReviewField) : null;
}

/** `photo.png` → `photo.jpg` (the resized file is always a JPEG). */
export function jpegName(name: string): string {
  const base = name.replace(/\.[^./\\]*$/, '') || 'photo';
  return `${base}.jpg`;
}
