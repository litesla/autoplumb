import {
  collection,
  doc,
  getDocs,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { deleteObject, ref } from 'firebase/storage';
import { auth, db, handleFirestoreError, OperationType, storage } from '../lib/firebase';
import { invalidateProductsCache, patchCachedProducts } from '../lib/supabaseClient';
import {
  classifyImageSource,
  deduplicateImageUrls,
  normalizeImageUrl,
  splitProductImageUrls,
} from './photoStorageService';
import { pickLeastUsedCuratedFallback } from './productImageService';
import { ADMIN_EMAILS } from '../config/adminConfig';

export const MAINTENANCE_ADMIN_EMAILS = ADMIN_EMAILS;

export type PhotoMergeStrategy = 'diversify_and_clean' | 'consolidate_only';

export interface ScannedProductPhotoDoc {
  id: string;
  name: string;
  article: string;
  category: string;
  brand: string;
  type: 'auto' | 'plumbing';
  price: number;
  stock: number;
  specs: any;
  rawImageField: string;
  rawImageUrlField: string;
  hasImagesArrayField: boolean;
  rawImagesArray: string[];
  canonicalArray: string[];
  canonicalString: string;
  arraySignature: string;
  hasInternalDuplicates: boolean;
  internalDuplicateDelta: number;
  storagePaths: string[];
  storageHashes: string[];
  sourceTypes: Array<'storage' | 'local' | 'inline' | 'external' | 'none'>;
  photoApproved: boolean;
  score: number;
}

export interface PhotoArrayCluster {
  clusterKey: string;
  photoArray: string[];
  canonicalString: string;
  storagePaths: string[];
  sourceType: 'storage' | 'local' | 'inline' | 'external' | 'mixed';
  primaryEntry: ScannedProductPhotoDoc;
  duplicateEntries: ScannedProductPhotoDoc[];
  entries: ScannedProductPhotoDoc[];
}

export interface DuplicateStorageHashGroup {
  hash: string;
  canonicalStoragePath: string;
  canonicalStorageUrl: string;
  redundantPaths: Array<{ path: string; url: string; affectedDocIds: string[] }>;
}

export interface PhotoArrayScanReport {
  totalScanned: number;
  productsWithPhotos: number;
  productsWithoutPhotos: number;
  identicalClusters: PhotoArrayCluster[];
  affectedDuplicateProducts: number;
  internalCleanupDocs: ScannedProductPhotoDoc[];
  duplicateStorageHashGroups: DuplicateStorageHashGroup[];
  totalRedundantRefs: number;
  firebaseStorageRefsCount: number;
  allDocs: ScannedProductPhotoDoc[];
  globalUrlFrequencyMap: Map<string, number>;
  scannedAt: string;
}

export interface PhotoMergeResult {
  updatedDocs: number;
  cleanedClusters: number;
  cleanedInternalDocs: number;
  removedDuplicateRefs: number;
  deletedStoragePaths: string[];
  storageWarnings: string[];
  skippedDocs: number;
  stopped: boolean;
}

export function isAuthorizedMaintenanceAdmin(email?: string | null): boolean {
  if (!email) return false;
  return MAINTENANCE_ADMIN_EMAILS.includes(email.toLowerCase().trim());
}

/**
 * Extracts a Firebase Storage object path (e.g., `products/123/abc123.jpg`) from a download URL or gs:// URI.
 */
export function extractFirebaseStoragePath(url?: string | null): string | null {
  const trimmed = (url || '').trim();
  if (!trimmed) return null;

  // gs://bucket/path/to/file.jpg
  if (trimmed.startsWith('gs://')) {
    const withoutScheme = trimmed.slice(5);
    const slashIdx = withoutScheme.indexOf('/');
    return slashIdx >= 0 ? withoutScheme.slice(slashIdx + 1) : null;
  }

  // https://firebasestorage.googleapis.com/v0/b/<bucket>/o/<encodedPath>?alt=media&token=...
  const fbApiMatch = trimmed.match(/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/([^?#]+)/i);
  if (fbApiMatch?.[1]) {
    try {
      return decodeURIComponent(fbApiMatch[1]);
    } catch {
      return fbApiMatch[1];
    }
  }

  // https://storage.googleapis.com/<bucket>/<path>
  const gcsMatch = trimmed.match(/storage\.googleapis\.com\/[^/]+\/([^?#]+)/i);
  if (gcsMatch?.[1]) {
    try {
      return decodeURIComponent(gcsMatch[1]);
    } catch {
      return gcsMatch[1];
    }
  }

  // https://<bucket>.firebasestorage.app/o/<encodedPath>
  const fbAppMatch = trimmed.match(/firebasestorage\.app\/(?:v0\/b\/[^/]+\/)?o\/([^?#]+)/i);
  if (fbAppMatch?.[1]) {
    try {
      return decodeURIComponent(fbAppMatch[1]);
    } catch {
      return fbAppMatch[1];
    }
  }

  return null;
}

/**
 * Extracts deterministic content hash from uploaded Storage paths (`products/{folder}/{hash}.jpg`).
 */
export function extractStorageFileHash(storagePathOrUrl?: string | null): string | null {
  const path = extractFirebaseStoragePath(storagePathOrUrl) || (storagePathOrUrl || '').trim();
  if (!path) return null;
  const match = path.match(/(?:^|\/)([a-f0-9]{12,64})\.(?:jpg|jpeg|png|webp)$/i);
  return match?.[1]?.toLowerCase() || null;
}

/**
 * Extracts and normalizes a product document's photo array across `images[]`, `image_url`, and `image`.
 */
export function extractDocumentPhotoArray(rawData: Record<string, any>): {
  rawImageField: string;
  rawImageUrlField: string;
  hasImagesArrayField: boolean;
  rawImagesArray: string[];
  canonicalArray: string[];
  canonicalString: string;
  hasInternalDuplicates: boolean;
  internalDuplicateDelta: number;
} {
  const rawImageField = typeof rawData.image === 'string' ? rawData.image.trim() : '';
  const rawImageUrlField = typeof rawData.image_url === 'string' ? rawData.image_url.trim() : '';
  const hasImagesArrayField = Array.isArray(rawData.images);
  const rawImagesArray = hasImagesArrayField
    ? rawData.images
        .filter((item: unknown): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item: string) => item.trim())
    : [];

  const tokensFromImages = rawImagesArray.flatMap((entry) => splitProductImageUrls(entry));
  const tokensFromImageUrl = splitProductImageUrls(rawImageUrlField);
  const tokensFromImage = splitProductImageUrls(rawImageField);

  // Merge tokens preserving priority order: explicit images[] -> image_url -> image
  const allRawTokens = [...tokensFromImages, ...tokensFromImageUrl, ...tokensFromImage];
  const canonicalArray = deduplicateImageUrls(allRawTokens);
  const canonicalString = canonicalArray.join(', ');

  // Detect internal duplicate entries, Drive/imgres wrappers, or mismatched fields
  const uniquePerFieldIssue =
    tokensFromImages.length > deduplicateImageUrls(tokensFromImages).length ||
    tokensFromImageUrl.length > deduplicateImageUrls(tokensFromImageUrl).length ||
    tokensFromImage.length > deduplicateImageUrls(tokensFromImage).length;

  const fieldMismatch =
    Boolean(rawImageField && rawImageUrlField && rawImageField !== rawImageUrlField) ||
    Boolean(canonicalArray.length > 0 && (!rawImageField || !rawImageUrlField)) ||
    Boolean(
      hasImagesArrayField &&
        JSON.stringify(rawImagesArray.map((u) => normalizeImageUrl(u))) !== JSON.stringify(canonicalArray)
    );

  const needsUrlNormalization = allRawTokens.some((t) => normalizeImageUrl(t) !== t);

  const primaryTokenCount = Math.max(
    tokensFromImages.length,
    tokensFromImageUrl.length,
    tokensFromImage.length
  );
  const internalDuplicateDelta = Math.max(0, primaryTokenCount - canonicalArray.length);

  return {
    rawImageField,
    rawImageUrlField,
    hasImagesArrayField,
    rawImagesArray,
    canonicalArray,
    canonicalString,
    hasInternalDuplicates: uniquePerFieldIssue || fieldMismatch || needsUrlNormalization,
    internalDuplicateDelta,
  };
}

function parseSpecsObj(specs: any): Record<string, any> {
  if (!specs) return {};
  if (typeof specs === 'object') return { ...specs };
  if (typeof specs === 'string') {
    try {
      const parsed = JSON.parse(specs);
      return parsed && typeof parsed === 'object' ? parsed : { raw: specs };
    } catch {
      return { raw: specs };
    }
  }
  return {};
}

function isQuotaLikeError(err: any): boolean {
  const msg = String(err?.code || err?.message || err || '').toLowerCase();
  return msg.includes('resource-exhausted') || msg.includes('quota');
}

function formatMaintenanceError(err: any): string {
  const raw = String(err?.message || err || '');
  const lower = raw.toLowerCase();
  if (lower.includes('resource-exhausted') || lower.includes('quota')) {
    return 'Досягнуто денного ліміту Firestore (Quota). Повторіть операцію після скидання ліміту або переходу на Blaze.';
  }
  if (lower.includes('permission-denied') || lower.includes('insufficient permissions')) {
    return `Недостатньо прав Firestore. Увійдіть через Google-акаунт адміністратора (${MAINTENANCE_ADMIN_EMAILS[0]}).`;
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.error) return String(parsed.error);
  } catch {}
  return raw || 'Помилка виконання операції обслуговування.';
}

/**
 * Scans the Firestore `products` collection, parses/normalizes photo arrays,
 * identifies all clusters sharing identical photo arrays, and detects redundant Firebase Storage references.
 */
export async function scanFirestorePhotoArrayDuplicates(options?: {
  onProgress?: (percent: number, status: string) => void;
  stopRef?: { current: boolean };
}): Promise<PhotoArrayScanReport> {
  options?.onProgress?.(10, 'Завантаження колекції products з Firestore...');

  let snap;
  try {
    snap = await getDocs(collection(db, 'products'));
  } catch (err: any) {
    if (isQuotaLikeError(err) && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('firestore-quota-exceeded'));
    }
    try {
      handleFirestoreError(err, OperationType.LIST, 'products');
    } catch (wrappedErr: any) {
      throw new Error(formatMaintenanceError(err || wrappedErr));
    }
  }

  const totalDocs = snap.size;
  options?.onProgress?.(45, `Аналіз фото-масивів у ${totalDocs.toLocaleString('uk-UA')} товарах...`);

  const allDocs: ScannedProductPhotoDoc[] = [];
  const globalUrlFrequencyMap = new Map<string, number>();
  const signatureMap = new Map<string, ScannedProductPhotoDoc[]>();
  const storageHashUsage = new Map<string, Map<string, { path: string; url: string; docIds: string[] }>>();
  const internalCleanupDocs: ScannedProductPhotoDoc[] = [];

  let productsWithPhotos = 0;
  let productsWithoutPhotos = 0;

  let idx = 0;
  snap.forEach((docSnap) => {
    if (options?.stopRef?.current) return;
    idx++;
    const d = docSnap.data() || {};
    const name = String(d.name || docSnap.id).trim();
    const type: 'auto' | 'plumbing' = d.type === 'plumbing' ? 'plumbing' : 'auto';
    const price = Number(d.price ?? 0);
    const stock = Number(d.stock ?? 0);
    const article = String(d.article || '').trim();
    const category = String(d.category || '').trim();
    const brand = String(d.brand || '').trim();

    const parsed = extractDocumentPhotoArray(d);
    const hasPhotos = parsed.canonicalArray.length > 0;
    if (hasPhotos) productsWithPhotos++;
    else productsWithoutPhotos++;

    const specsObj = parseSpecsObj(d.specs);
    const photoApproved = Boolean(specsObj.photoApproved);

    const storagePaths: string[] = [];
    const storageHashes: string[] = [];
    const sourceTypes: Array<'storage' | 'local' | 'inline' | 'external' | 'none'> = [];

    parsed.canonicalArray.forEach((url) => {
      globalUrlFrequencyMap.set(url, (globalUrlFrequencyMap.get(url) || 0) + 1);
      const srcType = classifyImageSource(url);
      sourceTypes.push(srcType);

      const sp = extractFirebaseStoragePath(url);
      if (sp) {
        storagePaths.push(sp);
        const h = extractStorageFileHash(sp);
        if (h) {
          storageHashes.push(h);
          if (!storageHashUsage.has(h)) storageHashUsage.set(h, new Map());
          const pathMap = storageHashUsage.get(h)!;
          const existing = pathMap.get(sp) || { path: sp, url, docIds: [] };
          existing.docIds.push(docSnap.id);
          pathMap.set(sp, existing);
        }
      }
    });

    let score = 0;
    if (photoApproved) score += 20;
    if (parsed.canonicalArray.some((u) => classifyImageSource(u) === 'storage')) score += 10;
    if (parsed.canonicalArray.some((u) => classifyImageSource(u) === 'local')) score += 6;
    if (stock > 0) score += 3;
    if (article.length > 0) score += 2;
    if (String(d.description || '').trim().length > 15) score += 1;

    const arraySignature = parsed.canonicalArray.length > 0 ? JSON.stringify(parsed.canonicalArray) : '';

    const scannedDoc: ScannedProductPhotoDoc = {
      id: docSnap.id,
      name,
      article,
      category,
      brand,
      type,
      price: Number.isFinite(price) && price >= 0 ? price : 0,
      stock: Number.isFinite(stock) ? stock : 0,
      specs: d.specs,
      rawImageField: parsed.rawImageField,
      rawImageUrlField: parsed.rawImageUrlField,
      hasImagesArrayField: parsed.hasImagesArrayField,
      rawImagesArray: parsed.rawImagesArray,
      canonicalArray: parsed.canonicalArray,
      canonicalString: parsed.canonicalString,
      arraySignature,
      hasInternalDuplicates: parsed.hasInternalDuplicates,
      internalDuplicateDelta: parsed.internalDuplicateDelta,
      storagePaths,
      storageHashes,
      sourceTypes,
      photoApproved,
      score,
    };

    allDocs.push(scannedDoc);

    if (scannedDoc.hasInternalDuplicates) {
      internalCleanupDocs.push(scannedDoc);
    }

    if (arraySignature) {
      const bucket = signatureMap.get(arraySignature) || [];
      bucket.push(scannedDoc);
      signatureMap.set(arraySignature, bucket);
    }

    if (idx % 1000 === 0 && totalDocs > 0) {
      const pct = 45 + Math.round((idx / totalDocs) * 40);
      options?.onProgress?.(pct, `Опрацьовано ${idx.toLocaleString('uk-UA')} з ${totalDocs.toLocaleString('uk-UA')}...`);
    }
  });

  options?.onProgress?.(90, 'Групування ідентичних фото-масивів та перевірка Storage...');

  const identicalClusters: PhotoArrayCluster[] = [];
  let affectedDuplicateProducts = 0;
  let firebaseStorageRefsCount = 0;

  signatureMap.forEach((entries, clusterKey) => {
    if (entries.length < 2) return;
    const sorted = [...entries].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    const primaryEntry = sorted[0];
    const duplicateEntries = sorted.slice(1);
    affectedDuplicateProducts += duplicateEntries.length;

    const uniqueSourceTypes = Array.from(new Set(primaryEntry.sourceTypes.filter((s) => s !== 'none')));
    const sourceType: PhotoArrayCluster['sourceType'] =
      uniqueSourceTypes.length === 0
        ? 'external'
        : uniqueSourceTypes.length === 1
        ? uniqueSourceTypes[0]
        : 'mixed';

    firebaseStorageRefsCount += primaryEntry.storagePaths.length * entries.length;

    identicalClusters.push({
      clusterKey,
      photoArray: primaryEntry.canonicalArray,
      canonicalString: primaryEntry.canonicalString,
      storagePaths: primaryEntry.storagePaths,
      sourceType,
      primaryEntry,
      duplicateEntries,
      entries: sorted,
    });
  });

  identicalClusters.sort((a, b) => b.entries.length - a.entries.length);

  // Identify duplicate Storage files sharing exact SHA-256 content hash under different paths
  const duplicateStorageHashGroups: DuplicateStorageHashGroup[] = [];
  storageHashUsage.forEach((pathMap, hash) => {
    if (pathMap.size < 2) return;
    const variants = Array.from(pathMap.values()).sort((a, b) => b.docIds.length - a.docIds.length);
    const canonical = variants[0];
    duplicateStorageHashGroups.push({
      hash,
      canonicalStoragePath: canonical.path,
      canonicalStorageUrl: canonical.url,
      redundantPaths: variants.slice(1).map((v) => ({
        path: v.path,
        url: v.url,
        affectedDocIds: v.docIds,
      })),
    });
  });

  const internalRedundantCount = internalCleanupDocs.reduce(
    (sum, docItem) => sum + Math.max(1, docItem.internalDuplicateDelta),
    0
  );

  const totalRedundantRefs =
    identicalClusters.reduce((sum, c) => sum + c.duplicateEntries.length * c.photoArray.length, 0) +
    internalRedundantCount +
    duplicateStorageHashGroups.reduce((sum, g) => sum + g.redundantPaths.length, 0);

  options?.onProgress?.(100, 'Сканування завершено.');

  return {
    totalScanned: allDocs.length,
    productsWithPhotos,
    productsWithoutPhotos,
    identicalClusters,
    affectedDuplicateProducts,
    internalCleanupDocs,
    duplicateStorageHashGroups,
    totalRedundantRefs,
    firebaseStorageRefsCount,
    allDocs,
    globalUrlFrequencyMap,
    scannedAt: new Date().toISOString(),
  };
}

function buildRuleCompliantProductPatch(
  entry: ScannedProductPhotoDoc,
  nextUrls: string[],
  markApproved: boolean,
  nowIso: string
): Record<string, any> {
  const cleanUrls = deduplicateImageUrls(nextUrls);
  const canonicalStr = cleanUrls.join(', ');

  const safeName = (entry.name && entry.name.trim().length > 0 ? entry.name.trim() : `Товар ${entry.id.slice(0, 40)}`).slice(0, 195);
  const safePrice = typeof entry.price === 'number' && Number.isFinite(entry.price) && entry.price >= 0 ? entry.price : 0;
  const safeType = entry.type === 'plumbing' ? 'plumbing' : 'auto';
  const safeBrand = typeof entry.brand === 'string' ? entry.brand.trim().slice(0, 95) : '';
  const safeCategory = typeof entry.category === 'string' ? entry.category.trim().slice(0, 95) : '';

  const payload: Record<string, any> = {
    image: canonicalStr,
    image_url: canonicalStr,
    name: safeName,
    price: safePrice,
    type: safeType,
    brand: safeBrand,
    category: safeCategory,
    updated_at: serverTimestamp(),
  };

  if (entry.hasImagesArrayField) {
    payload.images = cleanUrls;
  }

  if (markApproved && cleanUrls.length > 0) {
    const specsObj = parseSpecsObj(entry.specs);
    specsObj.photoApproved = true;
    specsObj.photoApprovedAt = nowIso;
    payload.specs = JSON.stringify(specsObj);
  }

  return payload;
}

/**
 * Merges / cleans up duplicate photo array references in Firestore `products`
 * and removes unreferenced duplicate Firebase Storage objects.
 */
export async function mergePhotoArrayDuplicates(
  report: PhotoArrayScanReport,
  options?: {
    strategy?: PhotoMergeStrategy;
    deleteOrphanedStorage?: boolean;
    markApproved?: boolean;
    onProgress?: (percent: number, status: string) => void;
    stopRef?: { current: boolean };
  }
): Promise<PhotoMergeResult> {
  const currentEmail = auth.currentUser?.email || null;
  if (!isAuthorizedMaintenanceAdmin(currentEmail)) {
    throw new Error(
      `Для очищення посилань у Firestore та Firebase Storage потрібна авторизація адміністратора (${MAINTENANCE_ADMIN_EMAILS[0]}).`
    );
  }

  const strategy: PhotoMergeStrategy = options?.strategy || 'diversify_and_clean';
  const deleteOrphanedStorage = options?.deleteOrphanedStorage !== false;
  const markApproved = options?.markApproved === true;
  const nowIso = new Date().toISOString();

  // Map redundant Storage URLs (same SHA-256 hash in different folders) to a single canonical Storage URL
  const redundantStorageUrlToCanonical = new Map<string, string>();
  report.duplicateStorageHashGroups.forEach((group) => {
    group.redundantPaths.forEach((rp) => {
      redundantStorageUrlToCanonical.set(rp.url, group.canonicalStorageUrl);
    });
  });

  const remapRedundantStorage = (urls: string[]): string[] =>
    deduplicateImageUrls(urls.map((u) => redundantStorageUrlToCanonical.get(u) || u));

  // Track final desired URL array per product id across the whole catalog (so orphan Storage detection is exact)
  const desiredArrayByDocId = new Map<string, string[]>();
  report.allDocs.forEach((d) => {
    desiredArrayByDocId.set(d.id, [...d.canonicalArray]);
  });

  const pendingDocsMap = new Map<string, { entry: ScannedProductPhotoDoc; nextUrls: string[] }>();
  const rotationMap = new Map<string, number>(report.globalUrlFrequencyMap);

  let cleanedClusters = 0;
  let removedDuplicateRefs = 0;

  // 1. Process identical photo array clusters
  for (const cluster of report.identicalClusters) {
    let clusterTouched = false;
    const primaryCanonical = remapRedundantStorage(cluster.primaryEntry.canonicalArray);

    if (
      cluster.primaryEntry.hasInternalDuplicates ||
      JSON.stringify(primaryCanonical) !== JSON.stringify(cluster.primaryEntry.canonicalArray)
    ) {
      pendingDocsMap.set(cluster.primaryEntry.id, {
        entry: cluster.primaryEntry,
        nextUrls: primaryCanonical,
      });
      desiredArrayByDocId.set(cluster.primaryEntry.id, primaryCanonical);
      clusterTouched = true;
    }

    for (const dupEntry of cluster.duplicateEntries) {
      let nextUrls: string[];
      if (strategy === 'diversify_and_clean') {
        const diversifiedUrl = pickLeastUsedCuratedFallback(
          dupEntry.name,
          dupEntry.type,
          dupEntry.category,
          dupEntry.id,
          rotationMap
        );
        nextUrls = diversifiedUrl ? [diversifiedUrl] : remapRedundantStorage(dupEntry.canonicalArray);
        removedDuplicateRefs += Math.max(1, dupEntry.canonicalArray.length);
      } else {
        // consolidate_only: keep single canonical deduplicated Storage/URL reference and clean multi-slot array clones
        nextUrls = primaryCanonical.slice(0, 1);
        if (dupEntry.canonicalArray.length > 1) {
          removedDuplicateRefs += dupEntry.canonicalArray.length - 1;
        }
      }

      const nextString = nextUrls.join(', ');
      const changed =
        dupEntry.hasInternalDuplicates ||
        nextString !== dupEntry.canonicalString ||
        dupEntry.rawImageField !== nextString ||
        dupEntry.rawImageUrlField !== nextString ||
        (dupEntry.hasImagesArrayField &&
          JSON.stringify(dupEntry.rawImagesArray) !== JSON.stringify(nextUrls));

      if (changed) {
        pendingDocsMap.set(dupEntry.id, { entry: dupEntry, nextUrls });
        desiredArrayByDocId.set(dupEntry.id, nextUrls);
        clusterTouched = true;
      }
    }

    if (clusterTouched) cleanedClusters++;
  }

  // 2. Process any remaining documents with internal array duplicates, Drive wrappers, or redundant storage paths
  let cleanedInternalDocs = 0;
  for (const docItem of report.allDocs) {
    if (pendingDocsMap.has(docItem.id)) continue;
    const remapped = remapRedundantStorage(docItem.canonicalArray);
    const hasStorageRemap = JSON.stringify(remapped) !== JSON.stringify(docItem.canonicalArray);

    if (docItem.hasInternalDuplicates || hasStorageRemap) {
      pendingDocsMap.set(docItem.id, {
        entry: docItem,
        nextUrls: remapped,
      });
      desiredArrayByDocId.set(docItem.id, remapped);
      cleanedInternalDocs++;
      removedDuplicateRefs += Math.max(1, docItem.internalDuplicateDelta);
    }
  }

  const updatesList = Array.from(pendingDocsMap.values());
  const BATCH_LIMIT = 100;
  let updatedDocs = 0;
  let skippedDocs = 0;
  let stopped = false;
  let fatalError: string | null = null;
  const committedDocIds = new Set<string>();

  if (updatesList.length > 0) {
    options?.onProgress?.(5, `Оновлення ${updatesList.length.toLocaleString('uk-UA')} товарів у Firestore...`);
  }

  for (let i = 0; i < updatesList.length; i += BATCH_LIMIT) {
    if (options?.stopRef?.current) {
      stopped = true;
      break;
    }

    const slice = updatesList.slice(i, i + BATCH_LIMIT);
    const batch = writeBatch(db);
    const slicePayloads: Array<{ id: string; payload: Record<string, any> }> = [];

    for (const item of slice) {
      const payload = buildRuleCompliantProductPatch(item.entry, item.nextUrls, markApproved, nowIso);
      batch.update(doc(db, 'products', item.entry.id), payload);
      slicePayloads.push({ id: item.entry.id, payload });
    }

    try {
      await batch.commit();
      slicePayloads.forEach((s) => committedDocIds.add(s.id));
      updatedDocs += slicePayloads.length;
    } catch (batchErr: any) {
      if (isQuotaLikeError(batchErr)) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('firestore-quota-exceeded'));
        }
        fatalError = `Досягнуто ліміту записів Firestore (Quota). Оновлено ${updatedDocs} з ${updatesList.length} записів.`;
        break;
      }

      // Per-document fallback so one legacy bad doc doesn't block the chunk
      for (const single of slicePayloads) {
        if (options?.stopRef?.current) {
          stopped = true;
          break;
        }
        try {
          await updateDoc(doc(db, 'products', single.id), single.payload);
          committedDocIds.add(single.id);
          updatedDocs++;
        } catch (singleErr: any) {
          if (isQuotaLikeError(singleErr)) {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('firestore-quota-exceeded'));
            }
            fatalError = `Досягнуто ліміту записів Firestore (Quota). Оновлено ${updatedDocs} з ${updatesList.length} записів.`;
            break;
          }
          skippedDocs++;
        }
      }
      if (fatalError || stopped) break;
    }

    const pct = Math.min(85, Math.round(((updatedDocs + skippedDocs) / updatesList.length) * 85));
    options?.onProgress?.(pct, `Оновлено ${updatedDocs} з ${updatesList.length} карток у Firestore...`);
  }

  // 3. Clean up orphaned Firebase Storage objects that are no longer referenced by any surviving product
  const deletedStoragePaths: string[] = [];
  const storageWarnings: string[] = [];

  if (deleteOrphanedStorage && !fatalError && !stopped) {
    const originalStoragePaths = new Set<string>();
    report.allDocs.forEach((d) => d.storagePaths.forEach((sp) => originalStoragePaths.add(sp)));

    // Recompute surviving references from committed changes + untouched docs
    const survivingStoragePaths = new Set<string>();
    report.allDocs.forEach((d) => {
      const effectiveUrls = committedDocIds.has(d.id)
        ? desiredArrayByDocId.get(d.id) || []
        : d.canonicalArray;
      effectiveUrls.forEach((u) => {
        const sp = extractFirebaseStoragePath(u);
        if (sp) survivingStoragePaths.add(sp);
      });
    });

    const orphanedPaths = Array.from(originalStoragePaths).filter(
      (sp) => sp.startsWith('products/') && !survivingStoragePaths.has(sp)
    );

    if (orphanedPaths.length > 0) {
      options?.onProgress?.(90, `Очищення ${orphanedPaths.length} невикористаних файлів у Firebase Storage...`);
      for (const path of orphanedPaths) {
        try {
          await deleteObject(ref(storage, path));
          deletedStoragePaths.push(path);
        } catch (storageErr: any) {
          const msg = String(storageErr?.code || storageErr?.message || storageErr);
          if (msg.includes('object-not-found')) {
            deletedStoragePaths.push(path);
          } else {
            storageWarnings.push(`${path}: ${msg}`);
          }
        }
      }
    }
  }

  if (committedDocIds.size > 0) {
    const cachePatches = new Map<string, Record<string, any>>();
    committedDocIds.forEach((docId) => {
      const pending = pendingDocsMap.get(docId);
      if (!pending) return;
      const str = pending.nextUrls.join(', ');
      cachePatches.set(docId, {
        image: str,
        image_url: str,
      });
    });
    if (cachePatches.size > 0) {
      await patchCachedProducts(cachePatches);
    } else {
      await invalidateProductsCache();
    }
    try {
      localStorage.removeItem('autoplumb_db_products_count_v1');
    } catch {}
  }

  if (fatalError) {
    throw new Error(fatalError);
  }

  options?.onProgress?.(100, 'Обслуговування завершено!');

  return {
    updatedDocs,
    cleanedClusters,
    cleanedInternalDocs,
    removedDuplicateRefs,
    deletedStoragePaths,
    storageWarnings,
    skippedDocs,
    stopped,
  };
}
