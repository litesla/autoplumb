import React, { useState, useRef, useEffect } from 'react';
import { motion } from 'motion/react';
import {
  Camera,
  Upload,
  Link as LinkIcon,
  Sparkles,
  X,
  Check,
  Search,
  Trash2,
  ExternalLink,
  RefreshCw,
  AlertCircle,
  Loader2,
  Star,
  Globe,
} from 'lucide-react';
import { Product } from '../lib/utils';
import { supabase, invalidateProductsCache } from '../lib/supabaseClient';
import { getAdminAuthHeaders } from '../lib/firebase';
import { getCuratedFallback, getSanitizedProductImage } from '../services/productImageService';
import {
  uploadProcessedProductImage,
  importWebImageToStorage,
  WebPhotoCandidate,
  splitProductImageUrls,
  formatDeduplicatedImageString,
  classifyImageSource,
} from '../services/photoStorageService';
import { PhotoProblemFlagButton } from './PhotoProblemFlagButton';
import { clearPhotoProblemFlagFromSpecsObj } from '../services/photoProblemFlagService';

interface QuickPhotoModalProps {
  product: Product | null;
  onClose: () => void;
  onSuccess: (updatedProduct: Product) => void;
}

// Clean studio catalog presets hosted in /public/images/
const QUICK_PRESETS: Record<string, { label: string; url: string }[]> = {
  auto: [
    { label: 'Акумулятор 60Ah', url: '/images/car_battery_clean.jpg' },
    { label: 'Тяга МТЗ посилена', url: '/images/tractor_hitch_clean.jpg' },
    { label: 'Гальмівні колодки', url: '/images/disc_brake_pads_clean.jpg' },
    { label: 'Гальмівні накладки', url: '/images/brake_linings_clean.jpg' },
    { label: 'Барабанні колодки', url: '/images/brake_shoes_clean.jpg' },
    { label: 'Диск зчеплення', url: '/images/clutch_disc_clean.jpg' },
    { label: 'Шайби та гровери', url: '/images/washers_clean.jpg' },
    { label: 'Болти та кріплення', url: '/images/auto_bolts_clean.jpg' },
    { label: 'Фільтр масляний', url: '/images/oil_filter_clean.jpg' },
    { label: 'Фільтр повітряний', url: '/images/air_filter_clean.jpg' },
    { label: 'Фільтр паливний', url: '/images/fuel_filter_clean.jpg' },
    { label: 'Котушка запалювання', url: '/images/ignition_coil_clean.jpg' },
    { label: 'Стартер авто', url: '/images/starter_clean.jpg' },
    { label: 'Генератор авто', url: '/images/alternator_clean.jpg' },
    { label: 'Амортизатор / стійка', url: '/images/shock_strut_clean.jpg' },
    { label: 'Патрубок пічки (підвод)', url: '/images/heater_hose_inlet_clean.jpg' },
    { label: 'Патрубок пічки (відвідний)', url: '/images/heater_hose_outlet_clean.jpg' },
    { label: 'Комплект патрубків радіатора', url: '/images/radiator_hose_kit_clean.jpg' },
    { label: 'Патрубок сапуна', url: '/images/breather_hose_clean.jpg' },
    { label: 'Силіконовий патрубок', url: '/images/silicone_coolant_hose_clean.jpg' },
    { label: 'Повітряний патрубок / гофра', url: '/images/air_intake_hose_clean.jpg' },
    { label: 'Фара головного світла', url: '/images/headlight_clean.jpg' },
    { label: 'Прокладка ГБЦ / двигуна', url: '/images/engine_gasket_clean.jpg' },
    { label: 'Сальник / манжета', url: '/images/oil_seal_clean.jpg' },
    { label: 'Щітки склоочисника', url: '/images/wiper_blades_clean.jpg' },
    { label: 'Пружина підвіски', url: '/images/coil_spring_clean.jpg' },
    { label: 'Термостат двигуна', url: '/images/thermostat_clean.jpg' },
  ],
  plumbing: [
    { label: 'Змішувач кухні', url: '/images/plumbing_faucet_clean.jpg' },
    { label: 'Труби ППР та фітинги', url: '/images/plumbing_pipes_clean.jpg' },
    { label: 'Радіатор опалення', url: '/images/heating_radiator_clean.jpg' },
    { label: 'Кран кульовий / запірний', url: '/images/plumbing_valve_clean.jpg' },
    { label: 'Арматура бачка', url: '/images/toilet_valve_clean.jpg' },
    { label: 'Сифон та злив', url: '/images/plumbing_siphon_clean.jpg' },
    { label: 'Душова система', url: '/images/plumbing_shower_clean.jpg' },
    { label: 'Насос дренажний', url: '/images/submersible_pump_clean.jpg' },
    { label: 'Насос свердловинний', url: '/images/plumbing_pump_clean.jpg' },
  ],
};

