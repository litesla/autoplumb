import { auth, googleProvider } from '../lib/firebase';
import { 
  signInWithPopup, 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword, 
  signOut as firebaseSignOut 
} from 'firebase/auth';
import { supabase } from '../lib/supabaseClient';
import { getTelegramUser, isRunningInTelegram } from '../lib/telegram';
import { TelegramUser } from '../types/telegram';
import { ADMIN_EMAILS as SHARED_ADMIN_EMAILS } from '../config/adminConfig';

export interface AppUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  phoneNumber?: string | null;
  emailVerified?: boolean;
  role?: 'admin' | 'customer';
  telegramId?: number;
  telegramUsername?: string;
  authProvider?: 'email' | 'google' | 'telegram';
}

interface StoredUserAccount {
  uid: string;
  email: string;
  passwordHash: string;
  displayName: string;
  role: 'admin' | 'customer';
  createdAt: string;
  photoURL?: string;
  phoneNumber?: string;
}

const CURRENT_USER_STORAGE_KEY = 'autoplumb_current_user';
const USERS_REGISTRY_STORAGE_KEY = 'autoplumb_registered_accounts';
export const ADMIN_EMAILS = SHARED_ADMIN_EMAILS;

// One-way salted SHA-256 hash for resilient local customer accounts (never stores reversible password bytes)
async function hashPasswordSecure(password: string, salt: string): Promise<string> {
  const input = `${salt}::${password}`;
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const data = new TextEncoder().encode(input);
      const digest = await crypto.subtle.digest('SHA-256', data);
      const hex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      return `sha256$${salt}$${hex}`;
    }
  } catch {
    // Fallback below if WebCrypto is unavailable
  }
  let h1 = 0xdeadbeef ^ salt.length;
  let h2 = 0x41c6ce57 ^ password.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `fnv$${salt}$${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}`;
}

async function verifyPasswordHash(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash) return false;
  if (storedHash.startsWith('sha256$') || storedHash.startsWith('fnv$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return false;
    const computed = await hashPasswordSecure(password, parts[1]);
    return computed === storedHash;
  }
  return false;
}

function generateSalt(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

const memoryStore = new Map<string, string>();

function safeGetItem(key: string): string | null {
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      return window.localStorage.getItem(key);
    } catch {}
  }
  return memoryStore.get(key) || null;
}

function safeSetItem(key: string, val: string): void {
  memoryStore.set(key, val);
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      window.localStorage.setItem(key, val);
    } catch {}
  }
}

function safeRemoveItem(key: string): void {
  memoryStore.delete(key);
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      window.localStorage.removeItem(key);
    } catch {}
  }
}

