// AI Photo Audit & Image Quality Diagnostic Service for AutoPlumb
import {
  WATERMARK_DOMAINS as BASE_WATERMARK_DOMAINS,
  WHOLE_VEHICLE_PATTERNS as BASE_WHOLE_VEHICLE_PATTERNS,
  CURATED_CATEGORY_PHOTOS,
  DEPRECATED_CLONE_LOCAL_PATHS,
  getCandidateCuratedList,
  isWatermarkedOrBadPhoto,
  pickLeastUsedCuratedFallback,
  isSpecsPhotoApproved,
  isSpecsPhotoManual,
  KNOWN_OFF_TOPIC_OR_BAD_URLS,
  BROKEN_OR_PLACEHOLDER_PATTERNS,
  PHOTO_SOON_PLACEHOLDER,
} from './productImageService';
import { normalizeImageUrl, splitProductImageUrls } from './photoStorageService';

export interface PhotoIssue {
  type: 'duplicate' | 'watermark' | 'offtopic' | 'missing' | 'good';
  severity: 'high' | 'medium' | 'low' | 'none';
  label: string;
  description: string;
  detail?: string;
}

export interface ProductPhotoAuditResult {
  id: string;
  name: string;
  category: string;
  brand: string;
  article: string;
  type: 'auto' | 'plumbing';
  currentImageUrl: string;
  issue: PhotoIssue;
  duplicateCount?: number;
  aiSuggestedKeywords?: string[];
  suggestedImageUrl?: string;
  googleSearchUrl?: string;
  isApproved?: boolean;
}

export const WATERMARK_DOMAINS = BASE_WATERMARK_DOMAINS;
export const WHOLE_VEHICLE_PATTERNS = BASE_WHOLE_VEHICLE_PATTERNS;
export const CLEAN_PRODUCT_IMAGES: Record<string, string[]> = CURATED_CATEGORY_PHOTOS;


/**
 * Audit an individual product's photo and categorize its issue.
 * Always runs watermark, off-topic, broken, and semantic-mismatch checks BEFORE trusting
 * legacy `photoApproved` flags so previously mis-approved bad photos are still caught.
 */
