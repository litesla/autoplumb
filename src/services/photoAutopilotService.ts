import { normalizeImageUrl, splitProductImageUrls } from './photoStorageService';
import { extractStorageFileHash } from './photoMaintenanceService';
import { isWatermarkedOrBadPhoto } from './productImageService';

export type AutopilotStatus = 'idle' | 'running' | 'pausing' | 'paused' | 'completed' | 'quota_paused';

export type AutopilotScope = 'missing_and_duplicates' | 'missing_only' | 'all_issues';

export interface AutopilotNeedsReviewItem {
  id: string;
  name: string;
  category: string;
  type: 'auto' | 'plumbing';
  stock: number;
  reason: string;
  triedQueries?: string[];
  updatedAt: string;
}

export interface AutopilotAssignedLogEntry {
  id: string;
  name: string;
  category: string;
  type: 'auto' | 'plumbing';
  stock: number;
  imageUrl: string;
  sourceUrl: string;
  domain: string;
  relevanceScore: number;
  strategy: string;
  rawSha256?: string;
  compressedHash: string;
  assignedAt: string;
  persisted: boolean;
}

export interface AutopilotSettings {
  scope: AutopilotScope;
  useAiQueryExpansion: boolean;
  minRelevance: number;
  batchFlushSize: number;
  prioritizeInStock: boolean;
  preferDirectCdnUrls: boolean;
  dailyWriteLimit: number;
  turboMode: boolean;
  protectUpdatedPhotos: boolean;
}

export interface AutopilotPersistedState {
  version: number;
  sessionId: string;
  updatedAt: string;
  settings: AutopilotSettings;
  processedIds: string[];
  needsReview: Record<string, AutopilotNeedsReviewItem>;
  rejectedSourceUrls: string[];
  rejectedHashes: string[];
  recentAssigned: AutopilotAssignedLogEntry[];
  stats: {
    assignedWeb: number;
    assignedAiQuery: number;
    sentToReview: number;
    duplicatesSkipped: number;
    batchesCommitted: number;
  };
}

export interface AutopilotQueueItem {
  id: string;
  name: string;
  article: string;
  brand: string;
  category: string;
  type: 'auto' | 'plumbing';
  price: number;
  stock: number;
  currentImageUrl: string;
  isDuplicate: boolean;
  isMissing: boolean;
  isBad: boolean;
  duplicateClusterSize: number;
  bucket: 'in_stock' | 'out_of_stock';
}

export const AUTOPILOT_STORAGE_KEY = 'autoplumb_photo_autopilot_v2';
export const DAILY_WRITES_STORAGE_KEY = 'autoplumb_firestore_daily_writes_v1';

export const DEFAULT_AUTOPILOT_SETTINGS: AutopilotSettings = {
  scope: 'missing_and_duplicates',
  useAiQueryExpansion: false,
  minRelevance: 20,
  batchFlushSize: 16,
  prioritizeInStock: true,
  preferDirectCdnUrls: true,
  dailyWriteLimit: 15000,
  turboMode: true,
  protectUpdatedPhotos: true,
};

function getCurrentQuotaDayKey(): string {
  // Firestore daily quotas reset on a 24h cycle; UTC date gives a deterministic daily bucket
  return new Date().toISOString().slice(0, 10);
}

export function getDailyFirestoreWriteCount(): { dateKey: string; writes: number } {
  const today = getCurrentQuotaDayKey();
  try {
    const raw = localStorage.getItem(DAILY_WRITES_STORAGE_KEY);
    if (!raw) return { dateKey: today, writes: 0 };
    const parsed = JSON.parse(raw);
    if (parsed && parsed.dateKey === today && Number.isFinite(Number(parsed.writes))) {
      return { dateKey: today, writes: Math.max(0, Number(parsed.writes)) };
    }
  } catch {
    // Ignore storage read errors
  }
  return { dateKey: today, writes: 0 };
}

export function recordDailyFirestoreWrites(delta: number): number {
  const safeDelta = Math.max(0, Math.floor(Number(delta) || 0));
  const current = getDailyFirestoreWriteCount();
  const next = current.writes + safeDelta;
  try {
    localStorage.setItem(
      DAILY_WRITES_STORAGE_KEY,
      JSON.stringify({ dateKey: current.dateKey, writes: next })
    );
  } catch {
    // Ignore storage write errors
  }
  return next;
}

