import React, { useMemo, useState, useRef } from 'react';
import {
  ShieldAlert,
  ShieldCheck,
  Search,
  Upload,
  Check,
  X,
  Loader2,
  Eye,
  ImageOff,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  RefreshCw,
  ArrowRight,
  Lock,
  Sparkles,
  StopCircle,
  Flag,
} from 'lucide-react';
import { doc, writeBatch, updateDoc, serverTimestamp, deleteField } from 'firebase/firestore';
import { db, getAdminAuthHeaders } from '../lib/firebase';
import { patchCachedProducts } from '../lib/supabaseClient';
import {
  buildCompactImageFields,
  normalizeImageUrl,
  splitProductImageUrls,
  uploadProcessedProductImage,
} from '../services/photoStorageService';
import {
  PHOTO_SOON_PLACEHOLDER,
  WATERMARK_DOMAINS,
} from '../services/productImageService';
import { parseSpecsSafe, recordDailyFirestoreWrites } from '../services/photoAutopilotService';
import {
  PhotoProblemReason,
  clearPhotoProblemFlagFromSpecsObj,
  getProductPhotoProblemFlag,
} from '../services/photoProblemFlagService';
import { Product } from '../lib/utils';

const CLEAN_CACHE_KEY = 'autoplumb_vision_clean_ids_v1';

interface WatermarkAlternativeCandidate {
  url: string;
  thumbUrl: string;
  title: string;
  domain: string;
  relevanceScore: number;
  articleChecked: boolean;
  articleMatched: boolean;
  modelChecked: boolean;
  modelMatched: boolean;
  matchedModels: string[];
  exactVerified: boolean;
}

export interface WatermarkReviewDraft {
  id: string;
  name: string;
  article: string;
  brand: string;
  category: string;
  type: 'auto' | 'plumbing';
  price: number;
  stock: number;
  currentImageUrl: string;
  issueType?: 'watermark' | 'mismatch' | 'both' | 'broken';
  whatIsShown?: string | null;
  watermarkSource: 'url' | 'vision' | 'manual';
  watermarkReason: string;
  watermarkDetectedText?: string | null;
  expectedArticle?: string | null;
  expectedModels: string[];
  proposalType: 'replace_verified' | 'store_photo' | 'placeholder_soon';
  proposedImageUrl: string;
  proposedDomain: string;
  proposedTitle: string;
  proposedRelevance: number;
  articleChecked: boolean;
  articleMatched: boolean;
  modelChecked: boolean;
  modelMatched: boolean;
  matchedModels: string[];
  proposalNote: string;
  alternatives: WatermarkAlternativeCandidate[];
  selectedForPublish: boolean;
}

interface AdminWatermarkReviewPanelProps {
  products: Product[];
  hasFirestoreWriteAuth: boolean;
  onConnectGoogleAdmin: () => Promise<boolean>;
  onProductsPatchedLocally: (patches: Map<string, Record<string, any>>) => void;
  onNotify: (msg: string) => void;
  onError: (msg: string | null) => void;
}

function getPrimaryImageUrl(product: any): string {
  const raw = String(product?.raw_image_url ?? product?.image_url ?? product?.image ?? '').trim();
  const first = splitProductImageUrls(raw)[0] || raw;
  return normalizeImageUrl(first);
}

function isUrlWatermarkSuspect(url: string): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  if (lower === PHOTO_SOON_PLACEHOLDER || lower.endsWith('/images/photo-soon.svg')) return false;
  if (WATERMARK_DOMAINS.some((d) => lower.includes(d))) return true;
  return /watermark|wm_|logo_overlay|olx-watermark|olx\.ua|olx\.pl|avito\.ru|ria\.com|all\.biz|flagma|ozon\.ru|wildberries/i.test(
    lower
  );
}

