import { useEffect, useRef, useState } from 'react';
import { Star, Loader2, ImagePlus, X } from 'lucide-react';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { Button } from '../ui/button';
import { TurnstileWidget } from '../auth/turnstile';
import { ApiError, submitReview } from '../../lib/api';
import { BD_PHONE_RE } from '../../lib/abandoned';
import {
  AVATAR_STEPS,
  PHOTO_ACCEPT,
  PHOTO_MSG,
  PHOTOS_MAX,
  REVIEW_FIELD_ORDER,
  appendPhotos,
  pickPhotos,
  photoProblem,
  preparePhoto,
  problemMessage,
  reviewFieldErrors,
  skippedNote,
  type ReviewField,
  type ReviewFieldErrors,
} from '../../lib/review-photos';
import { resizeToJpeg } from '../../lib/resize-image';

/**
 * "Write a review" form on the product page (POST …/products/{slug}/reviews).
 *
 * Anyone may write one; it waits for the shop's approval, so a success shows a
 * thank-you and never adds the review to the list. The phone is never shown:
 * the API uses it to give the review a "Verified purchase" badge when that
 * number has a delivered order of this product, and to refuse a second review
 * of the same product from it (409). Two optional uploads: the shopper's own
 * profile image (`avatar`) and up to 4 customer photos of the product they
 * received (`images[]`). Both are re-encoded in the browser as JPEG (photos
 * from 1600 px, the profile image from 512 px), each aimed at
 * ≤ UPLOAD_TARGET_BYTES and stepping the size / quality down until it fits;
 * re-encoding drops the camera's EXIF data (GPS included). Photos are
 * prepared one at a time.
 *
 * When the shop takes reviews only from buyers (`buyersOnly`, from the meta's
 * `reviews_buyers_only`), a note at the top says so up front; a 403
 * `buyers_only` refusal shows MSG.buyersOnly and keeps everything typed and
 * picked. A 201's skipped counts (`avatar_skipped`, `photos_skipped`) become
 * a note on the thank-you screen.
 *
 * The client checks what the API checks (name ≤ 60, a BD mobile, 1–5 stars,
 * 10–1000 characters, JPG / PNG / WebP files ≤ 4 MB, at most 4 customer
 * photos) so a refusal is rare; when one comes anyway its field errors land
 * under the fields (`images.N` under the customer photos). Same honeypot
 * + Turnstile discipline as the contact form: the honeypot is read from the
 * live DOM via a ref, and the single-use Turnstile token is reset after every
 * failed submit.
 */

const NAME_MAX = 60;
const BODY_MIN = 10;
const BODY_MAX = 1000;
const RATING_WORDS = ['Poor', 'Fair', 'Good', 'Very good', 'Excellent'];

type Field = ReviewField;
type FieldErrors = ReviewFieldErrors;
/** A chosen customer photo: the (resized) file and its thumbnail's object URL. */
type Photo = { id: number; file: File; url: string };

/** The element each field's error focuses (the rating focuses its first star). */
const FIELD_IDS: Record<Field, string> = {
  author_name: 'rv-name',
  customer_phone: 'rv-phone',
  rating: 'rv-rating-1',
  body: 'rv-body',
  avatar: 'rv-avatar-btn',
  images: 'rv-images-btn',
};
const FIELD_ORDER: Field[] = REVIEW_FIELD_ORDER;

