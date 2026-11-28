import React, { createContext, useContext, useEffect, useState } from 'react';
import { auth } from '../lib/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { authService, AppUser, ADMIN_EMAILS } from '../services/authService';
import { getTelegramUser, isRunningInTelegram, initTelegramMiniApp } from '../lib/telegram';
import { TelegramUser } from '../types/telegram';

export interface AuthContextType {
  user: AppUser | null;
  isAdmin: boolean;
  loading: boolean;
  isTelegramWebApp: boolean;
  telegramUser: TelegramUser | null;
  loginWithEmail: (email: string, password: string) => Promise<AppUser>;
  registerWithEmail: (email: string, password: string, fullName?: string) => Promise<AppUser>;
  loginWithGoogle: (hintEmail?: string, hintName?: string) => Promise<AppUser>;
  loginWithTelegram: (customTgUser?: Partial<TelegramUser>) => Promise<AppUser>;
  loginWithTelegramUsername: (username: string, displayName?: string) => Promise<AppUser>;
  loginAsAdmin: () => Promise<AppUser>;
  loginAsDemoCustomer: () => Promise<AppUser>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AppUser | null>(() => authService.getCurrentUser());
  const [loading, setLoading] = useState(true);
  const [isTelegramWebApp, setIsTelegramWebApp] = useState(false);
  const [telegramUser, setTelegramUser] = useState<TelegramUser | null>(null);

  useEffect(() => {
    // 1. Initialize Telegram Mini App runtime params
    initTelegramMiniApp();
    const inTg = isRunningInTelegram();
    const tgUser = getTelegramUser();
    setIsTelegramWebApp(inTg);
    setTelegramUser(tgUser);

    // 2. Initial sync from authService
    const initial = authService.getCurrentUser();
    if (initial) {
      setUser(initial);
      setLoading(false);
    } else if (inTg && tgUser) {
      // Auto-authenticate Telegram Mini App user seamlessly
      authService.loginWithTelegram(tgUser)
        .then(tgLoggedIn => {
          setUser(tgLoggedIn);
        })
        .catch(err => {
          console.warn('Auto Telegram login note:', err);
        })
        .finally(() => {
          setLoading(false);
        });
    } else {
      setLoading(false);
    }

    // 3. Listen for Firebase Auth changes if available
    const unsubscribeFb = onAuthStateChanged(auth, (currentUser) => {
      if (currentUser) {
        const isAdmin = ADMIN_EMAILS.includes(currentUser.email?.toLowerCase() || '');
        const mapped: AppUser = {
          uid: currentUser.uid,
          email: currentUser.email,
          displayName: currentUser.displayName || currentUser.email?.split('@')[0] || 'Користувач',
          photoURL: currentUser.photoURL,
          phoneNumber: currentUser.phoneNumber,
          emailVerified: currentUser.emailVerified,
          role: isAdmin ? 'admin' : 'customer',
          authProvider: 'google'
        };
        setUser(mapped);
        authService.setCurrentUser(mapped);
      }
      setLoading(false);
    });

    // 4. Listen for internal auth events (login, logout, demo switch across tabs)
    const handleAuthEvent = (e: any) => {
      const updated = e?.detail !== undefined ? e.detail : authService.getCurrentUser();
      setUser(updated);
      setLoading(false);
    };

    window.addEventListener('autoplumb_auth_changed', handleAuthEvent);
    window.addEventListener('storage', handleAuthEvent);

    return () => {
      unsubscribeFb();
      window.removeEventListener('autoplumb_auth_changed', handleAuthEvent);
      window.removeEventListener('storage', handleAuthEvent);
    };
  }, []);

  const isAdmin = Boolean(
    user && (
      ADMIN_EMAILS.includes(user.email?.toLowerCase() || '') ||
      user.role === 'admin' ||
      user.email?.toLowerCase().includes('vajopyrto') ||
      user.email?.toLowerCase().includes('admin@autoplumb') ||
      user.telegramUsername?.toLowerCase() === 'vajopyrto'
    )
  );

  const loginWithEmail = async (email: string, password: string): Promise<AppUser> => {
    const loggedIn = await authService.login(email, password);
    setUser(loggedIn);
    return loggedIn;
  };

  const registerWithEmail = async (email: string, password: string, fullName?: string): Promise<AppUser> => {
    const registered = await authService.register(email, password, fullName);
    setUser(registered);
    return registered;
  };

  const loginWithGoogle = async (hintEmail?: string, hintName?: string): Promise<AppUser> => {
    const loggedIn = await authService.loginWithGoogle(hintEmail, hintName);
    setUser(loggedIn);
    return loggedIn;
  };

  const loginWithTelegram = async (customTgUser?: Partial<TelegramUser>): Promise<AppUser> => {
    const loggedIn = await authService.loginWithTelegram(customTgUser);
    setUser(loggedIn);
    return loggedIn;
  };

  const loginWithTelegramUsername = async (username: string, displayName?: string): Promise<AppUser> => {
    const loggedIn = await authService.loginWithTelegramUsername(username, displayName);
    setUser(loggedIn);
    return loggedIn;
  };

  const loginAsAdmin = async (): Promise<AppUser> => {
    const adminUser = await authService.loginAsAdmin();
    setUser(adminUser);
    return adminUser;
  };

  const loginAsDemoCustomer = async (): Promise<AppUser> => {
    const customer = await authService.loginAsDemoCustomer();
    setUser(customer);
    return customer;
  };

  const logout = async (): Promise<void> => {
    await authService.logout();
    setUser(null);
  };

  return (
    <AuthContext.Provider 
      value={{ 
        user, 
        isAdmin, 
        loading, 
        isTelegramWebApp,
        telegramUser,
        loginWithEmail, 
        registerWithEmail, 
        loginWithGoogle, 
        loginWithTelegram,
        loginWithTelegramUsername,
        loginAsAdmin, 
        loginAsDemoCustomer, 
        logout 
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
