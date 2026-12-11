// Client-side image resizing so we never upload (or later serve) multi-megabyte
// phone photos. Every byte stored is a byte that can be downloaded many times,
// and Supabase bills those downloads as egress.

export type ResizedImage = { blob: Blob; extension: "webp" | "jpg" };

/** Full-size version shown when a photo is opened. */
export const FULL_IMAGE = { maxDimension: 1600, quality: 0.8 } as const;
/** Small version shown in gallery grids. */
export const THUMB_IMAGE = { maxDimension: 480, quality: 0.7 } as const;

/** Thumbnail path stored next to the original: `<uuid>.webp` -> `<uuid>.thumb.webp`. */
export function thumbnailPath(storagePath: string): string {
  return storagePath.replace(/\.[^./]+$/, ".thumb.webp");
}

export function isImagePath(storagePath: string): boolean {
  return /\.(jpe?g|png|webp)$/i.test(storagePath);
}

async function loadBitmap(file: Blob): Promise<ImageBitmap> {
  // `imageOrientation: "from-image"` applies the EXIF rotation that phone cameras set.
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return await createImageBitmap(file);
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * Scales an image so its longest side is at most `maxDimension` and re-encodes it
 * as WebP (or JPEG on browsers that can't encode WebP).
 */
export async function resizeImage(
  file: Blob,
  { maxDimension, quality }: { maxDimension: number; quality: number },
): Promise<ResizedImage> {
  const bitmap = await loadBitmap(file);
  try {
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas is not available in this browser");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, width, height);

    const webp = await canvasToBlob(canvas, "image/webp", quality);
    // Browsers that can't encode WebP silently return PNG instead.
    if (webp && webp.type === "image/webp") return { blob: webp, extension: "webp" };

    const jpeg = await canvasToBlob(canvas, "image/jpeg", quality);
    if (!jpeg) throw new Error("Could not compress the image");
    return { blob: jpeg, extension: "jpg" };
  } finally {
    bitmap.close();
  }
}
