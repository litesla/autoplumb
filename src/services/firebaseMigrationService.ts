import { initializeApp, getApps } from 'firebase/app';
import {
  collection,
  doc,
  getDocs,
  getFirestore,
  Timestamp,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, firebaseConfig } from '../lib/firebase';
import { invalidateProductsCache } from '../lib/supabaseClient';
import { isAdminEmail, formatAdminEmailsLabel } from '../config/adminConfig';
import legacyFirebaseConfig from '../../firebase-applet-config.json';

export const BACKUP_SCHEMA_VERSION = 1;

export type BackupCollectionKey =
  | 'products'
  | 'product_internal'
  | 'orders'
  | 'reviews'
  | 'blog'
  | 'user_profiles'
  | 'settings'
  | 'content'
  | 'chats';

export const BACKUP_COLLECTION_META: Array<{
  key: BackupCollectionKey;
  label: string;
  description: string;
}> = [
  { key: 'products', label: 'Товари каталогу', description: 'Усі позиції авто та сантехніки з фото й характеристиками' },
  { key: 'product_internal', label: 'Закупівля та склад', description: 'Приватні закупівельні ціни та місця на складі' },
  { key: 'orders', label: 'Замовлення', description: 'Історія замовлень клієнтів та статуси' },
  { key: 'reviews', label: 'Відгуки', description: 'Оцінки та коментарі покупців' },
  { key: 'blog', label: 'Блог', description: 'Статті та поради магазину' },
  { key: 'user_profiles', label: 'Профілі клієнтів', description: 'Збережені адреси доставки та контакти' },
  { key: 'settings', label: 'Налаштування', description: 'Системні параметри магазину' },
  { key: 'content', label: 'Контент сайту', description: 'Банери, тексти та налаштування вітрини' },
  { key: 'chats', label: 'Чати підтримки', description: 'Діалоги з клієнтами та всі повідомлення' },
];

export interface SerializedDocEntry {
  id: string;
  data: Record<string, any>;
}

export interface SerializedChatEntry extends SerializedDocEntry {
  messages: SerializedDocEntry[];
}

export interface FirebaseBackupPayload {
  version: number;
  app: 'Autoplamb';
  exportedAt: string;
  sourceProjectId: string;
  sourceDatabaseId: string;
  collections: {
    products: SerializedDocEntry[];
    product_internal: SerializedDocEntry[];
    orders: SerializedDocEntry[];
    reviews: SerializedDocEntry[];
    blog: SerializedDocEntry[];
    user_profiles: SerializedDocEntry[];
    settings: SerializedDocEntry[];
    content: SerializedDocEntry[];
    chats: SerializedChatEntry[];
  };
}

export interface BackupProgressState {
  phase: 'reading' | 'writing';
  collectionKey: BackupCollectionKey | 'chat_messages';
  collectionLabel: string;
  processed: number;
  total: number;
  overallDone: number;
  overallTotal: number;
}

export interface BackupSummaryCounts {
  products: number;
  product_internal: number;
  orders: number;
  reviews: number;
  blog: number;
  user_profiles: number;
  settings: number;
  content: number;
  chats: number;
  chatMessages: number;
  totalDocuments: number;
}

export interface ParsedBackupPreview {
  payload: FirebaseBackupPayload;
  counts: BackupSummaryCounts;
  fileName: string;
  fileSizeBytes: number;
}

function serializeValue(val: unknown): any {
  if (val === null || val === undefined) return val;
  if (val instanceof Timestamp) {
    return { __fsTimestamp: val.toDate().toISOString() };
  }
  if (val instanceof Date) {
    return { __fsTimestamp: val.toISOString() };
  }
  if (typeof val === 'object' && val !== null) {
    const maybeTs = val as any;
    if (typeof maybeTs.toDate === 'function' && typeof maybeTs.seconds === 'number') {
      try {
        return { __fsTimestamp: maybeTs.toDate().toISOString() };
      } catch {
        return null;
      }
    }
    if (
      typeof maybeTs.seconds === 'number' &&
      typeof maybeTs.nanoseconds === 'number' &&
      Object.keys(maybeTs).length <= 2
    ) {
      return { __fsTimestamp: new Date(maybeTs.seconds * 1000).toISOString() };
    }
    if (Array.isArray(val)) {
      return val.map((item) => serializeValue(item));
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        out[k] = serializeValue(v);
      }
    }
    return out;
  }
  return val;
}

