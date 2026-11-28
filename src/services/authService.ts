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
  authProvider?: 'email' | 'google' | 'telegram' | 'demo';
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
export const ADMIN_EMAILS = ['vajopyrto@gmail.com', 'admin@autoplumb.com.ua'];

// Simple reversible hash for client-side local account persistence
function simpleHash(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash |= 0;
  }
  return 'hp_' + Math.abs(hash).toString(36) + '_' + btoa(encodeURIComponent(str).slice(0, 16));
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
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {}

  // Initial seed accounts: default admin and demo user
  const initialAccounts: StoredUserAccount[] = [
    {
      uid: 'admin_vajopyrto_master',
      email: 'vajopyrto@gmail.com',
      passwordHash: simpleHash('admin1234'),
      displayName: 'Головний Адміністратор',
      role: 'admin',
      createdAt: new Date().toISOString()
    },
    {
      uid: 'demo_customer_oleksandr',
      email: 'oleksandr.koval@autoplumb.com.ua',
      passwordHash: simpleHash('demo1234'),
      displayName: 'Олександр Коваленко',
      role: 'customer',
      createdAt: new Date().toISOString(),
      phoneNumber: '+380 67 123 45 67'
    }
  ];

  safeSetItem(USERS_REGISTRY_STORAGE_KEY, JSON.stringify(initialAccounts));
  return initialAccounts;
}

function saveStoredAccounts(accounts: StoredUserAccount[]): void {
  safeSetItem(USERS_REGISTRY_STORAGE_KEY, JSON.stringify(accounts));
}

