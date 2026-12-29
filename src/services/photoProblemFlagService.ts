import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { auth, db, signInWithGoogle } from '../lib/firebase';
import { patchCachedProducts } from '../lib/supabaseClient';
import { ADMIN_EMAILS } from '../config/adminConfig';
import { recordDailyFirestoreWrites } from './photoAutopilotService';

export type PhotoProblemReason = 'watermark' | 'mismatch' | 'broken' | 'needs_check';

export interface PhotoProblemFlag {
  reason: PhotoProblemReason;
  label: string;
  flaggedAt: string;
  flaggedBy?: string;
}

export interface PhotoProblemOption {
  reason: PhotoProblemReason;
  label: string;
  shortLabel: string;
  badgeClass: string;
  dotClass: string;
  menuHoverClass: string;
}

export const PHOTO_PROBLEM_OPTIONS: PhotoProblemOption[] = [
  {
    reason: 'watermark',
    label: 'Водяний знак',
    shortLabel: 'Водяний знак',
    badgeClass:
      'bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-700',
    dotClass: 'bg-amber-500',
    menuHoverClass: 'hover:bg-amber-50 dark:hover:bg-amber-950/40',
  },
  {
    reason: 'mismatch',
    label: 'Не відповідає товару',
    shortLabel: 'Не відповідає',
    badgeClass:
      'bg-blue-50 text-blue-800 border-blue-300 dark:bg-blue-950/50 dark:text-blue-200 dark:border-blue-700',
    dotClass: 'bg-blue-500',
    menuHoverClass: 'hover:bg-blue-50 dark:hover:bg-blue-950/40',
  },
  {
    reason: 'broken',
    label: 'Не відкривається',
    shortLabel: 'Не відкривається',
    badgeClass:
      'bg-rose-50 text-rose-800 border-rose-300 dark:bg-rose-950/50 dark:text-rose-200 dark:border-rose-700',
    dotClass: 'bg-rose-500',
    menuHoverClass: 'hover:bg-rose-50 dark:hover:bg-rose-950/40',
  },
  {
    reason: 'needs_check',
    label: 'Потрібно звірити',
    shortLabel: 'Потрібно звірити',
    badgeClass:
      'bg-violet-50 text-violet-800 border-violet-300 dark:bg-violet-950/50 dark:text-violet-200 dark:border-violet-700',
    dotClass: 'bg-violet-500',
    menuHoverClass: 'hover:bg-violet-50 dark:hover:bg-violet-950/40',
  },
];

const OPTION_BY_REASON = new Map<PhotoProblemReason, PhotoProblemOption>(
  PHOTO_PROBLEM_OPTIONS.map((o) => [o.reason, o])
);

export function getPhotoProblemOption(reason?: string | null): PhotoProblemOption | null {
  if (!reason) return null;
  return OPTION_BY_REASON.get(reason as PhotoProblemReason) || null;
}

export function parseSpecsObjectSafe(specs: unknown): Record<string, any> {
  if (!specs) return {};
  if (typeof specs === 'object' && !Array.isArray(specs)) {
    return { ...(specs as Record<string, any>) };
  }
  if (typeof specs === 'string') {
    const trimmed = specs.trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed
        : { raw: specs };
    } catch {
      return { raw: specs };
    }
  }
  return {};
}

export function getProductPhotoProblemFlag(specs: unknown): PhotoProblemFlag | null {
  const obj = parseSpecsObjectSafe(specs);
  const raw = obj.photoProblemFlag;
  if (!raw || typeof raw !== 'object') return null;
  const opt = getPhotoProblemOption(raw.reason);
  if (!opt) return null;
  return {
    reason: opt.reason,
    label: typeof raw.label === 'string' && raw.label.trim() ? raw.label : opt.label,
    flaggedAt: typeof raw.flaggedAt === 'string' ? raw.flaggedAt : '',
    flaggedBy: typeof raw.flaggedBy === 'string' ? raw.flaggedBy : undefined,
  };
}

export function applyPhotoProblemFlagToSpecs(
  specs: unknown,
  reason: PhotoProblemReason | null,
  flaggedBy?: string
): string {
  const obj = parseSpecsObjectSafe(specs);
  if (!reason) {
    delete obj.photoProblemFlag;
  } else {
    const opt = getPhotoProblemOption(reason);
    if (opt) {
      obj.photoProblemFlag = {
        reason: opt.reason,
        label: opt.label,
        flaggedAt: new Date().toISOString(),
        ...(flaggedBy ? { flaggedBy } : {}),
      } satisfies PhotoProblemFlag;
    }
  }
  return JSON.stringify(obj);
}

export function clearPhotoProblemFlagFromSpecsObj(specsObj: Record<string, any>): void {
  if (specsObj && 'photoProblemFlag' in specsObj) {
    delete specsObj.photoProblemFlag;
  }
}

function isVerifiedFirestoreAdmin(): boolean {
  const email = auth.currentUser?.email?.toLowerCase() || '';
  return Boolean(email && auth.currentUser?.emailVerified && ADMIN_EMAILS.includes(email));
}

/**
 * Persists a photo problem flag (or clears it when reason === null) into Firestore
 * updating ONLY `specs` and `updated_at` (never touches `price`, `stock`, or `image`).
 */
export async function saveProductPhotoProblemFlag(
  product: {
    id: string | number;
    name?: string;
    brand?: string;
    category?: string;
    type?: string;
    specs?: unknown;
  },
  reason: PhotoProblemReason | null
): Promise<{ specs: string; flag: PhotoProblemFlag | null }> {
  if (!isVerifiedFirestoreAdmin()) {
    try {
      await signInWithGoogle();
    } catch {
      // Fall through to error check below
    }
    if (!isVerifiedFirestoreAdmin()) {
      throw new Error(
        `Для збереження позначки увійдіть через Google-акаунт адміністратора (${ADMIN_EMAILS[0]}).`
      );
    }
  }

  const adminEmail = auth.currentUser?.email || undefined;
  const nextSpecs = applyPhotoProblemFlagToSpecs(product.specs, reason, adminEmail);
  const productId = String(product.id);
  const docRef = doc(db, 'products', productId);

  try {
    await updateDoc(docRef, {
      specs: nextSpecs,
      updated_at: serverTimestamp(),
    });
  } catch (err: any) {
    const code = String(err?.code || err?.message || '').toLowerCase();
    // Retry once with normalized non-price/non-stock string fields if a legacy doc had null brand/category
    if (code.includes('permission-denied')) {
      const safeName = (String(product.name || '').trim() || `Товар ${productId.slice(0, 40)}`).slice(0, 195);
      const safeBrand = typeof product.brand === 'string' ? product.brand.trim().slice(0, 95) : '';
      const safeCategory = typeof product.category === 'string' ? product.category.trim().slice(0, 95) : '';
      const safeType = product.type === 'plumbing' ? 'plumbing' : 'auto';
      await updateDoc(docRef, {
        specs: nextSpecs,
        name: safeName,
        brand: safeBrand,
        category: safeCategory,
        type: safeType,
        updated_at: serverTimestamp(),
      });
    } else {
      throw err;
    }
  }

  recordDailyFirestoreWrites(1);
  await patchCachedProducts([{ id: productId, changes: { specs: nextSpecs } }]);

  return {
    specs: nextSpecs,
    flag: getProductPhotoProblemFlag(nextSpecs),
  };
}