function deserializeValue(val: unknown): any {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) {
    return val.map((item) => deserializeValue(item));
  }
  if (typeof val === 'object' && val !== null) {
    const obj = val as Record<string, any>;
    if (typeof obj.__fsTimestamp === 'string' && Object.keys(obj).length === 1) {
      const parsed = new Date(obj.__fsTimestamp);
      if (!Number.isNaN(parsed.getTime())) {
        return Timestamp.fromDate(parsed);
      }
      return Timestamp.now();
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined) {
        out[k] = deserializeValue(v);
      }
    }
    return out;
  }
  return val;
}

function sanitizeProductForRuleCompliance(raw: Record<string, any>): Record<string, any> {
  const clean = { ...raw };
  // Never store internal admin fields inside public /products docs
  delete clean.purchase_price;
  delete clean.purchasePrice;
  delete clean.warehouse_location;
  delete clean.warehouseLocation;
  delete clean.id;

  const name = typeof clean.name === 'string' ? clean.name.trim() : '';
  clean.name = (name || 'Товар без назви').slice(0, 198);

  const priceNum = Number(clean.price);
  clean.price = Number.isFinite(priceNum) && priceNum >= 0 ? priceNum : 0;

  clean.type = clean.type === 'plumbing' ? 'plumbing' : 'auto';

  if (typeof clean.brand === 'string' && clean.brand.length >= 100) {
    clean.brand = clean.brand.slice(0, 98);
  }
  if (typeof clean.category === 'string' && clean.category.length >= 100) {
    clean.category = clean.category.slice(0, 98);
  }

  return clean;
}

function sanitizeProductInternalForRuleCompliance(
  id: string,
  raw: Record<string, any>
): Record<string, any> {
  const out: Record<string, any> = {
    productId: id,
  };
  if (raw.purchase_price === null) {
    out.purchase_price = null;
  } else if (typeof raw.purchase_price === 'number' && Number.isFinite(raw.purchase_price) && raw.purchase_price >= 0) {
    out.purchase_price = raw.purchase_price;
  }
  if (typeof raw.warehouse_location === 'string') {
    out.warehouse_location = raw.warehouse_location.slice(0, 199);
  }
  if (raw.updated_at !== undefined) {
    out.updated_at = raw.updated_at;
  }
  return out;
}

function ensureAdminSignedIn(): void {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isAdminEmail(user.email)) {
    throw new Error(
      `Для експорту або імпорту повної бази увійдіть через Google-акаунт адміністратора (${formatAdminEmailsLabel()}).`
    );
  }
}

export function computeBackupCounts(payload: FirebaseBackupPayload): BackupSummaryCounts {
  const c = payload.collections;
  const chatMessages = (c.chats || []).reduce(
    (sum, chat) => sum + (Array.isArray(chat.messages) ? chat.messages.length : 0),
    0
  );
  const counts: BackupSummaryCounts = {
    products: c.products?.length || 0,
    product_internal: c.product_internal?.length || 0,
    orders: c.orders?.length || 0,
    reviews: c.reviews?.length || 0,
    blog: c.blog?.length || 0,
    user_profiles: c.user_profiles?.length || 0,
    settings: c.settings?.length || 0,
    content: c.content?.length || 0,
    chats: c.chats?.length || 0,
    chatMessages,
    totalDocuments: 0,
  };
  counts.totalDocuments =
    counts.products +
    counts.product_internal +
    counts.orders +
    counts.reviews +
    counts.blog +
    counts.user_profiles +
    counts.settings +
    counts.content +
    counts.chats +
    counts.chatMessages;
  return counts;
}

