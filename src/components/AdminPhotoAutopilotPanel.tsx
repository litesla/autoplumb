import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  SlidersHorizontal,
  Trash2,
  Upload,
  Globe,
  Loader2,
  ExternalLink,
  Search,
  Inbox,
  Sparkles,
  Package,
  X,
} from 'lucide-react';
import { doc, writeBatch, updateDoc, serverTimestamp, deleteField } from 'firebase/firestore';
import { db, getAdminAuthHeaders } from '../lib/firebase';
import { patchCachedProducts } from '../lib/supabaseClient';
import {
  buildCompactImageFields,
  importWebImageToStorage,
  processDataUrlToProductImage,
  uploadProcessedProductImage,
  WebPhotoCandidate,
  normalizeImageUrl,
} from '../services/photoStorageService';
import {
  AutopilotAssignedLogEntry,
  AutopilotNeedsReviewItem,
  AutopilotPersistedState,
  AutopilotQueueItem,
  AutopilotScope,
  AutopilotStatus,
  buildAutopilotPriorityQueue,
  buildGlobalUniquenessRegistry,
  createInitialAutopilotState,
  getDailyFirestoreWriteCount,
  getTopDuplicatePhotoClusters,
  loadAutopilotState,
  normalizeSourceTrackingKey,
  parseSpecsSafe,
  recordDailyFirestoreWrites,
  saveAutopilotState,
  syncAutopilotSessionRegistry,
} from '../services/photoAutopilotService';
import { Product } from '../lib/utils';

interface PendingFirestorePhotoUpdate {
  id: string;
  imageUrl: string;
  sourceUrl?: string;
  rawSha256?: string;
  compressedHash?: string;
  relevanceScore?: number;
  strategy?: string;
  markNeedsReview?: boolean;
  markManual?: boolean;
}

interface AdminPhotoAutopilotPanelProps {
  products: Product[];
  activeView: 'autopilot' | 'review';
  hasFirestoreWriteAuth: boolean;
  onConnectGoogleAdmin: () => Promise<boolean>;
  onProductsPatchedLocally: (patches: Map<string, Record<string, any>>) => void;
  onNotify: (msg: string) => void;
  onError: (msg: string | null) => void;
  onReviewCountChange?: (count: number) => void;
  externalLaunchRequest?: { id: number; targetImageUrl?: string; label?: string } | null;
  onExternalLaunchConsumed?: () => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const AdminPhotoAutopilotPanel: React.FC<AdminPhotoAutopilotPanelProps> = ({
  products,
  activeView,
  hasFirestoreWriteAuth,
  onConnectGoogleAdmin,
  onProductsPatchedLocally,
  onNotify,
  onError,
  onReviewCountChange,
  externalLaunchRequest,
  onExternalLaunchConsumed,
}) => {
  const [state, setState] = useState<AutopilotPersistedState>(() => loadAutopilotState());
  const [status, setStatus] = useState<AutopilotStatus>('idle');
  const [currentTaskLabel, setCurrentTaskLabel] = useState<string>('');
  const [bufferedCount, setBufferedCount] = useState<number>(0);
  const [sessionProcessedCount, setSessionProcessedCount] = useState<number>(0);
  const [sessionTotalTarget, setSessionTotalTarget] = useState<number>(0);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [quotaBanner, setQuotaBanner] = useState<string | null>(null);
  const [dailyWritesToday, setDailyWritesToday] = useState<number>(() => getDailyFirestoreWriteCount().writes);
  const [liveSpeedPerSec, setLiveSpeedPerSec] = useState<number>(0);

  // Per-item action states (live swap / reject / manual review upload)
  const [swappingId, setSwappingId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [reviewSearch, setReviewSearch] = useState<string>('');
  const [reviewPickerId, setReviewPickerId] = useState<string | null>(null);
  const [reviewCandidates, setReviewCandidates] = useState<Record<string, WebPhotoCandidate[]>>({});
  const [reviewSearchingId, setReviewSearchingId] = useState<string | null>(null);
  const [reviewImportingKey, setReviewImportingKey] = useState<string | null>(null);
  const [reviewUploadingId, setReviewUploadingId] = useState<string | null>(null);
  const [reviewVisibleLimit, setReviewVisibleLimit] = useState<number>(40);

  // Refs for safe async loop control
  const stateRef = useRef<AutopilotPersistedState>(state);
  const productsRef = useRef<Product[]>(products);
  const stopRequestedRef = useRef<boolean>(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const pendingBufferRef = useRef<PendingFirestorePhotoUpdate[]>([]);
  const liveUsedUrlsRef = useRef<Set<string>>(new Set());
  const liveUsedHashesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    productsRef.current = products;
  }, [products]);

  const updatePersistedState = useCallback(
    (updater: (prev: AutopilotPersistedState) => AutopilotPersistedState) => {
      setState((prev) => {
        const next = updater(prev);
        stateRef.current = next;
        saveAutopilotState(next);
        return next;
      });
    },
    []
  );

  // Compute live global uniqueness registry & priority queue summary
  const registry = useMemo(
    () =>
      buildGlobalUniquenessRegistry(
        products,
        state.rejectedSourceUrls,
        state.rejectedHashes
      ),
    [products, state.rejectedSourceUrls, state.rejectedHashes]
  );

  const queueSummary = useMemo(
    () => buildAutopilotPriorityQueue(products, state, registry),
    [products, state, registry]
  );

  const topDuplicateClusters = useMemo(
    () => getTopDuplicatePhotoClusters(products, 5, 6),
    [products]
  );

  const reviewItems = useMemo(() => {
    const productById = new Map<string, any>();
    products.forEach((p: any) => productById.set(String(p.id), p));
    const list = Object.values(state.needsReview)
      .filter((item) => productById.has(item.id))
      .map((item) => {
        const prod = productById.get(item.id);
        return {
          ...item,
          stock: Number(prod?.stock ?? item.stock ?? 0) || 0,
          name: String(prod?.name || item.name),
          category: String(prod?.category || item.category || ''),
          article: String(prod?.article || ''),
          brand: String(prod?.brand || ''),
          type: (prod?.type === 'plumbing' ? 'plumbing' : 'auto') as 'auto' | 'plumbing',
        };
      })
      .sort((a, b) => {
        const aIn = a.stock > 0 ? 1 : 0;
        const bIn = b.stock > 0 ? 1 : 0;
        if (aIn !== bIn) return bIn - aIn;
        if (a.stock !== b.stock) return b.stock - a.stock;
        return a.name.localeCompare(b.name, 'uk');
      });
    return list;
  }, [products, state.needsReview]);

  useEffect(() => {
    onReviewCountChange?.(reviewItems.length);
  }, [reviewItems.length, onReviewCountChange]);

  const filteredReviewItems = useMemo(() => {
    if (!reviewSearch.trim()) return reviewItems;
    const q = reviewSearch.toLowerCase();
    return reviewItems.filter(
      (i) =>
        i.name.toLowerCase().includes(q) ||
        i.category.toLowerCase().includes(q) ||
        i.article.toLowerCase().includes(q)
    );
  }, [reviewItems, reviewSearch]);

  // Build rule-compliant Firestore update payload for a single product
  const buildProductFirestorePatch = useCallback(
    (prod: any, upd: PendingFirestorePhotoUpdate, nowIso: string) => {
      const rawName = typeof prod?.name === 'string' ? prod.name.trim() : '';
      const safeName = (rawName || `Товар ${String(upd.id).slice(0, 40)}`).slice(0, 195);
      const numPrice = Number(prod?.price);
      const safePrice = Number.isFinite(numPrice) && numPrice >= 0 ? numPrice : 0;
      const safeType = prod?.type === 'plumbing' ? 'plumbing' : 'auto';
      const safeBrand = typeof prod?.brand === 'string' ? prod.brand.trim().slice(0, 95) : '';
      const safeCategory = typeof prod?.category === 'string' ? prod.category.trim().slice(0, 95) : '';

      const cleanUrl = upd.imageUrl.trim();
      const imageFields = buildCompactImageFields(cleanUrl);

      const specsObj = parseSpecsSafe(prod?.specs);
      if (cleanUrl) {
        specsObj.photoApproved = true;
        specsObj.photoApprovedAt = nowIso;
        specsObj.photoNeedsReview = false;
        specsObj.photoSource = upd.markManual ? 'manual_unique' : 'autopilot_web';
        if (upd.markManual) specsObj.photoManual = true;
        if (upd.sourceUrl) specsObj.photoSourceUrl = upd.sourceUrl;
        if (upd.compressedHash) specsObj.photoHash = upd.compressedHash;
        if (upd.rawSha256) specsObj.photoRawSha256 = upd.rawSha256;
        if (typeof upd.relevanceScore === 'number') specsObj.photoRelevanceScore = upd.relevanceScore;
        if (upd.strategy) specsObj.photoStrategy = upd.strategy;
      } else {
        specsObj.photoApproved = false;
        specsObj.photoNeedsReview = Boolean(upd.markNeedsReview);
        delete specsObj.photoSourceUrl;
        delete specsObj.photoHash;
        delete specsObj.photoRawSha256;
      }

      const specsJson = JSON.stringify(specsObj);
      const payload: Record<string, any> = {
        ...imageFields,
        name: safeName,
        price: safePrice,
        type: safeType,
        brand: safeBrand,
        category: safeCategory,
        specs: specsJson,
        updated_at: serverTimestamp(),
      };

      return { payload, specsJson, cleanUrl };
    },
    []
  );

  // Flush buffered Firestore updates in size-safe writeBatch chunks with daily write budget guard & 0 extra reads
  const flushBufferedUpdates = useCallback(
    async (explicitUpdates?: PendingFirestorePhotoUpdate[]): Promise<{
      committedIds: string[];
      quotaHit: boolean;
      budgetCapHit?: boolean;
    }> => {
      let toFlush = explicitUpdates ? [...explicitUpdates] : pendingBufferRef.current.splice(0);
      if (!explicitUpdates) setBufferedCount(0);
      if (toFlush.length === 0) return { committedIds: [], quotaHit: false };

      let budgetCapHit = false;
      const dailyLimit = Number(stateRef.current.settings.dailyWriteLimit || 0);
      if (!explicitUpdates && dailyLimit > 0) {
        const usedToday = getDailyFirestoreWriteCount().writes;
        const remainingBudget = Math.max(0, dailyLimit - usedToday);
        if (remainingBudget <= 0) {
          pendingBufferRef.current.unshift(...toFlush);
          setBufferedCount(pendingBufferRef.current.length);
          setDailyWritesToday(usedToday);
          return { committedIds: [], quotaHit: true, budgetCapHit: true };
        }
        if (toFlush.length > remainingBudget) {
          const overflow = toFlush.slice(remainingBudget);
          toFlush = toFlush.slice(0, remainingBudget);
          pendingBufferRef.current.unshift(...overflow);
          setBufferedCount(pendingBufferRef.current.length);
          budgetCapHit = true;
        }
      }

      const productById = new Map<string, any>();
      productsRef.current.forEach((p: any) => productById.set(String(p.id), p));
      const nowIso = new Date().toISOString();

      const committedIds: string[] = [];
      const cachePatches = new Map<string, Record<string, any>>();
      let quotaHit = false;
      let chunksCommitted = 0;

      // Group prepared docs into safe Firestore writeBatch chunks (<= 120 ops & <= 3.2 MB payload)
      type PreparedDoc = { id: string; payload: Record<string, any>; cleanUrl: string; specsJson: string; approxBytes: number };
      const chunks: PreparedDoc[][] = [];
      let currentChunk: PreparedDoc[] = [];
      let currentBytes = 0;

      for (const upd of toFlush) {
        const prod = productById.get(upd.id);
        const { payload, specsJson, cleanUrl } = buildProductFirestorePatch(prod, upd, nowIso);
        const approxBytes = cleanUrl.length + specsJson.length + 512;
        if (currentChunk.length > 0 && (currentChunk.length >= 120 || currentBytes + approxBytes > 3_200_000)) {
          chunks.push(currentChunk);
          currentChunk = [];
          currentBytes = 0;
        }
        currentChunk.push({ id: upd.id, payload, cleanUrl, specsJson, approxBytes });
        currentBytes += approxBytes;
      }
      if (currentChunk.length > 0) chunks.push(currentChunk);

      for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
        const prepared = chunks[cIdx];
        const batch = writeBatch(db);
        for (const item of prepared) {
          batch.update(doc(db, 'products', item.id), item.payload);
        }

        try {
          await batch.commit();
          chunksCommitted++;
          for (const item of prepared) {
            committedIds.push(item.id);
            cachePatches.set(item.id, {
              image: item.cleanUrl,
              image_url: item.cleanUrl,
              raw_image_url: item.cleanUrl,
              specs: item.specsJson,
            });
          }
        } catch (batchErr: any) {
          const msg = String(batchErr?.code || batchErr?.message || '').toLowerCase();
          if (msg.includes('resource-exhausted') || msg.includes('quota')) {
            quotaHit = true;
            if (!explicitUpdates) {
              const remainingIds = new Set(chunks.slice(cIdx).flat().map((x) => x.id));
              const reQueue = toFlush.filter((u) => remainingIds.has(u.id));
              pendingBufferRef.current.unshift(...reQueue);
              setBufferedCount(pendingBufferRef.current.length);
            }
            break;
          } else {
            // Single-doc fallback to isolate any malformed legacy doc
            for (const item of prepared) {
              try {
                await updateDoc(doc(db, 'products', item.id), item.payload);
                committedIds.push(item.id);
                cachePatches.set(item.id, {
                  image: item.cleanUrl,
                  image_url: item.cleanUrl,
                  raw_image_url: item.cleanUrl,
                  specs: item.specsJson,
                });
              } catch (singleErr: any) {
                const sMsg = String(singleErr?.code || singleErr?.message || '').toLowerCase();
                if (sMsg.includes('resource-exhausted') || sMsg.includes('quota')) {
                  quotaHit = true;
                  break;
                }
                if (sMsg.includes('permission-denied') || sMsg.includes('insufficient permissions')) {
                  try {
                    await updateDoc(doc(db, 'products', item.id), {
                      ...item.payload,
                      purchase_price: deleteField(),
                      purchasePrice: deleteField(),
                      warehouse_location: deleteField(),
                      warehouseLocation: deleteField(),
                    });
                    committedIds.push(item.id);
                    cachePatches.set(item.id, {
                      image: item.cleanUrl,
                      image_url: item.cleanUrl,
                      raw_image_url: item.cleanUrl,
                      specs: item.specsJson,
                    });
                    continue;
                  } catch (repairErr) {
                    console.warn(`Autopilot skipped single doc update ${item.id} after repair retry:`, repairErr);
                    continue;
                  }
                }
                console.warn(`Autopilot skipped single doc update ${item.id}:`, singleErr);
              }
            }
            if (quotaHit) break;
          }
        }
      }

      if (cachePatches.size > 0) {
        const nextDailyWrites = recordDailyFirestoreWrites(committedIds.length);
        setDailyWritesToday(nextDailyWrites);

        onProductsPatchedLocally(cachePatches);
        await patchCachedProducts(cachePatches);

        const committedSet = new Set(committedIds);
        updatePersistedState((prev) => {
          const nextProcessed = new Set(prev.processedIds);
          for (const cid of committedIds) nextProcessed.add(cid);
          return {
            ...prev,
            processedIds: Array.from(nextProcessed),
            recentAssigned: prev.recentAssigned.map((entry) =>
              committedSet.has(entry.id) ? { ...entry, persisted: true } : entry
            ),
            stats: {
              ...prev.stats,
              batchesCommitted: prev.stats.batchesCommitted + Math.max(1, chunksCommitted),
            },
          };
        });
      }

      return { committedIds, quotaHit: quotaHit || budgetCapHit, budgetCapHit };
    },
    [buildProductFirestorePatch, onProductsPatchedLocally, updatePersistedState]
  );

