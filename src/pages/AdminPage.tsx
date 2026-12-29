import React, { useState, useEffect, useRef } from 'react';
import { LayoutDashboard, Package, ShoppingBag, Settings, Plus, Trash2, Edit, Upload, AlertTriangle, X, Download, CheckSquare, Square, ChevronRight, BookOpen, Sparkles, RotateCw, Wand2, ShieldAlert, ShieldCheck, Bell, Menu, MessageSquare, Camera, Loader2, Star, AlertCircle, Image as ImageIcon, GitMerge, Lock, MapPin } from 'lucide-react';
import { Product, Order } from '../lib/utils';
import { BlogPost } from './BlogPage';
import { AdminChatTab } from '../components/AdminChatTab';
import { AdminAiPhotoStudio } from '../components/AdminAiPhotoStudio';
import { AdminPhotoMaintenanceModal } from '../components/AdminPhotoMaintenanceModal';
import { QuickPhotoModal } from '../components/QuickPhotoModal';
import { PhotoProblemFlagButton } from '../components/PhotoProblemFlagButton';
import { AdminFirebaseMigrationPanel } from '../components/AdminFirebaseMigrationPanel';
import { BrandLogo } from '../components/BrandLogo';
import { isAdminEmail, formatAdminEmailsLabel } from '../config/adminConfig';
import * as XLSX from 'xlsx';
import { motion, AnimatePresence } from 'motion/react';
import { useAuth } from '../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, AreaChart, Area } from 'recharts';
import { supabase, invalidateProductsCache, patchCachedProducts } from '../lib/supabaseClient';
import { auth, db, firebaseConfig, getFirestoreConsoleUrl, signInWithGoogle, testConnection, getAdminAuthHeaders } from '../lib/firebase';
import { collection, getDocs, writeBatch, doc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { getColumnMapping, ColumnMapping, detectTypeColumnFromSamples } from '../services/geminiService';
import { getSanitizedProductImage, getCuratedFallback, pickLeastUsedCuratedFallback, isWatermarkedOrBadPhoto } from '../services/productImageService';
import { auditProductPhoto } from '../services/aiPhotoAudit';
import {
  PHOTO_PROBLEM_OPTIONS,
  PhotoProblemReason,
  getProductPhotoProblemFlag,
} from '../services/photoProblemFlagService';
import { extractDocumentPhotoArray } from '../services/photoMaintenanceService';
import {
  uploadProcessedProductImage,
  splitProductImageUrls,
  formatDeduplicatedImageString,
  classifyImageSource,
  normalizeImageUrl,
} from '../services/photoStorageService';
import {
  ProductInternalData,
  loadAllProductInternals,
  saveProductInternal,
  saveProductInternalsBatch,
  deleteProductInternalsBatch,
  wipeAllProductInternals,
  sanitizePurchasePrice,
  sanitizeWarehouseLocation,
} from '../services/productInternalService';

export function cleanProductNameAndType(name: string, defaultType: string = 'auto') {
  let cleanName = name.trim();
  let finalType = defaultType;

  // 1. Plumbing Pattern: "Сантехніка — ", "Сантехніка - ", "Сантехніка—", etc.
  const prefixRegex = /^сантехніка\s*([-—–:·•/|\\~]+)?\s*/i;
  
  if (prefixRegex.test(cleanName)) {
    cleanName = cleanName.replace(prefixRegex, '').trim();
    finalType = 'plumbing';
  }

  // 2. Tractor / Spare parts Pattern:
  // e.g. "Запчастина для трактора МТЗ ЮМЗ: ", "Запчастини до тракторів", "МТЗ/ЮМЗ —", "МТЗ-ЮМЗ -", etc.
  const tractorPrefixRegex = /^(?:запчастини?\s+(?:до|для)\s+трактор(?:ів|а)(?:\s+(?:мтз|юмз))?(?:\s+(?:мтз|юмз))?|мтз\s*[\/\\-—–:·•]+\s*юмз|мтз\s+юмз|юмз|мтз)\s*([-—–:·•/|\\~]+)?\s*/i;
  
  if (tractorPrefixRegex.test(cleanName)) {
    cleanName = cleanName.replace(tractorPrefixRegex, '').trim();
  } else {
    // Fallback prefix matching for more general cases ("Запчастини для тракторів:", "Запчастина до трактора:")
    const fallbackTractorRegex = /^запчастини?\s+(?:до|для)\s+трактор(?:ів|а)(?:\s*мтз)?(?:\s*юмз)?[:\s]*/i;
    if (fallbackTractorRegex.test(cleanName)) {
      cleanName = cleanName.replace(fallbackTractorRegex, '').trim();
    }
  }

  // Capitalize first letter of cleanName
  if (cleanName) {
    cleanName = cleanName.charAt(0).toUpperCase() + cleanName.slice(1);
  }

  return { cleanName, finalType };
}

export function processAndConvertImageUrls(value: string): string {
  if (!value) return '';
  return formatDeduplicatedImageString(value);
}

export function getFirstImage(value?: string | null): string {
  if (!value) return '';
  return splitProductImageUrls(value)[0] || '';
}

export function splitImages(value?: string | null): string[] {
  return splitProductImageUrls(value);
}

export function scoreHeaderRow(row: any[]): number {
  if (!row || !Array.isArray(row)) return 0;

  const nonEmptyCells = row
    .map((cell) => (cell !== undefined && cell !== null ? String(cell).trim() : ''))
    .filter((s) => s.length > 0);
  if (nonEmptyCells.length < 2) return 0;

  // Reject prose note rows (e.g., long instructions in a single cell)
  const avgLen = nonEmptyCells.reduce((acc, s) => acc + s.length, 0) / nonEmptyCells.length;
  if (avgLen > 45) return 0;

  let score = 0;
  let matchedName = false;
  let matchedPrice = false;
  let matchedPurchase = false;
  let matchedStock = false;
  let matchedLocation = false;

  for (const rawCell of nonEmptyCells) {
    const c = rawCell.toLowerCase();
    if (c.length > 55) continue;

    if (!matchedName && !/стан\s*назв|статус\s*назв|збіг/i.test(c) && (/seo[- ]?назв|назва|товар|наименование|^name$|^title$/i.test(c))) {
      score += 12;
      matchedName = true;
    } else if (!matchedPrice && !/закуп|собіварт|себестоим/i.test(c) && (/^продаж[аи]?$|ціна\s*продаж|роздріб|ціна|цена|price|вартість/i.test(c))) {
      score += 12;
      matchedPrice = true;
    } else if (!matchedPurchase && (/закуп|собіварт|себестоим|вхідн|purchase|cost\s*price/i.test(c))) {
      score += 8;
      matchedPurchase = true;
    } else if (!matchedStock && (/залиш|остат|кільк|наявн|stock|qty/i.test(c))) {
      score += 8;
      matchedStock = true;
    } else if (!matchedLocation && !/на\s*сайт/i.test(c) && (/^місце$|^место$|місце\s*(на\s*склад|зберіг)|полиц|стелаж|комірк|warehouse|location/i.test(c))) {
      score += 8;
      matchedLocation = true;
    } else if (/розділ|напрям|відділ|секц|авто.*сантех|^тип$|тип\s*товар|категор|підкатегор|category|група/i.test(c)) {
      score += 4;
    } else if (/опис|description/i.test(c)) {
      score += 3;
    } else if (/бренд|brand|виробник|країна/i.test(c)) {
      score += 3;
    } else if (/артикул|article|sku|код/i.test(c)) {
      score += 3;
    }
  }

  return score + nonEmptyCells.length * 0.1;
}

export function findHeaderRowIndex(rawData: any[][]): number {
  let bestIndex = 0;
  let maxScore = 0;

  for (let i = 0; i < Math.min(rawData.length, 35); i++) {
    const score = scoreHeaderRow(rawData[i]);
    if (score > maxScore) {
      maxScore = score;
      bestIndex = i;
    }
  }

  return bestIndex;
}

export function extractBestSheetRows(workbook: XLSX.WorkBook): {
  sheetName: string;
  headers: string[];
  rows: Record<string, any>[];
  headerRowIndex: number;
} {
  let bestResult = {
    sheetName: workbook.SheetNames[0] || '',
    headers: [] as string[],
    rows: [] as Record<string, any>[],
    headerRowIndex: 0,
    score: -1,
  };

  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    if (!ws) continue;
    const rawData = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }) as any[][];
    if (!rawData || rawData.length === 0) continue;

    const headerRowIndex = findHeaderRowIndex(rawData);
    const headerScore = scoreHeaderRow(rawData[headerRowIndex] || []);
    const headerCells = rawData[headerRowIndex] || [];

    const colEntries: Array<{ colIdx: number; key: string }> = [];
    const seenCounts = new Map<string, number>();

    headerCells.forEach((cell, colIdx) => {
      const base = cell !== undefined && cell !== null ? String(cell).trim() : '';
      if (!base) return;
      const count = seenCounts.get(base) || 0;
      seenCounts.set(base, count + 1);
      colEntries.push({ colIdx, key: count === 0 ? base : `${base}_${count + 1}` });
    });

    const rows: Record<string, any>[] = [];
    for (let r = headerRowIndex + 1; r < rawData.length; r++) {
      const rawRow = rawData[r];
      if (!rawRow || !Array.isArray(rawRow)) continue;
      const obj: Record<string, any> = {};
      let hasAnyValue = false;
      for (const { colIdx, key } of colEntries) {
        const val = rawRow[colIdx];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          hasAnyValue = true;
        }
        obj[key] = val ?? '';
      }
      if (hasAnyValue) rows.push(obj);
    }

    const totalScore = headerScore * 10 + (rows.length > 0 ? 5 : 0);
    if (totalScore > bestResult.score) {
      bestResult = {
        sheetName,
        headers: colEntries.map((e) => e.key),
        rows,
        headerRowIndex,
        score: totalScore,
      };
    }
  }

  return {
    sheetName: bestResult.sheetName,
    headers: bestResult.headers,
    rows: bestResult.rows,
    headerRowIndex: bestResult.headerRowIndex,
  };
}

export function parseStockValue(val: unknown): number {
  if (val === undefined || val === null) return 1;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return 0;
    return Math.max(0, Math.floor(val));
  }
  const str = String(val).trim();
  if (!str) return 1;
  const normalized = str.replace(/\s+/g, '').replace(',', '.');
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    const match = normalized.match(/-?\d+(?:\.\d+)?/);
    if (!match) return 0;
    return Math.max(0, Math.floor(Number(match[0])));
  }
  return Math.max(0, Math.floor(parsed));
}

export function inferProductTypeFromText(
  name: string,
  explicitType?: unknown,
  category?: unknown
): 'auto' | 'plumbing' {
  const typeStr = String(explicitType || '').trim().toLowerCase();
  if (typeStr) {
    if (typeStr.includes('сантех') || typeStr.includes('plumb') || typeStr.includes('водопост') || typeStr.includes('каналіз')) {
      return 'plumbing';
    }
    if (typeStr.includes('авто') || typeStr.includes('auto') || typeStr.includes('запчастин')) {
      return 'auto';
    }
  }

  const catStr = String(category || '').trim().toLowerCase();
  if (catStr.includes('сантех') || catStr.includes('каналіз') || catStr.includes('водопровід') || catStr.includes('змішувач') || catStr.includes('сифон') || catStr.includes('мийк')) {
    return 'plumbing';
  }
  if (catStr.includes('авто') || catStr.includes('двигун') || catStr.includes('гальмівн') || catStr.includes('підвіск') || catStr.includes('ходова') || catStr.includes('трактор')) {
    return 'auto';
  }

  const lower = String(name || '').toLowerCase();

  // Strong automotive signals checked first (prevents e.g. "гальмівна трубка" from matching "труб")
  const autoRegex =
    /гальмівн|тормозн|запалюван|коробк[аи]\s*передач|двигун|підшипник|амортизат|сальник|карбюрат|радіатор|автомобільн|трактор|бензонасос|маслонасос|ваз\b|заз\b|таврія|славута|ланос|lanos|geely|камаз|газ-|зіл\b|мтз|юмз|daewoo|chevrolet|renault|opel|volkswagen|ford|toyota|hyundai|kia|skoda|bmw|mercedes|audi|nissan|honda|mazda|mitsubishi|жигул|москвич|уаз|волга|сенс|sens|nexia|лачет/i;
  if (autoRegex.test(lower)) {
    return 'auto';
  }

  // Plumbing / water / sewage / sink / pump signals
  const plumbingRegex =
    /сантехн|каналізац|кухонн\w*\s+мийк|мийк[аиуі]|умивальн|раковин|унітаз|змішувач|сифон|зливн|водопровід|поліпропілен|металопласт|\bппр\b|фітинг|муфта|трійник|коліно\s+\d|кран\s+(?:кульов|водопровід|для\s+води)|душов|лійк[аи]|підводк[аи]\s+для\s+води|бойлер|рушникосуш|шнек\s+насос|глибинн\w*\s+насос|свердловин|труба\s+\d+\s*мм/i;
  if (plumbingRegex.test(lower)) {
    return 'plumbing';
  }

  return 'auto';
}

const UploaderThumb: React.FC<{
  url: string;
  index: number;
  onRemove: () => void;
  onSetPrimary?: () => void;
}> = ({ url, index, onRemove, onSetPrimary }) => {
  const thumbImgRef = useRef<HTMLImageElement>(null);
  const [isLoading, setIsLoading] = useState(Boolean(url && !url.startsWith('data:')));
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
    const alreadyLoaded = Boolean(thumbImgRef.current?.complete && thumbImgRef.current.naturalWidth > 0);
    setIsLoading(Boolean(url && !url.startsWith('data:') && !alreadyLoaded));
  }, [url]);

  return (
    <div
      className={`relative aspect-square rounded-xl bg-white dark:bg-zinc-900 border overflow-hidden group ${
        index === 0 ? 'border-blue-500 ring-2 ring-blue-500/20' : 'border-gray-200 dark:border-zinc-800'
      }`}
    >
      {isLoading && (
        <div className="absolute inset-0 flex items-center justify-center bg-gray-100/80 dark:bg-zinc-900/80 z-[1]">
          <Loader2 size={14} className="animate-spin text-blue-500" />
        </div>
      )}
      {hasError ? (
        <div className="w-full h-full flex flex-col items-center justify-center text-rose-400 p-1 text-center">
          <AlertCircle size={14} />
          <span className="text-[8px] font-bold leading-tight mt-0.5">Бите фото</span>
        </div>
      ) : (
        <img
          ref={thumbImgRef}
          src={url}
          alt={`Uploaded preview ${index + 1}`}
          className="w-full h-full object-cover"
          referrerPolicy="no-referrer"
          onLoad={() => setIsLoading(false)}
          onError={() => {
            setIsLoading(false);
            setHasError(true);
          }}
        />
      )}

      {/* Badge representing position */}
      <div className="absolute bottom-1 left-1.5 bg-black/65 text-[9px] text-white px-1.5 py-0.5 rounded-full font-black">
        #{index + 1}
      </div>

      {/* Promote to primary (#1) */}
      {index > 0 && onSetPrimary && (
        <button
          type="button"
          onClick={onSetPrimary}
          className="absolute top-1 left-1 bg-blue-600 hover:bg-blue-700 text-white p-1 rounded-lg active:scale-90 transition-all cursor-pointer shadow-md"
          title="Зробити головним фото"
        >
          <Star size={11} />
        </button>
      )}

      {/* Individual quick remove button */}
      <button
        type="button"
        onClick={onRemove}
        className="absolute top-1 right-1 bg-red-600 hover:bg-red-700 text-white p-1 rounded-lg active:scale-90 transition-all cursor-pointer shadow-md"
        title="Видалити це фото"
      >
        <X size={12} />
      </button>
    </div>
  );
};

interface MultiImageUploaderProps {
  imagesString: string;
  onChange: (newVal: string) => void;
  productId?: string | number;
  label?: string;
}