export function normalizeSourceTrackingKey(url?: string | null): string {
  const clean = normalizeImageUrl(String(url || ''));
  if (!clean) return '';
  return clean
    .replace(/#.*$/, '')
    .replace(/[?&](?:utm_[^&]+|fbclid=[^&]+|gclid=[^&]+)/gi, '')
    .toLowerCase();
}

export function parseSpecsSafe(specs: any): Record<string, any> {
  if (!specs) return {};
  if (typeof specs === 'object') return { ...specs };
  if (typeof specs === 'string') {
    try {
      const parsed = JSON.parse(specs);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export function createInitialAutopilotState(): AutopilotPersistedState {
  return {
    version: 4,
    sessionId: `ap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    updatedAt: new Date().toISOString(),
    settings: { ...DEFAULT_AUTOPILOT_SETTINGS },
    processedIds: [],
    needsReview: {},
    rejectedSourceUrls: [],
    rejectedHashes: [],
    recentAssigned: [],
    stats: {
      assignedWeb: 0,
      assignedAiQuery: 0,
      sentToReview: 0,
      duplicatesSkipped: 0,
      batchesCommitted: 0,
    },
  };
}

export function loadAutopilotState(): AutopilotPersistedState {
  try {
    const raw = localStorage.getItem(AUTOPILOT_STORAGE_KEY);
    if (!raw) return createInitialAutopilotState();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return createInitialAutopilotState();
    const base = createInitialAutopilotState();
    const parsedVer = Number(parsed.version || 0);
    const isLegacyVersion = parsedVer < 3;
    const isPreV4 = parsedVer < 4;
    const mergedSettings: AutopilotSettings = {
      ...DEFAULT_AUTOPILOT_SETTINGS,
      ...(parsed.settings || {}),
    };
    // Upgrade legacy slow settings to Turbo v3+ defaults automatically
    if (isLegacyVersion) {
      if (mergedSettings.batchFlushSize <= 40) mergedSettings.batchFlushSize = 80;
      mergedSettings.turboMode = true;
      mergedSettings.protectUpdatedPhotos = true;
      mergedSettings.useAiQueryExpansion = false;
    }
    return {
      ...base,
      ...parsed,
      version: 4,
      settings: mergedSettings,
      // Reset stale processedIds on v4 upgrade so previously skipped mass-duplicate clusters enter the Turbo queue cleanly
      processedIds: isPreV4 ? [] : Array.isArray(parsed.processedIds) ? parsed.processedIds : [],
      needsReview: parsed.needsReview && typeof parsed.needsReview === 'object' ? parsed.needsReview : {},
      rejectedSourceUrls: Array.isArray(parsed.rejectedSourceUrls) ? parsed.rejectedSourceUrls : [],
      rejectedHashes: Array.isArray(parsed.rejectedHashes) ? parsed.rejectedHashes : [],
      recentAssigned: Array.isArray(parsed.recentAssigned) ? parsed.recentAssigned.slice(0, 60) : [],
      stats: {
        ...base.stats,
        ...(parsed.stats || {}),
      },
    };
  } catch {
    return createInitialAutopilotState();
  }
}

export function saveAutopilotState(state: AutopilotPersistedState): void {
  try {
    const trimmed: AutopilotPersistedState = {
      ...state,
      updatedAt: new Date().toISOString(),
      // Cap log & rejected arrays so localStorage stays lean even on 10k catalogs
      recentAssigned: state.recentAssigned.slice(0, 60),
      rejectedSourceUrls: state.rejectedSourceUrls.slice(-2500),
      rejectedHashes: state.rejectedHashes.slice(-2500),
    };
    localStorage.setItem(AUTOPILOT_STORAGE_KEY, JSON.stringify(trimmed));
  } catch (err) {
    console.warn('Could not persist autopilot checkpoint:', err);
  }
}

/**
 * Extracts every currently used normalized image URL, original web source URL (from specs.photoSourceUrl),
 * and SHA-256 / Storage file hash across the entire catalog + manual blacklist so ZERO duplicates can ever be assigned.
 */
export function buildGlobalUniquenessRegistry(
  products: any[],
  rejectedSourceUrls: string[] = [],
  rejectedHashes: string[] = []
): {
  usedUrls: Set<string>;
  usedHashes: Set<string>;
  urlFrequency: Map<string, number>;
  primaryKeeperByUrl: Map<string, string>;
} {
  const usedUrls = new Set<string>();
  const usedHashes = new Set<string>();
  const urlFrequency = new Map<string, number>();
  const docsByUrl = new Map<string, Array<{ id: string; stock: number; price: number; manual: boolean }>>();

  for (const rUrl of rejectedSourceUrls) {
    const norm = normalizeSourceTrackingKey(rUrl);
    if (norm) usedUrls.add(norm);
  }
  for (const rHash of rejectedHashes) {
    const h = String(rHash || '').trim().toLowerCase();
    if (h.length >= 10) usedHashes.add(h);
  }

  for (const p of products) {
    const id = String(p.id);
    const raw = String(p.raw_image_url ?? p.image_url ?? p.image ?? '').trim();
    const firstToken = splitProductImageUrls(raw)[0] || raw;
    const normUrl = normalizeImageUrl(firstToken);
    const specsObj = parseSpecsSafe(p.specs);

    if (normUrl) {
      urlFrequency.set(normUrl, (urlFrequency.get(normUrl) || 0) + 1);
      const trackKey = normalizeSourceTrackingKey(normUrl);
      if (trackKey) usedUrls.add(trackKey);

      const storageHash = extractStorageFileHash(normUrl);
      if (storageHash) usedHashes.add(storageHash);

      const bucket = docsByUrl.get(normUrl) || [];
      bucket.push({
        id,
        stock: Number(p.stock ?? 0) || 0,
        price: Number(p.price ?? 0) || 0,
        manual: Boolean(specsObj.photoManual === true),
      });
      docsByUrl.set(normUrl, bucket);
    }

    // Track original web source URL & content hashes stored in specs metadata
    if (typeof specsObj.photoSourceUrl === 'string' && specsObj.photoSourceUrl.trim()) {
      const normSrc = normalizeSourceTrackingKey(specsObj.photoSourceUrl);
      if (normSrc) usedUrls.add(normSrc);
    }
    if (typeof specsObj.photoHash === 'string' && specsObj.photoHash.trim().length >= 10) {
      usedHashes.add(specsObj.photoHash.trim().toLowerCase());
    }
    if (typeof specsObj.photoRawSha256 === 'string' && specsObj.photoRawSha256.trim().length >= 10) {
      const fullSha = specsObj.photoRawSha256.trim().toLowerCase();
      usedHashes.add(fullSha);
      usedHashes.add(fullSha.slice(0, 24));
    }
  }

  // For duplicate URL clusters, keep the photo ONLY on the highest-priority product (in-stock first, manual preferred)
  // so the remaining copies get unique replacement photos from Autopilot!
  const primaryKeeperByUrl = new Map<string, string>();
  docsByUrl.forEach((entries, url) => {
    if (entries.length < 2) return;
    entries.sort((a, b) => {
      if (a.manual !== b.manual) return a.manual ? -1 : 1;
      const aInStock = a.stock > 0 ? 1 : 0;
      const bInStock = b.stock > 0 ? 1 : 0;
      if (aInStock !== bInStock) return bInStock - aInStock;
      if (a.stock !== b.stock) return b.stock - a.stock;
      return b.price - a.price || a.id.localeCompare(b.id);
    });
    primaryKeeperByUrl.set(url, entries[0].id);
  });

  return { usedUrls, usedHashes, urlFrequency, primaryKeeperByUrl };
}

/**
 * Builds the deterministic priority queue for Autopilot:
 *  - Bucket 1: In-stock products (stock > 0), sorted by stock desc, price desc
 *  - Bucket 2: Out-of-stock products (stock <= 0), sorted by price desc, name asc
 * Excludes items already processed in the current checkpoint or sitting in `needsReview`.
 */
export interface DuplicatePhotoCluster {
  url: string;
  count: number;
  inStockCount: number;
  sampleName: string;
}

export function getTopDuplicatePhotoClusters(
  products: any[],
  minCount = 5,
  limit = 8
): DuplicatePhotoCluster[] {
  const map = new Map<string, { count: number; inStockCount: number; sampleName: string }>();
  for (const p of products) {
    const raw = String(p.raw_image_url ?? p.image_url ?? p.image ?? '').trim();
    const firstToken = splitProductImageUrls(raw)[0] || raw;
    const normUrl = normalizeImageUrl(firstToken);
    if (!normUrl || normUrl === '/images/photo-soon.svg' || normUrl.endsWith('/images/photo-soon.svg')) continue;
    const stock = Number(p.stock ?? 0) || 0;
    const existing = map.get(normUrl);
    if (existing) {
      existing.count++;
      if (stock > 0) existing.inStockCount++;
    } else {
      map.set(normUrl, {
        count: 1,
        inStockCount: stock > 0 ? 1 : 0,
        sampleName: String(p.name || '').trim(),
      });
    }
  }
  return Array.from(map.entries())
    .filter(([, v]) => v.count >= minCount)
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, limit)
    .map(([url, v]) => ({ url, ...v }));
}

export function buildAutopilotPriorityQueue(
  products: any[],
  state: AutopilotPersistedState,
  registry: ReturnType<typeof buildGlobalUniquenessRegistry>,
  options?: { includeReviewItems?: boolean; onlyIds?: Set<string>; targetImageUrl?: string }
): {
  queue: AutopilotQueueItem[];
  inStockCount: number;
  outOfStockCount: number;
  totalCatalogEligible: number;
  duplicateSecondaryCount: number;
  missingCount: number;
  protectedCount: number;
} {
  const processedSet = new Set(state.processedIds);
  const reviewSet = new Set(Object.keys(state.needsReview));
  const scope = state.settings.scope;
  const protectUpdated = state.settings.protectUpdatedPhotos !== false;
  const normalizedTargetUrl = options?.targetImageUrl ? normalizeImageUrl(options.targetImageUrl) : '';

  const eligibleAll: AutopilotQueueItem[] = [];
  let duplicateSecondaryCount = 0;
  let missingCount = 0;
  let protectedCount = 0;

  for (const p of products) {
    const id = String(p.id);
    if (options?.onlyIds && !options.onlyIds.has(id)) continue;

    const raw = String(p.raw_image_url ?? p.image_url ?? p.image ?? '').trim();
    const firstToken = splitProductImageUrls(raw)[0] || raw;
    const normUrl = normalizeImageUrl(firstToken);

    if (normalizedTargetUrl && normUrl !== normalizedTargetUrl) continue;

    const specsObj = parseSpecsSafe(p.specs);
    const freq = normUrl ? registry.urlFrequency.get(normUrl) || 0 : 0;
    const isMissing = !normUrl;
    const isBad = Boolean(normUrl && isWatermarkedOrBadPhoto(normUrl, String(p.name || '')));
    const isLocalStudio = Boolean(normUrl && normUrl.startsWith('/images/'));
    const isManual = specsObj.photoManual === true;

    // A product is a duplicate if its photo is shared across >= 2 items AND either:
    //  - it is NOT the primary keeper, OR
    //  - it is a massive generic /images/ fallback clone (freq >= 5) that was NOT manually set by admin
    const isMassiveGenericClone = Boolean(isLocalStudio && freq >= 5 && !isManual);
    const isDuplicate = Boolean(
      normUrl &&
        freq >= 2 &&
        (registry.primaryKeeperByUrl.get(normUrl) !== id || isMassiveGenericClone)
    );

    // Protect genuinely updated unique/manual products, NEVER protect legacy mass-duplicated /images/ clones
    // that were previously stamped `photoApproved: true` by an old auto-balancer!
    const isUserUpdated = Boolean(
      !isMissing &&
        !isBad &&
        !isDuplicate &&
        (isManual || (specsObj.photoApproved === true && !isLocalStudio && freq <= 1))
    );
    if (protectUpdated && isUserUpdated && !options?.onlyIds && !normalizedTargetUrl) {
      protectedCount++;
      continue;
    }

    if (isMissing) missingCount++;
    if (isDuplicate) duplicateSecondaryCount++;

    let needsPhoto = false;
    if (normalizedTargetUrl) {
      needsPhoto = !isManual || isDuplicate;
    } else if (scope === 'missing_only') {
      needsPhoto = isMissing;
    } else if (scope === 'missing_and_duplicates') {
      needsPhoto = isMissing || isDuplicate || isBad;
    } else {
      // all_issues: missing, any duplicate secondary, bad/watermarked, or local generic studio asset
      needsPhoto = isMissing || isDuplicate || isBad || isLocalStudio;
    }

    if (!needsPhoto && !options?.onlyIds) continue;

    const stock = Number(p.stock ?? 0) || 0;
    const price = Number(p.price ?? 0) || 0;

    eligibleAll.push({
      id,
      name: String(p.name || '').trim(),
      article: String(p.article || '').trim(),
      brand: String(p.brand || '').trim(),
      category: String(p.category || '').trim(),
      type: p.type === 'plumbing' ? 'plumbing' : 'auto',
      price: Number.isFinite(price) ? price : 0,
      stock: Number.isFinite(stock) ? stock : 0,
      currentImageUrl: normUrl,
      isDuplicate,
      isMissing,
      isBad,
      duplicateClusterSize: freq,
      bucket: stock > 0 ? 'in_stock' : 'out_of_stock',
    });
  }

  const remaining = eligibleAll.filter((item) => {
    if (options?.onlyIds || normalizedTargetUrl) return true;
    if (processedSet.has(item.id)) return false;
    if (!options?.includeReviewItems && reviewSet.has(item.id)) return false;
    return true;
  });

  // Sort: In-stock first (if enabled), missing first, then LARGEST duplicate clusters (e.g. 921x first!), then stock & price desc
  remaining.sort((a, b) => {
    if (state.settings.prioritizeInStock) {
      if (a.bucket !== b.bucket) return a.bucket === 'in_stock' ? -1 : 1;
    }
    if (a.isMissing !== b.isMissing) return a.isMissing ? -1 : 1;
    const aHuge = a.duplicateClusterSize >= 10 ? a.duplicateClusterSize : 0;
    const bHuge = b.duplicateClusterSize >= 10 ? b.duplicateClusterSize : 0;
    if (aHuge !== bHuge) return bHuge - aHuge;
    if (a.duplicateClusterSize !== b.duplicateClusterSize) {
      return b.duplicateClusterSize - a.duplicateClusterSize;
    }
    if (a.stock !== b.stock) return b.stock - a.stock;
    if (a.price !== b.price) return b.price - a.price;
    return a.name.localeCompare(b.name, 'uk');
  });

  const inStockCount = remaining.filter((i) => i.bucket === 'in_stock').length;
  const outOfStockCount = remaining.length - inStockCount;

  return {
    queue: remaining,
    inStockCount,
    outOfStockCount,
    totalCatalogEligible: eligibleAll.length,
    duplicateSecondaryCount,
    missingCount,
    protectedCount,
  };
}

/**
 * Syncs global exclusion URLs & hashes to the server session registry in safe chunks so every
 * `/api/ai/photos/find-web` and `/api/ai/photos/import-web` call enforces 100% catalog-wide uniqueness.
 */
export async function syncAutopilotSessionRegistry(
  sessionId: string,
  usedUrls: Set<string>,
  usedHashes: Set<string>,
  authHeaders: Record<string, string>,
  signal?: AbortSignal
): Promise<void> {
  const urlsArr = Array.from(usedUrls);
  const hashesArr = Array.from(usedHashes);
  const CHUNK = 4000;
  const totalChunks = Math.max(1, Math.ceil(Math.max(urlsArr.length, hashesArr.length) / CHUNK));

  for (let i = 0; i < totalChunks; i++) {
    const resp = await fetch('/api/ai/photos/session/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      signal,
      body: JSON.stringify({
        sessionId,
        reset: i === 0,
        urls: urlsArr.slice(i * CHUNK, (i + 1) * CHUNK),
        hashes: hashesArr.slice(i * CHUNK, (i + 1) * CHUNK),
      }),
    });
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData?.error || `Не вдалося синхронізувати реєстр унікальності (${resp.status})`);
    }
  }
}
