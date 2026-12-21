const MAX_DIMENSION = 1200;
const SOFT_SIZE_BYTES = 900 * 1024;
const JPEG_QUALITY = 0.85;

/**
 * Resize and compress oversized phone/camera photos on-device before uploading
 * to the Worker, preserving small files and degrading cleanly when canvas is unavailable.
 *
 * @param opts.maxDimension - longest-edge cap in px (default MAX_DIMENSION).
 *   Hero-photo uploads pass 1600 so 16:9 spreads stay sharp on desktop.
 */
export async function preparePhotoForUpload(
  file: File,
  opts: { maxDimension?: number } = {}
): Promise<File> {
  const maxDim = opts.maxDimension ?? MAX_DIMENSION;
  if (!file.type.startsWith("image/") || typeof document === "undefined") {
    return file;
  }

  let bitmapUrl: string | null = null;
  try {
    bitmapUrl = URL.createObjectURL(file);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image"));
      el.src = bitmapUrl!;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) return file;

    const needsResize = width > maxDim || height > maxDim || file.size > SOFT_SIZE_BYTES;
    if (!needsResize) return file;

    const scale = Math.min(1, maxDim / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;

    ctx.drawImage(img, 0, 0, targetW, targetH);

    const outType = file.type === "image/png" && file.size <= SOFT_SIZE_BYTES ? "image/png" : "image/jpeg";
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, outType, JPEG_QUALITY)
    );
    if (!blob || (blob.size >= file.size && width <= maxDim && height <= maxDim)) {
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, "") || "photo";
    const ext = outType === "image/png" ? "png" : "jpg";
    return new File([blob], `${baseName}.${ext}`, { type: outType });
  } catch {
    return file;
  } finally {
    if (bitmapUrl) URL.revokeObjectURL(bitmapUrl);
  }
}
