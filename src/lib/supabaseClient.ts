import { createClient } from '@supabase/supabase-js';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  onSnapshot,
  serverTimestamp,
  getCountFromServer,
  writeBatch,
  Timestamp,
  limit as fsLimit,
} from 'firebase/firestore';
import { db, auth, firebaseConfig } from './firebase';
import { formatAdminEmailsLabel } from '../config/adminConfig';
import { fallbackBlogPosts } from '../data/fallbackPosts';

const STORAGE_PREFIX = 'autoplumb_db_';
const IDB_NAME = 'autoplumb_firestore_cache';
const IDB_STORE = 'catalog';
const IDB_VERSION = 1;
const CATALOG_CACHE_KEY = `products_v1_${firebaseConfig.projectId}`;
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const COUNT_STORAGE_KEY = `products_count_v1_${firebaseConfig.projectId}`;
const COUNT_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const PUBLIC_CACHE_KEY = `public_catalog_v1_${firebaseConfig.projectId}`;
const PUBLIC_REFRESH_MS = 15 * 60 * 1000;
const PRODUCT_DETAIL_TTL_MS = 5 * 60 * 1000;
let publicCatalog: any[] | null = null;
let publicCatalogCheckedAt = 0;
let publicCatalogRequest: Promise<any[] | null> | null = null;
const liveProductCache = new Map<string, { item: any; checkedAt: number }>();
const liveProductRequests = new Map<string, Promise<any>>();

const memoryCache = new Map<string, any>();

// Cached in-memory & deduplicated products catalog
let memoryProducts: any[] | null = null;
let memoryProductsTimestamp = 0;
let inFlightCatalogPromise: Promise<any[]> | null = null;
let cachedCountValue: number | null = null;
let cachedCountTimestamp = 0;
let inFlightCountPromise: Promise<number> | null = null;

// ==================== Helpers ====================

