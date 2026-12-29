import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { storage, auth } from '../lib/firebase';

export interface ProcessedImageUploadResult {
  url: string;
  source: 'firebase-storage' | 'inline-compressed';
  hash: string;
  bytes: number;
  width: number;
  height: number;
}

const IMAGE_SPLIT_REGEX = /,(?=\s*(?:https?:|data:|\/))/i;

/**
 * Splits a product image string into individual clean URLs, preserving CDN query commas
 * and supporting local `/images/...`, `https://...`, and `data:...` URLs.
 */
export function splitProductImageUrls(value?: string | null): string[] {
  if (!value) return [];
  return String(value)
    .split(IMAGE_SPLIT_REGEX)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Builds quota-friendly Firestore image fields:
 * - For normal HTTPS/relative URLs (~80-200 bytes): populates image, image_url, and images for full compatibility.
 * - For inline `data:image/...` strings: stores ONLY a single copy in `image` (sets `image_url: ''` and `images: []`)
 *   to avoid tripling Firestore document size & storage quota (normalizeDoc reads `image_url || image`).
 */
export function buildCompactImageFields(rawUrl?: string | null): {
  image: string;
  image_url: string;
  images: string[];
} {
  const clean = String(rawUrl || '').trim();
  if (!clean) {
    return { image: '', image_url: '', images: [] };
  }
  if (clean.startsWith('data:')) {
    return { image: clean, image_url: '', images: [] };
  }
  return {
    image: clean,
    image_url: clean,
    images: splitProductImageUrls(clean),
  };
}

/**
 * Normalizes Google Drive / Google Images wrapper links and removes duplicate URLs
 * while preserving the original order.
 */
export function normalizeImageUrl(rawUrl: string): string {
  const clean = (rawUrl || '').trim();
  if (!clean) return '';

  // 1. Google Drive sharing links -> direct view URL
  const gdFileIdMatch =
    clean.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) ||
    clean.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (clean.includes('drive.google.com') && gdFileIdMatch?.[1]) {
    return `https://drive.google.com/uc?export=view&id=${gdFileIdMatch[1]}`;
  }

  // 2. Google Images `/imgres?imgurl=...`
  if (clean.includes('google.') && clean.includes('/imgres')) {
    try {
      const urlObj = new URL(clean);
      const imgUrlParam = urlObj.searchParams.get('imgurl');
      if (imgUrlParam) {
        return decodeURIComponent(imgUrlParam);
      }
    } catch {
      const regexMatch = clean.match(/[?&]imgurl=([^&]+)/);
      if (regexMatch?.[1]) {
        return decodeURIComponent(regexMatch[1]);
      }
    }
  }

  return clean;
}

/**
 * Normalizes and deduplicates a comma-separated image string or array of URLs.
 */
export function deduplicateImageUrls(input: string | string[]): string[] {
  const list = Array.isArray(input) ? input : splitProductImageUrls(input);
  const seen = new Set<string>();
  const unique: string[] = [];

  for (const item of list) {
    const normalized = normalizeImageUrl(item);
    if (!normalized) continue;
    const dedupeKey = normalized.startsWith('data:')
      ? normalized
      : normalized.replace(/#.*$/, '');
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      unique.push(normalized);
    }
  }

  return unique;
}

export function formatDeduplicatedImageString(input: string | string[]): string {
  return deduplicateImageUrls(input).join(', ');
}

/**
 * Detects where a photo URL is hosted so the product editor can display clear status badges.
 */
export function classifyImageSource(
  url?: string | null
): 'storage' | 'local' | 'inline' | 'external' | 'none' {
  const trimmed = (url || '').trim();
  if (!trimmed) return 'none';
  if (trimmed.startsWith('data:image/')) return 'inline';
  if (trimmed.startsWith('/images/') || trimmed.startsWith('/assets/')) return 'local';
  if (
    trimmed.includes('firebasestorage.googleapis.com') ||
    trimmed.includes('firebasestorage.app') ||
    trimmed.includes('storage.googleapis.com')
  ) {
    return 'storage';
  }
  return 'external';
}