export async function exportFullFirestoreBackup(options: {
  preloadedProducts?: Array<Record<string, any>>;
  usePreloadedProducts?: boolean;
  onProgress?: (progress: BackupProgressState) => void;
}): Promise<{ payload: FirebaseBackupPayload; counts: BackupSummaryCounts; warnings: string[] }> {
  ensureAdminSignedIn();

  const warnings: string[] = [];
  const totalSteps = BACKUP_COLLECTION_META.length;
  let stepIdx = 0;

  const report = (
    key: BackupCollectionKey | 'chat_messages',
    label: string,
    processed: number,
    total: number
  ) => {
    options.onProgress?.({
      phase: 'reading',
      collectionKey: key,
      collectionLabel: label,
      processed,
      total,
      overallDone: stepIdx,
      overallTotal: totalSteps,
    });
  };

  const payload: FirebaseBackupPayload = {
    version: BACKUP_SCHEMA_VERSION,
    app: 'Autoplamb',
    exportedAt: new Date().toISOString(),
    sourceProjectId: firebaseConfig.projectId,
    sourceDatabaseId: firebaseConfig.firestoreDatabaseId || '(default)',
    collections: {
      products: [],
      product_internal: [],
      orders: [],
      reviews: [],
      blog: [],
      user_profiles: [],
      settings: [],
      content: [],
      chats: [],
    },
  };

  // 1. Products (reuse loaded catalog when available to save Firestore read quota)
  report('products', 'Товари каталогу', 0, 1);
  if (
    options.usePreloadedProducts !== false &&
    Array.isArray(options.preloadedProducts) &&
    options.preloadedProducts.length > 0
  ) {
    payload.collections.products = options.preloadedProducts
      .filter((p) => p && p.id !== undefined && p.id !== null)
      .map((p) => ({
        id: String(p.id),
        data: serializeValue(sanitizeProductForRuleCompliance(p)),
      }));
  } else {
    const snap = await getDocs(collection(db, 'products'));
    payload.collections.products = snap.docs.map((d) => ({
      id: d.id,
      data: serializeValue(sanitizeProductForRuleCompliance(d.data())),
    }));
  }
  stepIdx++;
  report('products', 'Товари каталогу', payload.collections.products.length, payload.collections.products.length);

  // 2. Remaining flat collections
  const flatCollections: Array<{ key: Exclude<BackupCollectionKey, 'products' | 'chats'>; label: string }> = [
    { key: 'product_internal', label: 'Закупівля та склад' },
    { key: 'orders', label: 'Замовлення' },
    { key: 'reviews', label: 'Відгуки' },
    { key: 'blog', label: 'Блог' },
    { key: 'user_profiles', label: 'Профілі клієнтів' },
    { key: 'settings', label: 'Налаштування' },
    { key: 'content', label: 'Контент сайту' },
  ];

  for (const col of flatCollections) {
    report(col.key, col.label, 0, 1);
    try {
      const snap = await getDocs(collection(db, col.key));
      payload.collections[col.key] = snap.docs.map((d) => ({
        id: d.id,
        data: serializeValue(d.data()),
      }));
    } catch (err: any) {
      warnings.push(`Колекцію «${col.label}» пропущено: ${err?.message || 'немає доступу'}`);
      payload.collections[col.key] = [];
    }
    stepIdx++;
    report(col.key, col.label, payload.collections[col.key].length, payload.collections[col.key].length);
  }

  // 3. Chats + nested messages
  report('chats', 'Чати підтримки', 0, 1);
  try {
    const chatsSnap = await getDocs(collection(db, 'chats'));
    const chatsList: SerializedChatEntry[] = [];
    for (let i = 0; i < chatsSnap.docs.length; i++) {
      const chatDoc = chatsSnap.docs[i];
      report('chat_messages', `Повідомлення чатів (${i + 1}/${chatsSnap.docs.length})`, i + 1, chatsSnap.docs.length);
      let messages: SerializedDocEntry[] = [];
      try {
        const msgSnap = await getDocs(collection(db, 'chats', chatDoc.id, 'messages'));
        messages = msgSnap.docs.map((m) => ({
          id: m.id,
          data: serializeValue(m.data()),
        }));
      } catch {
        // Ignore inaccessible subcollection
      }
      chatsList.push({
        id: chatDoc.id,
        data: serializeValue(chatDoc.data()),
        messages,
      });
    }
    payload.collections.chats = chatsList;
  } catch (err: any) {
    warnings.push(`Колекцію «Чати підтримки» пропущено: ${err?.message || 'немає доступу'}`);
    payload.collections.chats = [];
  }
  stepIdx++;
  report('chats', 'Чати підтримки', payload.collections.chats.length, payload.collections.chats.length);

  return {
    payload,
    counts: computeBackupCounts(payload),
    warnings,
  };
}