const MultiImageUploader: React.FC<MultiImageUploaderProps> = ({
  imagesString,
  onChange,
  productId,
  label,
}) => {
  const [uploadStage, setUploadStage] = useState<'compressing' | 'uploading' | 'optimizing' | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);

  const images = splitImages(imagesString);
  const isUploading = uploadStage !== null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    const pFiles = Array.from(e.target.files);
    e.target.value = '';

    setUploadError(null);
    setUploadStatus(null);
    setUploadStage('compressing');
    try {
      const convertedList: string[] = [];
      let storageCount = 0;
      for (const file of pFiles) {
        const res = await uploadProcessedProductImage(file, productId, (stage) => {
          setUploadStage(stage);
        });
        convertedList.push(res.url);
        if (res.source === 'firebase-storage') storageCount++;
      }

      const updatedString = formatDeduplicatedImageString([...images, ...convertedList]);
      onChange(updatedString);
      setUploadStatus(
        storageCount > 0
          ? `Завантажено у Firebase Storage (${storageCount} файл${storageCount > 1 ? 'и' : ''})`
          : `Оптимізовано для швидкого показу (${convertedList.length} фото)`
      );
    } catch (err: any) {
      console.error('File conversion/upload error:', err);
      setUploadError(err?.message || 'Помилка обробки або завантаження файлу.');
    } finally {
      setUploadStage(null);
    }
  };

  const handleRemoveImage = (indexToRemove: number) => {
    const updated = images.filter((_, idx) => idx !== indexToRemove);
    onChange(formatDeduplicatedImageString(updated));
  };

  const handleSetPrimary = (idx: number) => {
    if (idx <= 0 || idx >= images.length) return;
    const target = images[idx];
    const reordered = [target, ...images.filter((_, i) => i !== idx)];
    onChange(formatDeduplicatedImageString(reordered));
  };

  const stageLabel =
    uploadStage === 'compressing'
      ? 'Оптимізація фото...'
      : uploadStage === 'uploading'
      ? 'Завантаження у Firebase Storage...'
      : 'Підготовка Web-формату...';

  return (
    <div className="space-y-3 font-sans">
      {label && <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">{label}</label>}

      {uploadError && (
        <div className="flex items-start gap-2 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold px-3 py-2 rounded-xl">
          <AlertCircle size={14} className="shrink-0 mt-0.5" />
          <span>{uploadError}</span>
        </div>
      )}

      {uploadStatus && !uploadError && (
        <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 px-3 py-1.5 rounded-xl">
          {uploadStatus}
        </div>
      )}

      {/* Upload trigger zone */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
        <label
          className={`flex-1 flex flex-col items-center justify-center border-2 border-dashed border-gray-200 dark:border-gray-700 hover:border-blue-500 dark:hover:border-blue-400 bg-gray-50/50 dark:bg-zinc-800/40 rounded-2xl p-4 sm:p-5 text-center cursor-pointer transition-all hover:bg-white dark:hover:bg-zinc-800 active:scale-[0.98] ${
            isUploading ? 'opacity-65 pointer-events-none' : ''
          }`}
        >
          <input
            type="file"
            accept="image/*"
            multiple
            disabled={isUploading}
            onChange={handleFileChange}
            className="hidden"
          />
          <div className="space-y-1">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 mb-2">
              {isUploading ? <Loader2 size={20} className="animate-spin" /> : <Upload size={20} />}
            </div>
            <p className="text-xs sm:text-sm font-black text-gray-800 dark:text-zinc-200">
              {isUploading ? stageLabel : 'Додати фото з телефону / камери'}
            </p>
            <p className="text-[10px] text-gray-400 dark:text-zinc-500 font-bold uppercase tracking-wider">
              Авто-стиснення, видалення дублів та хмарне сховище
            </p>
          </div>
        </label>
      </div>

      {/* Grid of existing/preview images */}
      {images.length > 0 && (
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2 sm:gap-3 p-3 bg-gray-50 dark:bg-zinc-950/60 rounded-2xl border border-gray-100 dark:border-zinc-800/80">
          {images.map((url, idx) => (
            <UploaderThumb
              key={`${url.slice(0, 28)}-${idx}`}
              url={url}
              index={idx}
              onRemove={() => handleRemoveImage(idx)}
              onSetPrimary={idx > 0 ? () => handleSetPrimary(idx) : undefined}
            />
          ))}
        </div>
      )}

      {/* Manual text input */}
      <div className="space-y-1">
        <details className="text-gray-400 text-[10px]">
          <summary className="cursor-pointer font-bold select-none hover:text-gray-600 dark:hover:text-gray-200 transition-colors">
            Розширене керування або вставити посилання вручну
          </summary>
          <div className="mt-2 space-y-1">
            <textarea
              value={imagesString}
              onChange={(e) => onChange(e.target.value)}
              onBlur={(e) => onChange(formatDeduplicatedImageString(e.target.value))}
              className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono text-[9px] text-gray-500 h-16 resize-none leading-relaxed"
              placeholder="https://img1.jpg, /images/example.jpg ..."
            />
          </div>
        </details>
      </div>
    </div>
  );
};

interface ProductImagePreviewProps {
  product: {
    id?: string | number;
    name?: string;
    category?: string;
    type?: string;
    image?: string;
  };
  onAssignAutoFallback?: (fallbackUrl: string) => void;
}

const ProductImagePreview: React.FC<ProductImagePreviewProps> = ({ product, onAssignAutoFallback }) => {
  const images = splitImages(product.image);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    setActiveIndex(0);
  }, [product.id, images.length]);

  const safeIdx = activeIndex < images.length ? activeIndex : 0;
  const activeCustomUrl = images[safeIdx] || '';
  const fallbackUrl = getCuratedFallback(product.name || '', product.type || 'auto', product.category || '', product.id || '');
  const displayUrl = activeCustomUrl || fallbackUrl;
  const isUsingAutoFallback = !activeCustomUrl;
  const sourceType = activeCustomUrl ? classifyImageSource(activeCustomUrl) : 'none';

  const previewImgRef = useRef<HTMLImageElement>(null);
  const [isLoading, setIsLoading] = useState(Boolean(displayUrl && !displayUrl.startsWith('data:')));
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
    const alreadyLoaded = Boolean(previewImgRef.current?.complete && previewImgRef.current.naturalWidth > 0);
    setIsLoading(Boolean(displayUrl && !displayUrl.startsWith('data:') && !alreadyLoaded));
  }, [displayUrl]);

  const sourceBadge =
    sourceType === 'storage'
      ? { label: 'Firebase Storage', cls: 'bg-emerald-100 text-emerald-700' }
      : sourceType === 'local'
      ? { label: 'Студійне сховище', cls: 'bg-indigo-100 text-indigo-700' }
      : sourceType === 'inline'
      ? { label: 'Стиснене Web-фото', cls: 'bg-blue-100 text-blue-700' }
      : sourceType === 'external'
      ? { label: 'Зовнішній URL', cls: 'bg-slate-100 text-slate-700' }
      : { label: 'Авто-підбір (порожньо в базі)', cls: 'bg-amber-100 text-amber-800' };

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-inner border border-gray-200 dark:border-gray-700 p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className={`px-2 py-0.5 rounded-md text-[10px] font-black ${sourceBadge.cls}`}>
          {sourceBadge.label}
        </span>
        {isUsingAutoFallback && onAssignAutoFallback && fallbackUrl && (
          <button
            type="button"
            onClick={() => onAssignAutoFallback(fallbackUrl)}
            className="text-[10px] font-bold text-blue-600 hover:underline cursor-pointer"
          >
            Закріпити в картці
          </button>
        )}
      </div>

      <div className="relative aspect-square bg-gray-50 dark:bg-gray-950 rounded-xl overflow-hidden flex items-center justify-center border border-gray-100 dark:border-gray-800">
        {isLoading && (
          <div className="absolute inset-0 bg-white/80 dark:bg-gray-950/80 flex flex-col items-center justify-center z-10 text-blue-600">
            <Loader2 size={24} className="animate-spin" />
            <span className="text-[10px] font-bold mt-1">Завантаження фото...</span>
          </div>
        )}
        {displayUrl && !hasError ? (
          <img
            ref={previewImgRef}
            src={displayUrl}
            alt={product.name || 'Preview'}
            className="w-full h-full object-contain"
            referrerPolicy="no-referrer"
            onLoad={() => setIsLoading(false)}
            onError={() => {
              setIsLoading(false);
              setHasError(true);
            }}
          />
        ) : (
          <div className="text-center py-8 px-4 space-y-1.5 text-rose-500">
            <AlertCircle size={28} className="mx-auto opacity-80" />
            <p className="text-xs font-bold">
              {hasError ? 'Не вдалося завантажити фото за посиланням' : 'Немає зображення'}
            </p>
          </div>
        )}
      </div>

      {images.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {images.map((url, i) => (
            <button
              key={`${url.slice(0, 24)}-${i}`}
              type="button"
              onClick={() => setActiveIndex(i)}
              className={`w-10 h-10 rounded-lg bg-gray-100 overflow-hidden border flex-shrink-0 transition-all cursor-pointer ${
                i === safeIdx ? 'border-blue-600 ring-2 ring-blue-500/30' : 'border-gray-200 opacity-75 hover:opacity-100'
              }`}
            >
              <img src={url} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export const AdminPage: React.FC = () => {
  const { isAdmin, loading } = useAuth();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<'dashboard' | 'products' | 'orders' | 'content' | 'settings' | 'blog' | 'diagnostics' | 'chat' | 'ai_photos'>('dashboard');
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [showDbOps, setShowDbOps] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [totalProductsCount, setTotalProductsCount] = useState(0);
  const [productSearch, setProductSearch] = useState('');
  const [photoProblemFilter, setPhotoProblemFilter] = useState<'all' | 'any_flagged' | PhotoProblemReason>('all');
  const [debouncedProductSearch, setDebouncedProductSearch] = useState('');

  const handleProductPhotoFlagSaved = (productId: string, nextSpecs: string) => {
    setProducts((prev) =>
      prev.map((item) => (String(item.id) === productId ? { ...item, specs: nextSpecs } : item))
    );
    setEditingProduct((prev) =>
      prev && String(prev.id) === productId ? { ...prev, specs: nextSpecs } : prev
    );
    setQuickPhotoProduct((prev) =>
      prev && String(prev.id) === productId ? { ...prev, specs: nextSpecs } : prev
    );
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedProductSearch(productSearch);
    }, 400);
    return () => clearTimeout(timer);
  }, [productSearch]);

  const [visibleProductsCount, setVisibleProductsCount] = useState(50);
  const [orders, setOrders] = useState<Order[]>([]);
  const [blogPosts, setBlogPosts] = useState<BlogPost[]>([]);
  const [isAddingProduct, setIsAddingProduct] = useState(false);
  const [isAddingPost, setIsAddingPost] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [quickPhotoProduct, setQuickPhotoProduct] = useState<Product | null>(null);
  const [editingPost, setEditingPost] = useState<BlogPost | null>(null);
  const [productToDelete, setProductToDelete] = useState<Product | null>(null);
  const [isConfirmingDeleteAll, setIsConfirmingDeleteAll] = useState(false);
  const [isConfirmingRegularImport, setIsConfirmingRegularImport] = useState(false);
  const [postToDelete, setPostToDelete] = useState<BlogPost | null>(null);
  const [selectedProducts, setSelectedProducts] = useState<(string | number)[]>([]);
  const [heroContent, setHeroContent] = useState<any>(null);
  const [isSyncingUTR, setIsSyncingUTR] = useState(false);
  const [newOrderNotification, setNewOrderNotification] = useState<any>(null);
  const [isRealtimeEnabled, setIsRealtimeEnabled] = useState(true);
  const [isFixingPlumbing, setIsFixingPlumbing] = useState(false);
  const [isFixingTractor, setIsFixingTractor] = useState(false);
  const [isAutoFillingPhotos, setIsAutoFillingPhotos] = useState(false);
  const [isSavingProduct, setIsSavingProduct] = useState(false);
  const [productSaveError, setProductSaveError] = useState<string | null>(null);
  const [dedupeModalOpen, setDedupeModalOpen] = useState(false);
  const [photoMaintenanceOpen, setPhotoMaintenanceOpen] = useState(false);
  const [dedupeScanning, setDedupeScanning] = useState(false);
  const [dedupeDeleting, setDedupeDeleting] = useState(false);
  const [dedupeProgress, setDedupeProgress] = useState(0);
  const [dedupeError, setDedupeError] = useState<string | null>(null);
  const [dedupeMode, setDedupeMode] = useState<'smart' | 'name' | 'article' | 'strict'>('smart');
  const [dedupeRawDocs, setDedupeRawDocs] = useState<Array<{
    id: string;
    name: string;
    cleanName: string;
    article: string;
    type: string;
    price: number;
    score: number;
    createdAtMs: number;
    dateLabel: string;
  }>>([]);
  const [dedupeReport, setDedupeReport] = useState<{
    totalScanned: number;
    autoCount: number;
    plumbingCount: number;
    dateBatches: Array<{ date: string; count: number }>;
    uniqueCount: number;
    duplicateCount: number;
    duplicateIds: string[];
    sampleNames: string[];
  } | null>(null);

  const openEditProduct = (p: Product) => {
    setProductSaveError(null);
    const rawFromDb = ((p as any).raw_image_url ?? p.image_url ?? '').trim();
    const internal = productInternals[String(p.id)];
    setEditingInternal({
      purchase_price: internal?.purchase_price !== null && internal?.purchase_price !== undefined ? String(internal.purchase_price) : '',
      warehouse_location: internal?.warehouse_location || '',
    });
    setEditingProduct({
      ...p,
      image: rawFromDb,
    });
  };

  const handleAutoFillAllPhotos = async () => {
    setIsAutoFillingPhotos(true);
    try {
      const fbEmail = auth.currentUser?.email?.toLowerCase() || '';
      if (!auth.currentUser || !auth.currentUser.emailVerified || !isAdminEmail(fbEmail)) {
        await signInWithGoogle();
        const nextEmail = auth.currentUser?.email?.toLowerCase() || '';
        if (!auth.currentUser?.emailVerified || !isAdminEmail(nextEmail)) {
          alert(`Для запису фото у Firestore увійдіть через Google-акаунт адміністратора (${formatAdminEmailsLabel()}).`);
          return;
        }
      }

      await invalidateProductsCache();
      const { data: fullCatalog, error: loadErr } = await supabase.from('products').select('*');
      const catalogItems: any[] = Array.isArray(fullCatalog) && fullCatalog.length > 0 && !loadErr ? fullCatalog : products;

      let approvedSet = new Set<string>();
      try {
        const saved = localStorage.getItem('autoplumb_approved_photos');
        if (saved) approvedSet = new Set(JSON.parse(saved));
      } catch {}

      const urlFrequencyMap = new Map<string, number>();
      catalogItems.forEach((p) => {
        const raw = ((p as any).raw_image_url ?? p.image_url ?? p.image ?? '').trim();
        const firstToken = splitProductImageUrls(raw)[0] || raw;
        const normalized = normalizeImageUrl(firstToken);
        if (normalized) {
          urlFrequencyMap.set(normalized, (urlFrequencyMap.get(normalized) || 0) + 1);
        }
      });

      const suggestionRotationMap = new Map(urlFrequencyMap);
      const targetItems: Array<{ product: any; forceReplace: boolean; targetUrl?: string }> = [];

      for (const p of catalogItems) {
        const rawUrl = ((p as any).raw_image_url ?? p.image_url ?? p.image ?? '').trim();
        const audit = auditProductPhoto(
          {
            id: String(p.id),
            name: p.name || '',
            category: p.category || '',
            brand: p.brand || '',
            article: p.article || '',
            type: p.type === 'plumbing' ? 'plumbing' : 'auto',
            image_url: rawUrl,
            specs: p.specs,
          },
          urlFrequencyMap,
          approvedSet,
          suggestionRotationMap
        );
        const arrayAnalysis = extractDocumentPhotoArray(p);

        if (audit.issue.type !== 'good') {
          targetItems.push({ product: p, forceReplace: true });
        } else if (arrayAnalysis.hasInternalDuplicates) {
          targetItems.push({
            product: p,
            forceReplace: false,
            targetUrl: arrayAnalysis.canonicalString || audit.currentImageUrl,
          });
        }
      }

      if (targetItems.length === 0) {
        alert('Усі ' + catalogItems.length + ' товарів у каталозі вже мають чисті та актуальні фотографії!');
        return;
      }

      const usageMap = new Map<string, number>(urlFrequencyMap);
      for (const { product: p, forceReplace } of targetItems) {
        if (!forceReplace) continue;
        const raw = ((p as any).raw_image_url ?? p.image_url ?? p.image ?? '').trim();
        const firstToken = splitProductImageUrls(raw)[0] || raw;
        const normalized = normalizeImageUrl(firstToken);
        if (normalized) {
          usageMap.set(normalized, Math.max(0, (usageMap.get(normalized) || 0) - 1));
        }
      }

      const nowIso = new Date().toISOString();
      const cachePatches = new Map<string, Record<string, any>>();
      let successCount = 0;
      let skippedCount = 0;
      let quotaStopped = false;
      const BATCH_LIMIT = 100;

      for (let i = 0; i < targetItems.length; i += BATCH_LIMIT) {
        if (quotaStopped) break;
        const chunk = targetItems.slice(i, i + BATCH_LIMIT);
        const batch = writeBatch(db);
        const pending: Array<{ id: string; payload: Record<string, any> }> = [];

        for (const item of chunk) {
          const p = item.product;
          const clean = item.forceReplace
            ? pickLeastUsedCuratedFallback(p.name, p.type, p.category, p.id, usageMap)
            : (item.targetUrl || pickLeastUsedCuratedFallback(p.name, p.type, p.category, p.id, usageMap));
          const cleanArray = splitProductImageUrls(clean);
          const cleanJoined = formatDeduplicatedImageString(cleanArray);

          const numPrice = Number(p.price);
          const safeName = (typeof p.name === 'string' && p.name.trim() ? p.name.trim() : `Товар ${String(p.id).slice(0, 40)}`).slice(0, 195);
          let parsedSpecs: Record<string, any> = {};
          if (p.specs && typeof p.specs === 'object') {
            parsedSpecs = { ...p.specs };
          } else if (typeof p.specs === 'string' && p.specs.trim()) {
            try {
              const obj = JSON.parse(p.specs);
              parsedSpecs = obj && typeof obj === 'object' ? obj : { raw: p.specs };
            } catch {
              parsedSpecs = { raw: p.specs };
            }
          }
          const payload: Record<string, any> = {
            image: cleanJoined,
            image_url: cleanJoined,
            images: cleanArray,
            name: safeName,
            price: Number.isFinite(numPrice) && numPrice >= 0 ? numPrice : 0,
            type: p.type === 'plumbing' ? 'plumbing' : 'auto',
            brand: typeof p.brand === 'string' ? p.brand.trim().slice(0, 95) : '',
            category: typeof p.category === 'string' ? p.category.trim().slice(0, 95) : '',
            specs: JSON.stringify({
              ...parsedSpecs,
              photoApproved: true,
              photoApprovedAt: nowIso,
            }),
            updated_at: serverTimestamp(),
          };
          batch.update(doc(db, 'products', String(p.id)), payload);
          pending.push({ id: String(p.id), payload });
        }

        try {
          await batch.commit();
          pending.forEach(({ id, payload }) => {
            cachePatches.set(id, { ...payload, updated_at: nowIso });
          });
          successCount += pending.length;
        } catch (batchErr: any) {
          const batchErrStr = String(batchErr?.code || batchErr?.message || '').toLowerCase();
          if (batchErrStr.includes('resource-exhausted') || batchErrStr.includes('quota')) {
            quotaStopped = true;
            break;
          }
          for (const entry of pending) {
            try {
              await updateDoc(doc(db, 'products', entry.id), entry.payload);
              cachePatches.set(entry.id, { ...entry.payload, updated_at: nowIso });
              successCount++;
            } catch (singleErr: any) {
              const singleErrStr = String(singleErr?.code || singleErr?.message || '').toLowerCase();
              if (singleErrStr.includes('resource-exhausted') || singleErrStr.includes('quota')) {
                quotaStopped = true;
                break;
              }
              skippedCount++;
            }
          }
        }
      }

      if (cachePatches.size > 0) {
        await patchCachedProducts(cachePatches);
      }

      if (quotaStopped) {
        alert(`Збережено ${successCount} з ${targetItems.length} товарів — досягнуто денний ліміт записів Firestore (Quota). Продовжіть після скидання квоти.`);
      } else {
        alert(
          skippedCount > 0
            ? `Оновлено ${successCount} з ${targetItems.length} товарів (${skippedCount} пропущено).`
            : `Успішно виправлено та очищено фотографії для всіх ${successCount} проблемних товарів у каталозі!`
        );
      }
      await refreshAllData();
    } catch (err: any) {
      console.error('Auto-fill photos error:', err);
      alert('Помилка: ' + err.message);
    } finally {
      setIsAutoFillingPhotos(false);
    }
  };

  const handleFixPlumbingPrefixes = async () => {
    setIsFixingPlumbing(true);
    try {
      // Find all products that start with any casing of "сантехніка"
      const matching = products.filter(p => {
        const nameTrimmed = p.name.trim().toLowerCase();
        return nameTrimmed.startsWith('сантехніка') && nameTrimmed.length > 10;
      });

      if (matching.length === 0) {
        alert('Не знайдено товарів, які потребують виправлення.');
        setIsFixingPlumbing(false);
        return;
      }

      let successCount = 0;
      let errorCount = 0;

      for (const p of matching) {
        const { cleanName, finalType } = cleanProductNameAndType(p.name, 'plumbing');
        
        let updatedCategory = p.category || 'Сантехніка';
        if (updatedCategory === 'Загальне' || updatedCategory === 'Загальна') {
          updatedCategory = 'Сантехніка';
        }

        const { error } = await supabase
          .from('products')
          .update({
            name: cleanName,
            type: finalType,
            category: updatedCategory
          })
          .eq('id', p.id);

        if (error) {
          console.error(`Error updating product ${p.id}:`, error);
          errorCount++;
        } else {
          successCount++;
        }
      }

      alert(`Успішно виправлено: ${successCount} товарів. Помилок: ${errorCount}`);
      await refreshAllData();
    } catch (e: any) {
      console.error(e);
      alert('Помилка при виправленні товарів: ' + e.message);
    } finally {
      setIsFixingPlumbing(false);
    }
  };

  const handleFixTractorPrefixes = async () => {
    setIsFixingTractor(true);
    try {
      // Find all products where cleaning their name changes them
      const matching = products.filter(p => {
        const { cleanName } = cleanProductNameAndType(p.name, p.type);
        return cleanName !== p.name.trim();
      });

      if (matching.length === 0) {
        alert('Не знайдено товарів, які потребують виправлення тракторних префіксів.');
        setIsFixingTractor(false);
        return;
      }

      let successCount = 0;
      let errorCount = 0;

      for (const p of matching) {
        const { cleanName } = cleanProductNameAndType(p.name, p.type);

        const { error } = await supabase
          .from('products')
          .update({
            name: cleanName
          })
          .eq('id', p.id);

        if (error) {
          console.error(`Error updating product ${p.id}:`, error);
          errorCount++;
        } else {
          successCount++;
        }
      }

      alert(`Успішно очищено назви: ${successCount} товарів. Помилок: ${errorCount}`);
      await refreshAllData();
    } catch (e: any) {
      console.error(e);
      alert('Помилка при виправленні тракторних префіксів: ' + e.message);
    } finally {
      setIsFixingTractor(false);
    }
  };

  // Sound for notification
  const playNotificationSound = () => {
    try {
      const audio = new Audio('https://assets.mixkit.co/active_storage/sfx/2869/2869-preview.mp3');
      audio.play().catch(e => console.log('Sound play blocked by browser', e));
    } catch (e) {}
  };

  useEffect(() => {
    // Subscribe to new orders
    const channel = supabase
      .channel('orders-realtime')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'orders'
        },
        (payload) => {
          console.log('New order received!', payload);
          setNewOrderNotification(payload.new);
          playNotificationSound();
          refreshAllData(); // Refresh list to show new order
          
          // Auto-hide after 10 seconds
          setTimeout(() => {
            setNewOrderNotification(null);
          }, 10000);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState(0);
  const [importStats, setImportStats] = useState({ current: 0, total: 0 });
  const [importStatus, setImportStatus] = useState<string>('');
  const [deleteProgressStats, setDeleteProgressStats] = useState({ current: 0, total: 0 });
  const [shouldStopDeletion, setShouldStopDeletion] = useState(false);
  const [shouldStopImport, setShouldStopImport] = useState(false);
  const stopImportRef = React.useRef(false);
  const [isAiMapping, setIsAiMapping] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [pendingImportData, setPendingImportData] = useState<any[] | null>(null);
  const [pendingProductsToImport, setPendingProductsToImport] = useState<any[]>([]);
  const [importDedupeSkipped, setImportDedupeSkipped] = useState(0);
  const [wipeBeforeImport, setWipeBeforeImport] = useState(false);
  const [skipExistingInDb, setSkipExistingInDb] = useState(true);
  const [catalogBanner, setCatalogBanner] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);
  const [detectedMapping, setDetectedMapping] = useState<ColumnMapping | null>(null);
  const [customDbUrl, setCustomDbUrl] = useState(localStorage.getItem('supabase_url') || '');
  const [customDbKey, setCustomDbKey] = useState(localStorage.getItem('supabase_key') || '');

  const saveCustomConfig = () => {
    if (!customDbUrl || !customDbKey) {
      alert('Будь ласка, введіть і URL, і Key');
      return;
    }
    localStorage.setItem('supabase_url', customDbUrl.trim());
    localStorage.setItem('supabase_key', customDbKey.trim());
    alert('Конфігурацію збережено! Перезавантажую сторінку...');
    window.location.reload();
  };

  const resetConfig = () => {
    localStorage.removeItem('supabase_url');
    localStorage.removeItem('supabase_key');
    alert('Скинуто до системних налаштувань. Перезавантажую...');
    window.location.reload();
  };
  const [productInternals, setProductInternals] = useState<Record<string, ProductInternalData>>({});
  const [editingInternal, setEditingInternal] = useState<{ purchase_price: string; warehouse_location: string }>({
    purchase_price: '',
    warehouse_location: '',
  });
  const [newProduct, setNewProduct] = useState({
    name: '',
    price: 0,
    purchase_price: '',
    warehouse_location: '',
    category: '',
    description: '',
    image: '',
    stock: 1,
    type: 'auto' as 'auto' | 'plumbing',
    brand: '',
    article: '',
    specs: ''
  });
  const [editedProductIds, setEditedProductIds] = useState<(string | number)[]>(() => {
    try {
      const saved = localStorage.getItem('edited_product_ids');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [templateSearchText, setTemplateSearchText] = useState('');
  const [clonedFromProductName, setClonedFromProductName] = useState<string | null>(null);
  const [newPost, setNewPost] = useState({
    title: '',
    excerpt: '',
    content: '',
    author: 'Адміністратор',
    category: 'Поради',
    image: '',
    readTime: '5 хв'
  });
  const [blogSearch, setBlogSearch] = useState('');

  useEffect(() => {
    if (!loading && !isAdmin) {
      navigate('/auth');
    }
  }, [isAdmin, loading, navigate]);

  useEffect(() => {
    if (!isAdmin) return;
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        const internals = await loadAllProductInternals();
        setProductInternals(internals);
      }
    });
    return () => unsubscribe();
  }, [isAdmin]);

  const [settings, setSettings] = useState({
    supportEmail: 'support@autoplumb.ua',
    phone: '+38 (067) 123-45-67',
    maintenanceMode: false,
    techBannerMode: false,
    notifications: true
  });

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isGeneratingPost, setIsGeneratingPost] = useState(false);
  const lastErrorTimeRef = useRef<number>(0);

  const checkSupabaseConnection = async () => {
    try {
      const { error } = await supabase.from('products').select('*', { count: 'exact', head: true });
      if (error) {
        setFetchError(error.message);
        return false;
      }
      return true;
    } catch (e: any) {
      setFetchError(e.message || 'Connection failed');
      return false;
    }
  };

  const refreshAllData = async () => {
    if (!isAdmin) return;
    
    // Check cooldown
    const now = Date.now();
    if (now - lastErrorTimeRef.current < 30000) {
      console.warn('🔄 Supabase requests are on cooldown (30s) due to previous connection error.');
      setIsRefreshing(false);
      return;
    }

    setIsRefreshing(true);
    
    try {
      let prodQuery = supabase.from('products').select('*');
      const searchTrimmed = debouncedProductSearch.trim();
      if (searchTrimmed) {
        // Sanitize commas/parens to prevent breaking PostgREST or select query
        const sanitized = searchTrimmed.replace(/[,()]/g, '');
        if (sanitized) {
          const lower = sanitized.toLowerCase();
          let orConditions = `name.ilike.%${sanitized}%,article.ilike.%${sanitized}%,brand.ilike.%${sanitized}%,category.ilike.%${sanitized}%`;
          if (lower.includes('авт') || lower.includes('aut')) {
            orConditions += `,type.eq.auto`;
          }
          if (lower.includes('сант') || lower.includes('санх') || lower.includes('plum')) {
            orConditions += `,type.eq.plumbing`;
          }
          prodQuery = prodQuery.or(orConditions);
        }
      }

      const [resCount, resProducts, resOrders, resBlog] = await Promise.all([
        supabase.from('products').select('*', { count: 'exact', head: true }),
        prodQuery.order('created_at', { ascending: false }).limit(activeTab === 'ai_photos' ? 1000 : 300),
        supabase.from('orders').select('*').order('created_at', { ascending: false }),
        supabase.from('blog').select('*').order('created_at', { ascending: false })
      ]);

      const errors = [resCount.error, resProducts.error, resOrders.error, resBlog.error].filter(Boolean);
      if (errors.length > 0) {
        console.error('Supabase errors detected:', errors);
        setFetchError(errors[0]?.message || 'Unknown error');
      } else {
        setFetchError(null);
      }

      if (resCount.count !== null) setTotalProductsCount(resCount.count);
      
      if (resProducts.data) {
        setProducts(resProducts.data.map(item => {
          const rawImg = item.image_url || item.image || '';
          const cleanImg = getSanitizedProductImage({ ...item, image: rawImg });
          return { 
            ...item, 
            image: cleanImg,
            image_url: rawImg,
            raw_image_url: rawImg,
            type: item.type || 'auto' 
          };
        }) as Product[]);
      }

      if (resOrders.data) {
        setOrders(resOrders.data.map(o => ({
          ...o,
          items: typeof o.items === 'string' ? JSON.parse(o.items) : o.items
        })) as Order[]);
      }

      if (resBlog.data) {
        setBlogPosts(resBlog.data.map(post => ({
          ...post,
          image: (post as any).image_url || (post as any).image || '',
          readTime: (post as any).read_time || (post as any).readTime || '',
          createdAt: (post as any).created_at || (post as any).createdAt || new Date().toISOString()
        })) as BlogPost[]);
      }

      fetchSettings();
      fetchHeroContent();
      loadAllProductInternals()
        .then((internals) => setProductInternals(internals))
        .catch(() => {});
    } catch (err: any) {
      console.error('Error refreshing admin data:', err);
      setFetchError(err.message || 'Помилка підключення до Supabase');
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    refreshAllData();
  }, [isAdmin, debouncedProductSearch]);

  const seedInitialData = async () => {
    const initialProducts = [
      { name: 'Дзеркало бічне універсальне', price: 1200, category: 'Аксесуари', description: 'Якісне дзеркало заднього виду для вашого авто.', image: '/images/car_mirror_clean.jpg', stock: 10, type: 'auto', brand: 'AutoStyle', specs: '{"Матеріал": "Пластик/Скло", "Колір": "Чорний"}' },
      { name: 'Акумулятор Bosch S4 74Ah', price: 4199, category: 'Електроніка', description: 'Надійний акумулятор для будь-яких умов.', image: '/images/car_battery_clean.jpg', stock: 5, type: 'auto', brand: 'Bosch', specs: '{"Ємність": "74Ah", "Пусковий струм": "680A"}' },
      { name: 'Фільтр повітряний', price: 399, category: 'Фільтри', description: 'Ефективне очищення повітря для двигуна.', image: '/images/air_filter_clean.jpg', stock: 20, type: 'auto', brand: 'WIX', specs: '{"Тип": "Панельний"}' },
      { name: 'Фільтр паливний', price: 349, category: 'Фільтри', description: 'Надійна фільтрація палива.', image: '/images/fuel_filter_clean.jpg', stock: 15, type: 'auto', brand: 'Bosch', specs: '{"Корпус": "Алюміній"}' },
      { name: 'Моторна олива Castrol 5W-30', price: 1850, category: 'Мастила', description: 'Високоякісна олива для бензинових та дизельних двигунів.', image: '/images/car_fluids_clean.jpg', stock: 30, type: 'auto', brand: 'Castrol', specs: '{"Вязкість": "5W-30", "Обєм": "4л"}' },
      { name: 'Набір інструментів Intertool', price: 2450, category: 'Інструменти', description: 'Професійний набір ключів та головок.', image: '/images/tools_wrench_clean.jpg', stock: 8, type: 'auto', brand: 'Intertool', specs: '{"Кількість": "82 од."}' },
      { name: 'Змішувач для кухні Grohe', price: 3500, category: 'Змішувачі', description: 'Німецька якість для вашої кухні.', image: '/images/plumbing_faucet_clean.jpg', stock: 8, type: 'plumbing', brand: 'Grohe', specs: '{"Тип": "Одноважільний", "Матеріал": "Латунь"}' },
      { name: 'Радіатор опалення 500x1000', price: 2800, category: 'Опалення', description: 'Ефективний секційний радіатор.', image: '/images/heating_radiator_clean.jpg', stock: 12, type: 'plumbing', brand: 'Purmo', specs: '{"Розмір": "500x1000", "Тип": "22"}' },
      { name: 'Арматура бачка унітазу', price: 620, category: 'Санфаянс', description: 'Надійна зливна арматура з нижнім підведенням.', image: '/images/toilet_valve_clean.jpg', stock: 15, type: 'plumbing', brand: 'Cersanit', specs: '{"Тип": "Кнопковий"}' },
      { name: 'Душова система Hansgrohe', price: 12500, category: 'Душові', description: 'Преміальна душова система зі стійкою.', image: '/images/plumbing_shower_clean.jpg', stock: 3, type: 'plumbing', brand: 'Hansgrohe', specs: '{"Термостат": "Так"}' },
      { name: 'Труба поліпропіленова ППР 32мм', price: 85, category: 'Труби', description: 'Ціна за метр. Надійна труба для опалення та водопостачання.', image: '/images/plumbing_pipes_clean.jpg', stock: 100, type: 'plumbing', brand: 'Valtec', specs: '{"Діаметр": "32мм"}' }
    ];

    for (const { image, ...productRest } of initialProducts) {
      await supabase.from('products').insert({
        ...productRest,
        image_url: image,
        created_at: new Date().toISOString()
      });
    }
    alert('Товари успішно додані!');
  };

  const seedBlogPosts = async () => {
    const initialPosts = [
      {
        title: 'Як вибрати акумулятор для авто: Повний гід 2024',
        excerpt: 'Вибір акумулятора — відповідальний крок. Ми розповімо про ємність, пусковий струм та полярність, щоб ваше авто заводилося в будь-який мороз.',
        content: `## Як вибрати акумулятор для вашого автомобіля: Повний гайд

Вибір правильного акумулятора має вирішальне значення для надійної роботи вашого автомобіля. Ось основні фактори, які слід враховувати:

### 1. Ємність (Ah)
Це показник того, скільки енергії може зберігати акумулятор. Перевірте посібник користувача вашого авто, щоб дізнатися рекомендовану ємність. Для легкових авто це зазвичай 55-75 Ah.

### 2. Пусковий струм (A)
Це здатність акумулятора запускати двигун при низьких температурах. Чим вищий цей показник, тим легше буде завести авто взимку. Для дизельних двигунів потрібен вищий струм.

### 3. Габарити та полярність
Переконайтеся, що новий акумулятор підходить за розміром до посадкового місця і має правильне розташування клем. Полярність буває пряма (L+) та зворотна (R+).

### 4. Тип технології (EFB, AGM, Ca/Ca)
*   **Ca/Ca:** Стандартні необслуговувані АКБ.
*   **EFB:** Покращені АКБ для систем Start-Stop.
*   **AGM:** Найвитриваліші АКБ для сучасних авто з великою кількістю електроніки.

**Порада від експерта:** Завжди перевіряйте дату виготовлення. Акумулятор, який простояв на складі більше року, втрачає частину характеристик.`,
        author: 'Олександр Експерт',
        category: 'Поради',
        image: '/images/car_battery_clean.jpg',
        readTime: '7 хв'
      },
      {
        title: '5 ознак того, що вашу сантехніку пора міняти',
        excerpt: 'Не чекайте аварії! Розповідаємо про приховані симптоми зносу труб та змішувачів, які вбережуть вас від затоплення.',
        content: `## Коли пора дзвонити сантехніку?

Багато власників житла ігнорують дрібні несправності, поки вони не перетворюються на катастрофу. Ось 5 ознак того, що ваша сантехніка потребує оновлення:

1. **Зниження тиску води:** Це може свідчити про корозію або засмічення труб всередині.
2. **Поява іржі на з'єднаннях:** Навіть маленька пляма іржі — це майбутня дірка, яка чекає моменту, щоб лопнути.
3. **Постоянний шум у трубах:** Стук або гул при відкритті кранів часто вказує на нестабільність тиску або знос клапанів.
4. **Неприємний запах:** Можливі проблеми з сифонами або герметичністю каналізаційних з'єднань.
5. **Конденсат на трубах:** Надмірне запотівання труб може призвести до грибка та прискореної корозії.

**Порада:** Використовуйте тільки якісні запчастини та звертайтеся до професіоналів для монтажу складних систем.`,
        author: 'Майстер Сергій',
        category: 'Сантехніка',
        image: '/images/plumbing_pipes_clean.jpg',
        readTime: '5 хв'
      },
      {
        title: 'Як підготувати авто до зими: Чек-лист',
        excerpt: 'Зима — це випробування для кожного вузла автомобіля. Дізнайтеся, як перевірити антифриз, гальма та масло.',
        content: `## Зимова підготовка: Безпека понад усе

Зима вимагає особливої уваги до технічного стану. Пройдіть по цих пунктах:

### Рідини
*   **Антифриз:** Перевірте температуру замерзання. Вона має бути не вище -35°C.
*   **Омивач:** Завчасно залийте "незамерзайка".
*   **Олива:** Якщо наближається термін заміни, краще зробити це до морозів.

### Шини та гальма
Зимова гума — це обов'язково. Перевірте також товщину гальмівних колодок, оскільки на слизькій дорозі гальмівний шлях збільшується.

### Гумові ущільнювачі
Обробіть дверні ущільнювачі силіконом, щоб вони не примерзали після мийки.

Будьте уважні на дорогах!`,
        author: 'АвтоЕксперт',
        category: 'Сезонне',
        image: '/images/car_tire_clean.jpg',
        readTime: '10 хв'
      },
      {
        title: 'Ремонт змішувача: як замінити картридж самостійно',
        excerpt: 'Покрокова інструкція з ремонту одноважільного крана, яка допоможе вам зекономити на виклику майстра.',
        content: `## Ремонт змішувача власними руками

Якщо ваш кран почав прокапувати або важко повертається важіль — скоріше за все, пора міняти картридж.

### Вам знадобляться:
*   Шестигранний ключ (2.5 мм)
*   Розвідний ключ
*   Викрутка
*   Новий картридж (візьміть старий для прикладу)

### Етапи:
1. **Перекрийте воду.** Це найголовніше!
2. Зніміть декоративну заглушку під важелем.
3. Відкрутіть гвинт та зніміть важіль.
4. Відкрутіть декоративний ковпачок та притискну гайку.
5. Замініть картридж на новий.
6. Зберіть у зворотному порядку.

**Успіху!** Дрібний ремонт під силу кожному.`,
        author: 'Майстер Олексій',
        category: 'DIY',
        image: '/images/plumbing_faucet_clean.jpg',
        readTime: '6 хв'
      },
      {
        title: 'Чому скриплять гальма і що з цим робити?',
        excerpt: 'Неприємний звук при гальмуванні може бути як особливістю матеріалу, так і критичною несправністю.',
        content: `## Розбираємося зі скрипом гальм

Скрип при гальмуванні — одна з найпоширеніших скарг. Ось чому це стається:

### Основні причини:
*   **Природний знос:** Багато колодок мають металевий індикатор ("пискун"), який починає видавати звук, коли шар зношується до критичного.
*   **Склад колодки:** Деякі недорогі колодки мають багато металевої стружки в суміші, що спричиняє скрип навіть у нових деталях.
*   **Потрапляння бруду:** Дрібні камінці або пісок між диском і колодкою.
*   **Перегрів:** Якщо ви часто інтенсивно гальмуєте, матеріал колодки може "засклитися".

**Рішення:** Якщо скрип з'явився нещодавно, перевірте товщину колодок. Якщо вони в нормі, спробуйте промити гальмівні диски спеціальним очищувачем.`,
        author: 'Механік Дмитро',
        category: 'Авто',
        image: '/images/disc_brake_pads_clean.jpg',
        readTime: '4 хв'
      },
      {
        title: 'Як вибрати економний радіатор опалення',
        excerpt: 'Порівняння сталевих, чавунних та алюмінієвих радіаторів для квартири та приватного будинку.',
        content: `## Опалення з розумом: вибираємо радіатор

Вибір радіатора впливає не тільки на тепло, а й на ваші рахунки за енергоносії.

### Сталеві панельні радіатори
Ідеальні для автономного опалення. Швидко нагріваються і дозволяють точно регулювати температуру.

### Алюмінієві радіатори
Мають найвищу тепловіддачу. Легкі, але вибагливі до якості теплоносія (можуть кородувати при високому pH).

### Біметалеві радіатори
Найкращий вибір для багатоповерхівок з центральним опаленням. Сталева трубка всередині витримує високий тиск, а алюмінієва оболонка добре віддає тепло.

### Чавунні радіатори
Класика. Довго тримають тепло, але повільно нагріваються. Сучасні дизайнерські моделі виглядають приголомшливо.`,
        author: 'Інженер Віталій',
        category: 'Опалення',
        image: '/images/heating_radiator_clean.jpg',
        readTime: '8 хв'
      }
    ];

    try {
      for (const post of initialPosts) {
        const { error } = await supabase.from('blog').insert({
          title: post.title,
          excerpt: post.excerpt,
          content: post.content,
          author: post.author,
          category: post.category,
          image_url: post.image,
          read_time: post.readTime,
          created_at: new Date().toISOString()
        });
        if (error) {
          console.error('Error inserting initial post:', error);
          // Continue with next post instead of stopping
        }
      }
      alert('Блог успішно заповнено професійними SEO статтями!');
      refreshAllData();
    } catch (err: any) {
      alert(`Помилка при заповненні блогу: ${err.message}`);
    }
  };

  const fetchHeroContent = async () => {
    try {
      const { data, error } = await supabase
        .from('content')
        .select('*')
        .eq('key', 'hero')
        .single();
      if (data) {
        setHeroContent(data.value);
      }
    } catch (err) {
      console.error('Error fetching hero content:', err);
    }
  };

  const handleSaveHeroContent = async () => {
    try {
      const { error } = await supabase
        .from('content')
        .upsert({ key: 'hero', value: heroContent });
      if (error) throw error;
      alert('Контент Hero збережено!');
    } catch (err) {
      console.error('Error saving hero content:', err);
    }
  };

  const fetchSettings = async () => {
    try {
      const { data, error } = await supabase
        .from('content')
        .select('*')
        .eq('key', 'settings')
        .single();
      if (data) {
        setSettings(prev => ({ ...prev, ...data.value }));
      }
    } catch (err) {
      console.error('Error fetching settings:', err);
    }
  };

  const handleToggleSetting = async (key: string, value: boolean) => {
    const newSettings = { ...settings, [key]: value };
    setSettings(newSettings);
    
    try {
      await supabase
        .from('content')
        .upsert({ key: 'settings', value: newSettings });
      console.log(`Setting ${key} updated to ${value}`);
    } catch (err) {
      console.error(`Error saving toggle ${key}:`, err);
    }
  };

  const handleSaveSettings = async () => {
    try {
      const { error } = await supabase
        .from('content')
        .upsert({ key: 'settings', value: settings });
      if (error) throw error;
      alert('Налаштування збережено!');
    } catch (err) {
      console.error('Error saving settings:', err);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedProducts.length === 0) return;
    if (!confirm(`Ви впевнені, що хочете видалити ${selectedProducts.length} товарів?`)) return;

    try {
      const { error } = await supabase.from('products').delete().in('id', selectedProducts);
      if (error) throw error;
      await deleteProductInternalsBatch(selectedProducts).catch(() => {});
      setProductInternals((prev) => {
        const next = { ...prev };
        selectedProducts.forEach((id) => delete next[String(id)]);
        return next;
      });
      setSelectedProducts([]);
      setCatalogBanner({ type: 'success', message: 'Вибрані товари успішно видалено.' });
      await refreshAllData();
    } catch (err) {
      setCatalogBanner({ type: 'error', message: 'Помилка при масовому видаленні.' });
    }
  };

  const isFirebaseAdminSignedIn = () => {
    return isAdminEmail(auth.currentUser?.email);
  };

  const ensureFirebaseAdminSession = async (): Promise<boolean> => {
    if (isFirebaseAdminSignedIn()) return true;
    try {
      await signInWithGoogle();
      return isFirebaseAdminSignedIn();
    } catch {
      return false;
    }
  };

  const wipeAllFirestoreProducts = async (): Promise<{ deleted: number; total: number; stopped: boolean }> => {
    const snap = await getDocs(collection(db, 'products'));
    const allIds = snap.docs.map((d) => d.id);
    const total = allIds.length;

    setDeleteProgressStats({ current: 0, total });
    setImportStats({ current: 0, total: 0 });

    if (total === 0) {
      await wipeAllProductInternals().catch(() => {});
      await invalidateProductsCache();
      setProducts([]);
      setProductInternals({});
      setSelectedProducts([]);
      setTotalProductsCount(0);
      setEditedProductIds([]);
      return { deleted: 0, total: 0, stopped: false };
    }

    const CHUNK = 400;
    let deleted = 0;
    let stopped = false;

    for (let i = 0; i < allIds.length; i += CHUNK) {
      if (stopImportRef.current || (window as any)._stopDeletionFlag) {
        stopped = true;
        break;
      }
      const chunk = allIds.slice(i, i + CHUNK);
      setImportStatus(`Видалення пачки ${Math.floor(i / CHUNK) + 1} з ${Math.ceil(total / CHUNK)}...`);
      const batch = writeBatch(db);
      chunk.forEach((id) => batch.delete(doc(db, 'products', id)));
      await batch.commit();
      deleted += chunk.length;
      setDeleteProgressStats({ current: deleted, total });
      setImportProgress(Math.min(100, Math.round((deleted / total) * 100)));
    }

    if (!stopped) {
      setImportStatus('Очищення приватних складських даних...');
      await wipeAllProductInternals().catch(() => {});
      setProductInternals({});
    } else {
      await deleteProductInternalsBatch(allIds.slice(0, deleted)).catch(() => {});
    }

    await invalidateProductsCache();
    setSelectedProducts([]);
    if (!stopped) {
      setProducts([]);
      setTotalProductsCount(0);
      setEditedProductIds([]);
    }

    return { deleted, total, stopped };
  };

  const handleDeleteAllProducts = async () => {
    setCatalogBanner(null);
    const hasSession = await ensureFirebaseAdminSession();
    if (!hasSession) {
      setCatalogBanner({
        type: 'error',
        message: 'Для очищення каталогу увійдіть через Google-акаунт адміністратора (vajopyrto@gmail.com).',
      });
      return;
    }

    setIsConfirmingDeleteAll(false);
    setIsImporting(true);
    setImportProgress(2);
    setImportStatus('Сканування всіх товарів у Firestore...');
    setImportStats({ current: 0, total: 0 });
    setDeleteProgressStats({ current: 0, total: 0 });
    setShouldStopDeletion(false);
    setShouldStopImport(false);
    stopImportRef.current = false;
    (window as any)._stopDeletionFlag = false;

    try {
      const { deleted, total, stopped } = await wipeAllFirestoreProducts();
      if (total === 0) {
        setCatalogBanner({
          type: 'info',
          message: 'Каталог уже порожній (0 товарів) і повністю готовий до нового імпорту.',
        });
      } else if (stopped) {
        await refreshAllData();
        setCatalogBanner({
          type: 'info',
          message: `Видалення зупинено: видалено ${deleted} з ${total} товарів. Натисніть «Очистити каталог» ще раз, щоб завершити.`,
        });
      } else {
        await refreshAllData();
        setCatalogBanner({
          type: 'success',
          message: `Усі товари успішно видалено (${deleted} шт). Каталог чистий (0 товарів) і готовий до нового імпорту!`,
        });
      }
    } catch (err: any) {
      console.error('CRITICAL: Delete all error:', err);
      const msg = String(err?.code || err?.message || '').toLowerCase();
      if (msg.includes('resource-exhausted') || msg.includes('quota')) {
        setCatalogBanner({
          type: 'error',
          message: 'Перевищено денну квоту записів Firestore (Free Tier). Частину товарів видалено — продовжіть після оновлення ліміту.',
        });
      } else {
        setCatalogBanner({
          type: 'error',
          message: `Помилка при очищенні каталогу: ${err?.message || 'невідома помилка'}`,
        });
      }
    } finally {
      setIsImporting(false);
      setImportProgress(0);
      setDeleteProgressStats({ current: 0, total: 0 });
      setImportStatus('');
      (window as any)._stopDeletionFlag = false;
    }
  };

  const computeDedupeReport = (
    rawDocs: Array<{
      id: string;
      name: string;
      cleanName: string;
      article: string;
      type: string;
      price: number;
      score: number;
      createdAtMs: number;
      dateLabel: string;
    }>,
    mode: 'smart' | 'name' | 'article' | 'strict'
  ) => {
    let autoCount = 0;
    let plumbingCount = 0;
    const dateCounts = new Map<string, number>();
    const groups = new Map<string, typeof rawDocs>();
    const junkArticles = new Set(['нд', 'нет', 'none', 'null', 'undefined', 'немає', 'нема', 'бн', 'без', 'absent', 'na', '000', '0000']);

    const normalizeTokens = (text: string): string[] =>
      text
        .toLowerCase()
        .replace(/[^a-z0-9а-яіїєґ]+/gi, ' ')
        .trim()
        .split(/\s+/)
        .filter((t) => t.length >= 2);

    const areNamesCompatible = (aNorm: string, bNorm: string): boolean => {
      if (!aNorm || !bNorm) return false;
      if (aNorm === bNorm) return true;
      const tokensA = normalizeTokens(aNorm);
      const tokensB = normalizeTokens(bNorm);
      if (tokensA.length === 0 || tokensB.length === 0) return false;
      // First meaningful word must match so "Пильовик..." never merges with "Пістолет..." or "Патрубок Lanos Нексія" vs "Сенс"
      if (tokensA[0] !== tokensB[0]) return false;
      const setA = new Set(tokensA);
      const setB = new Set(tokensB);
      let common = 0;
      setA.forEach((t) => {
        if (setB.has(t)) common++;
      });
      const maxLen = Math.max(setA.size, setB.size);
      return maxLen > 0 && common / maxLen >= 0.75;
    };

    if (mode === 'smart') {
      const parent = rawDocs.map((_, i) => i);
      const find = (x: number): number => {
        while (parent[x] !== x) {
          parent[x] = parent[parent[x]];
          x = parent[x];
        }
        return x;
      };
      const union = (a: number, b: number) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[rb] = ra;
      };

      const artBuckets = new Map<string, number[]>();
      const nameMap = new Map<string, number>();
      const normCleanList: string[] = new Array(rawDocs.length);

      rawDocs.forEach((item, idx) => {
        if (item.type === 'plumbing') plumbingCount++;
        else autoCount++;
        dateCounts.set(item.dateLabel, (dateCounts.get(item.dateLabel) || 0) + 1);

        const normArt = item.article.toLowerCase().replace(/[^a-z0-9а-яіїєґ]/gi, '');
        const normClean = (item.cleanName || item.name).toLowerCase().replace(/[^a-z0-9а-яіїєґ]+/gi, ' ').trim();
        normCleanList[idx] = normClean;

        if (normClean.length >= 4) {
          const nameKey = `${item.type}::${normClean}`;
          const prev = nameMap.get(nameKey);
          if (prev !== undefined) union(prev, idx);
          else nameMap.set(nameKey, idx);
        }

        if (normArt.length >= 4 && !junkArticles.has(normArt)) {
          const list = artBuckets.get(normArt) || [];
          list.push(idx);
          artBuckets.set(normArt, list);
        }
      });

      // Only merge items sharing an article when their category type AND cleaned names strongly match
      // This prevents distinct variants (e.g. Lanos Nexia vs Sens) that share a factory/OEM article from being deleted.
      artBuckets.forEach((indices) => {
        if (indices.length <= 1) return;
        for (let i = 0; i < indices.length; i++) {
          for (let j = i + 1; j < indices.length; j++) {
            const idxA = indices[i];
            const idxB = indices[j];
            if (rawDocs[idxA].type === rawDocs[idxB].type && areNamesCompatible(normCleanList[idxA], normCleanList[idxB])) {
              union(idxA, idxB);
            }
          }
        }
      });

      rawDocs.forEach((item, idx) => {
        const rootKey = `root::${find(idx)}`;
        const list = groups.get(rootKey) || [];
        list.push(item);
        groups.set(rootKey, list);
      });
    } else {
      rawDocs.forEach((item) => {
        if (item.type === 'plumbing') plumbingCount++;
        else autoCount++;

        dateCounts.set(item.dateLabel, (dateCounts.get(item.dateLabel) || 0) + 1);

        const normArt = item.article.toLowerCase().replace(/[^a-z0-9а-яіїєґ]/gi, '');
        const hasValidArt = normArt.length >= 3 && !junkArticles.has(normArt);
        const normClean = (item.cleanName || item.name).toLowerCase().replace(/[^a-z0-9а-яіїєґ]+/gi, ' ').trim();
        const normRaw = item.name.toLowerCase().replace(/\s+/g, ' ').trim();

        let key = `id::${item.id}`;
        if (mode === 'strict') {
          key =
            normArt.length >= 2
              ? `art::${normArt}::${item.type}::${normRaw.slice(0, 32)}`
              : `name::${normRaw}::${item.type}::${item.price}`;
        } else if (mode === 'article') {
          key = hasValidArt ? `art::${normArt}` : `id::${item.id}`;
        } else if (mode === 'name') {
          key = (normClean || normRaw).length >= 3 ? `name::${normClean || normRaw}` : `id::${item.id}`;
        }

        const list = groups.get(key) || [];
        list.push(item);
        groups.set(key, list);
      });
    }

    const duplicateIds: string[] = [];
    const sampleNames: string[] = [];

    groups.forEach((entries) => {
      if (entries.length <= 1) return;
      entries.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return b.createdAtMs - a.createdAtMs;
      });
      const keeper = entries[0];
      for (let i = 1; i < entries.length; i++) {
        duplicateIds.push(entries[i].id);
        if (sampleNames.length < 10) {
          sampleNames.push(
            `Залишиться: «${keeper.name}» (${keeper.price} ₴) ➔ Видалиться: «${entries[i].name}» (${entries[i].price} ₴)`
          );
        }
      }
    });

    const dateBatches = Array.from(dateCounts.entries())
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 4);

    setDedupeReport({
      totalScanned: rawDocs.length,
      autoCount,
      plumbingCount,
      dateBatches,
      uniqueCount: rawDocs.length - duplicateIds.length,
      duplicateCount: duplicateIds.length,
      duplicateIds,
      sampleNames,
    });
  };

  const handleScanDuplicates = async () => {
    setDedupeModalOpen(true);
    setDedupeScanning(true);
    setDedupeDeleting(false);
    setDedupeProgress(0);
    setDedupeError(null);
    setDedupeReport(null);
    setDedupeMode('smart');

    try {
      const currentEmail = auth.currentUser?.email?.toLowerCase();
      if (!isAdminEmail(currentEmail)) {
        setDedupeError(`Для сканування та видалення дублікатів у Firestore увійдіть через Google-акаунт адміністратора (${formatAdminEmailsLabel()}).`);
        setDedupeScanning(false);
        return;
      }

      const snap = await getDocs(collection(db, 'products'));
      const rawDocs: Array<{
        id: string;
        name: string;
        cleanName: string;
        article: string;
        type: string;
        price: number;
        score: number;
        createdAtMs: number;
        dateLabel: string;
      }> = [];

      snap.forEach((docSnap) => {
        const d = docSnap.data() || {};
        const name = String(d.name || docSnap.id).trim();
        const type = String(d.type || 'auto').trim().toLowerCase();
        const { cleanName } = cleanProductNameAndType(name, type);
        const article = String(d.article || '').trim();
        const price = Number(d.price || 0);

        const rawImg = String(d.image_url || d.image || '').trim();
        const hasValidImg =
          rawImg.length > 0 &&
          !rawImg.includes('placeholder') &&
          !rawImg.includes('picsum') &&
          !rawImg.includes('fallback-');

        let score = 0;
        if (d.photoApproved === true) score += 10;
        if (hasValidImg) score += 5;
        if (Number(d.stock || 0) > 0) score += 2;
        if (String(d.description || '').trim().length > 15) score += 1;
        if (article.length > 0) score += 1;

        let createdAtMs = 0;
        if (typeof d.created_at === 'string') {
          const t = Date.parse(d.created_at);
          if (!Number.isNaN(t)) createdAtMs = t;
        } else if (typeof d.created_at?.seconds === 'number') {
          createdAtMs = d.created_at.seconds * 1000;
        } else if (typeof d.createdAt?.seconds === 'number') {
          createdAtMs = d.createdAt.seconds * 1000;
        }

        const dateLabel = createdAtMs
          ? new Date(createdAtMs).toLocaleDateString('uk-UA')
          : 'Без дати';

        rawDocs.push({
          id: docSnap.id,
          name,
          cleanName,
          article,
          type,
          price,
          score,
          createdAtMs,
          dateLabel,
        });
      });

      setDedupeRawDocs(rawDocs);
      computeDedupeReport(rawDocs, 'smart');
    } catch (err: any) {
      const msg = String(err?.code || err?.message || '').toLowerCase();
      if (msg.includes('resource-exhausted') || msg.includes('quota')) {
        setDedupeError('Зараз перевищено денну квоту Firestore (Free Tier). Перейдіть на Blaze або дочекайтеся скидання ліміту — після цього сканування та видалення дублікатів запрацює в 1 клік.');
      } else {
        setDedupeError(err?.message || 'Помилка сканування бази даних.');
      }
    } finally {
      setDedupeScanning(false);
    }
  };

  const handleExecuteDeduplication = async () => {
    if (!dedupeReport || dedupeReport.duplicateIds.length === 0) return;
    setDedupeDeleting(true);
    setDedupeProgress(0);
    setDedupeError(null);

    const ids = dedupeReport.duplicateIds;
    const CHUNK = 400;
    let deleted = 0;

    try {
      for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        const batch = writeBatch(db);
        chunk.forEach((id) => {
          batch.delete(doc(db, 'products', id));
        });
        await batch.commit();
        deleted += chunk.length;
        setDedupeProgress(Math.round((deleted / ids.length) * 100));
      }

      await invalidateProductsCache();
      try {
        localStorage.removeItem('autoplumb_db_products_count_v1');
        localStorage.removeItem('autoplumb_brands_auto');
        localStorage.removeItem('autoplumb_brands_plumbing');
      } catch {}

      const remaining = dedupeReport.uniqueCount;
      setDedupeModalOpen(false);
      setDedupeReport(null);
      await refreshAllData();
      alert(`Готово! Видалено ${deleted} повторних товарів. У базі залишилось ${remaining} унікальних товарів.`);
    } catch (err: any) {
      const msg = String(err?.code || err?.message || '').toLowerCase();
      if (msg.includes('resource-exhausted') || msg.includes('quota')) {
        setDedupeError(`Видалено ${deleted} з ${ids.length}, після чого спрацювала квота Firestore. Продовжіть після оновлення ліміту.`);
      } else {
        setDedupeError(err?.message || 'Помилка під час видалення дублікатів.');
      }
    } finally {
      setDedupeDeleting(false);
    }
  };

  const handleExportOrders = () => {
    const data = orders.map(o => ({
      ID: o.id,
      Phone: o.phone,
      Address: o.delivery_address,
      Total: o.total_price,
      Status: o.status,
      Date: new Date(o.created_at).toLocaleString(),
      Items: o.items.map(i => `${i.name} (x${i.quantity})`).join(', ')
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Orders");
    XLSX.writeFile(wb, `orders_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  const handleDownloadTemplate = () => {
    const data = [{
      "Назва": "Приклад товару",
      "Ціна продажу": 1000,
      "Ціна закупівлі": 650,
      "Місце на складі": "Стелаж А-1, полиця 2",
      "Категорія": "Автотовари",
      "Артикул": "ART-123",
      "Бренд": "BrandName",
      "Опис": "Детальний опис товару",
      "Зображення": "https://example.com/image.jpg",
      "Тип": "auto",
      "Залишок": 10
    }];
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Template");
    XLSX.writeFile(wb, "products_template.xlsx");
  };

  const handleExportProducts = (targetProducts?: Product[]) => {
    const listToExport = targetProducts || products;
    const data = listToExport.map(p => {
      const internal = productInternals[String(p.id)];
      return {
        "ID": p.id,
        "Назва": p.name,
        "Ціна продажу (грн)": p.price,
        "Ціна закупівлі (грн)": internal?.purchase_price ?? '',
        "Місце на складі": internal?.warehouse_location || '',
        "Категорія": p.category,
        "Артикул": p.article || '',
        "Бренд": p.brand || '',
        "Опис": p.description || '',
        "Зображення (URL)": p.image || p.image_url || '',
        "Тип": p.type,
        "Кількість (Склад)": p.stock,
      };
    });
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Products");
    XLSX.writeFile(wb, `products_export_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  const getChartData = () => {
    const last7Days = [...Array(7)].map((_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - i);
      return d.toISOString().split('T')[0];
    }).reverse();

    return last7Days.map(date => {
      const dayOrders = orders.filter(o => o.created_at.startsWith(date));
      return {
        name: date.split('-').slice(1).join('.'),
        sales: dayOrders.reduce((sum, o) => sum + o.total_price, 0),
        count: dayOrders.length
      };
    });
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  if (!isAdmin) return null;

  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingProduct) return;

    const cleanName = String(newProduct.name || '').trim().slice(0, 195);
    const numPrice = Number(newProduct.price);
    if (!cleanName) {
      setProductSaveError('Введіть назву товару.');
      return;
    }
    if (Number.isNaN(numPrice) || numPrice < 0) {
      setProductSaveError('Вкажіть коректну ціну (>= 0).');
      return;
    }

    setProductSaveError(null);
    setIsSavingProduct(true);
    setIsRefreshing(true);
    try {
      let parsedSpecs = null;
      if (newProduct.specs) {
        try {
          parsedSpecs = JSON.parse(newProduct.specs);
        } catch {
          parsedSpecs = newProduct.specs;
        }
      }

      const cleanImageUrl = formatDeduplicatedImageString(newProduct.image);
      const newDocId = doc(collection(db, 'products')).id;

      const { error } = await supabase.from('products').insert({
        id: newDocId,
        name: cleanName,
        price: numPrice,
        category: String(newProduct.category || '').trim().slice(0, 95),
        description: newProduct.description || '',
        image: cleanImageUrl,
        image_url: cleanImageUrl,
        stock: Math.max(0, Number(newProduct.stock) || 1),
        type: newProduct.type === 'plumbing' ? 'plumbing' : 'auto',
        brand: String(newProduct.brand || '').trim().slice(0, 95),
        article: String(newProduct.article || '').trim().slice(0, 95),
        specs: parsedSpecs,
        created_at: new Date().toISOString()
      });

      if (error) throw error;

      const savedInternal = await saveProductInternal(newDocId, {
        purchase_price: newProduct.purchase_price,
        warehouse_location: newProduct.warehouse_location,
      });
      if (savedInternal) {
        setProductInternals((prev) => ({ ...prev, [newDocId]: savedInternal }));
      }

      await invalidateProductsCache();
      setIsAddingProduct(false);
      setNewProduct({ name: '', price: 0, purchase_price: '', warehouse_location: '', category: '', description: '', image: '', stock: 1, type: 'auto', brand: '', article: '', specs: '' });
      setClonedFromProductName(null);
      await refreshAllData();
    } catch (err: any) {
      console.error('Add product error:', err);
      setProductSaveError(`Помилка при додаванні: ${err?.message || 'невідома помилка'}`);
    } finally {
      setIsSavingProduct(false);
      setIsRefreshing(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (productToDelete) {
      setIsRefreshing(true);
      try {
        const { error } = await supabase.from('products').delete().eq('id', productToDelete.id);
        if (error) throw error;
        await deleteProductInternalsBatch([productToDelete.id]).catch(() => {});
        setProductInternals((prev) => {
          const next = { ...prev };
          delete next[String(productToDelete.id)];
          return next;
        });
        await invalidateProductsCache();
        setProductToDelete(null);
        await refreshAllData();
      } catch (err: any) {
        console.error('Delete product error:', err);
        setCatalogBanner({ type: 'error', message: `Помилка при видаленні: ${err.message}` });
      } finally {
        setIsRefreshing(false);
      }
    }
  };

  const handleDeleteProduct = (product: Product) => {
    setProductToDelete(product);
  };

  const handleUpdateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct || isSavingProduct) return;

    const cleanName = String(editingProduct.name || '').trim().slice(0, 195);
    const numPrice = Number(editingProduct.price);
    if (!cleanName) {
      setProductSaveError('Назва товару не може бути порожньою.');
      return;
    }
    if (Number.isNaN(numPrice) || numPrice < 0) {
      setProductSaveError('Ціна товару має бути числом >= 0.');
      return;
    }

    setProductSaveError(null);
    setIsSavingProduct(true);
    setIsRefreshing(true);
    try {
      const { id, created_at, raw_image_url, ...rawUpdateData } = editingProduct as any;

      const cleanImageUrl = formatDeduplicatedImageString(rawUpdateData.image ?? '');
      const cleanImagesList = splitProductImageUrls(cleanImageUrl);

      const updateData = {
        name: cleanName,
        price: numPrice,
        category: String(rawUpdateData.category || '').trim().slice(0, 95),
        description: rawUpdateData.description || '',
        image: cleanImageUrl,
        image_url: cleanImageUrl,
        images: cleanImagesList,
        stock: Math.max(0, Number(rawUpdateData.stock) || 0),
        type: rawUpdateData.type === 'plumbing' ? 'plumbing' : 'auto',
        brand: String(rawUpdateData.brand || '').trim().slice(0, 95),
        article: String(rawUpdateData.article || '').trim().slice(0, 95),
        specs: typeof rawUpdateData.specs === 'object' ? JSON.stringify(rawUpdateData.specs) : rawUpdateData.specs
      };

      const { error } = await supabase
        .from('products')
        .update(updateData)
        .eq('id', id);

      if (error) throw error;

      const savedInternal = await saveProductInternal(id, {
        purchase_price: editingInternal.purchase_price,
        warehouse_location: editingInternal.warehouse_location,
      });
      if (savedInternal) {
        setProductInternals((prev) => ({ ...prev, [String(id)]: savedInternal }));
      }

      await invalidateProductsCache();
      setEditingProduct(null);
      setEditedProductIds(prev => {
        const updated = Array.from(new Set([id, ...prev])).slice(0, 10);
        localStorage.setItem('edited_product_ids', JSON.stringify(updated));
        return updated;
      });
      await refreshAllData();
    } catch (err: any) {
      console.error('Update product error:', err);
      setProductSaveError(`Помилка при збереженні: ${err?.message || 'невідома помилка'}`);
    } finally {
      setIsSavingProduct(false);
      setIsRefreshing(false);
    }
  };

  const handleUpdateOrderStatus = async (id: string | number, status: string) => {
    const { error } = await supabase
      .from('orders')
      .update({ status })
      .eq('id', id);
    if (error) {
      alert('Помилка при оновленні статусу');
    } else {
      setOrders(prev => prev.map(o => o.id === id ? { ...o, status: status as any } : o));
    }
  };

  const handleAddPost = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const { error, data } = await supabase.from('blog').insert({
        title: newPost.title,
        excerpt: newPost.excerpt,
        content: newPost.content,
        author: newPost.author,
        category: newPost.category,
        image_url: newPost.image,
        read_time: newPost.readTime,
        created_at: new Date().toISOString()
      }).select();

      if (error) {
        console.error('Supabase error creating post:', error);
        throw error;
      }
      
      setIsAddingPost(false);
      setNewPost({ title: '', excerpt: '', content: '', author: 'Адміністратор', category: 'Поради', image: '', readTime: '5 хв' });
      alert('Статтю успішно додано!');
      refreshAllData();
    } catch (err: any) {
      console.error('Full error object:', err);
      alert(`Помилка при додаванні статті: ${err.message || String(err)}`);
    }
  };

  const handleUpdatePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPost) return;
    const { id, ...data } = editingPost;
    const { error } = await supabase
      .from('blog')
      .update({
        title: data.title,
        excerpt: data.excerpt,
        content: data.content,
        author: data.author,
        category: data.category,
        image_url: (data as any).image_url || (data as any).image,
      read_time: (data as any).readTime || (data as any).read_time,
      created_at: (data as any).createdAt || (data as any).created_at || new Date().toISOString()
    })
    .eq('id', id);
  
  if (error) {
    console.error('Update post error:', error);
    alert(`Помилка при оновленні статті: ${error.message}`);
  } else {
    setEditingPost(null);
    refreshAllData();
  }
};

  const handleDeletePost = async (id: string) => {
    if (confirm('Ви впевнені, що хочете видалити цю статтю?')) {
      const { error } = await supabase.from('blog').delete().eq('id', id);
      if (error) {
        alert('Помилка при видаленні статті');
      } else {
        setBlogPosts(prev => prev.filter(p => p.id !== id));
      }
    }
  };

  const handleSyncUTR = async () => {
    setIsSyncingUTR(true);
    try {
      const authHeaders = await getAdminAuthHeaders();
      const response = await fetch('/api/sync/utr', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders
        }
      });
      const data = await response.json();
      if (response.ok) {
        alert('Синхронізація з UTR успішна!');
        console.log('UTR Data:', data);
      } else {
        alert(`Помилка: ${data.error || 'Невідома помилка'}`);
      }
    } catch (err) {
      alert('Помилка підключення до сервера');
    } finally {
      setIsSyncingUTR(false);
    }
  };

  const prepareNormalizedImportList = (rawItems: any[]) => {
    const seenKeys = new Set<string>();
    const uniqueList: any[] = [];
    let skippedDupes = 0;

    for (const item of rawItems) {
      const safeName = String(item.name || '').trim().slice(0, 195);
      const safePrice = Number.isFinite(Number(item.price)) && Number(item.price) >= 0 ? Number(item.price) : 0;
      if (!safeName) continue;

      const safeType: 'auto' | 'plumbing' = item.type === 'plumbing' ? 'plumbing' : 'auto';
      const safeArticle = String(item.article || '').trim().slice(0, 95);
      const safeBrand = String(item.brand || '').trim().slice(0, 95);
      const safeCategory = (String(item.category || '').trim() || (safeType === 'plumbing' ? 'Сантехніка' : 'Загальне')).slice(0, 95);
      const safeStock = parseStockValue(item.stock);

      const purchasePrice = sanitizePurchasePrice(item.purchase_price ?? item.purchasePrice);
      const warehouseLocation = sanitizeWarehouseLocation(item.warehouse_location ?? item.warehouseLocation);

      const dedupeKey = safeArticle.length >= 3
        ? `art:${safeArticle.toLowerCase()}|${safeBrand.toLowerCase()}|${safeName.toLowerCase().slice(0, 40)}`
        : `name:${safeName.toLowerCase()}|${safeType}|p:${safePrice}|loc:${warehouseLocation.toLowerCase()}`;

      if (seenKeys.has(dedupeKey)) {
        skippedDupes++;
        continue;
      }
      seenKeys.add(dedupeKey);

      const rawImageInput = Array.isArray(item.images)
        ? item.images.join(', ')
        : String(item.image_url || item.image || '').trim();
      const cleanImageStr = formatDeduplicatedImageString(rawImageInput);
      const cleanImagesArr = splitProductImageUrls(cleanImageStr);

      uniqueList.push({
        name: safeName,
        price: safePrice,
        category: safeCategory,
        description: String(item.description || (safeArticle ? `Артикул: ${safeArticle}` : '')).slice(0, 10000),
        image: cleanImageStr,
        image_url: cleanImageStr,
        images: cleanImagesArr,
        stock: safeStock,
        type: safeType,
        brand: safeBrand,
        article: safeArticle,
        ...(item.specs !== undefined ? { specs: item.specs } : {}),
        // Admin-only private fields (stripped before writing to /products, saved only to /product_internal)
        _privatePurchasePrice: purchasePrice,
        _privateWarehouseLocation: warehouseLocation,
      });
    }

    return { uniqueList, skippedDupes };
  };

  const buildImportResumeKey = (
    name: string,
    type: string,
    price: number,
    article?: string,
    warehouseLocation?: string,
    useLocation: boolean = true
  ) => {
    const cleanArt = String(article || '').trim().toLowerCase();
    const cleanName = String(name || '').trim().toLowerCase();
    const normPrice = Math.round((Number(price) || 0) * 100) / 100;
    const normType = type === 'plumbing' ? 'plumbing' : 'auto';
    if (cleanArt.length >= 3) {
      return `art:${cleanArt}|${cleanName.slice(0, 40)}`;
    }
    const loc = useLocation ? String(warehouseLocation || '').trim().toLowerCase() : '';
    return `name:${cleanName}|${normType}|p:${normPrice}${useLocation ? `|loc:${loc}` : ''}`;
  };

  const filterOutExistingProducts = (items: any[]) => {
    if (products.length === 0) return { toImport: items, skippedExisting: 0 };
    const hasLoadedInternals = Object.keys(productInternals).length > 0;
    const existingKeys = new Set<string>();
    for (const p of products) {
      const loc = hasLoadedInternals ? (productInternals[String(p.id)]?.warehouse_location || '') : '';
      existingKeys.add(buildImportResumeKey(p.name, p.type, p.price, p.article, loc, hasLoadedInternals));
      // Also register location-less key when imported row has no location or internals weren't saved
      existingKeys.add(buildImportResumeKey(p.name, p.type, p.price, p.article, '', false));
    }

    const toImport: any[] = [];
    let skippedExisting = 0;
    for (const item of items) {
      const itemLoc = item._privateWarehouseLocation || '';
      const exactKey = buildImportResumeKey(item.name, item.type, item.price, item.article, itemLoc, hasLoadedInternals);
      const fallbackKey = buildImportResumeKey(item.name, item.type, item.price, item.article, '', false);
      const isDuplicate = hasLoadedInternals && itemLoc
        ? existingKeys.has(exactKey)
        : existingKeys.has(fallbackKey);
      if (isDuplicate) {
        skippedExisting++;
      } else {
        toImport.push(item);
      }
    }
    return { toImport, skippedExisting };
  };

  const commitBatchWithTimeoutAndAbort = async (batch: ReturnType<typeof writeBatch>, timeoutMs = 35000) => {
    if (stopImportRef.current) {
      throw new Error('IMPORT_ABORTED_BY_USER');
    }

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let pollId: ReturnType<typeof setInterval> | null = null;

    try {
      await Promise.race([
        batch.commit(),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => {
            reject(new Error('FIRESTORE_COMMIT_TIMEOUT'));
          }, timeoutMs);
          pollId = setInterval(() => {
            if (stopImportRef.current) {
              reject(new Error('IMPORT_ABORTED_BY_USER'));
            }
          }, 200);
        }),
      ]);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (pollId) clearInterval(pollId);
    }
  };

  // Writes public /products and private /product_internal in ONE atomic Firestore batch (no redundant per-batch IndexedDB writes)
  const insertProductChunkWithInternals = async (chunk: any[]) => {
    const batch = writeBatch(db);

    for (const item of chunk) {
      const productRef = doc(collection(db, 'products'));
      const id = productRef.id;
      const img = String(item.image_url || item.image || '').trim();
      const safeName = (String(item.name || '').trim() || 'Товар').slice(0, 195);
      const rawPrice = Number(item.price ?? 0);
      const safePrice = Number.isFinite(rawPrice) && rawPrice >= 0 ? Math.round(rawPrice * 100) / 100 : 0;
      const rawStock = Number(item.stock ?? 1);
      const safeStock = Number.isFinite(rawStock) && rawStock >= 0 ? Math.floor(rawStock) : 0;

      const publicPayload: Record<string, any> = {
        name: safeName,
        price: safePrice,
        category: (String(item.category || '').trim() || 'Загальне').slice(0, 95),
        description: String(item.description || '').slice(0, 10000),
        image: img,
        image_url: img,
        images: Array.isArray(item.images)
          ? item.images.filter((u: unknown) => typeof u === 'string' && u.trim().length > 0)
          : img
          ? [img]
          : [],
        stock: safeStock,
        type: item.type === 'plumbing' ? 'plumbing' : 'auto',
        brand: String(item.brand || '').trim().slice(0, 95),
        article: String(item.article || '').trim().slice(0, 95),
        created_at: serverTimestamp(),
      };
      if (item.specs !== undefined && item.specs !== null) {
        publicPayload.specs = typeof item.specs === 'string' ? item.specs : JSON.stringify(item.specs);
      }

      batch.set(productRef, publicPayload);

      const buyPrice = item._privatePurchasePrice ?? null;
      const loc = typeof item._privateWarehouseLocation === 'string' ? item._privateWarehouseLocation.trim().slice(0, 195) : '';
      if (buyPrice !== null || loc.length > 0) {
        batch.set(doc(db, 'product_internal', id), {
          productId: id,
          purchase_price: buyPrice,
          warehouse_location: loc,
          updated_at: serverTimestamp(),
        });
      }
    }

    await commitBatchWithTimeoutAndAbort(batch, 35000);
  };

  const handleImportExcel = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const fileName = file.name.toLowerCase();
    const isJson = fileName.endsWith('.json');
    if (!isJson && !fileName.endsWith('.xlsx') && !fileName.endsWith('.xls') && !fileName.endsWith('.csv')) {
      setCatalogBanner({
        type: 'error',
        message: 'Підтримуються формати Excel (.xlsx, .xls), .csv та .json.',
      });
      return;
    }

    setCatalogBanner(null);
    setIsImporting(true);
    setImportProgress(0);
    setImportStatus('Читання та перевірка файлу...');

    const fileInput = e.target;

    if (isJson) {
      const textReader = new FileReader();
      textReader.onload = (evt) => {
        try {
          const parsed = JSON.parse(String(evt.target?.result || '[]'));
          const rows = Array.isArray(parsed)
            ? parsed
            : Array.isArray(parsed?.products)
            ? parsed.products
            : Array.isArray(parsed?.items)
            ? parsed.items
            : [];

          const mapped = rows
            .map((r: any) => {
              const rawName = String(r.name || r.title || r['SEO-назва товару'] || r['Назва товару'] || r['Назва'] || '').trim();
              if (!rawName) return null;
              const rawPrice = r.price ?? r['Продаж'] ?? r['Ціна продажу'] ?? r['Ціна продажу (грн)'] ?? r['Ціна'] ?? 0;
              const numPrice =
                typeof rawPrice === 'number'
                  ? Math.round(rawPrice * 100) / 100
                  : Math.round((parseFloat(String(rawPrice).replace(/[₴$€\s]/g, '').replace(',', '.').replace(/[^0-9.]/g, '')) || 0) * 100) / 100;
              const rawPurchase =
                r.purchase_price ??
                r.purchasePrice ??
                r['Ціна закупівлі'] ??
                r['Ціна закупівлі (грн)'] ??
                r['Закупівля'] ??
                r['Закупка'] ??
                r['Собівартість'];
              const rawWarehouse =
                r.warehouse_location ??
                r.warehouseLocation ??
                r['Місце на складі'] ??
                r['Місце зберігання'] ??
                r['Місце'] ??
                r['Склад'] ??
                r['Полиця'] ??
                '';
              const inferredType = inferProductTypeFromText(
                rawName,
                r.type || r['Розділ'] || r['Тип'] || r['Напрямок'] || r['Відділ'] || r['Авто / Сантехніка'] || r['Автотовари / Сантехніка'],
                r.category || r['Категорія'] || r['Категорії'] || r['Підкатегорія']
              );
              const { cleanName, finalType } = cleanProductNameAndType(rawName, inferredType);
              return {
                name: cleanName,
                price: numPrice,
                purchase_price: rawPurchase,
                warehouse_location: rawWarehouse,
                category: r.category || r['Категорія'] || r['Категорії'] || r['Підкатегорія'] || (finalType === 'plumbing' ? 'Сантехніка' : 'Загальне'),
                description: r.description || r['Опис'] || '',
                image_url: r.image_url || r.image || r['Зображення'] || '',
                images: Array.isArray(r.images) ? r.images : undefined,
                stock: parseStockValue(r.stock ?? r['Залишок']),
                type: finalType,
                brand: r.brand || r['Бренд'] || '',
                article: r.article || r.sku || r['Артикул'] || '',
                specs: r.specs,
              };
            })
            .filter(Boolean);

          const { uniqueList, skippedDupes } = prepareNormalizedImportList(mapped);
          if (uniqueList.length === 0) {
            setCatalogBanner({
              type: 'error',
              message: 'У JSON-файлі не знайдено коректних товарів (потрібне поле name або Назва).',
            });
            setIsImporting(false);
            return;
          }

          setPendingProductsToImport(uniqueList);
          setImportDedupeSkipped(skippedDupes);
          setWipeBeforeImport(false);
          setSkipExistingInDb(true);
          setIsConfirmingRegularImport(true);
          setIsImporting(false);
          if (fileInput) fileInput.value = '';
        } catch (err: any) {
          console.error('JSON import error:', err);
          setCatalogBanner({
            type: 'error',
            message: `Помилка читання JSON: ${err?.message || 'некоректний формат файлу.'}`,
          });
          setIsImporting(false);
        }
      };
      textReader.readAsText(file, 'utf-8');
      return;
    }

    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const dataBuffer = evt.target?.result;
        if (!dataBuffer) throw new Error('Не вдалося прочитати файл');

        const workbook = XLSX.read(dataBuffer, { type: 'array' });
        const { headers, rows: allRows } = extractBestSheetRows(workbook);

        if (allRows.length === 0) {
          setCatalogBanner({
            type: 'error',
            message: 'Файл порожній або не містить рядків після заголовка.',
          });
          setIsImporting(false);
          return;
        }

        const isPurchaseHeader = (h: string) =>
          /закуп|собіварт|себестоим|вхідн|purchase|cost\s*price|buy\s*price|опт/i.test(h);
        const isMetaNameHeader = (h: string) =>
          /стан\s*назв|статус\s*назв|збіг|дубл/i.test(h);
        const isWarehouseHeader = (h: string) =>
          !/на\s*сайт/i.test(h) &&
          (/^місце$/i.test(h.trim()) ||
            /^место$/i.test(h.trim()) ||
            /місце\s*(на\s*склад|зберіг)|место\s*на\s*склад|полиц|стелаж|комірк|ячейк|локаці|warehouse|location|shelf|bin/i.test(h));

        const findMappedKey = (targetKeys: string[], exclude?: (h: string) => boolean) => {
          // Exact match pass first, then substring match
          for (const tk of targetKeys) {
            const normTK = tk.toLowerCase().trim();
            const exact = headers.find((h) => (!exclude || !exclude(h)) && h.toLowerCase().trim() === normTK);
            if (exact) return exact;
          }
          return headers.find((h) => {
            if (exclude && exclude(h)) return false;
            const normH = h.toLowerCase().trim();
            return targetKeys.some((tk) => normH.includes(tk.toLowerCase().trim()));
          });
        };

        const detectedNameKey = findMappedKey(
          ["SEO-назва товару", "SEO назва товару", "Назва товару", "Повна назва товару", "Назва", "Name", "Наименование", "Title", "Товар"],
          isMetaNameHeader
        );
        const detectedPurchaseKey = findMappedKey([
          "Закупівля", "Ціна закупівлі", "Ціна закупівлі (грн)", "Ціна закупівлі, грн", "Закупівельна ціна",
          "Ціна закупки", "Закупка", "Закуп", "Собівартість", "Вхідна ціна",
          "Закупочная цена", "Себестоимость", "Purchase price", "Cost price", "Buy price", "purchase_price", "Опт"
        ]);
        const detectedPriceKey =
          findMappedKey([
            "Продаж", "Продажа", "Ціна продажу", "Ціна продажу, грн", "Ціна продажу грн", "Ціна продажу (грн)",
            "Роздрібна ціна", "Роздріб", "Ціна на сайт", "Sale price", "Retail price"
          ], isPurchaseHeader) ||
          findMappedKey(["Ціна (грн)", "Ціна", "Price", "Цена"], isPurchaseHeader);
        const detectedWarehouseKey = findMappedKey([
          "Місце", "Місце на складі", "Місце зберігання", "Місце складу", "Складське місце",
          "Полиця", "Стелаж", "Комірка", "Локація", "Ячейка", "Место", "Место на складе",
          "Складское место", "Warehouse location", "Warehouse", "Location", "Shelf", "Bin", "warehouse_location", "Склад"
        ], (h) => /на\s*сайт|кільк|залиш|наявн|qty|count|stock/i.test(h));
        const detectedStockKey = findMappedKey(["Залишок", "Остаток", "Stock", "Кількість", "Кол-во", "Наявність"], isWarehouseHeader);

        const reservedKeys = new Set(
          [detectedNameKey, detectedPurchaseKey, detectedPriceKey, detectedWarehouseKey, detectedStockKey].filter(Boolean) as string[]
        );

        // First detect Auto vs Plumbing section column by its actual cell values ("Автотовари" / "Сантехніка"), then by header name
        const detectedTypeKey =
          detectTypeColumnFromSamples(headers, allRows, reservedKeys) ||
          findMappedKey(
            [
              "Автотовари / Сантехніка", "Авто / Сантехніка", "Авто/Сантехніка", "Розділ сайту",
              "Розділ", "Напрямок", "Напрям", "Відділ", "Секція", "Розділення",
              "Тип товару", "Тип", "Місце на сайті", "Type", "Section", "Department"
            ],
            (h) => reservedKeys.has(h) || isWarehouseHeader(h)
          );

        const detectedCategoryKey = findMappedKey(
          ["Категорія", "Категорії", "Категорія товару", "Підкатегорія", "Category", "Категория", "Група", "Group", "Розділ / Категорія", "Розділ/Категорія"],
          (h) => reservedKeys.has(h) || h === detectedTypeKey
        );

        const fieldMapping = {
          name: detectedNameKey,
          purchase_price: detectedPurchaseKey,
          price: detectedPriceKey,
          warehouse_location: detectedWarehouseKey,
          category: detectedCategoryKey,
          article: findMappedKey(["Артикул", "Оригінал (скорочено)", "Article", "Код", "Sku", "Каталожний номер"]),
          brand: findMappedKey(["Бренд", "Виробник", "Brand", "Производитель", "Країна виробника", "Країна виробник", "Країна"]),
          description: findMappedKey(
            ["Опис", "Опис товару (SEO)", "Опис для сайту", "Description", "Описание"],
            (h) => h === detectedNameKey || h === detectedTypeKey || h === detectedCategoryKey || isMetaNameHeader(h) || /назв/i.test(h)
          ),
          image: findMappedKey(["Зображення", "Оригінал (посилання)", "Image", "Изображение", "Link", "URL", "Фото", "Посилання на фото"]),
          type: detectedTypeKey,
          stock: detectedStockKey
        };

        let currentCategory = "Загальне";
        const rawMappedProducts: any[] = [];

        allRows.forEach((p) => {
          const nameRaw = fieldMapping.name ? p[fieldMapping.name] : undefined;
          const name = nameRaw?.toString().trim() || "";

          if (!name || name === "" || name.includes('Позицій:')) return;

          const priceRaw = fieldMapping.price ? p[fieldMapping.price] : undefined;

          let cleanPrice = 0;
          if (typeof priceRaw === 'number') {
            cleanPrice = Math.round(priceRaw * 100) / 100;
          } else if (priceRaw !== undefined && priceRaw !== null && String(priceRaw).trim() !== '') {
            const sanitized = priceRaw.toString().replace(/[₴$€\s]/g, '').replace(',', '.');
            const parsedNum = parseFloat(sanitized.replace(/[^0-9.]/g, '')) || 0;
            cleanPrice = Math.round(parsedNum * 100) / 100;
          }

          const isCategoryMarker = name.startsWith('▶') || name.startsWith('►') || name.startsWith('•') || name.startsWith('⁃') || name.startsWith('>');
          const hasExplicitCategoryColumn = !!fieldMapping.category;

          if (isCategoryMarker || (!hasExplicitCategoryColumn && name && (isNaN(cleanPrice) || cleanPrice <= 0))) {
            const potentialCat = name.replace(/^[▶►•⁃>\s]+/, '').trim();
            if (potentialCat.length > 2 && potentialCat.length < 100) {
              currentCategory = potentialCat;
              return;
            }
          }

          if (name && !isNaN(cleanPrice) && cleanPrice > 0) {
            const categoryValue = fieldMapping.category ? p[fieldMapping.category] : undefined;
            const descriptionValue = fieldMapping.description ? p[fieldMapping.description] : undefined;
            const imageValue = fieldMapping.image ? p[fieldMapping.image] : undefined;
            const stockValue = fieldMapping.stock ? p[fieldMapping.stock] : undefined;
            const typeValue = fieldMapping.type ? p[fieldMapping.type] : undefined;
            const brandValue = fieldMapping.brand ? p[fieldMapping.brand] : undefined;
            const articleValue = fieldMapping.article ? p[fieldMapping.article] : undefined;
            const purchasePriceValue = fieldMapping.purchase_price ? p[fieldMapping.purchase_price] : undefined;
            const warehouseLocationValue = fieldMapping.warehouse_location ? p[fieldMapping.warehouse_location] : undefined;

            const inferredType = inferProductTypeFromText(name, typeValue, categoryValue || currentCategory);
            const { cleanName, finalType: resolvedType } = cleanProductNameAndType(name, inferredType);
            const targetCategory = categoryValue?.toString().trim() || (resolvedType === 'plumbing' && currentCategory === 'Загальне' ? 'Сантехніка' : currentCategory);
            const rawImg = imageValue?.toString()?.trim() || '';

            rawMappedProducts.push({
              name: cleanName,
              price: cleanPrice,
              purchase_price: purchasePriceValue,
              warehouse_location: warehouseLocationValue,
              category: targetCategory,
              description: descriptionValue?.toString() || (articleValue ? `Артикул: ${articleValue}` : ''),
              image: rawImg,
              image_url: rawImg,
              stock: parseStockValue(stockValue),
              type: resolvedType,
              brand: brandValue?.toString() || '',
              article: articleValue?.toString() || ''
            });
          }
        });

        const { uniqueList, skippedDupes } = prepareNormalizedImportList(rawMappedProducts);

        if (uniqueList.length === 0) {
          setCatalogBanner({
            type: 'error',
            message: 'Знайдено 0 товарів. Перевірте, щоб у таблиці були колонки «Назва» та «Ціна продажу» (> 0).',
          });
          setIsImporting(false);
          return;
        }

        setPendingProductsToImport(uniqueList);
        setImportDedupeSkipped(skippedDupes);
        setWipeBeforeImport(false);
        setSkipExistingInDb(true);
        setIsConfirmingRegularImport(true);
        setIsImporting(false);
        if (fileInput) fileInput.value = '';
      } catch (err: any) {
        console.error('Import error:', err);
        setCatalogBanner({
          type: 'error',
          message: `Помилка читання файлу: ${err?.message || 'переконайтеся, що файл не захищений паролем.'}`,
        });
        setIsImporting(false);
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const executeRegularImport = async () => {
    const hasSession = await ensureFirebaseAdminSession();
    if (!hasSession) {
      setCatalogBanner({
        type: 'error',
        message: 'Для імпорту товарів у Firestore увійдіть через Google-акаунт адміністратора (vajopyrto@gmail.com).',
      });
      return;
    }

    setIsConfirmingRegularImport(false);
    setCatalogBanner(null);

    const rawProductsToImport = pendingProductsToImport;
    const { toImport: filteredForResume, skippedExisting } =
      !wipeBeforeImport && skipExistingInDb
        ? filterOutExistingProducts(rawProductsToImport)
        : { toImport: rawProductsToImport, skippedExisting: 0 };

    const productsToImport = filteredForResume;
    const totalCount = productsToImport.length;

    if (totalCount === 0) {
      setCatalogBanner({
        type: 'info',
        message:
          skippedExisting > 0
            ? `Усі ${skippedExisting} товарів із цього файлу вже є в базі — довантажувати нічого не потрібно.`
            : 'Список товарів для імпорту порожній.',
      });
      setPendingProductsToImport([]);
      return;
    }

    setIsImporting(true);
    setImportProgress(2);
    setImportStats({ current: 0, total: totalCount });
    setDeleteProgressStats({ current: 0, total: 0 });
    setShouldStopImport(false);
    setShouldStopDeletion(false);
    stopImportRef.current = false;
    (window as any)._stopDeletionFlag = false;

    let importedCount = 0;

    try {
      if (wipeBeforeImport) {
        setImportStatus('Очищення старого каталогу перед імпортом...');
        const wipeRes = await wipeAllFirestoreProducts();
        if (wipeRes.stopped) {
          setCatalogBanner({
            type: 'info',
            message: 'Операцію зупинено під час очищення старого каталогу.',
          });
          setIsImporting(false);
          return;
        }
        setDeleteProgressStats({ current: 0, total: 0 });
        setImportProgress(5);
      }

      setImportStatus(`Завантаження ${totalCount} унікальних товарів у Firestore...`);
      // 100 products per atomic batch = max 200 Firestore ops (100 public + 100 private), prevents throttling & memory spikes
      const batchSize = 100;
      const totalBatches = Math.ceil(totalCount / batchSize);

      for (let i = 0; i < totalCount; i += batchSize) {
        if (stopImportRef.current) {
          setImportStatus('Імпорт зупинено користувачем');
          break;
        }
        const batchNum = Math.floor(i / batchSize) + 1;
        setImportStatus(`Завантаження пачки ${batchNum} з ${totalBatches} (${importedCount}/${totalCount})...`);
        const chunk = productsToImport.slice(i, i + batchSize);

        await insertProductChunkWithInternals(chunk);

        importedCount += chunk.length;
        setImportStats({ current: importedCount, total: totalCount });
        setImportProgress(Math.min(99, Math.round((importedCount / totalCount) * 100)));

        // Gentle pacing pause to keep Firestore WebChannel stable on large catalogs
        if (i + batchSize < totalCount && !stopImportRef.current) {
          await new Promise((r) => setTimeout(r, 120));
        }
      }

      await invalidateProductsCache();
      setImportProgress(100);
      setImportStatus('Імпорт успішно завершено!');
      setPendingProductsToImport([]);
      setWipeBeforeImport(false);
      await refreshAllData();

      const parts: string[] = [];
      if (skippedExisting > 0) parts.push(`пропущено ${skippedExisting} вже наявних`);
      if (importDedupeSkipped > 0) parts.push(`пропущено ${importDedupeSkipped} дублів у файлі`);
      const extraNote = parts.length > 0 ? ` (${parts.join(', ')})` : '';

      setCatalogBanner({
        type: 'success',
        message: stopImportRef.current
          ? `Імпорт зупинено: збережено ${importedCount} з ${totalCount} товарів. Завантажте файл ще раз, щоб довантажити решту без дублів.`
          : `Готово! Імпортовано ${importedCount} товарів${extraNote}. Ціна закупівлі та місце на складі збережені в закритому розділі лише для вас.`,
      });
    } catch (batchErr: any) {
      console.error('Import error:', batchErr);
      const errMsg = String(batchErr?.message || '');
      const errCode = String(batchErr?.code || '').toLowerCase();

      if (importedCount > 0) {
        await invalidateProductsCache().catch(() => {});
        await refreshAllData().catch(() => {});
      }

      if (errMsg === 'IMPORT_ABORTED_BY_USER') {
        setCatalogBanner({
          type: 'info',
          message: `Імпорт зупинено: збережено ${importedCount} з ${totalCount} товарів. Повторне завантаження файлу автоматично довантажить лише решту без дублів.`,
        });
      } else if (errCode.includes('resource-exhausted') || errMsg.toLowerCase().includes('quota') || errMsg === 'FIRESTORE_COMMIT_TIMEOUT') {
        setCatalogBanner({
          type: 'error',
          message: `Завантаження зупинилось на ${importedCount} з ${totalCount} товарів (Firestore перевищив таймаут або денний ліміт 20 000 записів/добу). Уже додані товари збережені — просто завантажте файл ще раз пізніше, система автоматично довантажить лише решту ${totalCount - importedCount} шт без дублів.`,
        });
      } else {
        setCatalogBanner({
          type: 'error',
          message: `Імпорт зупинено на ${importedCount} з ${totalCount} через помилку: ${errMsg || 'невідома помилка'}.`,
        });
      }
    } finally {
      setIsImporting(false);
      setImportProgress(0);
      setImportStatus('');
      setDeleteProgressStats({ current: 0, total: 0 });
    }
  };

  const handleSmartImport = async (file: File) => {
    setCatalogBanner(null);
    setIsImporting(true);
    setImportProgress(0);
    setIsAiMapping(true);

    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const dataBuffer = evt.target?.result;
        if (!dataBuffer) throw new Error('Не вдалося прочитати файл');

        const workbook = XLSX.read(dataBuffer, { type: 'array' });
        const { rows: data } = extractBestSheetRows(workbook);

        if (data.length === 0) {
          setCatalogBanner({ type: 'error', message: 'Файл порожній.' });
          setIsImporting(false);
          setIsAiMapping(false);
          return;
        }

        const mapping = await getColumnMapping(data.slice(0, 10));

        if (!mapping || !mapping.name) {
          setCatalogBanner({
            type: 'error',
            message: 'Не вдалося автоматично розпізнати колонки. Спробуйте звичайний «Імпорт каталогу».',
          });
          setIsImporting(false);
          setIsAiMapping(false);
          return;
        }

        setDetectedMapping(mapping);
        setPendingImportData(data);
        setIsAiMapping(false);
      } catch (err) {
        console.error('Smart import error:', err);
        setCatalogBanner({ type: 'error', message: 'Помилка при аналізі структури файлу.' });
        setIsImporting(false);
        setIsAiMapping(false);
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const executeSmartImport = async () => {
    if (!pendingImportData || !detectedMapping) return;

    const hasSession = await ensureFirebaseAdminSession();
    if (!hasSession) {
      setCatalogBanner({
        type: 'error',
        message: 'Для смарт-імпорту увійдіть через Google-акаунт адміністратора (vajopyrto@gmail.com).',
      });
      return;
    }

    try {
      let currentCategory = "Загальне";
      const rawProducts: any[] = [];

      pendingImportData.forEach((p) => {
        const name = p[detectedMapping.name]?.toString().trim();
        if (!name || name === "" || name.includes('Позицій:')) return;

        const price = p[detectedMapping.price];
        let cleanPrice = 0;
        if (typeof price === 'number') {
          cleanPrice = Math.round(price * 100) / 100;
        } else if (typeof price === 'string' && price.trim() !== '') {
          const sanitized = price.replace(/[₴$€\s]/g, '').replace(',', '.');
          cleanPrice = Math.round((parseFloat(sanitized.replace(/[^0-9.]/g, '')) || 0) * 100) / 100;
        }

        const isCategoryMarker = name.startsWith('▶') || name.startsWith('►') || name.startsWith('•') || name.startsWith('⁃') || name.startsWith('>');
        const hasExplicitCategoryColumn = !!detectedMapping.category;

        if (isCategoryMarker || (!hasExplicitCategoryColumn && name && (isNaN(cleanPrice) || cleanPrice <= 0))) {
          const potentialCat = name.replace(/^[▶►•⁃>\s]+/, '').trim();
          if (potentialCat.length > 2 && potentialCat.length < 100) {
            currentCategory = potentialCat;
            return;
          }
        }

        if (name && !isNaN(cleanPrice) && cleanPrice > 0) {
          const catVal = detectedMapping.category ? p[detectedMapping.category] : undefined;
          const typeVal = detectedMapping.type ? p[detectedMapping.type] : undefined;
          const descVal = detectedMapping.description && detectedMapping.description !== detectedMapping.name ? p[detectedMapping.description] : undefined;
          const artVal = detectedMapping.article ? p[detectedMapping.article] : undefined;
          const brandVal = detectedMapping.brand ? p[detectedMapping.brand] : undefined;
          const stockVal = detectedMapping.stock ? p[detectedMapping.stock] : undefined;
          const imgVal = detectedMapping.image ? p[detectedMapping.image] : undefined;
          const purchaseVal = detectedMapping.purchase_price ? p[detectedMapping.purchase_price] : undefined;
          const warehouseVal = detectedMapping.warehouse_location ? p[detectedMapping.warehouse_location] : undefined;

          const initialType = inferProductTypeFromText(name, typeVal, catVal || currentCategory);
          const { cleanName, finalType: resolvedType } = cleanProductNameAndType(name, initialType);

          rawProducts.push({
            name: cleanName,
            price: cleanPrice,
            purchase_price: purchaseVal,
            warehouse_location: warehouseVal,
            category: catVal?.toString().trim() || (resolvedType === 'plumbing' && currentCategory === 'Загальне' ? 'Сантехніка' : currentCategory),
            description: descVal?.toString() || (artVal ? `Артикул: ${artVal}` : ''),
            image_url: imgVal?.toString() || '',
            stock: parseStockValue(stockVal),
            type: resolvedType,
            brand: brandVal?.toString() || '',
            article: artVal?.toString() || ''
          });
        }
      });

      const { uniqueList: rawUniqueProducts, skippedDupes } = prepareNormalizedImportList(rawProducts);
      const { toImport: processedProducts, skippedExisting } = filterOutExistingProducts(rawUniqueProducts);

      if (processedProducts.length === 0) {
        setCatalogBanner({
          type: 'info',
          message:
            skippedExisting > 0
              ? `Усі ${skippedExisting} товарів уже присутні в каталозі.`
              : 'Не знайдено товарів за цією схемою.',
        });
        setPendingImportData(null);
        setDetectedMapping(null);
        return;
      }

      setImportProgress(0);
      setImportStats({ current: 0, total: processedProducts.length });
      setDeleteProgressStats({ current: 0, total: 0 });
      setImportStatus('Готуємо дані для завантаження в Firestore...');
      setShouldStopImport(false);
      stopImportRef.current = false;

      let importedCount = 0;
      const batchSize = 100;
      const totalBatches = Math.ceil(processedProducts.length / batchSize);

      for (let i = 0; i < processedProducts.length; i += batchSize) {
        if (stopImportRef.current) {
          setImportStatus('Імпорт зупинено користувачем');
          break;
        }
        const batchNum = Math.floor(i / batchSize) + 1;
        setImportStatus(`Завантаження пачки ${batchNum} з ${totalBatches} (${importedCount}/${processedProducts.length})...`);
        const chunk = processedProducts.slice(i, i + batchSize);
        await insertProductChunkWithInternals(chunk);

        importedCount += chunk.length;
        setImportStats({ current: importedCount, total: processedProducts.length });
        setImportProgress(Math.min(100, Math.round((importedCount / processedProducts.length) * 100)));

        if (i + batchSize < processedProducts.length && !stopImportRef.current) {
          await new Promise((r) => setTimeout(r, 120));
        }
      }

      await invalidateProductsCache();
      setPendingImportData(null);
      setDetectedMapping(null);
      await refreshAllData();

      const notes: string[] = [];
      if (skippedExisting > 0) notes.push(`пропущено ${skippedExisting} вже наявних`);
      if (skippedDupes > 0) notes.push(`пропущено ${skippedDupes} дублів`);
      const extraNote = notes.length > 0 ? ` (${notes.join(', ')})` : '';
      setCatalogBanner({
        type: 'success',
        message: `Смарт-імпорт завершено! Додано ${importedCount} товарів${extraNote}. Приватні дані закупівлі та складу доступні тільки вам.`,
      });
    } catch (err: any) {
      console.error('Final smart import error:', err);
      const errMsg = String(err?.message || '');
      await invalidateProductsCache().catch(() => {});
      await refreshAllData().catch(() => {});
      setCatalogBanner({
        type: errMsg === 'IMPORT_ABORTED_BY_USER' ? 'info' : 'error',
        message:
          errMsg === 'IMPORT_ABORTED_BY_USER'
            ? 'Смарт-імпорт зупинено. Уже додані товари збережені — повторний запуск довантажить решту без дублів.'
            : errMsg === 'FIRESTORE_COMMIT_TIMEOUT'
            ? 'Firestore перевищив час очікування або денний ліміт записів. Уже завантажені товари збережені — повторіть пізніше для довантаження решти.'
            : `Помилка смарт-імпорту: ${errMsg || 'невідома помилка'}`,
      });
    } finally {
      setIsImporting(false);
      setImportProgress(0);
      setImportStatus('');
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col md:flex-row relative">
      {/* Mobile Top Header */}
      <header className="md:hidden flex items-center justify-between bg-white border-b border-gray-200 px-5 py-4 sticky top-0 z-[80]">
        <div className="flex items-center space-x-3">
          <button 
            onClick={() => setIsMobileMenuOpen(true)}
            className="p-2 text-gray-500 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-all"
            type="button"
          >
            <Menu size={22} />
          </button>
          <div className="flex items-center gap-2">
            <BrandLogo variant="full" surface="light" imgClassName="h-5 w-auto" />
            <span className="text-[10px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-50 text-blue-600">Admin</span>
          </div>
        </div>
        <div className="flex items-center space-x-2">
          <span className="flex h-2.5 w-2.5 relative">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
          </span>
          <span className="text-xs font-bold text-gray-500">Live</span>
        </div>
      </header>

      {/* Mobile Sticky Tab Navigation */}
      <div className="md:hidden sticky top-[69px] z-[79] bg-white border-b border-gray-100 px-4 py-2.5 flex items-center gap-1.5 overflow-x-auto scrollbar-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <button
          onClick={() => setActiveTab('dashboard')}
          className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-black shrink-0 transition-all ${
            activeTab === 'dashboard' ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/10' : 'bg-gray-50 text-gray-500 hover:bg-gray-100'
          }`}
        >
          <LayoutDashboard size={14} />
          <span>Дашборд</span>
        </button>
        <button
          onClick={() => setActiveTab('products')}
          className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-black shrink-0 transition-all ${
            activeTab === 'products' ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/10' : 'bg-gray-50 text-gray-500 hover:bg-gray-100'
          }`}
        >
          <Package size={14} />
          <span>Товари</span>
        </button>
        <button
          onClick={() => setActiveTab('orders')}
          className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-black shrink-0 transition-all ${
            activeTab === 'orders' ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/10' : 'bg-gray-50 text-gray-500 hover:bg-gray-100'
          }`}
        >
          <ShoppingBag size={14} />
          <span>Замовлення</span>
        </button>
        <button
          onClick={() => setActiveTab('blog')}
          className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-black shrink-0 transition-all ${
            activeTab === 'blog' ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/10' : 'bg-gray-50 text-gray-500 hover:bg-gray-100'
          }`}
        >
          <BookOpen size={14} />
          <span>Блог</span>
        </button>
        <button
          onClick={() => setActiveTab('content' as any)}
          className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-black shrink-0 transition-all ${
            activeTab === ('content' as any) ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/10' : 'bg-gray-50 text-gray-500 hover:bg-gray-100'
          }`}
        >
          <Edit size={14} />
          <span>Контент</span>
        </button>
        <button
          onClick={() => setActiveTab('settings')}
          className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-black shrink-0 transition-all ${
            activeTab === 'settings' ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/10' : 'bg-gray-50 text-gray-500 hover:bg-gray-100'
          }`}
        >
          <Settings size={14} />
          <span>Налаштування</span>
        </button>
        <button
          onClick={() => setActiveTab('diagnostics')}
          className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-black shrink-0 transition-all ${
            activeTab === 'diagnostics' ? 'bg-red-600 text-white shadow-sm shadow-red-600/10' : 'bg-gray-50 text-gray-500 hover:bg-gray-100'
          }`}
        >
          <AlertTriangle size={14} />
          <span>Діагностика</span>
        </button>
        <button
          onClick={() => setActiveTab('chat')}
          className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-black shrink-0 transition-all ${
            activeTab === 'chat' ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/10' : 'bg-gray-50 text-gray-500 hover:bg-gray-100'
          }`}
        >
          <MessageSquare size={14} />
          <span>Онлайн Чат</span>
        </button>
        <button
          onClick={() => setActiveTab('ai_photos')}
          className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-black shrink-0 transition-all ${
            activeTab === 'ai_photos' ? 'bg-purple-600 text-white shadow-sm shadow-purple-600/10' : 'bg-purple-50 text-purple-700 hover:bg-purple-100'
          }`}
        >
          <Sparkles size={14} className="text-amber-400 animate-pulse" />
          <span>AI Фото</span>
        </button>
      </div>

      {/* Mobile Sidebar Slider Drawer */}
      <AnimatePresence>
        {isMobileMenuOpen && (
          <>
            {/* Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsMobileMenuOpen(false)}
              className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[140] md:hidden"
            />
            {/* Drawer */}
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              className="fixed inset-y-0 left-0 w-72 bg-white z-[150] p-6 flex flex-col shadow-2xl md:hidden overflow-y-auto"
            >
              <div className="flex items-center justify-between mb-8 pb-4 border-b border-gray-100">
                <div className="flex items-center gap-2">
                  <BrandLogo variant="full" surface="light" imgClassName="h-[22px] w-auto" />
                  <span className="text-[10px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-50 text-blue-600">Admin</span>
                </div>
                <button 
                  onClick={() => setIsMobileMenuOpen(false)} 
                  className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-50 rounded-xl transition-all"
                >
                  <X size={20} />
                </button>
              </div>
              
              <nav className="space-y-1.5 flex-1 overflow-y-auto">
                <button 
                  onClick={() => { setActiveTab('dashboard'); setIsMobileMenuOpen(false); }}
                  className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
                    activeTab === 'dashboard' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
                  }`}
                >
                  <LayoutDashboard size={20} />
                  <span>Дашборд</span>
                </button>
                <button 
                  onClick={() => { setActiveTab('products'); setIsMobileMenuOpen(false); }}
                  className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
                    activeTab === 'products' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
                  }`}
                >
                  <Package size={20} />
                  <span>Товари</span>
                </button>
                <button 
                  onClick={() => { setActiveTab('orders'); setIsMobileMenuOpen(false); }}
                  className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
                    activeTab === 'orders' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
                  }`}
                >
                  <ShoppingBag size={20} />
                  <span>Замовлення</span>
                </button>
                <button 
                  onClick={() => { setActiveTab('blog'); setIsMobileMenuOpen(false); }}
                  className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
                    activeTab === 'blog' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
                  }`}
                >
                  <BookOpen size={20} />
                  <span>Блог</span>
                </button>
                <button 
                  onClick={() => { setActiveTab('content' as any); setIsMobileMenuOpen(false); }}
                  className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
                    activeTab === ('content' as any) ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
                  }`}
                >
                  <Edit size={20} />
                  <span>Контент</span>
                </button>
                <button 
                  onClick={() => { setActiveTab('chat'); setIsMobileMenuOpen(false); }}
                  className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
                    activeTab === 'chat' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
                  }`}
                >
                  <MessageSquare size={20} />
                  <span>Онлайн Чат</span>
                </button>
                <button 
                  onClick={() => { setActiveTab('ai_photos'); setIsMobileMenuOpen(false); }}
                  className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
                    activeTab === 'ai_photos' ? 'bg-purple-50 text-purple-600' : 'text-gray-500 hover:bg-gray-50'
                  }`}
                >
                  <Sparkles size={20} className="text-amber-500" />
                  <span>AI Фото-Студія</span>
                </button>
              </nav>
              
              <div className="mt-8 space-y-1.5 pt-4 border-t border-gray-100">
                <button 
                  onClick={() => { setActiveTab('settings'); setIsMobileMenuOpen(false); }}
                  className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
                    activeTab === 'settings' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
                  }`}
                >
                  <Settings size={20} />
                  <span>Налаштування</span>
                </button>
                <button 
                  onClick={() => { setActiveTab('diagnostics'); setIsMobileMenuOpen(false); }}
                  className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
                    activeTab === 'diagnostics' ? 'bg-red-50 text-red-600' : 'text-gray-400 hover:bg-gray-50'
                  }`}
                >
                  <AlertTriangle size={20} />
                  <span>Діагностика БД</span>
                </button>
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      {/* Desktop Sidebar (Persistent) */}
      <aside className="hidden md:flex w-64 bg-white border-r border-gray-200 p-6 flex-col shrink-0 min-h-screen sticky top-0 h-screen overflow-y-auto">
        <div className="mb-10 flex flex-col gap-1.5">
          <BrandLogo variant="full" surface="light" imgClassName="h-6 w-auto" />
          <span className="text-[11px] font-bold uppercase tracking-widest text-slate-400">Панель керування</span>
        </div>
        <nav className="space-y-2 flex-1">
          <button 
            onClick={() => setActiveTab('dashboard')}
            className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
              activeTab === 'dashboard' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
            }`}
          >
            <LayoutDashboard size={20} />
            <span>Дашборд</span>
          </button>
          <button 
            onClick={() => setActiveTab('products')}
            className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
              activeTab === 'products' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
            }`}
          >
            <Package size={20} />
            <span>Товари</span>
          </button>
          <button 
            onClick={() => setActiveTab('orders')}
            className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
              activeTab === 'orders' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
            }`}
          >
            <ShoppingBag size={20} />
            <span>Замовлення</span>
          </button>
          <button 
            onClick={() => setActiveTab('blog')}
            className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
              activeTab === 'blog' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
            }`}
          >
            <BookOpen size={20} />
            <span>Блог</span>
          </button>
          <button 
            onClick={() => setActiveTab('content' as any)}
            className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
              activeTab === ('content' as any) ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
            }`}
          >
            <Edit size={20} />
            <span>Контент</span>
          </button>
          <button 
            onClick={() => setActiveTab('chat')}
            className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
              activeTab === 'chat' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
            }`}
          >
            <MessageSquare size={20} />
            <span>Онлайн Чат</span>
          </button>
          <button 
            onClick={() => setActiveTab('ai_photos')}
            className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
              activeTab === 'ai_photos' ? 'bg-purple-50 text-purple-600' : 'text-gray-500 hover:bg-gray-50'
            }`}
          >
            <Sparkles size={20} className="text-amber-500" />
            <span>AI Фото-Студія</span>
          </button>
        </nav>
        <div className="mt-8 space-y-2 border-t border-gray-150 pt-4">
          <button 
            onClick={() => setActiveTab('settings')}
            className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
              activeTab === 'settings' ? 'bg-blue-50 text-blue-600' : 'text-gray-500 hover:bg-gray-50'
            }`}
          >
            <Settings size={20} />
            <span>Налаштування</span>
          </button>
          <button 
            onClick={() => setActiveTab('diagnostics')}
            className={`w-full flex items-center space-x-3 px-4 py-3 rounded-xl font-bold transition-all ${
              activeTab === 'diagnostics' ? 'bg-red-50 text-red-600' : 'text-gray-400 hover:bg-gray-50'
            }`}
          >
            <AlertTriangle size={20} />
            <span>Діагностика БД</span>
          </button>
        </div>
      </aside>

      {/* AI Mapping Confirmation Modal */}
      <AnimatePresence>
        {detectedMapping && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl max-w-md w-full p-6 border border-gray-100 dark:border-gray-700"
            >
              <div className="flex items-center gap-3 mb-4 text-purple-600">
                <Sparkles size={24} />
                <h3 className="text-xl font-bold">Знайдено структуру колонок</h3>
              </div>
              
              <p className="text-gray-600 dark:text-gray-400 mb-6">
                Система автоматично визначила відповідність полів. Перевірте колонки:
              </p>
              
              <div className="space-y-2.5 mb-6">
                <div className="flex justify-between p-2 bg-gray-50 dark:bg-gray-900/50 rounded-lg text-sm">
                  <span className="text-gray-500">Назва:</span>
                  <span className="font-medium">{detectedMapping.name || 'Не знайдено'}</span>
                </div>
                <div className="flex justify-between p-2 bg-gray-50 dark:bg-gray-900/50 rounded-lg text-sm">
                  <span className="text-gray-500">Ціна продажу (на сайті):</span>
                  <span className="font-medium">{detectedMapping.price || 'Не знайдено'}</span>
                </div>
                <div className="flex justify-between p-2 bg-gray-50 dark:bg-gray-900/50 rounded-lg text-sm">
                  <span className="text-gray-500">Розділ (Авто / Сантехніка):</span>
                  <span className="font-medium">{detectedMapping.type || 'Автовизначення'}</span>
                </div>
                <div className="flex justify-between p-2 bg-gray-50 dark:bg-gray-900/50 rounded-lg text-sm">
                  <span className="text-gray-500">Категорія:</span>
                  <span className="font-medium">{detectedMapping.category || 'Не знайдено'}</span>
                </div>
                <div className="flex justify-between p-2 bg-gray-50 dark:bg-gray-900/50 rounded-lg text-sm">
                  <span className="text-gray-500">Артикул:</span>
                  <span className="font-medium">{detectedMapping.article || 'Не знайдено'}</span>
                </div>
                <div className="flex justify-between p-2 bg-gray-50 dark:bg-gray-900/50 rounded-lg text-sm">
                  <span className="text-gray-500">Фото (URL):</span>
                  <span className="font-medium">{detectedMapping.image || 'Не знайдено'}</span>
                </div>
                <div className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-amber-800 dark:text-amber-300">
                    <Lock size={12} />
                    <span>Приватні поля (тільки адмін)</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-amber-900/80 dark:text-amber-200/80">Ціна закупівлі:</span>
                    <span className="font-bold text-amber-950 dark:text-amber-100">{detectedMapping.purchase_price || 'Не знайдено'}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-amber-900/80 dark:text-amber-200/80">Місце на складі:</span>
                    <span className="font-bold text-amber-950 dark:text-amber-100">{detectedMapping.warehouse_location || 'Не знайдено'}</span>
                  </div>
                  <p className="text-[11px] text-amber-800/80 dark:text-amber-300/80 leading-snug pt-0.5">
                    Ці дві колонки зберігаються окремо і повністю приховані від покупців на сайті.
                  </p>
                </div>
              </div>

              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setDetectedMapping(null);
                    setPendingImportData(null);
                    setIsImporting(false);
                  }}
                  className="flex-1 px-4 py-2 border border-gray-200 dark:border-gray-700 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                >
                  Скасувати
                </button>
                <button
                  onClick={executeSmartImport}
                  className="flex-1 px-4 py-2 bg-purple-600 text-white rounded-xl hover:bg-purple-700 transition-colors font-medium"
                >
                  Почати імпорт
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Regular Import Confirmation Modal */}
      <AnimatePresence>
        {isConfirmingRegularImport && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl max-w-md w-full p-6 border border-gray-100 dark:border-gray-700"
            >
              <div className="flex items-center gap-3 mb-4 text-blue-600">
                <Upload size={24} />
                <h3 className="text-xl font-bold">Підтвердження імпорту</h3>
              </div>

              <div className="space-y-3 mb-5">
                <p className="text-gray-600 dark:text-gray-400 font-medium text-sm">
                  Підготовлено <span className="font-black text-gray-900 dark:text-white px-2 py-0.5 bg-blue-50 dark:bg-blue-900/30 rounded-lg">{pendingProductsToImport.length}</span> унікальних товарів до завантаження в Firestore.
                </p>

                <div className="grid grid-cols-4 gap-2 text-center bg-gray-50 dark:bg-gray-900/50 p-3 rounded-xl border border-gray-100 dark:border-gray-700">
                  <div>
                    <div className="text-[10px] font-bold text-gray-400 uppercase">Авто</div>
                    <div className="text-sm font-black text-blue-600">
                      {pendingProductsToImport.filter((p) => p.type !== 'plumbing').length}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold text-gray-400 uppercase">Сантехніка</div>
                    <div className="text-sm font-black text-indigo-600">
                      {pendingProductsToImport.filter((p) => p.type === 'plumbing').length}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold text-gray-400 uppercase">Категорій</div>
                    <div className="text-sm font-black text-purple-600">
                      {new Set(pendingProductsToImport.map((p) => p.category).filter(Boolean)).size}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold text-gray-400 uppercase">З фото</div>
                    <div className="text-sm font-black text-emerald-600">
                      {pendingProductsToImport.filter((p) => Boolean(p.image_url)).length}
                    </div>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-amber-800 dark:text-amber-300">
                    <Lock size={12} />
                    <span>Тільки для адміна (на сайті приховано)</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-center">
                    <div className="bg-white/80 dark:bg-gray-900/40 rounded-lg py-1.5 px-2 border border-amber-200/70">
                      <div className="text-[10px] font-bold text-amber-700/80 uppercase">Ціна закупівлі</div>
                      <div className="text-sm font-black text-amber-900 dark:text-amber-200">
                        {pendingProductsToImport.filter((p) => p._privatePurchasePrice !== null && p._privatePurchasePrice !== undefined).length}
                      </div>
                    </div>
                    <div className="bg-white/80 dark:bg-gray-900/40 rounded-lg py-1.5 px-2 border border-amber-200/70">
                      <div className="text-[10px] font-bold text-amber-700/80 uppercase">Місце на складі</div>
                      <div className="text-sm font-black text-amber-900 dark:text-amber-200">
                        {pendingProductsToImport.filter((p) => Boolean(p._privateWarehouseLocation)).length}
                      </div>
                    </div>
                  </div>
                  <p className="text-[11px] text-amber-800/85 dark:text-amber-300/85 leading-snug">
                    Закупівельна ціна та складське місце зберігаються в закритій колекції — бачите їх лише ви в адмінці.
                  </p>
                </div>

                {importDedupeSkipped > 0 && (
                  <div className="text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-3 py-2 rounded-xl">
                    Автоматично пропущено {importDedupeSkipped} дублів усередині файлу.
                  </div>
                )}

                {totalProductsCount > 0 && !wipeBeforeImport && (() => {
                  const { toImport, skippedExisting } = filterOutExistingProducts(pendingProductsToImport);
                  return (
                    <label className="flex items-start gap-2.5 p-3 rounded-xl border border-emerald-200 bg-emerald-50/75 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={skipExistingInDb}
                        onChange={(e) => setSkipExistingInDb(e.target.checked)}
                        className="mt-0.5 rounded border-emerald-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      <span className="text-xs font-bold text-emerald-900 leading-snug">
                        Пропустити вже наявні в базі ({skippedExisting} шт) — довантажити лише відсутні ({toImport.length} шт)
                      </span>
                    </label>
                  );
                })()}

                {totalProductsCount > 0 && (
                  <label className="flex items-start gap-2.5 p-3 rounded-xl border border-red-200 bg-red-50/70 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={wipeBeforeImport}
                      onChange={(e) => setWipeBeforeImport(e.target.checked)}
                      className="mt-0.5 rounded border-red-300 text-red-600 focus:ring-red-500"
                    />
                    <span className="text-xs font-bold text-red-800 leading-snug">
                      Очистити старі товари ({totalProductsCount} шт) перед імпортом нового прайсу
                    </span>
                  </label>
                )}
              </div>

              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setIsConfirmingRegularImport(false);
                    setPendingProductsToImport([]);
                    setWipeBeforeImport(false);
                    setIsImporting(false);
                  }}
                  className="flex-1 px-4 py-3 border border-gray-200 dark:border-gray-700 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors font-bold text-gray-500 cursor-pointer"
                >
                  Скасувати
                </button>
                <button
                  onClick={executeRegularImport}
                  className="flex-1 px-4 py-3 bg-blue-600 text-white rounded-xl hover:bg-blue-700 transition-all font-bold shadow-lg shadow-blue-200 active:scale-95 cursor-pointer"
                >
                  Почати імпорт
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* AI Processing Modal */}
      <AnimatePresence>
        {isAiMapping && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              className="bg-white dark:bg-gray-800 rounded-2xl p-8 text-center max-w-sm w-full shadow-2xl"
            >
              <div className="relative w-20 h-20 mx-auto mb-6">
                <motion.div
                  animate={{ rotate: 360 }}
                  transition={{ duration: 2, repeat: Infinity, ease: "linear" }}
                  className="absolute inset-0 border-4 border-purple-100 dark:border-purple-900/30 rounded-full"
                />
                <motion.div
                  animate={{ rotate: -360 }}
                  transition={{ duration: 3, repeat: Infinity, ease: "linear" }}
                  className="absolute inset-0 border-t-4 border-purple-600 rounded-full"
                />
                <div className="absolute inset-0 flex items-center justify-center text-purple-600">
                  <Sparkles size={32} />
                </div>
              </div>
              <h3 className="text-xl font-bold mb-2">Авто-аналіз файлу...</h3>
              <p className="text-gray-500 dark:text-gray-400">
                Зачекайте, ми визначаємо структуру вашої таблиці
              </p>
            </motion.div>
          </div>
        )}
      </AnimatePresence>


      <AnimatePresence>
        {dedupeModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => !dedupeScanning && !dedupeDeleting && setDedupeModalOpen(false)}
              className="absolute inset-0 bg-gray-900/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 16 }}
              className="relative w-full max-w-lg bg-white rounded-[28px] p-6 sm:p-8 shadow-2xl overflow-hidden"
            >
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg sm:text-xl font-black text-gray-900">Очищення дублікатів у базі</h3>
                <button
                  type="button"
                  disabled={dedupeScanning || dedupeDeleting}
                  onClick={() => setDedupeModalOpen(false)}
                  className="p-2 text-gray-400 hover:text-gray-600 disabled:opacity-40"
                >
                  <X size={20} />
                </button>
              </div>

              {dedupeScanning ? (
                <div className="py-10 text-center space-y-3">
                  <div className="w-10 h-10 border-4 border-amber-500 border-t-transparent rounded-full animate-spin mx-auto" />
                  <p className="text-sm font-bold text-gray-700">Сканування всіх товарів у Firestore...</p>
                  <p className="text-xs text-gray-400">Визначаємо однакові артикули та назви, зберігаючи найкращі картки</p>
                </div>
              ) : dedupeError ? (
                <div className="space-y-4">
                  <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs sm:text-sm leading-relaxed">
                    {dedupeError}
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setDedupeModalOpen(false)}
                      className="px-4 py-2.5 bg-gray-100 text-gray-700 rounded-xl text-xs font-bold hover:bg-gray-200"
                    >
                      Закрити
                    </button>
                    <a
                      href={getFirestoreConsoleUrl()}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-4 py-2.5 bg-amber-500 text-white rounded-xl text-xs font-bold hover:bg-amber-600"
                    >
                      Firestore Console
                    </a>
                  </div>
                </div>
              ) : dedupeReport ? (
                <div className="space-y-4">
                  {/* Database Breakdown (Auto vs Plumbing + Import dates) */}
                  <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-slate-700">
                      <span>Склад бази:</span>
                      <span className="tabular-nums">
                        Авто: {dedupeReport.autoCount.toLocaleString('uk-UA')} · Сантехніка: {dedupeReport.plumbingCount.toLocaleString('uk-UA')}
                      </span>
                    </div>
                    {dedupeReport.dateBatches.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-200/60">
                        {dedupeReport.dateBatches.map(b => (
                          <span key={b.date} className="px-2 py-0.5 bg-white border border-slate-200 rounded-lg text-[11px] text-slate-600 tabular-nums">
                            {b.date}: <strong>{b.count.toLocaleString('uk-UA')}</strong>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Mode Selector */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 p-1 bg-slate-100 rounded-xl text-[11px] font-bold">
                    <button
                      type="button"
                      disabled={dedupeDeleting}
                      onClick={() => {
                        setDedupeMode('smart');
                        computeDedupeReport(dedupeRawDocs, 'smart');
                      }}
                      className={`py-2 px-2 rounded-lg transition-all cursor-pointer ${
                        dedupeMode === 'smart' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                      }`}
                    >
                      Розумний
                    </button>
                    <button
                      type="button"
                      disabled={dedupeDeleting}
                      onClick={() => {
                        setDedupeMode('name');
                        computeDedupeReport(dedupeRawDocs, 'name');
                      }}
                      className={`py-2 px-2 rounded-lg transition-all cursor-pointer ${
                        dedupeMode === 'name' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                      }`}
                    >
                      За назвою
                    </button>
                    <button
                      type="button"
                      disabled={dedupeDeleting}
                      onClick={() => {
                        setDedupeMode('article');
                        computeDedupeReport(dedupeRawDocs, 'article');
                      }}
                      className={`py-2 px-2 rounded-lg transition-all cursor-pointer ${
                        dedupeMode === 'article' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                      }`}
                    >
                      За артикулом
                    </button>
                    <button
                      type="button"
                      disabled={dedupeDeleting}
                      onClick={() => {
                        setDedupeMode('strict');
                        computeDedupeReport(dedupeRawDocs, 'strict');
                      }}
                      className={`py-2 px-2 rounded-lg transition-all cursor-pointer ${
                        dedupeMode === 'strict' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                      }`}
                    >
                      Точні (+ціна)
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-2.5 text-center">
                    <div className="p-3 bg-gray-50 rounded-2xl border border-gray-100">
                      <div className="text-[11px] font-bold text-gray-400">Всього</div>
                      <div className="text-lg font-black text-gray-900 tabular-nums">{dedupeReport.totalScanned}</div>
                    </div>
                    <div className="p-3 bg-emerald-50 rounded-2xl border border-emerald-100">
                      <div className="text-[11px] font-bold text-emerald-600">Унікальних</div>
                      <div className="text-lg font-black text-emerald-700 tabular-nums">{dedupeReport.uniqueCount}</div>
                    </div>
                    <div className="p-3 bg-rose-50 rounded-2xl border border-rose-100">
                      <div className="text-[11px] font-bold text-rose-600">Дублікатів</div>
                      <div className="text-lg font-black text-rose-700 tabular-nums">{dedupeReport.duplicateCount}</div>
                    </div>
                  </div>

                  {dedupeMode === 'article' && (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-2xl text-[11px] text-amber-900 font-semibold leading-relaxed">
                      Увага: режим «За артикулом» об’єднує всі товари з однаковим артикулом, навіть якщо їхні назви різні (наприклад, різні модифікації запчастини). Для безпечного очищення використовуйте «Розумний» або «За назвою».
                    </div>
                  )}

                  {dedupeReport.duplicateCount === 0 ? (
                    <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs sm:text-sm text-emerald-800 font-semibold text-center leading-relaxed">
                      Повторних товарів не знайдено — усі {dedupeReport.totalScanned.toLocaleString('uk-UA')} позицій у базі мають різні назви та характеристики (Авто: {dedupeReport.autoCount.toLocaleString('uk-UA')}, Сантехніка: {dedupeReport.plumbingCount.toLocaleString('uk-UA')}).
                    </div>
                  ) : (
                    <>
                      {dedupeReport.sampleNames.length > 0 && (
                        <div className="bg-gray-50 border border-gray-100 rounded-2xl p-3.5 space-y-1.5 max-h-48 overflow-y-auto">
                          <div className="text-[11px] font-bold text-gray-500 uppercase">Приклади пар (Залишиться ➔ Видалиться):</div>
                          <ul className="text-xs text-gray-700 space-y-1.5 list-disc pl-4">
                            {dedupeReport.sampleNames.map((n, idx) => (
                              <li key={idx} className="leading-snug">{n}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {dedupeDeleting && (
                        <div className="space-y-1.5">
                          <div className="flex justify-between text-xs font-bold text-gray-600">
                            <span>Видалення дублікатів...</span>
                            <span>{dedupeProgress}%</span>
                          </div>
                          <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                            <div className="h-full bg-rose-500 transition-all" style={{ width: `${dedupeProgress}%` }} />
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  <div className="flex gap-3 pt-1">
                    <button
                      type="button"
                      disabled={dedupeDeleting}
                      onClick={() => setDedupeModalOpen(false)}
                      className="flex-1 py-3 bg-gray-100 text-gray-700 rounded-xl font-bold text-xs sm:text-sm hover:bg-gray-200 disabled:opacity-50"
                    >
                      Скасувати
                    </button>
                    {dedupeReport.duplicateCount > 0 && (
                      <button
                        type="button"
                        disabled={dedupeDeleting}
                        onClick={handleExecuteDeduplication}
                        className="flex-1 py-3 bg-rose-600 text-white rounded-xl font-bold text-xs sm:text-sm hover:bg-rose-700 disabled:opacity-50"
                      >
                        {dedupeDeleting ? `Видалення ${dedupeProgress}%` : `Видалити ${dedupeReport.duplicateCount} дублів`}
                      </button>
                    )}
                  </div>
                </div>
              ) : null}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AdminPhotoMaintenanceModal
        isOpen={photoMaintenanceOpen}
        onClose={() => setPhotoMaintenanceOpen(false)}
        onCompleted={refreshAllData}
      />

      <AnimatePresence>
        {isConfirmingDeleteAll && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsConfirmingDeleteAll(false)}
              className="absolute inset-0 bg-gray-900/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-md bg-white rounded-[32px] p-8 shadow-2xl overflow-hidden"
            >
              <div className="absolute top-4 right-4">
                <button 
                  onClick={() => setIsConfirmingDeleteAll(false)}
                  className="p-2 text-gray-400 hover:text-gray-600 transition-colors cursor-pointer"
                >
                  <X size={20} />
                </button>
              </div>
              
              <div className="flex flex-col items-center text-center">
                <div className="w-16 h-16 bg-red-50 text-red-500 rounded-2xl flex items-center justify-center mb-5">
                  <AlertTriangle size={32} />
                </div>
                
                <h3 className="text-2xl font-black text-gray-900 mb-2">Очистити весь каталог?</h3>
                <p className="text-sm text-gray-500 mb-4 leading-relaxed">
                  Буде безповоротно видалено <span className="font-bold text-gray-900">ВСІ товари ({totalProductsCount})</span> із Firestore та очищено всі локальні кеші. Після цього сайт буде готовий до чистого імпорту нового прайсу.
                </p>

                {!isFirebaseAdminSignedIn() && (
                  <div className="w-full mb-5 p-3 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-800 font-semibold">
                    Потрібен вхід через Google-акаунт адміністратора (vajopyrto@gmail.com) — при натисканні відкриється вікно авторизації.
                  </div>
                )}
                
                <div className="flex w-full space-x-3 mt-2">
                  <button
                    onClick={() => setIsConfirmingDeleteAll(false)}
                    className="flex-1 py-3.5 bg-gray-100 text-gray-600 rounded-2xl font-bold hover:bg-gray-200 transition-all cursor-pointer"
                  >
                    Скасувати
                  </button>
                  <button
                    onClick={handleDeleteAllProducts}
                    className="flex-1 py-3.5 bg-red-600 text-white rounded-2xl font-bold shadow-lg shadow-red-200 hover:bg-red-700 transition-all cursor-pointer"
                  >
                    Видалити все
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {productToDelete && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setProductToDelete(null)}
              className="absolute inset-0 bg-gray-900/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-md bg-white rounded-[32px] p-8 shadow-2xl overflow-hidden"
            >
              <div className="absolute top-4 right-4">
                <button 
                  onClick={() => setProductToDelete(null)}
                  className="p-2 text-gray-400 hover:text-gray-600 transition-colors"
                >
                  <X size={20} />
                </button>
              </div>
              
              <div className="flex flex-col items-center text-center">
                <div className="w-16 h-16 bg-red-50 text-red-500 rounded-2xl flex items-center justify-center mb-6">
                  <AlertTriangle size={32} />
                </div>
                
                <h3 className="text-2xl font-black text-gray-900 mb-2">Ви впевнені?</h3>
                <p className="text-gray-500 mb-8">
                  Ви збираєтеся видалити товар <span className="font-bold text-gray-900">"{productToDelete.name}"</span>. Цю дію неможливо буде скасувати.
                </p>
                
                <div className="flex w-full space-x-4">
                  <button
                    onClick={() => setProductToDelete(null)}
                    className="flex-1 py-4 bg-gray-100 text-gray-600 rounded-2xl font-bold hover:bg-gray-200 transition-all"
                  >
                    Скасувати
                  </button>
                  <button
                    onClick={handleConfirmDelete}
                    className="flex-1 py-4 bg-red-500 text-white rounded-2xl font-bold shadow-lg shadow-red-200 hover:bg-red-600 transition-all"
                  >
                    Видалити
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Real-time Order Notification */}
      <AnimatePresence>
        {newOrderNotification && (
          <motion.div 
            initial={{ opacity: 0, y: -100, x: '-50%' }}
            animate={{ opacity: 1, y: 32, x: '-50%' }}
            exit={{ opacity: 0, y: -100, x: '-50%' }}
            className="fixed top-0 left-1/2 z-[300] w-full max-w-md px-4"
          >
            <div className="bg-white dark:bg-gray-800 rounded-3xl shadow-2xl border border-blue-500/30 overflow-hidden ring-1 ring-blue-500/20">
              <div className="p-6 flex items-start space-x-4">
                <div className="bg-blue-600 p-3 rounded-2xl text-white shadow-lg shadow-blue-500/30 animate-bounce">
                  <Bell size={24} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between mb-1">
                    <h3 className="text-lg font-black text-gray-900 dark:text-white">Нове замовлення!</h3>
                    <span className="text-[10px] font-black uppercase text-blue-600 bg-blue-50 px-2 py-0.5 rounded">Зараз</span>
                  </div>
                  <p className="text-sm text-gray-600 dark:text-gray-400 font-bold mb-1">
                    Від: {newOrderNotification.phone}
                  </p>
                  <p className="text-xs text-gray-500 truncate mb-3">
                    Сума: <span className="text-blue-600 font-bold">{newOrderNotification.total_price} грн</span>
                  </p>
                  <div className="flex space-x-3">
                    <button 
                      onClick={() => {
                        setActiveTab('orders');
                        setNewOrderNotification(null);
                      }}
                      className="px-4 py-2 bg-blue-600 text-white text-xs font-bold rounded-xl hover:bg-blue-700 transition-all flex-1"
                    >
                      Переглянути
                    </button>
                    <button 
                      onClick={() => setNewOrderNotification(null)}
                      className="px-4 py-2 bg-gray-50 dark:bg-gray-700 text-gray-500 dark:text-gray-300 text-xs font-bold rounded-xl hover:bg-gray-100 transition-all"
                    >
                      Закрити
                    </button>
                  </div>
                </div>
              </div>
              <div className="h-1 bg-blue-600/10 w-full overflow-hidden">
                <motion.div 
                  initial={{ width: '100%' }}
                  animate={{ width: '0%' }}
                  transition={{ duration: 10, ease: 'linear' }}
                  className="h-full bg-blue-600"
                />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      
      {/* Edit Product Modal */}
      <AnimatePresence>
        {editingProduct && (
          <div className="fixed inset-0 z-[150] flex items-end sm:items-center justify-center p-0 sm:p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setEditingProduct(null)}
              className="absolute inset-0 bg-gray-900/60 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 100 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 100 }}
              className="relative w-full h-full sm:h-auto max-h-[100dvh] sm:max-h-[90vh] bg-white dark:bg-gray-900 rounded-t-[32px] sm:rounded-[40px] shadow-2xl overflow-hidden flex flex-col"
            >
              {/* Header */}
              <div className="px-5 sm:px-10 py-4 sm:py-6 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between bg-white dark:bg-gray-900 sticky top-0 z-10 shrink-0">
                <div className="flex items-center space-x-2 sm:space-x-3">
                  <button 
                    type="button"
                    disabled={isSavingProduct}
                    onClick={() => setEditingProduct(null)}
                    className="sm:hidden p-2 bg-gray-50 dark:bg-gray-800 text-gray-500 dark:text-gray-400 active:scale-95 rounded-xl transition-all disabled:opacity-40"
                  >
                    <X size={18} />
                  </button>
                  <div>
                    <h3 className="text-base sm:text-2xl font-black text-gray-900 dark:text-white tracking-tight">Редагування</h3>
                    <p className="text-[10px] sm:text-xs text-gray-400 font-bold mt-0.5 hidden xs:block">ID: {editingProduct.id.toString().substring(0, 12)}...</p>
                  </div>
                </div>
                <div className="flex items-center space-x-2">
                  <button 
                    type="submit"
                    form="edit-product-form"
                    disabled={isSavingProduct}
                    className="sm:hidden bg-blue-600 disabled:bg-blue-400 text-white px-4 py-2 rounded-xl text-xs font-black shadow-md shadow-blue-600/10 active:scale-95 transition-all inline-flex items-center gap-1.5"
                  >
                    {isSavingProduct && <Loader2 size={13} className="animate-spin" />}
                    <span>{isSavingProduct ? 'Збереження...' : 'Оновити'}</span>
                  </button>
                  <button 
                    type="button"
                    disabled={isSavingProduct}
                    onClick={() => setEditingProduct(null)}
                    className="hidden sm:block p-2 sm:p-3 bg-gray-50 dark:bg-gray-800 text-gray-400 hover:text-gray-600 dark:hover:text-white rounded-2xl transition-all hover:rotate-90 disabled:opacity-40"
                  >
                    <X size={20} />
                  </button>
                </div>
              </div>

              {productSaveError && (
                <div className="mx-5 sm:mx-10 mt-3 flex items-start gap-2 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold px-4 py-3 rounded-2xl">
                  <AlertCircle size={16} className="shrink-0 mt-0.5" />
                  <span>{productSaveError}</span>
                </div>
              )}

              <form id="edit-product-form" onSubmit={handleUpdateProduct} className="flex-1 overflow-y-auto pb-24 sm:pb-0">
                <div className="p-5 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-10">
                  {/* Left Column: Form Fields */}
                  <div className="lg:col-span-7 space-y-6 sm:space-y-8">
                    {/* General Section */}
                    <div className="space-y-4 sm:space-y-6">
                      <div className="flex items-center space-x-2 text-blue-600">
                        <div className="w-1.5 h-1.5 rounded-full bg-blue-600 animate-pulse" />
                        <span className="text-[10px] sm:text-xs font-black uppercase tracking-widest">Основна інформація</span>
                      </div>
                      
                      <div className="space-y-4">
                        <div className="space-y-1.5">
                          <div className="flex justify-between items-center">
                            <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">Назва товару</label>
                            {editingProduct.name && (
                              <button 
                                type="button" 
                                onClick={() => setEditingProduct({...editingProduct, name: ''})}
                                className="text-[10px] text-red-500 hover:text-red-600 font-bold flex items-center gap-0.5 cursor-pointer bg-red-50 dark:bg-red-950/30 px-2 py-0.5 rounded-md"
                              >
                                Очистити
                              </button>
                            )}
                          </div>
                          <textarea 
                            required
                            rows={3}
                            value={editingProduct.name}
                            onChange={e => setEditingProduct({...editingProduct, name: e.target.value})}
                            className="w-full bg-gray-50/50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl px-4 sm:px-5 py-3 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all font-semibold text-gray-950 dark:text-white text-xs sm:text-sm resize-none leading-relaxed"
                            placeholder="Введіть назву товару"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">Опис товару</label>
                          <textarea 
                            value={editingProduct.description}
                            onChange={e => setEditingProduct({...editingProduct, description: e.target.value})}
                            className="w-full bg-gray-50/50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl px-4 sm:px-5 py-3 sm:py-4 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all h-32 sm:h-40 resize-none font-semibold text-gray-950 dark:text-white text-xs sm:text-sm leading-relaxed"
                            placeholder="Детальний опис товару..."
                          />
                        </div>
                      </div>
                    </div>

                    {/* Classification Section */}
                    <div className="space-y-4 sm:space-y-6">
                      <div className="flex items-center space-x-2 text-indigo-600">
                        <div className="w-1.5 h-1.5 rounded-full bg-indigo-600" />
                        <span className="text-[10px] sm:text-xs font-black uppercase tracking-widest">Класифікація та ціна</span>
                      </div>

                      <div className="grid grid-cols-2 gap-3 sm:gap-4">
                        <div className="space-y-1.5">
                          <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">Категорія</label>
                          <input 
                            required
                            value={editingProduct.category}
                            onChange={e => setEditingProduct({...editingProduct, category: e.target.value})}
                            className="w-full bg-gray-50/50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl px-4 py-3 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all font-bold text-gray-900 dark:text-white text-xs sm:text-sm"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">Тип товару</label>
                          <select 
                            value={editingProduct.type}
                            onChange={e => setEditingProduct({...editingProduct, type: e.target.value as any})}
                            className="w-full bg-gray-50/50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl px-4 py-3 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all font-bold text-gray-900 dark:text-white text-xs sm:text-sm appearance-none"
                          >
                            <option value="auto">Автотовари</option>
                            <option value="plumbing">Сантехніка</option>
                          </select>
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">Ціна продажу (грн)</label>
                          <div className="relative">
                            <input 
                              type="number"
                              required
                              value={editingProduct.price}
                              onFocus={(e) => e.target.select()}
                              onChange={e => setEditingProduct({...editingProduct, price: Number(e.target.value)})}
                              className="w-full bg-gray-50/50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl pl-4 pr-9 py-3 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all font-black text-blue-600 dark:text-blue-400 text-sm sm:text-base"
                            />
                            <span className="absolute right-4 top-1/2 -translate-y-1/2 font-bold text-gray-400 text-xs sm:text-sm">₴</span>
                          </div>
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">Склад (шт)</label>
                          <input 
                            type="number"
                            value={editingProduct.stock}
                            onFocus={(e) => e.target.select()}
                            onChange={e => setEditingProduct({...editingProduct, stock: Number(e.target.value)})}
                            className="w-full bg-gray-50/50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl px-4 py-3 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all font-bold text-gray-900 dark:text-white text-xs sm:text-sm"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1.5 col-span-2">
                      <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">Артикул</label>
                      <input 
                        value={editingProduct.article || ''}
                        onChange={e => setEditingProduct({...editingProduct, article: e.target.value})}
                        className="w-full bg-gray-50/50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl px-4 py-3 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all font-mono text-gray-600 dark:text-gray-400 text-xs sm:text-sm"
                        placeholder="Наприклад: 123-ABC"
                      />
                    </div>

                    {/* Admin-Only Private Fields (Purchase Price & Warehouse Location) */}
                    <div className="bg-amber-50/80 dark:bg-amber-950/25 border border-amber-200/90 dark:border-amber-800/60 rounded-2xl p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
                          <Lock size={13} />
                          <span className="text-[11px] font-black uppercase tracking-wider">Тільки для адміна (на сайті приховано)</span>
                        </div>
                        {(() => {
                          const buyPrice = sanitizePurchasePrice(editingInternal.purchase_price);
                          const sellPrice = Number(editingProduct.price) || 0;
                          if (buyPrice === null) return null;
                          const profit = Math.round((sellPrice - buyPrice) * 100) / 100;
                          const marginPct = buyPrice > 0 ? Math.round(((sellPrice - buyPrice) / buyPrice) * 100) : null;
                          return (
                            <span className={`text-[11px] font-black px-2 py-0.5 rounded-lg ${profit >= 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}`}>
                              Прибуток: {profit >= 0 ? '+' : ''}{profit} грн{marginPct !== null ? ` (${marginPct >= 0 ? '+' : ''}${marginPct}%)` : ''}
                            </span>
                          );
                        })()}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label className="text-xs font-black text-amber-900 dark:text-amber-200">Ціна закупівлі (грн)</label>
                          <div className="relative">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={editingInternal.purchase_price}
                              onChange={e => setEditingInternal({ ...editingInternal, purchase_price: e.target.value })}
                              placeholder="Не вказано"
                              className="w-full bg-white dark:bg-gray-900 border border-amber-200 dark:border-amber-800 rounded-xl pl-3.5 pr-8 py-2.5 focus:outline-none focus:ring-2 focus:ring-amber-400/30 font-bold text-amber-950 dark:text-amber-100 text-xs sm:text-sm"
                            />
                            <span className="absolute right-3 top-1/2 -translate-y-1/2 font-bold text-amber-500 text-xs">₴</span>
                          </div>
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs font-black text-amber-900 dark:text-amber-200 flex items-center gap-1">
                            <MapPin size={12} />
                            <span>Місце на складі</span>
                          </label>
                          <input
                            type="text"
                            value={editingInternal.warehouse_location}
                            onChange={e => setEditingInternal({ ...editingInternal, warehouse_location: e.target.value })}
                            placeholder="Наприклад: Стелаж А-1, полиця 2"
                            className="w-full bg-white dark:bg-gray-900 border border-amber-200 dark:border-amber-800 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-amber-400/30 font-semibold text-gray-900 dark:text-white text-xs sm:text-sm"
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Right Column: Media Preview */}
                  <div className="lg:col-span-5 space-y-4 sm:space-y-6">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center space-x-2 text-emerald-600">
                        <div className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                        <span className="text-[10px] sm:text-xs font-black uppercase tracking-widest">Зображення товару</span>
                      </div>
                      <PhotoProblemFlagButton
                        product={editingProduct}
                        onFlagSaved={handleProductPhotoFlagSaved}
                        onError={(msg) => setProductSaveError(msg)}
                      />
                    </div>

                    <div className="bg-gray-50 dark:bg-gray-800 rounded-3xl p-4 sm:p-6 border border-gray-100 dark:border-gray-700 space-y-4 sm:space-y-6">
                      <ProductImagePreview
                        product={editingProduct}
                        onAssignAutoFallback={(fallbackUrl) =>
                          setEditingProduct({ ...editingProduct, image: fallbackUrl })
                        }
                      />

                      <div className="space-y-1.5">
                        <div className="flex justify-between items-center">
                          <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">Керування фотографіями</label>
                          <a 
                            href={`https://www.google.com/search?tbm=isch&q=${encodeURIComponent(editingProduct.name)}`} 
                            target="_blank" 
                            rel="noreferrer"
                            className="text-[10px] sm:text-xs text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-350 font-bold flex items-center gap-1 hover:underline cursor-pointer"
                          >
                            <Sparkles size={12} className="text-amber-500 animate-pulse" />
                            <span>Шукати в Google Картинках</span>
                          </a>
                        </div>
                        <MultiImageUploader 
                          imagesString={editingProduct.image || ''}
                          productId={editingProduct.id}
                          onChange={(newVal) => setEditingProduct({...editingProduct, image: newVal})}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Sticky Footer Buttons */}
                <div className="hidden sm:flex px-5 sm:px-10 py-4 sm:py-5 bg-gray-50 dark:bg-gray-800/50 border-t border-gray-100 dark:border-gray-850 flex-col sm:flex-row justify-end items-stretch sm:items-center gap-2 sm:space-x-4 sticky bottom-0 z-10 backdrop-blur-md shrink-0">
                  <button 
                    type="button" 
                    disabled={isSavingProduct}
                    onClick={() => setEditingProduct(null)} 
                    className="px-6 py-2.5 sm:py-4 font-black text-gray-500 hover:text-gray-900 dark:hover:text-white transition-colors text-xs sm:text-sm order-2 sm:order-1 text-center bg-gray-100 sm:bg-transparent rounded-xl disabled:opacity-40"
                  >
                    Скасувати
                  </button>
                  <button 
                    type="submit" 
                    disabled={isSavingProduct}
                    className="bg-blue-600 disabled:bg-blue-400 text-white px-8 sm:px-10 py-3 sm:py-4 rounded-xl sm:rounded-2xl font-black shadow-lg shadow-blue-600/10 hover:bg-blue-700 transition-all active:scale-95 text-xs sm:text-sm order-1 sm:order-2 inline-flex items-center justify-center gap-2"
                  >
                    {isSavingProduct && <Loader2 size={16} className="animate-spin" />}
                    <span>{isSavingProduct ? 'Збереження...' : 'Оновити товар'}</span>
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Quick Photo Modal for Mobile / Desktop */}
      <AnimatePresence>
        {quickPhotoProduct && (
          <QuickPhotoModal 
            product={quickPhotoProduct}
            onClose={() => setQuickPhotoProduct(null)}
            onSuccess={(updated) => {
              setProducts(prev => prev.map(p => p.id === updated.id ? updated : p));
            }}
          />
        )}
      </AnimatePresence>

      {/* Edit Blog Post Modal */}
      <AnimatePresence>
        {editingPost && (
          <div className="fixed inset-0 z-[150] flex items-end sm:items-center justify-center p-0 sm:p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setEditingPost(null)}
              className="absolute inset-0 bg-gray-900/60 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 100 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 100 }}
              className="relative w-full h-full sm:h-auto max-h-[100dvh] sm:max-h-[90vh] bg-white dark:bg-gray-900 rounded-t-[32px] sm:rounded-[40px] shadow-2xl overflow-hidden flex flex-col"
            >
              {/* Header */}
              <div className="px-5 sm:px-10 py-4 sm:py-6 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between bg-white dark:bg-gray-900 sticky top-0 z-10 shrink-0">
                <div className="flex items-center space-x-2 sm:space-x-3">
                  <button 
                    type="button"
                    onClick={() => setEditingPost(null)}
                    className="sm:hidden p-2 bg-gray-50 dark:bg-gray-800 text-gray-500 dark:text-gray-400 active:scale-95 rounded-xl transition-all"
                  >
                    <X size={18} />
                  </button>
                  <div>
                    <h3 className="text-base sm:text-2xl font-black text-gray-900 dark:text-white tracking-tight">Редагування статті</h3>
                    <p className="text-[10px] sm:text-xs text-gray-400 font-bold mt-0.5 hidden xs:block">SEO редактор</p>
                  </div>
                </div>
                <div className="flex items-center space-x-2">
                  <button 
                    type="submit"
                    form="edit-blog-post-form"
                    className="sm:hidden bg-purple-600 text-white px-4 py-2 rounded-xl text-xs font-black shadow-md shadow-purple-600/10 active:scale-95 transition-all animate-none"
                  >
                    Зберегти
                  </button>
                  <button 
                    type="button"
                    onClick={() => setEditingPost(null)}
                    className="hidden sm:block p-2 sm:p-3 bg-gray-50 dark:bg-gray-800 text-gray-400 hover:text-gray-600 dark:hover:text-white rounded-2xl transition-all hover:rotate-90"
                  >
                    <X size={20} />
                  </button>
                </div>
              </div>

              <form id="edit-blog-post-form" onSubmit={handleUpdatePost} className="flex-1 overflow-y-auto pb-24 sm:pb-0">
                <div className="p-5 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-10">
                  {/* Left Column: Post Data */}
                  <div className="lg:col-span-8 space-y-6">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <div className="flex justify-between items-center">
                          <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">Заголовок статті</label>
                          {editingPost.title && (
                            <button 
                              type="button" 
                              onClick={() => setEditingPost({...editingPost, title: ''})}
                              className="text-[10px] text-red-500 hover:text-red-600 font-bold flex items-center gap-0.5 cursor-pointer bg-red-50 dark:bg-red-950/30 px-2 py-0.5 rounded-md"
                            >
                              Очистити
                            </button>
                          )}
                        </div>
                        <textarea 
                          required
                          rows={2}
                          value={editingPost.title}
                          onChange={e => setEditingPost({...editingPost, title: e.target.value})}
                          className="w-full bg-gray-50/50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl px-4 py-2.5 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all font-semibold text-gray-950 dark:text-white text-xs sm:text-sm resize-none leading-relaxed"
                          placeholder="Назва статті"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">Категорія</label>
                        <input 
                          required
                          value={editingPost.category}
                          onChange={e => setEditingPost({...editingPost, category: e.target.value})}
                          className="w-full bg-gray-50/50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl px-4 py-3 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all font-semibold text-gray-900 dark:text-white text-xs sm:text-sm"
                          placeholder="Наприклад: Поради, Новини..."
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">Короткий опис (Excerpt)</label>
                      <textarea 
                        required
                        value={editingPost.excerpt}
                        onChange={e => setEditingPost({...editingPost, excerpt: e.target.value})}
                        className="w-full bg-gray-50/50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl px-4 py-3 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all h-20 resize-none font-semibold text-gray-900 dark:text-white text-xs sm:text-sm"
                        placeholder="Короткий анонс для стрічки..."
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs sm:text-sm font-black text-gray-700 dark:text-gray-300">Контент статті (Markdown)</label>
                      <textarea 
                        required
                        value={editingPost.content}
                        onChange={e => setEditingPost({...editingPost, content: e.target.value})}
                        className="w-full bg-gray-50/50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl px-4 py-3 focus:outline-none focus:ring-4 focus:ring-blue-500/10 focus:border-blue-500 transition-all h-64 sm:h-80 font-mono text-xs sm:text-sm leading-relaxed"
                        placeholder="Введіть повний текст статті з використанням Markdown і стилів..."
                      />
                    </div>
                  </div>

                  {/* Right Column: Settings & Image preview */}
                  <div className="lg:col-span-4 space-y-4">
                    <div className="bg-gray-50 dark:bg-gray-800 rounded-3xl p-4 sm:p-5 border border-gray-100 dark:border-gray-700 space-y-4">
                      <div className="text-[10px] font-black uppercase text-gray-400 tracking-wider">Параметри публікації</div>
                      
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-gray-500">Автор статті</label>
                        <input 
                          value={editingPost.author}
                          onChange={e => setEditingPost({...editingPost, author: e.target.value})}
                          className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl px-3 py-2 text-xs font-semibold text-gray-850 dark:text-white"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-gray-500">Час читання</label>
                        <input 
                          value={editingPost.readTime}
                          onChange={e => setEditingPost({...editingPost, readTime: e.target.value})}
                          className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl px-3 py-2 text-xs font-semibold"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-gray-500">URL обкладинки</label>
                        <input 
                          value={editingPost.image}
                          onChange={e => setEditingPost({...editingPost, image: e.target.value})}
                          className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl px-3 py-2 font-mono text-[10px] text-gray-500"
                          placeholder="https://..."
                        />
                      </div>

                      {editingPost.image && (
                        <div className="space-y-1.5 pt-2">
                          <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Перегляд обкладинки:</label>
                          <div className="aspect-video rounded-xl overflow-hidden border border-gray-200 bg-gray-200 dark:bg-gray-950">
                            <img src={editingPost.image} className="w-full h-full object-cover animate-fade-in" referrerPolicy="no-referrer" />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Sticky Footer Buttons */}
                <div className="hidden sm:flex px-5 sm:px-10 py-4 sm:py-5 bg-gray-50 dark:bg-gray-800/50 border-t border-gray-100 dark:border-gray-850 flex-col sm:flex-row justify-end items-stretch sm:items-center gap-2 sm:space-x-4 sticky bottom-0 z-10 backdrop-blur-md shrink-0">
                  <button 
                    type="button" 
                    onClick={() => setEditingPost(null)} 
                    className="px-6 py-2.5 sm:py-4 font-black text-gray-500 hover:text-gray-900 dark:hover:text-white transition-colors text-xs sm:text-sm order-2 sm:order-1 text-center bg-gray-100 sm:bg-transparent rounded-xl"
                  >
                    Скасувати
                  </button>
                  <button 
                    type="submit" 
                    className="bg-purple-600 text-white px-8 sm:px-10 py-3 sm:py-4 rounded-xl sm:rounded-2xl font-black shadow-lg shadow-purple-600/10 hover:bg-purple-700 transition-all active:scale-95 text-xs sm:text-sm order-1 sm:order-2"
                  >
                    Зберегти зміни
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Main Content */}
      <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-12 overflow-x-hidden max-w-full">
        {activeTab === 'dashboard' && (
          <div className="space-y-6 sm:space-y-12">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h1 className="text-2xl sm:text-4xl font-black text-gray-900">Статистика</h1>
              <div className="text-xs sm:text-sm text-gray-400 sm:text-gray-500 font-bold">Оновлено: {new Date().toLocaleTimeString()}</div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 lg:gap-8">
              <div className="bg-white p-6 sm:p-8 rounded-[24px] shadow-sm border border-gray-100">
                <div className="text-xs sm:text-sm text-gray-400 sm:text-gray-500 font-bold mb-2">Всього замовлень</div>
                <div className="text-2xl sm:text-4xl font-black text-gray-900">{orders.length}</div>
              </div>
              <div className="bg-white p-6 sm:p-8 rounded-[24px] shadow-sm border border-gray-100">
                <div className="text-xs sm:text-sm text-gray-400 sm:text-gray-500 font-bold mb-2">Всього товарів</div>
                <div className="text-2xl sm:text-4xl font-black text-gray-900">{totalProductsCount || products.length}</div>
              </div>
              <div className="bg-white p-6 sm:p-8 rounded-[24px] shadow-sm border border-gray-100">
                <div className="text-xs sm:text-sm text-gray-400 sm:text-gray-500 font-bold mb-2">Виторг</div>
                <div className="text-2xl sm:text-4xl font-black text-blue-600">
                  {orders.reduce((sum, o) => sum + o.total_price, 0).toLocaleString()} грн
                </div>
              </div>
              <div className="bg-white p-6 sm:p-8 rounded-[24px] shadow-sm border border-gray-100">
                <div className="text-xs sm:text-sm text-gray-400 sm:text-gray-500 font-bold mb-2">Низький запас</div>
                <div className="text-2xl sm:text-4xl font-black text-red-500">
                  {products.filter(p => p.stock < 5).length}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 lg:gap-8">
              <div className="bg-white p-5 sm:p-8 rounded-[24px] sm:rounded-[32px] border border-gray-100 shadow-sm">
                <h3 className="text-lg sm:text-xl font-black mb-6 sm:mb-8">Динаміка продажів (7 днів)</h3>
                <div className="h-[260px] sm:h-[300px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={getChartData()}>
                      <defs>
                        <linearGradient id="colorSales" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#2563eb" stopOpacity={0.1}/>
                          <stop offset="95%" stopColor="#2563eb" stopOpacity={0}/>
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                      <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fill: '#94a3b8', fontSize: 11}} />
                      <YAxis axisLine={false} tickLine={false} tick={{fill: '#94a3b8', fontSize: 11}} />
                      <Tooltip 
                        contentStyle={{borderRadius: '16px', border: 'none', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.1)'}}
                        itemStyle={{fontWeight: 'bold', fontSize: 12}}
                      />
                      <Area type="monotone" dataKey="sales" stroke="#2563eb" strokeWidth={3} fillOpacity={1} fill="url(#colorSales)" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="bg-white p-5 sm:p-8 rounded-[24px] sm:rounded-[32px] border border-gray-100 shadow-sm">
                <h3 className="text-lg sm:text-xl font-black mb-6 sm:mb-8">Товари з низьким запасом</h3>
                <div className="space-y-3 sm:space-y-4">
                  {products.filter(p => p.stock < 5).slice(0, 5).map(p => (
                    <div key={p.id} className="flex items-center justify-between p-3 sm:p-4 bg-red-50 rounded-2xl gap-2">
                      <div className="flex items-center space-x-3 min-w-0">
                        <div className="w-10 h-10 bg-white rounded-lg overflow-hidden border border-red-100 flex-shrink-0">
                          <img 
                            src={getSanitizedProductImage(p)} 
                            className="w-full h-full object-cover" 
                            referrerPolicy="no-referrer"
                            onError={(e) => { (e.target as HTMLImageElement).src = getCuratedFallback(p.name, p.type, p.category, p.id); }}
                          />
                        </div>
                        <span className="font-bold text-gray-900 text-sm truncate">{p.name}</span>
                       </div>
                      <div className="text-red-600 font-black text-xs sm:text-sm flex-shrink-0">Залишок: {p.stock}</div>
                    </div>
                  ))}
                  {products.filter(p => p.stock < 5).length === 0 && (
                    <div className="text-center py-12 text-gray-400 font-bold">Всі товари в достатній кількості</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'products' && (
          <div className="space-y-6">
            <div className="bg-white p-4 sm:p-6 rounded-[24px] border border-gray-200 shadow-sm space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="text-xl sm:text-2xl font-black text-gray-900 tracking-tight flex items-center gap-2">
                    <span>Управління товарами</span>
                    <span className="text-xs font-black bg-blue-100 text-blue-700 px-2.5 py-1 rounded-full">{totalProductsCount || products.length} шт</span>
                  </h1>
                  <p className="text-xs text-gray-400 mt-1 font-semibold">Очищення бази, імпорт нового прайсу (XLSX/CSV/JSON) та керування каталогом</p>
                </div>
                
                <div className="flex items-center gap-2 flex-wrap">
                  <label className={`flex items-center justify-center space-x-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-xl font-black transition-all text-xs shadow-md shadow-emerald-600/20 active:scale-95 cursor-pointer ${isImporting ? 'opacity-50 pointer-events-none' : ''}`}>
                    <Upload size={15} />
                    <span>{isImporting ? `Обробка ${importProgress}%` : 'Імпорт каталогу'}</span>
                    <input type="file" accept=".xlsx,.xls,.csv,.json" onChange={handleImportExcel} className="hidden" disabled={isImporting} />
                  </label>

                  <button 
                    onClick={async () => {
                      try {
                        const { count } = await supabase
                          .from('products')
                          .select('*', { count: 'exact', head: true });
                        if (count !== null) setTotalProductsCount(count);
                      } catch {}
                      setIsConfirmingDeleteAll(true);
                    }}
                    type="button"
                    className="flex items-center justify-center space-x-1.5 bg-red-600 hover:bg-red-700 text-white px-3.5 py-2.5 rounded-xl text-xs font-black shadow-md shadow-red-600/20 active:scale-95 transition-all cursor-pointer"
                    title="Повністю очистити весь каталог товарів перед новим імпортом"
                  >
                    <Trash2 size={15} />
                    <span>Очистити весь каталог</span>
                  </button>

                  <button 
                    onClick={handleScanDuplicates}
                    type="button"
                    className="flex items-center justify-center space-x-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 px-3 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer"
                    title="Знайти та видалити повторні товари в базі"
                  >
                    <Trash2 size={14} />
                    <span>Дублікати</span>
                  </button>

                  <button 
                    onClick={() => setPhotoMaintenanceOpen(true)}
                    type="button"
                    className="flex items-center justify-center space-x-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 px-3 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer"
                    title="Сканувати колекцію products на ідентичні фото-масиви та очистити посилання (Merge Duplicates)"
                  >
                    <GitMerge size={14} />
                    <span>Фото-дублі</span>
                  </button>

                  <button 
                    onClick={() => setActiveTab('ai_photos')}
                    className="flex items-center justify-center space-x-1.5 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white px-3.5 py-2.5 rounded-xl font-black transition-all text-xs shadow-md shadow-orange-500/20 active:scale-95 cursor-pointer"
                    title="Швидкий аналіз фотографій та якості товарів"
                  >
                    <Sparkles size={15} className="text-amber-200" />
                    <span>AI Фото</span>
                  </button>

                  <button 
                    onClick={() => setIsAddingProduct(true)}
                    className="flex items-center justify-center space-x-1.5 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 rounded-xl font-bold transition-all text-xs shadow-md shadow-blue-600/10 active:scale-95 cursor-pointer"
                  >
                    <Plus size={15} />
                    <span>Додати</span>
                  </button>
                  
                  <button 
                    onClick={() => setShowDbOps(!showDbOps)}
                    className={`flex items-center justify-center space-x-1.5 px-3.5 py-2.5 rounded-xl text-xs font-black border transition-all cursor-pointer ${
                      showDbOps 
                        ? 'bg-purple-50 text-purple-700 border-purple-200 shadow-sm' 
                        : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                    }`}
                  >
                    <Settings size={14} className={showDbOps ? 'animate-spin' : ''} />
                    <span>Інструменти</span>
                  </button>
                </div>
              </div>

              {catalogBanner && (
                <div
                  className={`p-3.5 rounded-2xl border flex items-center justify-between gap-3 text-xs font-bold ${
                    catalogBanner.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : catalogBanner.type === 'error'
                      ? 'bg-red-50 border-red-200 text-red-900'
                      : 'bg-blue-50 border-blue-200 text-blue-900'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {catalogBanner.type === 'success' ? (
                      <ShieldCheck size={16} className="text-emerald-600 shrink-0" />
                    ) : catalogBanner.type === 'error' ? (
                      <AlertTriangle size={16} className="text-red-600 shrink-0" />
                    ) : (
                      <Package size={16} className="text-blue-600 shrink-0" />
                    )}
                    <span>{catalogBanner.message}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCatalogBanner(null)}
                    className="p-1 rounded-lg hover:bg-black/5 shrink-0 cursor-pointer"
                  >
                    <X size={14} />
                  </button>
                </div>
              )}

              {/* Search & Refresh Row */}
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <input 
                    type="text"
                    placeholder="Пошук за назвою, артикулом або місцем на складі..."
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    className="pl-9 pr-4 py-2.5 bg-gray-50/50 hover:bg-gray-50 border border-gray-200 focus:bg-white rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 w-full text-xs sm:text-sm font-semibold transition-all placeholder:text-gray-400"
                  />
                  <Package className="absolute left-3 top-3 text-gray-400" size={16} />
                </div>
                
                <button 
                  onClick={refreshAllData}
                  disabled={isRefreshing}
                  className="p-2.5 bg-gray-100 text-gray-600 hover:bg-gray-200 border border-gray-200 rounded-xl transition-all shrink-0"
                  title="Оновити дані"
                >
                  <RotateCw className={isRefreshing ? 'animate-spin' : ''} size={16} />
                </button>
              </div>

              {/* Manual Photo Problem Filter Strip */}
              {(() => {
                const counts: Record<PhotoProblemReason, number> = {
                  watermark: 0,
                  mismatch: 0,
                  broken: 0,
                  needs_check: 0,
                };
                let totalFlagged = 0;
                products.forEach((p) => {
                  const flag = getProductPhotoProblemFlag(p.specs);
                  if (flag) {
                    counts[flag.reason]++;
                    totalFlagged++;
                  }
                });
                if (totalFlagged === 0 && photoProblemFilter === 'all') return null;
                return (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => setPhotoProblemFilter('all')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                        photoProblemFilter === 'all'
                          ? 'bg-gray-900 text-white border-gray-900'
                          : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'
                      }`}
                    >
                      Усі ({products.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setPhotoProblemFilter('any_flagged')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                        photoProblemFilter === 'any_flagged'
                          ? 'bg-rose-600 text-white border-rose-600'
                          : 'bg-rose-50 text-rose-700 border-rose-200 hover:border-rose-300'
                      }`}
                    >
                      Позначені проблеми ({totalFlagged})
                    </button>
                    {PHOTO_PROBLEM_OPTIONS.map((opt) => (
                      <button
                        key={opt.reason}
                        type="button"
                        onClick={() => setPhotoProblemFilter(opt.reason)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                          photoProblemFilter === opt.reason
                            ? 'bg-gray-900 text-white border-gray-900'
                            : 'bg-white text-gray-700 border-gray-200 hover:border-gray-300'
                        }`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${opt.dotClass}`} />
                        <span>{opt.label}</span>
                        <span className="opacity-70">({counts[opt.reason]})</span>
                      </button>
                    ))}
                  </div>
                );
              })()}

              {/* AI Photo Studio Banner */}
              <div className="bg-gradient-to-r from-purple-900 via-indigo-900 to-blue-900 text-white p-4 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-md">
                <div className="flex items-start gap-3">
                  <div className="p-2 bg-white/10 rounded-xl shrink-0">
                    <Sparkles className="text-amber-400 animate-pulse" size={20} />
                  </div>
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-purple-200">AI Автоматизація Фотографій</h4>
                    <p className="text-xs text-blue-100 font-medium">
                      Виявлення однакових дублікатів, водяних знаків та невідповідних фото цілих авто замість конкретних деталей.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <button
                    onClick={() => setActiveTab('ai_photos')}
                    className="flex-1 sm:flex-none bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white rounded-xl px-4 py-2 text-xs font-black shadow-md transition-all flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <Sparkles size={14} className="text-amber-200" />
                    <span>Аналіз</span>
                  </button>
                  <button
                    onClick={() => setActiveTab('ai_photos')}
                    className="flex-1 sm:flex-none bg-white text-purple-900 hover:bg-purple-50 rounded-xl px-4 py-2 text-xs font-black shadow-md transition-all flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <Wand2 size={14} className="text-purple-700" />
                    <span>Відкрити AI Фото-Студію</span>
                  </button>
                </div>
              </div>

              {/* Missing / problematic photos auto-fill banner */}
              {(() => {
                const freqMap = new Map<string, number>();
                products.forEach((p) => {
                  const raw = ((p as any).raw_image_url ?? p.image_url ?? '').trim();
                  const first = splitProductImageUrls(raw)[0] || raw;
                  const norm = normalizeImageUrl(first);
                  if (norm) freqMap.set(norm, (freqMap.get(norm) || 0) + 1);
                });
                const rotMap = new Map(freqMap);
                const emptyApproved = new Set<string>();
                const problemCount = products.filter((p) => {
                  const raw = ((p as any).raw_image_url ?? p.image_url ?? '').trim();
                  if (!raw || isWatermarkedOrBadPhoto(raw, p.name || '')) return true;
                  const audit = auditProductPhoto(
                    {
                      id: String(p.id),
                      name: p.name || '',
                      category: p.category || '',
                      brand: p.brand || '',
                      article: p.article || '',
                      type: p.type === 'plumbing' ? 'plumbing' : 'auto',
                      image_url: raw,
                      specs: p.specs,
                    },
                    freqMap,
                    emptyApproved,
                    rotMap
                  );
                  return audit.issue.type !== 'good';
                }).length;
                if (problemCount === 0) return null;
                return (
                  <div className="bg-emerald-50/90 border border-emerald-200/80 p-4 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 animate-slide-in shadow-xs">
                    <div className="flex items-start gap-3">
                      <Sparkles className="text-emerald-600 shrink-0 mt-0.5" size={18} />
                      <div className="space-y-1">
                        <h4 className="text-xs font-black text-emerald-950 uppercase tracking-wider">
                          Знайдено товари з проблемними або відсутніми фото ({problemCount} шт у вибірці)
                        </h4>
                        <p className="text-[11px] text-emerald-800 font-medium">
                          Заповнити порожні картки, прибрати водяні знаки, дублікати та невідповідні фото у всьому каталозі.
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={handleAutoFillAllPhotos}
                      disabled={isAutoFillingPhotos}
                      className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-400 text-white rounded-xl px-4 py-2.5 text-xs font-black shadow-md shadow-emerald-600/20 active:scale-95 transition-all flex items-center justify-center gap-2 shrink-0 cursor-pointer"
                    >
                      {isAutoFillingPhotos ? (
                        <>
                          <RotateCw className="animate-spin text-white" size={14} />
                          <span>Виправляємо всі фото...</span>
                        </>
                      ) : (
                        <>
                          <Wand2 size={14} className="text-emerald-100" />
                          <span>Виправити всі фото в 1 клік</span>
                        </>
                      )}
                    </button>
                  </div>
                );
              })()}

              {/* Plumbing prefix fix alert banner */}
              {products.some(p => p.name.trim().toLowerCase().startsWith('сантехніка') && p.name.trim().length > 10) && (
                <div className="bg-amber-50/80 border border-amber-200/60 p-4 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 animate-slide-in">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="text-amber-600 shrink-0 mt-0.5" size={18} />
                    <div className="space-y-1">
                      <h4 className="text-xs font-black text-amber-900 leading-tight uppercase tracking-wider">Знайдено товари з префіксом "Сантехніка —"</h4>
                      <p className="text-[11px] text-amber-700/80 font-bold leading-relaxed">
                        Виявлено товари з префіксами типу "Сантехніка —" у назві та неправильним розділом "АВТО". 
                        Бажаєте автоматично прибрати ці префікси та перемістити товари до розділу "Сантехніка"?
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={handleFixPlumbingPrefixes}
                    disabled={isFixingPlumbing}
                    className="w-full sm:w-auto bg-amber-600 hover:bg-amber-700 disabled:bg-amber-400 text-white rounded-xl px-4 py-2 text-xs font-extrabold shadow-md shadow-amber-600/10 active:scale-95 transition-all flex items-center justify-center gap-1.5 shrink-0 self-end sm:self-auto cursor-pointer"
                  >
                    {isFixingPlumbing ? (
                      <>
                        <RotateCw className="animate-spin text-white" size={12} />
                        <span>Виправлення...</span>
                      </>
                    ) : (
                      <>
                        <Wand2 size={12} className="text-white" />
                        <span>Виправити автоматично ({products.filter(p => p.name.trim().toLowerCase().startsWith('сантехніка') && p.name.trim().length > 10).length} шт)</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* Tractor prefix fix alert banner */}
              {products.some(p => {
                const { cleanName } = cleanProductNameAndType(p.name, p.type);
                return cleanName !== p.name.trim();
              }) && (
                <div className="bg-blue-50/80 border border-blue-200/60 p-4 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 animate-slide-in">
                  <div className="flex items-start gap-3">
                    <Sparkles className="text-blue-600 shrink-0 mt-0.5 animate-pulse" size={18} />
                    <div className="space-y-1">
                      <h4 className="text-xs font-black text-blue-900 leading-tight uppercase tracking-wider">Знайдено товари з префіксом тракторних деталей</h4>
                      <p className="text-[11px] text-blue-700/80 font-bold leading-relaxed">
                        Виявлено товари з зайвими фразами типу "Запчастина для трактора МТЗ ЮМЗ: ", "МТЗ/ЮМЗ —" у назвах.
                        Приберіть ці довгі префікси, щоб назва товару виглядала чистою і красивою для покупців!
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={handleFixTractorPrefixes}
                    disabled={isFixingTractor}
                    className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-xl px-4 py-2 text-xs font-extrabold shadow-md shadow-blue-600/10 active:scale-95 transition-all flex items-center justify-center gap-1.5 shrink-0 self-end sm:self-auto cursor-pointer"
                  >
                    {isFixingTractor ? (
                      <>
                        <RotateCw className="animate-spin text-white" size={12} />
                        <span>Виправлення...</span>
                      </>
                    ) : (
                      <>
                        <Wand2 size={12} className="text-white" />
                        <span>Очистити префікси ({products.filter(p => {
                          const { cleanName } = cleanProductNameAndType(p.name, p.type);
                          return cleanName !== p.name.trim();
                        }).length} шт)</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* Advanced database operations - Collapsible */}
              <AnimatePresence>
                {showDbOps && (
                  <motion.div 
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    className="overflow-hidden border-t border-gray-100 pt-4"
                  >
                    <div className="bg-purple-50/20 border border-purple-100/30 p-4 rounded-2xl space-y-3">
                      <div className="text-xs font-black text-purple-700 uppercase tracking-wider mb-1">Імпорт, Експорт та Керування Базою Даних:</div>
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                        <label className={`flex items-center justify-center space-x-2 bg-white border border-gray-200 px-3 py-2.5 rounded-xl text-xs font-bold cursor-pointer hover:bg-gray-50 transition-all ${isImporting ? 'opacity-50 cursor-not-allowed' : ''}`}>
                          <Upload size={14} className={isImporting ? 'animate-bounce' : ''} />
                          <span>{isImporting ? `Імпорт ${importProgress}%` : 'Імпорт XLSX/CSV/JSON'}</span>
                          <input type="file" accept=".xlsx,.xls,.csv,.json" onChange={handleImportExcel} className="hidden" disabled={isImporting} />
                        </label>

                        <button 
                          onClick={handleDownloadTemplate}
                          type="button"
                          className="flex items-center justify-center space-x-2 bg-white border border-gray-200 px-3 py-2.5 rounded-xl text-xs font-bold hover:bg-gray-50 transition-all text-gray-600"
                        >
                          <Download size={14} />
                          <span>Шаблон XLSX</span>
                        </button>

                        <button 
                          onClick={() => handleExportProducts()}
                          type="button"
                          className="flex items-center justify-center space-x-2 bg-emerald-50 hover:bg-emerald-100 border border-emerald-100/50 text-emerald-700 px-3 py-2.5 rounded-xl text-xs font-bold transition-all"
                        >
                          <Download size={14} />
                          <span>Експорт в Excel</span>
                        </button>

                        <label className={`flex items-center justify-center space-x-2 bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-100 px-3 py-2.5 rounded-xl text-xs font-bold cursor-pointer transition-all ${isImporting ? 'opacity-50 cursor-not-allowed' : ''}`}>
                          <Sparkles size={14} className={isAiMapping ? 'animate-pulse' : ''} />
                          <span>Смарт Імпорт</span>
                          <input 
                            type="file" 
                            className="hidden" 
                            accept=".xlsx,.xls,.csv"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleSmartImport(file);
                            }}
                            disabled={isImporting}
                          />
                        </label>

                        <button 
                          onClick={async () => {
                            try {
                              const { count } = await supabase
                                .from('products')
                                .select('*', { count: 'exact', head: true });
                              if (count !== null) setTotalProductsCount(count);
                            } catch (e) {}
                              setIsConfirmingDeleteAll(true);
                          }}
                          type="button"
                          className="flex items-center justify-center space-x-2 bg-red-50 hover:bg-red-100 text-red-600 border border-red-100 px-3 py-2.5 rounded-xl text-xs font-semibold sm:font-bold transition-all"
                        >
                          <Trash2 size={14} />
                          <span>Видалити все</span>
                        </button>
                      </div>

                      <div className="pt-2 border-t border-purple-100/60 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] text-purple-900/80 font-semibold">
                          Обслуговування фото-масивів Firestore & Firebase Storage:
                        </span>
                        <button
                          type="button"
                          onClick={() => setPhotoMaintenanceOpen(true)}
                          className="inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-2 rounded-xl text-xs font-bold shadow-xs transition-all cursor-pointer"
                        >
                          <GitMerge size={14} />
                          <span>Сканувати фото-масиви · Merge Duplicates</span>
                        </button>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Selected items tools */}
              {selectedProducts.length > 0 && (
                <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center justify-between bg-blue-50/40 border border-blue-100 p-3 rounded-xl animate-slide-in">
                  <span className="text-xs font-bold text-blue-700">Вибрано товарів: <span className="font-extrabold">{selectedProducts.length}</span></span>
                  <div className="flex items-center gap-2 w-full sm:w-auto">
                    <button 
                      onClick={() => setActiveTab('ai_photos')}
                      className="flex-1 sm:flex-none flex items-center justify-center space-x-1.5 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white px-3 py-1.5 rounded-lg text-xs font-black transition-all shadow-md shadow-orange-500/20 active:scale-95 cursor-pointer"
                    >
                      <Sparkles size={12} className="text-amber-200" />
                      <span>Аналіз фото ({selectedProducts.length})</span>
                    </button>
                    <button 
                      onClick={() => {
                        const targetList = products.filter(p => selectedProducts.includes(p.id));
                        handleExportProducts(targetList);
                      }}
                      className="flex-1 sm:flex-none flex items-center justify-center space-x-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-lg text-xs font-black transition-all shadow-md shadow-emerald-600/10 active:scale-95 cursor-pointer"
                    >
                      <Download size={12} />
                      <span>Скачати в Excel ({selectedProducts.length} шт)</span>
                    </button>
                    <button 
                      onClick={handleBulkDelete}
                      className="flex-1 sm:flex-none flex items-center justify-center space-x-1 bg-red-50 hover:bg-red-100 hover:text-red-700 text-red-600 px-3 py-1.5 rounded-lg text-xs font-black transition-all"
                    >
                      <Trash2 size={12} />
                      <span>Видалити ({selectedProducts.length})</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {isAddingProduct && (
              <div className="bg-white p-8 rounded-3xl border border-blue-100 shadow-xl shadow-blue-600/5 space-y-8">
                {/* AUTOFILL / CLONE SECTION */}
                <div className="bg-gradient-to-tr from-blue-50/70 to-indigo-50/40 p-6 rounded-2xl border border-blue-100 space-y-4">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center space-x-2 text-blue-700">
                      <Sparkles size={18} className="text-blue-600 animate-pulse" />
                      <h3 className="text-xs font-black uppercase tracking-wider">Швидке клонування / Автозаповнення</h3>
                    </div>
                    {clonedFromProductName && (
                      <span className="text-[10px] bg-emerald-600 text-white font-bold py-1 px-3 rounded-full flex items-center gap-1">
                        ✓ Скопійовано з: <b className="font-extrabold">{clonedFromProductName}</b>
                      </span>
                    )}
                  </div>
                  
                  <p className="text-xs text-gray-500 font-medium">
                    Ви можете вибрати будь-який існуючий або нещодавно відредагований товар як шаблон, щоб миттєво заповнити форму новими даними.
                  </p>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {/* Search Field */}
                    <div className="relative">
                      <input 
                        type="text"
                        placeholder="Пошук серед усіх товарів для копіювання..."
                        value={templateSearchText}
                        onChange={(e) => setTemplateSearchText(e.target.value)}
                        className="w-full pl-9 pr-8 py-2.5 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 text-xs text-gray-800"
                      />
                      <Package className="absolute left-3 top-3 text-gray-400" size={14} />
                      {templateSearchText && (
                        <button 
                          type="button" 
                          onClick={() => setTemplateSearchText('')}
                          className="absolute right-3 top-3 text-gray-400 hover:text-gray-600 font-bold text-xs"
                        >
                          ✕
                        </button>
                      )}
                    </div>

                    {/* Quick reset templates */}
                    <div className="flex gap-2 items-center md:justify-end text-xs">
                      {clonedFromProductName && (
                        <button 
                          type="button" 
                          onClick={() => {
                            setNewProduct({ name: '', price: 0, purchase_price: '', warehouse_location: '', category: '', description: '', image: '', stock: 1, type: 'auto', brand: '', article: '', specs: '' });
                            setClonedFromProductName(null);
                          }} 
                          className="px-3 py-2 bg-red-50 hover:bg-red-100 text-red-600 font-bold rounded-lg transition-all"
                        >
                          Очистити форму
                        </button>
                      )}
                      <button 
                        type="button" 
                        onClick={() => setTemplateSearchText('')} 
                        disabled={!templateSearchText}
                        className="px-3 py-2 bg-white hover:bg-gray-50 border border-gray-200 rounded-lg font-bold text-gray-600 text-[11px] disabled:opacity-50"
                      >
                        Скинути пошук
                      </button>
                    </div>
                  </div>

                  {/* Suggestion lists container */}
                  <div className="space-y-4">
                    {/* 1. Recently edited list */}
                    {editedProductIds.length > 0 && (
                      <div>
                        <div className="text-[9px] font-bold text-gray-400 uppercase tracking-widest mb-1.5 flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-ping" /> Нещодавно відредаговані товари:
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {products
                            .filter(p => editedProductIds.includes(p.id))
                            .filter(p => !templateSearchText || p.name.toLowerCase().includes(templateSearchText.toLowerCase()) || p.article?.toLowerCase().includes(templateSearchText.toLowerCase()))
                            .map(p => (
                              <button
                                key={`edit-tmpl-${p.id}`}
                                type="button"
                                onClick={() => {
                                  const internal = productInternals[String(p.id)];
                                  setNewProduct({
                                    name: p.name,
                                    price: p.price,
                                    purchase_price: internal?.purchase_price !== null && internal?.purchase_price !== undefined ? String(internal.purchase_price) : '',
                                    warehouse_location: internal?.warehouse_location || '',
                                    category: p.category,
                                    description: p.description || '',
                                    image: p.image || p.image_url || '',
                                    stock: p.stock || 1,
                                    type: p.type || 'auto',
                                    brand: p.brand || '',
                                    article: p.article || '',
                                    specs: typeof p.specs === 'object' ? JSON.stringify(p.specs) : (p.specs || '')
                                  });
                                  setClonedFromProductName(p.name);
                                }}
                                className="flex items-center space-x-2 bg-white hover:bg-blue-50 border border-blue-200 hover:border-blue-400 p-2 rounded-xl transition-all shadow-sm max-w-[260px] text-left"
                              >
                                <div className="w-6 h-6 rounded bg-gray-50 overflow-hidden flex-shrink-0">
                                  <img 
                                    src={getSanitizedProductImage(p)} 
                                    className="w-full h-full object-cover" 
                                    referrerPolicy="no-referrer"
                                    onError={(e) => { (e.target as HTMLImageElement).src = getCuratedFallback(p.name, p.type, p.category, p.id); }}
                                  />
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="font-bold text-[10px] text-gray-800 truncate leading-tight">{p.name}</div>
                                  <div className="text-[8px] text-blue-600 font-black truncate">{p.price} грн • {p.brand || 'без бренду'}</div>
                                </div>
                              </button>
                            ))}
                        </div>
                      </div>
                    )}

                    {/* 2. Search / Filtered items */}
                    {templateSearchText ? (
                      <div className="border-t border-gray-100 pt-3">
                        <div className="text-[9px] font-bold text-gray-400 uppercase tracking-widest mb-1.5">Результати пошуку товарів-шаблонів:</div>
                        {products.filter(p => p.name.toLowerCase().includes(templateSearchText.toLowerCase()) || p.article?.toLowerCase().includes(templateSearchText.toLowerCase())).length === 0 ? (
                          <div className="text-[10px] text-gray-400 font-bold py-1">Товарів не знайдено за вашим запитом.</div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 max-h-40 overflow-y-auto pr-1">
                            {products
                              .filter(p => p.name.toLowerCase().includes(templateSearchText.toLowerCase()) || p.article?.toLowerCase().includes(templateSearchText.toLowerCase()))
                              .slice(0, 15)
                              .map(p => (
                                <button
                                  key={`search-tmpl-${p.id}`}
                                  type="button"
                                  onClick={() => {
                                    const internal = productInternals[String(p.id)];
                                    setNewProduct({
                                      name: p.name,
                                      price: p.price,
                                      purchase_price: internal?.purchase_price !== null && internal?.purchase_price !== undefined ? String(internal.purchase_price) : '',
                                      warehouse_location: internal?.warehouse_location || '',
                                      category: p.category,
                                      description: p.description || '',
                                      image: p.image || p.image_url || '',
                                      stock: p.stock || 1,
                                      type: p.type || 'auto',
                                      brand: p.brand || '',
                                      article: p.article || '',
                                      specs: typeof p.specs === 'object' ? JSON.stringify(p.specs) : (p.specs || '')
                                    });
                                    setClonedFromProductName(p.name);
                                  }}
                                  className="flex items-center space-x-2 bg-white hover:bg-blue-50 border border-gray-100 hover:border-blue-300 p-2 rounded-xl transition-all text-left shadow-sm min-w-0"
                                >
                                  <div className="w-7 h-7 rounded bg-gray-50 overflow-hidden flex-shrink-0">
                                    <img 
                                      src={getSanitizedProductImage(p)} 
                                      className="w-full h-full object-cover" 
                                      referrerPolicy="no-referrer"
                                      onError={(e) => { (e.target as HTMLImageElement).src = getCuratedFallback(p.name, p.type, p.category, p.id); }}
                                    />
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="font-bold text-[10px] text-gray-800 truncate leading-none">{p.name}</div>
                                    <div className="text-[8px] text-gray-400 font-mono truncate mt-0.5">{p.article || 'немає арт.'} • {p.price} грн</div>
                                  </div>
                                </button>
                              ))}
                          </div>
                        )}
                      </div>
                    ) : (
                      /* 3. Predefined default lists (ті які там зараз) */
                      <div>
                        <div className="text-[9px] font-bold text-gray-400 uppercase tracking-widest mb-1.5">Поточні товари (ті, які там зараз є):</div>
                        <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto pr-1">
                          {products
                            .slice(0, 6)
                            .map(p => (
                              <button
                                key={`curr-tmpl-${p.id}`}
                                type="button"
                                onClick={() => {
                                  const internal = productInternals[String(p.id)];
                                  setNewProduct({
                                    name: p.name,
                                    price: p.price,
                                    purchase_price: internal?.purchase_price !== null && internal?.purchase_price !== undefined ? String(internal.purchase_price) : '',
                                    warehouse_location: internal?.warehouse_location || '',
                                    category: p.category,
                                    description: p.description || '',
                                    image: p.image || p.image_url || '',
                                    stock: p.stock || 1,
                                    type: p.type || 'auto',
                                    brand: p.brand || '',
                                    article: p.article || '',
                                    specs: typeof p.specs === 'object' ? JSON.stringify(p.specs) : (p.specs || '')
                                  });
                                  setClonedFromProductName(p.name);
                                }}
                                className="flex items-center space-x-1.5 bg-white hover:bg-blue-50 border border-gray-200 hover:border-blue-300 py-1.5 px-3 rounded-full transition-all text-left shadow-sm text-[11px] font-bold text-gray-700"
                              >
                                <span className="opacity-75">📦</span> 
                                <span className="truncate max-w-[150px]">{p.name}</span>
                                <span className="text-[9px] text-blue-600">({p.price}₴)</span>
                              </button>
                            ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* PRODUCT ACTION FORM */}
                <form onSubmit={handleAddProduct} className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
                  <div className="space-y-2">
                    <div className="flex justify-between items-center">
                      <label className="text-sm font-bold text-gray-600">Назва</label>
                      {newProduct.name && (
                        <button 
                          type="button" 
                          onClick={() => setNewProduct({...newProduct, name: ''})}
                          className="text-[10px] text-red-500 hover:text-red-600 font-bold flex items-center gap-0.5 cursor-pointer bg-red-50 dark:bg-red-950/30 px-2 py-0.5 rounded-md"
                        >
                          Очистити
                        </button>
                      )}
                    </div>
                    <textarea 
                      required
                      rows={2}
                      value={newProduct.name}
                      onChange={e => setNewProduct({...newProduct, name: e.target.value})}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500/20 resize-none leading-relaxed text-sm"
                      placeholder="Введіть повну назву товару..."
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-gray-600">Ціна продажу (грн)</label>
                    <input 
                      type="number"
                      required
                      value={newProduct.price}
                      onFocus={(e) => e.target.select()}
                      onChange={e => setNewProduct({...newProduct, price: Number(e.target.value)})}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500/20 font-black"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-gray-600">Категорія</label>
                    <input 
                      required
                      value={newProduct.category}
                      onChange={e => setNewProduct({...newProduct, category: e.target.value})}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-gray-600">Тип</label>
                    <select 
                      value={newProduct.type}
                      onChange={e => setNewProduct({...newProduct, type: e.target.value as any})}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500/20 font-bold"
                    >
                      <option value="auto">Автотовари</option>
                      <option value="plumbing">Сантехніка</option>
                    </select>
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-bold text-gray-600">Бренд / Виробник</label>
                    <input 
                      value={newProduct.brand}
                      onChange={e => setNewProduct({...newProduct, brand: e.target.value})}
                      placeholder="Наприклад: Bosch, Grohe, ..."
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-gray-600">Артикул</label>
                    <input 
                      value={newProduct.article}
                      onChange={e => setNewProduct({...newProduct, article: e.target.value})}
                      placeholder="Наприклад: 123-ABC"
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500/20 font-mono text-xs"
                    />
                  </div>

                  <div className="col-span-1 sm:col-span-2 space-y-2">
                    <label className="text-sm font-bold text-gray-600">Опис</label>
                    <textarea 
                      value={newProduct.description}
                      onChange={e => setNewProduct({...newProduct, description: e.target.value})}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500/20 h-24"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-gray-600">Кількість на складі</label>
                    <input 
                      type="number"
                      value={newProduct.stock}
                      onFocus={(e) => e.target.select()}
                      onChange={e => setNewProduct({...newProduct, stock: Number(e.target.value)})}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-bold text-gray-600">Технічні характеристики (JSON формат)</label>
                    <input 
                      value={newProduct.specs}
                      onChange={e => setNewProduct({...newProduct, specs: e.target.value})}
                      placeholder='Наприклад: {"Матеріал": "Сталь", "Довжина": "10м"}'
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500/20 font-mono text-xs"
                    />
                  </div>

                  {/* Admin-Only Private Fields */}
                  <div className="col-span-1 sm:col-span-2 bg-amber-50/80 border border-amber-200 rounded-2xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-amber-800">
                        <Lock size={14} />
                        <span className="text-xs font-black uppercase tracking-wider">Тільки для адміна (на сайті приховано)</span>
                      </div>
                      {(() => {
                        const buyPrice = sanitizePurchasePrice(newProduct.purchase_price);
                        const sellPrice = Number(newProduct.price) || 0;
                        if (buyPrice === null) return null;
                        const profit = Math.round((sellPrice - buyPrice) * 100) / 100;
                        const marginPct = buyPrice > 0 ? Math.round(((sellPrice - buyPrice) / buyPrice) * 100) : null;
                        return (
                          <span className={`text-[11px] font-black px-2 py-0.5 rounded-lg ${profit >= 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}`}>
                            Прибуток: {profit >= 0 ? '+' : ''}{profit} грн{marginPct !== null ? ` (${marginPct >= 0 ? '+' : ''}${marginPct}%)` : ''}
                          </span>
                        );
                      })()}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-amber-900">Ціна закупівлі (грн)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={newProduct.purchase_price}
                          onChange={e => setNewProduct({ ...newProduct, purchase_price: e.target.value })}
                          placeholder="Не вказано"
                          className="w-full bg-white border border-amber-200 rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-amber-400/30 font-bold text-amber-950 text-sm"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-amber-900 flex items-center gap-1">
                          <MapPin size={12} />
                          <span>Місце на складі</span>
                        </label>
                        <input
                          type="text"
                          value={newProduct.warehouse_location}
                          onChange={e => setNewProduct({ ...newProduct, warehouse_location: e.target.value })}
                          placeholder="Наприклад: Стелаж А-1, полиця 2"
                          className="w-full bg-white border border-amber-200 rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-amber-400/30 font-semibold text-gray-900 text-sm"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="col-span-1 sm:col-span-2 space-y-2">
                    <div className="flex justify-between items-center">
                      <label className="text-sm font-bold text-gray-600">Керування фотографіями</label>
                      <a 
                        href={`https://www.google.com/search?tbm=isch&q=${encodeURIComponent(newProduct.name || 'змішувач автозапчастини')}`} 
                        target="_blank" 
                        rel="noreferrer"
                        className="text-[10px] sm:text-xs text-blue-600 hover:text-blue-700 font-bold flex items-center gap-1 hover:underline cursor-pointer"
                      >
                        <Sparkles size={12} className="text-amber-500 animate-pulse" />
                        <span>Шукати в Google Картинках</span>
                      </a>
                    </div>
                    <MultiImageUploader 
                      imagesString={newProduct.image || ''}
                      onChange={(newVal) => setNewProduct({...newProduct, image: newVal})}
                    />
                  </div>
                  {productSaveError && isAddingProduct && (
                    <div className="col-span-1 sm:col-span-2 flex items-start gap-2 bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold px-4 py-3 rounded-xl">
                      <AlertCircle size={15} className="shrink-0 mt-0.5" />
                      <span>{productSaveError}</span>
                    </div>
                  )}
                  <div className="col-span-1 sm:col-span-2 flex justify-end space-x-2 sm:space-x-4">
                    <button type="button" disabled={isSavingProduct} onClick={() => { setIsAddingProduct(false); setProductSaveError(null); }} className="px-4 sm:px-6 py-2.5 sm:py-3 font-bold text-gray-500 hover:text-gray-700 text-sm disabled:opacity-40">Скасувати</button>
                    <button type="submit" disabled={isSavingProduct} className="bg-blue-600 disabled:bg-blue-400 text-white px-5 sm:px-8 py-2.5 sm:py-3 rounded-xl font-bold hover:bg-blue-700 text-sm inline-flex items-center gap-2">
                      {isSavingProduct && <Loader2 size={15} className="animate-spin" />}
                      <span>{isSavingProduct ? 'Збереження...' : 'Зберегти товар'}</span>
                    </button>
                  </div>
                </form>
              </div>
            )}

            <div className="bg-white rounded-3xl border border-gray-200 overflow-hidden">
              {products.length === 0 && !productSearch && !isRefreshing && (
                <div className="p-10 sm:p-14 text-center space-y-4">
                  <div className="w-16 h-16 mx-auto rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                    <Upload size={28} />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-lg font-black text-gray-900">
                      Каталог порожній і готовий до нового імпорту
                    </h3>
                    <p className="text-xs text-gray-500 max-w-md mx-auto">
                      Завантажте новий прайс у форматі Excel (.xlsx, .xls), CSV або JSON — система автоматично прибере дублі, перевірить поля та збереже товари у Firestore.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                    <label className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-3 rounded-xl text-xs font-black shadow-md shadow-emerald-600/20 cursor-pointer transition-all">
                      <Upload size={15} />
                      <span>Завантажити прайс (XLSX / CSV / JSON)</span>
                      <input type="file" accept=".xlsx,.xls,.csv,.json" onChange={handleImportExcel} className="hidden" disabled={isImporting} />
                    </label>
                    <label className="inline-flex items-center gap-2 bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 px-4 py-3 rounded-xl text-xs font-bold cursor-pointer transition-all">
                      <Sparkles size={15} />
                      <span>Смарт-імпорт (AI колонки)</span>
                      <input
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        className="hidden"
                        disabled={isImporting}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleSmartImport(file);
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={handleDownloadTemplate}
                      className="inline-flex items-center gap-2 bg-gray-100 hover:bg-gray-200 text-gray-700 px-4 py-3 rounded-xl text-xs font-bold cursor-pointer transition-all"
                    >
                      <Download size={15} />
                      <span>Шаблон XLSX</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Mobile View: Cards Layout */}
              <div className="block md:hidden divide-y divide-gray-100">
                {products
                  .filter(p => {
                    if (photoProblemFilter !== 'all') {
                      const flag = getProductPhotoProblemFlag(p.specs);
                      if (photoProblemFilter === 'any_flagged' && !flag) return false;
                      if (photoProblemFilter !== 'any_flagged' && flag?.reason !== photoProblemFilter) return false;
                    }
                    const q = productSearch.toLowerCase();
                    if (!q) return true;
                    const internalLoc = productInternals[String(p.id)]?.warehouse_location || '';
                    return (
                      p.name.toLowerCase().includes(q) ||
                      p.article?.toLowerCase().includes(q) ||
                      p.brand?.toLowerCase().includes(q) ||
                      internalLoc.toLowerCase().includes(q)
                    );
                  })
                  .slice(0, visibleProductsCount)
                  .map(p => {
                    const internal = productInternals[String(p.id)];
                    const buyPrice = internal?.purchase_price ?? null;
                    const warehouseLoc = internal?.warehouse_location || '';
                    const profit = buyPrice !== null ? Math.round((Number(p.price) - buyPrice) * 100) / 100 : null;
                    return (
                    <div 
                      key={p.id} 
                      className={`p-4 space-y-3 transition-colors ${selectedProducts.includes(p.id) ? 'bg-blue-50/20' : ''}`}
                    >
                      <div className="flex items-start gap-3">
                        <button 
                          onClick={() => {
                            if (selectedProducts.includes(p.id)) setSelectedProducts(selectedProducts.filter(id => id !== p.id));
                            else setSelectedProducts([...selectedProducts, p.id]);
                          }}
                          className={`mt-1 h-5 w-5 rounded border flex items-center justify-center shrink-0 transition-colors ${
                            selectedProducts.includes(p.id) ? 'bg-blue-600 border-blue-600 text-white' : 'border-gray-300 text-transparent'
                          }`}
                        >
                          <CheckSquare size={14} className="stroke-[3]" />
                        </button>
                        
                        {/* Interactive Photo with Quick Change Camera Badge + Flag Problem Button */}
                        <div className="flex flex-col items-start gap-1.5 shrink-0">
                          <div 
                            onClick={() => setQuickPhotoProduct(p)}
                            className="relative w-14 h-14 bg-gray-50 rounded-xl overflow-hidden shrink-0 border border-gray-200/80 shadow-xs cursor-pointer group active:scale-95 transition-all"
                            title="Швидка зміна фото"
                          >
                            <img 
                              src={getSanitizedProductImage(p)} 
                              className="w-full h-full object-cover" 
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                (e.target as HTMLImageElement).src = getCuratedFallback(p.name, p.type, p.category, p.id);
                              }}
                            />
                            <div className="absolute inset-0 bg-black/25 opacity-0 active:opacity-100 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                              <Camera size={14} className="text-white drop-shadow" />
                            </div>
                            <span className="absolute bottom-0 right-0 p-1 bg-blue-600 text-white rounded-tl-md shadow-xs">
                              <Camera size={10} strokeWidth={2.5} />
                            </span>
                          </div>
                          <PhotoProblemFlagButton
                            product={p}
                            onFlagSaved={handleProductPhotoFlagSaved}
                            onError={(msg) => setCatalogBanner({ type: 'error', message: msg })}
                            compact
                          />
                        </div>
                        
                        <div className="flex-1 min-w-0">
                          <a 
                            href={`/product/${p.id}`} 
                            target="_blank" 
                            rel="noopener noreferrer"
                            className="text-sm font-black text-gray-950 hover:text-blue-600 break-words line-clamp-2"
                          >
                            {p.name}
                          </a>
                          <div className="flex flex-wrap items-center gap-2 mt-1">
                            <span className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider ${
                              p.type === 'auto' ? 'bg-blue-50 text-blue-600' : 'bg-indigo-50 text-indigo-600'
                            }`}>
                              {p.type === 'auto' ? 'Авто' : 'Сантех'}
                            </span>
                            <span className="text-[10px] text-gray-500 font-extrabold bg-gray-50 px-1.5 py-0.5 rounded border border-gray-100">{p.category}</span>
                            {p.article && (
                              <span className="text-[10px] font-mono text-gray-400 bg-gray-50 px-1 py-0.5 rounded">Арт: {p.article}</span>
                            )}
                          </div>
                          {(buyPrice !== null || warehouseLoc) && (
                            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                              {buyPrice !== null && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-bold text-amber-900">
                                  <Lock size={9} className="text-amber-600" />
                                  <span>Закуп: {buyPrice} грн</span>
                                  {profit !== null && (
                                    <span className={profit >= 0 ? 'text-emerald-700' : 'text-rose-600'}>
                                      ({profit >= 0 ? '+' : ''}{profit})
                                    </span>
                                  )}
                                </span>
                              )}
                              {warehouseLoc && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-bold text-slate-700">
                                  <MapPin size={9} className="text-amber-600 shrink-0" />
                                  <span className="truncate max-w-[160px]">{warehouseLoc}</span>
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                      
                      <div className="flex items-center justify-between pt-2 border-t border-gray-50 bg-gray-50/40 px-2 py-1.5 rounded-xl">
                        <div className="text-sm font-black text-gray-900">{p.price} грн</div>
                        <div className="flex items-center space-x-1.5">
                          {/* Dedicated Quick Photo Button for Mobile Admin */}
                          <button 
                            type="button"
                            onClick={() => setQuickPhotoProduct(p)} 
                            className="flex items-center gap-1 px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 active:bg-blue-200 text-blue-700 rounded-lg text-xs font-black transition-colors cursor-pointer"
                            title="Швидко змінити або зняти фото"
                          >
                            <Camera size={13} strokeWidth={2.2} />
                            <span>Змінити фото</span>
                          </button>
                          <button 
                            onClick={() => openEditProduct(p)} 
                            className="p-1.5 text-gray-500 hover:text-blue-600 hover:bg-white rounded-lg transition-colors border border-transparent hover:border-gray-100"
                            title="Редагувати всі поля"
                          >
                            <Edit size={16} />
                          </button>
                          <button 
                            onClick={() => handleDeleteProduct(p)} 
                            className="p-1.5 text-gray-500 hover:text-red-500 hover:bg-white rounded-lg transition-colors border border-transparent hover:border-gray-100"
                            title="Видалити"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </div>
                    </div>
                    );
                  })}
              </div>

              {/* Desktop View: Classical Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left min-w-[940px]">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      <th className="px-6 py-4 w-12">
                        <button 
                          onClick={() => {
                            if (selectedProducts.length === products.length) setSelectedProducts([]);
                            else setSelectedProducts(products.map(p => p.id));
                          }}
                          className="text-gray-400 hover:text-blue-600"
                        >
                          {selectedProducts.length === products.length ? <CheckSquare size={20} /> : <Square size={20} />}
                        </button>
                      </th>
                      <th className="px-6 py-4 font-bold text-gray-600">Товар</th>
                      <th className="px-6 py-4 font-bold text-gray-600">Тип</th>
                      <th className="px-6 py-4 font-bold text-gray-600">Категорія</th>
                      <th className="px-6 py-4 font-bold text-gray-600">Ціна продажу</th>
                      <th className="px-6 py-4 font-bold text-amber-800 bg-amber-50/60">
                        <span className="inline-flex items-center gap-1.5">
                          <Lock size={13} className="text-amber-600" />
                          <span>Закуп / Склад</span>
                        </span>
                      </th>
                      <th className="px-6 py-4 font-bold text-gray-600 text-right">Дії</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {products
                      .filter(p => {
                        if (photoProblemFilter !== 'all') {
                          const flag = getProductPhotoProblemFlag(p.specs);
                          if (photoProblemFilter === 'any_flagged' && !flag) return false;
                          if (photoProblemFilter !== 'any_flagged' && flag?.reason !== photoProblemFilter) return false;
                        }
                        const q = productSearch.toLowerCase();
                        if (!q) return true;
                        const internalLoc = productInternals[String(p.id)]?.warehouse_location || '';
                        return (
                          p.name.toLowerCase().includes(q) ||
                          p.article?.toLowerCase().includes(q) ||
                          internalLoc.toLowerCase().includes(q)
                        );
                      })
                      .slice(0, visibleProductsCount)
                      .map(p => {
                        const internal = productInternals[String(p.id)];
                        const buyPrice = internal?.purchase_price ?? null;
                        const warehouseLoc = internal?.warehouse_location || '';
                        const profit = buyPrice !== null ? Math.round((Number(p.price) - buyPrice) * 100) / 100 : null;
                        return (
                      <tr key={p.id} className={`hover:bg-gray-50/50 transition-colors ${selectedProducts.includes(p.id) ? 'bg-blue-50/30' : ''}`}>
                        <td className="px-6 py-4">
                          <button 
                            onClick={() => {
                              if (selectedProducts.includes(p.id)) setSelectedProducts(selectedProducts.filter(id => id !== p.id));
                              else setSelectedProducts([...selectedProducts, p.id]);
                            }}
                            className={`${selectedProducts.includes(p.id) ? 'text-blue-600' : 'text-gray-300 hover:text-gray-400'}`}
                          >
                            {selectedProducts.includes(p.id) ? <CheckSquare size={20} /> : <Square size={20} />}
                          </button>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-start space-x-3">
                            <div 
                              onClick={() => setQuickPhotoProduct(p)} 
                              className="relative w-12 h-12 bg-gray-100 rounded-lg overflow-hidden border border-gray-100 shadow-sm shrink-0 cursor-pointer group"
                              title="Швидка зміна фото"
                            >
                              <img 
                                src={getSanitizedProductImage(p)} 
                                className="w-full h-full object-cover" 
                                referrerPolicy="no-referrer" 
                                onError={(e) => {
                                  (e.target as HTMLImageElement).src = getCuratedFallback(p.name, p.type, p.category, p.id);
                                }}
                              />
                              <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                <Camera size={14} className="text-white drop-shadow" />
                              </div>
                            </div>
                            <div className="min-w-0 space-y-1">
                              <a 
                                href={`/product/${p.id}`} 
                                target="_blank" 
                                rel="noopener noreferrer"
                                className="font-bold text-gray-900 hover:text-blue-600 transition-colors block leading-snug"
                              >
                                {p.name}
                              </a>
                              <PhotoProblemFlagButton
                                product={p}
                                onFlagSaved={handleProductPhotoFlagSaved}
                                onError={(msg) => setCatalogBanner({ type: 'error', message: msg })}
                                compact
                              />
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <span className={`px-2 py-1 rounded-md text-[10px] font-black uppercase ${p.type === 'auto' ? 'bg-blue-50 text-blue-600' : 'bg-indigo-50 text-indigo-600'}`}>
                            {p.type === 'auto' ? 'Авто' : 'Сантех'}
                          </span>
                        </td>
                        <td className="px-6 py-4 text-gray-600">{p.category}</td>
                        <td className="px-6 py-4 font-bold text-gray-900 whitespace-nowrap">{p.price} грн</td>
                        <td className="px-6 py-4 bg-amber-50/25">
                          {buyPrice === null && !warehouseLoc ? (
                            <span className="text-xs text-gray-300">—</span>
                          ) : (
                            <div className="space-y-1">
                              {buyPrice !== null && (
                                <div className="flex items-center gap-1.5 text-xs whitespace-nowrap">
                                  <span className="font-bold text-amber-900">{buyPrice} грн</span>
                                  {profit !== null && (
                                    <span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${profit >= 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                                      {profit >= 0 ? '+' : ''}{profit}
                                    </span>
                                  )}
                                </div>
                              )}
                              {warehouseLoc && (
                                <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 bg-white border border-amber-200/80 px-1.5 py-0.5 rounded max-w-[180px]" title={warehouseLoc}>
                                  <MapPin size={10} className="text-amber-600 shrink-0" />
                                  <span className="truncate">{warehouseLoc}</span>
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-6 py-4 text-right">
                          <div className="flex items-center justify-end space-x-2">
                            <button onClick={() => setQuickPhotoProduct(p)} className="p-2 text-gray-400 hover:text-blue-600 transition-colors" title="Швидка зміна фото"><Camera size={18} /></button>
                            <button onClick={() => openEditProduct(p)} className="p-2 text-gray-400 hover:text-blue-600 transition-colors" title="Редагувати"><Edit size={18} /></button>
                            <button onClick={() => handleDeleteProduct(p)} className="p-2 text-gray-400 hover:text-red-500 transition-colors" title="Видалити"><Trash2 size={18} /></button>
                          </div>
                        </td>
                      </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
              {products.length > visibleProductsCount && (
                <div className="p-12 border-t border-gray-100 flex justify-center">
                  <button
                    onClick={() => setVisibleProductsCount(prev => prev + 50)}
                    className="px-8 py-4 bg-gray-900 text-white font-bold rounded-2xl hover:bg-blue-600 transition-all active:scale-95 shadow-lg shadow-gray-200/50 flex items-center gap-3"
                  >
                    <Package size={20} />
                    <span>Показати ще 50 товарів</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'orders' && (
          <div className="space-y-6">
            <div className="bg-white p-4 sm:p-6 rounded-[24px] border border-gray-200 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="text-xl sm:text-2xl font-black text-gray-900 tracking-tight flex items-center gap-2">
                  <span>Замовлення</span>
                  <span className="text-xs font-black bg-blue-100 text-blue-700 px-2.5 py-1 rounded-full">{orders.length} шт</span>
                </h1>
                <p className="text-xs text-gray-400 mt-1 font-semibold">Переглядайте та оновлюйте поточні замовлення клієнтів</p>
              </div>
              
              <button 
                onClick={handleExportOrders}
                className="flex items-center justify-center space-x-2 bg-white border border-gray-200 px-5 py-2.5 rounded-xl font-bold hover:bg-gray-50 transition-all text-xs sm:text-sm text-gray-700 w-full sm:w-auto active:scale-95 shadow-sm"
              >
                <Download size={14} />
                <span>Експорт у XLSX</span>
              </button>
            </div>

            <div className="bg-white rounded-3xl border border-gray-200 overflow-hidden">
              {/* Mobile view: Orders Cards Layout */}
              <div className="block md:hidden divide-y divide-gray-100">
                {orders.map(o => (
                  <div key={o.id} className="p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono font-bold text-gray-400 bg-gray-50 border border-gray-100 px-2 py-0.5 rounded">
                        #{o.id.toString().substring(0, 8)}
                      </span>
                      
                      <div className="relative">
                        <select 
                          value={o.status}
                          onChange={e => handleUpdateOrderStatus(o.id, e.target.value)}
                          className={`text-xs font-bold px-3 py-1.5 rounded-full border-none focus:ring-1 focus:ring-blue-500/20 cursor-pointer appearance-none pr-8 ${
                            o.status === 'delivered' ? 'bg-emerald-50 text-emerald-600' :
                            o.status === 'cancelled' ? 'bg-red-50 text-red-600' :
                            'bg-blue-50 text-blue-600'
                          }`}
                        >
                          <option value="pending">Очікує</option>
                          <option value="processing">В роботі</option>
                          <option value="shipped">Відправлено</option>
                          <option value="delivered">Доставлено</option>
                          <option value="cancelled">Скасовано</option>
                        </select>
                        <div className={`pointer-events-none absolute inset-y-0 right-0 flex items-center px-2 pr-3 ${
                          o.status === 'delivered' ? 'text-emerald-500' :
                          o.status === 'cancelled' ? 'text-red-500' :
                          'text-blue-500'
                        }`}>
                          <svg className="fill-current h-4 w-4" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">
                            <path d="M9.293 12.95l.707.707L15.657 8l-1.414-1.414L10 10.828 5.757 6.586 4.343 8z"/>
                          </svg>
                        </div>
                      </div>
                    </div>
                    
                    <div className="space-y-1">
                      <div className="text-sm font-black text-gray-900">{o.phone}</div>
                      <div className="text-xs text-gray-500 bg-gray-50 p-2 rounded-lg border border-gray-100/40">{o.delivery_address}</div>
                    </div>
                    
                    <div className="space-y-1 bg-gray-50/50 p-2.5 rounded-lg border border-gray-100/30">
                      <div className="text-[10px] font-black uppercase text-gray-400 tracking-wider">Товари:</div>
                      <div className="space-y-1">
                        {o.items.map((i, index) => (
                          <div key={index} className="text-xs text-gray-700 flex justify-between">
                            <span className="font-semibold line-clamp-1">{i.name}</span>
                            <span className="font-extrabold shrink-0 text-gray-900 ml-2">x{i.quantity}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                    
                    <div className="flex justify-between items-center pt-1">
                      <span className="text-xs font-bold text-gray-400">Загальна вартість:</span>
                      <span className="text-sm font-black text-blue-600 bg-blue-50/50 px-2.5 py-1 rounded-lg">{o.total_price} грн</span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop view: Classic Orders Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left min-w-[750px]">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      <th className="px-6 py-4 font-bold text-gray-600">ID</th>
                      <th className="px-6 py-4 font-bold text-gray-600">Клієнт</th>
                      <th className="px-6 py-4 font-bold text-gray-600">Товари</th>
                      <th className="px-6 py-4 font-bold text-gray-600">Сума</th>
                      <th className="px-6 py-4 font-bold text-gray-600">Статус</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {orders.map(o => (
                      <tr key={o.id} className="hover:bg-gray-50/50 transition-colors">
                        <td className="px-6 py-4 font-mono text-sm text-gray-500">#{o.id}</td>
                        <td className="px-6 py-4">
                          <div className="font-bold text-gray-900">{o.phone}</div>
                          <div className="text-xs text-gray-500">{o.delivery_address}</div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="text-sm text-gray-600">
                            {o.items.map(i => `${i.name} (x${i.quantity})`).join(', ')}
                          </div>
                        </td>
                        <td className="px-6 py-4 font-bold text-gray-900">{o.total_price} грн</td>
                        <td className="px-6 py-4">
                          <select 
                            value={o.status}
                            onChange={e => handleUpdateOrderStatus(o.id, e.target.value)}
                            className={`text-xs font-bold px-3 py-1.5 rounded-full border-none focus:ring-0 cursor-pointer ${
                              o.status === 'delivered' ? 'bg-emerald-50 text-emerald-600' :
                              o.status === 'cancelled' ? 'bg-red-50 text-red-600' :
                              'bg-blue-50 text-blue-600'
                            }`}
                          >
                            <option value="pending">Очікує</option>
                            <option value="processing">В роботі</option>
                            <option value="shipped">Відправлено</option>
                            <option value="delivered">Доставлено</option>
                            <option value="cancelled">Скасовано</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'blog' && (
          <div className="space-y-8">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <h1 className="text-2xl sm:text-4xl font-black text-gray-900">Управління блогом</h1>
              <div className="flex flex-wrap gap-2 sm:gap-4">
                <button 
                  onClick={seedBlogPosts}
                  disabled={isRefreshing}
                  className="flex items-center space-x-2 bg-white border border-gray-200 px-4 py-2.5 sm:px-6 sm:py-3 rounded-xl font-bold hover:bg-gray-50 transition-all text-xs sm:text-sm"
                >
                  <Sparkles size={18} className="text-blue-600" />
                  <span>Демо-статті</span>
                </button>
                <button 
                  onClick={async () => {
                    if (confirm('Бажаєте, щоб система автоматично написала нову корисну SEO-статтю для вашого блогу?')) {
                      setIsGeneratingPost(true);
                      try {
                        const authHeaders = await getAdminAuthHeaders();
                        const response = await fetch('/api/blog/generate', {
                          method: 'POST',
                          headers: { ...authHeaders }
                        });
                        const data = await response.json();
                        if (data.success) {
                          alert('Нову корисну статтю успішно створено та додано до блогу!');
                          refreshAllData();
                        } else {
                          console.error('Generation error:', data);
                          alert(`Помилка: ${data.error || 'Не вдалося створити статтю'}\n\nПорада: Перевірте вкладку "Діагностика БД", можливо таблиця "blog" ще не створена.`);
                        }
                      } catch (err: any) {
                        alert(`Помилка при автоматичному створенні статті: ${err.message}\n\nПереконайтеся, що сервер запущений та налаштований GEMINI_API_KEY.`);
                      } finally {
                        setIsGeneratingPost(false);
                      }
                    }
                  }}
                  disabled={isGeneratingPost}
                  className="flex items-center space-x-2 bg-purple-50 text-purple-600 border border-purple-100 px-4 py-2.5 sm:px-6 sm:py-3 rounded-xl font-bold hover:bg-purple-100 transition-all text-xs sm:text-sm"
                >
                  <Wand2 size={18} className={isGeneratingPost ? 'animate-bounce' : ''} />
                  <span>Генерація SEO-статті</span>
                </button>
                <button 
                  onClick={() => setIsAddingPost(true)}
                  className="flex items-center space-x-2 bg-blue-600 text-white px-4 py-2.5 sm:px-6 sm:py-3 rounded-xl font-bold hover:bg-blue-700 transition-all text-xs sm:text-sm"
                >
                  <Plus size={18} />
                  <span>Нова стаття</span>
                </button>
              </div>
            </div>

            {isAddingPost && (
              <div className="bg-white p-5 sm:p-8 rounded-3xl border border-blue-100 shadow-xl">
                <form onSubmit={handleAddPost} className="space-y-6">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
                    <div className="space-y-2">
                      <label className="text-sm font-bold text-gray-600">Заголовок</label>
                      <input 
                        required
                        value={newPost.title}
                        onChange={e => setNewPost({...newPost, title: e.target.value})}
                        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-bold text-gray-600">Категорія</label>
                      <input 
                        required
                        value={newPost.category}
                        onChange={e => setNewPost({...newPost, category: e.target.value})}
                        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3"
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-gray-600">Короткий опис</label>
                    <textarea 
                      required
                      value={newPost.excerpt}
                      onChange={e => setNewPost({...newPost, excerpt: e.target.value})}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 h-20"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-bold text-gray-600">Контент (Markdown)</label>
                    <textarea 
                      required
                      value={newPost.content}
                      onChange={e => setNewPost({...newPost, content: e.target.value})}
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 h-64 font-mono text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-6">
                    <div className="space-y-2">
                      <label className="text-sm font-bold text-gray-600">Автор</label>
                      <input 
                        value={newPost.author}
                        onChange={e => setNewPost({...newPost, author: e.target.value})}
                        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-bold text-gray-600">Час читання</label>
                      <input 
                        value={newPost.readTime}
                        onChange={e => setNewPost({...newPost, readTime: e.target.value})}
                        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-bold text-gray-600">URL зображення</label>
                      <input 
                        value={newPost.image}
                        onChange={e => setNewPost({...newPost, image: e.target.value})}
                        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end space-x-4">
                    <button type="button" onClick={() => setIsAddingPost(false)} className="px-6 py-3 font-bold text-gray-500">Скасувати</button>
                    <button type="submit" className="bg-blue-600 text-white px-8 py-3 rounded-xl font-bold">Опублікувати</button>
                  </div>
                </form>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4">
              {blogPosts.map(post => (
                <div key={post.id} className="bg-white p-4 sm:p-6 rounded-3xl border border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4 group">
                  <div className="flex items-center space-x-4">
                    <div className="w-12 h-12 sm:w-16 sm:h-16 bg-gray-100 rounded-2xl overflow-hidden shrink-0 border border-gray-100 shadow-sm">
                      <img src={post.image || `https://picsum.photos/seed/${post.id}/100/100`} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-bold text-gray-900 text-sm sm:text-base truncate">{post.title}</h3>
                      <div className="text-xs text-gray-400 font-semibold mt-0.5">{post.category} • {post.author} • {new Date(post.createdAt).toLocaleDateString()}</div>
                    </div>
                  </div>
                  <div className="flex items-center justify-end space-x-3 sm:space-x-1 border-t sm:border-t-0 pt-2 sm:pt-0 shrink-0 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
                    <button 
                      onClick={() => setEditingPost(post)} 
                      className="p-2 sm:p-1.5 text-gray-500 hover:text-blue-600 bg-gray-50 sm:bg-transparent rounded-xl border border-gray-100 sm:border-transparent transition-all hover:bg-white flex items-center justify-center h-10 w-10 sm:h-auto sm:w-auto"
                      title="Редагувати"
                    >
                      <Edit size={18} />
                    </button>
                    <button 
                      onClick={() => handleDeletePost(post.id)} 
                      className="p-2 sm:p-1.5 text-gray-500 hover:text-red-500 bg-gray-50 sm:bg-transparent rounded-xl border border-gray-100 sm:border-transparent transition-all hover:bg-white flex items-center justify-center h-10 w-10 sm:h-auto sm:w-auto"
                      title="Видалити"
                    >
                      <Trash2 size={18} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {(activeTab as any) === 'content' && (
          <div className="space-y-6 sm:space-y-8">
            <h1 className="text-2xl sm:text-4xl font-black text-gray-900">Редактор контенту</h1>
            
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-8">
              {['auto', 'plumbing'].map(type => (
                <div key={type} className="bg-white p-5 sm:p-8 rounded-[24px] sm:rounded-[32px] border border-gray-200 space-y-4 sm:space-y-6">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-base sm:text-xl font-black uppercase tracking-wider text-gray-400">
                      {type === 'auto' ? 'Автотовари' : 'Сантехніка'}
                    </h3>
                    <div className={`px-2.5 py-1 rounded-full text-[10px] font-black uppercase ${type === 'auto' ? 'bg-blue-50 text-blue-600' : 'bg-indigo-50 text-indigo-600'}`}>
                      Hero Section
                    </div>
                  </div>

                  <div className="space-y-3 sm:space-y-4">
                    <div className="space-y-1 sm:space-y-2">
                      <label className="text-xs sm:text-sm font-bold text-gray-500">Badge Text</label>
                      <input 
                        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 sm:py-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20" 
                        value={heroContent?.[type]?.badge || ''} 
                        onChange={e => setHeroContent({...heroContent, [type]: {...heroContent[type], badge: e.target.value}})}
                      />
                    </div>
                    <div className="space-y-1 sm:space-y-2">
                      <label className="text-xs sm:text-sm font-bold text-gray-500">Title</label>
                      <input 
                        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 sm:py-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20" 
                        value={heroContent?.[type]?.title || ''} 
                        onChange={e => setHeroContent({...heroContent, [type]: {...heroContent[type], title: e.target.value}})}
                      />
                    </div>
                    <div className="space-y-1 sm:space-y-2">
                      <label className="text-xs sm:text-sm font-bold text-gray-500">Description</label>
                      <textarea 
                        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 sm:py-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 h-24" 
                        value={heroContent?.[type]?.description || ''} 
                        onChange={e => setHeroContent({...heroContent, [type]: {...heroContent[type], description: e.target.value}})}
                      />
                    </div>
                    <div className="space-y-1 sm:space-y-2">
                      <label className="text-xs sm:text-sm font-bold text-gray-500">Button Text</label>
                      <input 
                        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 sm:py-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20" 
                        value={heroContent?.[type]?.button || ''} 
                        onChange={e => setHeroContent({...heroContent, [type]: {...heroContent[type], button: e.target.value}})}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-end pt-2">
              <button 
                onClick={handleSaveHeroContent}
                className="bg-blue-600 text-white px-8 sm:px-12 py-3.5 sm:py-4 rounded-xl font-black text-sm sm:text-base shadow-xl shadow-blue-600/20 hover:bg-blue-700 transition-all w-full sm:w-auto text-center"
              >
                Зберегти всі зміни
              </button>
            </div>
          </div>
        )}
        {(activeTab as any) === 'settings' && (
          <div className="space-y-6 sm:space-y-8">
            <h1 className="text-2xl sm:text-4xl font-black text-gray-900">Налаштування магазину</h1>
            <AdminFirebaseMigrationPanel
              products={products}
              onImportCompleted={refreshAllData}
            />
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-8">
              <div className="bg-white p-5 sm:p-8 rounded-[24px] sm:rounded-[32px] border border-gray-200 space-y-6">
                <h3 className="text-lg sm:text-xl font-bold">Загальні</h3>
                <div className="space-y-4">
                  <div className="flex items-center justify-between p-4 bg-gray-50 rounded-2xl gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-sm sm:text-base">Технічний банер</div>
                      <div className="text-xs text-gray-400 sm:text-gray-500">Показати банер про тех. роботи (товар у наявності)</div>
                    </div>
                    <div 
                      onClick={() => handleToggleSetting('techBannerMode', !settings.techBannerMode)}
                      className={`w-12 h-6 rounded-full relative cursor-pointer transition-colors shrink-0 ${settings.techBannerMode ? 'bg-blue-600' : 'bg-gray-200'}`}
                    >
                      <div className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow-sm transition-all ${settings.techBannerMode ? 'right-1' : 'left-1'}`} />
                    </div>
                  </div>
                  <div className="flex items-center justify-between p-4 bg-gray-50 rounded-2xl gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-sm sm:text-base">Режим обслуговування</div>
                      <div className="text-xs text-gray-400 sm:text-gray-500">Тимчасово закрити магазин для покупців</div>
                    </div>
                    <div 
                      onClick={() => handleToggleSetting('maintenanceMode', !settings.maintenanceMode)}
                      className={`w-12 h-6 rounded-full relative cursor-pointer transition-colors shrink-0 ${settings.maintenanceMode ? 'bg-blue-600' : 'bg-gray-200'}`}
                    >
                      <div className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow-sm transition-all ${settings.maintenanceMode ? 'right-1' : 'left-1'}`} />
                    </div>
                  </div>
                  <div className="flex items-center justify-between p-4 bg-gray-50 rounded-2xl gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-sm sm:text-base">Сповіщення про замовлення</div>
                      <div className="text-xs text-gray-400 sm:text-gray-500">Отримувати email про нові замовлення</div>
                    </div>
                    <div 
                      onClick={() => handleToggleSetting('notifications', !settings.notifications)}
                      className={`w-12 h-6 rounded-full relative cursor-pointer transition-colors shrink-0 ${settings.notifications ? 'bg-blue-600' : 'bg-gray-200'}`}
                    >
                      <div className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow-sm transition-all ${settings.notifications ? 'right-1' : 'left-1'}`} />
                    </div>
                  </div>
                </div>
              </div>
              <div className="bg-white p-5 sm:p-8 rounded-[24px] sm:rounded-[32px] border border-gray-200 space-y-6">
                <h3 className="text-lg sm:text-xl font-bold">Контакти</h3>
                <div className="space-y-4">
                  <div className="space-y-1 sm:space-y-2">
                    <label className="text-xs sm:text-sm font-bold text-gray-500">Email підтримки</label>
                    <input 
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 sm:py-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20" 
                      value={settings.supportEmail} 
                      onChange={e => setSettings({...settings, supportEmail: e.target.value})}
                    />
                  </div>
                  <div className="space-y-1 sm:space-y-2">
                    <label className="text-xs sm:text-sm font-bold text-gray-500">Телефон</label>
                    <input 
                      className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 sm:py-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20" 
                      value={settings.phone} 
                      onChange={e => setSettings({...settings, phone: e.target.value})}
                    />
                  </div>
                  <button 
                    onClick={handleSaveSettings}
                    className="w-full bg-blue-600 text-white py-3 rounded-xl font-bold hover:bg-blue-700 transition-all text-sm sm:text-base mt-2"
                  >
                    Зберегти налаштування
                  </button>
                </div>
              </div>

              <div className="bg-white p-5 sm:p-8 rounded-[24px] sm:rounded-[32px] border border-gray-200 space-y-6 col-span-1 lg:col-span-2">
                <h3 className="text-lg sm:text-xl font-bold">Інтеграція з UTR (Order24)</h3>
                <div className="p-4 sm:p-6 bg-gray-50 rounded-2xl space-y-4 animate-none">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <div className="font-bold text-sm sm:text-base">Синхронізація прайс-листів</div>
                      <div className="text-xs sm:text-sm text-gray-400 sm:text-gray-500">Отримати актуальні товари та ціни з UTR API</div>
                    </div>
                    <button 
                      onClick={handleSyncUTR}
                      disabled={isSyncingUTR}
                      className={`px-6 sm:px-8 py-2.5 sm:py-3 rounded-xl font-bold transition-all text-xs sm:text-sm w-full sm:w-auto text-center ${
                        isSyncingUTR ? 'bg-gray-200 text-gray-400 cursor-not-allowed' : 'bg-blue-600 text-white hover:bg-blue-700 shadow-lg shadow-blue-200/50'
                      }`}
                    >
                      {isSyncingUTR ? 'Синхронізація...' : 'Синхронізувати зараз'}
                    </button>
                  </div>
                  <div className="p-4 bg-blue-50 border border-blue-100 rounded-xl flex items-start space-x-3">
                    <Package className="text-blue-500 shrink-0" size={20} />
                    <div className="text-xs text-blue-800">
                      Переконайтеся, що ви додали <code className="bg-blue-100 px-1 rounded font-bold">UTR_API_KEY</code> у налаштуваннях проекту.
                    </div>
                  </div>
                </div>
              </div>

              <div className="bg-white p-8 rounded-3xl border border-gray-200 space-y-6 col-span-1 md:col-span-2">
                <h3 className="text-xl font-bold">API для розробників</h3>
                <div className="p-6 bg-gray-50 rounded-2xl space-y-4">
                  <div className="flex items-center space-x-2 text-blue-600">
                    <code className="bg-blue-50 px-2 py-1 rounded font-bold">POST /api/external/products</code>
                  </div>
                  <p className="text-sm text-gray-600">
                    Ви можете додавати товари через зовнішній API. Для авторизації використовуйте заголовок <code className="bg-gray-200 px-1 rounded">x-api-key</code>.
                  </p>
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-gray-400 uppercase">Приклад запиту (JSON)</div>
                    <pre className="bg-gray-900 text-gray-300 p-4 rounded-xl text-xs overflow-x-auto">
{`{
  "name": "Новий товар",
  "price": 1000,
  "type": "auto",
  "category": "Запчастини",
  "description": "Опис товару",
  "stock": 10
}`}
                    </pre>
                  </div>
                  <div className="p-4 bg-amber-50 border border-amber-100 rounded-xl flex items-start space-x-3">
                    <AlertTriangle className="text-amber-500 shrink-0" size={20} />
                    <div className="text-xs text-amber-800">
                      Ключ API налаштовується в системних змінних оточення (<code className="bg-amber-100 px-1 rounded">EXTERNAL_API_KEY</code>).
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'chat' && (
          <AdminChatTab />
        )}

        {activeTab === 'ai_photos' && (
          <AdminAiPhotoStudio
            products={products}
            preselectedIds={selectedProducts}
            onClearPreselected={() => setSelectedProducts([])}
            onProductUpdated={(updatedProduct) => {
              setProducts(prev => prev.map(p => p.id === updatedProduct.id ? {
                ...updatedProduct,
                raw_image_url: (updatedProduct as any).image_url || updatedProduct.image,
              } : p));
            }}
            onBatchUpdated={refreshAllData}
          />
        )}

        {activeTab === ('diagnostics' as any) && (
          <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-4xl font-black text-gray-900">Діагностика бази даних</h1>
                <p className="text-gray-500 font-medium">Перевірка з'єднання та структури Supabase</p>
              </div>
              <button 
                onClick={refreshAllData}
                className="flex items-center space-x-2 bg-blue-600 text-white px-6 py-3 rounded-xl font-bold hover:bg-blue-700 transition-all font-mono text-sm"
              >
                <RotateCw className={isRefreshing ? 'animate-spin' : ''} size={18} />
                <span>REFRESH_DIAGNOSTICS</span>
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 mb-8">
              <div className="lg:col-span-2 bg-white dark:bg-gray-800 p-8 rounded-[32px] border border-gray-100 dark:border-gray-700 shadow-sm">
                <h3 className="text-xl font-black mb-6 flex items-center gap-3">
                  <Settings className="text-blue-600" />
                  Налаштування бази даних (Cloud Firestore)
                </h3>
                <div className="space-y-6">
                  <div className="bg-green-50 dark:bg-green-900/20 border border-green-100 dark:border-green-800 p-6 rounded-[24px]">
                    <div className="flex items-start gap-4">
                      <div className="bg-green-100 dark:bg-green-900/40 p-3 rounded-xl">
                        <ShieldCheck className="text-green-600 dark:text-green-400" size={24} />
                      </div>
                      <div>
                        <h4 className="font-black text-green-900 dark:text-green-300 mb-1 uppercase text-sm">Cloud Firestore активна</h4>
                        <p className="text-xs text-green-700/80 dark:text-green-400/80 leading-relaxed font-medium">
                          Магазин працює напряму з хмарною базою даних <b>Cloud Firestore</b> з автоматичним кешуванням каталогу в IndexedDB для швидкого пошуку та захисту від перевищення квот.
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="p-6 bg-gray-50 dark:bg-gray-900 rounded-[24px] border border-gray-100 dark:border-gray-800">
                    <p className="text-[10px] font-black uppercase text-gray-400 mb-4 ml-1">Активна конфігурація Firebase:</p>
                    <div className="space-y-3">
                      <div>
                        <div className="text-[9px] text-gray-400 mb-1">FIREBASE PROJECT ID</div>
                        <div className="font-mono text-[11px] font-bold text-gray-700 dark:text-gray-200 break-all">{firebaseConfig.projectId}</div>
                      </div>
                      <div>
                        <div className="text-[9px] text-gray-400 mb-1">FIRESTORE DATABASE ID</div>
                        <div className="font-mono text-[11px] font-bold text-gray-700 dark:text-gray-200 break-all">{firebaseConfig.firestoreDatabaseId}</div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="bg-white dark:bg-gray-800 p-8 rounded-[32px] border border-gray-100 dark:border-gray-700 shadow-sm flex flex-col">
                <h3 className="text-xl font-black mb-6 flex items-center gap-3">
                  <ShieldAlert className="text-blue-600" />
                  Статус підключення
                </h3>
                <div className="space-y-4 flex-1">
                  <div className="p-4 bg-gray-50 dark:bg-gray-900/50 rounded-2xl">
                    <div className="text-[10px] text-gray-400 uppercase font-black mb-1">Статус запиту:</div>
                    <div className="font-bold flex flex-col space-y-1">
                      <div className="flex items-center justify-between">
                        <span className={totalProductsCount > 0 ? 'text-green-600' : 'text-red-500'}>
                          {totalProductsCount > 0 ? 'База активна' : fetchError ? 'ПОМИЛКА ЗАПИТУ' : 'ПОРОЖНЯ БАЗА'}
                        </span>
                        <span className="bg-white dark:bg-gray-800 px-2 py-0.5 rounded border dark:border-gray-700 text-xs">
                          {totalProductsCount.toLocaleString('uk-UA')} товарів
                        </span>
                      </div>
                      {fetchError && (
                        <div className="text-[10px] text-red-600 bg-red-50 p-2 rounded-lg break-all mt-2 border border-red-100">
                          <b>Помилка:</b> {fetchError}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="p-4 bg-gray-50 dark:bg-gray-900/50 rounded-2xl">
                    <div className="text-[10px] text-gray-400 uppercase font-black mb-1">Сесія адміністратора (Firestore Write):</div>
                    <div className="text-xs font-bold text-gray-800 dark:text-gray-200">
                      {auth.currentUser?.email ? (
                        <span className="text-green-600">Google Auth: {auth.currentUser.email}</span>
                      ) : (
                        <span className="text-amber-600">Локальний режим (для запису/замовлень увійдіть через Google)</span>
                      )}
                    </div>
                    {!auth.currentUser?.email && (
                      <button
                        onClick={async () => {
                          try {
                            await signInWithGoogle();
                            await refreshAllData();
                          } catch (err: any) {
                            alert('Помилка Google входу: ' + (err?.message || err));
                          }
                        }}
                        className="mt-3 w-full py-2.5 bg-blue-600 text-white rounded-xl text-xs font-bold hover:bg-blue-700 transition-all"
                      >
                        Увійти через Google ({formatAdminEmailsLabel()})
                      </button>
                    )}
                  </div>

                  <div className="flex flex-col gap-2 pt-2">
                    <button
                      onClick={async () => {
                        const ok = await testConnection();
                        const { data, error } = await supabase.from('products').select('id,name,type,price').limit(1);
                        if (error) {
                          alert(`Помилка з'єднання: ${JSON.stringify(error, null, 2)}`);
                        } else {
                          alert(`З'єднання з Firestore ${ok ? 'активне' : 'з кешу'}! Товарів у базі: ${totalProductsCount}. Приклад: ${JSON.stringify(data?.[0] || {}, null, 2)}`);
                        }
                      }}
                      className="w-full py-2.5 bg-blue-600 text-white rounded-xl text-xs font-bold hover:bg-blue-700 flex items-center justify-center gap-2"
                    >
                      <Wand2 size={14} />
                      ТЕСТУВАТИ З'ЄДНАННЯ З FIRESTORE
                    </button>
                    <button
                      onClick={async () => {
                        await invalidateProductsCache();
                        await refreshAllData();
                        alert('Кеш каталогу очищено та синхронізовано з Firestore!');
                      }}
                      className="w-full py-2.5 bg-purple-600 text-white rounded-xl text-xs font-bold hover:bg-purple-700 flex items-center justify-center gap-2"
                    >
                      <RotateCw size={14} />
                      ОНОВИТИ КЕШ КАТАЛОГУ
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <AdminFirebaseMigrationPanel
              products={products}
              onImportCompleted={refreshAllData}
            />
          </div>
        )}
      </main>
      {/* Global Progress Overlay */}
      <AnimatePresence>
        {isImporting && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-gray-900/80 backdrop-blur-md">
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              className="bg-white dark:bg-gray-800 rounded-[40px] p-8 md:p-12 text-center max-w-sm w-full shadow-2xl space-y-6"
            >
              <div className="relative w-32 h-32 mx-auto">
                <svg className="w-full h-full transform -rotate-90">
                  <circle
                    cx="64"
                    cy="64"
                    r="58"
                    stroke="currentColor"
                    strokeWidth="8"
                    fill="transparent"
                    className="text-gray-100 dark:text-gray-700"
                  />
                  <motion.circle
                    cx="64"
                    cy="64"
                    r="58"
                    stroke="currentColor"
                    strokeWidth="8"
                    fill="transparent"
                    strokeDasharray="364"
                    animate={{ strokeDashoffset: 364 - (importProgress / 100) * 364 }}
                    className="text-blue-600"
                  />
                </svg>
                <div className="absolute inset-0 flex items-center justify-center flex-col">
                  <span className="text-3xl font-black text-gray-900 dark:text-white">{importProgress}%</span>
                </div>
              </div>
              
              <div className="space-y-2">
                <h3 className="text-2xl font-black text-gray-900 dark:text-white">Триває обробка...</h3>
                
                {importStats.total > 0 && (
                  <div className="bg-gray-50 dark:bg-gray-900/40 rounded-2xl p-4 border border-gray-100 dark:border-gray-800">
                    <div className="flex justify-between text-sm font-bold mb-1">
                      <span className="text-gray-500">Додано товарів:</span>
                      <span className="text-blue-600">{importStats.current} з {importStats.total}</span>
                    </div>
                    <p className="text-[10px] text-gray-400 truncate mt-1">
                      {importStatus || 'Завантаження даних у систему...'}
                    </p>
                  </div>
                )}

                {deleteProgressStats.total > 0 && (
                  <p className="text-blue-600 font-bold bg-blue-50 dark:bg-blue-900/20 py-2 rounded-xl">
                    Видалено {deleteProgressStats.current} з {deleteProgressStats.total}
                  </p>
                )}

                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Будь ласка, не закривайте сторінку.
                </p>
              </div>

              <div className="space-y-4">
                <div className="w-full bg-gray-100 dark:bg-gray-700 h-2 rounded-full overflow-hidden">
                  <motion.div 
                    className="h-full bg-blue-600"
                    animate={{ width: `${importProgress}%` }}
                  />
                </div>
                
                <button 
                  onClick={() => {
                    setShouldStopImport(true);
                    stopImportRef.current = true;
                    setShouldStopDeletion(true);
                    (window as any)._stopDeletionFlag = true;
                    setTimeout(() => {
                      setIsImporting(false);
                      setImportStatus('Зупинено');
                    }, 500);
                  }}
                  className="w-full py-3 bg-red-50 text-red-600 rounded-xl font-bold hover:bg-red-100 transition-all text-sm"
                >
                  Зупинити процес
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};