async function computeBlobSha256Hex(blob: Blob): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const buf = await blob.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest))
        .slice(0, 12)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback below
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function compressFileToCanvas(
  file: File,
  options: { maxDim: number; quality: number }
): Promise<{ blob: Blob; dataUrl: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Не вдалося прочитати файл зображення.'));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error('Вибраний файл не є коректним зображенням.'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let { width, height } = img;
        const { maxDim, quality } = options;

        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.max(1, Math.round((height * maxDim) / width));
            width = maxDim;
          } else {
            width = Math.max(1, Math.round((width * maxDim) / height));
            height = maxDim;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Браузер не підтримує 2D обробку полотна.'));
          return;
        }

        // Fill clean white background so transparent PNG/WebP convert cleanly to JPEG
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        canvas.toBlob(
          (blob) => {
            if (blob) {
              resolve({ blob, dataUrl, width, height });
            } else {
              // Convert dataUrl to Blob manually as fallback
              fetch(dataUrl)
                .then((r) => r.blob())
                .then((fallbackBlob) => resolve({ blob: fallbackBlob, dataUrl, width, height }))
                .catch(() => reject(new Error('Помилка формування файлу зображення.')));
            }
          },
          'image/jpeg',
          quality
        );
      };
      img.src = String(e.target?.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

// Circuit breaker: if Firebase Storage is unavailable/CORS-blocked, skip repeated timeouts for 10 min
let firebaseStorageUnavailableUntil = 0;

/**
 * Compresses an uploaded image file, hashes its content to prevent duplicate files,
 * uploads it to Firebase Storage (`products/{hash}.jpg`) when authenticated & writable,
 * and falls back cleanly to a compact inline JPEG data URL (< 220 KB) if Storage rules/CORS block the upload.
 */
export async function uploadProcessedProductImage(
  file: File,
  productId?: string | number,
  onStageChange?: (stage: 'compressing' | 'uploading' | 'optimizing') => void
): Promise<ProcessedImageUploadResult> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Будь ласка, виберіть файл зображення (JPG, PNG, WebP).');
  }

  onStageChange?.('compressing');
  const hq = await compressFileToCanvas(file, { maxDim: 960, quality: 0.84 });
  const hash = await computeBlobSha256Hex(hq.blob);

  // Try uploading to Firebase Storage first when user has an active Firebase session & Storage is healthy
  if (auth.currentUser && Date.now() >= firebaseStorageUnavailableUntil) {
    try {
      onStageChange?.('uploading');
      const safeFolder = productId ? String(productId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'shared' : 'shared';
      // Deterministic hash path prevents duplicate copies of the exact same photo in Storage
      const storageRef = ref(storage, `products/${safeFolder}/${hash}.jpg`);

      await withTimeout(
        uploadBytes(storageRef, hq.blob, {
          contentType: 'image/jpeg',
          cacheControl: 'public,max-age=31536000',
        }),
        3000,
        'Firebase Storage upload'
      );

      const downloadUrl = await withTimeout(getDownloadURL(storageRef), 2500, 'Firebase Storage URL');
      if (downloadUrl) {
        return {
          url: downloadUrl,
          source: 'firebase-storage',
          hash,
          bytes: hq.blob.size,
          width: hq.width,
          height: hq.height,
        };
      }
    } catch (storageErr) {
      firebaseStorageUnavailableUntil = Date.now() + 10 * 60 * 1000;
      console.warn('Firebase Storage unavailable/blocked, switching to instant compact inline fallback:', storageErr);
    }
  }

  // Compact Firestore-safe fallback (< 65 KB to protect Spark 1 GiB storage & fast catalog loads)
  onStageChange?.('optimizing');
  let fallback = hq;
  if (fallback.dataUrl.length > 85_000) {
    fallback = await compressFileToCanvas(file, { maxDim: 560, quality: 0.68 });
  }
  if (fallback.dataUrl.length > 110_000) {
    fallback = await compressFileToCanvas(file, { maxDim: 460, quality: 0.6 });
  }

  return {
    url: fallback.dataUrl,
    source: 'inline-compressed',
    hash,
    bytes: fallback.blob.size,
    width: fallback.width,
    height: fallback.height,
  };
}

export interface WebPhotoCandidate {
  url: string;
  thumbUrl: string;
  title: string;
  width: number;
  height: number;
  domain: string;
  relevanceScore?: number;
  strategy?: string;
}

export interface ImportedWebImageResult extends ProcessedImageUploadResult {
  rawSha256?: string;
  sourceUrl: string;
}

function compressDataUrlToCanvas(
  sourceDataUrl: string,
  options: { maxDim: number; quality: number }
): Promise<{ blob: Blob; dataUrl: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('Не вдалося декодувати зображення.'));
    img.onload = () => {
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;
      if (width <= 0 || height <= 0) {
        reject(new Error('Порожнє зображення.'));
        return;
      }

      if (width > options.maxDim || height > options.maxDim) {
        if (width >= height) {
          height = Math.max(1, Math.round((height * options.maxDim) / width));
          width = options.maxDim;
        } else {
          width = Math.max(1, Math.round((width * options.maxDim) / height));
          height = options.maxDim;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Браузер не підтримує Canvas 2D.'));
        return;
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      const dataUrl = canvas.toDataURL('image/jpeg', options.quality);
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve({ blob, dataUrl, width, height });
          } else {
            fetch(dataUrl)
              .then((r) => r.blob())
              .then((fallbackBlob) => resolve({ blob: fallbackBlob, dataUrl, width, height }))
              .catch(() => reject(new Error('Помилка формування файлу зображення.')));
          }
        },
        'image/jpeg',
        options.quality
      );
    };
    img.src = sourceDataUrl;
  });
}

