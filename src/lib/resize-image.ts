import { RESIZE_LONG_SIDE, RESIZE_QUALITY, jpegName } from './review-photos';

/**
 * Browser-only: re-encodes an image as a JPEG whose long side is at most
 * `longSide` px (smaller images keep their size). Re-encoding also drops the
 * camera's EXIF data (GPS location included) before the photo is published.
 * Transparent areas (PNG / WebP) are painted white, as JPEG has no alpha.
 *
 * Resolves null when this browser cannot decode or encode the file; the
 * caller then decides whether the original may go up as it is.
 */
export async function resizeToJpeg(
  file: File,
  longSide = RESIZE_LONG_SIDE,
  quality = RESIZE_QUALITY,
): Promise<File | null> {
  if (typeof document === 'undefined') return null;
  const source = await decode(file);
  if (!source) return null;
  try {
    const { width, height } = source;
    if (!width || !height) return null;
    const scale = Math.min(1, longSide / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source.image, 0, 0, w, h);

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob || blob.type !== 'image/jpeg') return null;
    return new File([blob], jpegName(file.name), { type: 'image/jpeg', lastModified: Date.now() });
  } finally {
    source.close();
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
