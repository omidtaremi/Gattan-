/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Client-side adaptive WebP image converter & optimizer for Online Storefront,
 * Digital Menu, and ERP product catalogs.
 * Converts any user-uploaded image (JPG, PNG, BMP, GIF, AVIF, HEIC*, WebP)
 * into a crisp, lightweight WebP image with automatic dimension clamping and
 * adaptive quality stepping to balance maximum visual sharpness with minimum size.
 */

import { toPersianDigits } from './persianUtils';

export interface OptimizeImageOptions {
  maxWidth?: number;
  maxHeight?: number;
  initialQuality?: number;
  minQuality?: number;
  targetMaxBytes?: number;
  preserveAlpha?: boolean;
  maxInputBytes?: number;
}

export interface OptimizedImageResult {
  dataUrl: string;
  originalBytes: number;
  optimizedBytes: number;
  width: number;
  height: number;
  format: 'webp' | 'jpeg' | 'png';
  savingsPercent: number;
}

const DEFAULT_MAX_INPUT_BYTES = 20 * 1024 * 1024; // 20 MB raw camera photo
const KNOWN_IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|avif|jfif|heic|heif|tiff?)$/i;

function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return dataUrl.length;
  const b64Len = dataUrl.length - commaIdx - 1;
  return Math.max(1, Math.floor((b64Len * 3) / 4));
}

export function formatFileSizeFa(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '۰ KB';
  if (bytes >= 1024 * 1024) {
    return `${toPersianDigits((bytes / (1024 * 1024)).toFixed(2))} MB`;
  }
  return `${toPersianDigits(Math.max(1, Math.round(bytes / 1024)))} KB`;
}

export function formatImageOptimizationSummaryFa(res: OptimizedImageResult): string {
  const formatLabel = res.format.toUpperCase();
  const orig = formatFileSizeFa(res.originalBytes);
  const opt = formatFileSizeFa(res.optimizedBytes);
  if (res.savingsPercent >= 5) {
    return `فرمت ${formatLabel} (${orig} ← ${opt} | ${toPersianDigits(res.savingsPercent)}٪ کاهش حجم)`;
  }
  return `فرمت ${formatLabel} (${opt})`;
}

async function decodeImageSource(
  file: File
): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  // Prefer createImageBitmap (faster off-main-thread decoding + honors EXIF orientation)
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => {
          try {
            bitmap.close();
          } catch {
            // ignore
          }
        },
      };
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    const cleanup = () => URL.revokeObjectURL(objectUrl);

    img.onerror = () => {
      cleanup();
      reject(
        new Error(
          'تصویر انتخاب‌شده توسط مرورگر قابل خواندن نبود. در صورت استفاده از فرمت خاص (مثل HEIC)، فایل را با JPG یا PNG امتحان کنید.'
        )
      );
    };
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup,
      });
    };
    img.src = objectUrl;
  });
}

/**
 * Converts and optimizes any uploaded image file into WebP (with safe fallback)
 * while maintaining high sharpness and minimal file weight for storefront display.
 */
export async function optimizeImageFileToWebp(
  file: File,
  options: OptimizeImageOptions = {}
): Promise<OptimizedImageResult> {
  const {
    maxWidth = 1080,
    maxHeight = 1080,
    initialQuality = 0.85,
    minQuality = 0.66,
    targetMaxBytes = 120 * 1024,
    preserveAlpha = false,
    maxInputBytes = DEFAULT_MAX_INPUT_BYTES,
  } = options;

  const mimeLower = String(file.type || '').toLowerCase();
  const isImageByMime = mimeLower.startsWith('image/');
  const isImageByExt = KNOWN_IMAGE_EXT_RE.test(file.name || '');

  if (!isImageByMime && !isImageByExt) {
    throw new Error('فایل انتخاب‌شده یک تصویر معتبر نیست. لطفاً فایل تصویری انتخاب نمایید.');
  }
  if (file.size > maxInputBytes) {
    throw new Error(
      `حجم فایل تصویر بیش از حد مجاز (${toPersianDigits(Math.round(maxInputBytes / (1024 * 1024)))} مگابایت) است.`
    );
  }

  const decoded = await decodeImageSource(file);
  try {
    let targetW = decoded.width;
    let targetH = decoded.height;
    if (targetW > maxWidth || targetH > maxHeight) {
      const ratio = Math.min(maxWidth / targetW, maxHeight / targetH);
      targetW = Math.max(1, Math.round(targetW * ratio));
      targetH = Math.max(1, Math.round(targetH * ratio));
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('مرورگر از پردازش و تبدیل تصویر پشتیبانی نمی‌کند.');
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const keepTransparency =
      preserveAlpha &&
      (mimeLower === 'image/png' ||
        mimeLower === 'image/webp' ||
        mimeLower === 'image/avif' ||
        mimeLower === 'image/gif' ||
        /\.(png|webp|avif|gif)$/i.test(file.name || ''));

    if (!keepTransparency) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.drawImage(decoded.source, 0, 0, targetW, targetH);

    // Probe WebP encoder support in this browser
    const firstWebp = canvas.toDataURL('image/webp', initialQuality);
    const supportsWebp = firstWebp.startsWith('data:image/webp');

    let bestDataUrl: string;
    let outputFormat: 'webp' | 'jpeg' | 'png';

    if (supportsWebp) {
      outputFormat = 'webp';
      bestDataUrl = firstWebp;
      let currentBytes = estimateDataUrlBytes(bestDataUrl);
      let q = initialQuality;

      // Adaptively step quality slightly down only if image exceeds target byte ceiling
      while (currentBytes > targetMaxBytes && q - 0.05 >= minQuality) {
        q = Number((q - 0.05).toFixed(2));
        const candidate = canvas.toDataURL('image/webp', q);
        if (!candidate.startsWith('data:image/webp')) break;
        bestDataUrl = candidate;
        currentBytes = estimateDataUrlBytes(candidate);
      }
    } else {
      outputFormat = keepTransparency ? 'png' : 'jpeg';
      const fallbackMime = keepTransparency ? 'image/png' : 'image/jpeg';
      bestDataUrl = canvas.toDataURL(fallbackMime, initialQuality);
      if (outputFormat === 'jpeg') {
        let currentBytes = estimateDataUrlBytes(bestDataUrl);
        let q = initialQuality;
        while (currentBytes > targetMaxBytes && q - 0.05 >= minQuality) {
          q = Number((q - 0.05).toFixed(2));
          bestDataUrl = canvas.toDataURL('image/jpeg', q);
          currentBytes = estimateDataUrlBytes(bestDataUrl);
        }
      }
    }

    const optimizedBytes = estimateDataUrlBytes(bestDataUrl);
    const savingsPercent =
      file.size > 0 ? Math.max(0, Math.round(((file.size - optimizedBytes) / file.size) * 100)) : 0;

    return {
      dataUrl: bestDataUrl,
      originalBytes: file.size,
      optimizedBytes,
      width: targetW,
      height: targetH,
      format: outputFormat,
      savingsPercent,
    };
  } finally {
    decoded.cleanup();
  }
}