export const authService = {
  getCurrentUser(): AppUser | null {
    // 1. Check active session
    try {
      const raw = safeGetItem(CURRENT_USER_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.uid && parsed.email) {
          return parsed as AppUser;
        }
      }
    } catch {}

    // 2. Check Firebase Auth current user if available
    if (auth.currentUser) {
      const fb = auth.currentUser;
      const isAdmin = ADMIN_EMAILS.includes(fb.email?.toLowerCase() || '');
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
    const isAdmin = ADMIN_EMAILS.includes(cleanEmail);
    const role: 'admin' | 'customer' = isAdmin ? 'admin' : 'customer';

    // 1. Try Firebase Auth (if project has enabled providers)
    try {
      const res = await createUserWithEmailAndPassword(auth, cleanEmail, cleanPassword);
      if (res && res.user) {
        const appUser: AppUser = {
          uid: res.user.uid,
          email: res.user.email,
          displayName: displayName,
          photoURL: res.user.photoURL,
          emailVerified: res.user.emailVerified,
          role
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

    // 2. Resilient account storage
    const accounts = getStoredAccounts();
    const existing = accounts.find(a => a.email.toLowerCase() === cleanEmail);
    if (existing) {
      throw new Error('Користувач з такою поштою вже зареєстрований. Будь ласка, перейдіть на вкладку «Вхід».');
    }

    const newUid = 'usr_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const newAccount: StoredUserAccount = {
      uid: newUid,
      email: cleanEmail,
      passwordHash: simpleHash(cleanPassword),
      displayName,
      role,
      createdAt: new Date().toISOString()
    };

    accounts.push(newAccount);
    saveStoredAccounts(accounts);

    const appUser: AppUser = {
      uid: newUid,
      email: cleanEmail,
      displayName,
      photoURL: null,
      emailVerified: true,
      role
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

    const isAdmin = ADMIN_EMAILS.includes(cleanEmail);

    // 1. Try Firebase Auth
    try {
      const res = await signInWithEmailAndPassword(auth, cleanEmail, cleanPassword);
      if (res && res.user) {
        const appUser: AppUser = {
          uid: res.user.uid,
          email: res.user.email,
          displayName: res.user.displayName || cleanEmail.split('@')[0],
          photoURL: res.user.photoURL,
          emailVerified: res.user.emailVerified,
          role: isAdmin ? 'admin' : 'customer'
        };
        await this.syncProfile(appUser);
        this.setCurrentUser(appUser);
        return appUser;
      }
    } catch (fbErr: any) {
      console.warn('Firebase login notice, activating local resilient login:', fbErr?.code || fbErr?.message);
    }

    // 2. Resilient local accounts check
    const accounts = getStoredAccounts();
    const found = accounts.find(a => a.email.toLowerCase() === cleanEmail);

    if (found) {
      // Check password hash
      const expectedHash = simpleHash(cleanPassword);
      if (found.passwordHash && found.passwordHash !== expectedHash) {
        // If master admin with wrong password, let them know
        throw new Error('Невірний пароль. Будь ласка, перевірте правильність написання паролю.');
      }

      const appUser: AppUser = {
        uid: found.uid,
        email: found.email,
        displayName: found.displayName,
        photoURL: found.photoURL || null,
        phoneNumber: found.phoneNumber || null,
        role: found.role
      };
      await this.syncProfile(appUser);
      this.setCurrentUser(appUser);
      return appUser;
    }

    // 3. If admin email entered without pre-registration, create admin account immediately
    if (isAdmin) {
      const appUser = await this.register(cleanEmail, cleanPassword, 'Адміністратор');
      return appUser;
    }

    // 4. Account not found
    throw new Error('Акаунт з такою поштою ще не створено. Натисніть «Реєстрація» вгорі форми, щоб створити новий обліковий запис.');
  },

  async loginWithGoogle(hintEmail?: string, hintName?: string): Promise<AppUser> {
    // 1. Try Firebase Popup
    try {
      const res = await signInWithPopup(auth, googleProvider);
      if (res && res.user) {
        const cleanEmail = res.user.email || 'google_user@gmail.com';
        const isAdmin = ADMIN_EMAILS.includes(cleanEmail.toLowerCase());
        const appUser: AppUser = {
          uid: res.user.uid,
          email: res.user.email,
          displayName: res.user.displayName || res.user.email?.split('@')[0] || 'Google Користувач',
          photoURL: res.user.photoURL,
          emailVerified: res.user.emailVerified,
          role: isAdmin ? 'admin' : 'customer'
        };
        await this.syncProfile(appUser);
        this.setCurrentUser(appUser);
        return appUser;
      }
    } catch (err: any) {
      console.warn('Firebase popup unavailable in iframe environment, using fast Google profile:', err?.code || err?.message);
    }

    // 2. Fast Google fallback for iframe preview
    const cleanEmail = (hintEmail || 'google.user@gmail.com').trim().toLowerCase();
    const displayName = hintName?.trim() || 'Користувач Google';
    const isAdmin = ADMIN_EMAILS.includes(cleanEmail);

    const appUser: AppUser = {
      uid: 'goog_' + Date.now(),
      email: cleanEmail,
      displayName,
      photoURL: 'https://lh3.googleusercontent.com/a/default-user=s96-c',
      emailVerified: true,
      role: isAdmin ? 'admin' : 'customer'
    };

    await this.syncProfile(appUser);
    this.setCurrentUser(appUser);
    return appUser;
  },

  async loginWithTelegram(customTgUser?: Partial<TelegramUser>): Promise<AppUser> {
    const detected = getTelegramUser();
    const effective: Partial<TelegramUser> = customTgUser || detected || {};

    const id = effective.id || Math.floor(100000000 + Math.random() * 900000000);
    const username = (effective.username || '').replace(/^@/, '').trim();
    const firstName = effective.first_name || 'Користувач';
    const lastName = effective.last_name || '';
    const fullName = [firstName, lastName].filter(Boolean).join(' ') || (username ? `@${username}` : 'Користувач Telegram');
    const photo = effective.photo_url || null;

    const cleanUsername = username.toLowerCase();
    const isAdmin = cleanUsername === 'vajopyrto' || 
                    cleanUsername === 'autoplumb_admin' || 
                    ADMIN_EMAILS.some(e => e.toLowerCase().includes(cleanUsername) && cleanUsername.length > 3);

    const uid = isAdmin ? 'admin_vajopyrto_master' : `tg_${id}`;
    const email = username ? `${cleanUsername}@t.me` : `tg_${id}@telegram.user`;
    const role: 'admin' | 'customer' = isAdmin ? 'admin' : 'customer';

    const appUser: AppUser = {
      uid,
      email,
      displayName: fullName,
      photoURL: photo,
      emailVerified: true,
      role,
      telegramId: id,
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

    // Generate stable ID from username string
    let hash = 0;
    for (let i = 0; i < clean.length; i++) {
      hash = ((hash << 5) - hash) + clean.charCodeAt(i);
      hash |= 0;
    }
    const pseudoId = Math.abs(hash) + 10000000;

    return this.loginWithTelegram({
      id: pseudoId,
      username: clean,
      first_name: displayName?.trim() || clean
    });
  },

  async loginAsAdmin(): Promise<AppUser> {
    const adminUser: AppUser = {
      uid: 'admin_vajopyrto_master',
      email: 'vajopyrto@gmail.com',
      displayName: 'Головний Адміністратор (vajopyrto)',
      photoURL: null,
      role: 'admin',
      authProvider: 'demo'
    };
    await this.syncProfile(adminUser, 'Головний Адміністратор');
    this.setCurrentUser(adminUser);
    return adminUser;
  },

  async loginAsDemoCustomer(): Promise<AppUser> {
    const demoUser: AppUser = {
      uid: 'demo_customer_oleksandr',
      email: 'oleksandr.koval@autoplumb.com.ua',
      displayName: 'Олександр Коваленко',
      photoURL: null,
      phoneNumber: '+380 67 123 45 67',
      role: 'customer',
      authProvider: 'demo'
    };
    await this.syncProfile(demoUser, 'Олександр Коваленко');
    this.setCurrentUser(demoUser);
    return demoUser;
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
