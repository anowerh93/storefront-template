import { PHOTO_STEPS, UPLOAD_TARGET_BYTES, encodeUnder, jpegName, type ResizeStep } from './review-photos';

/**
 * Browser-only: re-encodes an image as a JPEG, trying `steps` in order (each
 * caps the long side and sets the quality; smaller images keep their size)
 * until the file is at most `target` bytes — else the smallest one made.
 * The image is decoded once and drawn on one canvas, redrawn only when a step
 * changes the size. Re-encoding also drops the camera's EXIF data (GPS
 * location included) before the photo is published, so the re-encoded file
 * is returned even when the original was smaller. Transparent areas
 * (PNG / WebP) are painted white, as JPEG has no alpha.
 *
 * Resolves null when this browser cannot decode or encode the file; the
 * caller then decides whether the original may go up as it is.
 */
export async function resizeToJpeg(
  file: File,
  steps: ResizeStep[] = PHOTO_STEPS,
  target = UPLOAD_TARGET_BYTES,
): Promise<File | null> {
  if (typeof document === 'undefined') return null;
  const source = await decode(file);
  if (!source) return null;
  const canvas = document.createElement('canvas');
  try {
    const { width, height } = source;
    if (!width || !height) return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    // Size 0 × 0 until the first step draws, so that step always draws.
    canvas.width = 0;
    canvas.height = 0;

    const blob = await encodeUnder<Blob>(
      steps,
      async ({ longSide, quality }) => {
        const scale = Math.min(1, longSide / Math.max(width, height));
        const w = Math.max(1, Math.round(width * scale));
        const h = Math.max(1, Math.round(height * scale));
        if (canvas.width !== w || canvas.height !== h) {
          // Resizing a canvas resets its context (fill back to black, smoothing
          // back to low): set both again after every resize.
          canvas.width = w;
          canvas.height = h;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(source.image, 0, 0, w, h);
        }
        const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        return out && out.type === 'image/jpeg' ? out : null;
      },
      target,
    );
    if (!blob) return null;
    return new File([blob], jpegName(file.name), { type: 'image/jpeg', lastModified: Date.now() });
  } finally {
    source.close();
    // Frees the bitmap memory now (iOS Safari keeps it until GC otherwise).
    canvas.width = canvas.height = 0;
  }
}

type Decoded = { image: CanvasImageSource; width: number; height: number; close: () => void };

/** createImageBitmap (honours EXIF rotation), else an <img> from an object URL. */
async function decode(file: File): Promise<Decoded | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { image: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch {
      // Fall through to <img> (older Safari rejects the options bag).
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return { image: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}