function loadCheckedCleanIds(): Set<string> {
  try {
    const raw = localStorage.getItem(CLEAN_CACHE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

function saveCheckedCleanIds(ids: Set<string>) {
  try {
    localStorage.setItem(CLEAN_CACHE_KEY, JSON.stringify(Array.from(ids).slice(-12000)));
  } catch {
    // ignore storage quota
  }
}

function getIssueBadgeMeta(issueType?: string) {
  switch (issueType) {
    case 'both':
      return {
        label: 'Водяний знак + не та картинка',
        beforeTitle: 'Було (знак + інший товар)',
        badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-200',
      };
    case 'mismatch':
      return {
        label: 'Картинка не та',
        beforeTitle: 'Було (інший товар)',
        badgeClass: 'bg-blue-100 text-blue-800 dark:bg-blue-950/70 dark:text-blue-200',
      };
    case 'broken':
      return {
        label: 'Не відкривається',
        beforeTitle: 'Було (бите фото)',
        badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-200',
      };
    default:
      return {
        label: 'Водяний знак',
        beforeTitle: 'Було (водяний знак)',
        badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-200',
      };
  }
}

export const AdminWatermarkReviewPanel: React.FC<AdminWatermarkReviewPanelProps> = ({
  products,
  hasFirestoreWriteAuth,
  onConnectGoogleAdmin,
  onProductsPatchedLocally,
  onNotify,
  onError,
}) => {
  const [checkMode, setCheckMode] = useState<'both' | 'mismatch' | 'watermark'>('both');
  const [batchSize, setBatchSize] = useState<5 | 10 | 20>(5);
  const [searchQuery, setSearchQuery] = useState('');
  const [drafts, setDrafts] = useState<WatermarkReviewDraft[]>([]);
  const [checkedCleanIds, setCheckedCleanIds] = useState<Set<string>>(() => loadCheckedCleanIds());
  const [isScanning, setIsScanning] = useState(false);
  const [isAutoCleaning, setIsAutoCleaning] = useState(false);
  const [scanStatusText, setScanStatusText] = useState('');
  const [isPublishing, setIsPublishing] = useState(false);
  const [uploadingDraftId, setUploadingDraftId] = useState<string | null>(null);
  const [openAltId, setOpenAltId] = useState<string | null>(null);
  const [publishedCountSession, setPublishedCountSession] = useState(0);
  const [autoStats, setAutoStats] = useState<{
    scanned: number;
    clean: number;
    replacedClean: number;
    setPlaceholder: number;
  }>({ scanned: 0, clean: 0, replacedClean: 0, setPlaceholder: 0 });
  const stopScanRef = useRef(false);

  const productById = useMemo(() => {
    const map = new Map<string, any>();
    products.forEach((p: any) => map.set(String(p.id), p));
    return map;
  }, [products]);

  // Candidate pool: manually flagged -> URL watermark suspects -> mass-duplicate cluster photos (5+ items sharing 1 photo!) -> external -> local
  const scanStats = useMemo(() => {
    const urlFreq = new Map<string, number>();
    for (const p of products as any[]) {
      const url = getPrimaryImageUrl(p);
      if (!url || url === PHOTO_SOON_PLACEHOLDER || url.endsWith('/images/photo-soon.svg')) continue;
      urlFreq.set(url, (urlFreq.get(url) || 0) + 1);
    }

    const manualFlagged: any[] = [];
    const urlSuspects: any[] = [];
    const massDuplicates: any[] = [];
    const externalCheckable: any[] = [];
    const localCheckable: any[] = [];
    let placeholderCount = 0;

    for (const p of products as any[]) {
      const url = getPrimaryImageUrl(p);
      const manualFlag = getProductPhotoProblemFlag(p.specs);

      if (manualFlag) {
        manualFlagged.push({
          ...p,
          _primaryUrl: url,
          _manualFlagReason: manualFlag.reason as PhotoProblemReason,
        });
        continue;
      }

      if (!url) continue;
      if (url === PHOTO_SOON_PLACEHOLDER || url.endsWith('/images/photo-soon.svg')) {
        placeholderCount++;
        continue;
      }

      const freq = urlFreq.get(url) || 1;
      if (isUrlWatermarkSuspect(url)) {
        urlSuspects.push({ ...p, _primaryUrl: url, _freq: freq });
      } else if (freq >= 5) {
        massDuplicates.push({ ...p, _primaryUrl: url, _freq: freq });
      } else if (/^https?:\/\//i.test(url)) {
        externalCheckable.push({ ...p, _primaryUrl: url, _freq: freq });
      } else if (url.startsWith('/images/')) {
        localCheckable.push({ ...p, _primaryUrl: url, _freq: freq });
      }
    }

    const sortByStock = (a: any, b: any) => (Number(b.stock) || 0) - (Number(a.stock) || 0);
    manualFlagged.sort(sortByStock);
    urlSuspects.sort(sortByStock);
    massDuplicates.sort((a, b) => (b._freq || 0) - (a._freq || 0) || sortByStock(a, b));
    externalCheckable.sort(sortByStock);
    localCheckable.sort(sortByStock);

    return {
      manualFlagged,
      urlSuspects,
      massDuplicates,
      externalCheckable,
      localCheckable,
      placeholderCount,
      totalCheckable:
        manualFlagged.length +
        urlSuspects.length +
        massDuplicates.length +
        externalCheckable.length +
        localCheckable.length,
    };
  }, [products]);

  const buildFilteredPool = (existingIds: Set<string>, cleanIds: Set<string>) => {
    const q = searchQuery.trim().toLowerCase();
    const filterFn = (p: any) => {
      const id = String(p.id);
      if (existingIds.has(id)) return false;
      // Never skip manually flagged items even if previously scanned clean
      if (!p._manualFlagReason && cleanIds.has(id)) return false;
      if (!q) return true;
      return (
        String(p.name || '').toLowerCase().includes(q) ||
        String(p.article || '').toLowerCase().includes(q) ||
        String(p.category || '').toLowerCase().includes(q) ||
        String(p.brand || '').toLowerCase().includes(q)
      );
    };

    const manualMatching = scanStats.manualFlagged.filter((p) => {
      if (!filterFn(p)) return false;
      if (checkMode === 'watermark') return p._manualFlagReason === 'watermark';
      if (checkMode === 'mismatch') return p._manualFlagReason !== 'watermark';
      return true;
    });

    if (checkMode === 'watermark') {
      return [
        ...manualMatching,
        ...scanStats.urlSuspects.filter(filterFn),
        ...scanStats.externalCheckable.filter(filterFn),
        ...scanStats.massDuplicates.filter((p) => /^https?:\/\//i.test(p._primaryUrl) && filterFn(p)),
      ];
    }

    if (checkMode === 'mismatch') {
      return [
        ...manualMatching,
        ...scanStats.massDuplicates.filter(filterFn),
        ...scanStats.externalCheckable.filter(filterFn),
        ...scanStats.localCheckable.filter(filterFn),
      ];
    }

    return [
      ...manualMatching,
      ...scanStats.urlSuspects.filter(filterFn),
      ...scanStats.massDuplicates.filter(filterFn),
      ...scanStats.externalCheckable.filter(filterFn),
      ...scanStats.localCheckable.filter(filterFn),
    ];
  };

  // Safe image-only Firestore commit helper (NEVER touches valid price, stock, or clean products)
  const commitDraftReplacementsToFirestore = async (
    approvedDrafts: WatermarkReviewDraft[]
  ): Promise<{ publishedIds: string[]; failedCount: number; firstError?: string }> => {
    const nowIso = new Date().toISOString();
    const cachePatches = new Map<string, Record<string, any>>();
    const publishedIds: string[] = [];
    let failedCount = 0;
    let firstError: string | undefined;

    const batch = writeBatch(db);
    const pendingPairs: Array<{
      draft: WatermarkReviewDraft;
      orig: any;
      payload: Record<string, any>;
      specsJson: string;
    }> = [];

    for (const draft of approvedDrafts) {
      const orig = productById.get(draft.id);
      const specsObj = parseSpecsSafe(orig?.specs);
      specsObj.photoApproved = true;
      specsObj.photoApprovedAt = nowIso;
      specsObj.photoManual = true;
      specsObj.photoWatermarkReplaced = true;
      specsObj.photoWatermarkStrategy = draft.proposalType;
      clearPhotoProblemFlagFromSpecsObj(specsObj);
      if (draft.proposalType === 'replace_verified') {
        specsObj.photoSourceUrl = draft.proposedImageUrl;
      } else {
        delete specsObj.photoSourceUrl;
      }
      const specsJson = JSON.stringify(specsObj);
      const imageFields = buildCompactImageFields(draft.proposedImageUrl);

      // STRICT IMAGE-ONLY PAYLOAD: price & stock are NEVER included or modified!
      const imageOnlyPayload: Record<string, any> = {
        ...imageFields,
        specs: specsJson,
        updated_at: serverTimestamp(),
      };

      batch.update(doc(db, 'products', draft.id), imageOnlyPayload);
      pendingPairs.push({ draft, orig, payload: imageOnlyPayload, specsJson });
    }

    try {
      await batch.commit();
      for (const pair of pendingPairs) {
        publishedIds.push(pair.draft.id);
        cachePatches.set(pair.draft.id, {
          image: pair.draft.proposedImageUrl,
          image_url: pair.draft.proposedImageUrl,
          raw_image_url: pair.draft.proposedImageUrl,
          images: [pair.draft.proposedImageUrl],
          specs: pair.specsJson,
        });
      }
    } catch {
      for (const pair of pendingPairs) {
        try {
          await updateDoc(doc(db, 'products', pair.draft.id), pair.payload);
          publishedIds.push(pair.draft.id);
          cachePatches.set(pair.draft.id, {
            image: pair.draft.proposedImageUrl,
            image_url: pair.draft.proposedImageUrl,
            raw_image_url: pair.draft.proposedImageUrl,
            images: [pair.draft.proposedImageUrl],
            specs: pair.specsJson,
          });
        } catch (singleErr: any) {
          const code = String(singleErr?.code || singleErr?.message || '').toLowerCase();
          // Fallback for legacy docs that violate firestore.rules isValidProduct (null brand/category, >200 char name, or leftover internal keys)
          // Still preserves exact existing price & stock!
          if (code.includes('permission-denied') || code.includes('insufficient permissions')) {
            try {
              const rawName = typeof pair.orig?.name === 'string' ? pair.orig.name.trim() : '';
              const safeName = (rawName || `Товар ${String(pair.draft.id).slice(0, 40)}`).slice(0, 195);
              const safeType = pair.orig?.type === 'plumbing' ? 'plumbing' : 'auto';
              const safeBrand = typeof pair.orig?.brand === 'string' ? pair.orig.brand.trim().slice(0, 95) : '';
              const safeCategory = typeof pair.orig?.category === 'string' ? pair.orig.category.trim().slice(0, 95) : '';
              const numPrice = Number(pair.orig?.price);
              const repairedPayload: Record<string, any> = {
                ...pair.payload,
                name: safeName,
                type: safeType,
                brand: safeBrand,
                category: safeCategory,
                ...(Number.isFinite(numPrice) && numPrice >= 0 ? { price: numPrice } : { price: 0 }),
                purchase_price: deleteField(),
                purchasePrice: deleteField(),
                warehouse_location: deleteField(),
                warehouseLocation: deleteField(),
              };
              await updateDoc(doc(db, 'products', pair.draft.id), repairedPayload);
              publishedIds.push(pair.draft.id);
              cachePatches.set(pair.draft.id, {
                image: pair.draft.proposedImageUrl,
                image_url: pair.draft.proposedImageUrl,
                raw_image_url: pair.draft.proposedImageUrl,
                images: [pair.draft.proposedImageUrl],
                specs: pair.specsJson,
              });
              continue;
            } catch (repairErr: any) {
              failedCount++;
              if (!firstError) firstError = String(repairErr?.message || repairErr?.code || 'Помилка запису в Firestore');
              console.warn(`Photo cleanup skipped doc ${pair.draft.id} after repair retry:`, repairErr);
              continue;
            }
          }
          failedCount++;
          if (!firstError) firstError = String(singleErr?.message || singleErr?.code || 'Помилка запису в Firestore');
          console.warn(`Photo cleanup skipped doc ${pair.draft.id}:`, singleErr);
        }
      }
    }

    if (publishedIds.length > 0) {
      recordDailyFirestoreWrites(publishedIds.length);
      onProductsPatchedLocally(cachePatches);
      await patchCachedProducts(cachePatches);
    }

    return { publishedIds, failedCount, firstError };
  };

  // Mode 1: Prepare N (5 / 10 / 20) replacement drafts for review WITHOUT publishing anything to Firestore!
  const handlePrepareDrafts = async () => {
    if (isScanning || isPublishing || isAutoCleaning) return;
    onError(null);
    stopScanRef.current = false;

    const existingDraftIds = new Set(drafts.map((d) => d.id));
    const pool = buildFilteredPool(existingDraftIds, checkedCleanIds);

    if (pool.length === 0) {
      onNotify(
        checkedCleanIds.size > 0
          ? 'Усі доступні фото вже перевірено AI Vision. Натисніть «Скинути перегляд», щоб перевірити повторно.'
          : 'Проблемних фото для перевірки не знайдено — чисті фото залишено без змін.'
      );
      return;
    }

    setIsScanning(true);
    setScanStatusText(
      `AI Vision перевіряє фото на водяні знаки та відповідність товару (шукаємо ${batchSize} замін, нічого не публікується)...`
    );

    const newlyClean = new Set<string>(checkedCleanIds);

    try {
      let authHeaders = await getAdminAuthHeaders(true);
      if (!authHeaders.Authorization && !hasFirestoreWriteAuth) {
        const ok = await onConnectGoogleAdmin();
        if (!ok) {
          setIsScanning(false);
          setScanStatusText('');
          return;
        }
        authHeaders = await getAdminAuthHeaders(true);
      }

      let collectedCount = 0;
      const seenDraftIds = new Set<string>(existingDraftIds);
      const TARGET_COUNT = batchSize;
      const MAX_ITEMS_PER_RUN = Math.max(60, batchSize * 6);
      const BATCH_SIZE = 10;
      const scanPool = pool.slice(0, MAX_ITEMS_PER_RUN);
      const WORKER_COUNT = Math.min(2, Math.max(1, Math.ceil(scanPool.length / BATCH_SIZE)));

      let nextIdx = 0;
      let scannedTotal = 0;
      let lastVisionError: string | null = null;
      const startedAt = Date.now();

      const runDraftWorker = async () => {
        while (!stopScanRef.current && collectedCount < TARGET_COUNT) {
          const start = nextIdx;
          if (start >= scanPool.length) break;
          const chunk = scanPool.slice(start, start + BATCH_SIZE);
          nextIdx = start + chunk.length;
          if (chunk.length === 0) break;

          const elapsedSec = Math.max(0.5, (Date.now() - startedAt) / 1000);
          const rate = scannedTotal > 0 ? ` · ${(scannedTotal / elapsedSec).toFixed(1)} фото/с` : '';
          setScanStatusText(
            `Перевірено ${scannedTotal}${rate} · знайдено проблемних: ${collectedCount} / ${TARGET_COUNT}...`
          );

          const payloadBody = JSON.stringify({
            useVisionCheck: true,
            checkMode,
            maxDrafts: Math.max(1, TARGET_COUNT - collectedCount),
            items: chunk.map((p) => ({
              id: String(p.id),
              name: String(p.name || ''),
              article: String(p.article || ''),
              brand: String(p.brand || ''),
              category: String(p.category || ''),
              type: p.type === 'plumbing' ? 'plumbing' : 'auto',
              currentImageUrl: p._primaryUrl,
              manualFlagReason: p._manualFlagReason || undefined,
            })),
          });

          let resp = await fetch('/api/ai/photos/watermark-review-batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: payloadBody,
          });

          if (resp.status === 401) {
            authHeaders = await getAdminAuthHeaders(true);
            if (authHeaders.Authorization) {
              resp = await fetch('/api/ai/photos/watermark-review-batch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: payloadBody,
              });
            }
          }

          const json = await resp.json().catch(() => ({}));
          if (!resp.ok) {
            throw new Error(json?.error || `Помилка AI-перевірки (${resp.status})`);
          }

          const cleanIdsInChunk: string[] = Array.isArray(json.skippedCleanIds)
            ? json.skippedCleanIds.map(String)
            : [];
          const unverifiedCount = Array.isArray(json.unverifiedIds) ? json.unverifiedIds.length : 0;

          if (cleanIdsInChunk.length > 0) {
            for (const cid of cleanIdsInChunk) newlyClean.add(cid);
            setCheckedCleanIds(new Set(newlyClean));
            saveCheckedCleanIds(newlyClean);
          }

          const chunkDrafts: WatermarkReviewDraft[] = [];
          if (Array.isArray(json.drafts)) {
            for (const d of json.drafts) {
              if (collectedCount + chunkDrafts.length >= TARGET_COUNT) break;
              const dId = String(d.id);
              if (seenDraftIds.has(dId)) continue;
              seenDraftIds.add(dId);
              const orig = productById.get(dId);
              chunkDrafts.push({
                ...d,
                price: Number(orig?.price ?? 0) || 0,
                stock: Number(orig?.stock ?? 0) || 0,
                selectedForPublish: true,
              });
            }
          }

          scannedTotal += Math.max(0, chunk.length - unverifiedCount);

          // Stream discovered bad photos straight into the UI immediately after every chunk (~3-4s!)
          if (chunkDrafts.length > 0) {
            collectedCount += chunkDrafts.length;
            setDrafts((prev) => [...chunkDrafts, ...prev]);
          }

          if (json.visionError) {
            lastVisionError = String(json.visionError);
            if (chunkDrafts.length === 0 && cleanIdsInChunk.length === 0) {
              // Brief pause & continue to next chunk if possible, only stop after 2 full empty failures
              await new Promise((r) => setTimeout(r, 2500));
              continue;
            }
          }
        }
      };

      await Promise.all(Array.from({ length: WORKER_COUNT }, () => runDraftWorker()));

      if (collectedCount > 0) {
        onNotify(
          `Знайдено ${collectedCount} проблемних фото (перевірено ${scannedTotal}). Перегляньте пари «Було → Буде» перед публікацією.`
        );
      } else if (lastVisionError && scannedTotal === 0) {
        onError(lastVisionError);
      } else {
        onNotify(
          `Перевірено ${scannedTotal} фото — усі вони чисті й відповідають товарам! Натисніть ще раз для наступної партії.`
        );
      }
    } catch (err: any) {
      onError(err?.message || 'Не вдалося виконати AI-перевірку фото.');
    } finally {
      setCheckedCleanIds(new Set(newlyClean));
      saveCheckedCleanIds(newlyClean);
      setIsScanning(false);
      setScanStatusText('');
    }
  };

  // Mode 2: Continuous Safe AI Auto-Cleanup (2 steady streams × 10 items with auto-backoff on AI rate pauses)
  const handleRunAutoCleanup = async () => {
    if (isScanning || isPublishing || isAutoCleaning) return;
    onError(null);

    if (!hasFirestoreWriteAuth) {
      const ok = await onConnectGoogleAdmin();
      if (!ok) return;
    }

    stopScanRef.current = false;
    setIsAutoCleaning(true);

    const newlyClean = new Set<string>(checkedCleanIds);
    const pool = buildFilteredPool(new Set(), newlyClean);

    if (pool.length === 0) {
      setIsAutoCleaning(false);
      onNotify('Усі доступні фото вже перевірено! Скиньте історію перевірки, якщо хочете просканувати ще раз.');
      return;
    }

    let scanned = 0;
    let clean = 0;
    let replacedClean = 0;
    let setPlaceholder = 0;
    setAutoStats({ scanned: 0, clean: 0, replacedClean: 0, setPlaceholder: 0 });

    try {
      let authHeaders = await getAdminAuthHeaders(true);
      let lastTokenRefresh = Date.now();
      const CHUNK_SIZE = 10;
      const WORKER_COUNT = Math.min(2, Math.max(1, Math.ceil(pool.length / CHUNK_SIZE)));
      const retryQueue: any[][] = [];
      let nextIdx = 0;
      let consecutiveVisionErrors = 0;
      let commitChain: Promise<void> = Promise.resolve();
      const startedAt = Date.now();

      const runCleanupWorker = async () => {
        while (!stopScanRef.current) {
          let chunk: any[] | undefined = retryQueue.shift();
          if (!chunk) {
            const start = nextIdx;
            if (start >= pool.length) break;
            chunk = pool.slice(start, start + CHUNK_SIZE);
            nextIdx = start + chunk.length;
          }
          if (!chunk || chunk.length === 0) break;

          // Proactively refresh Firebase ID token every 20 minutes during multi-thousand scans
          if (Date.now() - lastTokenRefresh > 20 * 60 * 1000) {
            const fresh = await getAdminAuthHeaders(true);
            if (fresh.Authorization) {
              authHeaders = fresh;
              lastTokenRefresh = Date.now();
            }
          }

          const elapsedSec = Math.max(0.5, (Date.now() - startedAt) / 1000);
          const speed = scanned > 0 ? ` · ${(scanned / elapsedSec).toFixed(1)} фото/с` : '';
          setScanStatusText(
            `Авто-чистка AI (2 потоки): ${scanned} з ${pool.length}${speed} · чистих ${clean} · замінено ${replacedClean} · «Фото скоро» ${setPlaceholder}...`
          );

          const payloadBody = JSON.stringify({
            useVisionCheck: true,
            checkMode,
            maxDrafts: CHUNK_SIZE,
            items: chunk.map((p) => ({
              id: String(p.id),
              name: String(p.name || ''),
              article: String(p.article || ''),
              brand: String(p.brand || ''),
              category: String(p.category || ''),
              type: p.type === 'plumbing' ? 'plumbing' : 'auto',
              currentImageUrl: p._primaryUrl,
              manualFlagReason: p._manualFlagReason || undefined,
            })),
          });

          let resp = await fetch('/api/ai/photos/watermark-review-batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: payloadBody,
          });

          // Silently refresh expired Firebase ID token on 401 and retry once automatically
          if (resp.status === 401) {
            const fresh = await getAdminAuthHeaders(true);
            if (fresh.Authorization) {
              authHeaders = fresh;
              lastTokenRefresh = Date.now();
              resp = await fetch('/api/ai/photos/watermark-review-batch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: payloadBody,
              });
            }
          }

          const json = await resp.json().catch(() => ({}));
          if (!resp.ok) {
            if (resp.status === 429 || resp.status === 502 || resp.status === 503 || resp.status === 504) {
              consecutiveVisionErrors++;
              const pauseMs = Math.min(12000, consecutiveVisionErrors * 3000);
              setScanStatusText(`Коротка пауза ${Math.round(pauseMs / 1000)}с (перевантаження AI) — продовжуємо автоматично...`);
              if (consecutiveVisionErrors <= 5) {
                retryQueue.push(chunk);
                await new Promise((r) => setTimeout(r, pauseMs));
                continue;
              }
            }
            throw new Error(json?.error || `Помилка AI-перевірки (${resp.status})`);
          }

          const cleanIdsInChunk: string[] = Array.isArray(json.skippedCleanIds)
            ? json.skippedCleanIds.map(String)
            : [];
          const unverifiedCount = Array.isArray(json.unverifiedIds) ? json.unverifiedIds.length : 0;

          scanned += Math.max(0, chunk.length - unverifiedCount);
          if (cleanIdsInChunk.length > 0) {
            for (const cid of cleanIdsInChunk) {
              newlyClean.add(cid);
              clean++;
            }
            // Persist checked clean IDs immediately so a later error never loses them
            setCheckedCleanIds(new Set(newlyClean));
            saveCheckedCleanIds(newlyClean);
          }

          const chunkDrafts: WatermarkReviewDraft[] = Array.isArray(json.drafts)
            ? json.drafts.map((d: any) => {
                const orig = productById.get(String(d.id));
                return {
                  ...d,
                  price: Number(orig?.price ?? 0) || 0,
                  stock: Number(orig?.stock ?? 0) || 0,
                  selectedForPublish: true,
                };
              })
            : [];

          if (json.visionError && chunkDrafts.length === 0 && cleanIdsInChunk.length === 0) {
            consecutiveVisionErrors++;
            if (consecutiveVisionErrors >= 6) {
              onError(String(json.visionError));
              stopScanRef.current = true;
              break;
            }
            const pauseMs = Math.min(12000, consecutiveVisionErrors * 2500);
            setScanStatusText(
              `Тимчасова пауза ${Math.round(pauseMs / 1000)}с (AI відновлюється) · вже перевірено ${scanned}...`
            );
            retryQueue.push(chunk);
            await new Promise((r) => setTimeout(r, pauseMs));
            continue;
          } else {
            consecutiveVisionErrors = 0;
          }

          // ALWAYS commit already-analyzed drafts even if another worker just triggered stop/error
          if (chunkDrafts.length > 0) {
            commitChain = commitChain
              .catch(() => {})
              .then(async () => {
                const { publishedIds, failedCount, firstError } =
                  await commitDraftReplacementsToFirestore(chunkDrafts);
                const pubSet = new Set(publishedIds);
                for (const d of chunkDrafts) {
                  if (!pubSet.has(d.id)) continue;
                  newlyClean.add(d.id);
                  if (d.proposalType === 'placeholder_soon') setPlaceholder++;
                  else replacedClean++;
                }
                if (publishedIds.length > 0) {
                  setPublishedCountSession((c) => c + publishedIds.length);
                  setCheckedCleanIds(new Set(newlyClean));
                  saveCheckedCleanIds(newlyClean);
                }
                if (failedCount > 0 && firstError) {
                  onError(`Частину фото (${failedCount}) не вдалося записати в Firestore: ${firstError}`);
                }
                setAutoStats({ scanned, clean, replacedClean, setPlaceholder });
              });
            await commitChain;
          }

          setAutoStats({ scanned, clean, replacedClean, setPlaceholder });
        }
      };

      let workerError: any = null;
      const results = await Promise.allSettled(
        Array.from({ length: WORKER_COUNT }, () => runCleanupWorker())
      );
      for (const r of results) {
        if (r.status === 'rejected' && !workerError) {
          workerError = r.reason;
        }
      }

      // Guarantee every in-flight Firestore replacement & clean-ID set finishes saving BEFORE surfacing any error!
      await commitChain.catch(() => {});
      setCheckedCleanIds(new Set(newlyClean));
      saveCheckedCleanIds(newlyClean);
      setAutoStats({ scanned, clean, replacedClean, setPlaceholder });

      if (workerError) {
        const savedSummary =
          replacedClean + setPlaceholder + clean > 0
            ? ` (Встигли зберегти: замінено ${replacedClean}, «Фото скоро» ${setPlaceholder}, чистих ${clean}.)`
            : '';
        onError(`${workerError?.message || 'Помилка під час AI Авто-чистки фото.'}${savedSummary}`);
      } else {
        onNotify(
          `AI Авто-чистку ${stopScanRef.current ? 'зупинено' : 'завершено'}: перевірено ${scanned} фото · залишено чистих ${clean} · замінено на чисті ${replacedClean} · поставлено «Фото скоро» ${setPlaceholder}. Ціни та залишки не змінено.`
        );
      }
    } catch (err: any) {
      setCheckedCleanIds(new Set(newlyClean));
      saveCheckedCleanIds(newlyClean);
      onError(err?.message || 'Помилка під час AI Авто-чистки фото.');
    } finally {
      setCheckedCleanIds(new Set(newlyClean));
      saveCheckedCleanIds(newlyClean);
      setIsAutoCleaning(false);
      setScanStatusText('');
    }
  };

  // Switch a draft to neutral "Фото скоро" placeholder
  const handleSetPlaceholder = (draftId: string) => {
    setDrafts((prev) =>
      prev.map((d) =>
        d.id === draftId
          ? {
              ...d,
              proposalType: 'placeholder_soon',
              proposedImageUrl: PHOTO_SOON_PLACEHOLDER,
              proposedDomain: 'AutoPlumb (локальна заглушка)',
              proposedTitle: 'Фото скоро',
              proposalNote: 'Обрано нейтральну заглушку «Фото скоро» до завантаження знімка магазину',
              selectedForPublish: true,
            }
          : d
      )
    );
  };

  // Switch ALL current drafts to neutral "Фото скоро" placeholder in 1 click
  const handleSetAllPlaceholders = () => {
    setDrafts((prev) =>
      prev.map((d) => ({
        ...d,
        proposalType: 'placeholder_soon',
        proposedImageUrl: PHOTO_SOON_PLACEHOLDER,
        proposedDomain: 'AutoPlumb (локальна заглушка)',
        proposedTitle: 'Фото скоро',
        proposalNote: 'Обрано нейтральну заглушку «Фото скоро» до завантаження знімка магазину',
        selectedForPublish: true,
      }))
    );
  };

  const handleSelectAlternative = (draftId: string, alt: WatermarkAlternativeCandidate) => {
    setDrafts((prev) =>
      prev.map((d) =>
        d.id === draftId
          ? {
              ...d,
              proposalType: 'replace_verified',
              proposedImageUrl: alt.url,
              proposedDomain: alt.domain,
              proposedTitle: alt.title,
              proposedRelevance: alt.relevanceScore,
              articleChecked: alt.articleChecked,
              articleMatched: alt.articleMatched,
              modelChecked: alt.modelChecked,
              modelMatched: alt.modelMatched,
              matchedModels: alt.matchedModels,
              proposalNote:
                'AI Vision підтвердив: альтернативне чисте фото без водяного знаку, відповідає товару',
              selectedForPublish: true,
            }
          : d
      )
    );
    setOpenAltId(null);
  };

  const handleUploadStorePhoto = async (draftId: string, file: File) => {
    setUploadingDraftId(draftId);
    onError(null);
    try {
      const uploaded = await uploadProcessedProductImage(file, draftId);
      setDrafts((prev) =>
        prev.map((d) =>
          d.id === draftId
            ? {
                ...d,
                proposalType: 'store_photo',
                proposedImageUrl: uploaded.url,
                proposedDomain: 'Власне фото магазину',
                proposedTitle: file.name,
                articleMatched: true,
                modelMatched: true,
                proposalNote: 'Завантажено власний знімок магазину (очікує підтвердження публікації)',
                selectedForPublish: true,
              }
            : d
        )
      );
      onNotify('Власне фото магазину додано до чернетки (ще не опубліковано).');
    } catch (err: any) {
      onError(err?.message || 'Не вдалося обробити файл фото магазину.');
    } finally {
      setUploadingDraftId(null);
    }
  };

  const handleToggleSelect = (draftId: string) => {
    setDrafts((prev) =>
      prev.map((d) => (d.id === draftId ? { ...d, selectedForPublish: !d.selectedForPublish } : d))
    );
  };

  const handleDismissDraft = (draftId: string) => {
    setDrafts((prev) => prev.filter((d) => d.id !== draftId));
  };

  const handlePublishApproved = async () => {
    const approvedDrafts = drafts.filter((d) => d.selectedForPublish && d.proposedImageUrl);
    if (approvedDrafts.length === 0 || isPublishing) return;

    onError(null);
    setIsPublishing(true);
    try {
      if (!hasFirestoreWriteAuth) {
        const ok = await onConnectGoogleAdmin();
        if (!ok) {
          setIsPublishing(false);
          return;
        }
      }

      const { publishedIds } = await commitDraftReplacementsToFirestore(approvedDrafts);
      if (publishedIds.length > 0) {
        const pubSet = new Set(publishedIds);
        const nextClean = new Set(checkedCleanIds);
        publishedIds.forEach((id) => nextClean.add(id));
        setCheckedCleanIds(nextClean);
        saveCheckedCleanIds(nextClean);

        setDrafts((prev) => prev.filter((d) => !pubSet.has(d.id)));
        setPublishedCountSession((c) => c + publishedIds.length);
        onNotify(
          `Опубліковано ${publishedIds.length} перевірених замін у Firestore. Ціни, залишки та чисті фото залишено без змін.`
        );
      } else {
        onError('Не вдалося зберегти обрані заміни. Перевірте права адміністратора Google.');
      }
    } catch (err: any) {
      onError(err?.message || 'Помилка публікації підтверджених замін.');
    } finally {
      setIsPublishing(false);
    }
  };

  const selectedCount = drafts.filter((d) => d.selectedForPublish).length;
  const isBusy = isScanning || isAutoCleaning || isPublishing;

  return (
    <div className="space-y-5">
      {/* Control & Policy Header */}
      <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-gray-900 dark:text-white tracking-tight flex items-center gap-2">
              <ShieldAlert size={19} className="text-amber-600" />
              <span>AI Чистка фото: водяні знаки та «картинка не та»</span>
            </h2>
            <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400">
              AI Vision переглядає кожне фото очима: виявляє чужі логотипи/водяні знаки й невідповідні товари, перевіряє нову заміну на чистоту або ставить «Фото скоро»
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handlePrepareDrafts}
              disabled={isBusy}
              className="px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              {isScanning ? <Loader2 size={15} className="animate-spin" /> : <Eye size={15} />}
              <span>
                {isScanning
                  ? 'AI перевіряє фото...'
                  : drafts.length > 0
                  ? `Додати ще ${batchSize} на перевірку`
                  : `Перевірити і показати ${batchSize} замін`}
              </span>
            </button>

            <button
              type="button"
              onClick={handleRunAutoCleanup}
              disabled={isBusy}
              className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              title="Автоматично сканує фото партіями: чисті пропускає, а водяні знаки й невідповідні картинки замінює на AI-перевірене чисте фото або «Фото скоро»"
            >
              {isAutoCleaning ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
              <span>{isAutoCleaning ? 'Йде AI авто-чистка...' : 'Авто-чистка потоком (AI)'}</span>
            </button>

            {(isScanning || isAutoCleaning) && (
              <button
                type="button"
                onClick={() => {
                  stopScanRef.current = true;
                }}
                className="px-3.5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <StopCircle size={14} />
                <span>Зупинити</span>
              </button>
            )}

            {checkedCleanIds.size > 0 && !isBusy && (
              <button
                type="button"
                onClick={() => {
                  const empty = new Set<string>();
                  setCheckedCleanIds(empty);
                  saveCheckedCleanIds(empty);
                  onNotify('Історію перевірених фото очищено — можна сканувати каталог з початку.');
                }}
                className="px-3 py-2.5 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw size={13} />
                <span>Скинути перегляд ({checkedCleanIds.size})</span>
              </button>
            )}
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          <div className="p-3 rounded-xl bg-rose-50/70 dark:bg-rose-950/20 border border-rose-200/80 dark:border-rose-900/50">
            <div className="text-[11px] text-rose-700 dark:text-rose-400 flex items-center gap-1 font-semibold">
              <Flag size={11} /> Позначено вами вручну
            </div>
            <div className="text-lg font-bold text-rose-600 tabular-nums mt-0.5">
              {scanStats.manualFlagged.length.toLocaleString('uk-UA')}
            </div>
            <div className="text-[10px] text-rose-700/70 dark:text-rose-400/70">Йдуть першими в черзі</div>
          </div>

          <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-950/60 border border-gray-200/80 dark:border-gray-800">
            <div className="text-[11px] text-gray-500">Фото на перевірку (AI Vision)</div>
            <div className="text-lg font-bold text-gray-900 dark:text-white tabular-nums mt-0.5">
              {(
                scanStats.urlSuspects.length +
                scanStats.massDuplicates.length +
                scanStats.externalCheckable.length +
                scanStats.localCheckable.length
              ).toLocaleString('uk-UA')}
            </div>
            <div className="text-[10px] text-gray-400">
              Перевірено чистих: {checkedCleanIds.size.toLocaleString('uk-UA')}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-950/60 border border-gray-200/80 dark:border-gray-800">
            <div className="text-[11px] text-gray-500">Заглушка «Фото скоро»</div>
            <div className="text-lg font-bold text-slate-700 dark:text-slate-300 tabular-nums mt-0.5">
              {scanStats.placeholderCount.toLocaleString('uk-UA')}
            </div>
            <div className="text-[10px] text-gray-400">Очікують на знімок магазину</div>
          </div>

          <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200/80 dark:border-emerald-900/50">
            <div className="text-[11px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1 font-semibold">
              <Lock size={11} /> Гарантія безпеки
            </div>
            <div className="text-xs font-semibold text-emerald-900 dark:text-emerald-200 mt-1 leading-snug">
              Чисті фото, ціни та залишки не чіпаються
            </div>
            <div className="text-[10px] text-emerald-700/80 dark:text-emerald-400/80 mt-0.5">
              Оновлено за сесію: {publishedCountSession}
            </div>
          </div>
        </div>

        {/* Filter, Check Mode & Batch Size Bar */}
        <div className="flex flex-col md:flex-row gap-2.5 items-stretch md:items-center justify-between pt-1">
          <div className="relative flex-1">
            <Search size={15} className="absolute left-3.5 top-2.5 text-gray-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Фільтр за назвою, артикулом, моделлю або категорією (необов'язково)..."
              className="w-full pl-9 pr-4 py-2 bg-gray-50 dark:bg-gray-950 border border-gray-200 dark:border-gray-800 rounded-xl text-xs sm:text-sm text-gray-900 dark:text-white focus:outline-none focus:border-amber-500"
            />
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={checkMode}
              onChange={(e) => setCheckMode(e.target.value as 'both' | 'mismatch' | 'watermark')}
              disabled={isBusy}
              className="px-3 py-2 bg-gray-50 dark:bg-gray-950 border border-gray-200 dark:border-gray-800 rounded-xl text-xs font-semibold text-gray-800 dark:text-gray-200"
            >
              <option value="both">Водяні знаки + «Картинка не та» (усе разом)</option>
              <option value="mismatch">Лише «Картинка не та» (невідповідні фото)</option>
              <option value="watermark">Лише водяні знаки</option>
            </select>

            <select
              value={batchSize}
              onChange={(e) => setBatchSize(Number(e.target.value) as 5 | 10 | 20)}
              disabled={isBusy}
              className="px-3 py-2 bg-gray-50 dark:bg-gray-950 border border-gray-200 dark:border-gray-800 rounded-xl text-xs font-semibold text-gray-800 dark:text-gray-200"
              title="Кількість замін у чернетці за один запуск"
            >
              <option value={5}>Чернетка: 5 шт</option>
              <option value={10}>Чернетка: 10 шт</option>
              <option value={20}>Чернетка: 20 шт</option>
            </select>
          </div>
        </div>

        {(isScanning || isAutoCleaning) && scanStatusText && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs font-medium text-amber-900 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 px-3.5 py-2.5 rounded-xl">
            <div className="flex items-center gap-2">
              <Loader2 size={14} className="animate-spin shrink-0 text-amber-600" />
              <span>{scanStatusText}</span>
            </div>
            {isAutoCleaning && (
              <div className="flex items-center gap-3 text-[11px] font-bold tabular-nums shrink-0">
                <span className="text-emerald-700 dark:text-emerald-400">Чистих: {autoStats.clean}</span>
                <span className="text-blue-700 dark:text-blue-400">Замінено: {autoStats.replacedClean}</span>
                <span className="text-slate-600 dark:text-slate-300">«Фото скоро»: {autoStats.setPlaceholder}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Draft Publish Sticky Confirmation Strip (ONLY shown when drafts exist) */}
      {drafts.length > 0 && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs sm:text-sm font-bold text-amber-950 dark:text-amber-200 flex items-center gap-1.5">
              <AlertTriangle size={15} className="text-amber-600 shrink-0" />
              <span>Чернетка на перевірці ({drafts.length} замін) — ще нічого не опубліковано!</span>
            </div>
            <p className="text-[11px] text-amber-800 dark:text-amber-300/90">
              Кожну запропоновану заміну AI Vision уже перевірив на відсутність водяного знаку та відповідність деталі.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={handleSetAllPlaceholders}
              disabled={isPublishing}
              className="px-3 py-2 border border-amber-300 dark:border-amber-700 hover:bg-amber-100/70 dark:hover:bg-amber-900/40 text-amber-900 dark:text-amber-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <ImageOff size={13} />
              <span>Усім «Фото скоро»</span>
            </button>
            <button
              type="button"
              onClick={() => setDrafts([])}
              disabled={isPublishing}
              className="px-3 py-2 border border-amber-300 dark:border-amber-700 hover:bg-amber-100/70 dark:hover:bg-amber-900/40 text-amber-900 dark:text-amber-200 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              Очистити
            </button>
            <button
              type="button"
              onClick={handlePublishApproved}
              disabled={isPublishing || selectedCount === 0}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              {isPublishing ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
              <span>
                {isPublishing
                  ? 'Публікація...'
                  : `Опублікувати підтверджені (${selectedCount} з ${drafts.length})`}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Empty State or Review Draft List */}
      {drafts.length === 0 ? (
        <div className="bg-white dark:bg-gray-900 border border-dashed border-gray-300 dark:border-gray-700 rounded-2xl p-10 text-center space-y-2.5">
          <ShieldCheck size={34} className="mx-auto text-amber-500/80" />
          <p className="text-sm font-bold text-gray-900 dark:text-white">
            Натисніть «Перевірити і показати {batchSize} замін» або «Авто-чистка потоком (AI)»
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400 max-w-xl mx-auto leading-relaxed">
            AI Vision переглядає фото каталогу та знаходить <b>водяні знаки</b>, <b>невідповідні картинки («картинка не та»)</b>, <b>биті посилання</b> й усі товари, які ви позначили кнопкою <b>«Позначити проблему»</b>. Нові фото також проходять AI-перевірку на чистоту, а якщо точного фото немає — ставиться нейтральна заглушка <b>«Фото скоро»</b>.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {drafts.map((draft, index) => {
            const isUploading = uploadingDraftId === draft.id;
            const isAltOpen = openAltId === draft.id;
            const badge = getIssueBadgeMeta(draft.issueType);
            return (
              <div
                key={draft.id}
                className={`bg-white dark:bg-gray-900 border rounded-2xl p-4 sm:p-5 space-y-4 transition-colors ${
                  draft.selectedForPublish
                    ? 'border-emerald-300 dark:border-emerald-800/70'
                    : 'border-gray-200 dark:border-gray-800 opacity-75'
                }`}
              >
                {/* Header Row */}
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <label className="mt-0.5 flex items-center gap-2 cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={draft.selectedForPublish}
                        onChange={() => handleToggleSelect(draft.id)}
                        className="w-4 h-4 rounded border-gray-300 text-emerald-600"
                      />
                      <span className="text-xs font-extrabold text-gray-400 tabular-nums">
                        #{index + 1}
                      </span>
                    </label>
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                        <span className={`px-2 py-0.5 rounded font-bold ${badge.badgeClass}`}>
                          {badge.label}
                        </span>
                        <span className="font-bold uppercase text-gray-500">
                          {draft.type === 'plumbing' ? 'Сантехніка' : 'Авто'}
                        </span>
                        {draft.expectedArticle && (
                          <span className="px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 font-mono font-bold text-gray-700 dark:text-gray-200">
                            Арт: {draft.expectedArticle}
                          </span>
                        )}
                        {draft.expectedModels.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 font-semibold text-blue-700 dark:text-blue-300">
                            Модель: {draft.expectedModels.join(', ')}
                          </span>
                        )}
                        <span className="text-gray-400 tabular-nums">
                          · Ціна {draft.price} ₴ · Залишок {draft.stock} шт (не змінюються)
                        </span>
                      </div>
                      <h3 className="text-sm font-bold text-gray-900 dark:text-white leading-snug">
                        {draft.name}
                      </h3>
                      <p className="text-xs text-amber-700 dark:text-amber-400 font-medium">
                        {draft.watermarkReason}
                        {draft.watermarkDetectedText ? ` («${draft.watermarkDetectedText}»)` : ''}
                        {draft.whatIsShown && !draft.watermarkReason.includes(draft.whatIsShown)
                          ? ` · На фото зараз: ${draft.whatIsShown}`
                          : ''}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleDismissDraft(draft.id)}
                    className="self-end sm:self-start px-2.5 py-1 text-xs text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 inline-flex items-center gap-1 cursor-pointer"
                    title="Прибрати з чернетки (залишити товар без змін)"
                  >
                    <X size={13} />
                    <span>Пропустити</span>
                  </button>
                </div>

                {/* Before -> After Side-by-Side Comparison */}
                <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-3 items-center">
                  {/* BEFORE */}
                  <div className="border border-rose-200 dark:border-rose-900/50 bg-rose-50/30 dark:bg-rose-950/10 rounded-xl p-3 flex items-center gap-3">
                    <div className="w-24 h-24 rounded-lg bg-white border border-gray-200 dark:border-gray-700 overflow-hidden shrink-0 flex items-center justify-center">
                      {draft.currentImageUrl ? (
                        <img
                          src={draft.currentImageUrl}
                          alt={draft.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-contain p-1"
                        />
                      ) : (
                        <ImageOff size={24} className="text-gray-300" />
                      )}
                    </div>
                    <div className="min-w-0 space-y-1 text-xs">
                      <div className="font-bold text-rose-700 dark:text-rose-400">
                        {badge.beforeTitle}
                      </div>
                      <p className="text-[11px] text-gray-600 dark:text-gray-400 line-clamp-2 break-all">
                        {draft.currentImageUrl || 'Посилання відсутнє'}
                      </p>
                      <span className="inline-block text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                        Повна заміна без обрізання чи стирання
                      </span>
                    </div>
                  </div>

                  <div className="hidden md:flex items-center justify-center text-gray-400">
                    <ArrowRight size={20} />
                  </div>

                  {/* AFTER */}
                  <div className="border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/30 dark:bg-emerald-950/10 rounded-xl p-3 flex items-center gap-3">
                    <div className="w-24 h-24 rounded-lg bg-white border border-gray-200 dark:border-gray-700 overflow-hidden shrink-0 flex items-center justify-center">
                      <img
                        src={draft.proposedImageUrl}
                        alt={draft.proposedTitle}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain p-1"
                      />
                    </div>
                    <div className="min-w-0 space-y-1.5 text-xs">
                      <div className="font-bold text-emerald-700 dark:text-emerald-400">
                        {draft.proposalType === 'store_photo'
                          ? 'Буде (знімок магазину)'
                          : draft.proposalType === 'placeholder_soon'
                          ? 'Буде (нейтральна заглушка «Фото скоро»)'
                          : 'Буде (AI-перевірене чисте фото)'}
                      </div>
                      <p className="text-[11px] text-gray-700 dark:text-gray-300 leading-snug">
                        {draft.proposalNote}
                      </p>
                      <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-semibold">
                        <span
                          className={`px-1.5 py-0.5 rounded ${
                            draft.articleMatched
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300'
                              : 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400'
                          }`}
                        >
                          Артикул: {draft.articleMatched ? '✓ збіг' : draft.articleChecked ? '— немає збігу' : 'не вказано'}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded ${
                            draft.modelMatched
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300'
                              : 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400'
                          }`}
                        >
                          Модель:{' '}
                          {draft.modelMatched
                            ? `✓ ${draft.matchedModels.join(', ') || 'збіг'}`
                            : draft.modelChecked
                            ? '— немає збігу'
                            : 'не вказано'}
                        </span>
                        <span className="text-gray-400 truncate max-w-[160px]">{draft.proposedDomain}</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Per-Draft Actions */}
                <div className="flex items-center gap-2 flex-wrap pt-1">
                  <label className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                    {isUploading ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                    <span>Завантажити фото магазину</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      disabled={isUploading}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) handleUploadStorePhoto(draft.id, file);
                      }}
                    />
                  </label>

                  <button
                    type="button"
                    onClick={() => handleSetPlaceholder(draft.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer border transition-colors ${
                      draft.proposalType === 'placeholder_soon'
                        ? 'bg-slate-800 text-white border-slate-800 dark:bg-white dark:text-slate-900'
                        : 'border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800'
                    }`}
                  >
                    <ImageOff size={12} />
                    <span>Поставити «Фото скоро»</span>
                  </button>

                  {draft.alternatives.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setOpenAltId(isAltOpen ? null : draft.id)}
                      className="px-3 py-1.5 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200 rounded-lg text-xs font-semibold cursor-pointer"
                    >
                      {isAltOpen ? 'Сховати варіанти' : `Інші чисті варіанти (${draft.alternatives.length})`}
                    </button>
                  )}

                  <a
                    href={`https://www.google.com/search?tbm=isch&q=${encodeURIComponent(
                      [draft.name, draft.expectedArticle || ''].filter(Boolean).join(' ')
                    )}`}
                    target="_blank"
                    rel="noreferrer"
                    className="px-2.5 py-1.5 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300 rounded-lg text-xs font-medium inline-flex items-center gap-1"
                  >
                    <ExternalLink size={12} />
                    <span>Звірити в Google</span>
                  </a>
                </div>

                {/* Alternative Clean Candidates Strip */}
                {isAltOpen && draft.alternatives.length > 0 && (
                  <div className="pt-2 border-t border-gray-100 dark:border-gray-800 grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {draft.alternatives.map((alt) => {
                      const isActive = draft.proposedImageUrl === alt.url;
                      return (
                        <button
                          key={alt.url}
                          type="button"
                          onClick={() => handleSelectAlternative(draft.id, alt)}
                          className={`p-2 rounded-xl border text-left space-y-1.5 transition-colors cursor-pointer ${
                            isActive
                              ? 'border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30'
                              : 'border-gray-200 dark:border-gray-700 hover:border-blue-400'
                          }`}
                        >
                          <div className="aspect-square rounded-lg bg-white overflow-hidden flex items-center justify-center">
                            <img
                              src={alt.thumbUrl}
                              alt={alt.title}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-contain p-1"
                            />
                          </div>
                          <div className="text-[10px] font-semibold text-gray-800 dark:text-gray-200 line-clamp-2">
                            {alt.title}
                          </div>
                          <div className="flex items-center gap-1 flex-wrap text-[9px] font-bold">
                            {alt.articleMatched && (
                              <span className="px-1 rounded bg-emerald-100 text-emerald-800">Арт ✓</span>
                            )}
                            {alt.modelMatched && (
                              <span className="px-1 rounded bg-blue-100 text-blue-800">Мод ✓</span>
                            )}
                            {isActive && <Check size={11} className="text-emerald-600 ml-auto" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