const MSG = {
  check: PHOTO_MSG.check,
  name: 'Please enter your name.',
  nameLong: `Your name can be at most ${NAME_MAX} characters.`,
  phone: 'Please enter your phone number.',
  phoneBad: 'Enter a valid Bangladeshi mobile number',
  rating: 'Please choose a star rating.',
  bodyShort: `Please write at least ${BODY_MIN} characters.`,
  bodyLong: `Your review can be at most ${BODY_MAX} characters.`,
  photoType: PHOTO_MSG.photoType,
  photoSize: PHOTO_MSG.photoSize,
  already: 'You have already reviewed this product with this phone number.',
  buyersOnly:
    'This shop takes reviews only from customers who received this product. If you ordered with another number, please use that number.',
  disabled: 'This shop is not taking reviews right now.',
  gone: 'This product is no longer available, so the review could not be sent.',
  captcha: 'Please complete the security check and try again.',
  captchaDown: 'The security check is not available right now. Please try again in a minute.',
  pendingFull: 'This shop has many reviews waiting to be checked. Please try again later.',
  tooMany: 'Too many attempts. Please wait a few minutes and try again.',
  network: 'Could not connect. Please check your internet connection and try again.',
  generic: 'Sorry, your review could not be sent. Please try again in a minute.',
};

/** Characters as the API counts them (code points, not UTF-16 units). */
function chars(s: string): number {
  return Array.from(s).length;
}

/** Bangla digits → ASCII, spaces / dashes / brackets / dots dropped. */
function normalizePhone(raw: string): string {
  return raw
    .replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09e6))
    .replace(/[\s\-().]/g, '');
}

/** The API's refusal, in words a shopper can act on. */
function describeFailure(err: unknown, sent: { avatar: boolean; images: number }): { form: string; fields: FieldErrors } {
  if (!(err instanceof ApiError)) return { form: MSG.network, fields: {} };
  const code = err.code;

  if (code === 'already_reviewed' || err.status === 409) return { form: MSG.already, fields: {} };
  // The server's own message is not shown: the shopper gets this shop's words.
  if (code === 'buyers_only') return { form: MSG.buyersOnly, fields: {} };
  if (code === 'reviews_disabled' || err.status === 403) return { form: MSG.disabled, fields: {} };
  if (code === 'product_not_found' || code === 'storefront_not_found' || err.status === 404) {
    return { form: MSG.gone, fields: {} };
  }
  if (code === 'turnstile_missing' || code === 'turnstile_failed') return { form: MSG.captcha, fields: {} };
  if (code === 'turnstile_unavailable' || err.status === 503) return { form: MSG.captchaDown, fields: {} };
  if (code === 'reviews_pending_full') return { form: MSG.pendingFull, fields: {} };
  if (err.status === 429) return { form: MSG.tooMany, fields: {} };

  // 413 (a proxy refusing an oversized upload before Laravel sees it) → the
  // photo-size message; 422 → each field's own error (`images.N` → images).
  const mapped = reviewFieldErrors(err, sent);
  if (!mapped) return { form: MSG.generic, fields: {} };
  if (Object.keys(mapped.fields).length > 0) return { form: MSG.check, fields: mapped.fields };
  return { form: mapped.captcha ? MSG.captcha : mapped.other ?? MSG.generic, fields: {} };
}