function toIsoString(val: any): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (val instanceof Timestamp || typeof val?.toDate === 'function') {
    try {
      return val.toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  if (typeof val?.seconds === 'number') {
    return new Date(val.seconds * 1000).toISOString();
  }
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function normalizeDoc(table: string, id: string, raw: Record<string, any>): any {
  const base: Record<string, any> = { ...raw, id };

  // Convert any Firestore Timestamps to ISO strings for PostgREST compatibility
  for (const key of Object.keys(base)) {
    const v = base[key];
    if (v && (v instanceof Timestamp || typeof v?.toDate === 'function' || (typeof v === 'object' && typeof v.seconds === 'number' && typeof v.nanoseconds === 'number'))) {
      base[key] = toIsoString(v);
    }
  }

  if (table === 'products') {
    const img = base.image_url || base.image || '';
    const createdAtIso = base.created_at || toIsoString(raw.createdAt) || new Date().toISOString();
    const createdMs = Date.parse(createdAtIso);
    return {
      ...base,
      image: img,
      image_url: img,
      type: base.type || 'auto',
      price: Number(base.price ?? 0),
      stock: Number(base.stock ?? 0),
      brand: base.brand ?? '',
      article: base.article ?? '',
      category: base.category ?? '',
      description: base.description ?? '',
      created_at: createdAtIso,
      _createdMs: Number.isFinite(createdMs) ? createdMs : 0,
    };
  }

  if (table === 'content') {
    const key = base.key || id;
    const value = base.value !== undefined ? base.value : { ...raw };
    return {
      ...base,
      id,
      key,
      value,
    };
  }

  if (table === 'blog') {
    const img = base.image_url || base.image || '';
    const readTime = base.read_time || base.readTime || '5 хв';
    const createdAt = base.created_at || base.createdAt || new Date().toISOString();
    return {
      ...base,
      image: img,
      image_url: img,
      read_time: readTime,
      readTime,
      created_at: createdAt,
      createdAt,
    };
  }

  if (table === 'reviews') {
    const productId = base.product_id || base.productId || '';
    const userId = base.user_id || base.userId || '';
    const userName = base.user_name || base.userName || 'Користувач';
    const createdAt = base.created_at || base.createdAt || new Date().toISOString();
    return {
      ...base,
      product_id: productId,
      productId,
      user_id: userId,
      userId,
      user_name: userName,
      userName,
      created_at: createdAt,
      createdAt,
    };
  }

  if (table === 'user_profiles') {
    const fullName = base.full_name ?? base.fullName ?? '';
    const savedAddresses = base.saved_addresses ?? base.savedAddresses ?? [];
    return {
      ...base,
      full_name: fullName,
      fullName,
      saved_addresses: savedAddresses,
      savedAddresses,
    };
  }

  if (table === 'orders') {
    return {
      ...base,
      created_at: base.created_at || toIsoString(raw.createdAt) || new Date().toISOString(),
      status: base.status || 'pending',
      total_price: Number(base.total_price ?? 0),
    };
  }

  return base;
}

// ==================== Local / IndexedDB Cache ====================

function getStorage<T>(key: string, defaultVal: T): T {
  if (memoryCache.has(key)) return memoryCache.get(key) as T;
  if (typeof window !== 'undefined') {
    try {
      const item = localStorage.getItem(STORAGE_PREFIX + key);
      if (item) {
        const parsed = JSON.parse(item);
        memoryCache.set(key, parsed);
        return parsed;
      }
    } catch {}
  }
  return defaultVal;
}

function setStorage<T>(key: string, val: T): void {
  memoryCache.set(key, val);
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(val));
  } catch {}
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(IDB_STORE)) {
          database.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readIdbCatalog(key = CATALOG_CACHE_KEY): Promise<{ items: any[]; totalCount: number; updatedAt: number } | null> {
  const database = await openCacheDb();
  if (!database) return null;
  return new Promise((resolve) => {
    try {
      const tx = database.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeIdbCatalog(items: any[], key = CATALOG_CACHE_KEY): Promise<void> {
  const database = await openCacheDb();
  if (!database) return;
  return new Promise((resolve) => {
    try {
      const tx = database.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put({ items, totalCount: items.length, updatedAt: Date.now() }, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function invalidateProductsCache(): Promise<void> {
  liveProductCache.clear();
  facetsCache.clear();
  publicCatalog = null;
  publicCatalogCheckedAt = 0;
  memoryProducts = null;
  memoryProductsTimestamp = 0;
  cachedCountValue = null;
  cachedCountTimestamp = 0;
  inFlightCatalogPromise = null;
  inFlightCountPromise = null;
  memoryCache.delete(COUNT_STORAGE_KEY);
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(STORAGE_PREFIX + COUNT_STORAGE_KEY);
      localStorage.removeItem('autoplumb_brands_v2_auto');
      localStorage.removeItem('autoplumb_brands_v2_plumbing');
      localStorage.removeItem('autoplumb_brands_auto');
      localStorage.removeItem('autoplumb_brands_plumbing');
      localStorage.removeItem('edited_product_ids');
    } catch {}
  }
  const database = await openCacheDb();
  if (!database) return;
  return new Promise((resolve) => {
    try {
      const tx = database.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(CATALOG_CACHE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function patchCachedProducts(
  patches: Map<string, Record<string, any>> | Array<{ id: string; changes: Record<string, any> }>
): Promise<void> {
  const patchMap =
    patches instanceof Map
      ? patches
      : new Map(patches.map((p) => [String(p.id), p.changes]));
  if (patchMap.size === 0) return;

  if (!memoryProducts) {
    const idb = await readIdbCatalog();
    if (idb?.items?.length) {
      memoryProducts = idb.items;
      memoryProductsTimestamp = idb.updatedAt;
    }
  }

  if (memoryProducts) {
    const updatedRows: any[] = [];
    memoryProducts = memoryProducts.map((p) => {
      const patch = patchMap.get(String(p.id));
      if (!patch) return p;
      const merged = normalizeDoc('products', String(p.id), {
        ...p,
        ...patch,
        updated_at: new Date().toISOString(),
      });
      updatedRows.push(merged);
      return merged;
    });
    memoryProductsTimestamp = Date.now();
    await writeIdbCatalog(memoryProducts).catch(() => {});
    if (updatedRows.length > 0) {
      emitDbChange('products', updatedRows);
    }
  }
}

export async function getCatalogCacheInfo(): Promise<{ cachedCount: number; updatedAt: number | null }> {
  if (memoryProducts) {
    return { cachedCount: memoryProducts.length, updatedAt: memoryProductsTimestamp || Date.now() };
  }
  const idb = await readIdbCatalog();
  return { cachedCount: idb?.items?.length || 0, updatedAt: idb?.updatedAt || null };
}

// ==================== Initial Fallback Content (Non-Catalog Settings & Blog) ====================

const initialContent = [
  {
    id: 'settings',
    key: 'settings',
    value: {
      maintenanceMode: false,
      techBannerMode: false,
      storeName: 'Autoplamb',
      phone: '+380 68 918 0637',
      supportEmail: 'support@autoplumb.ua',
      notifications: true,
      address: 'Сквира, Київська область, Україна',
    },
    created_at: new Date().toISOString(),
  },
];

const SITE_SETTINGS_SESSION_KEY = `autoplamb_site_settings_v1_${firebaseConfig.projectId}`;
const SITE_SETTINGS_TTL_MS = 5 * 60 * 1000;
let siteSettingsCache: { value: Record<string, any>; ts: number } | null = null;
let siteSettingsInFlight: Promise<Record<string, any>> | null = null;

/**
 * Shared cached loader for storefront settings (`maintenanceMode`, `techBannerMode`, etc.).
 * Prevents App.tsx and MaintenanceBanner.tsx from triggering 4 redundant Firestore reads + 2 onSnapshot listeners per page load.
 */
export async function getSiteSettings(force = false): Promise<Record<string, any>> {
  const defaultVal = initialContent[0].value;
  const now = Date.now();

  if (!force && siteSettingsCache && now - siteSettingsCache.ts < SITE_SETTINGS_TTL_MS) {
    return siteSettingsCache.value;
  }

  if (!force && typeof window !== 'undefined') {
    try {
      const raw = sessionStorage.getItem(SITE_SETTINGS_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.value && typeof parsed.ts === 'number' && now - parsed.ts < SITE_SETTINGS_TTL_MS) {
          siteSettingsCache = { value: parsed.value, ts: parsed.ts };
          return parsed.value;
        }
      }
    } catch {}
  }

  if (!force && siteSettingsInFlight) return siteSettingsInFlight;

  siteSettingsInFlight = (async () => {
    try {
      const docSnap = await getDoc(doc(db, 'content', 'settings'));
      const val = docSnap.exists() ? normalizeDoc('content', docSnap.id, docSnap.data()).value : defaultVal;
      const merged = { ...defaultVal, ...(val || {}) };
      siteSettingsCache = { value: merged, ts: Date.now() };
      if (typeof window !== 'undefined') {
        try {
          sessionStorage.setItem(SITE_SETTINGS_SESSION_KEY, JSON.stringify(siteSettingsCache));
        } catch {}
      }
      return merged;
    } catch (err) {
      notifyQuotaIfNeeded(err);
      return siteSettingsCache?.value || defaultVal;
    } finally {
      siteSettingsInFlight = null;
    }
  })();

  return siteSettingsInFlight;
}

const initialBlog = fallbackBlogPosts.map((b, idx) => ({
  ...b,
  image_url: b.image || '',
  read_time: b.readTime || '5 хв',
  created_at: b.createdAt || new Date(Date.now() - idx * 86400000).toISOString(),
}));

function isQuotaError(err: any): boolean {
  const msg = String(err?.code || err?.message || err || '').toLowerCase();
  return msg.includes('resource-exhausted') || msg.includes('quota');
}

function isPermissionError(err: any): boolean {
  const msg = String(err?.code || err?.message || err || '').toLowerCase();
  return msg.includes('permission-denied') || msg.includes('missing or insufficient permissions');
}

function notifyQuotaIfNeeded(err: any) {
  if (isQuotaError(err) && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('firestore-quota-exceeded'));
  }
}

function emitDbChange(table: string, data: any[]) {
  if (table === 'content' && Array.isArray(data) && data[0]?.value) {
    siteSettingsCache = { value: data[0].value, ts: Date.now() };
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem(SITE_SETTINGS_SESSION_KEY, JSON.stringify(siteSettingsCache));
      } catch {}
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('autoplumb_db_change', { detail: { table, data } }));
  }
}

// ==================== Shared public catalog ====================

export interface CatalogFacets {
  categories: Array<{ name: string; count: number }>;
  brands: string[];
  totalCount: number;
}

const facetsCache = new Map<string, { source: any[]; facets: CatalogFacets }>();
const ukCollator = typeof Intl !== 'undefined' ? new Intl.Collator('uk', { sensitivity: 'base' }) : null;

// The daily generator publishes only public listing fields to /catalog-snapshot.json.
// Works on any storefront domain (Netlify subdomain, custom domain, preview, or local dev)
// so visitors never trigger full-collection Firestore reads.
function useSharedPublicCatalog(): boolean {
  return typeof window !== 'undefined' &&
    !/^\/admin(?:\/|$)/.test(window.location.pathname) &&
    !hasCustomSupabaseConfig();
}

let publicCatalogBackgroundRefresh: Promise<void> | null = null;

async function fetchPublicSnapshotFromNetwork(): Promise<any[] | null> {
  const response = await fetch('/catalog-snapshot.json', { signal: AbortSignal.timeout(20000) });
  if (!response.ok || !response.headers.get('content-type')?.includes('json')) {
    throw new Error('Catalog snapshot unavailable');
  }
  const payload = await response.json();
  if (
    payload?.version !== 1 ||
    !Array.isArray(payload.items) ||
    !payload.items.length ||
    payload.items.some((item: any) => !item || typeof item.id !== 'string' || !item.id)
  ) {
    throw new Error('Invalid catalog snapshot');
  }
  const normalized = payload.items.map((item: any) => normalizeDoc('products', item.id, item));
  publicCatalog = normalized;
  publicCatalogCheckedAt = Date.now();
  facetsCache.clear();
  // Persist to IndexedDB asynchronously so first render is never blocked by IDB structured clone
  writeIdbCatalog(normalized, PUBLIC_CACHE_KEY).catch(() => {});
  return normalized;
}

async function getPublicCatalog(): Promise<any[] | null> {
  if (publicCatalog && publicCatalogCheckedAt && Date.now() - publicCatalogCheckedAt < PUBLIC_REFRESH_MS) {
    return publicCatalog;
  }
  if (publicCatalogRequest) return publicCatalogRequest;

  publicCatalogRequest = (async () => {
    try {
      // Cache-first (Stale-While-Revalidate): return IndexedDB snapshot immediately on repeat visits
      if (!publicCatalog) {
        const cached = await readIdbCatalog(PUBLIC_CACHE_KEY);
        if (cached?.items?.length) {
          publicCatalog = cached.items;
          publicCatalogCheckedAt = cached.updatedAt || Date.now();
          facetsCache.clear();

          // Revalidate silently in the background if older than PUBLIC_REFRESH_MS
          if (Date.now() - cached.updatedAt >= PUBLIC_REFRESH_MS && !publicCatalogBackgroundRefresh) {
            publicCatalogBackgroundRefresh = fetchPublicSnapshotFromNetwork()
              .then(() => undefined)
              .catch(() => undefined)
              .finally(() => {
                publicCatalogBackgroundRefresh = null;
              });
          }
          return publicCatalog;
        }
      }

      return await fetchPublicSnapshotFromNetwork();
    } catch {
      // A failed refresh must not erase real saved products or force every visitor
      // to read the entire database. Old cache may be shown; checkout checks live prices.
      const cached = (await readIdbCatalog(PUBLIC_CACHE_KEY)) || (await readIdbCatalog());
      if (!publicCatalog && cached?.items?.length) {
        publicCatalog = cached.items;
      }
      publicCatalogCheckedAt = Date.now();
      return publicCatalog;
    } finally {
      publicCatalogRequest = null;
    }
  })();

  return publicCatalogRequest;
}

/**
 * Returns real categories (sorted by product count desc) and brands for the active storefront mode
 * directly from the shared catalog snapshot / cache with zero extra Firestore reads.
 */
export async function getCatalogFacets(mode?: 'auto' | 'plumbing'): Promise<CatalogFacets> {
  const key = mode || 'all';
  let source: any[] = [];
  if (useSharedPublicCatalog()) {
    source = (await getPublicCatalog()) || [];
  } else if (memoryProducts?.length) {
    source = memoryProducts;
  } else {
    const idb = await readIdbCatalog(PUBLIC_CACHE_KEY) || await readIdbCatalog();
    source = idb?.items || [];
  }

  const cached = facetsCache.get(key);
  if (cached && cached.source === source) {
    return cached.facets;
  }

  const catCounts = new Map<string, number>();
  const brandSet = new Set<string>();
  let totalCount = 0;

  for (const item of source) {
    if (mode && (item.type || 'auto') !== mode) continue;
    totalCount++;

    const cat = typeof item.category === 'string' ? item.category.trim() : '';
    if (cat && cat.length >= 2) {
      catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
    }

    const brand = typeof item.brand === 'string' ? item.brand.trim() : '';
    if (
      brand &&
      brand.length >= 2 &&
      !/^[-—–._/\\]+$/.test(brand) &&
      !/^(?:немає|без бренду|null|undefined)$/i.test(brand)
    ) {
      brandSet.add(brand);
    }
  }

  const categories = Array.from(catCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (ukCollator ? ukCollator.compare(a.name, b.name) : a.name.localeCompare(b.name)));

  const brands = Array.from(brandSet).sort((a, b) => (ukCollator ? ukCollator.compare(a, b) : a.localeCompare(b)));

  const facets: CatalogFacets = { categories, brands, totalCount };
  facetsCache.set(key, { source, facets });
  return facets;
}

/** Read one actual product from Firestore; shared listing snapshots never validate purchases. */
export async function fetchLiveProduct(productId: string | number, force = false): Promise<any | null> {
  const id = String(productId);
  const cached = liveProductCache.get(id);
  if (!force && cached && Date.now() - cached.checkedAt < PRODUCT_DETAIL_TTL_MS) return cached.item;
  const pending = liveProductRequests.get(id);
  if (pending) return pending;
  const request = (async () => {
    try {
      const snap = await getDocFromServer(doc(db, 'products', id));
      const item = snap.exists() ? normalizeDoc('products', snap.id, snap.data()) : null;
      if (liveProductCache.size >= 256) liveProductCache.delete(liveProductCache.keys().next().value!);
      liveProductCache.set(id, { item, checkedAt: Date.now() });
      return item;
    } catch (err) {
      notifyQuotaIfNeeded(err);
      throw err;
    } finally {
      liveProductRequests.delete(id);
    }
  })();
  liveProductRequests.set(id, request);
  return request;
}

// ==================== Firestore Loaders ====================

async function getServerProductsCount(): Promise<number> {
  if (cachedCountValue !== null && Date.now() - cachedCountTimestamp < COUNT_TTL_MS) {
    return cachedCountValue;
  }
  const storedCount = getStorage<{ count: number; ts: number } | null>(COUNT_STORAGE_KEY, null);
  if (storedCount && typeof storedCount.count === 'number' && Date.now() - storedCount.ts < COUNT_TTL_MS) {
    cachedCountValue = storedCount.count;
    cachedCountTimestamp = storedCount.ts;
    return storedCount.count;
  }
  if (inFlightCountPromise) return inFlightCountPromise;

  inFlightCountPromise = (async () => {
    try {
      const snap = await getCountFromServer(collection(db, 'products'));
      const count = snap.data().count;
      cachedCountValue = count;
      cachedCountTimestamp = Date.now();
      setStorage(COUNT_STORAGE_KEY, { count, ts: cachedCountTimestamp });
      return count;
    } catch (err) {
      notifyQuotaIfNeeded(err);
      if (memoryProducts) return memoryProducts.length;
      const idb = await readIdbCatalog();
      if (idb?.items?.length) return idb.items.length;
      if (storedCount && typeof storedCount.count === 'number') return storedCount.count;
      throw err;
    } finally {
      inFlightCountPromise = null;
    }
  })();

  return inFlightCountPromise;
}

async function loadAllProducts(): Promise<any[]> {
  if (memoryProducts && Date.now() - memoryProductsTimestamp < CATALOG_TTL_MS) {
    return memoryProducts;
  }
  if (inFlightCatalogPromise) {
    return inFlightCatalogPromise;
  }

  inFlightCatalogPromise = (async () => {
    const idb = await readIdbCatalog();
    const idbFresh = idb && idb.items && idb.items.length > 0 && Date.now() - idb.updatedAt < CATALOG_TTL_MS;

    if (idbFresh) {
      memoryProducts = idb.items;
      memoryProductsTimestamp = idb.updatedAt;
      return memoryProducts;
    }

    try {
      const snap = await getDocs(collection(db, 'products'));
      const items: any[] = [];
      snap.forEach((docSnap) => {
        items.push(normalizeDoc('products', docSnap.id, docSnap.data()));
      });

      memoryProducts = items;
      memoryProductsTimestamp = Date.now();
      cachedCountValue = items.length;
      cachedCountTimestamp = Date.now();
      setStorage(COUNT_STORAGE_KEY, { count: items.length, ts: cachedCountTimestamp });
      writeIdbCatalog(items).catch(() => {});
      return items;
    } catch (err) {
      notifyQuotaIfNeeded(err);
      console.warn('Firestore products load failed, checking cached IndexedDB catalog:', err);
      // Only return real DB items previously cached in IndexedDB; never substitute fake demo products
      if (idb?.items?.length) {
        memoryProducts = idb.items;
        memoryProductsTimestamp = Date.now();
        return idb.items;
      }
      return [];
    } finally {
      inFlightCatalogPromise = null;
    }
  })();

  return inFlightCatalogPromise;
}

async function loadTableFromFirestore(table: string, filters: Array<{ col: string; op: string; rawVal: string }>): Promise<any[]> {
  if (table === 'products') {
    // Fast path: single doc lookup by id
    const idFilter = filters.find((f) => f.col === 'id' && f.op === 'eq');
    if (idFilter && filters.length === 1) {
      const targetId = decodeURIComponent(idFilter.rawVal);
      if (useSharedPublicCatalog()) {
        const snapshot = await getPublicCatalog();
        if (snapshot) {
          const fromSnapshot = snapshot.find((p) => String(p.id) === targetId);
          if (fromSnapshot) return [fromSnapshot];
        }
        const item = await fetchLiveProduct(targetId);
        return item ? [item] : [];
      }
      if (memoryProducts) {
        const found = memoryProducts.find((p) => String(p.id) === targetId);
        if (found) return [found];
      }
      try {
        const docSnap = await getDoc(doc(db, 'products', targetId));
        if (docSnap.exists()) {
          return [normalizeDoc('products', docSnap.id, docSnap.data())];
        }
        return [];
      } catch (err) {
        notifyQuotaIfNeeded(err);
        return [];
      }
    }
    return loadAllProducts();
  }

  if (table === 'content') {
    const keyFilter = filters.find((f) => (f.col === 'key' || f.col === 'id') && f.op === 'eq');
    if (keyFilter) {
      const docKey = decodeURIComponent(keyFilter.rawVal);
      try {
        const docSnap = await getDoc(doc(db, 'content', docKey));
        if (docSnap.exists()) {
          return [normalizeDoc('content', docSnap.id, docSnap.data())];
        }
        return docKey === 'settings' ? initialContent : [];
      } catch (err) {
        notifyQuotaIfNeeded(err);
        return docKey === 'settings' ? initialContent : [];
      }
    }
    try {
      const snap = await getDocs(collection(db, 'content'));
      const rows = snap.docs.map((d) => normalizeDoc('content', d.id, d.data()));
      return rows.length > 0 ? rows : initialContent;
    } catch {
      return initialContent;
    }
  }

  if (table === 'orders') {
    const idFilter = filters.find((f) => f.col === 'id' && f.op === 'eq');
    if (idFilter) {
      const orderId = decodeURIComponent(idFilter.rawVal);
      try {
        const docSnap = await getDoc(doc(db, 'orders', orderId));
        if (docSnap.exists()) {
          return [normalizeDoc('orders', docSnap.id, docSnap.data())];
        }
        return [];
      } catch (err) {
        notifyQuotaIfNeeded(err);
        return [];
      }
    }

    const userFilter = filters.find((f) => f.col === 'user_id' && f.op === 'eq');
    if (userFilter) {
      const targetUid = decodeURIComponent(userFilter.rawVal);
      if (!auth.currentUser || auth.currentUser.uid !== targetUid) {
        // Local/Telegram fallback sessions use localStorage orders instead of triggering Firestore permission-denied
        return [];
      }
      try {
        const q = query(collection(db, 'orders'), where('user_id', '==', targetUid));
        const snap = await getDocs(q);
        return snap.docs.map((d) => normalizeDoc('orders', d.id, d.data()));
      } catch (err) {
        notifyQuotaIfNeeded(err);
        return [];
      }
    }

    // Admin list all orders
    if (!auth.currentUser) {
      return [];
    }
    try {
      const snap = await getDocs(collection(db, 'orders'));
      return snap.docs.map((d) => normalizeDoc('orders', d.id, d.data()));
    } catch (err) {
      notifyQuotaIfNeeded(err);
      if (!isPermissionError(err)) {
        console.warn('Firestore orders read note:', err);
      }
      return [];
    }
  }

  if (table === 'reviews') {
    const prodFilter = filters.find((f) => (f.col === 'product_id' || f.col === 'productId') && f.op === 'eq');
    try {
      const snap = prodFilter
        ? await getDocs(query(collection(db, 'reviews'), where('productId', '==', decodeURIComponent(prodFilter.rawVal))))
        : await getDocs(collection(db, 'reviews'));
      return snap.docs.map((d) => normalizeDoc('reviews', d.id, d.data()));
    } catch (err) {
      notifyQuotaIfNeeded(err);
      return getStorage('reviews', []);
    }
  }

  if (table === 'blog') {
    const idFilter = filters.find((f) => f.col === 'id' && f.op === 'eq');
    if (idFilter) {
      const postId = decodeURIComponent(idFilter.rawVal);
      try {
        const docSnap = await getDoc(doc(db, 'blog', postId));
        if (docSnap.exists()) {
          return [normalizeDoc('blog', docSnap.id, docSnap.data())];
        }
        return [];
      } catch {
        return [];
      }
    }
    try {
      const snap = await getDocs(collection(db, 'blog'));
      return snap.docs.map((d) => normalizeDoc('blog', d.id, d.data()));
    } catch (err) {
      notifyQuotaIfNeeded(err);
      return initialBlog;
    }
  }

  if (table === 'user_profiles') {
    const idFilter = filters.find((f) => f.col === 'id' && f.op === 'eq');
    if (idFilter) {
      const targetUid = decodeURIComponent(idFilter.rawVal);
      if (auth.currentUser && auth.currentUser.uid === targetUid) {
        try {
          const docSnap = await getDoc(doc(db, 'user_profiles', targetUid));
          if (docSnap.exists()) {
            return [normalizeDoc('user_profiles', docSnap.id, docSnap.data())];
          }
        } catch (err) {
          notifyQuotaIfNeeded(err);
        }
      }
      const localProfiles = getStorage<any[]>('user_profiles', []);
      return localProfiles.filter((p) => String(p.id) === targetUid);
    }
    return getStorage('user_profiles', []);
  }

  try {
    const snap = await getDocs(collection(db, table));
    return snap.docs.map((d) => normalizeDoc(table, d.id, d.data()));
  } catch {
    return getStorage(table, []);
  }
}

// ==================== PostgREST Filter Evaluator ====================

function matchesCondition(item: any, col: string, op: string, rawVal: string): boolean {
  const val = decodeURIComponent(rawVal || '');
  const itemVal = item[col];

  if (op === 'not') {
    const dotIdx = rawVal.indexOf('.');
    if (dotIdx > 0) {
      const subOp = rawVal.slice(0, dotIdx);
      const subVal = rawVal.slice(dotIdx + 1);
      return !matchesCondition(item, col, subOp, subVal);
    }
    return true;
  }

  switch (op) {
    case 'is': {
      const lower = val.toLowerCase();
      if (lower === 'null') return itemVal === null || itemVal === undefined || itemVal === '';
      if (lower === 'true') return itemVal === true;
      if (lower === 'false') return itemVal === false;
      return itemVal === val;
    }
    case 'eq':
      return String(itemVal ?? '') === val;
    case 'neq':
      return String(itemVal ?? '') !== val;
    case 'gt':
      return Number(itemVal) > Number(val);
    case 'gte':
      return Number(itemVal) >= Number(val);
    case 'lt':
      return Number(itemVal) < Number(val);
    case 'lte':
      return Number(itemVal) <= Number(val);
    case 'like':
    case 'ilike': {
      const cleanVal = val.replace(/^%/, '').replace(/%$/, '').toLowerCase();
      return String(itemVal ?? '').toLowerCase().includes(cleanVal);
    }
    case 'in': {
      const cleaned = val.replace(/^\(/, '').replace(/\)$/, '');
      const parts = cleaned
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''));
      return parts.includes(String(itemVal ?? ''));
    }
    default:
      return true;
  }
}

function parseQueryFilters(url: URL) {
  const simpleFilters: Array<{ col: string; op: string; rawVal: string }> = [];
  const orGroups: string[] = [];

  url.searchParams.forEach((paramVal, col) => {
    if (['select', 'order', 'limit', 'offset', 'apikey'].includes(col)) return;
    if (col === 'or') {
      orGroups.push(paramVal);
      return;
    }
    const dotIdx = paramVal.indexOf('.');
    if (dotIdx > 0) {
      simpleFilters.push({
        col,
        op: paramVal.slice(0, dotIdx),
        rawVal: paramVal.slice(dotIdx + 1),
      });
    }
  });

  return { simpleFilters, orGroups };
}

function applyOrGroup(items: any[], paramVal: string): any[] {
  const cleaned = paramVal.replace(/^\(/, '').replace(/\)$/, '');
  const orParts = cleaned.split(',');
  return items.filter((it) =>
    orParts.some((part) => {
      const firstDot = part.indexOf('.');
      const secondDot = part.indexOf('.', firstDot + 1);
      if (firstDot > 0 && secondDot > firstDot) {
        const c = part.slice(0, firstDot);
        const op = part.slice(firstDot + 1, secondDot);
        const v = part.slice(secondDot + 1);
        return matchesCondition(it, c, op, v);
      }
      return false;
    })
  );
}

// ==================== Async Firestore Query Engine ====================

async function executeFirestoreQuery(
  table: string,
  url: URL,
  method: string,
  bodyJson?: any,
  headers?: Headers
): Promise<{
  data: any;
  status: number;
  totalCount: number;
  start: number;
  end: number;
  isSingle: boolean;
}> {
  const isSingle = headers?.get('accept')?.includes('application/vnd.pgrst.object+json') ?? false;
  const { simpleFilters, orGroups } = parseQueryFilters(url);

  // ---------- DELETE ----------
  if (method === 'DELETE') {
    try {
      if (table === 'products') {
        const eqId = simpleFilters.find((f) => f.col === 'id' && f.op === 'eq');
        const inIds = simpleFilters.find((f) => f.col === 'id' && f.op === 'in');
        const targetIds: string[] = [];

        if (eqId) {
          targetIds.push(decodeURIComponent(eqId.rawVal));
        } else if (inIds) {
          const cleaned = decodeURIComponent(inIds.rawVal).replace(/^\(/, '').replace(/\)$/, '');
          targetIds.push(...cleaned.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean));
        } else {
          // Filter-based deletion
          const all = await loadAllProducts();
          const matched = all.filter((it) => simpleFilters.every((f) => matchesCondition(it, f.col, f.op, f.rawVal)));
          targetIds.push(...matched.map((m) => String(m.id)));
        }

        const CHUNK = 400;
        for (let i = 0; i < targetIds.length; i += CHUNK) {
          const batch = writeBatch(db);
          targetIds.slice(i, i + CHUNK).forEach((id) => batch.delete(doc(db, 'products', id)));
          await batch.commit();
        }

        if (memoryProducts) {
          const deletedSet = new Set(targetIds);
          memoryProducts = memoryProducts.filter((p) => !deletedSet.has(String(p.id)));
          cachedCountValue = memoryProducts.length;
          writeIdbCatalog(memoryProducts).catch(() => {});
        } else {
          cachedCountValue = null;
        }
        emitDbChange('products', memoryProducts || []);
        return { data: [], status: 200, totalCount: 0, start: 0, end: 0, isSingle: false };
      }

      const eqId = simpleFilters.find((f) => f.col === 'id' && f.op === 'eq');
      if (eqId) {
        const docId = decodeURIComponent(eqId.rawVal);
        await deleteDoc(doc(db, table, docId));
        return { data: [{ id: docId }], status: 200, totalCount: 1, start: 0, end: 0, isSingle: false };
      }
      return { data: [], status: 200, totalCount: 0, start: 0, end: 0, isSingle: false };
    } catch (err: any) {
      notifyQuotaIfNeeded(err);
      const errMsg = isPermissionError(err)
        ? `Немає прав на видалення. Увійдіть через Google-акаунт адміністратора (${formatAdminEmailsLabel()}).`
        : err?.message || 'Помилка видалення в Firestore';
      return {
        data: { message: errMsg, code: isPermissionError(err) ? '42501' : 'FIRESTORE_ERR' },
        status: isPermissionError(err) ? 403 : 400,
        totalCount: 0,
        start: 0,
        end: 0,
        isSingle: false,
      };
    }
  }

  // ---------- POST (Insert / Upsert) ----------
  if (method === 'POST') {
    const preferHeader = headers?.get('prefer') || '';
    const isUpsert = preferHeader.includes('resolution=merge-duplicates');
    const newItems = Array.isArray(bodyJson) ? bodyJson : [bodyJson || {}];

    try {
      if (table === 'products') {
        const inserted: any[] = [];
        const CHUNK = 400;
        for (let i = 0; i < newItems.length; i += CHUNK) {
          const slice = newItems.slice(i, i + CHUNK);
          const batch = writeBatch(db);
          const pendingDocs: Array<{ refId: string; rawPayload: any; normalized: any }> = [];

          for (const raw of slice) {
            const ref = raw.id ? doc(db, 'products', String(raw.id)) : doc(collection(db, 'products'));
            const img = String(raw.image_url || raw.image || '').trim();
            const safeName = (String(raw.name || '').trim() || 'Товар').slice(0, 195);
            const rawPrice = Number(raw.price ?? 0);
            const safePrice = Number.isFinite(rawPrice) && rawPrice >= 0 ? rawPrice : 0;
            const rawStock = Number(raw.stock ?? 1);
            const safeStock = Number.isFinite(rawStock) && rawStock >= 0 ? Math.floor(rawStock) : 0;
            const firestorePayload: Record<string, any> = {
              name: safeName,
              price: safePrice,
              category: (String(raw.category || '').trim() || 'Загальне').slice(0, 95),
              description: String(raw.description || '').slice(0, 10000),
              image: img,
              image_url: img,
              stock: safeStock,
              type: raw.type === 'plumbing' ? 'plumbing' : 'auto',
              brand: String(raw.brand || '').trim().slice(0, 95),
              article: String(raw.article || '').trim().slice(0, 95),
              created_at: serverTimestamp(),
            };
            if (Array.isArray(raw.images)) {
              firestorePayload.images = raw.images.filter((u: unknown) => typeof u === 'string' && u.trim().length > 0);
            } else if (img) {
              firestorePayload.images = [img];
            } else {
              firestorePayload.images = [];
            }
            if (typeof raw.photoApproved === 'boolean') {
              firestorePayload.photoApproved = raw.photoApproved;
            }
            if (typeof raw.photoManual === 'boolean') {
              firestorePayload.photoManual = raw.photoManual;
            }
            if (raw.specs !== undefined && raw.specs !== null) {
              firestorePayload.specs = typeof raw.specs === 'string' ? raw.specs : JSON.stringify(raw.specs);
            }
            batch.set(ref, firestorePayload, isUpsert ? { merge: true } : undefined as any);
            const normalized = normalizeDoc('products', ref.id, {
              ...firestorePayload,
              created_at: raw.created_at || new Date().toISOString(),
            });
            pendingDocs.push({ refId: ref.id, rawPayload: firestorePayload, normalized });
          }

          await batch.commit();
          inserted.push(...pendingDocs.map((p) => p.normalized));
        }

        if (memoryProducts) {
          const map = new Map(memoryProducts.map((p) => [String(p.id), p]));
          inserted.forEach((p) => map.set(String(p.id), p));
          memoryProducts = Array.from(map.values());
          cachedCountValue = memoryProducts.length;
          writeIdbCatalog(memoryProducts).catch(() => {});
        } else {
          cachedCountValue = null;
        }
        emitDbChange('products', inserted);
        return {
          data: isSingle ? inserted[0] : inserted,
          status: 201,
          totalCount: inserted.length,
          start: 0,
          end: inserted.length,
          isSingle,
        };
      }

      if (table === 'orders') {
        const results: any[] = [];
        for (const raw of newItems) {
          let safeItemsStr = typeof raw.items === 'string' ? raw.items : JSON.stringify(raw.items || []);
          if (safeItemsStr.length >= 19900) {
            try {
              const parsed = typeof raw.items === 'string' ? JSON.parse(raw.items) : raw.items;
              if (Array.isArray(parsed)) {
                const compact = parsed.map((i: any) => ({
                  id: i?.id,
                  name: String(i?.name || '').slice(0, 80),
                  price: Number(i?.price) || 0,
                  quantity: Math.max(1, Math.floor(Number(i?.quantity) || 1)),
                }));
                let serialized = JSON.stringify(compact);
                while (serialized.length >= 19900 && compact.length > 1) {
                  compact.pop();
                  serialized = JSON.stringify(compact);
                }
                safeItemsStr = serialized;
              }
            } catch {
              safeItemsStr = '[]';
            }
          }
          const firestorePayload: Record<string, any> = {
            items: safeItemsStr,
            total_price: Number(raw.total_price || 0),
            phone: String(raw.phone || '').trim(),
            delivery_address: String(raw.delivery_address || 'Самовивіз').slice(0, 1990),
            status: 'pending',
            user_id: auth.currentUser ? auth.currentUser.uid : null,
            created_at: serverTimestamp(),
          };
          if (raw.customer_name) firestorePayload.customer_name = String(raw.customer_name);
          if (raw.user_id && (!auth.currentUser || raw.user_id !== auth.currentUser.uid)) {
            firestorePayload.app_user_id = String(raw.user_id);
          }

          const docRef = await addDoc(collection(db, 'orders'), firestorePayload);
          const created = normalizeDoc('orders', docRef.id, {
            ...firestorePayload,
            created_at: new Date().toISOString(),
          });
          results.push(created);
        }
        emitDbChange('orders', results);
        return {
          data: isSingle ? results[0] : results,
          status: 201,
          totalCount: results.length,
          start: 0,
          end: results.length,
          isSingle,
        };
      }

      if (table === 'content') {
        const results: any[] = [];
        for (const raw of newItems) {
          const docId = String(raw.key || raw.id || 'settings');
          const dataToStore = raw.value && typeof raw.value === 'object' ? { ...raw.value } : { ...raw };
          await setDoc(doc(db, 'content', docId), dataToStore, { merge: true });
          const normalized = normalizeDoc('content', docId, dataToStore);
          results.push(normalized);
        }
        emitDbChange('content', results);
        return {
          data: isSingle ? results[0] : results,
          status: 201,
          totalCount: results.length,
          start: 0,
          end: results.length,
          isSingle,
        };
      }

      if (table === 'blog') {
        const results: any[] = [];
        for (const raw of newItems) {
          const img = raw.image_url || raw.image || '';
          const readTime = raw.read_time || raw.readTime || '5 хв';
          const payload = {
            title: String(raw.title || ''),
            excerpt: String(raw.excerpt || ''),
            content: String(raw.content || ''),
            author: String(raw.author || 'Адміністратор'),
            category: String(raw.category || 'Поради'),
            image: img,
            image_url: img,
            readTime,
            read_time: readTime,
            createdAt: serverTimestamp(),
            created_at: raw.created_at || new Date().toISOString(),
          };
          const docRef = await addDoc(collection(db, 'blog'), payload);
          results.push(normalizeDoc('blog', docRef.id, { ...payload, createdAt: new Date().toISOString() }));
        }
        emitDbChange('blog', results);
        return {
          data: isSingle ? results[0] : results,
          status: 201,
          totalCount: results.length,
          start: 0,
          end: results.length,
          isSingle,
        };
      }

      if (table === 'reviews') {
        if (!auth.currentUser) {
          return {
            data: { message: 'Для додавання відгуку увійдіть через Google-акаунт.', code: '42501' },
            status: 403,
            totalCount: 0,
            start: 0,
            end: 0,
            isSingle,
          };
        }
        const results: any[] = [];
        for (const raw of newItems) {
          const payload = {
            productId: String(raw.product_id || raw.productId || ''),
            userId: auth.currentUser.uid,
            userName: String(raw.user_name || raw.userName || auth.currentUser.displayName || 'Користувач'),
            rating: Math.min(5, Math.max(1, Number(raw.rating || 5))),
            comment: String(raw.comment || '').trim(),
            createdAt: serverTimestamp(),
          };
          const docRef = await addDoc(collection(db, 'reviews'), payload);
          results.push(normalizeDoc('reviews', docRef.id, { ...payload, createdAt: new Date().toISOString() }));
        }
        emitDbChange('reviews', results);
        return {
          data: isSingle ? results[0] : results,
          status: 201,
          totalCount: results.length,
          start: 0,
          end: results.length,
          isSingle,
        };
      }

      if (table === 'user_profiles') {
        const results: any[] = [];
        for (const raw of newItems) {
          const uid = String(raw.id || auth.currentUser?.uid || '');
          if (!uid) continue;

          const profilePayload: Record<string, any> = {
            ...raw,
            id: uid,
            fullName: raw.full_name ?? raw.fullName ?? '',
            full_name: raw.full_name ?? raw.fullName ?? '',
            savedAddresses: raw.saved_addresses ?? raw.savedAddresses ?? [],
            saved_addresses: raw.saved_addresses ?? raw.savedAddresses ?? [],
            updatedAt: new Date().toISOString(),
          };

          // Always store local copy so Telegram / local sessions also retain profile settings
          const existing = getStorage<any[]>('user_profiles', []);
          const idx = existing.findIndex((p) => String(p.id) === uid);
          if (idx >= 0) existing[idx] = { ...existing[idx], ...profilePayload };
          else existing.push(profilePayload);
          setStorage('user_profiles', existing);

          if (auth.currentUser && auth.currentUser.uid === uid) {
            await setDoc(
              doc(db, 'user_profiles', uid),
              { ...profilePayload, updatedAt: serverTimestamp() },
              { merge: true }
            );
          }
          results.push(normalizeDoc('user_profiles', uid, profilePayload));
        }
        return {
          data: isSingle ? results[0] : results,
          status: 201,
          totalCount: results.length,
          start: 0,
          end: results.length,
          isSingle,
        };
      }

      // Generic collection
      const genericResults: any[] = [];
      for (const raw of newItems) {
        const docRef = raw.id
          ? doc(db, table, String(raw.id))
          : doc(collection(db, table));
        await setDoc(docRef, { ...raw, created_at: serverTimestamp() }, isUpsert ? { merge: true } : undefined as any);
        genericResults.push(normalizeDoc(table, docRef.id, raw));
      }
      return {
        data: isSingle ? genericResults[0] : genericResults,
        status: 201,
        totalCount: genericResults.length,
        start: 0,
        end: genericResults.length,
        isSingle,
      };
    } catch (err: any) {
      notifyQuotaIfNeeded(err);
      const errMsg = isPermissionError(err)
        ? `Доступ заборонено правилами Firestore. Для запису увійдіть через Google-акаунт адміністратора (${formatAdminEmailsLabel()}).`
        : err?.message || 'Помилка запису в Firestore';
      return {
        data: { message: errMsg, code: isPermissionError(err) ? '42501' : 'FIRESTORE_ERR' },
        status: isPermissionError(err) ? 403 : 400,
        totalCount: 0,
        start: 0,
        end: 0,
        isSingle,
      };
    }
  }

  // ---------- PATCH / PUT (Update / Upsert) ----------
  if (method === 'PATCH' || method === 'PUT') {
    const updates = { ...(bodyJson || {}) };
    try {
      if (table === 'products') {
        const eqId = simpleFilters.find((f) => f.col === 'id' && f.op === 'eq');
        const targetIds: string[] = [];
        if (eqId) {
          targetIds.push(decodeURIComponent(eqId.rawVal));
        } else {
          const all = await loadAllProducts();
          const matched = all.filter((it) => simpleFilters.every((f) => matchesCondition(it, f.col, f.op, f.rawVal)));
          targetIds.push(...matched.map((m) => String(m.id)));
        }

        const firestoreUpdates: Record<string, any> = { ...updates };
        delete firestoreUpdates.purchase_price;
        delete firestoreUpdates.purchasePrice;
        delete firestoreUpdates.warehouse_location;
        delete firestoreUpdates.warehouseLocation;
        if (updates.image !== undefined || updates.image_url !== undefined) {
          const img = updates.image_url ?? updates.image ?? '';
          firestoreUpdates.image = img;
          firestoreUpdates.image_url = img;
        }
        if (firestoreUpdates.price !== undefined) firestoreUpdates.price = Number(firestoreUpdates.price);
        if (firestoreUpdates.stock !== undefined) firestoreUpdates.stock = Number(firestoreUpdates.stock);
        firestoreUpdates.updated_at = serverTimestamp();

        const cachedById = new Map<string, any>();
        if (memoryProducts) {
          memoryProducts.forEach((p) => cachedById.set(String(p.id), p));
        }

        const updatedRows: any[] = [];
        for (const id of targetIds) {
          const ref = doc(db, 'products', id);
          const existing = cachedById.get(id);
          const safePayload: Record<string, any> = { ...firestoreUpdates };
          if (existing) {
            if (safePayload.name === undefined) {
              const nm = typeof existing.name === 'string' ? existing.name.trim() : '';
              safePayload.name = (nm || `Товар ${id.slice(0, 40)}`).slice(0, 195);
            }
            if (safePayload.price === undefined) {
              const pNum = Number(existing.price);
              safePayload.price = Number.isFinite(pNum) && pNum >= 0 ? pNum : 0;
            }
            if (safePayload.type === undefined) {
              safePayload.type = existing.type === 'plumbing' ? 'plumbing' : 'auto';
            }
            if (safePayload.brand === undefined) {
              safePayload.brand = String(existing.brand ?? '').slice(0, 95);
            }
            if (safePayload.category === undefined) {
              safePayload.category = String(existing.category ?? '').slice(0, 95);
            }
          }
          if (method === 'PUT') {
            await setDoc(ref, safePayload, { merge: true });
          } else {
            await updateDoc(ref, safePayload);
          }

          if (memoryProducts) {
            const idx = memoryProducts.findIndex((p) => String(p.id) === id);
            if (idx >= 0) {
              const merged = normalizeDoc('products', id, {
                ...memoryProducts[idx],
                ...firestoreUpdates,
                updated_at: new Date().toISOString(),
              });
              memoryProducts[idx] = merged;
              updatedRows.push(merged);
            }
          }
        }

        if (memoryProducts) {
          writeIdbCatalog(memoryProducts).catch(() => {});
        }
        const resultRows = updatedRows.length > 0 ? updatedRows : [{ id: targetIds[0], ...updates }];
        emitDbChange('products', resultRows);
        return {
          data: isSingle ? resultRows[0] : resultRows,
          status: 200,
          totalCount: resultRows.length,
          start: 0,
          end: resultRows.length,
          isSingle,
        };
      }

      if (table === 'content') {
        const eqKey = simpleFilters.find((f) => (f.col === 'key' || f.col === 'id') && f.op === 'eq');
        const docId = String(updates.key || updates.id || (eqKey ? decodeURIComponent(eqKey.rawVal) : 'settings'));
        const dataToStore = updates.value && typeof updates.value === 'object' ? { ...updates.value } : { ...updates };
        await setDoc(doc(db, 'content', docId), dataToStore, { merge: true });
        const normalized = normalizeDoc('content', docId, dataToStore);
        emitDbChange('content', [normalized]);
        return {
          data: isSingle ? normalized : [normalized],
          status: 200,
          totalCount: 1,
          start: 0,
          end: 1,
          isSingle,
        };
      }

      const eqId = simpleFilters.find((f) => f.col === 'id' && f.op === 'eq');
      if (eqId) {
        const id = decodeURIComponent(eqId.rawVal);
        const firestoreUpdates: Record<string, any> = { ...updates };
        if (table === 'blog') {
          if (updates.image_url !== undefined || updates.image !== undefined) {
            const img = updates.image_url ?? updates.image ?? '';
            firestoreUpdates.image = img;
            firestoreUpdates.image_url = img;
          }
          if (updates.read_time !== undefined || updates.readTime !== undefined) {
            const rt = updates.read_time ?? updates.readTime;
            firestoreUpdates.readTime = rt;
            firestoreUpdates.read_time = rt;
          }
        }
        await setDoc(doc(db, table, id), firestoreUpdates, { merge: true });
        const normalized = normalizeDoc(table, id, firestoreUpdates);
        emitDbChange(table, [normalized]);
        return {
          data: isSingle ? normalized : [normalized],
          status: 200,
          totalCount: 1,
          start: 0,
          end: 1,
          isSingle,
        };
      }

      return { data: isSingle ? updates : [updates], status: 200, totalCount: 1, start: 0, end: 1, isSingle };
    } catch (err: any) {
      notifyQuotaIfNeeded(err);
      const errMsg = isPermissionError(err)
        ? `Доступ заборонено правилами Firestore. Для редагування увійдіть через Google-акаунт адміністратора (${formatAdminEmailsLabel()}).`
        : err?.message || 'Помилка оновлення в Firestore';
      return {
        data: { message: errMsg, code: isPermissionError(err) ? '42501' : 'FIRESTORE_ERR' },
        status: isPermissionError(err) ? 403 : 400,
        totalCount: 0,
        start: 0,
        end: 0,
        isSingle,
      };
    }
  }

  // ---------- GET / HEAD ----------
  const isHeadOnly = method === 'HEAD';
  const hasFilters = simpleFilters.length > 0 || orGroups.length > 0;

  const sharedListing = table === 'products' && useSharedPublicCatalog() &&
    !simpleFilters.some(f => f.col === 'id' && f.op === 'eq');
  const sharedItems = sharedListing ? await getPublicCatalog() : null;

  // Fast server-side count for head:true with no filters on products
  if (table === 'products' && isHeadOnly && !hasFilters) {
    if (sharedItems) return { data: [], status: 200, totalCount: sharedItems.length, start: 0, end: sharedItems.length - 1, isSingle: false };
    try {
      const totalCount = await getServerProductsCount();
      return { data: [], status: 200, totalCount, start: 0, end: Math.max(0, totalCount - 1), isSingle: false };
    } catch (err: any) {
      if (memoryProducts?.length) {
        const cachedTotal = memoryProducts.length;
        return { data: [], status: 200, totalCount: cachedTotal, start: 0, end: Math.max(0, cachedTotal - 1), isSingle: false };
      }
      return {
        data: { message: isQuotaError(err) ? 'Перевищено денну квоту Firestore' : (err?.message || 'Помилка Firestore'), code: isQuotaError(err) ? 'RESOURCE_EXHAUSTED' : 'FIRESTORE_ERR' },
        status: isQuotaError(err) ? 429 : 500,
        totalCount: 0,
        start: 0,
        end: 0,
        isSingle: false,
      };
    }
  }

  let items: any[] = [];
  let fastPathTotalCount: number | null = null;

  // Determine requested slice window before deciding whether a full 11k scan is needed
  let reqStart = 0;
  let reqEnd = -1;
  const preRangeHeader = headers?.get('range');
  if (preRangeHeader) {
    const m = preRangeHeader.match(/(\d+)-(\d+)/);
    if (m) {
      reqStart = parseInt(m[1], 10);
      reqEnd = parseInt(m[2], 10);
    }
  } else {
    const lp = url.searchParams.get('limit');
    const op = url.searchParams.get('offset');
    if (op) reqStart = parseInt(op, 10);
    if (lp) reqEnd = reqStart + parseInt(lp, 10) - 1;
  }

  // Quota-saving Firestore fast-path: if memory & IndexedDB aren't populated yet, avoid downloading all 11k docs for small paginated/hero/brand calls
  const canUseFastProductSlice =
    table === 'products' &&
    !isHeadOnly &&
    !sharedItems &&
    !memoryProducts &&
    orGroups.length === 0 &&
    reqEnd >= 0 &&
    reqEnd < 160 &&
    simpleFilters.every((f) => {
      if (f.op === 'eq' && ['type', 'category', 'brand', 'article'].includes(f.col)) return true;
      if (f.col === 'brand' && f.op === 'not' && f.rawVal === 'is.null') return true;
      // Default price range 0..50000 does not require full collection scan
      if (f.col === 'price' && f.op === 'gte' && Number(decodeURIComponent(f.rawVal)) <= 0) return true;
      if (f.col === 'price' && f.op === 'lte' && Number(decodeURIComponent(f.rawVal)) >= 50000) return true;
      return false;
    });

  let usedFastPath = false;
  if (sharedItems) { items = [...sharedItems]; usedFastPath = true; }
  if (canUseFastProductSlice) {
    const idbCheck = await readIdbCatalog();
    if (idbCheck && idbCheck.items && idbCheck.items.length > 0) {
      // IndexedDB has real cached catalog — loadAllProducts will serve from IDB with 0 Firestore reads!
      usedFastPath = false;
    } else {
      try {
        const whereClauses: any[] = [];
        for (const f of simpleFilters) {
          if (f.op === 'eq' && ['type', 'category', 'brand', 'article'].includes(f.col)) {
            whereClauses.push(where(f.col, '==', decodeURIComponent(f.rawVal)));
          }
        }
        const fetchLimit = reqEnd <= 15 ? Math.max(reqEnd + 1, 12) : Math.min(200, Math.max(48, reqEnd + 1));
        const fsQ = query(collection(db, 'products'), ...whereClauses, fsLimit(fetchLimit));
        const snap = await getDocs(fsQ);
        items = snap.docs.map((d) => normalizeDoc('products', d.id, d.data()));
        usedFastPath = true;
        if (items.length >= fetchLimit) {
          try {
            fastPathTotalCount = await getServerProductsCount();
          } catch {
            fastPathTotalCount = items.length;
          }
        }
      } catch (fastErr: any) {
        notifyQuotaIfNeeded(fastErr);
        return {
          data: {
            message: isQuotaError(fastErr) ? 'Перевищено денну квоту Firestore' : (fastErr?.message || 'Помилка завантаження товарів'),
            code: isQuotaError(fastErr) ? 'RESOURCE_EXHAUSTED' : 'FIRESTORE_ERR',
          },
          status: isQuotaError(fastErr) ? 429 : 500,
          totalCount: 0,
          start: 0,
          end: 0,
          isSingle,
        };
      }
    }
  }

  if (!usedFastPath) {
    // Never scan all 11k documents on a public cache miss. Basic bounded
    // Firestore queries above may work until the first snapshot is published.
    if (sharedListing && !sharedItems) {
      return {
        data: { message: 'Каталог оновлюється. Спробуйте трохи пізніше.', code: 'CATALOG_CACHE_UNAVAILABLE' },
        status: 503, totalCount: 0, start: 0, end: 0, isSingle,
      };
    }
    items = [...(await loadTableFromFirestore(table, simpleFilters))];
  }

  // Apply simple column filters
  for (const f of simpleFilters) {
    items = items.filter((it) => matchesCondition(it, f.col, f.op, f.rawVal));
  }

  // Apply OR groups
  for (const orParam of orGroups) {
    items = applyOrGroup(items, orParam);
  }

  // Ordering (supports multiple comma-separated order params or chained ?order=...&order=...)
  const orderParams = url.searchParams.getAll('order');
  if (orderParams.length > 0) {
    const orderSpecs = orderParams
      .flatMap((o) => o.split(','))
      .map((part) => {
        const [col, dir] = part.split('.');
        return { col, isDesc: dir === 'desc' };
      })
      .filter((s) => s.col);

    items.sort((a, b) => {
      for (const spec of orderSpecs) {
        if (spec.col === 'created_at' && typeof a._createdMs === 'number' && typeof b._createdMs === 'number') {
          const cmp = a._createdMs - b._createdMs;
          if (cmp !== 0) return spec.isDesc ? -cmp : cmp;
          continue;
        }
        const valA = a[spec.col];
        const valB = b[spec.col];
        if (valA === valB) continue;
        if (valA === undefined || valA === null) return 1;
        if (valB === undefined || valB === null) return -1;
        let cmp = 0;
        if (typeof valA === 'number' && typeof valB === 'number') {
          cmp = valA - valB;
        } else if (ukCollator) {
          cmp = ukCollator.compare(String(valA), String(valB));
        } else {
          cmp = String(valA) < String(valB) ? -1 : String(valA) > String(valB) ? 1 : 0;
        }
        if (cmp !== 0) return spec.isDesc ? -cmp : cmp;
      }
      return 0;
    });
  }

  const totalCount = fastPathTotalCount !== null ? Math.max(fastPathTotalCount, items.length) : items.length;

  let start = 0;
  let end = Math.max(0, totalCount - 1);

  const rangeHeader = headers?.get('range');
  if (rangeHeader) {
    const match = rangeHeader.match(/(\d+)-(\d+)/);
    if (match) {
      start = parseInt(match[1], 10);
      end = parseInt(match[2], 10);
    }
  } else {
    const limitParam = url.searchParams.get('limit');
    const offsetParam = url.searchParams.get('offset');
    if (offsetParam) start = parseInt(offsetParam, 10);
    if (limitParam) end = start + parseInt(limitParam, 10) - 1;
  }

  const sliced = items.slice(start, end + 1);

  if (isSingle) {
    if (items.length > 0) {
      return { data: items[0], status: 200, totalCount, start, end, isSingle: true };
    }
    return {
      data: {
        code: 'PGRST116',
        details: 'The result contains 0 rows',
        message: 'JSON object requested, multiple (or no) rows returned',
      },
      status: 406,
      totalCount: 0,
      start: 0,
      end: 0,
      isSingle: true,
    };
  }

  return {
    data: isHeadOnly ? [] : sliced,
    status: rangeHeader ? 206 : 200,
    totalCount,
    start,
    end,
    isSingle: false,
  };
}

// ==================== Custom Fetch Bridge ====================

const hasCustomSupabaseConfig = () => {
  if (typeof window === 'undefined') return false;
  const customUrl = localStorage.getItem('supabase_url')?.trim();
  return Boolean(customUrl && !customUrl.includes('qllpxployhzizlicxbss'));
};

export async function customSupabaseFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const urlStr = typeof input === 'string' ? input : input instanceof Request ? input.url : input?.toString?.() || '';
  const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));

  // Only attempt direct external Supabase HTTP if the user explicitly configured a custom live Supabase URL
  if (hasCustomSupabaseConfig()) {
    try {
      const fetchFn = typeof window !== 'undefined' ? window.fetch : (globalThis as any).fetch;
      if (typeof fetchFn === 'function') {
        const response = await fetchFn(input, init);
        if (response.ok || response.status === 406) {
          return response;
        }
      }
    } catch (netErr) {
      console.warn('Custom Supabase fetch failed, falling back to Firestore:', netErr);
    }
  }

  try {
    const url = new URL(urlStr, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');

    if (url.pathname.includes('/rest/v1/')) {
      const pathAfterRest = url.pathname.slice(url.pathname.indexOf('/rest/v1/') + 9);
      const tableName = pathAfterRest.split('/')[0].split('?')[0];

      let bodyJson: any = null;
      if (init?.body && typeof init.body === 'string') {
        try {
          bodyJson = JSON.parse(init.body);
        } catch {}
      }

      const res = await executeFirestoreQuery(tableName, url, method, bodyJson, headers);

      const respHeaders = new Headers();
      respHeaders.set('Content-Type', 'application/json');
      respHeaders.set(
        'Content-Range',
        res.totalCount > 0 ? `${res.start}-${Math.min(res.end, res.totalCount - 1)}/${res.totalCount}` : '*/0'
      );

      return new Response(JSON.stringify(res.data), {
        status: res.status,
        headers: respHeaders,
      });
    }

    if (url.pathname.includes('/auth/v1/')) {
      if (url.pathname.includes('/user')) {
        return new Response(JSON.stringify({ id: auth.currentUser?.uid || 'guest', email: auth.currentUser?.email || 'guest@example.com' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ session: null, user: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/0' },
    });
  } catch (err) {
    console.error('Database bridge error:', err);
    return new Response(JSON.stringify({ message: isQuotaError(err) ? 'Перевищено денну квоту Firestore' : 'Помилка завантаження даних', code: isQuotaError(err) ? 'RESOURCE_EXHAUSTED' : 'FIRESTORE_ERR' }), {
      status: isQuotaError(err) ? 429 : 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// Local endpoint placeholder used only as base URL for supabase-js PostgREST query builder
const configuredUrl =
  (typeof window !== 'undefined' && localStorage.getItem('supabase_url')) ||
  'https://firestore-bridge.autoplumb.local';

const configuredKey =
  (typeof window !== 'undefined' && localStorage.getItem('supabase_key')) ||
  'firestore-bridge-anon-key';

export const supabase = createClient(configuredUrl, configuredKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
  global: {
    fetch: customSupabaseFetch,
  },
});

// ==================== Real-time Channels backed by Firestore onSnapshot ====================

const activeChannels = new Map<string, any>();

supabase.channel = (name: string, _opts?: any): any => {
  if (activeChannels.has(name)) {
    return activeChannels.get(name);
  }

  const channelSubscribers: Array<{ event: string; table: string; filter?: string; callback: (payload: any) => void }> = [];
  const firestoreUnsubs: Array<() => void> = [];

  const localListener = (e: any) => {
    const detail = (e as CustomEvent)?.detail;
    if (detail && detail.table) {
      channelSubscribers.forEach((sub) => {
        if (!sub.table || sub.table === detail.table) {
          sub.callback({
            new: Array.isArray(detail.data) ? detail.data[0] : detail.data,
            old: null,
            eventType: 'UPDATE',
            table: detail.table,
          });
        }
      });
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('autoplumb_db_change', localListener);
  }

  const setupFirestoreSubscriptions = () => {
    channelSubscribers.forEach((sub) => {
      if (sub.table === 'content' && sub.filter === 'key=eq.settings') {
        const unsub = onSnapshot(
          doc(db, 'content', 'settings'),
          (snap) => {
            if (snap.exists()) {
              sub.callback({
                new: normalizeDoc('content', snap.id, snap.data()),
                old: null,
                eventType: 'UPDATE',
                table: 'content',
              });
            }
          },
          (err) => {
            notifyQuotaIfNeeded(err);
          }
        );
        firestoreUnsubs.push(unsub);
      } else if (sub.table === 'orders' && sub.filter?.startsWith('id=eq.')) {
        const orderId = sub.filter.slice(6);
        const unsub = onSnapshot(
          doc(db, 'orders', orderId),
          (snap) => {
            if (snap.exists()) {
              sub.callback({
                new: normalizeDoc('orders', snap.id, snap.data()),
                old: null,
                eventType: 'UPDATE',
                table: 'orders',
              });
            }
          },
          () => {}
        );
        firestoreUnsubs.push(unsub);
      } else if (sub.table === 'reviews' && sub.filter?.startsWith('product_id=eq.')) {
        const productId = sub.filter.slice(14);
        const q = query(collection(db, 'reviews'), where('productId', '==', productId));
        let isInitial = true;
        const unsub = onSnapshot(
          q,
          (snap) => {
            if (isInitial) {
              isInitial = false;
              return;
            }
            sub.callback({
              new: snap.docs[0] ? normalizeDoc('reviews', snap.docs[0].id, snap.docs[0].data()) : null,
              old: null,
              eventType: 'UPDATE',
              table: 'reviews',
            });
          },
          () => {}
        );
        firestoreUnsubs.push(unsub);
      } else if (sub.table === 'orders' && sub.event === 'INSERT' && auth.currentUser) {
        let isInitial = true;
        const unsub = onSnapshot(
          collection(db, 'orders'),
          (snap) => {
            if (isInitial) {
              isInitial = false;
              return;
            }
            snap.docChanges().forEach((change) => {
              if (change.type === 'added') {
                sub.callback({
                  new: normalizeDoc('orders', change.doc.id, change.doc.data()),
                  old: null,
                  eventType: 'INSERT',
                  table: 'orders',
                });
              }
            });
          },
          () => {}
        );
        firestoreUnsubs.push(unsub);
      }
    });
  };

  const firestoreChannel = {
    name,
    on: (_type: string, filter: any, callback?: (payload: any) => void) => {
      if (callback) {
        channelSubscribers.push({
          event: filter?.event || '*',
          table: filter?.table || '',
          filter: filter?.filter,
          callback,
        });
      }
      return firestoreChannel;
    },
    subscribe: (callback?: (status: string, err?: any) => void) => {
      try {
        setupFirestoreSubscriptions();
        if (callback) {
          setTimeout(() => callback('SUBSCRIBED'), 10);
        }
      } catch (err) {
        if (callback) {
          setTimeout(() => callback('CHANNEL_ERROR', err), 10);
        }
      }
      return firestoreChannel;
    },
    unsubscribe: () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('autoplumb_db_change', localListener);
      }
      firestoreUnsubs.forEach((fn) => {
        try {
          fn();
        } catch {}
      });
      firestoreUnsubs.length = 0;
      activeChannels.delete(name);
      return Promise.resolve('ok');
    },
  };

  activeChannels.set(name, firestoreChannel);
  return firestoreChannel as any;
};

supabase.removeChannel = (channel: any): any => {
  if (channel && typeof channel.unsubscribe === 'function') {
    channel.unsubscribe();
  }
  return Promise.resolve('ok');
};