export function triggerBackupJsonDownload(payload: FirebaseBackupPayload): string {
  const dateStamp = new Date().toISOString().slice(0, 10);
  const fileName = `autoplamb-firebase-backup-${dateStamp}.json`;
  const jsonText = JSON.stringify(payload);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return fileName;
}

export async function parseBackupFile(file: File): Promise<ParsedBackupPreview> {
  const text = await file.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Файл не є коректним JSON-бекапом.');
  }

  if (!parsed || typeof parsed !== 'object' || !parsed.collections || typeof parsed.collections !== 'object') {
    throw new Error('Невірний формат файлу: відсутній блок collections.');
  }

  const normalizeEntries = (arr: unknown): SerializedDocEntry[] => {
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((item) => item && typeof item === 'object' && typeof (item as any).id === 'string' && (item as any).id.trim() && (item as any).data && typeof (item as any).data === 'object')
      .map((item: any) => ({
        id: String(item.id).trim(),
        data: item.data,
      }));
  };

  const normalizeChats = (arr: unknown): SerializedChatEntry[] => {
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((item) => item && typeof item === 'object' && typeof (item as any).id === 'string' && (item as any).id.trim() && (item as any).data && typeof (item as any).data === 'object')
      .map((item: any) => ({
        id: String(item.id).trim(),
        data: item.data,
        messages: normalizeEntries(item.messages),
      }));
  };

  const payload: FirebaseBackupPayload = {
    version: Number(parsed.version) || 1,
    app: 'Autoplamb',
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    sourceProjectId: typeof parsed.sourceProjectId === 'string' ? parsed.sourceProjectId : 'невідомий',
    sourceDatabaseId: typeof parsed.sourceDatabaseId === 'string' ? parsed.sourceDatabaseId : '(default)',
    collections: {
      products: normalizeEntries(parsed.collections.products),
      product_internal: normalizeEntries(parsed.collections.product_internal),
      orders: normalizeEntries(parsed.collections.orders),
      reviews: normalizeEntries(parsed.collections.reviews),
      blog: normalizeEntries(parsed.collections.blog),
      user_profiles: normalizeEntries(parsed.collections.user_profiles),
      settings: normalizeEntries(parsed.collections.settings),
      content: normalizeEntries(parsed.collections.content),
      chats: normalizeChats(parsed.collections.chats),
    },
  };

  const counts = computeBackupCounts(payload);
  if (counts.totalDocuments === 0) {
    throw new Error('У файлі бекапу не знайдено жодного документа для імпорту.');
  }

  return {
    payload,
    counts,
    fileName: file.name,
    fileSizeBytes: file.size,
  };
}

interface PendingWriteOp {
  pathSegments: string[];
  data: Record<string, any>;
  estimatedBytes: number;
}

async function commitOperationsInSafeBatches(
  ops: PendingWriteOp[],
  onChunkDone: (writtenInThisCollection: number) => void
): Promise<number> {
  if (ops.length === 0) return 0;

  const MAX_DOCS_PER_BATCH = 250;
  const MAX_BYTES_PER_BATCH = 3_200_000; // ~3.2 MB well below Firestore's 10 MiB batch cap

  let written = 0;
  let idx = 0;

  while (idx < ops.length) {
    const chunk: PendingWriteOp[] = [];
    let chunkBytes = 0;

    while (idx < ops.length && chunk.length < MAX_DOCS_PER_BATCH) {
      const next = ops[idx];
      if (chunk.length > 0 && chunkBytes + next.estimatedBytes > MAX_BYTES_PER_BATCH) {
        break;
      }
      chunk.push(next);
      chunkBytes += next.estimatedBytes;
      idx++;
    }

    const executeChunk = async () => {
      const batch = writeBatch(db);
      for (const op of chunk) {
        const ref = doc(db, ...(op.pathSegments as [string, ...string[]]));
        batch.set(ref, op.data, { merge: true });
      }
      await batch.commit();
    };

    try {
      await executeChunk();
    } catch (err: any) {
      const msg = String(err?.message || '').toLowerCase();
      if (msg.includes('permission') || msg.includes('resource-exhausted') || msg.includes('quota')) {
        throw err;
      }
      // Single retry for transient network hiccup
      await new Promise((r) => setTimeout(r, 900));
      await executeChunk();
    }

    written += chunk.length;
    onChunkDone(written);
  }

  return written;
}