function getStoredAccounts(): StoredUserAccount[] {
  try {
    const raw = safeGetItem(USERS_REGISTRY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}

  return [];
}

function saveStoredAccounts(accounts: StoredUserAccount[]): void {
  safeSetItem(USERS_REGISTRY_STORAGE_KEY, JSON.stringify(accounts));
}

export const authService = {
  getCurrentUser(): AppUser | null {
    // 1. Check active session (never trust stored local role === 'admin' without verified Firebase user)
    try {
      const raw = safeGetItem(CURRENT_USER_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.uid && parsed.email && parsed.authProvider !== 'demo') {
          const fb = auth.currentUser;
          const isVerifiedAdmin = Boolean(
            fb &&
            fb.uid === parsed.uid &&
            fb.emailVerified &&
            ADMIN_EMAILS.includes((fb.email || '').toLowerCase())
          );
          return {
            ...(parsed as AppUser),
            role: isVerifiedAdmin ? 'admin' : 'customer',
          };
        }
        safeRemoveItem(CURRENT_USER_STORAGE_KEY);
      }
    } catch {}

    // 2. Check Firebase Auth current user if available
    if (auth.currentUser) {
      const fb = auth.currentUser;
      const isAdmin = Boolean(
        fb.emailVerified && ADMIN_EMAILS.includes(fb.email?.toLowerCase() || '')
      );
      return {
        uid: fb.uid,
        email: fb.email,
        displayName: fb.displayName || fb.email?.split('@')[0] || 'Користувач',
        photoURL: fb.photoURL,
        phoneNumber: fb.phoneNumber,
        emailVerified: fb.emailVerified,
        role: isAdmin ? 'admin' : 'customer'
      };
    }

    return null;
  },

  setCurrentUser(user: AppUser | null): void {
    if (user) {
      safeSetItem(CURRENT_USER_STORAGE_KEY, JSON.stringify(user));
    } else {
      safeRemoveItem(CURRENT_USER_STORAGE_KEY);
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('autoplumb_auth_changed', { detail: user }));
    }
  },

  async register(email: string, password: string, fullName?: string): Promise<AppUser> {
    const cleanEmail = email.trim().toLowerCase();
    const cleanPassword = password.trim();

    if (!cleanEmail || !cleanEmail.includes('@') || !cleanEmail.includes('.')) {
      throw new Error('Будь ласка, введіть коректну адресу електронної пошти.');
    }

    if (cleanPassword.length < 6) {
      throw new Error('Пароль має містити щонайменше 6 символів.');
    }

    const displayName = fullName?.trim() || cleanEmail.split('@')[0];

    // 1. Try Firebase Auth (if project has enabled providers)
    try {
      const res = await createUserWithEmailAndPassword(auth, cleanEmail, cleanPassword);
      if (res && res.user) {
        const isVerifiedAdmin = Boolean(
          res.user.emailVerified && ADMIN_EMAILS.includes(cleanEmail)
        );
        const appUser: AppUser = {
          uid: res.user.uid,
          email: res.user.email,
          displayName: displayName,
          photoURL: res.user.photoURL,
          emailVerified: res.user.emailVerified,
          role: isVerifiedAdmin ? 'admin' : 'customer'
        };

        // Sync profile into DB
        await this.syncProfile(appUser, fullName);
        this.setCurrentUser(appUser);
        return appUser;
      }
    } catch (fbErr: any) {
      console.warn('Firebase register notice, activating local resilient auth:', fbErr?.code || fbErr?.message);
      // Fall through to resilient local account registration
    }

    // 2. Resilient account storage (strictly customer role, never admin)
    const accounts = getStoredAccounts();
    const existing = accounts.find(a => a.email.toLowerCase() === cleanEmail);
    if (existing) {
      throw new Error('Користувач з такою поштою вже зареєстрований. Будь ласка, перейдіть на вкладку «Вхід».');
    }

    const newUid = 'usr_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const passwordHash = await hashPasswordSecure(cleanPassword, generateSalt());
    const newAccount: StoredUserAccount = {
      uid: newUid,
      email: cleanEmail,
      passwordHash,
      displayName,
      role: 'customer',
      createdAt: new Date().toISOString()
    };

    accounts.push(newAccount);
    saveStoredAccounts(accounts);

    const appUser: AppUser = {
      uid: newUid,
      email: cleanEmail,
      displayName,
      photoURL: null,
      emailVerified: false,
      role: 'customer'
    };

    // Save profile to Supabase / local DB
    await this.syncProfile(appUser, fullName);
    this.setCurrentUser(appUser);
    return appUser;
  },

  async login(email: string, password: string): Promise<AppUser> {
    const cleanEmail = email.trim().toLowerCase();
    const cleanPassword = password.trim();

    if (!cleanEmail) {
      throw new Error('Введіть адресу електронної пошти.');
    }
    if (!cleanPassword) {
      throw new Error('Введіть пароль.');
    }

    // 1. Try Firebase Auth
    try {
      const res = await signInWithEmailAndPassword(auth, cleanEmail, cleanPassword);
      if (res && res.user) {
        const isVerifiedAdmin = Boolean(
          res.user.emailVerified && ADMIN_EMAILS.includes(cleanEmail)
        );
        const appUser: AppUser = {
          uid: res.user.uid,
          email: res.user.email,
          displayName: res.user.displayName || cleanEmail.split('@')[0],
          photoURL: res.user.photoURL,
          emailVerified: res.user.emailVerified,
          role: isVerifiedAdmin ? 'admin' : 'customer'
        };
        await this.syncProfile(appUser);
        this.setCurrentUser(appUser);
        return appUser;
      }
    } catch (fbErr: any) {
      console.warn('Firebase login notice, activating local resilient login:', fbErr?.code || fbErr?.message);
    }

    // 2. Resilient local accounts check (strictly customer role, never admin)
    const accounts = getStoredAccounts();
    const found = accounts.find(a => a.email.toLowerCase() === cleanEmail);

    if (found) {
      const isValid = await verifyPasswordHash(cleanPassword, found.passwordHash);
      if (!isValid) {
        throw new Error('Невірний пароль. Будь ласка, перевірте правильність написання паролю.');
      }

      const appUser: AppUser = {
        uid: found.uid,
        email: found.email,
        displayName: found.displayName,
        photoURL: found.photoURL || null,
        phoneNumber: found.phoneNumber || null,
        emailVerified: false,
        role: 'customer'
      };
      await this.syncProfile(appUser);
      this.setCurrentUser(appUser);
      return appUser;
    }

    // 3. Account not found
    throw new Error('Акаунт з такою поштою ще не створено. Натисніть «Реєстрація» вгорі форми, щоб створити новий обліковий запис.');
  },

  async loginWithGoogle(_hintEmail?: string, _hintName?: string): Promise<AppUser> {
    const res = await signInWithPopup(auth, googleProvider);
    if (!res || !res.user) {
      throw new Error('Не вдалося отримати дані Google-акаунту.');
    }
    const cleanEmail = (res.user.email || '').toLowerCase();
    const isAdmin = Boolean(res.user.emailVerified && ADMIN_EMAILS.includes(cleanEmail));
    const appUser: AppUser = {
      uid: res.user.uid,
      email: res.user.email,
      displayName: res.user.displayName || res.user.email?.split('@')[0] || 'Google Користувач',
      photoURL: res.user.photoURL,
      emailVerified: res.user.emailVerified,
      role: isAdmin ? 'admin' : 'customer',
      authProvider: 'google'
    };
    await this.syncProfile(appUser);
    this.setCurrentUser(appUser);
    return appUser;
  },

  async loginWithTelegram(customTgUser?: Partial<TelegramUser>, options?: { unverifiedWeb?: boolean }): Promise<AppUser> {
    const detected = getTelegramUser();
    const effective: Partial<TelegramUser> = customTgUser || detected || {};

    const id = effective.id || Math.floor(100000000 + Math.random() * 900000000);
    const username = (effective.username || '').replace(/^@/, '').trim();
    const firstName = effective.first_name || 'Користувач';
    const lastName = effective.last_name || '';
    const fullName = [firstName, lastName].filter(Boolean).join(' ') || (username ? `@${username}` : 'Користувач Telegram');
    const photo = effective.photo_url || null;

    const cleanUsername = username.toLowerCase();
    // Separate unverified web username sessions from real Telegram Mini App numeric IDs
    const uid = options?.unverifiedWeb ? `tg_web_${id}` : `tg_${id}`;
    const email = username ? `${cleanUsername}@t.me` : `tg_${id}@telegram.user`;

    const appUser: AppUser = {
      uid,
      email,
      displayName: fullName,
      photoURL: photo,
      emailVerified: !options?.unverifiedWeb,
      role: 'customer',
      telegramId: options?.unverifiedWeb ? undefined : id,
      telegramUsername: username || undefined,
      authProvider: 'telegram'
    };

    await this.syncProfile(appUser, fullName);
    this.setCurrentUser(appUser);
    return appUser;
  },

  async loginWithTelegramUsername(username: string, displayName?: string): Promise<AppUser> {
    const clean = username.replace(/^@/, '').trim();
    if (!clean) {
      throw new Error('Введіть Telegram username або номер');
    }

    // Random per-browser guest session ID so entering someone else's @username cannot hijack their profile
    const randomGuestId = Math.floor(100000000 + Math.random() * 900000000);

    return this.loginWithTelegram(
      {
        id: randomGuestId,
        username: clean,
        first_name: displayName?.trim() || clean
      },
      { unverifiedWeb: true }
    );
  },

  async logout(): Promise<void> {
    try {
      await firebaseSignOut(auth);
    } catch {}
    this.setCurrentUser(null);
  },

  async syncProfile(user: AppUser, fullName?: string): Promise<void> {
    try {
      await supabase.from('user_profiles').upsert({
        id: user.uid,
        full_name: fullName || user.displayName || user.email?.split('@')[0] || '',
        email: user.email,
        phone: user.phoneNumber || '',
        role: user.role || 'customer',
        telegram_id: user.telegramId || null,
        telegram_username: user.telegramUsername || null,
        auth_provider: user.authProvider || 'email',
        updated_at: new Date().toISOString()
      });
    } catch (e) {
      console.warn('Profile sync note:', e);
    }
  }
};
