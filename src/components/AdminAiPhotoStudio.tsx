import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import {
  Sparkles,
  AlertTriangle,
  CheckCircle2,
  Image as ImageIcon,
  Search,
  ExternalLink,
  Wand2,
  RefreshCw,
  CheckSquare,
  Square,
  ShieldCheck,
  Check,
  Copy,
  SlidersHorizontal,
  ShieldAlert,
  ChevronDown,
  AlertCircle,
  Upload,
  StopCircle,
  X,
  Loader2,
  GitMerge,
  Globe,
  Flag,
  Download,
} from 'lucide-react';
import { motion } from 'motion/react';
import { doc, writeBatch, updateDoc, serverTimestamp, deleteField } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { db, auth, signInWithGoogle, getAdminAuthHeaders } from '../lib/firebase';
import { supabase, patchCachedProducts } from '../lib/supabaseClient';
import {
  auditProductPhoto,
  ProductPhotoAuditResult,
} from '../services/aiPhotoAudit';
import { pickLeastUsedCuratedFallback } from '../services/productImageService';
import {
  buildCompactImageFields,
  uploadProcessedProductImage,
  importWebImageToStorage,
  WebPhotoCandidate,
  normalizeImageUrl,
  splitProductImageUrls,
} from '../services/photoStorageService';
import { AdminPhotoMaintenanceModal } from './AdminPhotoMaintenanceModal';
import { AdminPhotoAutopilotPanel } from './AdminPhotoAutopilotPanel';
import { AdminWatermarkReviewPanel } from './AdminWatermarkReviewPanel';
import { PhotoProblemFlagButton } from './PhotoProblemFlagButton';
import {
  PHOTO_PROBLEM_OPTIONS,
  PhotoProblemReason,
  clearPhotoProblemFlagFromSpecsObj,
  getProductPhotoProblemFlag,
} from '../services/photoProblemFlagService';
import {
  getTopDuplicatePhotoClusters,
  recordDailyFirestoreWrites,
} from '../services/photoAutopilotService';
import { extractDocumentPhotoArray } from '../services/photoMaintenanceService';
import { ADMIN_EMAILS as FIRESTORE_ADMIN_EMAILS } from '../config/adminConfig';
import { Product } from '../lib/utils';

interface AdminAiPhotoStudioProps {
  products: Product[];
  onProductUpdated: (updatedProduct: Product) => void;
  onBatchUpdated?: () => void;
  preselectedIds?: (string | number)[];
  onClearPreselected?: () => void;
}

function parseSpecsObject(specs: any): Record<string, any> {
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

const StudioCardImage: React.FC<{
  src: string;
  alt: string;
  isBroken: boolean;
  onBroken: () => void;
}> = ({ src, alt, isBroken, onBroken }) => {
  const imgRef = useRef<HTMLImageElement>(null);
  const [isLoading, setIsLoading] = useState(Boolean(src && !src.startsWith('data:')));

  useEffect(() => {
    const alreadyComplete = Boolean(imgRef.current?.complete && imgRef.current.naturalWidth > 0);
    setIsLoading(Boolean(src && !src.startsWith('data:') && !alreadyComplete));
  }, [src]);

  if (!src || isBroken) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center text-gray-400 p-2 text-center">
        <ImageIcon size={24} />
        <span className="text-[9px] font-bold mt-1">
          {isBroken ? 'Посилання бите' : 'Немає фото'}
        </span>
      </div>
    );
  }

  return (
    <>
      {isLoading && (
        <div className="absolute inset-0 bg-gray-100/80 dark:bg-gray-900/80 flex items-center justify-center z-[1]">
          <Loader2 size={18} className="animate-spin text-blue-500" />
        </div>
      )}
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        referrerPolicy="no-referrer"
        className="w-full h-full object-cover group-hover:scale-105 transition-transform"
        onLoad={() => setIsLoading(false)}
        onError={() => {
          setIsLoading(false);
          onBroken();
        }}
      />
    </>
  );
};

