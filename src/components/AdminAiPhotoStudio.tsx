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
} from 'lucide-react';
import { motion } from 'motion/react';
import { doc, writeBatch, updateDoc, serverTimestamp } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { db, auth, signInWithGoogle } from '../lib/firebase';
import { supabase, invalidateProductsCache } from '../lib/supabaseClient';
import {
  auditProductPhoto,
  ProductPhotoAuditResult,
} from '../services/aiPhotoAudit';
import { Product } from '../lib/utils';

interface AdminAiPhotoStudioProps {
  products: Product[];
  onProductUpdated: (updatedProduct: Product) => void;
  onBatchUpdated?: () => void;
  preselectedIds?: (string | number)[];
  onClearPreselected?: () => void;
}

const FIRESTORE_ADMIN_EMAILS = ['vajopyrto@gmail.com', 'pusistije@gmail.com'];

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

async function compressImageFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Не вдалося прочитати файл'));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error('Файл не є коректним зображенням'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        const maxDim = 800;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(e.target?.result || ''));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.78));
      };
      img.src = String(e.target?.result || '');
    };
    reader.readAsDataURL(file);
  });
}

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
  const [selectedFilter, setSelectedFilter] = useState<'selected' | 'all_issues' | 'duplicate' | 'watermark' | 'offtopic' | 'missing' | 'good'>(
    () => (preselectedIds && preselectedIds.length > 0 ? 'selected' : 'all_issues')
  );
  const [searchTerm, setSearchTerm] = useState('');
  const stopBatchRef = useRef(false);
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [aiAnalysisResults, setAiAnalysisResults] = useState<Record<string, any>>({});
  const [aiErrorByProduct, setAiErrorByProduct] = useState<Record<string, string>>({});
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
  const [visibleLimit, setVisibleLimit] = useState(40);
  const [brokenImages, setBrokenImages] = useState<Set<string>>(new Set());
  const [firebaseAdminEmail, setFirebaseAdminEmail] = useState<string | null>(
    () => auth.currentUser?.email || null
  );
  const [isSigningInGoogle, setIsSigningInGoogle] = useState(false);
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
    });
    return () => unsub();
  }, []);

  const hasFirestoreWriteAuth = Boolean(
    firebaseAdminEmail && FIRESTORE_ADMIN_EMAILS.includes(firebaseAdminEmail.toLowerCase())
  );

  // Load full product catalog with real raw DB image URLs (uses IndexedDB/memory cache so it is fast)
  const loadFullCatalog = useCallback(async (forceInvalidate = false) => {
    setIsLoadingFullCatalog(true);
    try {
      if (forceInvalidate) {
        await invalidateProductsCache();
      }
      const { data, error } = await supabase.from('products').select('*');
      if (error) throw error;
      if (Array.isArray(data) && data.length > 0) {
        setFullCatalogProducts(
          data.map((item: any) => ({
            ...item,
            raw_image_url: item.image_url ?? item.image ?? '',
            type: item.type || 'auto',
          })) as Product[]
        );
      }
    } catch (err: any) {
      console.error('Failed to load full catalog for AI Photo Audit:', err);
      setAnalysisError('Не вдалося завантажити повний каталог: ' + (err?.message || 'Помилка мережі'));
    } finally {
      setIsLoadingFullCatalog(false);
    }
  }, []);

  useEffect(() => {
    loadFullCatalog(false);
  }, [loadFullCatalog]);

  const effectiveProducts = fullCatalogProducts && fullCatalogProducts.length > 0 ? fullCatalogProducts : products;

  // Switch to 'selected' tab automatically when user enters Studio via "Аналіз фото (N)"
  useEffect(() => {
    if (preselectedSet.size > 0) {
      setSelectedFilter('selected');
      setSelectedProductIds(Array.from(preselectedSet));
    } else if (selectedFilter === 'selected') {
      setSelectedFilter('all_issues');
    }
  }, [preselectedSet]);

  // Reset visible pagination on filter or search change
  useEffect(() => {
    setVisibleLimit(40);
  }, [selectedFilter, searchTerm]);

  // Calculate frequency of each real DB image URL across all products to detect duplicates
  const urlFrequencyMap = useMemo(() => {
    const map = new Map<string, number>();
    effectiveProducts.forEach((p: any) => {
      const url = (p.raw_image_url ?? p.image_url ?? p.image ?? '').trim();
      if (url) {
        map.set(url, (map.get(url) || 0) + 1);
      }
    });
    return map;
  }, [effectiveProducts]);

  // Run audit on all products using raw DB URLs
  const auditedProducts = useMemo(() => {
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
        approvedSet
      );
    });
  }, [effectiveProducts, urlFrequencyMap, approvedSet]);

  // Counts by category
  const stats = useMemo(() => {
    let duplicate = 0;
    let watermark = 0;
    let offtopic = 0;
    let missing = 0;
    let good = 0;

    auditedProducts.forEach((item) => {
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
      duplicate,
      watermark,
      offtopic,
      missing,
      good,
    };
  }, [auditedProducts]);

  // Filtered view
  const filteredProducts = useMemo(() => {
    return auditedProducts.filter((item) => {
      if (selectedFilter === 'selected') {
        if (!preselectedSet.has(item.id)) return false;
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
  }, [auditedProducts, selectedFilter, searchTerm, preselectedSet]);

  const handleConnectGoogleAdmin = async (): Promise<boolean> => {
    setIsSigningInGoogle(true);
    setAnalysisError(null);
    try {
      await signInWithGoogle();
      const email = auth.currentUser?.email || null;
      setFirebaseAdminEmail(email);
      if (!email || !FIRESTORE_ADMIN_EMAILS.includes(email.toLowerCase())) {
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

  // Build a Firestore-rule-compliant update payload for a product
  const buildSafePhotoUpdatePayload = (
    prod: any,
    item: { id: string; imageUrl: string; markApproved?: boolean },
    nowIso: string
  ) => {
    const payload: Record<string, any> = {
      image: item.imageUrl,
      image_url: item.imageUrl,
      updated_at: serverTimestamp(),
    };

    let specsJson: string | undefined;
    if (item.markApproved !== false) {
      const specsObj = parseSpecsObject(prod?.specs);
      specsObj.photoApproved = true;
      specsObj.photoApprovedAt = nowIso;
      specsJson = JSON.stringify(specsObj);
      payload.specs = specsJson;
    }

    if (prod) {
      if (typeof prod.name !== 'string' || prod.name.trim().length === 0) {
        payload.name = `Товар ${String(item.id).slice(0, 40)}`;
      } else if (prod.name.length >= 200) {
        payload.name = prod.name.slice(0, 195);
      }

      const numPrice = Number(prod.price);
      if (typeof prod.price !== 'number' || Number.isNaN(numPrice) || numPrice < 0) {
        payload.price = !Number.isNaN(numPrice) && numPrice >= 0 ? numPrice : 0;
      }

      if (prod.type !== 'auto' && prod.type !== 'plumbing') {
        payload.type = 'auto';
      }

      if ('brand' in prod && (typeof prod.brand !== 'string' || prod.brand.length >= 100)) {
        payload.brand = String(prod.brand ?? '').slice(0, 95);
      }

      if ('category' in prod && (typeof prod.category !== 'string' || prod.category.length >= 100)) {
        payload.category = String(prod.category ?? '').slice(0, 95);
      }
    }

    return { payload, specsJson };
  };

  // Core authenticated Firestore writer (updates safely in batches, isolates bad docs, supports stop & quota recovery)
  const persistPhotoUpdatesToFirestore = async (
    updates: Array<{ id: string; imageUrl: string; markApproved?: boolean }>
  ): Promise<{ savedCount: number; stopped: boolean; skippedCount: number }> => {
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
    effectiveProducts.forEach((p: any) => productById.set(String(p.id), p));

    const BATCH_LIMIT = 100;
    let savedCount = 0;
    let skippedCount = 0;
    let stopped = false;
    let fatalError: string | null = null;
    const nowIso = new Date().toISOString();
    const committedMap = new Map<string, { imageUrl: string; specsJson?: string }>();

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
          committedMap.set(entry.id, { imageUrl: entry.imageUrl, specsJson: entry.specsJson });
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
            committedMap.set(entry.id, { imageUrl: entry.imageUrl, specsJson: entry.specsJson });
            savedCount++;
          } catch (singleErr: any) {
            const singleMsg = String(singleErr?.code || singleErr?.message || '').toLowerCase();
            if (singleMsg.includes('resource-exhausted') || singleMsg.includes('quota')) {
              fatalError = `Досягнуто ліміту записів Firestore (Quota). Встигли зберегти ${savedCount} з ${updates.length} товарів.`;
              break;
            }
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
                image: patch.imageUrl,
                image_url: patch.imageUrl,
                raw_image_url: patch.imageUrl,
                ...(patch.specsJson ? { specs: patch.specsJson } : {}),
              };
            })
          : prev
      );

      const nextApproved = new Set(approvedSet);
      committedMap.forEach((patch, id) => {
        nextApproved.add(id);
        const targetProd = products.find((p) => String(p.id) === id);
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

      await invalidateProductsCache();
      if (onBatchUpdated && committedMap.size > 5) {
        await onBatchUpdated();
      }
    }

    if (fatalError) {
      throw new Error(fatalError);
    }

    if (savedCount === 0 && skippedCount > 0) {
      throw new Error('Не вдалося оновити вибрані товари в Firestore. Перевірте авторизацію адміна.');
    }

    return { savedCount, stopped, skippedCount };
  };

  // Save approved status to localStorage and Firestore
  const handleApprovePhoto = async (id: string, currentUrl: string) => {
    setAnalysisError(null);
    try {
      await persistPhotoUpdatesToFirestore([{ id, imageUrl: currentUrl, markApproved: true }]);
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
      const res = await fetch('/api/ai/photos/analyze-item', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
      await persistPhotoUpdatesToFirestore([{ id, imageUrl: trimmed, markApproved: true }]);
      setAnalysisToast('Нове фото збережено в Firestore!');
      setTimeout(() => setAnalysisToast(null), 4000);
    } catch (e: any) {
      console.error('Failed to apply image:', e);
      setAnalysisError(e?.message || 'Не вдалося зберегти нове фото в Firestore.');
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
      const updates: Array<{ id: string; imageUrl: string }> = [];

      for (const id of selectedProductIds) {
        const item = auditedProducts.find((p) => p.id === id);
        if (item && item.suggestedImageUrl) {
          updates.push({ id: item.id, imageUrl: item.suggestedImageUrl });
        }
      }

      if (updates.length > 0) {
        const { savedCount, stopped } = await persistPhotoUpdatesToFirestore(updates);
        setAnalysisToast(
          stopped
            ? `Зупинено: встигли оновити ${savedCount} вибраних товарів у Firestore.`
            : `Оновлено ${savedCount} вибраних товарів у базі даних Firestore!`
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

  // Handler for "Авто-виправлення всіх" button
  const handleAutoFixAllPhotos = async () => {
    setIsAutoFixingAll(true);
    setBatchProgress(0);
    setBatchStatusText('Пошук проблемних фото у каталозі...');
    setAnalysisToast(null);
    setAnalysisError(null);

    try {
      const issuesToFix = auditedProducts.filter(
        (item) => item.issue.type !== 'good' && item.suggestedImageUrl
      );

      if (issuesToFix.length === 0) {
        setAnalysisToast('Каталог вже в ідеальному стані, всі фото чисті та відповідають товарам!');
        return;
      }

      const updates = issuesToFix.map((item) => ({
        id: item.id,
        imageUrl: item.suggestedImageUrl!,
        markApproved: true,
      }));

      const { savedCount, stopped, skippedCount } = await persistPhotoUpdatesToFirestore(updates);
      const skipNote = skippedCount > 0 ? ` (${skippedCount} пропущено)` : '';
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

      {/* Studio Banner */}
      <div className="bg-gradient-to-r from-blue-900 via-indigo-900 to-purple-900 text-white p-6 sm:p-8 rounded-3xl shadow-xl relative overflow-hidden">
        <div className="absolute -right-10 -bottom-10 opacity-15 pointer-events-none">
          <Wand2 size={240} />
        </div>
        <div className="relative z-10 space-y-4">
          <div className="max-w-3xl space-y-3">
            <div className="inline-flex items-center gap-2 bg-white/10 backdrop-blur-md px-3 py-1 rounded-full text-xs font-black uppercase tracking-wider text-blue-200">
              <Sparkles size={14} className="text-amber-400 animate-pulse" />
              <span>AI Автоматизація та Аудит Зображень</span>
              {isLoadingFullCatalog && <span className="text-[10px] opacity-80">(оновлення каталогу...)</span>}
            </div>
            <h2 className="text-2xl sm:text-3xl font-black tracking-tight">
              Очищення та Покращення Фотографій Товарів
            </h2>
            <p className="text-sm sm:text-base text-blue-100 font-medium leading-relaxed">
              Система перевіряє всі {stats.total.toLocaleString('uk-UA')} товарів: виявляє дублі, водяні знаки
              (prom.ua, olx тощо), фото цілих авто замість запчастин та картки без фото. Кнопка
              «AI Аналіз» виконує візуальну перевірку через Gemini Vision.
            </p>
          </div>

          {/* Action buttons inside the banner */}
          <div className="pt-2 flex flex-wrap items-center gap-3">
            <button
              onClick={handleRunFullAnalysis}
              disabled={isAnalyzingCatalog || isAutoFixingAll}
              className="inline-flex items-center gap-2.5 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 active:scale-95 text-white font-extrabold px-6 py-3 rounded-2xl shadow-lg hover:shadow-orange-500/30 transition-all cursor-pointer text-sm sm:text-base disabled:opacity-60 disabled:cursor-not-allowed group"
            >
              <RefreshCw
                size={18}
                className={isAnalyzingCatalog ? 'animate-spin' : 'group-hover:rotate-180 transition-transform duration-500'}
              />
              <span>{isAnalyzingCatalog ? 'Оновлення та аналіз...' : 'Аналіз каталогу'}</span>
            </button>

            <button
              onClick={handleAutoFixAllPhotos}
              disabled={isAutoFixingAll || isAnalyzingCatalog || isApplyingBatch}
              className="inline-flex items-center gap-2 bg-white/15 hover:bg-white/25 active:scale-95 text-white font-bold px-5 py-3 rounded-2xl backdrop-blur-md border border-white/20 transition-all cursor-pointer text-sm sm:text-base disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <Wand2 size={18} className={isAutoFixingAll ? 'animate-spin text-amber-300' : 'text-amber-300'} />
              <span>
                {isAutoFixingAll
                  ? `Виправляємо (${batchProgress}%)...`
                  : `Авто-виправлення всіх (${stats.allIssues})`}
              </span>
            </button>

            {(isAutoFixingAll || isApplyingBatch) && (
              <button
                onClick={() => {
                  stopBatchRef.current = true;
                  setBatchStatusText('Зупинка після поточного пакету...');
                }}
                className="inline-flex items-center gap-2 bg-rose-600 hover:bg-rose-700 text-white font-bold px-4 py-3 rounded-2xl shadow-lg transition-all cursor-pointer text-sm"
              >
                <StopCircle size={17} />
                <span>Зупинити</span>
              </button>
            )}

            {analysisToast && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="inline-flex items-center gap-2 bg-emerald-500/25 border border-emerald-400/40 text-emerald-100 text-xs sm:text-sm font-semibold px-4 py-2.5 rounded-xl backdrop-blur-md shadow-md"
              >
                <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
                <span>{analysisToast}</span>
              </motion.div>
            )}
          </div>

          {(isAutoFixingAll || isApplyingBatch) && batchStatusText && (
            <div className="max-w-md space-y-1.5 pt-1">
              <div className="flex justify-between text-xs font-bold text-blue-100">
                <span>{batchStatusText}</span>
                <span>{batchProgress}%</span>
              </div>
              <div className="w-full h-2 bg-white/15 rounded-full overflow-hidden">
                <div
                  className="h-full bg-amber-400 transition-all duration-300"
                  style={{ width: `${Math.max(4, batchProgress)}%` }}
                />
              </div>
            </div>
          )}

          {analysisError && (
            <div className="flex items-start gap-2 bg-rose-500/25 border border-rose-300/40 text-rose-100 text-xs sm:text-sm font-semibold px-4 py-3 rounded-xl">
              <AlertCircle size={16} className="text-rose-300 shrink-0 mt-0.5" />
              <span>{analysisError}</span>
            </div>
          )}
        </div>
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
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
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
          onClick={() => setSelectedFilter('duplicate')}
          className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
            selectedFilter === 'duplicate'
              ? 'bg-orange-500/10 border-orange-500 shadow-md ring-2 ring-orange-500/20'
              : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 hover:border-orange-300'
          }`}
        >
          <div className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center justify-between">
            <span>Повторювані</span>
            <Copy size={14} className="text-orange-500" />
          </div>
          <div className="text-2xl font-black text-orange-600 mt-1">{stats.duplicate}</div>
          <div className="text-[10px] text-gray-400 font-semibold mt-0.5">Зовнішні дублікати</div>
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
              <button
                onClick={handleBatchFixSelected}
                disabled={isApplyingBatch || isAutoFixingAll}
                className="px-4 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white rounded-xl text-xs font-black flex items-center gap-2 shadow-md shadow-blue-600/20 active:scale-95 transition-all cursor-pointer disabled:opacity-50"
              >
                <Wand2 size={14} className={isApplyingBatch ? 'animate-spin' : ''} />
                <span>
                  {isApplyingBatch
                    ? `Оновлення (${batchProgress}%)...`
                    : `Замінити вибрані (${selectedProductIds.length}) на чисті фото`}
                </span>
              </button>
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
      </div>

      {/* Products Grid / Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filteredProducts.slice(0, visibleLimit).map((item) => {
          const isSelected = selectedProductIds.includes(item.id);
          const aiResult = aiAnalysisResults[item.id];
          const aiError = aiErrorByProduct[item.id];
          const isCurrentAnalyzing = analyzingId === item.id;
          const isBroken = brokenImages.has(item.id);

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
                  {item.currentImageUrl && !isBroken ? (
                    <img
                      src={item.currentImageUrl}
                      alt={item.name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                      onError={() => {
                        setBrokenImages((prev) => new Set(prev).add(item.id));
                      }}
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center text-gray-400 p-2 text-center">
                      <ImageIcon size={24} />
                      <span className="text-[9px] font-bold mt-1">
                        {isBroken ? 'Посилання бите' : 'Немає фото'}
                      </span>
                    </div>
                  )}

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
                    {item.issue.type === 'good' && (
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

                  {/* Action Buttons Row */}
                  <div className="pt-2 flex flex-wrap items-center gap-2">
                    {/* Google Images clean link */}
                    <a
                      href={aiResult?.googleSearchUrl || item.googleSearchUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="px-2.5 py-1.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer"
                      title="Відкрити Google Картинки з фільтром на прозорий / білий фон"
                    >
                      <ExternalLink size={12} className="text-blue-500" />
                      <span>Знайти в Google</span>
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
                        <span>Встановити чисте фото</span>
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

                    {/* Manual URL input toggle */}
                    <button
                      onClick={() => {
                        setEditingImageProductId(editingImageProductId === item.id ? null : item.id);
                        setCustomImageUrlInput('');
                      }}
                      className="text-[11px] text-blue-600 hover:text-blue-700 font-bold px-2 py-1 hover:underline cursor-pointer"
                    >
                      Вставити URL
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
                          className="px-2.5 py-1.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 font-bold rounded-lg text-xs inline-flex items-center gap-1 cursor-pointer shrink-0"
                          title="Завантажити фото з телефону або комп'ютера"
                        >
                          <Upload size={12} />
                          <span>Файл</span>
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              if (!file) return;
                              try {
                                const dataUrl = await compressImageFileToDataUrl(file);
                                await handleApplyNewPhoto(item.id, dataUrl);
                                setEditingImageProductId(null);
                              } catch (err: any) {
                                setAnalysisError(err?.message || 'Помилка завантаження файлу');
                              }
                            }}
                          />
                        </label>
                        <button
                          onClick={() => {
                            if (customImageUrlInput) {
                              handleApplyNewPhoto(item.id, customImageUrlInput);
                              setEditingImageProductId(null);
                            }
                          }}
                          disabled={!customImageUrlInput}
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
  );
};