export function ReviewForm({
  productSlug,
  siteKey,
  onCancel,
  buyersOnly = false,
}: {
  productSlug: string;
  siteKey: string | null;
  onCancel?: () => void;
  /** The shop takes reviews only from customers who received this product. */
  buyersOnly?: boolean;
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [body, setBody] = useState('');
  const [avatar, setAvatar] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [preparing, setPreparing] = useState(false);
  // Separate from `preparing`: a photo pick is dropped while that is true.
  const [avatarPreparing, setAvatarPreparing] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<null | {
    avatarSkipped: boolean;
    photosSkipped: number;
    sent: { avatar: boolean; images: number };
  }>(null);

  const inflight = useRef(false);
  const turnstileToken = useRef<string | null>(null);
  const resetTurnstile = useRef<(() => void) | null>(null);
  const honeypot = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const photosInput = useRef<HTMLInputElement>(null);
  const photoSeq = useRef(0);
  /** Bumped per profile-image pick / removal: a stale resize result is dropped. */
  const avatarSeq = useRef(0);
  const photoUrls = useRef<Set<string>>(new Set());

  // The photo preview is an object URL: revoked when the photo changes or the
  // form goes away.
  useEffect(() => {
    if (!avatar) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(avatar);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [avatar]);

  // Customer-photo thumbnails are object URLs too: each is revoked when its
  // photo is removed, and any left when the form goes away.
  useEffect(() => {
    const urls = photoUrls.current;
    return () => {
      urls.forEach((u) => URL.revokeObjectURL(u));
      urls.clear();
    };
  }, []);

  const bodyCount = chars(body.trim());
  const shownRating = hover || rating;

  function clearError(field: Field) {
    setErrors((e) => {
      if (!e[field]) return e;
      const next = { ...e };
      delete next[field];
      return next;
    });
  }

  function focusFirst(found: FieldErrors) {
    const first = FIELD_ORDER.find((f) => found[f]);
    if (first && typeof document !== 'undefined') document.getElementById(FIELD_IDS[first])?.focus();
  }

  function validate(): FieldErrors {
    const found: FieldErrors = {};
    const n = name.trim();
    if (!n) found.author_name = MSG.name;
    else if (chars(n) > NAME_MAX) found.author_name = MSG.nameLong;

    const p = normalizePhone(phone);
    if (!p) found.customer_phone = MSG.phone;
    else if (!BD_PHONE_RE.test(p)) found.customer_phone = MSG.phoneBad;

    if (rating < 1 || rating > 5) found.rating = MSG.rating;

    if (bodyCount < BODY_MIN) found.body = MSG.bodyShort;
    else if (bodyCount > BODY_MAX) found.body = MSG.bodyLong;

    const avatarProblem = avatar ? photoProblem(avatar) : null;
    if (avatarProblem) found.avatar = problemMessage(avatarProblem);

    if (photos.length > PHOTOS_MAX) found.images = PHOTO_MSG.photosMax;
    else {
      const bad = photos.map((p) => photoProblem(p.file)).find(Boolean);
      if (bad) found.images = problemMessage(bad);
    }
    return found;
  }

  async function onPickPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    // Cleared so picking the same file again (after Remove) fires change again.
    e.target.value = '';
    if (!file) return;
    // Only a wrong type is refused up front: a big file may shrink under the
    // limit when re-encoded (`preparePhoto` decides).
    if (photoProblem(file) === 'type') {
      setErrors((x) => ({ ...x, avatar: problemMessage('type') }));
      return;
    }
    const seq = ++avatarSeq.current;
    setAvatarPreparing(true);
    try {
      const r = await preparePhoto(file, (f) => resizeToJpeg(f, AVATAR_STEPS));
      if (seq !== avatarSeq.current) return;
      if ('error' in r) {
        setErrors((x) => ({ ...x, avatar: r.error }));
        return;
      }
      clearError('avatar');
      setAvatar(r.file);
    } finally {
      if (seq === avatarSeq.current) setAvatarPreparing(false);
    }
  }

  async function onPickPhotos(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []);
    // Cleared so picking the same file again (after ×) fires change again.
    e.target.value = '';
    if (picked.length === 0 || preparing) return;

    const { accepted, error } = pickPhotos(photos.length, picked);
    let fieldError = error;
    const ready: Photo[] = [];
    if (accepted.length > 0) {
      setPreparing(true);
      try {
        // One at a time: several full-size decodes at once can exhaust a
        // phone's memory.
        for (const f of accepted) {
          const r = await preparePhoto(f, (x) => resizeToJpeg(x));
          if ('error' in r) {
            fieldError ??= r.error;
            continue;
          }
          const url = URL.createObjectURL(r.file);
          photoUrls.current.add(url);
          ready.push({ id: ++photoSeq.current, file: r.file, url });
        }
      } finally {
        setPreparing(false);
      }
    }

    if (ready.length > 0) setPhotos((have) => [...have, ...ready].slice(0, PHOTOS_MAX));
    if (fieldError) setErrors((x) => ({ ...x, images: fieldError }));
    else clearError('images');
  }

  function removePhoto(id: number) {
    setPhotos((have) => {
      const gone = have.find((p) => p.id === id);
      if (gone) {
        URL.revokeObjectURL(gone.url);
        photoUrls.current.delete(gone.url);
      }
      return have.filter((p) => p.id !== id);
    });
    clearError('images');
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (inflight.current || preparing || avatarPreparing) return;

    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setFormError(MSG.check);
      focusFirst(found);
      return;
    }

    setFormError(null);
    inflight.current = true;
    setSubmitting(true);

    const fd = new FormData();
    fd.append('author_name', name.trim());
    // 01XXXXXXXXX: the API reads +880 / 880 too, but the bare form is its own.
    fd.append('customer_phone', normalizePhone(phone).replace(/^\+?88(?=01)/, ''));
    fd.append('rating', String(rating));
    fd.append('body', body.trim());
    if (avatar) fd.append('avatar', avatar, avatar.name);
    appendPhotos(fd, photos.map((p) => p.file));
    const sent = { avatar: avatar !== null, images: Math.min(photos.length, PHOTOS_MAX) };
    const trap = honeypot.current?.value;
    if (trap) fd.append('company', trap);
    if (turnstileToken.current) fd.append('turnstile_token', turnstileToken.current);

    try {
      const r = await submitReview(productSlug, fd);
      setDone({ avatarSkipped: r.avatarSkipped, photosSkipped: r.photosSkipped, sent });
    } catch (err) {
      const failure = describeFailure(err, sent);
      setErrors(failure.fields);
      setFormError(failure.form);
      focusFirst(failure.fields);
      resetTurnstile.current?.();
      turnstileToken.current = null;
    } finally {
      inflight.current = false;
      setSubmitting(false);
    }
  }

  if (done) {
    const note = skippedNote(done.avatarSkipped, done.photosSkipped, done.sent);
    return (
      <div role="status" className="rounded-xl bg-emerald-50 px-5 py-8 text-center ring-1 ring-emerald-100">
        <div className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
          <svg className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <p className="font-semibold text-slate-900">Thank you for your review!</p>
        <p className="mt-1 text-sm text-slate-600">The shop will publish it after checking it.</p>
        {note && <p className="mt-2 text-xs text-slate-600">{note}</p>}
      </div>
    );
  }

  const describedBy = (field: Field, hint?: string) =>
    [errors[field] ? `${FIELD_IDS[field]}-error` : null, hint ?? null].filter(Boolean).join(' ') || undefined;

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4 rounded-xl bg-slate-50 p-4 ring-1 ring-slate-100 sm:p-5">
      {/* Honeypot — hidden from humans; bots fill it. Read via ref. */}
      <input ref={honeypot} type="text" name="company" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />

      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 text-base font-bold text-slate-900">Write a review</h3>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="shrink-0 rounded-lg px-2 py-1 text-sm font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-700"
          >
            Cancel
          </button>
        )}
      </div>
      {buyersOnly && (
        <p id="rv-buyers-note" className="text-xs text-slate-600">
          Only customers who received this product can review it. Please use the phone number you ordered with.
        </p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="min-w-0">
          <Label htmlFor="rv-name">Your name <span className="text-rose-500">*</span></Label>
          <Input
            id="rv-name"
            autoComplete="name"
            value={name}
            onChange={(e) => { setName(e.target.value); clearError('author_name'); }}
            maxLength={NAME_MAX}
            aria-invalid={errors.author_name ? true : undefined}
            aria-describedby={describedBy('author_name')}
            className="mt-1.5"
          />
          {errors.author_name && <p id="rv-name-error" className="mt-1 text-xs text-rose-600">{errors.author_name}</p>}
        </div>
        <div className="min-w-0">
          <Label htmlFor="rv-phone">Phone number <span className="text-rose-500">*</span></Label>
          <Input
            id="rv-phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="01XXXXXXXXX"
            value={phone}
            onChange={(e) => { setPhone(e.target.value); clearError('customer_phone'); }}
            maxLength={32}
            aria-invalid={errors.customer_phone ? true : undefined}
            aria-describedby={describedBy('customer_phone', buyersOnly ? 'rv-phone-hint rv-buyers-note' : 'rv-phone-hint')}
            className="mt-1.5"
          />
          {errors.customer_phone && <p id="rv-phone-error" className="mt-1 text-xs text-rose-600">{errors.customer_phone}</p>}
          <p id="rv-phone-hint" className="mt-1 text-xs text-slate-500">
            Not shown on the site. If this number has a delivered order of this product, your review gets a “Verified purchase” badge.
          </p>
        </div>
      </div>

      {/* Star picker: native radios (arrow keys move and choose, Tab enters
          and leaves the group); the stars are their visible labels. */}
      <fieldset aria-describedby={describedBy('rating')}>
        <legend className="text-sm font-medium text-slate-700">Your rating <span className="text-rose-500">*</span></legend>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          <div className="flex items-center" onMouseLeave={() => setHover(0)}>
            {[1, 2, 3, 4, 5].map((n) => (
              <label key={n} className="cursor-pointer" onMouseEnter={() => setHover(n)}>
                <input
                  id={`rv-rating-${n}`}
                  type="radio"
                  name="rating"
                  value={n}
                  checked={rating === n}
                  onChange={() => { setRating(n); clearError('rating'); }}
                  aria-label={`${n} ${n === 1 ? 'star' : 'stars'} — ${RATING_WORDS[n - 1]}`}
                  className="peer sr-only"
                />
                <span className="flex rounded-md p-1 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500">
                  <Star
                    aria-hidden="true"
                    className={`h-7 w-7 transition ${n <= shownRating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`}
                  />
                </span>
              </label>
            ))}
          </div>
          <span className={`text-sm ${shownRating ? 'font-medium text-slate-700' : 'text-slate-400'}`} aria-hidden="true">
            {shownRating ? RATING_WORDS[shownRating - 1] : 'Tap a star to rate'}
          </span>
        </div>
        {errors.rating && <p id="rv-rating-1-error" className="mt-1 text-xs text-rose-600">{errors.rating}</p>}
      </fieldset>

      <div>
        <Label htmlFor="rv-body">Your review <span className="text-rose-500">*</span></Label>
        <Textarea
          id="rv-body"
          rows={5}
          value={body}
          onChange={(e) => { setBody(e.target.value); clearError('body'); }}
          maxLength={BODY_MAX}
          placeholder="What did you like or dislike about this product?"
          aria-invalid={errors.body ? true : undefined}
          aria-describedby={describedBy('body', 'rv-body-count')}
          className="mt-1.5"
        />
        <div className="mt-1 flex items-start justify-between gap-3 text-xs">
          <span id="rv-body-error" className="min-w-0 text-rose-600">{errors.body ?? ''}</span>
          <span id="rv-body-count" className={`shrink-0 tabular-nums ${bodyCount > 0 && bodyCount < BODY_MIN ? 'text-amber-600' : 'text-slate-400'}`}>
            {bodyCount}/{BODY_MAX}
          </span>
        </div>
      </div>

      <div>
        <p className="text-sm font-medium text-slate-700">
          Profile image <span className="font-normal text-slate-400">(optional)</span>
        </p>
        <p id="rv-avatar-hint" className="mt-1 text-xs text-slate-500">
          Your own photo, shown next to your review.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <div className="relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white text-slate-400 ring-1 ring-slate-200">
            {preview ? (
              <img src={preview} alt="Profile image" className="absolute inset-0 h-full w-full object-cover" />
            ) : (
              <ImagePlus className="h-6 w-6" aria-hidden="true" />
            )}
          </div>
          <input
            ref={fileInput}
            type="file"
            accept={PHOTO_ACCEPT}
            onChange={onPickPhoto}
            tabIndex={-1}
            aria-hidden="true"
            className="hidden"
          />
          <button
            id="rv-avatar-btn"
            type="button"
            onClick={() => { if (!avatarPreparing) fileInput.current?.click(); }}
            aria-disabled={avatarPreparing ? true : undefined}
            aria-describedby={describedBy('avatar', 'rv-avatar-hint')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 aria-disabled:cursor-wait aria-disabled:opacity-60"
          >
            {avatarPreparing && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {avatar ? 'Change image' : 'Choose image'}
          </button>
          {avatar && (
            <button
              type="button"
              onClick={() => { if (!avatarPreparing) { setAvatar(null); clearError('avatar'); } }}
              aria-disabled={avatarPreparing ? true : undefined}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-2 text-sm font-medium text-slate-500 transition hover:bg-slate-100 hover:text-rose-600 aria-disabled:cursor-wait aria-disabled:opacity-60"
            >
              <X className="h-4 w-4" aria-hidden="true" /> Remove
            </button>
          )}
        </div>
        {errors.avatar && <p id="rv-avatar-btn-error" className="mt-1 text-xs text-rose-600">{errors.avatar}</p>}
      </div>

      <div>
        <p className="text-sm font-medium text-slate-700">
          Customer photos <span className="font-normal text-slate-400">(optional)</span>
        </p>
        <p id="rv-images-hint" className="mt-1 text-xs text-slate-500">
          Photos of the product you received. Up to {PHOTOS_MAX} (JPG, PNG or WebP).
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {photos.map((p, i) => (
            <div key={p.id} className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-white ring-1 ring-slate-200">
              <img src={p.url} alt={`Customer photo ${i + 1}`} className="absolute inset-0 h-full w-full object-cover" />
              <button
                type="button"
                onClick={() => removePhoto(p.id)}
                aria-label={`Remove photo ${i + 1}`}
                className="absolute right-0.5 top-0.5 flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/70 text-white transition hover:bg-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ))}
          <input
            ref={photosInput}
            type="file"
            multiple
            accept={PHOTO_ACCEPT}
            onChange={onPickPhotos}
            tabIndex={-1}
            aria-hidden="true"
            className="hidden"
          />
          {photos.length < PHOTOS_MAX && (
            <button
              id="rv-images-btn"
              type="button"
              onClick={() => { if (!preparing) photosInput.current?.click(); }}
              aria-disabled={preparing ? true : undefined}
              aria-describedby={describedBy('images', 'rv-images-hint')}
              className="flex h-16 w-16 shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-slate-300 bg-white text-slate-500 transition hover:border-slate-400 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 aria-disabled:cursor-wait aria-disabled:opacity-60"
            >
              {preparing ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <ImagePlus className="h-5 w-5" aria-hidden="true" />}
              <span className="text-[11px] font-semibold">Add photos</span>
            </button>
          )}
          <span id="rv-images-count" className="text-xs tabular-nums text-slate-400">
            {photos.length}/{PHOTOS_MAX}
          </span>
        </div>
        {errors.images && <p id="rv-images-btn-error" className="mt-1 text-xs text-rose-600">{errors.images}</p>}
      </div>

      <TurnstileWidget siteKey={siteKey} onToken={(t) => { turnstileToken.current = t; }} resetRef={resetTurnstile} />

      {formError && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{formError}</div>
      )}

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-slate-500">Your review will appear after the shop checks it.</p>
        <Button type="submit" variant="brand" className="w-full sm:w-auto" disabled={submitting || preparing || avatarPreparing}>
          {submitting ? (<><Loader2 className="h-4 w-4 animate-spin" /> Sending…</>) : 'Submit review'}
        </Button>
      </div>
    </form>
  );
}