  type AutoPickOutcome =
    | {
        ok: true;
        imageUrl: string;
        sourceUrl: string;
        domain: string;
        relevanceScore: number;
        strategy: string;
        rawSha256?: string;
        compressedHash: string;
        usedAiQuery: boolean;
      }
    | {
        ok: false;
        reason: string;
        triedQueries: string[];
        duplicatesHit: number;
        rateLimited?: boolean;
      };

  // Processes a single server auto-pick response item (supports instant direct CDN URLs + compact inline fallback)
  const finalizeAutoPickPayload = useCallback(
    async (itemId: string, data: any): Promise<AutoPickOutcome> => {
      const triedQueries: string[] = Array.isArray(data?.triedQueries) ? data.triedQueries : [];
      if (!data?.ok || !data?.sourceUrl || (!data?.directUrl && !data?.dataUrl)) {
        return {
          ok: false,
          reason: data?.reason || data?.error || 'Не знайдено релевантного фото',
          triedQueries,
          duplicatesHit: Number(data?.duplicatesHit) || 0,
          rateLimited: Boolean(data?.rateLimited),
        };
      }

      const normSource = normalizeSourceTrackingKey(String(data.sourceUrl));
      const rawSha = typeof data.sha256 === 'string' ? data.sha256.toLowerCase() : undefined;

      if (
        !normSource ||
        liveUsedUrlsRef.current.has(normSource) ||
        (rawSha && (liveUsedHashesRef.current.has(rawSha) || liveUsedHashesRef.current.has(rawSha.slice(0, 24))))
      ) {
        return {
          ok: false,
          reason: 'Знайдене фото вже використано для іншого товару',
          triedQueries,
          duplicatesHit: (Number(data?.duplicatesHit) || 0) + 1,
        };
      }

      // Ultra-fast direct CDN path: ~0ms processing, ~90 bytes in Firestore, zero canvas/base64 stall!
      if (typeof data.directUrl === 'string' && data.directUrl.startsWith('https://')) {
        const directUrl = data.directUrl.trim();
        const normDirect = normalizeSourceTrackingKey(directUrl);
        if (!normDirect || liveUsedUrlsRef.current.has(normDirect)) {
          return {
            ok: false,
            reason: 'Знайдене фото вже використано для іншого товару',
            triedQueries,
            duplicatesHit: (Number(data?.duplicatesHit) || 0) + 1,
          };
        }

        const compactHash = (rawSha ? rawSha.slice(0, 24) : normDirect.slice(-24)).toLowerCase();
        liveUsedUrlsRef.current.add(normSource);
        liveUsedUrlsRef.current.add(normDirect);
        liveUsedHashesRef.current.add(compactHash);
        if (rawSha) {
          liveUsedHashesRef.current.add(rawSha);
          liveUsedHashesRef.current.add(rawSha.slice(0, 24));
        }

        return {
          ok: true,
          imageUrl: directUrl,
          sourceUrl: String(data.sourceUrl),
          domain: String(data.domain || ''),
          relevanceScore: Number(data.relevanceScore) || 50,
          strategy: String(data.strategy || 'exact'),
          rawSha256: rawSha,
          compressedHash: compactHash,
          usedAiQuery: Boolean(data.usedAiQueryExpansion),
        };
      }

      // Fallback path for non-CDN domains: compress compactly & check hash uniqueness
      try {
        const uploaded = await processDataUrlToProductImage(String(data.dataUrl), itemId);
        const compHash = uploaded.hash.toLowerCase();

        if (liveUsedHashesRef.current.has(compHash)) {
          return {
            ok: false,
            reason: 'Стиснуте фото збігається з уже наявним у каталозі',
            triedQueries,
            duplicatesHit: (Number(data?.duplicatesHit) || 0) + 1,
          };
        }

        liveUsedUrlsRef.current.add(normSource);
        const normStorage = normalizeSourceTrackingKey(uploaded.url);
        if (normStorage) liveUsedUrlsRef.current.add(normStorage);
        liveUsedHashesRef.current.add(compHash);
        if (rawSha) {
          liveUsedHashesRef.current.add(rawSha);
          liveUsedHashesRef.current.add(rawSha.slice(0, 24));
        }

        return {
          ok: true,
          imageUrl: uploaded.url,
          sourceUrl: String(data.sourceUrl),
          domain: String(data.domain || ''),
          relevanceScore: Number(data.relevanceScore) || 50,
          strategy: String(data.strategy || 'exact'),
          rawSha256: rawSha,
          compressedHash: compHash,
          usedAiQuery: Boolean(data.usedAiQueryExpansion),
        };
      } catch (err: any) {
        if (err?.name === 'AbortError') throw err;
        return {
          ok: false,
          reason: err?.message || 'Не вдалося обробити завантажене фото',
          triedQueries,
          duplicatesHit: Number(data?.duplicatesHit) || 0,
        };
      }
    },
    []
  );