export async function importFirestoreBackup(options: {
  payload: FirebaseBackupPayload;
  selectedCollections: BackupCollectionKey[];
  onProgress?: (progress: BackupProgressState) => void;
}): Promise<{ importedByCollection: Record<string, number>; totalImported: number }> {
  ensureAdminSignedIn();

  const selectedSet = new Set(options.selectedCollections);
  const c = options.payload.collections;

  // Compute total docs to write for accurate overall progress
  let overallTotal = 0;
  for (const meta of BACKUP_COLLECTION_META) {
    if (!selectedSet.has(meta.key)) continue;
    if (meta.key === 'chats') {
      overallTotal += c.chats.length;
      for (const chat of c.chats) {
        overallTotal += chat.messages?.length || 0;
      }
    } else {
      overallTotal += (c[meta.key] as SerializedDocEntry[]).length;
    }
  }

  if (overallTotal === 0) {
    throw new Error('Оберіть хоча б одну непорожню колекцію для імпорту.');
  }

  let overallDone = 0;
  const importedByCollection: Record<string, number> = {};

  for (const meta of BACKUP_COLLECTION_META) {
    if (!selectedSet.has(meta.key)) continue;

    if (meta.key === 'chats') {
      const chatOps: PendingWriteOp[] = [];
      for (const chat of c.chats) {
        const restored = deserializeValue(chat.data);
        chatOps.push({
          pathSegments: ['chats', chat.id],
          data: restored,
          estimatedBytes: JSON.stringify(chat.data).length + 256,
        });
        for (const msg of chat.messages || []) {
          const restoredMsg = deserializeValue(msg.data);
          chatOps.push({
            pathSegments: ['chats', chat.id, 'messages', msg.id],
            data: restoredMsg,
            estimatedBytes: JSON.stringify(msg.data).length + 256,
          });
        }
      }

      const startDone = overallDone;
      const written = await commitOperationsInSafeBatches(chatOps, (count) => {
        overallDone = startDone + count;
        options.onProgress?.({
          phase: 'writing',
          collectionKey: 'chats',
          collectionLabel: meta.label,
          processed: count,
          total: chatOps.length,
          overallDone,
          overallTotal,
        });
      });
      importedByCollection.chats = written;
      continue;
    }

    const entries = c[meta.key] as SerializedDocEntry[];
    const ops: PendingWriteOp[] = entries
      .filter((entry) => entry.id && entry.id.length <= 128)
      .map((entry) => {
        let restored = deserializeValue(entry.data);
        if (meta.key === 'products') {
          restored = sanitizeProductForRuleCompliance(restored);
        } else if (meta.key === 'product_internal') {
          restored = sanitizeProductInternalForRuleCompliance(entry.id, restored);
        }
        return {
          pathSegments: [meta.key, entry.id],
          data: restored,
          estimatedBytes: JSON.stringify(entry.data).length + 256,
        };
      });

    const startDone = overallDone;
    const written = await commitOperationsInSafeBatches(ops, (count) => {
      overallDone = startDone + count;
      options.onProgress?.({
        phase: 'writing',
        collectionKey: meta.key,
        collectionLabel: meta.label,
        processed: count,
        total: ops.length,
        overallDone,
        overallTotal,
      });
    });
    importedByCollection[meta.key] = written;
  }

  await invalidateProductsCache();
  return { importedByCollection, totalImported: overallDone };
}

export interface LegacyCacheInspection {
  found: boolean;
  count: number;
  updatedAt: number | null;
  sourceKey: string | null;
  items: Array<Record<string, any>>;
}

/**
 * Inspects the browser's IndexedDB catalog cache for products saved from the previous
 * Firebase database (e.g. key `products_v1`) so they can be transferred instantly into
 * the new Firebase project even when the old project's daily read quota is exhausted.
 */