/**
 * Fast-path processor for a server-fetched dataUrl: avoids extra fetch(dataUrl) -> File -> FileReader round-trips.
 */
export async function processDataUrlToProductImage(
  sourceDataUrl: string,
  productId?: string | number,
  onStageChange?: (stage: 'compressing' | 'uploading' | 'optimizing') => void
): Promise<ProcessedImageUploadResult> {
  onStageChange?.('compressing');
  const hq = await compressDataUrlToCanvas(sourceDataUrl, { maxDim: 820, quality: 0.8 });
  const hash = await computeBlobSha256Hex(hq.blob);

  if (auth.currentUser && Date.now() >= firebaseStorageUnavailableUntil) {
    try {
      onStageChange?.('uploading');
      const safeFolder = productId ? String(productId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'shared' : 'shared';
      const storageRef = ref(storage, `products/${safeFolder}/${hash}.jpg`);

      await withTimeout(
        uploadBytes(storageRef, hq.blob, {
          contentType: 'image/jpeg',
          cacheControl: 'public,max-age=31536000',
        }),
        2800,
        'Firebase Storage upload'
      );

      const downloadUrl = await withTimeout(getDownloadURL(storageRef), 2200, 'Firebase Storage URL');
      if (downloadUrl) {
        return {
          url: downloadUrl,
          source: 'firebase-storage',
          hash,
          bytes: hq.blob.size,
          width: hq.width,
          height: hq.height,
        };
      }
    } catch (storageErr) {
      firebaseStorageUnavailableUntil = Date.now() + 10 * 60 * 1000;
      console.warn('Firebase Storage unavailable/blocked, switching to instant compact inline fallback:', storageErr);
    }
  }

  onStageChange?.('optimizing');
  let fallback = hq;
  if (fallback.dataUrl.length > 80_000) {
    fallback = await compressDataUrlToCanvas(sourceDataUrl, { maxDim: 540, quality: 0.66 });
  }
  if (fallback.dataUrl.length > 105_000) {
    fallback = await compressDataUrlToCanvas(sourceDataUrl, { maxDim: 440, quality: 0.58 });
  }

  return {
    url: fallback.dataUrl,
    source: 'inline-compressed',
    hash,
    bytes: fallback.blob.size,
    width: fallback.width,
    height: fallback.height,
  };
}

/**
 * Downloads a verified public web product photo through the authenticated SSRF-safe server proxy,
 * verifies SHA-256 uniqueness, compresses it, and uploads it into Firebase Storage so it is permanently hosted without hotlink rot or duplicates.
 */
export async function importWebImageToStorage(
  sourceUrl: string,
  productId: string | number,
  authHeaders: Record<string, string>,
  onStageChange?: (stage: 'compressing' | 'uploading' | 'optimizing') => void,
  options?: {
    thumbUrl?: string;
    sessionId?: string;
    excludeHashes?: string[];
    reserve?: boolean;
    signal?: AbortSignal;
  }
): Promise<ImportedWebImageResult> {
  const resp = await fetch('/api/ai/photos/import-web', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    signal: options?.signal,
    body: JSON.stringify({
      url: sourceUrl,
      thumbUrl: options?.thumbUrl || '',
      sessionId: options?.sessionId || '',
      excludeHashes: options?.excludeHashes || [],
      reserve: options?.reserve === true,
    }),
  });

  const data = await resp.json().catch(() => ({}));
  if (resp.status === 409) {
    const dupErr: any = new Error(data?.error || 'Дублікат зображення (SHA-256 вже використано).');
    dupErr.isDuplicate = true;
    dupErr.duplicateHash = data?.duplicateHash;
    throw dupErr;
  }
  if (!resp.ok || !data?.dataUrl) {
    throw new Error(data?.error || `Не вдалося імпортувати зображення (${resp.status})`);
  }

  const uploaded = await processDataUrlToProductImage(data.dataUrl, productId, onStageChange);
  return {
    ...uploaded,
    rawSha256: typeof data.sha256 === 'string' ? data.sha256 : undefined,
    sourceUrl,
  };
}