export function auditProductPhoto(
  product: {
    id: string;
    name: string;
    category?: string;
    brand?: string;
    article?: string;
    type?: 'auto' | 'plumbing';
    image_url?: string | null;
    specs?: string | null;
  },
  urlFrequencyMap: Map<string, number>,
  approvedIds: Set<string>,
  suggestionRotationMap?: Map<string, number>
): ProductPhotoAuditResult {
  const rawField = (product.image_url || '').trim();
  const firstToken = splitProductImageUrls(rawField)[0] || rawField;
  const currentImageUrl = normalizeImageUrl(firstToken);
  const nameLower = (product.name || '').toLowerCase();
  const catLower = (product.category || '').toLowerCase();
  const isAuto = product.type === 'auto' || (!product.type && !catLower.includes('сантех'));
  const typeStr: 'auto' | 'plumbing' = isAuto ? 'auto' : 'plumbing';
  const isManual = isSpecsPhotoManual(product.specs);
  const isApproved = approvedIds.has(product.id) || isSpecsPhotoApproved(product.specs) || isManual;
  const rotationMap = suggestionRotationMap || new Map(urlFrequencyMap);

  // 1. Missing Image
  if (!currentImageUrl) {
    return {
      id: product.id,
      name: product.name,
      category: product.category || '',
      brand: product.brand || '',
      article: product.article || '',
      type: typeStr,
      currentImageUrl: '',
      issue: {
        type: 'missing',
        severity: 'high',
        label: 'Фото відсутнє',
        description: 'У товару взагалі немає фотографії.',
      },
      suggestedImageUrl: findCuratedSuggestion(nameLower, isAuto, product.category, product.id, rotationMap),
      googleSearchUrl: buildGoogleSearchUrl(product.name),
    };
  }

  const lowerUrl = currentImageUrl.toLowerCase();

  // 1b. Neutral store placeholder "Фото скоро" (never flag as duplicate/offtopic/watermark)
  if (lowerUrl === PHOTO_SOON_PLACEHOLDER || lowerUrl.endsWith('/images/photo-soon.svg')) {
    return {
      id: product.id,
      name: product.name,
      category: product.category || '',
      brand: product.brand || '',
      article: product.article || '',
      type: typeStr,
      currentImageUrl: PHOTO_SOON_PLACEHOLDER,
      isApproved: true,
      issue: {
        type: 'good',
        severity: 'none',
        label: 'Заглушка «Фото скоро»',
        description: 'Нейтральна заглушка «Фото скоро» встановлена до додавання точного фото магазину.',
      },
      googleSearchUrl: buildGoogleSearchUrl(product.name),
    };
  }

  // 2. Watermark / Marketplace Check (runs even if previously marked approved)
  const hasWatermarkDomain = WATERMARK_DOMAINS.some((d) => lowerUrl.includes(d));
  const hasWatermarkKeyword = /watermark|wm_|logo_overlay|olx-watermark/i.test(lowerUrl);

  if (hasWatermarkDomain || hasWatermarkKeyword) {
    const domainMatch = WATERMARK_DOMAINS.find((d) => lowerUrl.includes(d)) || 'маркетплейс';
    return {
      id: product.id,
      name: product.name,
      category: product.category || '',
      brand: product.brand || '',
      article: product.article || '',
      type: typeStr,
      currentImageUrl,
      issue: {
        type: 'watermark',
        severity: 'medium',
        label: `Можливий водяний знак (${domainMatch})`,
        description: `Фото завантажене з постачальника або маркетплейсу (${domainMatch}), де часто присутні логотипи або водяні знаки.`,
        detail: 'Рекомендовано замінити на чисте студійне фото без чужих написів.',
      },
      suggestedImageUrl: findCuratedSuggestion(nameLower, isAuto, product.category, product.id, rotationMap),
      googleSearchUrl: buildGoogleSearchUrl(product.name),
    };
  }

  // 3. Full Vehicle / Off-topic / Broken / Semantic Mismatch Check (runs even if legacy photoApproved=true)
  const expectedCandidates = getCandidateCuratedList(product.name, typeStr, product.category || '');
  const isDeprecatedLocalClone = DEPRECATED_CLONE_LOCAL_PATHS.has(currentImageUrl);
  const isWrongLocalStudioAsset =
    !isManual &&
    currentImageUrl.startsWith('/images/') &&
    expectedCandidates.length > 0 &&
    !expectedCandidates.includes(currentImageUrl) &&
    !isDeprecatedLocalClone;

  const isOffTopicUrl =
    WHOLE_VEHICLE_PATTERNS.some((p) => lowerUrl.includes(p)) ||
    KNOWN_OFF_TOPIC_OR_BAD_URLS.some((p) => lowerUrl.includes(p)) ||
    BROKEN_OR_PLACEHOLDER_PATTERNS.some((p) => lowerUrl.includes(p)) ||
    isWatermarkedOrBadPhoto(currentImageUrl, product.name) ||
    isWrongLocalStudioAsset;

  if (isOffTopicUrl) {
    return {
      id: product.id,
      name: product.name,
      category: product.category || '',
      brand: product.brand || '',
      article: product.article || '',
      type: typeStr,
      currentImageUrl,
      issue: {
        type: 'offtopic',
        severity: 'high',
        label: isWrongLocalStudioAsset ? 'Невідповідне фото деталі' : 'Не по темі або погане фото',
        description: isWrongLocalStudioAsset
          ? 'Поточне фото належить іншій категорії запчастин і не відповідає назві товару.'
          : 'Поточне фото є зовнішнім стоком, схемою, застарілим або не відповідає самій деталі.',
        detail: 'Замініть на нове чисте студійне фото точно по назві товару.',
      },
      suggestedImageUrl: findCuratedSuggestion(nameLower, isAuto, product.category, product.id, rotationMap),
      googleSearchUrl: buildGoogleSearchUrl(product.name),
    };
  }

  // 4. Duplicate Check
  const freq = urlFrequencyMap.get(currentImageUrl) || 1;
  const isLocalStudio = currentImageUrl.startsWith('/images/');
  const isFirebaseStorage =
    lowerUrl.includes('firebasestorage.googleapis.com') ||
    lowerUrl.includes('firebasestorage.app') ||
    lowerUrl.includes('storage.googleapis.com');

  // 4a. Legacy byte-identical `_179033...` local file clones
  if (isDeprecatedLocalClone) {
    return {
      id: product.id,
      name: product.name,
      category: product.category || '',
      brand: product.brand || '',
      article: product.article || '',
      type: typeStr,
      currentImageUrl,
      duplicateCount: freq,
      issue: {
        type: 'duplicate',
        severity: 'medium',
        label: 'Дубльований локальний файл',
        description: 'Картка посилається на технічну копію старого файлу. Доступне оновлене студійне фото.',
      },
      suggestedImageUrl: findCuratedSuggestion(nameLower, isAuto, product.category, product.id, rotationMap),
      googleSearchUrl: buildGoogleSearchUrl(product.name),
    };
  }

  // 4b. External supplier/stock URLs shared across multiple products (not protected by legacy auto-approve!)
  if (!isLocalStudio && !isFirebaseStorage && freq >= 2) {
    return {
      id: product.id,
      name: product.name,
      category: product.category || '',
      brand: product.brand || '',
      article: product.article || '',
      type: typeStr,
      currentImageUrl,
      duplicateCount: freq,
      issue: {
        type: 'duplicate',
        severity: freq > 10 ? 'high' : 'medium',
        label: `Повторюване фото (у ${freq} товарів)`,
        description: `Одне й те саме зовнішнє фото повторюється у ${freq} різних товарів каталогу.`,
        detail: 'Покупці бачать однакове зображення для різних деталей.',
      },
      suggestedImageUrl: findCuratedSuggestion(nameLower, isAuto, product.category, product.id, rotationMap),
      googleSearchUrl: buildGoogleSearchUrl(product.name),
    };
  }

  // 4c. Firebase Storage URL reused across 3+ unrelated products (unless manually approved)
  if (isFirebaseStorage && !isApproved && freq >= 3) {
    return {
      id: product.id,
      name: product.name,
      category: product.category || '',
      brand: product.brand || '',
      article: product.article || '',
      type: typeStr,
      currentImageUrl,
      duplicateCount: freq,
      issue: {
        type: 'duplicate',
        severity: 'medium',
        label: `Повторюване Storage-фото (${freq} шт)`,
        description: `Один файл зі сховища використано у ${freq} товарів.`,
      },
      suggestedImageUrl: findCuratedSuggestion(nameLower, isAuto, product.category, product.id, rotationMap),
      googleSearchUrl: buildGoogleSearchUrl(product.name),
    };
  }

  // 4d. Auto-assigned local studio photo where an unused or less-used variant exists in the same subcategory
  if (!isManual && isLocalStudio && expectedCandidates.length > 1 && freq >= 2) {
    const candidateFreqs = expectedCandidates.map((u) => urlFrequencyMap.get(u) || 0);
    const minFreq = Math.min(...candidateFreqs);

    if (minFreq === 0 || freq - minFreq >= 2) {
      const suggestion = findCuratedSuggestion(nameLower, isAuto, product.category, product.id, rotationMap);
      const suggestionFreq = urlFrequencyMap.get(suggestion) || 0;
      if (suggestion && suggestion !== currentImageUrl && (minFreq === 0 || suggestionFreq < freq)) {
        return {
          id: product.id,
          name: product.name,
          category: product.category || '',
          brand: product.brand || '',
          article: product.article || '',
          type: typeStr,
          currentImageUrl,
          duplicateCount: freq,
          issue: {
            type: 'duplicate',
            severity: freq >= 5 ? 'medium' : 'low',
            label: `Повторюване фото (${freq} шт · є інший варіант)`,
            description: `Для цієї підкатегорії доступне інше студійне фото, яке використовується рідше (${suggestionFreq} шт замість ${freq}).`,
            detail: 'Авто-виправлення рівномірно розподілить різні фото між сусідніми товарами.',
          },
          suggestedImageUrl: suggestion,
          googleSearchUrl: buildGoogleSearchUrl(product.name),
        };
      }
    }
  }

  // 4e. Massive shared generic local studio templates (e.g., 921x identical fallback photo) — never mark as "good"!
  if (!isManual && isLocalStudio && freq >= 3) {
    return {
      id: product.id,
      name: product.name,
      category: product.category || '',
      brand: product.brand || '',
      article: product.article || '',
      type: typeStr,
      currentImageUrl,
      duplicateCount: freq,
      issue: {
        type: 'duplicate',
        severity: freq >= 20 ? 'high' : 'medium',
        label: `Масовий дубль (${freq}× однакове)`,
        description: `Це типове фото повторюється у ${freq} товарів каталогу. Замініть його на унікальне реальне фото через Турбо-автопілот.`,
        detail: 'Автопілот підбере окреме реальне фото точно під назву цієї позиції.',
      },
      suggestedImageUrl: findCuratedSuggestion(nameLower, isAuto, product.category, product.id, rotationMap),
      googleSearchUrl: buildGoogleSearchUrl(product.name),
    };
  }

  // 5. Approved or Clean Quality Photo
  return {
    id: product.id,
    name: product.name,
    category: product.category || '',
    brand: product.brand || '',
    article: product.article || '',
    type: typeStr,
    currentImageUrl,
    isApproved,
    issue: {
      type: 'good',
      severity: 'none',
      label: isApproved ? 'Перевірено (Затверджено)' : 'Якісне фото',
      description: isApproved
        ? 'Чисте фото, схвалене адміністратором та відповідає деталі.'
        : 'Чисте фото, відсутні відомі ознаки дублювання, водяних знаків чи невідповідності.',
    },
    googleSearchUrl: buildGoogleSearchUrl(product.name),
  };
}

/**
 * Builds a clean Google Images search URL with white background / product filters
 */
export function buildGoogleSearchUrl(productName: string): string {
  const cleanSearchTerm = productName
    .replace(/\b(?:Україна|Росія|Польща|Китай|шт|к-т|уп|1шт|2шт|4шт|Республіка Корея)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  return `https://www.google.com/search?tbm=isch&tbs=ic:trans,itp:photo&q=${encodeURIComponent(cleanSearchTerm + ' запчастина')}`;
}

/**
 * Finds a matching curated image from the clean library based on product keywords and non-duplicate rotation
 */
export function findCuratedSuggestion(
  nameLower: string,
  isAuto: boolean,
  category: string = '',
  id: string | number = '',
  usedFrequencyMap?: Map<string, number>
): string {
  return pickLeastUsedCuratedFallback(nameLower, isAuto ? 'auto' : 'plumbing', category, id, usedFrequencyMap);
}