export async function inspectLegacyBrowserCache(): Promise<LegacyCacheInspection> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return { found: false, count: 0, updatedAt: null, sourceKey: null, items: [] };
  }

  const activeKey = `products_v1_${firebaseConfig.projectId}`;

  return new Promise((resolve) => {
    try {
      const openReq = indexedDB.open('autoplumb_firestore_cache', 1);
      openReq.onerror = () => resolve({ found: false, count: 0, updatedAt: null, sourceKey: null, items: [] });
      openReq.onupgradeneeded = () => {
        const database = openReq.result;
        if (!database.objectStoreNames.contains('catalog')) {
          database.createObjectStore('catalog');
        }
      };
      openReq.onsuccess = () => {
        const database = openReq.result;
        try {
          if (!database.objectStoreNames.contains('catalog')) {
            database.close();
            resolve({ found: false, count: 0, updatedAt: null, sourceKey: null, items: [] });
            return;
          }
          const tx = database.transaction('catalog', 'readonly');
          const store = tx.objectStore('catalog');
          const keysReq = store.getAllKeys();
          keysReq.onerror = () => {
            database.close();
            resolve({ found: false, count: 0, updatedAt: null, sourceKey: null, items: [] });
          };
          keysReq.onsuccess = () => {
            const keys = (keysReq.result || []).map((k) => String(k));
            const candidateKeys = keys.filter((k) => k !== activeKey && k.startsWith('products_'));
            if (candidateKeys.length === 0) {
              database.close();
              resolve({ found: false, count: 0, updatedAt: null, sourceKey: null, items: [] });
              return;
            }

            let best: LegacyCacheInspection = {
              found: false,
              count: 0,
              updatedAt: null,
              sourceKey: null,
              items: [],
            };
            let pending = candidateKeys.length;

            for (const key of candidateKeys) {
              const getReq = store.get(key);
              getReq.onsuccess = () => {
                const record = getReq.result;
                const arr = Array.isArray(record?.items) ? record.items : [];
                if (arr.length > best.count) {
                  best = {
                    found: true,
                    count: arr.length,
                    updatedAt: typeof record?.updatedAt === 'number' ? record.updatedAt : null,
                    sourceKey: key,
                    items: arr,
                  };
                }
                pending--;
                if (pending === 0) {
                  database.close();
                  resolve(best);
                }
              };
              getReq.onerror = () => {
                pending--;
                if (pending === 0) {
                  database.close();
                  resolve(best);
                }
              };
            }
          };
        } catch {
          database.close();
          resolve({ found: false, count: 0, updatedAt: null, sourceKey: null, items: [] });
        }
      };
    } catch {
      resolve({ found: false, count: 0, updatedAt: null, sourceKey: null, items: [] });
    }
  });
}

export function downloadLegacyCacheAsJson(items: Array<Record<string, any>>): string {
  const payload: FirebaseBackupPayload = {
    version: BACKUP_SCHEMA_VERSION,
    app: 'Autoplamb',
    exportedAt: new Date().toISOString(),
    sourceProjectId: legacyFirebaseConfig.projectId || 'legacy-cache',
    sourceDatabaseId: legacyFirebaseConfig.firestoreDatabaseId || '(default)',
    collections: {
      products: items
        .filter((p) => p && p.id !== undefined && p.id !== null)
        .map((p) => ({
          id: String(p.id),
          data: serializeValue(sanitizeProductForRuleCompliance(p)),
        })),
      product_internal: [],
      orders: [],
      reviews: [],
      blog: [],
      user_profiles: [],
      settings: [],
      content: [],
      chats: [],
    },
  };
  return triggerBackupJsonDownload(payload);
}

export async function migrateLegacyCacheProductsToActiveDb(
  items: Array<Record<string, any>>,
  onProgress?: (progress: BackupProgressState) => void
): Promise<{ totalImported: number }> {
  ensureAdminSignedIn();

  const validItems = items.filter((p) => p && p.id !== undefined && p.id !== null);
  if (validItems.length === 0) {
    throw new Error('У локальному кеші немає товарів для перенесення.');
  }

  const ops: PendingWriteOp[] = validItems.map((raw) => {
    const id = String(raw.id).trim().slice(0, 128);
    const cleaned = sanitizeProductForRuleCompliance(deserializeValue(raw));
    return {
      pathSegments: ['products', id],
      data: cleaned,
      estimatedBytes: JSON.stringify(cleaned).length + 256,
    };
  });

  const written = await commitOperationsInSafeBatches(ops, (count) => {
    onProgress?.({
      phase: 'writing',
      collectionKey: 'products',
      collectionLabel: 'Товари каталогу (з кешу старої бази)',
      processed: count,
      total: ops.length,
      overallDone: count,
      overallTotal: ops.length,
    });
  });

  await invalidateProductsCache();
  return { totalImported: written };
}