  // Core search-and-import helper for a single product (used for manual Swap)
  const findAndImportUniquePhotoForProduct = useCallback(
    async (
      item: {
        id: string;
        name: string;
        article: string;
        brand: string;
        category: string;
        type: 'auto' | 'plumbing';
      },
      authHeaders: Record<string, string>,
      sessionId: string,
      settings: AutopilotPersistedState['settings'],
      signal?: AbortSignal
    ): Promise<AutoPickOutcome> => {
      const resp = await fetch('/api/ai/photos/auto-pick', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        signal,
        body: JSON.stringify({
          name: item.name,
          article: item.article,
          brand: item.brand,
          category: item.category,
          type: item.type,
          sessionId,
          limit: 8,
          multiStrategy: true,
          useAiQueryFallback: settings.useAiQueryExpansion,
          minRelevance: settings.minRelevance,
          preferDirectUrl: settings.preferDirectCdnUrls !== false,
        }),
      });

      if (resp.status === 429) {
        return {
          ok: false,
          reason: 'Тимчасове обмеження частоти пошуку',
          triedQueries: [],
          duplicatesHit: 0,
          rateLimited: true,
        };
      }

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        return {
          ok: false,
          reason: data?.reason || data?.error || `Помилка пошуку (${resp.status})`,
          triedQueries: Array.isArray(data?.triedQueries) ? data.triedQueries : [],
          duplicatesHit: Number(data?.duplicatesHit) || 0,
          rateLimited: Boolean(data?.rateLimited),
        };
      }

