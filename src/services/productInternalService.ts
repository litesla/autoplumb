import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { isAdminEmail } from '../config/adminConfig';

export interface ProductInternalData {
  purchase_price: number | null;
  warehouse_location: string;
}

export function isAdminFirestoreUser(): boolean {
  return isAdminEmail(auth.currentUser?.email);
}

export function sanitizePurchasePrice(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : null;
  }
  const cleaned = String(value).replace(/[₴$€\s]/g, '').replace(',', '.').replace(/[^0-9.]/g, '');
  if (!cleaned) return null;
  const parsed = parseFloat(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : null;
}

export function sanitizeWarehouseLocation(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim().slice(0, 195);
}

export async function loadAllProductInternals(): Promise<Record<string, ProductInternalData>> {
  if (!isAdminFirestoreUser()) return {};
  try {
    const snap = await getDocs(collection(db, 'product_internal'));
    const map: Record<string, ProductInternalData> = {};
    snap.forEach((docSnap) => {
      const d = docSnap.data() || {};
      map[docSnap.id] = {
        purchase_price: sanitizePurchasePrice(d.purchase_price),
        warehouse_location: sanitizeWarehouseLocation(d.warehouse_location),
      };
    });
    return map;
  } catch (err) {
    console.warn('Could not load admin-only product_internal collection:', err);
    return {};
  }
}

export async function saveProductInternal(
  productId: string | number,
  data: { purchase_price?: unknown; warehouse_location?: unknown }
): Promise<ProductInternalData | null> {
  if (!isAdminFirestoreUser()) return null;
  const id = String(productId || '').trim();
  if (!id) return null;

  const purchase_price = sanitizePurchasePrice(data.purchase_price);
  const warehouse_location = sanitizeWarehouseLocation(data.warehouse_location);
  const ref = doc(db, 'product_internal', id);

  if (purchase_price === null && !warehouse_location) {
    try {
      await deleteDoc(ref);
    } catch {}
    return { purchase_price: null, warehouse_location: '' };
  }

  await setDoc(
    ref,
    {
      productId: id,
      purchase_price,
      warehouse_location,
      updated_at: serverTimestamp(),
    },
    { merge: true }
  );

  return { purchase_price, warehouse_location };
}

export async function saveProductInternalsBatch(
  entries: Array<{ productId: string; purchase_price?: unknown; warehouse_location?: unknown }>
): Promise<number> {
  if (!isAdminFirestoreUser() || entries.length === 0) return 0;

  const valid = entries
    .map((e) => ({
      productId: String(e.productId || '').trim(),
      purchase_price: sanitizePurchasePrice(e.purchase_price),
      warehouse_location: sanitizeWarehouseLocation(e.warehouse_location),
    }))
    .filter((e) => e.productId && (e.purchase_price !== null || e.warehouse_location.length > 0));

  if (valid.length === 0) return 0;

  const CHUNK = 400;
  let saved = 0;
  for (let i = 0; i < valid.length; i += CHUNK) {
    const slice = valid.slice(i, i + CHUNK);
    const batch = writeBatch(db);
    for (const item of slice) {
      batch.set(
        doc(db, 'product_internal', item.productId),
        {
          productId: item.productId,
          purchase_price: item.purchase_price,
          warehouse_location: item.warehouse_location,
          updated_at: serverTimestamp(),
        },
        { merge: true }
      );
    }
    await batch.commit();
    saved += slice.length;
  }

  return saved;
}

export async function deleteProductInternalsBatch(ids: Array<string | number>): Promise<void> {
  if (!isAdminFirestoreUser() || ids.length === 0) return;
  const cleanIds = ids.map((id) => String(id || '').trim()).filter(Boolean);
  const CHUNK = 400;
  for (let i = 0; i < cleanIds.length; i += CHUNK) {
    const batch = writeBatch(db);
    cleanIds.slice(i, i + CHUNK).forEach((id) => {
      batch.delete(doc(db, 'product_internal', id));
    });
    await batch.commit();
  }
}

export async function wipeAllProductInternals(): Promise<number> {
  if (!isAdminFirestoreUser()) return 0;
  const snap = await getDocs(collection(db, 'product_internal'));
  const ids = snap.docs.map((d) => d.id);
  if (ids.length === 0) return 0;
  await deleteProductInternalsBatch(ids);
  return ids.length;
}