export const AdminAiPhotoStudio: React.FC<AdminAiPhotoStudioProps> = ({
  products,
  onProductUpdated,
  onBatchUpdated,
  preselectedIds,
  onClearPreselected,
}) => {
  const preselectedSet = useMemo(
    () => new Set((preselectedIds || []).map((id) => String(id))),
    [preselectedIds]
  );
  const [studioTab, setStudioTab] = useState<'autopilot' | 'watermarks' | 'review' | 'catalog'>(() =>
    preselectedIds && preselectedIds.length > 0 ? 'catalog' : 'autopilot'
  );
  const [autopilotLaunchRequest, setAutopilotLaunchRequest] = useState<{
    id: number;
    targetImageUrl?: string;
    label?: string;
  } | null>(null);
  const [reviewQueueCount, setReviewQueueCount] = useState<number>(0);
  const [selectedFilter, setSelectedFilter] = useState<'selected' | 'flagged' | 'all_issues' | 'shared_all' | 'duplicate' | 'watermark' | 'offtopic' | 'missing' | 'good'>(
    () => (preselectedIds && preselectedIds.length > 0 ? 'selected' : 'all_issues')
  );
  const [flaggedReasonFilter, setFlaggedReasonFilter] = useState<'all' | PhotoProblemReason>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const stopBatchRef = useRef(false);
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [aiAnalysisResults, setAiAnalysisResults] = useState<Record<string, any>>({});
  const [aiErrorByProduct, setAiErrorByProduct] = useState<Record<string, string>>({});
  const [webCandidatesByProduct, setWebCandidatesByProduct] = useState<Record<string, WebPhotoCandidate[]>>({});
  const [searchingWebId, setSearchingWebId] = useState<string | null>(null);
  const [importingWebKey, setImportingWebKey] = useState<string | null>(null);
  const [isBatchWebImporting, setIsBatchWebImporting] = useState(false);
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [isApplyingBatch, setIsApplyingBatch] = useState(false);
  const [batchProgress, setBatchProgress] = useState(0);
  const [batchStatusText, setBatchStatusText] = useState<string | null>(null);
  const [editingImageProductId, setEditingImageProductId] = useState<string | null>(null);
  const [customImageUrlInput, setCustomImageUrlInput] = useState('');
  const [isAnalyzingCatalog, setIsAnalyzingCatalog] = useState(false);
  const [isAutoFixingAll, setIsAutoFixingAll] = useState(false);
  const [analysisToast, setAnalysisToast] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [fullCatalogProducts, setFullCatalogProducts] = useState<Product[] | null>(null);
  const [isLoadingFullCatalog, setIsLoadingFullCatalog] = useState(false);
  const [isExportingCsv, setIsExportingCsv] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(40);
  const [brokenImages, setBrokenImages] = useState<Set<string>>(new Set());
  const [uploadingItemId, setUploadingItemId] = useState<string | null>(null);
  const [firebaseAdminEmail, setFirebaseAdminEmail] = useState<string | null>(
    () => auth.currentUser?.email || null
  );
  const [firebaseEmailVerified, setFirebaseEmailVerified] = useState<boolean>(
    () => Boolean(auth.currentUser?.emailVerified)
  );
  const [isSigningInGoogle, setIsSigningInGoogle] = useState(false);
  const [isPhotoMaintenanceOpen, setIsPhotoMaintenanceOpen] = useState(false);
  const [approvedSet, setApprovedSet] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem('autoplumb_approved_photos');
      return saved ? new Set(JSON.parse(saved)) : new Set();
    } catch {
      return new Set();
    }
  });

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setFirebaseAdminEmail(fbUser?.email || null);
      setFirebaseEmailVerified(Boolean(fbUser?.emailVerified));
    });
    return () => unsub();
  }, []);

  const hasFirestoreWriteAuth = Boolean(
    firebaseAdminEmail &&
      firebaseEmailVerified &&
      FIRESTORE_ADMIN_EMAILS.includes(firebaseAdminEmail.toLowerCase())
  );

  // Load full product catalog with real raw DB image URLs (uses IndexedDB/memory cache so it is fast)
  const loadFullCatalog = useCallback(async (forceInvalidate = false): Promise<Product[]> => {
    setIsLoadingFullCatalog(true);
    try {
      if (forceInvalidate) {
        const { invalidateProductsCache } = await import('../lib/supabaseClient');
        await invalidateProductsCache();
      }
      const { data, error } = await supabase.from('products').select('*');
      if (error) throw error;
      if (Array.isArray(data) && data.length > 0) {
        const mapped = data.map((item: any) => ({
          ...item,
          raw_image_url: item.image_url ?? item.image ?? '',
          type: item.type || 'auto',
        })) as Product[];
        setFullCatalogProducts(mapped);
        return mapped;
      }
      return [];
    } catch (err: any) {
      console.error('Failed to load full catalog for AI Photo Audit:', err);
      setAnalysisError('Не вдалося завантажити повний каталог: ' + (err?.message || 'Помилка мережі'));
      return [];
    } finally {
      setIsLoadingFullCatalog(false);
    }
  }, []);

  useEffect(() => {
    loadFullCatalog(false);
  }, [loadFullCatalog]);

  const effectiveProducts = fullCatalogProducts && fullCatalogProducts.length > 0 ? fullCatalogProducts : products;

  // Switch to 'catalog' -> 'selected' tab automatically when user enters Studio via "Аналіз фото (N)"
  useEffect(() => {
    if (preselectedSet.size > 0) {
      setStudioTab('catalog');
      setSelectedFilter('selected');
      setSelectedProductIds(Array.from(preselectedSet));
    } else if (selectedFilter === 'selected') {
      setSelectedFilter('all_issues');
    }
  }, [preselectedSet]);

  // Patch local catalog & parent product state after Autopilot Firestore batch flushes
  const handleProductsPatchedLocally = useCallback(
    (patches: Map<string, Record<string, any>>) => {
      if (patches.size === 0) return;
      setFullCatalogProducts((prev) =>
        prev
          ? prev.map((p: any) => {
              const patch = patches.get(String(p.id));
              return patch ? { ...p, ...patch } : p;
            })
          : prev
      );
      const propsById = new Map<string, Product>();
      products.forEach((p) => propsById.set(String(p.id), p));
      patches.forEach((patch, id) => {
        const target = propsById.get(id);
        if (target) {
          onProductUpdated({ ...target, ...patch } as any);
        }
      });
    },
    [products, onProductUpdated]
  );

  // Reset visible pagination on filter or search change
  useEffect(() => {
    setVisibleLimit(40);
  }, [selectedFilter, searchTerm]);

  // Calculate frequency of each normalized primary DB image URL across all products to detect duplicates
  const urlFrequencyMap = useMemo(() => {
    const map = new Map<string, number>();
    effectiveProducts.forEach((p: any) => {
      const raw = (p.raw_image_url ?? p.image_url ?? p.image ?? '').trim();
      const firstToken = splitProductImageUrls(raw)[0] || raw;
      const url = normalizeImageUrl(firstToken);
      if (url) {
        map.set(url, (map.get(url) || 0) + 1);
      }
    });
    return map;
  }, [effectiveProducts]);

  const topDuplicateClusters = useMemo(
    () => getTopDuplicatePhotoClusters(effectiveProducts, 5, 6),
    [effectiveProducts]
  );

  const launchAutopilotForDuplicates = useCallback((targetImageUrl?: string, label?: string) => {
    setStudioTab('autopilot');
    setAutopilotLaunchRequest({
      id: Date.now() + Math.floor(Math.random() * 1000),
      targetImageUrl,
      label,
    });
  }, []);

  // Run audit on all products using raw DB URLs with non-duplicate curated rotation
  const auditedProducts = useMemo(() => {
    const suggestionRotationMap = new Map(urlFrequencyMap);
    return effectiveProducts.map((p: any) => {
      const realUrl = p.raw_image_url ?? p.image_url ?? p.image ?? '';
      return auditProductPhoto(
        {
          id: String(p.id),
          name: p.name,
          category: p.category,
          brand: p.brand,
          article: p.article,
          type: p.type as any,
          image_url: realUrl,
          specs: p.specs,
        },
        urlFrequencyMap,
        approvedSet,
        suggestionRotationMap
      );
    });
  }, [effectiveProducts, urlFrequencyMap, approvedSet]);

  const productByIdMap = useMemo(() => {
    const map = new Map<string, Product>();
    effectiveProducts.forEach((p) => map.set(String(p.id), p));
    return map;
  }, [effectiveProducts]);

  // Counts by category (including sharedAll and manually flagged problems)
  const stats = useMemo(() => {
    let duplicate = 0;
    let watermark = 0;
    let offtopic = 0;
    let missing = 0;
    let good = 0;
    let sharedAll = 0;
    let flagged = 0;
    const flaggedByReason: Record<PhotoProblemReason, number> = {
      watermark: 0,
      mismatch: 0,
      broken: 0,
      needs_check: 0,
    };

    auditedProducts.forEach((item) => {
      const prod = productByIdMap.get(item.id);
      const manualFlag = prod ? getProductPhotoProblemFlag(prod.specs) : null;
      if (manualFlag) {
        flagged++;
        flaggedByReason[manualFlag.reason]++;
      }

      const urlFreq = item.currentImageUrl ? urlFrequencyMap.get(item.currentImageUrl) || 0 : 0;
      if (urlFreq >= 2) sharedAll++;

      switch (item.issue.type) {
        case 'duplicate':
          duplicate++;
          break;
        case 'watermark':
          watermark++;
          break;
        case 'offtopic':
          offtopic++;
          break;
        case 'missing':
          missing++;
          break;
        case 'good':
          good++;
          break;
      }
    });

    return {
      total: auditedProducts.length,
      allIssues: duplicate + watermark + offtopic + missing,
      sharedAll,
      duplicate,
      watermark,
      offtopic,
      missing,
      good,
      flagged,
      flaggedByReason,
    };
  }, [auditedProducts, urlFrequencyMap, productByIdMap]);

  // Filtered view
  const filteredProducts = useMemo(() => {
    const matched = auditedProducts.filter((item) => {
      if (selectedFilter === 'selected') {
        if (!preselectedSet.has(item.id)) return false;
      } else if (selectedFilter === 'flagged') {
        const prod = productByIdMap.get(item.id);
        const manualFlag = prod ? getProductPhotoProblemFlag(prod.specs) : null;
        if (!manualFlag) return false;
        if (flaggedReasonFilter !== 'all' && manualFlag.reason !== flaggedReasonFilter) return false;
      } else if (selectedFilter === 'shared_all') {
        const freq = item.currentImageUrl ? urlFrequencyMap.get(item.currentImageUrl) || 0 : 0;
        if (freq < 2) return false;
      } else if (selectedFilter === 'all_issues') {
        if (item.issue.type === 'good') return false;
      } else if (selectedFilter !== item.issue.type) {
        return false;
      }

      if (searchTerm) {
        const query = searchTerm.toLowerCase();
        const matchesName = item.name.toLowerCase().includes(query);
        const matchesArticle = item.article.toLowerCase().includes(query);
        const matchesCategory = item.category.toLowerCase().includes(query);
        return matchesName || matchesArticle || matchesCategory;
      }

      return true;
    });

    if (selectedFilter === 'shared_all' || selectedFilter === 'duplicate') {
      return [...matched].sort((a, b) => {
        const fa = a.currentImageUrl ? urlFrequencyMap.get(a.currentImageUrl) || 0 : 0;
        const fb = b.currentImageUrl ? urlFrequencyMap.get(b.currentImageUrl) || 0 : 0;
        return fb - fa;
      });
    }
    return matched;
  }, [auditedProducts, selectedFilter, flaggedReasonFilter, searchTerm, preselectedSet, urlFrequencyMap, productByIdMap]);

  const handleConnectGoogleAdmin = async (): Promise<boolean> => {
    setIsSigningInGoogle(true);
    setAnalysisError(null);
    try {
      await signInWithGoogle();
      const email = auth.currentUser?.email || null;
      const emailVerified = Boolean(auth.currentUser?.emailVerified);
      setFirebaseAdminEmail(email);
      setFirebaseEmailVerified(emailVerified);
      if (!email || !emailVerified || !FIRESTORE_ADMIN_EMAILS.includes(email.toLowerCase())) {
        setAnalysisError(
          `Ви увійшли як ${email || 'гість'}, але для запису в Firestore потрібен Google-акаунт адміністратора (${FIRESTORE_ADMIN_EMAILS[0]}).`
        );
        return false;
      }
      setAnalysisToast(`Google-сесія підключена (${email}). Можна зберігати фото в базу.`);
      return true;
    } catch (err: any) {
      setAnalysisError('Не вдалося виконати вхід через Google: ' + (err?.message || 'Скасовано'));
      return false;
    } finally {
      setIsSigningInGoogle(false);
    }
  };

  // Build a Firestore-rule-compliant update payload for a product.
  // Always writes clean name/price/type/brand/category so raw legacy Firestore nulls or string prices
  // masked client-side by normalizeDoc never fail firestore.rules isValidProduct() checks.
  const buildSafePhotoUpdatePayload = (
    prod: any,
    item: { id: string; imageUrl: string; markApproved?: boolean; markManual?: boolean },
    nowIso: string
  ) => {
    const rawName = typeof prod?.name === 'string' ? prod.name.trim() : '';
    const safeName = (rawName || `Товар ${String(item.id).slice(0, 40)}`).slice(0, 195);
    const numPrice = Number(prod?.price);
    const safePrice = Number.isFinite(numPrice) && numPrice >= 0 ? numPrice : 0;
    const safeType = prod?.type === 'plumbing' ? 'plumbing' : 'auto';
    const safeBrand = typeof prod?.brand === 'string' ? prod.brand.trim().slice(0, 95) : '';
    const safeCategory = typeof prod?.category === 'string' ? prod.category.trim().slice(0, 95) : '';

    const imageFields = buildCompactImageFields(item.imageUrl);
    const payload: Record<string, any> = {
      ...imageFields,
      name: safeName,
      price: safePrice,
      type: safeType,
      brand: safeBrand,
      category: safeCategory,
      updated_at: serverTimestamp(),
    };

    let specsJson: string | undefined;
    if (item.markApproved !== false || item.markManual) {
      const specsObj = parseSpecsObject(prod?.specs);
      if (item.markApproved !== false) {
        specsObj.photoApproved = true;
        specsObj.photoApprovedAt = nowIso;
        clearPhotoProblemFlagFromSpecsObj(specsObj);
      }
      if (item.markManual) {
        specsObj.photoManual = true;
        clearPhotoProblemFlagFromSpecsObj(specsObj);
      }
      specsJson = JSON.stringify(specsObj);
      payload.specs = specsJson;
    }

    return { payload, specsJson };
  };

  // Core authenticated Firestore writer (updates safely in batches, isolates bad docs, supports stop & quota recovery)
  const persistPhotoUpdatesToFirestore = async (
    updates: Array<{ id: string; imageUrl: string; markApproved?: boolean; markManual?: boolean }>,
    catalogSource: Product[] = effectiveProducts
  ): Promise<{ savedCount: number; stopped: boolean; skippedCount: number; firstSkipReason?: string }> => {
    setAnalysisError(null);
    stopBatchRef.current = false;

    if (!hasFirestoreWriteAuth) {
      const ok = await handleConnectGoogleAdmin();
      if (!ok) {
        throw new Error(
          `Для збереження змін у Firestore увійдіть через Google (${FIRESTORE_ADMIN_EMAILS[0]}).`
        );
      }
    }

    const productById = new Map<string, any>();
    catalogSource.forEach((p: any) => productById.set(String(p.id), p));

    const BATCH_LIMIT = 100;
    let savedCount = 0;
    let skippedCount = 0;
    let firstSkipReason: string | undefined;
    let stopped = false;
    let fatalError: string | null = null;
    const nowIso = new Date().toISOString();
    const committedMap = new Map<string, { imageUrl: string; specsJson?: string; payload: Record<string, any> }>();

    for (let i = 0; i < updates.length; i += BATCH_LIMIT) {
      if (stopBatchRef.current) {
        stopped = true;
        break;
      }

      const slice = updates.slice(i, i + BATCH_LIMIT);
      const batch = writeBatch(db);
      const pendingSlice: Array<{ id: string; imageUrl: string; specsJson?: string; payload: Record<string, any> }> = [];

      for (const item of slice) {
        const prod = productById.get(String(item.id));
        const { payload, specsJson } = buildSafePhotoUpdatePayload(prod, item, nowIso);
        batch.update(doc(db, 'products', String(item.id)), payload);
        pendingSlice.push({ id: String(item.id), imageUrl: item.imageUrl, specsJson, payload });
      }

      try {
        await batch.commit();
        for (const entry of pendingSlice) {
          committedMap.set(entry.id, {
            imageUrl: entry.imageUrl,
            specsJson: entry.specsJson,
            payload: entry.payload,
          });
        }
        savedCount += pendingSlice.length;
      } catch (batchErr: any) {
        const errText = String(batchErr?.code || batchErr?.message || '').toLowerCase();
        if (errText.includes('resource-exhausted') || errText.includes('quota')) {
          fatalError = `Досягнуто ліміту записів Firestore (Quota). Встигли зберегти ${savedCount} з ${updates.length} товарів.`;
          break;
        }

        // Fall back to single-document writes so one malformed legacy document does not block the whole chunk
        for (const entry of pendingSlice) {
          if (stopBatchRef.current) {
            stopped = true;
            break;
          }
          try {
            await updateDoc(doc(db, 'products', entry.id), entry.payload);
            committedMap.set(entry.id, {
              imageUrl: entry.imageUrl,
              specsJson: entry.specsJson,
              payload: entry.payload,
            });
            savedCount++;
          } catch (singleErr: any) {
            const singleMsg = String(singleErr?.code || singleErr?.message || '').toLowerCase();
            if (singleMsg.includes('resource-exhausted') || singleMsg.includes('quota')) {
              fatalError = `Досягнуто ліміту записів Firestore (Quota). Встигли зберегти ${savedCount} з ${updates.length} товарів.`;
              break;
            }
            if (singleMsg.includes('permission-denied') || singleMsg.includes('insufficient permissions')) {
              try {
                await updateDoc(doc(db, 'products', entry.id), {
                  ...entry.payload,
                  purchase_price: deleteField(),
                  purchasePrice: deleteField(),
                  warehouse_location: deleteField(),
                  warehouseLocation: deleteField(),
                });
                committedMap.set(entry.id, {
                  imageUrl: entry.imageUrl,
                  specsJson: entry.specsJson,
                  payload: entry.payload,
                });
                savedCount++;
                continue;
              } catch {
                // fall through to skip reporting
              }
            }
            if (!firstSkipReason) {
              firstSkipReason = `${entry.id}: ${singleErr?.code || singleErr?.message || 'помилка запису'}`;
            }
            console.warn(`Skipped photo update for product ${entry.id}:`, singleErr);
            skippedCount++;
          }
        }
        if (fatalError || stopped) break;
      }

      setBatchProgress(Math.round(((savedCount + skippedCount) / updates.length) * 100));
      setBatchStatusText(`Збережено ${savedCount} з ${updates.length} товарів...`);
    }

    if (committedMap.size > 0) {
      setFullCatalogProducts((prev) =>
        prev
          ? prev.map((p: any) => {
              const patch = committedMap.get(String(p.id));
              if (!patch) return p;
              return {
                ...p,
                name: patch.payload.name,
                price: patch.payload.price,
                type: patch.payload.type,
                brand: patch.payload.brand,
                category: patch.payload.category,
                image: patch.imageUrl,
                image_url: patch.imageUrl,
                raw_image_url: patch.imageUrl,
                ...(patch.specsJson ? { specs: patch.specsJson } : {}),
              };
            })
          : prev
      );

      setBrokenImages((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set(prev);
        committedMap.forEach((_, id) => next.delete(id));
        return next;
      });

      const cachePatches = new Map<string, Record<string, any>>();
      const propsProductById = new Map<string, Product>();
      products.forEach((p) => propsProductById.set(String(p.id), p));

      const nextApproved = new Set(approvedSet);
      committedMap.forEach((patch, id) => {
        nextApproved.add(id);
        cachePatches.set(id, {
          name: patch.payload.name,
          price: patch.payload.price,
          type: patch.payload.type,
          brand: patch.payload.brand,
          category: patch.payload.category,
          image: patch.imageUrl,
          image_url: patch.imageUrl,
          ...(patch.specsJson ? { specs: patch.specsJson } : {}),
        });
        const targetProd = propsProductById.get(id);
        if (targetProd) {
          onProductUpdated({
            ...targetProd,
            image: patch.imageUrl,
            image_url: patch.imageUrl,
            raw_image_url: patch.imageUrl,
            ...(patch.specsJson ? { specs: patch.specsJson } : {}),
          } as any);
        }
      });

      setApprovedSet(nextApproved);
      try {
        localStorage.setItem('autoplumb_approved_photos', JSON.stringify(Array.from(nextApproved)));
      } catch {}

      if (savedCount > 0) {
        recordDailyFirestoreWrites(savedCount);
      }

      await patchCachedProducts(cachePatches);
      // Do NOT trigger onBatchUpdated() / refreshAllData() here: onProductUpdated + patchCachedProducts
      // already keep React state & IndexedDB 100% synced with 0 extra Firestore reads!
    }

    if (fatalError) {
      throw new Error(fatalError);
    }

    if (savedCount === 0 && skippedCount > 0) {
      throw new Error(
        `Не вдалося оновити вибрані товари в Firestore (${firstSkipReason || 'перевірте авторизацію адміна'}).`
      );
    }

    return { savedCount, stopped, skippedCount, firstSkipReason };
  };

  // Save approved status to localStorage and Firestore
  const handleApprovePhoto = async (id: string, currentUrl: string) => {
    setAnalysisError(null);
    try {
      await persistPhotoUpdatesToFirestore([{ id, imageUrl: currentUrl, markApproved: true, markManual: true }]);
      setAnalysisToast('Фото затверджено та збережено в базі даних.');
      setTimeout(() => setAnalysisToast(null), 4000);
    } catch (e: any) {
      console.error('Failed to approve photo:', e);
      setAnalysisError(e?.message || 'Помилка збереження затвердженого фото в Firestore.');
    }
  };

  // Run real multimodal Gemini AI analysis on specific product
  const handleAnalyzeWithAI = async (item: ProductPhotoAuditResult) => {
    setAnalyzingId(item.id);
    setAiErrorByProduct((prev) => {
      const copy = { ...prev };
      delete copy[item.id];
      return copy;
    });

    try {
      const authHeaders = await getAdminAuthHeaders();
      const res = await fetch('/api/ai/photos/analyze-item', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          id: item.id,
          name: item.name,
          category: item.category,
          brand: item.brand,
          article: item.article,
          type: item.type,
          currentImageUrl: item.currentImageUrl,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Помилка сервера (${res.status})`);
      }

      setAiAnalysisResults((prev) => ({
        ...prev,
        [item.id]: data,
      }));
    } catch (err: any) {
      console.error('AI Analysis failed:', err);
      setAiErrorByProduct((prev) => ({
        ...prev,
        [item.id]: err?.message || 'Не вдалося виконати AI аналіз фото.',
      }));
    } finally {
      setAnalyzingId(null);
    }
  };

  // Apply new photo to single product
  const handleApplyNewPhoto = async (id: string, newUrl: string) => {
    const trimmed = newUrl.trim();
    if (!trimmed) return;
    setAnalysisError(null);
    try {
      await persistPhotoUpdatesToFirestore([{ id, imageUrl: trimmed, markApproved: true, markManual: true }]);
      setAnalysisToast('Нове фото збережено в Firestore!');
      setTimeout(() => setAnalysisToast(null), 4000);
    } catch (e: any) {
      console.error('Failed to apply image:', e);
      setAnalysisError(e?.message || 'Не вдалося зберегти нове фото в Firestore.');
    }
  };

  // Search unique real product photos on the web for a single SKU (excluding URLs already used across catalog)
  const handleFindWebPhotosForItem = async (item: ProductPhotoAuditResult) => {
    setSearchingWebId(item.id);
    setAiErrorByProduct((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    try {
      const authHeaders = await getAdminAuthHeaders();
      const excludeUrls = Array.from(urlFrequencyMap.keys()).filter((u) => /^https?:\/\//i.test(u));
      const resp = await fetch('/api/ai/photos/find-web', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          name: item.name,
          article: item.article,
          brand: item.brand,
          category: item.category,
          type: item.type,
          excludeUrls: excludeUrls.slice(0, 2000),
          limit: 6,
          multiStrategy: true,
          useAiQueryFallback: true,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data?.error || `Помилка пошуку (${resp.status})`);
      }
      const candidates: WebPhotoCandidate[] = Array.isArray(data.candidates) ? data.candidates : [];
      setWebCandidatesByProduct((prev) => ({ ...prev, [item.id]: candidates }));
      if (candidates.length === 0) {
        setAiErrorByProduct((prev) => ({
          ...prev,
          [item.id]: 'Унікальних чистих фото за назвою не знайдено. Спробуйте «Знайти в Google» або завантажити файл.',
        }));
      }
    } catch (err: any) {
      setAiErrorByProduct((prev) => ({
        ...prev,
        [item.id]: err?.message || 'Не вдалося знайти реальні фото в мережі.',
      }));
    } finally {
      setSearchingWebId(null);
    }
  };

  // Import a selected web photo candidate into Firebase Storage and save to Firestore
  const handlePickWebCandidateForItem = async (itemId: string, candidate: WebPhotoCandidate) => {
    const key = `${itemId}::${candidate.url}`;
    setImportingWebKey(key);
    setAnalysisError(null);
    try {
      const authHeaders = await getAdminAuthHeaders();
      const uploaded = await importWebImageToStorage(candidate.url, itemId, authHeaders, undefined, {
        thumbUrl: candidate.thumbUrl,
      });
      await persistPhotoUpdatesToFirestore([
        { id: itemId, imageUrl: uploaded.url, markApproved: true, markManual: true },
      ]);
      setWebCandidatesByProduct((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
      setAnalysisToast('Унікальне фото завантажено в Storage та збережено в базі!');
      setTimeout(() => setAnalysisToast(null), 5000);
    } catch (err: any) {
      setAiErrorByProduct((prev) => ({
        ...prev,
        [itemId]: err?.message || 'Не вдалося імпортувати це фото. Оберіть інший варіант.',
      }));
    } finally {
      setImportingWebKey(null);
    }
  };

  // Batch Unique Web Photo Importer: replaces selected (or top 20 shared duplicate) products with unique real web photos in Firebase Storage
  const handleBatchUniqueWebPhotos = async (maxBatchSize = 20) => {
    if (isBatchWebImporting || isAutoFixingAll || isApplyingBatch) return;
    setAnalysisError(null);
    setAnalysisToast(null);

    if (!hasFirestoreWriteAuth) {
      const ok = await handleConnectGoogleAdmin();
      if (!ok) return;
    }

    const auditedById = new Map<string, ProductPhotoAuditResult>();
    auditedProducts.forEach((p) => auditedById.set(p.id, p));

    let targets: ProductPhotoAuditResult[] = [];
    if (selectedProductIds.length > 0) {
      targets = selectedProductIds
        .map((id) => auditedById.get(id))
        .filter((x): x is ProductPhotoAuditResult => Boolean(x))
        .slice(0, maxBatchSize);
    } else {
      // Pick the most duplicated items currently sharing photos across the catalog
      targets = [...auditedProducts]
        .filter((item) => {
          const freq = item.currentImageUrl ? urlFrequencyMap.get(item.currentImageUrl) || 0 : 0;
          return freq >= 2 || item.issue.type !== 'good';
        })
        .sort((a, b) => {
          const fa = a.currentImageUrl ? urlFrequencyMap.get(a.currentImageUrl) || 0 : 0;
          const fb = b.currentImageUrl ? urlFrequencyMap.get(b.currentImageUrl) || 0 : 0;
          return fb - fa;
        })
        .slice(0, maxBatchSize);
    }

    if (targets.length === 0) {
      setAnalysisToast('Усі фото вже унікальні!');
      return;
    }

    stopBatchRef.current = false;
    setIsBatchWebImporting(true);
    setBatchProgress(2);
    setBatchStatusText(`Пошук унікальних реальних фото для ${targets.length} товарів...`);

    const usedUrls = new Set<string>(
      Array.from(urlFrequencyMap.keys())
        .filter((u) => /^https?:\/\//i.test(u))
        .map((u) => u.replace(/#.*$/, '').toLowerCase())
    );
    const usedHashes = new Set<string>();
    let savedTotal = 0;
    let failedTotal = 0;

    try {
      const authHeaders = await getAdminAuthHeaders();

      for (let i = 0; i < targets.length; i++) {
        if (stopBatchRef.current) break;
        const item = targets[i];
        setBatchStatusText(`(${i + 1}/${targets.length}) Пошук фото: ${item.name.slice(0, 42)}...`);
        setBatchProgress(Math.max(4, Math.round((i / targets.length) * 100)));

        try {
          const resp = await fetch('/api/ai/photos/find-web', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({
              name: item.name,
              article: item.article,
              brand: item.brand,
              category: item.category,
              type: item.type,
              excludeUrls: Array.from(usedUrls).slice(0, 800),
              limit: 6,
            }),
          });
          const data = await resp.json().catch(() => ({}));
          const candidates: WebPhotoCandidate[] = Array.isArray(data.candidates) ? data.candidates : [];

          let importedUrl: string | null = null;
          for (const cand of candidates) {
            if (stopBatchRef.current) break;
            const normCand = cand.url.replace(/#.*$/, '').toLowerCase();
            if (usedUrls.has(normCand)) continue;
            try {
              const uploaded = await importWebImageToStorage(cand.url, item.id, authHeaders, undefined, {
                thumbUrl: cand.thumbUrl,
              });
              if (usedHashes.has(uploaded.hash)) continue;
              usedUrls.add(normCand);
              usedHashes.add(uploaded.hash);
              importedUrl = uploaded.url;
              break;
            } catch {
              // Try next candidate if source blocks download
            }
          }

          if (importedUrl) {
            await persistPhotoUpdatesToFirestore([
              { id: item.id, imageUrl: importedUrl, markApproved: true, markManual: true },
            ]);
            savedTotal++;
          } else {
            failedTotal++;
          }
        } catch {
          failedTotal++;
        }
      }

      setBatchProgress(100);
      setSelectedProductIds([]);
      setAnalysisToast(
        stopBatchRef.current
          ? `Зупинено: збережено ${savedTotal} унікальних фото з мережі.`
          : `Готово! Збережено ${savedTotal} унікальних реальних фото в Storage${failedTotal > 0 ? ` (${failedTotal} без відповідного фото)` : ''}.`
      );
      setTimeout(() => setAnalysisToast(null), 8000);
    } catch (err: any) {
      setAnalysisError(err?.message || 'Помилка пакетного завантаження унікальних фото.');
    } finally {
      setIsBatchWebImporting(false);
      setBatchStatusText(null);
    }
  };

  // Batch Replace Selected Items with Suggested Clean Category Images
  const handleBatchFixSelected = async () => {
    if (selectedProductIds.length === 0) return;
    setIsApplyingBatch(true);
    setBatchProgress(0);
    setBatchStatusText('Підготовка пакетного оновлення...');
    setAnalysisError(null);

    try {
      const auditedById = new Map<string, ProductPhotoAuditResult>();
      auditedProducts.forEach((p) => auditedById.set(p.id, p));

      const selectedItems: ProductPhotoAuditResult[] = [];
      for (const id of selectedProductIds) {
        const item = auditedById.get(id);
        if (item) selectedItems.push(item);
      }

      const rotationMap = new Map(urlFrequencyMap);
      for (const item of selectedItems) {
        if (item.currentImageUrl) {
          rotationMap.set(item.currentImageUrl, Math.max(0, (rotationMap.get(item.currentImageUrl) || 0) - 1));
        }
      }

      const updates: Array<{ id: string; imageUrl: string; markApproved: boolean }> = [];
      for (const item of selectedItems) {
        const rotated = pickLeastUsedCuratedFallback(
          item.name,
          item.type,
          item.category,
          item.id,
          rotationMap
        );
        const targetUrl = rotated || item.suggestedImageUrl || '';
        if (targetUrl) {
          updates.push({ id: item.id, imageUrl: targetUrl, markApproved: true });
        }
      }

      if (updates.length > 0) {
        const { savedCount, stopped, skippedCount, firstSkipReason } =
          await persistPhotoUpdatesToFirestore(updates);
        const skipNote = skippedCount > 0 ? ` (${skippedCount} пропущено)` : '';
        if (skippedCount > 0 && firstSkipReason) {
          setAnalysisError(`Пропущено ${skippedCount} товарів: ${firstSkipReason}`);
        }
        setAnalysisToast(
          stopped
            ? `Зупинено: встигли оновити ${savedCount} вибраних товарів у Firestore${skipNote}.`
            : `Оновлено ${savedCount} вибраних товарів у базі даних Firestore${skipNote}!`
        );
        setTimeout(() => setAnalysisToast(null), 6000);
      }

      setSelectedProductIds([]);
    } catch (err: any) {
      console.error('Batch fix error:', err);
      setAnalysisError(err?.message || 'Помилка пакетного оновлення фото.');
    } finally {
      setIsApplyingBatch(false);
      setBatchStatusText(null);
    }
  };

  const toggleSelectAll = () => {
    if (selectedProductIds.length === filteredProducts.length) {
      setSelectedProductIds([]);
    } else {
      setSelectedProductIds(filteredProducts.map((p) => p.id));
    }
  };

  const toggleSelectItem = (id: string) => {
    setSelectedProductIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  // Handler for "Аналіз" button
  const handleRunFullAnalysis = async () => {
    setIsAnalyzingCatalog(true);
    setAnalysisToast(null);
    setAnalysisError(null);
    try {
      await loadFullCatalog(true);
      if (onBatchUpdated) {
        await onBatchUpdated();
      }
      setAnalysisToast('Каталог синхронізовано з Firestore та проаналізовано.');
    } catch (e: any) {
      console.error('Analysis error:', e);
      setAnalysisError(e?.message || 'Помилка під час аналізу каталогу.');
    } finally {
      setIsAnalyzingCatalog(false);
      setTimeout(() => {
        setAnalysisToast(null);
      }, 7000);
    }
  };

  // Strictly read-only CSV export: id,article,name,image_url (one row per public http/https photo, no product modifications)
  const handleExportCatalogPhotosCsv = async () => {
    if (isExportingCsv) return;
    setIsExportingCsv(true);
    setAnalysisError(null);
    try {
      const catalogSource =
        fullCatalogProducts && fullCatalogProducts.length > 0
          ? fullCatalogProducts
          : await loadFullCatalog(false);
      const list = catalogSource && catalogSource.length > 0 ? catalogSource : effectiveProducts;

      const isPublicHttpPhotoUrl = (raw: string): boolean => {
        const trimmed = raw.trim();
        if (!/^https?:\/\//i.test(trimmed)) return false;
        try {
          const parsed = new URL(trimmed);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
          const host = parsed.hostname.toLowerCase();
          if (
            !host ||
            host === 'localhost' ||
            host.endsWith('.localhost') ||
            host.endsWith('.local') ||
            host.endsWith('.internal') ||
            /^127\./.test(host) ||
            /^10\./.test(host) ||
            /^192\.168\./.test(host) ||
            /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
            /^169\.254\./.test(host) ||
            host === '0.0.0.0' ||
            host === '::1'
          ) {
            return false;
          }
          return true;
        } catch {
          return false;
        }
      };

      const escapeCsvCell = (value: unknown): string => {
        const str = String(value ?? '').replace(/\r\n|\r|\n/g, ' ');
        if (/[",]/.test(str)) {
          return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
      };

      const resolveArticle = (prod: any): string => {
        const direct = prod?.article ?? prod?.sku ?? prod?.code;
        if (typeof direct === 'string' && direct.trim()) return direct.trim();
        if (typeof direct === 'number' && Number.isFinite(direct)) return String(direct);
        const specsObj = parseSpecsObject(prod?.specs);
        const fromSpecs =
          specsObj.article ??
          specsObj.sku ??
          specsObj.code ??
          specsObj['Артикул'] ??
          specsObj['артикул'] ??
          specsObj['Код'] ??
          specsObj['Код товару'];
        return typeof fromSpecs === 'string' || typeof fromSpecs === 'number'
          ? String(fromSpecs).trim()
          : '';
      };

      const rows: string[] = ['id,article,name,image_url'];
      let exportedPhotos = 0;
      let productsWithPublicPhotos = 0;

      for (const prod of list as any[]) {
        const id = String(prod?.id ?? '').trim();
        if (!id) continue;
        const article = resolveArticle(prod);
        const name = String(prod?.name ?? '').trim();

        const extracted = extractDocumentPhotoArray(prod).canonicalArray;
        const rawFallback =
          typeof prod?.raw_image_url === 'string' && prod.raw_image_url.trim()
            ? splitProductImageUrls(prod.raw_image_url)
            : [];

        const uniquePublicUrls = new Set<string>();
        for (const candidate of [...extracted, ...rawFallback]) {
          const normalized = normalizeImageUrl(String(candidate || ''));
          if (normalized && isPublicHttpPhotoUrl(normalized)) {
            uniquePublicUrls.add(normalized);
          }
        }

        if (uniquePublicUrls.size === 0) continue;
        productsWithPublicPhotos++;

        for (const imageUrl of uniquePublicUrls) {
          rows.push(
            `${escapeCsvCell(id)},${escapeCsvCell(article)},${escapeCsvCell(name)},${escapeCsvCell(imageUrl)}`
          );
          exportedPhotos++;
        }
      }

      if (exportedPhotos === 0) {
        setAnalysisError('У каталозі не знайдено публічних посилань на фото для експорту.');
        return;
      }

      const csvContent = `\uFEFF${rows.join('\r\n')}`;
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const blobUrl = URL.createObjectURL(blob);
      const dateStr = new Date().toISOString().slice(0, 10);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = `autoplumb-catalog-photos-${dateStr}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);

      setAnalysisToast(
        `Експортовано ${exportedPhotos.toLocaleString('uk-UA')} публічних фото (${productsWithPublicPhotos.toLocaleString('uk-UA')} товарів) у CSV. Товари не змінювались.`
      );
      setTimeout(() => setAnalysisToast(null), 7000);
    } catch (err: any) {
      console.error('CSV catalog photo export error:', err);
      setAnalysisError(err?.message || 'Не вдалося сформувати CSV-експорт каталогу.');
    } finally {
      setIsExportingCsv(false);
    }
  };

  // Handler for "Авто-виправлення всіх" button
  const handleAutoFixAllPhotos = async () => {
    setIsAutoFixingAll(true);
    setBatchProgress(0);
    setBatchStatusText('Завантаження повного каталогу та пошук проблемних фото...');
    setAnalysisToast(null);
    setAnalysisError(null);

    try {
      const freshLoaded = await loadFullCatalog(true);
      const catalogToProcess = freshLoaded.length > 0 ? freshLoaded : effectiveProducts;

      const freqSource = new Map<string, number>();
      catalogToProcess.forEach((p: any) => {
        const raw = (p.raw_image_url ?? p.image_url ?? p.image ?? '').trim();
        const firstToken = splitProductImageUrls(raw)[0] || raw;
        const url = normalizeImageUrl(firstToken);
        if (url) freqSource.set(url, (freqSource.get(url) || 0) + 1);
      });
      const sugRot = new Map(freqSource);
      const auditSource = catalogToProcess.map((p: any) =>
        auditProductPhoto(
          {
            id: String(p.id),
            name: p.name,
            category: p.category,
            brand: p.brand,
            article: p.article,
            type: p.type as any,
            image_url: p.raw_image_url ?? p.image_url ?? p.image ?? '',
            specs: p.specs,
          },
          freqSource,
          approvedSet,
          sugRot
        )
      );

      const catalogById = new Map<string, any>();
      catalogToProcess.forEach((p: any) => catalogById.set(String(p.id), p));

      const issuesToFix = auditSource.filter((item) => {
        if (item.issue.type !== 'good' || brokenImages.has(item.id)) return true;
        const prod = catalogById.get(item.id);
        return prod ? extractDocumentPhotoArray(prod).hasInternalDuplicates : false;
      });

      if (issuesToFix.length === 0) {
        setAnalysisToast('Каталог вже в ідеальному стані, всі фото чисті та відповідають товарам!');
        return;
      }

      const rotationMap = new Map(freqSource);
      for (const item of issuesToFix) {
        if (item.issue.type !== 'good' && item.currentImageUrl) {
          rotationMap.set(item.currentImageUrl, Math.max(0, (rotationMap.get(item.currentImageUrl) || 0) - 1));
        }
      }

      const updates = issuesToFix
        .map((item) => {
          const prod = catalogById.get(item.id);
          const arrayInfo = prod ? extractDocumentPhotoArray(prod) : null;
          const isOnlyInternalDup =
            item.issue.type === 'good' && !brokenImages.has(item.id) && arrayInfo?.hasInternalDuplicates;
          const imageUrl = isOnlyInternalDup
            ? arrayInfo?.canonicalString || item.currentImageUrl
            : pickLeastUsedCuratedFallback(item.name, item.type, item.category, item.id, rotationMap) ||
              item.suggestedImageUrl ||
              '';
          return {
            id: item.id,
            imageUrl,
            markApproved: true,
            isNoOp: !isOnlyInternalDup && imageUrl === item.currentImageUrl,
          };
        })
        .filter((u) => Boolean(u.imageUrl) && !u.isNoOp)
        .map(({ id, imageUrl, markApproved }) => ({ id, imageUrl, markApproved }));

      if (updates.length === 0) {
        setAnalysisToast(
          'Студійні фото вже збалансовані! Щоб замінити однакові категорійні фото на унікальні для кожної позиції, натисніть «Унікальні фото з мережі».'
        );
        return;
      }

      const { savedCount, stopped, skippedCount, firstSkipReason } = await persistPhotoUpdatesToFirestore(
        updates,
        catalogToProcess
      );
      const skipNote = skippedCount > 0 ? ` (${skippedCount} пропущено)` : '';
      if (skippedCount > 0 && firstSkipReason) {
        setAnalysisError(`Частину товарів (${skippedCount}) пропущено через помилку: ${firstSkipReason}`);
      }
      setAnalysisToast(
        stopped
          ? `Операцію зупинено. Встигли зберегти ${savedCount} фото${skipNote}.`
          : `Успішно виправлено та збережено ${savedCount} фото товарів у Firestore${skipNote}!`
      );
    } catch (e: any) {
      console.error('Auto fix error:', e);
      setAnalysisError(e?.message || 'Помилка під час автоматичного виправлення фото.');
    } finally {
      setIsAutoFixingAll(false);
      setBatchStatusText(null);
      setTimeout(() => {
        setAnalysisToast(null);
      }, 8000);
    }
  };

  return (
    <div className="space-y-6">
      {/* Firebase Write Session Banner */}
      {!hasFirestoreWriteAuth && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldAlert className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" size={20} />
            <div className="text-xs sm:text-sm text-amber-900 dark:text-amber-200">
              <p className="font-bold">Потрібна Google-авторизація адміністратора для запису в базу даних</p>
              <p className="text-amber-700 dark:text-amber-300/90 mt-0.5">
                Правила безпеки Firestore дозволяють змінювати фото товарів лише через підтверджену сесію{' '}
                <span className="font-mono font-bold">{FIRESTORE_ADMIN_EMAILS[0]}</span>.
              </p>
            </div>
          </div>
          <button
            onClick={handleConnectGoogleAdmin}
            disabled={isSigningInGoogle}
            className="shrink-0 px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-extrabold transition-all cursor-pointer disabled:opacity-60"
          >
            {isSigningInGoogle ? 'Авторизація...' : 'Увійти через Google Адмін'}
          </button>
        </div>
      )}

      {/* Clean Workspace Header & Mode Tabs */}
      <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl px-4 sm:px-5 pt-4 pb-3 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-1 border-b sm:border-b-0 border-gray-100 dark:border-gray-800 pb-2 sm:pb-0 overflow-x-auto">
            <button
              type="button"
              onClick={() => setStudioTab('autopilot')}
              className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                studioTab === 'autopilot'
                  ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                  : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800'
              }`}
            >
              Автопілот фото
            </button>
            <button
              type="button"
              onClick={() => setStudioTab('watermarks')}
              className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
                studioTab === 'watermarks'
                  ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                  : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800'
              }`}
              title="AI Vision перевірка на водяні знаки, невідповідні картинки та позначені вручну проблеми"
            >
              <span>Чистка фото (AI)</span>
              {stats.watermark + stats.flagged > 0 && (
                <span
                  className={`text-[11px] tabular-nums font-bold px-1.5 py-0.5 rounded-md ${
                    studioTab === 'watermarks'
                      ? 'bg-white/20 text-white dark:bg-gray-900/15 dark:text-gray-900'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                  }`}
                >
                  {stats.watermark + stats.flagged}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setStudioTab('review')}
              className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap ${
                studioTab === 'review'
                  ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                  : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800'
              }`}
            >
              <span>На доопрацювання</span>
              <span
                className={`text-[11px] tabular-nums font-bold px-1.5 py-0.5 rounded-md ${
                  studioTab === 'review'
                    ? 'bg-white/20 text-white dark:bg-gray-900/15 dark:text-gray-900'
                    : reviewQueueCount > 0
                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                    : 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400'
                }`}
              >
                {reviewQueueCount}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setStudioTab('catalog')}
              className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                studioTab === 'catalog'
                  ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                  : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800'
              }`}
            >
              Каталог і ручний підбір ({stats.total.toLocaleString('uk-UA')})
            </button>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleRunFullAnalysis}
              disabled={isAnalyzingCatalog || isAutoFixingAll}
              className="px-3 py-1.5 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={13} className={isAnalyzingCatalog || isLoadingFullCatalog ? 'animate-spin' : ''} />
              <span>{isAnalyzingCatalog ? 'Синхронізація...' : 'Оновити каталог'}</span>
            </button>

            <button
              type="button"
              onClick={handleExportCatalogPhotosCsv}
              disabled={isExportingCsv || isLoadingFullCatalog}
              className="px-3 py-1.5 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              title="Експортувати каталог у CSV (id, article, name, image_url — один рядок на публічне фото, без змін товарів)"
            >
              <Download size={13} className={isExportingCsv ? 'animate-bounce' : ''} />
              <span>{isExportingCsv ? 'Експорт...' : 'Експорт CSV'}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsPhotoMaintenanceOpen(true)}
              disabled={isAutoFixingAll || isApplyingBatch || isBatchWebImporting}
              className="px-3 py-1.5 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              title="Сканувати колекцію products на ідентичні фото-масиви та очистити посилання"
            >
              <GitMerge size={13} />
              <span>Очистити дублі</span>
            </button>
          </div>
        </div>

        {analysisToast && (
          <div className="flex items-center gap-2 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-200 text-xs font-semibold px-3.5 py-2.5 rounded-xl">
            <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
            <span>{analysisToast}</span>
          </div>
        )}

        {analysisError && (
          <div className="flex items-start gap-2 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200 text-xs font-semibold px-3.5 py-2.5 rounded-xl">
            <AlertCircle size={15} className="text-rose-600 shrink-0 mt-0.5" />
            <span>{analysisError}</span>
          </div>
        )}
      </div>

      {/* Autopilot & Needs Review Panels (mounted continuously so switching tabs preserves running session!) */}
      <div className={studioTab === 'autopilot' || studioTab === 'review' ? 'block' : 'hidden'}>
        <AdminPhotoAutopilotPanel
          products={effectiveProducts}
          activeView={studioTab === 'review' ? 'review' : 'autopilot'}
          hasFirestoreWriteAuth={hasFirestoreWriteAuth}
          onConnectGoogleAdmin={handleConnectGoogleAdmin}
          onProductsPatchedLocally={handleProductsPatchedLocally}
          onNotify={(msg) => {
            setAnalysisToast(msg);
            setTimeout(() => setAnalysisToast(null), 7000);
          }}
          onError={(err) => setAnalysisError(err)}
          onReviewCountChange={setReviewQueueCount}
          externalLaunchRequest={autopilotLaunchRequest}
          onExternalLaunchConsumed={() => setAutopilotLaunchRequest(null)}
        />
      </div>

      {/* Dedicated Watermark Detection & Draft-First 5-Item Review Category */}
      <div className={studioTab === 'watermarks' ? 'block' : 'hidden'}>
        <AdminWatermarkReviewPanel
          products={effectiveProducts}
          hasFirestoreWriteAuth={hasFirestoreWriteAuth}
          onConnectGoogleAdmin={handleConnectGoogleAdmin}
          onProductsPatchedLocally={handleProductsPatchedLocally}
          onNotify={(msg) => {
            setAnalysisToast(msg);
            setTimeout(() => setAnalysisToast(null), 8000);
          }}
          onError={(err) => setAnalysisError(err)}
        />
      </div>

      {/* Catalog & Manual Audit View */}
      {studioTab === 'catalog' && (
        <div className="space-y-5">
          {/* Compact Catalog Batch Actions Bar */}
          <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl p-4 sm:p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-gray-900 dark:text-white">
                  Аудит та ручний підбір по каталогу
                </h2>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Точковий перегляд {stats.total.toLocaleString('uk-UA')} товарів, пошук реальних фото по конкретній позиції або AI Vision аналіз.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleBatchUniqueWebPhotos(20)}
                  disabled={isBatchWebImporting || isAutoFixingAll || isApplyingBatch || isAnalyzingCatalog || stats.sharedAll === 0}
                  className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-3.5 py-2 rounded-xl transition-colors cursor-pointer text-xs disabled:opacity-50"
                >
                  <Globe size={14} className={isBatchWebImporting ? 'animate-spin' : ''} />
                  <span>
                    {isBatchWebImporting
                      ? `Унікальні фото (${batchProgress}%)...`
                      : 'Швидко 20 дублів з мережі'}
                  </span>
                </button>

                <button
                  onClick={handleAutoFixAllPhotos}
                  disabled={isAutoFixingAll || isAnalyzingCatalog || isApplyingBatch || isBatchWebImporting}
                  className="inline-flex items-center gap-1.5 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200 font-semibold px-3.5 py-2 rounded-xl transition-colors cursor-pointer text-xs disabled:opacity-50"
                >
                  <Wand2 size={14} className={isAutoFixingAll ? 'animate-spin' : ''} />
                  <span>
                    {isAutoFixingAll
                      ? `Виправляємо (${batchProgress}%)...`
                      : `Студійний баланс (${stats.allIssues})`}
                  </span>
                </button>

                {(isAutoFixingAll || isApplyingBatch || isBatchWebImporting) && (
                  <button
                    onClick={() => {
                      stopBatchRef.current = true;
                      setBatchStatusText('Зупинка після поточного кроку...');
                    }}
                    className="inline-flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white font-semibold px-3 py-2 rounded-xl transition-colors cursor-pointer text-xs"
                  >
                    <StopCircle size={14} />
                    <span>Зупинити</span>
                  </button>
                )}
              </div>
            </div>

            {(isAutoFixingAll || isApplyingBatch || isBatchWebImporting) && batchStatusText && (
              <div className="space-y-1.5 pt-1">
                <div className="flex justify-between text-xs font-medium text-gray-600 dark:text-gray-300">
                  <span>{batchStatusText}</span>
                  <span className="tabular-nums">{batchProgress}%</span>
                </div>
                <div className="w-full h-2 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-600 transition-all duration-300"
                    style={{ width: `${Math.max(4, batchProgress)}%` }}
                  />
                </div>
              </div>
            )}
          </div>

      {/* Preselected from Products Banner */}
      {preselectedSet.size > 0 && (
        <div className="bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-blue-900 dark:text-blue-200">
            <Sparkles size={16} className="text-blue-600 shrink-0" />
            <span>Вибрано з таблиці товарів: {preselectedSet.size} позицій</span>
            {selectedFilter !== 'selected' && (
              <button
                onClick={() => setSelectedFilter('selected')}
                className="ml-2 px-2.5 py-1 bg-blue-600 text-white rounded-lg text-xs font-bold cursor-pointer hover:bg-blue-700"
              >
                Показати вибрані
              </button>
            )}
          </div>
          {onClearPreselected && (
            <button
              onClick={() => {
                onClearPreselected();
                setSelectedFilter('all_issues');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-white dark:bg-gray-800 border border-blue-200 dark:border-blue-700 rounded-lg text-xs font-bold text-blue-700 dark:text-blue-300 hover:bg-blue-100 cursor-pointer"
            >
              <X size={13} />
              <span>Показати весь каталог</span>
            </button>
          )}
        </div>
      )}

      {/* Diagnostics Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        <button
          onClick={() => {
            setSelectedFilter('flagged');
            setFlaggedReasonFilter('all');
          }}
          className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
            selectedFilter === 'flagged'
              ? 'bg-rose-500/10 border-rose-500 shadow-md ring-2 ring-rose-500/20'
              : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 hover:border-rose-300'
          }`}
        >
          <div className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center justify-between">
            <span>Позначені</span>
            <Flag size={14} className="text-rose-500" />
          </div>
          <div className="text-2xl font-black text-rose-600 mt-1">{stats.flagged}</div>
          <div className="text-[10px] text-gray-400 font-semibold mt-0.5">Позначені вручну</div>
        </button>

        <button
          onClick={() => setSelectedFilter('all_issues')}
          className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
            selectedFilter === 'all_issues'
              ? 'bg-amber-500/10 border-amber-500 shadow-md ring-2 ring-amber-500/20'
              : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 hover:border-amber-300'
          }`}
        >
          <div className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center justify-between">
            <span>Всі проблеми</span>
            <AlertTriangle size={14} className="text-amber-500" />
          </div>
          <div className="text-2xl font-black text-amber-600 mt-1">{stats.allIssues}</div>
          <div className="text-[10px] text-gray-400 font-semibold mt-0.5">Потребують уваги</div>
        </button>

        <button
          onClick={() => setSelectedFilter('shared_all')}
          className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
            selectedFilter === 'shared_all'
              ? 'bg-fuchsia-500/10 border-fuchsia-500 shadow-md ring-2 ring-fuchsia-500/20'
              : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 hover:border-fuchsia-300'
          }`}
        >
          <div className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center justify-between">
            <span>Однакові фото</span>
            <Globe size={14} className="text-fuchsia-500" />
          </div>
          <div className="text-2xl font-black text-fuchsia-600 mt-1">{stats.sharedAll}</div>
          <div className="text-[10px] text-gray-400 font-semibold mt-0.5">Спільні в каталозі</div>
        </button>

        <button
          onClick={() => setSelectedFilter('duplicate')}
          className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
            selectedFilter === 'duplicate'
              ? 'bg-orange-500/10 border-orange-500 shadow-md ring-2 ring-orange-500/20'
              : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 hover:border-orange-300'
          }`}
        >
          <div className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center justify-between">
            <span>Критичні дублі</span>
            <Copy size={14} className="text-orange-500" />
          </div>
          <div className="text-2xl font-black text-orange-600 mt-1">{stats.duplicate}</div>
          <div className="text-[10px] text-gray-400 font-semibold mt-0.5">Можна замінити одразу</div>
        </button>

        <button
          onClick={() => setSelectedFilter('watermark')}
          className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
            selectedFilter === 'watermark'
              ? 'bg-yellow-500/10 border-yellow-500 shadow-md ring-2 ring-yellow-500/20'
              : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 hover:border-yellow-300'
          }`}
        >
          <div className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center justify-between">
            <span>Водяні знаки</span>
            <ShieldCheck size={14} className="text-yellow-500" />
          </div>
          <div className="text-2xl font-black text-yellow-600 mt-1">{stats.watermark}</div>
          <div className="text-[10px] text-gray-400 font-semibold mt-0.5">Prom / OLX / Логотипи</div>
        </button>

        <button
          onClick={() => setSelectedFilter('offtopic')}
          className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
            selectedFilter === 'offtopic'
              ? 'bg-blue-500/10 border-blue-500 shadow-md ring-2 ring-blue-500/20'
              : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 hover:border-blue-300'
          }`}
        >
          <div className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center justify-between">
            <span>Не по темі</span>
            <SlidersHorizontal size={14} className="text-blue-500" />
          </div>
          <div className="text-2xl font-black text-blue-600 mt-1">{stats.offtopic}</div>
          <div className="text-[10px] text-gray-400 font-semibold mt-0.5">Авто замість деталі</div>
        </button>

        <button
          onClick={() => setSelectedFilter('missing')}
          className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
            selectedFilter === 'missing'
              ? 'bg-rose-500/10 border-rose-500 shadow-md ring-2 ring-rose-500/20'
              : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 hover:border-rose-300'
          }`}
        >
          <div className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center justify-between">
            <span>Без фото</span>
            <ImageIcon size={14} className="text-rose-500" />
          </div>
          <div className="text-2xl font-black text-rose-600 mt-1">{stats.missing}</div>
          <div className="text-[10px] text-gray-400 font-semibold mt-0.5">Порожні картки</div>
        </button>

        <button
          onClick={() => setSelectedFilter('good')}
          className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
            selectedFilter === 'good'
              ? 'bg-emerald-500/10 border-emerald-500 shadow-md ring-2 ring-emerald-500/20'
              : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 hover:border-emerald-300'
          }`}
        >
          <div className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center justify-between">
            <span>Якісні (ОК)</span>
            <CheckCircle2 size={14} className="text-emerald-500" />
          </div>
          <div className="text-2xl font-black text-emerald-600 mt-1">{stats.good}</div>
          <div className="text-[10px] text-gray-400 font-semibold mt-0.5">Чисті / Затверджені</div>
        </button>
      </div>

      {/* Control & Filter Bar */}
      <div className="bg-white dark:bg-gray-800 p-4 rounded-2xl border border-gray-200 dark:border-gray-700 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-3 text-gray-400" size={16} />
            <input
              type="text"
              placeholder="Пошук за назвою деталі, категорією або артикулом..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2 bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-xs sm:text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500/20"
            />
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={toggleSelectAll}
              className="px-3 py-2 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 text-gray-700 dark:text-gray-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer"
            >
              {selectedProductIds.length === filteredProducts.length && filteredProducts.length > 0 ? (
                <CheckSquare size={14} className="text-blue-600" />
              ) : (
                <Square size={14} />
              )}
              <span>Вибрати всі ({filteredProducts.length})</span>
            </button>

            {selectedProductIds.length > 0 && (
              <>
                <button
                  onClick={() => handleBatchUniqueWebPhotos(Math.min(selectedProductIds.length, 30))}
                  disabled={isBatchWebImporting || isApplyingBatch || isAutoFixingAll}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black flex items-center gap-1.5 shadow-md shadow-emerald-600/20 active:scale-95 transition-all cursor-pointer disabled:opacity-50"
                >
                  <Globe size={14} className={isBatchWebImporting ? 'animate-spin' : ''} />
                  <span>
                    {isBatchWebImporting
                      ? `Пошук (${batchProgress}%)...`
                      : `Унікальні з мережі (${Math.min(selectedProductIds.length, 30)})`}
                  </span>
                </button>
                <button
                  onClick={handleBatchFixSelected}
                  disabled={isApplyingBatch || isAutoFixingAll || isBatchWebImporting}
                  className="px-4 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white rounded-xl text-xs font-black flex items-center gap-2 shadow-md shadow-blue-600/20 active:scale-95 transition-all cursor-pointer disabled:opacity-50"
                >
                  <Wand2 size={14} className={isApplyingBatch ? 'animate-spin' : ''} />
                  <span>
                    {isApplyingBatch
                      ? `Оновлення (${batchProgress}%)...`
                      : `Студійні фото (${selectedProductIds.length})`}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Informative notice */}
        <div className="text-[11px] text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-900/50 p-2.5 rounded-xl flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <ShieldCheck size={14} className="text-emerald-500 shrink-0" />
            <span>
              <b>Якісні фото залишаються незмінними:</b> зміни зберігаються напряму в Cloud Firestore
              {firebaseAdminEmail ? ` (${firebaseAdminEmail})` : ''}.
            </span>
          </div>
          <span className="font-bold text-gray-700 dark:text-gray-300 shrink-0">
            Знайдено: {filteredProducts.length} товарів
          </span>
        </div>

        {/* Sub-filter by manual flag reason */}
        {selectedFilter === 'flagged' && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-gray-100 dark:border-gray-700/70">
            <button
              type="button"
              onClick={() => setFlaggedReasonFilter('all')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                flaggedReasonFilter === 'all'
                  ? 'bg-gray-900 text-white border-gray-900 dark:bg-white dark:text-gray-900'
                  : 'bg-white dark:bg-gray-900 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700'
              }`}
            >
              Усі позначені ({stats.flagged})
            </button>
            {PHOTO_PROBLEM_OPTIONS.map((opt) => (
              <button
                key={opt.reason}
                type="button"
                onClick={() => setFlaggedReasonFilter(opt.reason)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                  flaggedReasonFilter === opt.reason
                    ? 'bg-gray-900 text-white border-gray-900 dark:bg-white dark:text-gray-900'
                    : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-200 border-gray-200 dark:border-gray-700'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${opt.dotClass}`} />
                <span>{opt.label}</span>
                <span className="opacity-70">({stats.flaggedByReason[opt.reason]})</span>
              </button>
            ))}
          </div>
        )}

        {/* One-Click Turbo Cleanup Strip for Massive Duplicate Clusters (e.g., 921x identical photo) */}
        {(selectedFilter === 'shared_all' || selectedFilter === 'duplicate') &&
          topDuplicateClusters.length > 0 && (
            <div className="pt-3 border-t border-gray-100 dark:border-gray-700/70 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="text-xs text-gray-700 dark:text-gray-200">
                  <b>Найбільші групи однакових фото:</b> натисніть, щоб автоматично замінити кожну позицію на унікальне реальне фото за назвою
                </div>
                <button
                  type="button"
                  onClick={() => launchAutopilotForDuplicates(undefined, 'Усі однакові фото')}
                  className="shrink-0 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Globe size={13} />
                  <span>Замінити всі дублі (Турбо-автопілот)</span>
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {topDuplicateClusters.slice(0, 6).map((cluster) => (
                  <div
                    key={cluster.url}
                    className="flex items-center gap-2.5 p-2 rounded-xl border border-orange-200/80 dark:border-orange-900/50 bg-orange-50/40 dark:bg-orange-950/20"
                  >
                    <img
                      src={cluster.url}
                      alt={cluster.sampleName}
                      referrerPolicy="no-referrer"
                      className="w-11 h-11 rounded-lg bg-white border border-gray-200 dark:border-gray-700 object-contain p-0.5 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-extrabold text-orange-700 dark:text-orange-400 tabular-nums">
                        {cluster.count.toLocaleString('uk-UA')}× однакове
                      </div>
                      <div className="text-[10px] text-gray-500 dark:text-gray-400 truncate">
                        {cluster.sampleName}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        launchAutopilotForDuplicates(cluster.url, `${cluster.count}× однакове`)
                      }
                      className="shrink-0 px-2.5 py-1.5 bg-orange-600 hover:bg-orange-700 text-white rounded-lg text-[11px] font-bold cursor-pointer transition-colors"
                    >
                      Замінити {cluster.count}×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
      </div>

      {/* Products Grid / Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filteredProducts.slice(0, visibleLimit).map((item) => {
          const isSelected = selectedProductIds.includes(item.id);
          const aiResult = aiAnalysisResults[item.id];
          const aiError = aiErrorByProduct[item.id];
          const isCurrentAnalyzing = analyzingId === item.id;
          const isBroken = brokenImages.has(item.id);
          const sharedCount = item.currentImageUrl ? urlFrequencyMap.get(item.currentImageUrl) || 0 : 0;

          return (
            <motion.div
              key={item.id}
              layout
              className={`bg-white dark:bg-gray-800 rounded-2xl border p-4 sm:p-5 shadow-sm transition-all relative ${
                isSelected
                  ? 'border-blue-500 ring-2 ring-blue-500/20 bg-blue-50/20 dark:bg-blue-950/20'
                  : item.issue.type === 'good'
                  ? 'border-emerald-200 dark:border-emerald-900/30'
                  : 'border-gray-200 dark:border-gray-700 hover:border-blue-300'
              }`}
            >
              <div className="flex items-start gap-3.5">
                {/* Select Checkbox */}
                <button
                  onClick={() => toggleSelectItem(item.id)}
                  className="mt-1 text-gray-400 hover:text-blue-600 transition-colors shrink-0 cursor-pointer"
                >
                  {isSelected ? (
                    <CheckSquare size={18} className="text-blue-600" />
                  ) : (
                    <Square size={18} />
                  )}
                </button>

                {/* Photo Preview & Issue Badge */}
                <div className="relative w-24 h-24 sm:w-28 sm:h-28 rounded-xl overflow-hidden bg-gray-100 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 shrink-0 group">
                  <StudioCardImage
                    src={item.currentImageUrl}
                    alt={item.name}
                    isBroken={isBroken}
                    onBroken={() => {
                      setBrokenImages((prev) => new Set(prev).add(item.id));
                    }}
                  />

                  {/* Status Overlay Badge */}
                  <div className="absolute top-1.5 left-1.5 right-1.5">
                    {item.issue.type === 'duplicate' && (
                      <span className="bg-orange-600/95 text-white text-[9px] font-black px-1.5 py-0.5 rounded shadow-sm flex items-center gap-1 backdrop-blur-sm">
                        <Copy size={9} /> {item.duplicateCount}x дубль
                      </span>
                    )}
                    {item.issue.type === 'watermark' && (
                      <span className="bg-yellow-600/95 text-white text-[9px] font-black px-1.5 py-0.5 rounded shadow-sm flex items-center gap-1 backdrop-blur-sm">
                        <AlertTriangle size={9} /> Водяний знак
                      </span>
                    )}
                    {item.issue.type === 'offtopic' && (
                      <span className="bg-blue-600/95 text-white text-[9px] font-black px-1.5 py-0.5 rounded shadow-sm flex items-center gap-1 backdrop-blur-sm">
                        <SlidersHorizontal size={9} /> Не по темі
                      </span>
                    )}
                    {item.issue.type === 'missing' && (
                      <span className="bg-rose-600/95 text-white text-[9px] font-black px-1.5 py-0.5 rounded shadow-sm flex items-center gap-1 backdrop-blur-sm">
                        <ImageIcon size={9} /> Без фото
                      </span>
                    )}
                    {item.issue.type === 'good' && sharedCount >= 2 && (
                      <span className="bg-fuchsia-600/95 text-white text-[9px] font-black px-1.5 py-0.5 rounded shadow-sm flex items-center gap-1 backdrop-blur-sm">
                        <Copy size={9} /> {sharedCount}x однакове
                      </span>
                    )}
                    {item.issue.type === 'good' && sharedCount < 2 && (
                      <span className="bg-emerald-600/95 text-white text-[9px] font-black px-1.5 py-0.5 rounded shadow-sm flex items-center gap-1 backdrop-blur-sm">
                        <Check size={9} /> Схвалено
                      </span>
                    )}
                  </div>
                </div>

                {/* Product Meta */}
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap text-[10px]">
                    <span className="font-bold text-gray-400 uppercase tracking-wider">
                      {item.type === 'plumbing' ? 'Сантехніка' : 'Авто'}
                    </span>
                    {item.article && (
                      <span className="bg-gray-100 dark:bg-gray-700 px-1.5 py-0.5 rounded text-gray-600 dark:text-gray-300 font-mono font-bold">
                        {item.article}
                      </span>
                    )}
                    {item.brand && (
                      <span className="bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300 px-1.5 py-0.5 rounded font-bold">
                        {item.brand}
                      </span>
                    )}
                  </div>

                  <h3 className="text-xs sm:text-sm font-extrabold text-gray-900 dark:text-white line-clamp-2 leading-tight">
                    {item.name}
                  </h3>

                  <div className="text-[11px] text-gray-500 dark:text-gray-400">
                    <span className="font-semibold text-gray-600 dark:text-gray-300">Діагноз: </span>
                    <span className="font-medium">{item.issue.description}</span>
                  </div>

                  {/* AI Error feedback */}
                  {aiError && (
                    <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/50 p-2 rounded-xl text-[11px] text-rose-700 dark:text-rose-300 font-medium flex items-start gap-1.5">
                      <AlertCircle size={13} className="shrink-0 mt-0.5" />
                      <span>{aiError}</span>
                    </div>
                  )}

                  {/* AI Analyzed details box if available */}
                  {aiResult && (
                    <div className="bg-purple-50/80 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800/50 p-2.5 rounded-xl space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2 font-bold text-purple-900 dark:text-purple-200">
                        <span className="flex items-center gap-1.5">
                          <Sparkles size={12} className="text-amber-500" />
                          <span>Деталь: <b>{aiResult.physicalItem}</b></span>
                        </span>
                        {aiResult.qualityScore !== undefined && (
                          <span className="px-1.5 py-0.5 rounded bg-purple-200/70 dark:bg-purple-800 text-[10px] font-black">
                            {aiResult.qualityScore}/10
                          </span>
                        )}
                      </div>
                      {aiResult.verdict && (
                        <p className="text-[11px] font-semibold text-purple-900 dark:text-purple-200">
                          {aiResult.verdict}
                          {aiResult.visionAnalyzed ? ' (перевірено візуально Gemini)' : ''}
                        </p>
                      )}
                      <p className="text-[11px] text-purple-800 dark:text-purple-300 font-medium">
                        {aiResult.recommendation}
                      </p>
                      {aiResult.suggestedImageUrl && aiResult.suggestedImageUrl !== item.currentImageUrl && (
                        <button
                          onClick={() => handleApplyNewPhoto(item.id, aiResult.suggestedImageUrl)}
                          className="mt-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Wand2 size={11} />
                          <span>Застосувати рекомендоване студійне фото</span>
                        </button>
                      )}
                    </div>
                  )}

                  {/* Inline Real Web Photo Picker Gallery */}
                  {webCandidatesByProduct[item.id] && webCandidatesByProduct[item.id].length > 0 && (
                    <div className="bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/50 p-2.5 rounded-xl space-y-2">
                      <div className="flex items-center justify-between text-[11px] font-bold text-emerald-900 dark:text-emerald-200">
                        <span className="flex items-center gap-1.5">
                          <Globe size={12} className="text-emerald-600" />
                          <span>Оберіть унікальне фото (збережеться у Firebase Storage):</span>
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setWebCandidatesByProduct((prev) => {
                              const next = { ...prev };
                              delete next[item.id];
                              return next;
                            })
                          }
                          className="text-gray-400 hover:text-gray-700 cursor-pointer"
                        >
                          <X size={13} />
                        </button>
                      </div>
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                        {webCandidatesByProduct[item.id].map((cand) => {
                          const key = `${item.id}::${cand.url}`;
                          const isImportingThis = importingWebKey === key;
                          return (
                            <button
                              key={cand.url}
                              type="button"
                              disabled={Boolean(importingWebKey)}
                              onClick={() => handlePickWebCandidateForItem(item.id, cand)}
                              className="group relative aspect-square rounded-lg overflow-hidden bg-white border border-emerald-200 hover:border-blue-500 transition-all cursor-pointer disabled:opacity-60"
                              title={`Імпортувати унікальне фото (${cand.domain})`}
                            >
                              <img
                                src={cand.thumbUrl}
                                alt={cand.title}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-contain p-0.5 group-hover:scale-105 transition-transform"
                              />
                              {isImportingThis && (
                                <div className="absolute inset-0 bg-blue-600/75 flex items-center justify-center text-white">
                                  <Loader2 size={16} className="animate-spin" />
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Action Buttons Row */}
                  <div className="pt-2 flex flex-wrap items-center gap-2">
                    {/* Unique Real Web Photo Finder */}
                    <button
                      type="button"
                      onClick={() => handleFindWebPhotosForItem(item)}
                      disabled={searchingWebId === item.id || Boolean(importingWebKey)}
                      className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer disabled:opacity-60 shadow-xs"
                      title="Знайти реальні унікальні фото цієї деталі в інтернеті та зберегти в Storage"
                    >
                      {searchingWebId === item.id ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Globe size={12} />
                      )}
                      <span>{searchingWebId === item.id ? 'Пошук...' : 'Реальні фото'}</span>
                    </button>

                    {/* 1-click Turbo Replace All items sharing this massive duplicate photo */}
                    {sharedCount >= 5 && item.currentImageUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          launchAutopilotForDuplicates(
                            item.currentImageUrl,
                            `${sharedCount}× однакове`
                          )
                        }
                        className="px-2.5 py-1.5 bg-orange-600 hover:bg-orange-700 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer"
                        title={`Запустити Турбо-автопілот для всіх ${sharedCount} товарів із цим однаковим фото`}
                      >
                        <Copy size={11} />
                        <span>Замінити всі {sharedCount}×</span>
                      </button>
                    )}

                    {/* Google Images clean link */}
                    <a
                      href={aiResult?.googleSearchUrl || item.googleSearchUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="px-2.5 py-1.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer"
                      title="Відкрити Google Картинки з фільтром на прозорий / білий фон"
                    >
                      <ExternalLink size={12} className="text-blue-500" />
                      <span>Google</span>
                    </a>

                    {/* AI Deep Analysis Button */}
                    <button
                      onClick={() => handleAnalyzeWithAI(item)}
                      disabled={isCurrentAnalyzing}
                      className="px-2.5 py-1.5 bg-purple-50 hover:bg-purple-100 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer disabled:opacity-60"
                    >
                      <Sparkles size={12} className={isCurrentAnalyzing ? 'animate-spin text-purple-600' : 'text-amber-500'} />
                      <span>{isCurrentAnalyzing ? 'Аналіз...' : 'AI Аналіз'}</span>
                    </button>

                    {/* Quick Replace with Clean Stock Category Image if available */}
                    {item.suggestedImageUrl && item.suggestedImageUrl !== item.currentImageUrl && (
                      <button
                        onClick={() => handleApplyNewPhoto(item.id, item.suggestedImageUrl!)}
                        className="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer"
                      >
                        <Wand2 size={12} className="text-emerald-600" />
                        <span>Студійне фото</span>
                      </button>
                    )}

                    {/* Approve as Good Quality */}
                    {item.issue.type !== 'good' && (
                      <button
                        onClick={() => handleApprovePhoto(item.id, item.currentImageUrl)}
                        className="px-2.5 py-1.5 bg-gray-50 hover:bg-emerald-50 text-gray-600 hover:text-emerald-700 border border-gray-200 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer"
                        title="Позначити це фото як якісне, щоб не замінювати його"
                      >
                        <Check size={12} className="text-emerald-600" />
                        <span>Затвердити (ОК)</span>
                      </button>
                    )}

                    {/* Flag photo problem button */}
                    <PhotoProblemFlagButton
                      product={
                        productByIdMap.get(item.id) || {
                          id: item.id,
                          name: item.name,
                          brand: item.brand,
                          category: item.category,
                          type: item.type,
                        }
                      }
                      onFlagSaved={(productId, nextSpecs) => {
                        const patchMap = new Map<string, Record<string, any>>();
                        patchMap.set(productId, { specs: nextSpecs });
                        handleProductsPatchedLocally(patchMap);
                        setAnalysisToast('Позначку проблеми збережено.');
                        setTimeout(() => setAnalysisToast(null), 3000);
                      }}
                      onError={(msg) => setAnalysisError(msg)}
                    />

                    {/* Manual URL input toggle */}
                    <button
                      onClick={() => {
                        setEditingImageProductId(editingImageProductId === item.id ? null : item.id);
                        setCustomImageUrlInput('');
                      }}
                      className="text-[11px] text-blue-600 hover:text-blue-700 font-bold px-2 py-1 hover:underline cursor-pointer"
                    >
                      URL / Файл
                    </button>
                  </div>

                  {/* Inline Manual URL & Direct File Upload Input */}
                  {editingImageProductId === item.id && (
                    <div className="pt-2 space-y-2 animate-slide-in">
                      <div className="flex items-center gap-2">
                        <input
                          type="url"
                          placeholder="Вставте пряме посилання на фотографію (https://...)"
                          value={customImageUrlInput}
                          onChange={(e) => setCustomImageUrlInput(e.target.value)}
                          className="flex-1 px-3 py-1.5 bg-gray-50 dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                        />
                        <label
                          className={`px-2.5 py-1.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 font-bold rounded-lg text-xs inline-flex items-center gap-1 cursor-pointer shrink-0 ${
                            uploadingItemId === item.id ? 'opacity-60 pointer-events-none' : ''
                          }`}
                          title="Завантажити фото у Firebase Storage або стиснути для бази"
                        >
                          {uploadingItemId === item.id ? (
                            <Loader2 size={12} className="animate-spin text-blue-600" />
                          ) : (
                            <Upload size={12} />
                          )}
                          <span>{uploadingItemId === item.id ? 'Завантаження...' : 'Файл'}</span>
                          <input
                            type="file"
                            accept="image/*"
                            disabled={uploadingItemId === item.id}
                            className="hidden"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              if (!file) return;
                              setUploadingItemId(item.id);
                              try {
                                const res = await uploadProcessedProductImage(file, item.id);
                                await handleApplyNewPhoto(item.id, res.url);
                                setEditingImageProductId(null);
                              } catch (err: any) {
                                setAnalysisError(err?.message || 'Помилка завантаження файлу');
                              } finally {
                                setUploadingItemId(null);
                              }
                            }}
                          />
                        </label>
                        <button
                          onClick={() => {
                            if (customImageUrlInput) {
                              handleApplyNewPhoto(item.id, normalizeImageUrl(customImageUrlInput));
                              setEditingImageProductId(null);
                            }
                          }}
                          disabled={!customImageUrlInput || uploadingItemId === item.id}
                          className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg text-xs disabled:opacity-50 cursor-pointer shrink-0"
                        >
                          Зберегти
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          );
        })}
      </div>

      {filteredProducts.length > visibleLimit && (
        <div className="flex justify-center pt-2">
          <button
            onClick={() => setVisibleLimit((prev) => prev + 40)}
            className="px-6 py-3 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 hover:border-blue-400 rounded-2xl text-xs sm:text-sm font-bold text-gray-700 dark:text-gray-200 inline-flex items-center gap-2 shadow-sm transition-all cursor-pointer"
          >
            <ChevronDown size={16} />
            <span>Показати ще (залишилось {filteredProducts.length - visibleLimit})</span>
          </button>
        </div>
      )}

      {filteredProducts.length === 0 && (
        <div className="bg-white dark:bg-gray-800 p-12 text-center rounded-3xl border border-gray-200 dark:border-gray-700 space-y-3">
          <CheckCircle2 size={48} className="text-emerald-500 mx-auto" />
          <h3 className="text-lg font-black text-gray-900 dark:text-white">
            У цій категорії не виявлено проблемних фото!
          </h3>
          <p className="text-sm text-gray-500 max-w-md mx-auto">
            Усі відфільтровані товари мають унікальні, чисті та перевірені зображення.
          </p>
        </div>
      )}
        </div>
      )}

      <AdminPhotoMaintenanceModal
        isOpen={isPhotoMaintenanceOpen}
        onClose={() => setIsPhotoMaintenanceOpen(false)}
        onCompleted={async () => {
          await loadFullCatalog(true);
          if (onBatchUpdated) {
            await onBatchUpdated();
          }
          setAnalysisToast('Дублікати фото-масивів очищено та оновлено з Firestore.');
        }}
      />
    </div>
  );
};