      return finalizeAutoPickPayload(item.id, data);
    },
    [finalizeAutoPickPayload]
  );

  // Main Autopilot Runner (entire priority queue, retry needsReview items, OR targeted duplicate cluster cleanup)
  const startAutopilot = useCallback(
    async (options?: { retryReviewOnly?: boolean; targetImageUrl?: string; label?: string }) => {
      if (status === 'running' || status === 'pausing') return;
      onError(null);
      setQuotaBanner(null);

      if (!hasFirestoreWriteAuth) {
        const ok = await onConnectGoogleAdmin();
        if (!ok) return;
      }

      const currentProducts = productsRef.current;
      const currentState = stateRef.current;
      const freshRegistry = buildGlobalUniquenessRegistry(
        currentProducts,
        currentState.rejectedSourceUrls,
        currentState.rejectedHashes
      );

      liveUsedUrlsRef.current = new Set(freshRegistry.usedUrls);
      liveUsedHashesRef.current = new Set(freshRegistry.usedHashes);

      let runQueue: AutopilotQueueItem[];
      if (options?.targetImageUrl) {
        runQueue = buildAutopilotPriorityQueue(currentProducts, currentState, freshRegistry, {
          targetImageUrl: options.targetImageUrl,
        }).queue;
      } else if (options?.retryReviewOnly) {
        const reviewIds = new Set(Object.keys(currentState.needsReview));
        if (reviewIds.size === 0) {
          onNotify('Черга «На доопрацювання» порожня.');
          return;
        }
        runQueue = buildAutopilotPriorityQueue(currentProducts, currentState, freshRegistry, {
          includeReviewItems: true,
          onlyIds: reviewIds,
        }).queue;
      } else {
        runQueue = buildAutopilotPriorityQueue(currentProducts, currentState, freshRegistry).queue;
      }

      if (runQueue.length === 0) {
        setStatus('completed');
        onNotify(
          options?.targetImageUrl
            ? 'Усі товари з цим дубльованим фото вже оновлено!'
            : 'Усі товари в обраному режимі вже оброблено!'
        );
        return;
      }

      // Guard: check safe daily write cap before starting
      const dailyLimitStart = Number(currentState.settings.dailyWriteLimit || 0);
      const writesTodayStart = getDailyFirestoreWriteCount().writes;
      setDailyWritesToday(writesTodayStart);
      if (dailyLimitStart > 0 && writesTodayStart >= dailyLimitStart) {
        setQuotaBanner(
          `Досягнуто безпечного денного ліміту записів (${writesTodayStart.toLocaleString('uk-UA')} / ${dailyLimitStart.toLocaleString('uk-UA')}), щоб залишити запас для замовлень і чату на безкоштовному тарифі Firebase. Продовжіть завтра або збільшіть ліміт у «Параметрах».`
        );
        setStatus('quota_paused');
        return;
      }

      stopRequestedRef.current = false;
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setStatus('running');
      setSessionProcessedCount(0);
      setSessionTotalTarget(runQueue.length);
      setLiveSpeedPerSec(0);
      setCurrentTaskLabel('Синхронізація глобального реєстру унікальності з сервером...');

      try {
        let authHeaders = await getAdminAuthHeaders(true);
        let lastTokenRefresh = Date.now();

        await syncAutopilotSessionRegistry(
          currentState.sessionId,
          liveUsedUrlsRef.current,
          liveUsedHashesRef.current,
          authHeaders,
          controller.signal
        );

        let consecutiveRateLimits = 0;
        let consecutiveServerErrors = 0;
        let fatalRunError: string | null = null;
        let nextIndex = 0;
        let completedCount = 0;
        let quotaPaused = false;
        let budgetCapReached = false;
        const sessionStartMs = Date.now();
        let flushChain: Promise<void> = Promise.resolve();

        const scheduleSafeFlush = () => {
          flushChain = flushChain
            .catch(() => {})
            .then(async () => {
              if (quotaPaused || pendingBufferRef.current.length === 0) return;
              setCurrentTaskLabel(`Збереження пачки (${pendingBufferRef.current.length} фото) у Firestore...`);
              const { quotaHit, budgetCapHit } = await flushBufferedUpdates();
              if (quotaHit) {
                quotaPaused = true;
                if (budgetCapHit) budgetCapReached = true;
                stopRequestedRef.current = true;
              }
            });
          return flushChain;
        };

        // Turbo batched streaming: 4 concurrent HTTP streams × 8 products/request = 32 products in parallel
        // with 1 batched Vision call per stream (~10+ Vision-verified products/sec, zero rate-limit pileup!)
        const isDeepRetry = Boolean(options?.retryReviewOnly);
        const isTurbo = !isDeepRetry && stateRef.current.settings.turboMode !== false;
        const CHUNK_SIZE = isDeepRetry ? 4 : isTurbo ? 8 : 5;
        const MAX_STREAMS = isDeepRetry ? 2 : isTurbo ? 4 : 2;
        const STREAM_WORKERS = Math.min(MAX_STREAMS, Math.max(1, Math.ceil(runQueue.length / CHUNK_SIZE)));

        const runBatchStreamWorker = async () => {
          while (!stopRequestedRef.current && !controller.signal.aborted && !quotaPaused) {
            const startIdx = nextIndex;
            if (startIdx >= runQueue.length) break;
            const chunk = runQueue.slice(startIdx, startIdx + CHUNK_SIZE);
            nextIndex = startIdx + chunk.length;
            if (chunk.length === 0) break;

            // Refresh Firebase ID token every 15 minutes during multi-hour runs
            if (Date.now() - lastTokenRefresh > 15 * 60 * 1000) {
              authHeaders = await getAdminAuthHeaders(true);
              lastTokenRefresh = Date.now();
            }

            const firstItem = chunk[0];
            const bucketTag = firstItem.bucket === 'in_stock' ? `В наявності` : '0 шт';
            setCurrentTaskLabel(
              `[${isTurbo ? 'Турбо' : 'Глибокий'} · ${bucketTag} · ${chunk.length} шт] ${firstItem.name}`
            );

            let batchResults: any[] = [];
            try {
              const reqBody = JSON.stringify({
                sessionId: stateRef.current.sessionId,
                minRelevance: stateRef.current.settings.minRelevance,
                useAiQueryFallback: isDeepRetry ? true : stateRef.current.settings.useAiQueryExpansion,
                preferDirectUrl: stateRef.current.settings.preferDirectCdnUrls !== false,
                fastMode: isTurbo,
                items: chunk.map((it) => ({
                  id: it.id,
                  name: it.name,
                  article: it.article,
                  brand: it.brand,
                  category: it.category,
                  type: it.type,
                })),
              });

              let resp = await fetch('/api/ai/photos/auto-pick-batch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                signal: controller.signal,
                body: reqBody,
              });

              if (resp.status === 401) {
                const fresh = await getAdminAuthHeaders(true);
                if (fresh.Authorization) {
                  authHeaders = fresh;
                  lastTokenRefresh = Date.now();
                  resp = await fetch('/api/ai/photos/auto-pick-batch', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', ...authHeaders },
                    signal: controller.signal,
                    body: reqBody,
                  });
                }
              }

              if (resp.status === 429) {
                consecutiveRateLimits++;
                const backoffMs = Math.min(8000, consecutiveRateLimits * 2000);
                setCurrentTaskLabel(`Пауза ${Math.round(backoffMs / 1000)}с через ліміт запитів пошуку...`);
                await sleep(backoffMs);
                if (!stopRequestedRef.current && !controller.signal.aborted) {
                  runQueue.push(...chunk);
                }
                continue;
              }

              const json = await resp.json().catch(() => ({}));
              if (!resp.ok) {
                if (resp.status === 401 || resp.status === 403) {
                  fatalRunError =
                    json?.error || 'Сесія адміністратора недійсна або прострочена. Увійдіть через Google повторно.';
                  stopRequestedRef.current = true;
                  break;
                }
                consecutiveServerErrors++;
                if (consecutiveServerErrors <= 4 && !stopRequestedRef.current && !controller.signal.aborted) {
                  const backoffMs = Math.min(10000, consecutiveServerErrors * 2500);
                  setCurrentTaskLabel(
                    `Тимчасова помилка сервера (${resp.status}), пауза ${Math.round(backoffMs / 1000)}с — уже оброблені фото зберігаються...`
                  );
                  runQueue.push(...chunk);
                  await sleep(backoffMs);
                  continue;
                }
                fatalRunError = json?.error || `Помилка сервера підбору фото (${resp.status}).`;
                stopRequestedRef.current = true;
                break;
              }
              consecutiveServerErrors = 0;
              batchResults = Array.isArray(json?.results) ? json.results : [];
            } catch (reqErr: any) {
              if (reqErr?.name === 'AbortError' || stopRequestedRef.current) break;
              console.warn('Autopilot batch request error:', reqErr);
              consecutiveServerErrors++;
              if (consecutiveServerErrors <= 4) {
                runQueue.push(...chunk);
                await sleep(Math.min(8000, consecutiveServerErrors * 2000));
                continue;
              }
              fatalRunError = reqErr?.message || 'Помилка мережі під час підбору фото.';
              stopRequestedRef.current = true;
              break;
            }

            if (stopRequestedRef.current || controller.signal.aborted || quotaPaused) break;

            const resultById = new Map<string, any>();
            for (const r of batchResults) {
              if (r && r.id) resultById.set(String(r.id), r);
            }

            const newlyAssignedLogs: AutopilotAssignedLogEntry[] = [];
            const newlyAssignedIds: string[] = [];
            const newlyFailedReviews: Record<string, AutopilotNeedsReviewItem> = {};
            const newlyProcessedIds: string[] = [];
            let aiQueryDelta = 0;
            let sentToReviewDelta = 0;
            let dupSkipDelta = 0;
            let anyRateLimited = false;

            for (const item of chunk) {
              if (stopRequestedRef.current || controller.signal.aborted || quotaPaused) break;
              const rawRes = resultById.get(item.id) || { ok: false, reason: 'Немає відповіді сервера' };

              if (rawRes.rateLimited) {
                anyRateLimited = true;
                runQueue.push(item);
                continue;
              }

              const outcome = await finalizeAutoPickPayload(item.id, rawRes);

              if (outcome.ok) {
                consecutiveRateLimits = 0;
                pendingBufferRef.current.push({
                  id: item.id,
                  imageUrl: outcome.imageUrl,
                  sourceUrl: outcome.sourceUrl,
                  rawSha256: outcome.rawSha256,
                  compressedHash: outcome.compressedHash,
                  relevanceScore: outcome.relevanceScore,
                  strategy: outcome.strategy,
                });

                newlyAssignedIds.push(item.id);
                // Do NOT mark in processedIds until flushBufferedUpdates confirms Firestore commit
                if (outcome.usedAiQuery) aiQueryDelta++;

                newlyAssignedLogs.push({
                  id: item.id,
                  name: item.name,
                  category: item.category,
                  type: item.type,
                  stock: item.stock,
                  imageUrl: outcome.imageUrl,
                  sourceUrl: outcome.sourceUrl,
                  domain: outcome.domain,
                  relevanceScore: outcome.relevanceScore,
                  strategy: outcome.strategy,
                  rawSha256: outcome.rawSha256,
                  compressedHash: outcome.compressedHash,
                  assignedAt: new Date().toISOString(),
                  persisted: false,
                });
              } else {
                const failedOutcome = outcome as {
                  ok: false;
                  reason: string;
                  triedQueries: string[];
                  duplicatesHit: number;
                };
                consecutiveRateLimits = 0;

                // Only spend a Firestore write on a failed item if it currently has a duplicate/bad photo that MUST be cleared
                if (item.isDuplicate || item.isBad) {
                  pendingBufferRef.current.push({
                    id: item.id,
                    imageUrl: '',
                    markNeedsReview: true,
                  });
                } else {
                  newlyProcessedIds.push(item.id);
                }

                sentToReviewDelta++;
                dupSkipDelta += failedOutcome.duplicatesHit;
                newlyFailedReviews[item.id] = {
                  id: item.id,
                  name: item.name,
                  category: item.category,
                  type: item.type,
                  stock: item.stock,
                  reason: failedOutcome.reason,
                  triedQueries: failedOutcome.triedQueries,
                  updatedAt: new Date().toISOString(),
                };
              }

              completedCount++;
            }

            setBufferedCount(pendingBufferRef.current.length);
            setSessionProcessedCount(completedCount);
            const elapsedSec = Math.max(0.5, (Date.now() - sessionStartMs) / 1000);
            setLiveSpeedPerSec(Number((completedCount / elapsedSec).toFixed(1)));

            if (newlyProcessedIds.length > 0 || newlyAssignedLogs.length > 0 || Object.keys(newlyFailedReviews).length > 0) {
              const assignedIdSet = new Set(newlyAssignedIds);
              updatePersistedState((prev) => {
                const nextReview = { ...prev.needsReview, ...newlyFailedReviews };
                for (const aid of newlyAssignedIds) {
                  delete nextReview[aid];
                }
                const processedSet = new Set(prev.processedIds);
                for (const pid of newlyProcessedIds) processedSet.add(pid);

                return {
                  ...prev,
                  processedIds: Array.from(processedSet),
                  needsReview: nextReview,
                  recentAssigned: [
                    ...newlyAssignedLogs.reverse(),
                    ...prev.recentAssigned.filter((e) => !assignedIdSet.has(e.id)),
                  ].slice(0, 60),
                  stats: {
                    ...prev.stats,
                    assignedWeb: prev.stats.assignedWeb + newlyAssignedLogs.length,
                    assignedAiQuery: prev.stats.assignedAiQuery + aiQueryDelta,
                    sentToReview: prev.stats.sentToReview + sentToReviewDelta,
                    duplicatesSkipped: prev.stats.duplicatesSkipped + dupSkipDelta,
                  },
                };
              });
            }

            if (anyRateLimited) {
              consecutiveRateLimits++;
              await sleep(Math.min(6000, consecutiveRateLimits * 1500));
            }

            // Flush to Firestore frequently (every <= 20 buffered items) so processed photos are never left waiting in memory
            const flushThreshold = Math.min(20, Math.max(4, stateRef.current.settings.batchFlushSize || 16));
            if (pendingBufferRef.current.length >= flushThreshold) {
              const flushPromise = scheduleSafeFlush();
              if (pendingBufferRef.current.length >= flushThreshold * 2) {
                await flushPromise;
              }
            }
          }
        };

        await Promise.allSettled(Array.from({ length: STREAM_WORKERS }, () => runBatchStreamWorker()));
        await flushChain.catch(() => {});

        if (quotaPaused) {
          const capVal = Number(stateRef.current.settings.dailyWriteLimit || 0);
          setQuotaBanner(
            budgetCapReached && capVal > 0
              ? `Досягнуто безпечного денного ліміту записів (${capVal.toLocaleString('uk-UA')} / 20 000 Firestore). Автопілот на паузі, щоб залишити запас для замовлень і чату — увесь прогрес збережено.`
              : 'Досягнуто денного ліміту записів Firestore (Quota). Автопілот поставлено на безпечну паузу — увесь прогрес збережено, продовжіть пізніше.'
          );
          setStatus('quota_paused');
          setCurrentTaskLabel('');
          return;
        }

        // ALWAYS flush any remaining buffered photos before stopping/completing — even after an error!
        let finalFlushedCount = 0;
        if (pendingBufferRef.current.length > 0) {
          setCurrentTaskLabel(`Збереження ${pendingBufferRef.current.length} оброблених фото у Firestore...`);
          const { committedIds, quotaHit, budgetCapHit } = await flushBufferedUpdates();
          finalFlushedCount = committedIds.length;
          if (quotaHit) {
            const capVal = Number(stateRef.current.settings.dailyWriteLimit || 0);
            setQuotaBanner(
              budgetCapHit && capVal > 0
                ? `Досягнуто безпечного денного ліміту записів (${capVal.toLocaleString('uk-UA')} / 20 000 Firestore). Увесь прогрес збережено.`
                : 'Досягнуто денного ліміту записів Firestore (Quota). Прогрес збережено.'
            );
            setStatus('quota_paused');
            setCurrentTaskLabel('');
            return;
          }
        }

        if (fatalRunError) {
          const savedNote =
            finalFlushedCount > 0 || completedCount > 0
              ? ` Усі вже оброблені фото (${completedCount} шт) збережено в базу даних.`
              : '';
          onError(`${fatalRunError}${savedNote}`);
          setStatus('paused');
        } else if (stopRequestedRef.current) {
          setStatus('paused');
          onNotify('Автопілот на паузі. Усі підібрані фото збережено в базу даних.');
        } else {
          setStatus('completed');
          onNotify('Прогін автопілоту завершено! Усі знайдені унікальні фото збережено.');
        }
      } catch (err: any) {
        // ALWAYS flush whatever was already processed before surfacing the error
        let rescuedCount = 0;
        try {
          if (pendingBufferRef.current.length > 0) {
            setCurrentTaskLabel(`Аварійне збереження ${pendingBufferRef.current.length} оброблених фото...`);
            const res = await flushBufferedUpdates();
            rescuedCount = res.committedIds.length;
          }
        } catch (flushErr) {
          console.error('Emergency flush after autopilot error failed:', flushErr);
        }

        if (err?.name === 'AbortError' || stopRequestedRef.current) {
          setStatus('paused');
        } else {
          console.error('Autopilot failed:', err);
          const rescuedNote =
            rescuedCount > 0 ? ` Встигли зберегти ${rescuedCount} вже оброблених фото в Firestore.` : '';
          onError(`${err?.message || 'Помилка роботи автопілоту.'}${rescuedNote}`);
          setStatus('paused');
        }
      } finally {
        setCurrentTaskLabel('');
        setLiveSpeedPerSec(0);
        abortControllerRef.current = null;
      }
    },
    [
      status,
      hasFirestoreWriteAuth,
      onConnectGoogleAdmin,
      finalizeAutoPickPayload,
      flushBufferedUpdates,
      updatePersistedState,
      onNotify,
      onError,
    ]
  );

  const lastHandledLaunchIdRef = useRef<number>(0);
  useEffect(() => {
    if (!externalLaunchRequest || externalLaunchRequest.id === lastHandledLaunchIdRef.current) return;
    if (status === 'running' || status === 'pausing') return;
    lastHandledLaunchIdRef.current = externalLaunchRequest.id;
    onExternalLaunchConsumed?.();
    startAutopilot({
      targetImageUrl: externalLaunchRequest.targetImageUrl,
      label: externalLaunchRequest.label,
    });
  }, [externalLaunchRequest, status, startAutopilot, onExternalLaunchConsumed]);

  const handlePauseAutopilot = () => {
    if (status !== 'running') return;
    stopRequestedRef.current = true;
    setStatus('pausing');
    setCurrentTaskLabel('Завершення поточного товару та збереження пачки...');
    try {
      abortControllerRef.current?.abort();
    } catch {}
  };

  const handleResetProgress = () => {
    if (status === 'running' || status === 'pausing') return;
    const fresh = createInitialAutopilotState();
    fresh.settings = { ...state.settings };
    setState(fresh);
    stateRef.current = fresh;
    saveAutopilotState(fresh);
    setStatus('idle');
    setQuotaBanner(null);
    setSessionProcessedCount(0);
    setSessionTotalTarget(0);
    onNotify('Чекпойнт автопілоту скинуто. Чергу побудовано заново за актуальним каталогом.');
  };

  // Instant quality control: Swap assigned photo for next unique match
  const handleSwapAssignedPhoto = async (entry: AutopilotAssignedLogEntry) => {
    if (swappingId || rejectingId) return;
    setSwappingId(entry.id);
    onError(null);
    try {
      if (!hasFirestoreWriteAuth) {
        const ok = await onConnectGoogleAdmin();
        if (!ok) return;
      }
      const prod: any = productsRef.current.find((p: any) => String(p.id) === entry.id);
      if (!prod) return;

      const rejectedUrlNorm = normalizeSourceTrackingKey(entry.sourceUrl);
      const rejectedStorageNorm = normalizeSourceTrackingKey(entry.imageUrl);
      const nextRejectedUrls = Array.from(
        new Set([...stateRef.current.rejectedSourceUrls, rejectedUrlNorm, rejectedStorageNorm].filter(Boolean))
      );
      const nextRejectedHashes = Array.from(
        new Set(
          [
            ...stateRef.current.rejectedHashes,
            entry.compressedHash,
            entry.rawSha256 || '',
          ].filter((h) => h.length >= 10)
        )
      );

      updatePersistedState((prev) => ({
        ...prev,
        rejectedSourceUrls: nextRejectedUrls,
        rejectedHashes: nextRejectedHashes,
      }));

      // Sync freshly rejected URL & hash into server session registry
      const authHeaders = await getAdminAuthHeaders();
      const freshReg = buildGlobalUniquenessRegistry(
        productsRef.current,
        nextRejectedUrls,
        nextRejectedHashes
      );
      liveUsedUrlsRef.current = new Set(freshReg.usedUrls);
      liveUsedHashesRef.current = new Set(freshReg.usedHashes);

      await syncAutopilotSessionRegistry(
        stateRef.current.sessionId,
        liveUsedUrlsRef.current,
        liveUsedHashesRef.current,
        authHeaders
      );

      const outcome = await findAndImportUniquePhotoForProduct(
        {
          id: entry.id,
          name: String(prod.name || entry.name),
          article: String(prod.article || ''),
          brand: String(prod.brand || ''),
          category: String(prod.category || entry.category),
          type: prod.type === 'plumbing' ? 'plumbing' : 'auto',
        },
        authHeaders,
        stateRef.current.sessionId,
        stateRef.current.settings
      );

      if (outcome.ok) {
        await flushBufferedUpdates([
          {
            id: entry.id,
            imageUrl: outcome.imageUrl,
            sourceUrl: outcome.sourceUrl,
            rawSha256: outcome.rawSha256,
            compressedHash: outcome.compressedHash,
            relevanceScore: outcome.relevanceScore,
            strategy: outcome.strategy,
          },
        ]);

        const updatedEntry: AutopilotAssignedLogEntry = {
          ...entry,
          imageUrl: outcome.imageUrl,
          sourceUrl: outcome.sourceUrl,
          domain: outcome.domain,
          relevanceScore: outcome.relevanceScore,
          strategy: outcome.strategy,
          rawSha256: outcome.rawSha256,
          compressedHash: outcome.compressedHash,
          assignedAt: new Date().toISOString(),
          persisted: true,
        };

        updatePersistedState((prev) => ({
          ...prev,
          recentAssigned: prev.recentAssigned.map((e) => (e.id === entry.id ? updatedEntry : e)),
        }));
        onNotify(`Підібрано інше унікальне фото для «${entry.name.slice(0, 40)}».`);
      } else {
        const failedOutcome = outcome as {
          ok: false;
          reason: string;
          triedQueries: string[];
        };
        // No other unique match -> clear photo & move to Needs Review
        await flushBufferedUpdates([{ id: entry.id, imageUrl: '', markNeedsReview: true }]);
        updatePersistedState((prev) => ({
          ...prev,
          recentAssigned: prev.recentAssigned.filter((e) => e.id !== entry.id),
          needsReview: {
            ...prev.needsReview,
            [entry.id]: {
              id: entry.id,
              name: entry.name,
              category: entry.category,
              type: entry.type,
              stock: entry.stock,
              reason: `Інших унікальних варіантів не знайдено (${failedOutcome.reason})`,
              triedQueries: failedOutcome.triedQueries,
              updatedAt: new Date().toISOString(),
            },
          },
        }));
        onNotify(`Іншого унікального фото немає — товар перенесено «На доопрацювання».`);
      }
    } catch (err: any) {
      onError(err?.message || 'Не вдалося замінити фото.');
    } finally {
      setSwappingId(null);
    }
  };

  // Instant quality control: Reject photo -> blacklist + clear in Firestore + send to Needs Review
  const handleRejectAssignedPhoto = async (entry: AutopilotAssignedLogEntry) => {
    if (rejectingId || swappingId) return;
    setRejectingId(entry.id);
    onError(null);
    try {
      if (!hasFirestoreWriteAuth) {
        const ok = await onConnectGoogleAdmin();
        if (!ok) return;
      }

      const rejectedUrlNorm = normalizeSourceTrackingKey(entry.sourceUrl);
      const rejectedStorageNorm = normalizeSourceTrackingKey(entry.imageUrl);

      await flushBufferedUpdates([{ id: entry.id, imageUrl: '', markNeedsReview: true }]);

      updatePersistedState((prev) => ({
        ...prev,
        rejectedSourceUrls: Array.from(
          new Set([...prev.rejectedSourceUrls, rejectedUrlNorm, rejectedStorageNorm].filter(Boolean))
        ),
        rejectedHashes: Array.from(
          new Set([...prev.rejectedHashes, entry.compressedHash, entry.rawSha256 || ''].filter((h) => h.length >= 10))
        ),
        recentAssigned: prev.recentAssigned.filter((e) => e.id !== entry.id),
        needsReview: {
          ...prev.needsReview,
          [entry.id]: {
            id: entry.id,
            name: entry.name,
            category: entry.category,
            type: entry.type,
            stock: entry.stock,
            reason: 'Відхилено вручну адміністратором',
            updatedAt: new Date().toISOString(),
          },
        },
      }));

      onNotify('Фото видалено та занесено в чорний список. Товар у черзі «На доопрацювання».');
    } catch (err: any) {
      onError(err?.message || 'Не вдалося прибрати фото.');
    } finally {
      setRejectingId(null);
    }
  };

  // Review tab: find candidates manually for one item
  const handleReviewFindCandidates = async (item: (typeof reviewItems)[number]) => {
    setReviewSearchingId(item.id);
    setReviewPickerId(item.id);
    onError(null);
    try {
      const authHeaders = await getAdminAuthHeaders();
      const resp = await fetch('/api/ai/photos/find-web', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          name: item.name,
          article: item.article,
          brand: item.brand,
          category: item.category,
          type: item.type,
          excludeUrls: Array.from(registry.usedUrls).slice(0, 1500),
          sessionId: state.sessionId,
          limit: 8,
          multiStrategy: true,
          useAiQueryFallback: true,
          minRelevance: 0,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data?.error || 'Помилка пошуку');
      setReviewCandidates((prev) => ({
        ...prev,
        [item.id]: Array.isArray(data.candidates) ? data.candidates : [],
      }));
    } catch (err: any) {
      onError(err?.message || 'Не вдалося знайти варіанти фото.');
    } finally {
      setReviewSearchingId(null);
    }
  };

  // Review tab: pick candidate from web picker
  const handleReviewPickCandidate = async (
    item: (typeof reviewItems)[number],
    cand: WebPhotoCandidate
  ) => {
    const key = `${item.id}::${cand.url}`;
    setReviewImportingKey(key);
    onError(null);
    try {
      if (!hasFirestoreWriteAuth) {
        const ok = await onConnectGoogleAdmin();
        if (!ok) return;
      }
      const authHeaders = await getAdminAuthHeaders();
      const uploaded = await importWebImageToStorage(cand.url, item.id, authHeaders, undefined, {
        thumbUrl: cand.thumbUrl,
        sessionId: state.sessionId,
        excludeHashes: Array.from(registry.usedHashes).slice(0, 1500),
        reserve: true,
      });

      await flushBufferedUpdates([
        {
          id: item.id,
          imageUrl: uploaded.url,
          sourceUrl: cand.url,
          rawSha256: uploaded.rawSha256,
          compressedHash: uploaded.hash,
          relevanceScore: cand.relevanceScore,
          strategy: 'manual_pick',
          markManual: true,
        },
      ]);

      updatePersistedState((prev) => {
        const nextReview = { ...prev.needsReview };
        delete nextReview[item.id];
        return {
          ...prev,
          needsReview: nextReview,
          recentAssigned: [
            {
              id: item.id,
              name: item.name,
              category: item.category,
              type: item.type,
              stock: item.stock,
              imageUrl: uploaded.url,
              sourceUrl: cand.url,
              domain: cand.domain,
              relevanceScore: cand.relevanceScore ?? 100,
              strategy: 'manual',
              rawSha256: uploaded.rawSha256,
              compressedHash: uploaded.hash,
              assignedAt: new Date().toISOString(),
              persisted: true,
            },
            ...prev.recentAssigned.filter((e) => e.id !== item.id),
          ].slice(0, 60),
        };
      });
      setReviewPickerId(null);
      onNotify(`Унікальне фото збережено для «${item.name.slice(0, 42)}».`);
    } catch (err: any) {
      onError(err?.message || 'Це фото недоступне або вже використано іншим товаром.');
    } finally {
      setReviewImportingKey(null);
    }
  };

  // Review tab: manual local file upload
  const handleReviewFileUpload = async (item: (typeof reviewItems)[number], file: File) => {
    setReviewUploadingId(item.id);
    onError(null);
    try {
      if (!hasFirestoreWriteAuth) {
        const ok = await onConnectGoogleAdmin();
        if (!ok) return;
      }
      const uploaded = await uploadProcessedProductImage(file, item.id);
      if (registry.usedHashes.has(uploaded.hash.toLowerCase())) {
        onError('Цей файл (SHA-256) вже використано в іншому товарі каталогу.');
        return;
      }
      await flushBufferedUpdates([
        {
          id: item.id,
          imageUrl: uploaded.url,
          compressedHash: uploaded.hash,
          markManual: true,
        },
      ]);
      updatePersistedState((prev) => {
        const nextReview = { ...prev.needsReview };
        delete nextReview[item.id];
        return {
          ...prev,
          needsReview: nextReview,
        };
      });
      onNotify(`Власне фото завантажено для «${item.name.slice(0, 42)}».`);
    } catch (err: any) {
      onError(err?.message || 'Помилка завантаження файлу.');
    } finally {
      setReviewUploadingId(null);
    }
  };

  const totalEligible = Math.max(queueSummary.totalCatalogEligible, 1);
  const completedOverall = Math.max(0, queueSummary.totalCatalogEligible - queueSummary.queue.length);
  const overallPercent =
    queueSummary.totalCatalogEligible === 0
      ? 100
      : Math.min(100, Math.round((completedOverall / totalEligible) * 100));

  const isRunning = status === 'running';
  const isPausing = status === 'pausing';
  const hasSavedProgress = state.processedIds.length > 0 || state.recentAssigned.length > 0;

  // =========================================================================
  // VIEW 2: NEEDS MANUAL REVIEW QUEUE ("На доопрацювання")
  // =========================================================================
  if (activeView === 'review') {
    return (
      <div className="space-y-4">
        <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-gray-900 dark:text-white">
                Черга на доопрацювання
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                Товари залишені без фото, бо не знайшлося чистого унікального збігу без дублів ({reviewItems.length.toLocaleString('uk-UA')} поз.).
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {reviewItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => startAutopilot({ retryReviewOnly: true })}
                  disabled={isRunning || isPausing}
                  className="px-3.5 py-2 bg-gray-900 hover:bg-gray-800 dark:bg-white dark:text-gray-900 dark:hover:bg-gray-100 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw size={13} className={isRunning ? 'animate-spin' : ''} />
                  <span>Повторити автопідбір ({reviewItems.length})</span>
                </button>
              )}
            </div>
          </div>

          <div className="relative">
            <Search size={15} className="absolute left-3.5 top-2.5 text-gray-400" />
            <input
              type="text"
              value={reviewSearch}
              onChange={(e) => setReviewSearch(e.target.value)}
              placeholder="Пошук у черзі за назвою, категорією чи артикулом..."
              className="w-full pl-9 pr-4 py-2 bg-gray-50 dark:bg-gray-950 border border-gray-200 dark:border-gray-800 rounded-xl text-xs sm:text-sm text-gray-900 dark:text-white focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {filteredReviewItems.length === 0 ? (
          <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl p-10 text-center space-y-2">
            <Inbox size={32} className="mx-auto text-gray-300 dark:text-gray-600" />
            <p className="text-sm font-semibold text-gray-800 dark:text-gray-200">
              Черга «На доопрацювання» порожня
            </p>
            <p className="text-xs text-gray-500 max-w-md mx-auto">
              Сюди автоматично потрапляють позиції, для яких автопілот не знайшов унікального фото без дублів або які ви відхилили вручну.
            </p>
          </div>
        ) : (
          <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl divide-y divide-gray-100 dark:divide-gray-800">
            {filteredReviewItems.slice(0, reviewVisibleLimit).map((item) => {
              const candidates = reviewCandidates[item.id] || [];
              const isPickerOpen = reviewPickerId === item.id;
              return (
                <div key={item.id} className="p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 text-[11px] text-gray-500 dark:text-gray-400 flex-wrap">
                        <span className="font-semibold text-gray-700 dark:text-gray-300">
                          {item.type === 'plumbing' ? 'Сантехніка' : 'Автотовари'}
                        </span>
                        {item.category && (
                          <>
                            <span>·</span>
                            <span>{item.category}</span>
                          </>
                        )}
                        <span>·</span>
                        <span className={`tabular-nums font-semibold ${item.stock > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-400'}`}>
                          {item.stock > 0 ? `В наявності: ${item.stock}` : 'Немає в наявності'}
                        </span>
                      </div>
                      <h4 className="text-sm font-bold text-gray-900 dark:text-white leading-snug">
                        {item.name}
                      </h4>
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        {item.reason}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      <button
                        type="button"
                        onClick={() => handleReviewFindCandidates(item)}
                        disabled={reviewSearchingId === item.id}
                        className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {reviewSearchingId === item.id ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Globe size={13} />
                        )}
                        <span>Підібрати з мережі</span>
                      </button>

                      <label className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-800 dark:text-gray-200 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                        {reviewUploadingId === item.id ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Upload size={13} />
                        )}
                        <span>Завантажити файл</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          disabled={reviewUploadingId === item.id}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = '';
                            if (f) handleReviewFileUpload(item, f);
                          }}
                        />
                      </label>

                      <a
                        href={`https://www.google.com/search?tbm=isch&q=${encodeURIComponent(item.name)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2.5 py-1.5 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-300 rounded-lg text-xs font-medium inline-flex items-center gap-1"
                      >
                        <ExternalLink size={12} />
                        <span>Google</span>
                      </a>
                    </div>
                  </div>

                  {isPickerOpen && (
                    <div className="pt-2 border-t border-gray-100 dark:border-gray-800 space-y-2">
                      <div className="flex items-center justify-between text-xs text-gray-600 dark:text-gray-400">
                        <span>
                          {reviewSearchingId === item.id
                            ? 'Пошук унікальних кандидатів (включно з розширеним запитом)...'
                            : candidates.length > 0
                            ? 'Оберіть відповідне фото (автоматично перевіряється на унікальність SHA-256):'
                            : 'Немає вільних унікальних кандидатів у мережі — завантажте власне фото.'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setReviewPickerId(null)}
                          className="text-gray-400 hover:text-gray-700 cursor-pointer"
                        >
                          <X size={14} />
                        </button>
                      </div>
                      {candidates.length > 0 && (
                        <div className="grid grid-cols-4 sm:grid-cols-8 gap-2">
                          {candidates.map((cand) => {
                            const key = `${item.id}::${cand.url}`;
                            const isImporting = reviewImportingKey === key;
                            return (
                              <button
                                key={cand.url}
                                type="button"
                                disabled={Boolean(reviewImportingKey)}
                                onClick={() => handleReviewPickCandidate(item, cand)}
                                className="group relative aspect-square rounded-lg overflow-hidden bg-white border border-gray-200 hover:border-blue-500 transition-colors cursor-pointer disabled:opacity-50"
                                title={`${cand.title} (${cand.domain} · релевантність ${cand.relevanceScore ?? '—'}%)`}
                              >
                                <img
                                  src={cand.thumbUrl}
                                  alt={cand.title}
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-contain p-1"
                                />
                                {typeof cand.relevanceScore === 'number' && (
                                  <span className="absolute bottom-1 right-1 bg-gray-900/75 text-white text-[9px] font-semibold px-1 rounded tabular-nums">
                                    {cand.relevanceScore}%
                                  </span>
                                )}
                                {isImporting && (
                                  <div className="absolute inset-0 bg-blue-600/75 flex items-center justify-center text-white">
                                    <Loader2 size={16} className="animate-spin" />
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {filteredReviewItems.length > reviewVisibleLimit && (
              <div className="p-4 text-center">
                <button
                  type="button"
                  onClick={() => setReviewVisibleLimit((v) => v + 40)}
                  className="px-4 py-2 border border-gray-200 dark:border-gray-700 rounded-xl text-xs font-semibold text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer"
                >
                  Показати ще ({filteredReviewItems.length - reviewVisibleLimit})
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // VIEW 1: AUTOPILOT OPERATIONAL WORKSPACE ("Автопілот")
  // =========================================================================
  return (
    <div className="space-y-5">
      {/* Main Control Card — Flat single-elevation design */}
      <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg sm:text-xl font-bold text-gray-900 dark:text-white tracking-tight">
              Автопілот унікальних фото товарів
            </h2>
            <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400">
              Реальні фото з мережі точно під назву · Сувора перевірка URL + SHA-256 без жодного повтору · Спочатку товари в наявності
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {!isRunning && !isPausing ? (
              <button
                type="button"
                onClick={() => startAutopilot()}
                disabled={queueSummary.queue.length === 0}
                className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Play size={15} />
                <span>
                  {hasSavedProgress && queueSummary.queue.length > 0
                    ? `Продовжити автопілот (${queueSummary.queue.length.toLocaleString('uk-UA')})`
                    : `Запустити автопілот (${queueSummary.queue.length.toLocaleString('uk-UA')})`}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handlePauseAutopilot}
                disabled={isPausing}
                className="px-5 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
              >
                {isPausing ? <Loader2 size={15} className="animate-spin" /> : <Pause size={15} />}
                <span>{isPausing ? 'Збереження пачки...' : 'Пауза'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowSettings((s) => !s)}
              disabled={isRunning || isPausing}
              className="px-3.5 py-2.5 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              <SlidersHorizontal size={14} />
              <span>Параметри</span>
            </button>

            {hasSavedProgress && !isRunning && !isPausing && (
              <button
                type="button"
                onClick={handleResetProgress}
                className="px-3.5 py-2.5 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-500 hover:text-gray-800 dark:text-gray-400 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                title="Скинути збережений чекпойнт і перерахувати чергу по всьому каталогу"
              >
                <RotateCcw size={13} />
                <span>Скинути прогрес</span>
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Settings Strip */}
        {showSettings && (
          <div className="pt-4 border-t border-gray-100 dark:border-gray-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <label className="space-y-1.5">
              <span className="font-semibold text-gray-700 dark:text-gray-300 block">
                Які товари обробляти
              </span>
              <select
                value={state.settings.scope}
                onChange={(e) =>
                  updatePersistedState((prev) => ({
                    ...prev,
                    settings: { ...prev.settings, scope: e.target.value as AutopilotScope },
                  }))
                }
                className="w-full px-3 py-2 bg-gray-50 dark:bg-gray-950 border border-gray-200 dark:border-gray-700 rounded-lg text-gray-900 dark:text-white"
              >
                <option value="missing_and_duplicates">Без фото + дублікати й биті (рекомендовано)</option>
                <option value="missing_only">Лише товари без фото</option>
                <option value="all_issues">Усі без фото, дублі та типові заглушки</option>
              </select>
            </label>

            <label className="space-y-1.5">
              <span className="font-semibold text-gray-700 dark:text-gray-300 block">
                Суворість відповідності назві ({state.settings.minRelevance}%)
              </span>
              <select
                value={state.settings.minRelevance}
                onChange={(e) =>
                  updatePersistedState((prev) => ({
                    ...prev,
                    settings: { ...prev.settings, minRelevance: Number(e.target.value) },
                  }))
                }
                className="w-full px-3 py-2 bg-gray-50 dark:bg-gray-950 border border-gray-200 dark:border-gray-700 rounded-lg text-gray-900 dark:text-white"
              >
                <option value={14}>М'яка (14% — більше знайдених фото)</option>
                <option value={20}>Збалансована (20% — рекомендовано)</option>
                <option value={30}>Сувора (30% — максимальна точність)</option>
              </select>
            </label>

            <label className="space-y-1.5">
              <span className="font-semibold text-gray-700 dark:text-gray-300 block">
                Розмір пачки запису у БД
              </span>
              <select
                value={state.settings.batchFlushSize}
                onChange={(e) =>
                  updatePersistedState((prev) => ({
                    ...prev,
                    settings: { ...prev.settings, batchFlushSize: Number(e.target.value) },
                  }))
                }
                className="w-full px-3 py-2 bg-gray-50 dark:bg-gray-950 border border-gray-200 dark:border-gray-700 rounded-lg text-gray-900 dark:text-white"
              >
                <option value={40}>40 фото / пачка</option>
                <option value={80}>80 фото / пачка (рекомендовано)</option>
                <option value={120}>120 фото / пачка (швидко)</option>
                <option value={200}>200 фото / пачка (максимум)</option>
              </select>
            </label>

            <label className="space-y-1.5">
              <span className="font-semibold text-gray-700 dark:text-gray-300 block">
                Денний ліміт записів Firebase
              </span>
              <select
                value={state.settings.dailyWriteLimit}
                onChange={(e) =>
                  updatePersistedState((prev) => ({
                    ...prev,
                    settings: { ...prev.settings, dailyWriteLimit: Number(e.target.value) },
                  }))
                }
                className="w-full px-3 py-2 bg-gray-50 dark:bg-gray-950 border border-gray-200 dark:border-gray-700 rounded-lg text-gray-900 dark:text-white"
              >
                <option value={5000}>5 000 / день (економний)</option>
                <option value={10000}>10 000 / день (помірний)</option>
                <option value={15000}>15 000 / день (Spark — рекомендовано)</option>
                <option value={18000}>18 000 / день (майже максимум Spark)</option>
                <option value={0}>Без обмеження (платний Blaze)</option>
              </select>
            </label>

            <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={state.settings.turboMode !== false}
                onChange={(e) =>
                  updatePersistedState((prev) => ({
                    ...prev,
                    settings: { ...prev.settings, turboMode: e.target.checked },
                  }))
                }
                className="mt-0.5 rounded border-gray-300 text-blue-600"
              />
              <span className="text-gray-700 dark:text-gray-300 leading-snug">
                <b>Турбо-режим (5 потоків × 8 товарів)</b>
                <span className="block text-[11px] text-gray-500">Прямий паралельний пошук по каталогу — до 20–30 фото/сек</span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={state.settings.protectUpdatedPhotos !== false}
                onChange={(e) =>
                  updatePersistedState((prev) => ({
                    ...prev,
                    settings: { ...prev.settings, protectUpdatedPhotos: e.target.checked },
                  }))
                }
                className="mt-0.5 rounded border-gray-300 text-blue-600"
              />
              <span className="text-gray-700 dark:text-gray-300 leading-snug">
                <b>Не чіпати вже оновлені товари</b>
                <span className="block text-[11px] text-gray-500">Автоматично пропускає товари, які ви вже оновили ({queueSummary.protectedCount.toLocaleString('uk-UA')} захищено)</span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={state.settings.preferDirectCdnUrls !== false}
                onChange={(e) =>
                  updatePersistedState((prev) => ({
                    ...prev,
                    settings: { ...prev.settings, preferDirectCdnUrls: e.target.checked },
                  }))
                }
                className="mt-0.5 rounded border-gray-300 text-blue-600"
              />
              <span className="text-gray-700 dark:text-gray-300 leading-snug">
                <b>Швидкі CDN-посилання (економія БД)</b>
                <span className="block text-[11px] text-gray-500">Зберігає ~90 байт замість важкого base64 — без забивання 1 ГБ Firebase</span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={state.settings.prioritizeInStock}
                onChange={(e) =>
                  updatePersistedState((prev) => ({
                    ...prev,
                    settings: { ...prev.settings, prioritizeInStock: e.target.checked },
                  }))
                }
                className="mt-0.5 rounded border-gray-300 text-blue-600"
              />
              <span className="text-gray-700 dark:text-gray-300 leading-snug">
                <b>Спочатку в наявності</b>
                <span className="block text-[11px] text-gray-500">Товари з залишком &gt; 0 ідуть першими</span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 pt-1 cursor-pointer sm:col-span-2 lg:col-span-4">
              <input
                type="checkbox"
                checked={state.settings.useAiQueryExpansion}
                onChange={(e) =>
                  updatePersistedState((prev) => ({
                    ...prev,
                    settings: { ...prev.settings, useAiQueryExpansion: e.target.checked },
                  }))
                }
                className="mt-0.5 rounded border-gray-300 text-blue-600"
              />
              <span className="text-gray-700 dark:text-gray-300 leading-snug">
                <b>Додатковий AI-перепис складних назв (повільніше)</b>
                <span className="block text-[11px] text-gray-500">Краще вимкнути для першого турбо-прогону й увімкнути лише для «На доопрацювання»</span>
              </span>
            </label>
          </div>
        )}

        {/* Quota Pause Alert */}
        {quotaBanner && (
          <div className="flex items-start gap-2.5 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl p-3.5 text-xs text-amber-900 dark:text-amber-200">
            <AlertCircle size={16} className="text-amber-600 shrink-0 mt-0.5" />
            <span>{quotaBanner}</span>
          </div>
        )}

        {/* Key Operational Metrics Strip (flat hairline dividers, tabular-nums) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border border-gray-200 dark:border-gray-800 rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-gray-200 dark:divide-gray-800 bg-gray-50/60 dark:bg-gray-950/40">
          <div className="p-3.5">
            <div className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
              Черга: в наявності
            </div>
            <div className="text-xl font-bold text-gray-900 dark:text-white tabular-nums mt-0.5">
              {queueSummary.inStockCount.toLocaleString('uk-UA')}
            </div>
            <div className="text-[11px] text-emerald-600 dark:text-emerald-400 mt-0.5">
              Пріоритет #1
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
              Черга: решта (0 шт)
            </div>
            <div className="text-xl font-bold text-gray-900 dark:text-white tabular-nums mt-0.5">
              {queueSummary.outOfStockCount.toLocaleString('uk-UA')}
            </div>
            <div className="text-[11px] text-gray-500 mt-0.5">
              Пріоритет #2
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
              Призначено унікальних
            </div>
            <div className="text-xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">
              {state.stats.assignedWeb.toLocaleString('uk-UA')}
            </div>
            <div className="text-[11px] text-gray-500 mt-0.5 tabular-nums">
              {bufferedCount > 0 ? `У буфері запису: ${bufferedCount}` : `Пачок у БД: ${state.stats.batchesCommitted}`}
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
              Відсіяно дублікатів
            </div>
            <div className="text-xl font-bold text-gray-900 dark:text-white tabular-nums mt-0.5">
              {state.stats.duplicatesSkipped.toLocaleString('uk-UA')}
            </div>
            <div className="text-[11px] text-gray-500 mt-0.5 tabular-nums">
              У реєстрі: {registry.usedUrls.size.toLocaleString('uk-UA')} URL
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
              На доопрацювання
            </div>
            <div className="text-xl font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-0.5">
              {reviewItems.length.toLocaleString('uk-UA')}
            </div>
            <div className="text-[11px] text-gray-500 mt-0.5">
              Залишено без дублів
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
              Записів БД сьогодні
            </div>
            <div className="text-xl font-bold text-gray-900 dark:text-white tabular-nums mt-0.5">
              {dailyWritesToday.toLocaleString('uk-UA')}
            </div>
            <div className="text-[11px] text-gray-500 mt-0.5 tabular-nums">
              {state.settings.dailyWriteLimit > 0
                ? `Ліміт: ${state.settings.dailyWriteLimit.toLocaleString('uk-UA')} / день`
                : 'Без ліміту (Blaze)'}
            </div>
          </div>
        </div>

        {/* Linear Progress & Live Current Task */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs gap-3">
            <span className="font-medium text-gray-700 dark:text-gray-300 truncate">
              {currentTaskLabel
                ? currentTaskLabel
                : status === 'completed'
                ? 'Усі товари в черзі опрацьовано.'
                : status === 'paused'
                ? 'На паузі — прогрес збережено, натисніть «Продовжити автопілот» у будь-який момент.'
                : `Готово до запуску · Без фото: ${queueSummary.missingCount.toLocaleString('uk-UA')} · Дублікатів: ${queueSummary.duplicateSecondaryCount.toLocaleString('uk-UA')}${queueSummary.protectedCount > 0 ? ` · Захищено оновлених: ${queueSummary.protectedCount.toLocaleString('uk-UA')}` : ''}`}
            </span>
            <span className="font-semibold text-gray-900 dark:text-white tabular-nums shrink-0">
              {isRunning && sessionTotalTarget > 0
                ? (() => {
                    const remainingCount = Math.max(0, sessionTotalTarget - sessionProcessedCount);
                    const etaSec = liveSpeedPerSec > 0 ? Math.ceil(remainingCount / liveSpeedPerSec) : 0;
                    const etaStr =
                      etaSec >= 60
                        ? ` · ~${Math.floor(etaSec / 60)} хв ${etaSec % 60} с`
                        : etaSec > 0
                        ? ` · ~${etaSec} с`
                        : '';
                    return `${sessionProcessedCount.toLocaleString('uk-UA')} / ${sessionTotalTarget.toLocaleString('uk-UA')}${liveSpeedPerSec > 0 ? ` · ~${liveSpeedPerSec} фото/с${etaStr}` : ''} · ${overallPercent}%`;
                  })()
                : `${overallPercent}%`}
            </span>
          </div>
          <div className="w-full h-2 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                status === 'quota_paused'
                  ? 'bg-amber-500'
                  : status === 'completed'
                  ? 'bg-emerald-500'
                  : 'bg-blue-600'
              }`}
              style={{ width: `${Math.max(overallPercent, isRunning ? 2 : 0)}%` }}
            />
          </div>
        </div>
      </div>

      {/* Largest Duplicate Photo Clusters — 1-click Targeted Turbo Cleanup */}
      {topDuplicateClusters.length > 0 && (
        <div className="bg-white dark:bg-gray-900 border border-orange-200 dark:border-orange-900/50 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-gray-900 dark:text-white">
                Найбільші кластери однакових фото (швидке очищення)
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Натисніть на будь-яку групу однакових фото, щоб прицільно замінити всі її позиції на унікальні реальні фото точно під назву.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {topDuplicateClusters.map((cluster) => (
              <div
                key={cluster.url}
                className="flex items-center gap-3 p-2.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-950/50"
              >
                <div className="w-14 h-14 rounded-lg bg-white border border-gray-200 dark:border-gray-700 overflow-hidden shrink-0 flex items-center justify-center">
                  <img
                    src={cluster.url}
                    alt={cluster.sampleName}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain p-0.5"
                  />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-extrabold text-orange-600 dark:text-orange-400 tabular-nums">
                      {cluster.count.toLocaleString('uk-UA')}× однакове
                    </span>
                    {cluster.inStockCount > 0 && (
                      <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold tabular-nums">
                        · {cluster.inStockCount} в наявності
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate">
                    Напр.: {cluster.sampleName}
                  </p>
                  <button
                    type="button"
                    disabled={isRunning || isPausing}
                    onClick={() => startAutopilot({ targetImageUrl: cluster.url })}
                    className="px-2.5 py-1 bg-orange-600 hover:bg-orange-700 text-white rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Play size={10} />
                    <span>Замінити всі {cluster.count.toLocaleString('uk-UA')}×</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Live Assigned Photos Strip — Instant Quality Control */}
      <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-gray-900 dark:text-white">
              Останні призначені фото ({state.recentAssigned.length})
            </h3>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Контроль якості на льоту: можна одразу замінити невдале фото на інше унікальне або прибрати на доопрацювання.
            </p>
          </div>
        </div>

        {state.recentAssigned.length === 0 ? (
          <div className="border border-dashed border-gray-200 dark:border-gray-800 rounded-xl p-8 text-center space-y-1.5">
            <Package size={26} className="mx-auto text-gray-300 dark:text-gray-600" />
            <p className="text-xs font-semibold text-gray-600 dark:text-gray-300">
              Тут з'являтимуться підібрані унікальні фото одразу після запуску
            </p>
            <p className="text-[11px] text-gray-400">
              Натисніть «Запустити автопілот», щоб почати з товарів у наявності.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {state.recentAssigned.slice(0, 24).map((entry) => {
              const isSwapping = swappingId === entry.id;
              const isRejecting = rejectingId === entry.id;
              return (
                <div
                  key={entry.id}
                  className="border border-gray-200 dark:border-gray-800 rounded-xl p-3 flex items-start gap-3 bg-white dark:bg-gray-950/40"
                >
                  <div className="w-20 h-20 rounded-lg bg-white border border-gray-100 dark:border-gray-800 overflow-hidden shrink-0 flex items-center justify-center">
                    <img
                      src={entry.imageUrl}
                      alt={entry.name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain p-1"
                    />
                  </div>
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="text-[10px] text-gray-500 dark:text-gray-400 flex items-center gap-1.5 flex-wrap">
                      <span className="truncate max-w-[110px]">{entry.domain}</span>
                      <span>·</span>
                      <span className="tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                        {entry.relevanceScore}%
                      </span>
                      {entry.strategy === 'ai-query' && (
                        <>
                          <span>·</span>
                          <span className="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400 font-medium">
                            <Sparkles size={9} /> запит AI
                          </span>
                        </>
                      )}
                      {entry.persisted && (
                        <>
                          <span>·</span>
                          <CheckCircle2 size={10} className="text-emerald-500" />
                        </>
                      )}
                    </div>

                    <h4 className="text-xs font-semibold text-gray-900 dark:text-white line-clamp-2 leading-snug">
                      {entry.name}
                    </h4>

                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => handleSwapAssignedPhoto(entry)}
                        disabled={Boolean(swappingId || rejectingId)}
                        className="px-2 py-1 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200 rounded-md text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        title="Занести це фото у чорний список і підібрати інше унікальне"
                      >
                        {isSwapping ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : (
                          <RefreshCw size={11} />
                        )}
                        <span>Підібрати інше</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleRejectAssignedPhoto(entry)}
                        disabled={Boolean(swappingId || rejectingId)}
                        className="px-2 py-1 border border-gray-200 dark:border-gray-700 hover:border-rose-300 hover:text-rose-600 text-gray-500 dark:text-gray-400 rounded-md text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        title="Прибрати фото та перенести товар у чергу «На доопрацювання»"
                      >
                        {isRejecting ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : (
                          <Trash2 size={11} />
                        )}
                        <span>Прибрати</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