export const QuickPhotoModal: React.FC<QuickPhotoModalProps> = ({ product, onClose, onSuccess }) => {
  const [activeTab, setActiveTab] = useState<'camera' | 'web' | 'url' | 'presets'>('camera');
  const [currentImageStr, setCurrentImageStr] = useState<string>('');
  const [urlInput, setUrlInput] = useState<string>('');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [uploadStage, setUploadStage] = useState<'compressing' | 'uploading' | 'optimizing' | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<boolean>(false);
  const [webSearchQuery, setWebSearchQuery] = useState<string>('');
  const [webCandidates, setWebCandidates] = useState<WebPhotoCandidate[]>([]);
  const [isSearchingWeb, setIsSearchingWeb] = useState<boolean>(false);
  const [importingWebUrl, setImportingWebUrl] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const previewImgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    if (!product) return;
    const rawFromDb = ((product as any).raw_image_url ?? product.image_url ?? '').trim();
    setCurrentImageStr(formatDeduplicatedImageString(rawFromDb));
    setUrlInput('');
    setUploadNotice(null);
    setErrorMessage(null);
    setSuccessToast(null);
    setPreviewError(false);
    setIsSaving(false);
    setWebSearchQuery(product.name || '');
    setWebCandidates([]);
    setImportingWebUrl(null);
  }, [product?.id]);

  const handleSearchWebPhotos = async (overrideQuery?: string) => {
    if (!product) return;
    const q = (overrideQuery ?? webSearchQuery ?? product.name ?? '').trim();
    if (!q) return;
    setIsSearchingWeb(true);
    setErrorMessage(null);
    try {
      const authHeaders = await getAdminAuthHeaders();
      const resp = await fetch('/api/ai/photos/find-web', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          query: overrideQuery !== undefined ? q : undefined,
          name: product.name,
          article: product.article,
          brand: product.brand,
          category: product.category,
          type: product.type,
          limit: 8,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data?.error || `Помилка пошуку (${resp.status})`);
      }
      setWebCandidates(Array.isArray(data.candidates) ? data.candidates : []);
      if (!data.candidates || data.candidates.length === 0) {
        setErrorMessage('За цим запитом не знайдено чистих фото без водяних знаків. Спробуйте спростити назву.');
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Не вдалося виконати пошук фото в мережі.');
    } finally {
      setIsSearchingWeb(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'web' && product && webCandidates.length === 0 && !isSearchingWeb) {
      handleSearchWebPhotos();
    }
  }, [activeTab, product?.id]);

  const handleImportWebCandidate = async (candidate: WebPhotoCandidate) => {
    if (!product || isUploading || importingWebUrl) return;
    setImportingWebUrl(candidate.url);
    setErrorMessage(null);
    setUploadNotice(null);
    try {
      const authHeaders = await getAdminAuthHeaders();
      const uploaded = await importWebImageToStorage(
        candidate.url,
        product.id,
        authHeaders,
        (stage) => setUploadStage(stage),
        { thumbUrl: candidate.thumbUrl }
      );
      setCurrentImageStr(uploaded.url);
      setPreviewError(false);
      setUploadNotice(
        uploaded.source === 'firebase-storage'
          ? `Унікальне фото збережено в Storage (${Math.round(uploaded.bytes / 1024)} КБ)`
          : `Унікальне фото оптимізовано (${Math.round(uploaded.bytes / 1024)} КБ)`
      );
    } catch (err: any) {
      setErrorMessage(err?.message || 'Не вдалося завантажити це фото. Оберіть інший варіант.');
    } finally {
      setUploadStage(null);
      setImportingWebUrl(null);
    }
  };

  const imagesList = splitProductImageUrls(currentImageStr);
  const mainImage = imagesList[0] || '';
  const fallbackImage = product
    ? getCuratedFallback(product.name, product.type, product.category, product.id)
    : '';
  const previewSrc = mainImage || fallbackImage;

  useEffect(() => {
    if (!previewSrc) {
      setIsPreviewLoading(false);
      setPreviewError(false);
      return;
    }
    setPreviewError(false);
    const alreadyComplete = Boolean(previewImgRef.current?.complete && previewImgRef.current.naturalWidth > 0);
    setIsPreviewLoading(!previewSrc.startsWith('data:') && !alreadyComplete);
  }, [previewSrc]);

  if (!product) return null;

  const isUploading = uploadStage !== null;
  const imageSource = mainImage ? classifyImageSource(mainImage) : 'none';

  const handleFileSelected = async (
    e: React.ChangeEvent<HTMLInputElement>,
    mode: 'replace' | 'add' = 'replace'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMessage(null);
    setUploadNotice(null);
    setUploadStage('compressing');
    try {
      const result = await uploadProcessedProductImage(file, product.id, (stage) => {
        setUploadStage(stage);
      });
      if (mode === 'replace') {
        const rest = imagesList.slice(1);
        setCurrentImageStr(formatDeduplicatedImageString([result.url, ...rest]));
      } else {
        setCurrentImageStr(formatDeduplicatedImageString([...imagesList, result.url]));
      }
      setUploadNotice(
        result.source === 'firebase-storage'
          ? `Завантажено у Firebase Storage (${Math.round(result.bytes / 1024)} КБ)`
          : `Стиснено до Web JPEG (${Math.round(result.bytes / 1024)} КБ)`
      );
    } catch (err: any) {
      console.error('Failed to process image:', err);
      setErrorMessage(err?.message || 'Не вдалося обробити зображення.');
    } finally {
      setUploadStage(null);
    }
  };

  const handleApplyUrl = () => {
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    setErrorMessage(null);
    const updated = formatDeduplicatedImageString([trimmed, ...imagesList.filter((u) => u !== trimmed)]);
    setCurrentImageStr(updated);
    setUrlInput('');
  };

  const handleApplyCuratedFallback = () => {
    setErrorMessage(null);
    const fallback = getCuratedFallback(product.name, product.type, product.category, product.id);
    if (fallback) {
      setCurrentImageStr(formatDeduplicatedImageString([fallback, ...imagesList]));
    }
  };

  const handleSelectPreset = (presetUrl: string) => {
    setErrorMessage(null);
    setCurrentImageStr(formatDeduplicatedImageString([presetUrl, ...imagesList]));
  };

  const handleSetPrimary = (idx: number) => {
    if (idx <= 0 || idx >= imagesList.length) return;
    const target = imagesList[idx];
    const reordered = [target, ...imagesList.filter((_, i) => i !== idx)];
    setCurrentImageStr(formatDeduplicatedImageString(reordered));
  };

  const handleRemoveImage = (indexToRemove: number) => {
    const updated = imagesList.filter((_, idx) => idx !== indexToRemove);
    setCurrentImageStr(formatDeduplicatedImageString(updated));
  };

  const handleSave = async () => {
    if (isSaving || isUploading) return;
    setIsSaving(true);
    setErrorMessage(null);

    try {
      const cleanValue = formatDeduplicatedImageString(currentImageStr);
      const cleanList = splitProductImageUrls(cleanValue);
      let specsObj: Record<string, any> = {};
      if ((product as any).specs) {
        if (typeof (product as any).specs === 'object') {
          specsObj = { ...(product as any).specs };
        } else if (typeof (product as any).specs === 'string') {
          try {
            const parsed = JSON.parse((product as any).specs);
            specsObj = parsed && typeof parsed === 'object' ? parsed : { raw: (product as any).specs };
          } catch {
            specsObj = { raw: (product as any).specs };
          }
        }
      }
      if (cleanList.length > 0) {
        specsObj.photoApproved = true;
        specsObj.photoManual = true;
        specsObj.photoApprovedAt = new Date().toISOString();
        clearPhotoProblemFlagFromSpecsObj(specsObj);
      }
      const nextSpecs = JSON.stringify(specsObj);
      const numPrice = Number(product.price);
      const safeName = (String(product.name || '').trim() || `Товар ${String(product.id).slice(0, 40)}`).slice(0, 195);
      const safeBrand = typeof product.brand === 'string' ? product.brand.trim().slice(0, 95) : '';
      const safeCategory = typeof product.category === 'string' ? product.category.trim().slice(0, 95) : '';

      const updatePayload: Record<string, any> = {
        image: cleanValue,
        image_url: cleanValue,
        images: cleanList,
        name: safeName,
        price: Number.isFinite(numPrice) && numPrice >= 0 ? numPrice : 0,
        type: product.type === 'plumbing' ? 'plumbing' : 'auto',
        brand: safeBrand,
        category: safeCategory,
        specs: nextSpecs,
      };

      const { error } = await supabase
        .from('products')
        .update(updatePayload)
        .eq('id', product.id);

      if (error) {
        console.error('Error updating image in DB:', error);
        setErrorMessage('Помилка оновлення фото в базі даних: ' + error.message);
        return;
      }

      await import('../lib/supabaseClient').then(({ patchCachedProducts }) =>
        patchCachedProducts([{ id: String(product.id), changes: updatePayload }])
      );

      const updatedProduct: Product = {
        ...product,
        specs: nextSpecs,
        image: getSanitizedProductImage({ ...product, image: cleanValue, image_url: cleanValue }),
        image_url: cleanValue,
        raw_image_url: cleanValue,
      } as Product;

      setSuccessToast('Фото успішно збережено!');
      onSuccess(updatedProduct);

      setTimeout(() => {
        onClose();
      }, 650);
    } catch (err: any) {
      console.error('Save error:', err);
      setErrorMessage(err?.message || 'Не вдалося зберегти фото.');
    } finally {
      setIsSaving(false);
    }
  };

  const relevantPresets = QUICK_PRESETS[product.type === 'plumbing' ? 'plumbing' : 'auto'] || QUICK_PRESETS.auto;
  const uploadStageText =
    uploadStage === 'compressing'
      ? 'Оптимізація розміру...'
      : uploadStage === 'uploading'
      ? 'Завантаження у Firebase Storage...'
      : 'Підготовка Web-формату...';

  return (
    <div className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center p-0 sm:p-4">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={() => {
          if (!isSaving && !isUploading) onClose();
        }}
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
      />

      <motion.div
        initial={{ opacity: 0, y: '100%' }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: '100%' }}
        transition={{ type: 'spring', damping: 25, stiffness: 300 }}
        className="relative w-full max-w-lg bg-white dark:bg-zinc-900 rounded-t-[28px] sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92dvh] z-10"
      >
        {/* Header */}
        <div className="pt-3 pb-2 px-5 border-b border-gray-100 dark:border-zinc-800 shrink-0">
          <div className="w-10 h-1 bg-gray-300 dark:bg-zinc-700 rounded-full mx-auto mb-2 sm:hidden" />
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                <Camera size={18} strokeWidth={2.2} />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-black text-gray-900 dark:text-white">Швидка зміна фото</h3>
                <p className="text-[11px] text-gray-500 dark:text-zinc-400 font-medium line-clamp-1">
                  {product.name}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={isSaving || isUploading}
              onClick={onClose}
              className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-white rounded-xl hover:bg-gray-100 dark:hover:bg-zinc-800 transition-colors disabled:opacity-40"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4">
          {/* Error Banner */}
          {errorMessage && (
            <div className="flex items-start gap-2 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold px-3 py-2.5 rounded-xl">
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span className="flex-1">{errorMessage}</span>
            </div>
          )}

          {/* Live Preview Card */}
          <div className="bg-slate-50 dark:bg-zinc-800/50 rounded-2xl p-3 border border-slate-200/80 dark:border-zinc-800 flex items-center gap-3">
            <div className="w-20 h-20 bg-white dark:bg-zinc-900 rounded-xl overflow-hidden border border-slate-200 dark:border-zinc-700 shrink-0 flex items-center justify-center relative">
              {isUploading ? (
                <div className="flex flex-col items-center justify-center text-blue-600 p-1 text-center">
                  <Loader2 size={20} className="animate-spin" />
                  <span className="text-[9px] font-bold mt-1 leading-tight">{uploadStageText}</span>
                </div>
              ) : previewSrc && !previewError ? (
                <>
                  {isPreviewLoading && (
                    <div className="absolute inset-0 bg-white/80 dark:bg-zinc-900/80 flex items-center justify-center z-10">
                      <Loader2 size={18} className="animate-spin text-blue-600" />
                    </div>
                  )}
                  <img
                    ref={previewImgRef}
                    src={previewSrc}
                    alt={product.name}
                    className="w-full h-full object-contain p-1"
                    referrerPolicy="no-referrer"
                    onLoad={() => setIsPreviewLoading(false)}
                    onError={() => {
                      setIsPreviewLoading(false);
                      setPreviewError(true);
                    }}
                  />
                </>
              ) : (
                <div className="text-rose-400 flex flex-col items-center text-center p-1">
                  <AlertCircle size={18} />
                  <span className="text-[9px] font-bold mt-0.5">
                    {previewError ? 'Бите посилання' : 'Без фото'}
                  </span>
                </div>
              )}
            </div>

            <div className="flex-1 min-w-0 space-y-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span
                  className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${
                    product.type === 'auto'
                      ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/60 dark:text-blue-300'
                      : 'bg-cyan-100 text-cyan-700 dark:bg-cyan-900/60 dark:text-cyan-300'
                  }`}
                >
                  {product.type === 'auto' ? 'Авто / МТЗ' : 'Сантехніка'}
                </span>
                {imageSource === 'storage' && (
                  <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700">
                    Firebase Storage
                  </span>
                )}
                {imageSource === 'local' && (
                  <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700">
                    Студійне сховище
                  </span>
                )}
                {imageSource === 'none' && (
                  <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                    Авто-підбір (порожньо в базі)
                  </span>
                )}
              </div>
              <p className="text-xs font-bold text-gray-900 dark:text-white line-clamp-1">{product.name}</p>
              <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
                <div className="flex items-center gap-2 text-[11px] text-gray-500 dark:text-zinc-400 font-semibold">
                  <span>{product.price} грн</span>
                  {uploadNotice && <span className="text-emerald-600 truncate">• {uploadNotice}</span>}
                </div>
                <PhotoProblemFlagButton
                  product={product}
                  compact
                  onFlagSaved={(_, nextSpecs) => {
                    onSuccess({ ...product, specs: nextSpecs });
                  }}
                  onError={(msg) => setErrorMessage(msg)}
                />
              </div>
            </div>
          </div>

          {/* Thumbnail Gallery (allows removing or setting primary even with 1+ images) */}
          {imagesList.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-bold text-gray-500 dark:text-zinc-400">
                <span>Фото в картці ({imagesList.length}):</span>
                <button
                  type="button"
                  onClick={() => setCurrentImageStr('')}
                  className="text-rose-500 hover:underline text-[10px]"
                >
                  Очистити всі
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {imagesList.map((img, idx) => (
                  <div
                    key={`${img.slice(0, 32)}-${idx}`}
                    className={`relative group w-14 h-14 rounded-lg bg-gray-100 dark:bg-zinc-800 overflow-hidden border shrink-0 ${
                      idx === 0 ? 'border-blue-500 ring-2 ring-blue-500/20' : 'border-gray-200 dark:border-zinc-700'
                    }`}
                  >
                    <img src={img} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() => handleSetPrimary(idx)}
                        className="absolute bottom-0.5 left-0.5 p-1 bg-blue-600/90 text-white rounded text-[9px] hover:bg-blue-700"
                        title="Зробити головним фото"
                      >
                        <Star size={9} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleRemoveImage(idx)}
                      className="absolute top-0.5 right-0.5 p-1 bg-red-600/90 text-white rounded text-[9px] hover:bg-red-700"
                      title="Видалити це фото"
                    >
                      <Trash2 size={9} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Mode Switcher Tabs */}
          <div className="grid grid-cols-4 gap-1 p-1 bg-gray-100 dark:bg-zinc-800 rounded-xl">
            <button
              type="button"
              onClick={() => setActiveTab('camera')}
              className={`py-2 px-1.5 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all ${
                activeTab === 'camera'
                  ? 'bg-white dark:bg-zinc-700 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-500 dark:text-zinc-400 hover:text-gray-900'
              }`}
            >
              <Camera size={13} />
              <span>Файл</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('web')}
              className={`py-2 px-1.5 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all ${
                activeTab === 'web'
                  ? 'bg-white dark:bg-zinc-700 text-blue-700 dark:text-blue-300 shadow-sm'
                  : 'text-gray-500 dark:text-zinc-400 hover:text-gray-900'
              }`}
            >
              <Globe size={13} />
              <span>Пошук</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('url')}
              className={`py-2 px-1.5 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all ${
                activeTab === 'url'
                  ? 'bg-white dark:bg-zinc-700 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-500 dark:text-zinc-400 hover:text-gray-900'
              }`}
            >
              <LinkIcon size={13} />
              <span>URL</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('presets')}
              className={`py-2 px-1.5 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all ${
                activeTab === 'presets'
                  ? 'bg-white dark:bg-zinc-700 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-500 dark:text-zinc-400 hover:text-gray-900'
              }`}
            >
              <Sparkles size={13} />
              <span>Студія</span>
            </button>
          </div>

          {/* TAB: Real Web Photo Search (Imports unique photo directly into Firebase Storage) */}
          {activeTab === 'web' && (
            <div className="space-y-3">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={webSearchQuery}
                  onChange={(e) => setWebSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSearchWebPhotos(webSearchQuery);
                    }
                  }}
                  placeholder="Назва деталі або артикул..."
                  className="flex-1 px-3 py-2 bg-gray-50 dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500 text-gray-900 dark:text-white"
                />
                <button
                  type="button"
                  disabled={isSearchingWeb}
                  onClick={() => handleSearchWebPhotos(webSearchQuery)}
                  className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  {isSearchingWeb ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
                  <span>Знайти</span>
                </button>
              </div>

              {isSearchingWeb ? (
                <div className="py-8 flex flex-col items-center justify-center text-gray-500 gap-2">
                  <Loader2 size={22} className="animate-spin text-blue-600" />
                  <span className="text-xs font-semibold">Шукаємо унікальні фото деталі без водяних знаків...</span>
                </div>
              ) : webCandidates.length > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 max-h-56 overflow-y-auto pr-1">
                  {webCandidates.map((cand) => {
                    const isImportingThis = importingWebUrl === cand.url;
                    return (
                      <button
                        key={cand.url}
                        type="button"
                        disabled={Boolean(importingWebUrl) || isUploading}
                        onClick={() => handleImportWebCandidate(cand)}
                        className="group relative flex flex-col rounded-xl border border-gray-200 dark:border-zinc-700 hover:border-blue-500 overflow-hidden bg-white dark:bg-zinc-800 text-left transition-all active:scale-95 disabled:opacity-60 cursor-pointer"
                        title={`Завантажити унікальне фото з ${cand.domain}`}
                      >
                        <div className="aspect-square w-full bg-gray-50 dark:bg-zinc-900 flex items-center justify-center overflow-hidden relative">
                          <img
                            src={cand.thumbUrl}
                            alt={cand.title}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-contain p-1 group-hover:scale-105 transition-transform"
                          />
                          {isImportingThis && (
                            <div className="absolute inset-0 bg-blue-600/75 flex items-center justify-center text-white">
                              <Loader2 size={18} className="animate-spin" />
                            </div>
                          )}
                        </div>
                        <span className="px-1.5 py-1 text-[9px] font-bold text-gray-500 dark:text-zinc-400 truncate w-full bg-gray-50/80 dark:bg-zinc-900/60">
                          {cand.domain}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-gray-500 text-center py-4">
                  Натисніть «Знайти», щоб підібрати реальні унікальні фото для цієї деталі.
                </p>
              )}
            </div>
          )}

          {/* TAB 1: Camera / File */}
          {activeTab === 'camera' && (
            <div className="space-y-2.5">
              <label
                className={`flex items-center justify-center gap-2.5 w-full py-3.5 px-4 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white rounded-xl font-black text-xs sm:text-sm shadow-md shadow-blue-600/20 active:scale-[0.98] transition-all cursor-pointer ${
                  isUploading ? 'opacity-60 pointer-events-none' : ''
                }`}
              >
                <Camera size={18} strokeWidth={2.2} />
                <span>{isUploading ? uploadStageText : 'Зняти на камеру смартфона'}</span>
                <input
                  ref={cameraInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={isUploading}
                  onChange={(e) => handleFileSelected(e, 'replace')}
                  className="hidden"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label
                  className={`flex items-center justify-center gap-2 w-full py-3 px-3 bg-white dark:bg-zinc-800 border-2 border-dashed border-gray-200 dark:border-zinc-700 hover:border-blue-500 text-gray-700 dark:text-zinc-200 rounded-xl font-bold text-xs active:scale-[0.98] transition-all cursor-pointer ${
                    isUploading ? 'opacity-60 pointer-events-none' : ''
                  }`}
                >
                  <Upload size={15} />
                  <span>Замінити з файлу</span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    disabled={isUploading}
                    onChange={(e) => handleFileSelected(e, 'replace')}
                    className="hidden"
                  />
                </label>

                <label
                  className={`flex items-center justify-center gap-2 w-full py-3 px-3 bg-white dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 hover:border-emerald-500 text-gray-700 dark:text-zinc-200 rounded-xl font-bold text-xs active:scale-[0.98] transition-all cursor-pointer ${
                    isUploading ? 'opacity-60 pointer-events-none' : ''
                  }`}
                >
                  <Upload size={15} className="text-emerald-600" />
                  <span>Додати в галерею</span>
                  <input
                    type="file"
                    accept="image/*"
                    disabled={isUploading}
                    onChange={(e) => handleFileSelected(e, 'add')}
                    className="hidden"
                  />
                </label>
              </div>

              <a
                href={`https://www.google.com/search?tbm=isch&q=${encodeURIComponent(`${product.name} ${product.article || ''}`.trim())}`}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-center gap-1.5 w-full py-2.5 px-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 rounded-xl font-bold text-xs hover:bg-amber-100 transition-colors"
              >
                <Search size={14} />
                <span>Знайти якісне фото в Google Картинках</span>
                <ExternalLink size={12} className="opacity-70" />
              </a>
            </div>
          )}

          {/* TAB 2: Direct URL */}
          {activeTab === 'url' && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-700 dark:text-zinc-300">
                  Пряме посилання на зображення (URL або /images/...):
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="https://example.com/image.jpg"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    className="flex-1 px-3 py-2.5 bg-gray-50 dark:bg-zinc-800 border border-gray-200 dark:border-zinc-700 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500 text-gray-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={handleApplyUrl}
                    disabled={!urlInput.trim()}
                    className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white rounded-xl text-xs font-bold shrink-0 transition-colors"
                  >
                    Застосувати
                  </button>
                </div>
              </div>

              {typeof navigator !== 'undefined' && navigator.clipboard && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const text = await navigator.clipboard.readText();
                      if (text && (text.startsWith('http') || text.startsWith('data:') || text.startsWith('/'))) {
                        setUrlInput(text);
                      }
                    } catch {}
                  }}
                  className="text-[11px] text-blue-600 dark:text-blue-400 font-bold hover:underline inline-flex items-center gap-1"
                >
                  <LinkIcon size={12} />
                  <span>Вставити з буфера обміну</span>
                </button>
              )}
            </div>
          )}

          {/* TAB 3: Studio Storage Presets */}
          {activeTab === 'presets' && (
            <div className="space-y-3">
              <button
                type="button"
                onClick={handleApplyCuratedFallback}
                className="w-full py-2.5 px-3 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 rounded-xl font-bold text-xs flex items-center justify-center gap-2 hover:bg-indigo-100 transition-colors"
              >
                <Sparkles size={14} className="text-amber-500" />
                <span>Автоматично підібрати студійне фото</span>
              </button>

              <div className="text-[11px] font-bold text-gray-500 dark:text-zinc-400 uppercase tracking-wider">
                Зображення зі сховища ({relevantPresets.length}):
              </div>

              <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto pr-1">
                {relevantPresets.map((preset) => (
                  <button
                    key={preset.url}
                    type="button"
                    onClick={() => handleSelectPreset(preset.url)}
                    className="flex items-center gap-2 p-1.5 rounded-xl border border-gray-200 dark:border-zinc-800 hover:border-blue-500 dark:hover:border-blue-400 bg-white dark:bg-zinc-800 text-left transition-all active:scale-95"
                  >
                    <img
                      src={preset.url}
                      className="w-10 h-10 object-contain rounded-lg bg-gray-50 dark:bg-zinc-900 shrink-0"
                      referrerPolicy="no-referrer"
                    />
                    <span className="text-[11px] font-bold text-gray-800 dark:text-zinc-200 line-clamp-2 leading-tight">
                      {preset.label}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 bg-gray-50 dark:bg-zinc-800/80 border-t border-gray-100 dark:border-zinc-800 shrink-0 flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={isSaving || isUploading}
            onClick={onClose}
            className="px-4 py-3 text-xs font-bold text-gray-500 hover:text-gray-900 dark:hover:text-white transition-colors disabled:opacity-40"
          >
            Скасувати
          </button>

          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving || isUploading}
            className="flex-1 flex items-center justify-center gap-2 py-3 px-5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-xl font-black text-xs sm:text-sm shadow-md shadow-blue-600/20 active:scale-95 transition-all cursor-pointer"
          >
            {isSaving ? (
              <>
                <RefreshCw size={16} className="animate-spin" />
                <span>Збереження в базу...</span>
              </>
            ) : successToast ? (
              <>
                <Check size={16} />
                <span>{successToast}</span>
              </>
            ) : (
              <>
                <Check size={16} />
                <span>Зберегти зміни</span>
              </>
            )}
          </button>
        </div>
      </motion.div>
    </div>
  );
};