/**
 * Connects read-only to the previous Firebase database (firebase-applet-config.json)
 * and copies public collections (products, blog, reviews, settings, content) straight
 * into the active new Firebase project in one click.
 */
export async function migrateDirectlyFromLegacyCloudDb(
  onProgress?: (progress: BackupProgressState) => void
): Promise<{ importedByCollection: Record<string, number>; totalImported: number }> {
  ensureAdminSignedIn();

  if (legacyFirebaseConfig.projectId === firebaseConfig.projectId) {
    throw new Error('Активний проєкт збігається зі старим проєктом.');
  }

  const legacyAppName = 'legacy-migration-source';
  const existing = getApps().find((a) => a.name === legacyAppName);
  const legacyApp = existing || initializeApp(legacyFirebaseConfig, legacyAppName);
  const legacyDb =
    legacyFirebaseConfig.firestoreDatabaseId && legacyFirebaseConfig.firestoreDatabaseId !== '(default)'
      ? getFirestore(legacyApp, legacyFirebaseConfig.firestoreDatabaseId)
      : getFirestore(legacyApp);

  const publicCollections: Array<{ key: 'products' | 'blog' | 'reviews' | 'settings' | 'content'; label: string }> = [
    { key: 'products', label: 'Товари каталогу' },
    { key: 'blog', label: 'Блог' },
    { key: 'reviews', label: 'Відгуки' },
    { key: 'settings', label: 'Налаштування' },
    { key: 'content', label: 'Контент сайту' },
  ];

  const collected: Record<string, SerializedDocEntry[]> = {};
  let totalToWrite = 0;

  for (let i = 0; i < publicCollections.length; i++) {
    const col = publicCollections[i];
    onProgress?.({
      phase: 'reading',
      collectionKey: col.key,
      collectionLabel: `${col.label} (зі старої бази)`,
      processed: 0,
      total: 1,
      overallDone: i,
      overallTotal: publicCollections.length,
    });

    try {
      const snap = await getDocs(collection(legacyDb, col.key));
      collected[col.key] = snap.docs.map((d) => ({
        id: d.id,
        data: serializeValue(col.key === 'products' ? sanitizeProductForRuleCompliance(d.data()) : d.data()),
      }));
      totalToWrite += collected[col.key].length;
    } catch (err: any) {
      const msg = String(err?.message || '').toLowerCase();
      if (msg.includes('resource-exhausted') || msg.includes('quota')) {
        throw new Error(
          'У старої бази Firebase зараз вичерпано денний безкоштовний ліміт читання (оновлюється о 10:00 за Києвом). Скористайтеся кнопкою перенесення з кешу браузера вище або повторіть цей прямий перенос після 10:00.'
        );
      }
      collected[col.key] = [];
    }
  }

  if (totalToWrite === 0) {
    throw new Error('У старій хмарній базі не знайдено документів для перенесення.');
  }

  const importedByCollection: Record<string, number> = {};
  let overallDone = 0;

  for (const col of publicCollections) {
    const entries = collected[col.key] || [];
    if (entries.length === 0) continue;

    const ops: PendingWriteOp[] = entries
      .filter((entry) => entry.id && entry.id.length <= 128)
      .map((entry) => {
        let restored = deserializeValue(entry.data);
        if (col.key === 'products') {
          restored = sanitizeProductForRuleCompliance(restored);
        }
        return {
          pathSegments: [col.key, entry.id],
          data: restored,
          estimatedBytes: JSON.stringify(entry.data).length + 256,
        };
      });

    const startDone = overallDone;
    const written = await commitOperationsInSafeBatches(ops, (count) => {
      overallDone = startDone + count;
      onProgress?.({
        phase: 'writing',
        collectionKey: col.key,
        collectionLabel: col.label,
        processed: count,
        total: ops.length,
        overallDone,
        overallTotal: totalToWrite,
      });
    });
    importedByCollection[col.key] = written;
  }

  await invalidateProductsCache();
  return { importedByCollection, totalImported: overallDone };
}

