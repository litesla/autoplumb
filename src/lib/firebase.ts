import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, Auth } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  Firestore,
  doc,
  getDocFromServer,
} from 'firebase/firestore';
import { getStorage, FirebaseStorage } from 'firebase/storage';

const readEnv = (key: string): string => {
  try {
    const val = (import.meta as any)?.env?.[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  } catch {
    // Ignore outside Vite
  }
  return '';
};

// Active user-provided Firebase project on the dedicated second Google account
const USER_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAMXdYU8T07OQu1d6sj23M4CLnhV_kYABc',
  authDomain: 'autooo-26b7e.firebaseapp.com',
  projectId: 'autooo-26b7e',
  storageBucket: 'autooo-26b7e.firebasestorage.app',
  messagingSenderId: '583924492778',
  appId: '1:583924492778:web:1e9b15173913a1e098ea93',
  measurementId: 'G-HMDMYBFMD4',
  firestoreDatabaseId: '(default)',
};

const resolvedDatabaseId =
  readEnv('VITE_FIREBASE_FIRESTORE_DATABASE_ID') || USER_FIREBASE_CONFIG.firestoreDatabaseId || '(default)';

export const firebaseConfig = {
  projectId: readEnv('VITE_FIREBASE_PROJECT_ID') || USER_FIREBASE_CONFIG.projectId,
  appId: readEnv('VITE_FIREBASE_APP_ID') || USER_FIREBASE_CONFIG.appId,
  authDomain: readEnv('VITE_FIREBASE_AUTH_DOMAIN') || USER_FIREBASE_CONFIG.authDomain,
  storageBucket: readEnv('VITE_FIREBASE_STORAGE_BUCKET') || USER_FIREBASE_CONFIG.storageBucket,
  messagingSenderId: readEnv('VITE_FIREBASE_MESSAGING_SENDER_ID') || USER_FIREBASE_CONFIG.messagingSenderId,
  measurementId: readEnv('VITE_FIREBASE_MEASUREMENT_ID') || USER_FIREBASE_CONFIG.measurementId,
  firestoreDatabaseId: resolvedDatabaseId,
  apiKey: readEnv('VITE_FIREBASE_API_KEY') || USER_FIREBASE_CONFIG.apiKey,
};

export function getFirestoreConsoleUrl(): string {
  const dbSegment =
    !firebaseConfig.firestoreDatabaseId || firebaseConfig.firestoreDatabaseId === '(default)'
      ? '-default-'
      : firebaseConfig.firestoreDatabaseId;
  return `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${dbSegment}/data`;
}

export const app: FirebaseApp = !getApps().length ? initializeApp(firebaseConfig) : getApp();
export const auth: Auth = getAuth(app);

function createFirestoreInstance(): Firestore {
  const isDefault =
    !firebaseConfig.firestoreDatabaseId || firebaseConfig.firestoreDatabaseId === '(default)';
  try {
    return isDefault
      ? initializeFirestore(app, { experimentalAutoDetectLongPolling: true })
      : initializeFirestore(
          app,
          { experimentalAutoDetectLongPolling: true },
          firebaseConfig.firestoreDatabaseId
        );
  } catch {
    return isDefault
      ? getFirestore(app)
      : getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db: Firestore = createFirestoreInstance();
export const storage: FirebaseStorage = getStorage(app);
export const googleProvider = new GoogleAuthProvider();

export const signInWithGoogle = () => signInWithPopup(auth, googleProvider);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: Array<{
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }>;
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errMessage = error instanceof Error ? error.message : String(error);
  if (
    typeof window !== 'undefined' &&
    (errMessage.toLowerCase().includes('resource-exhausted') || errMessage.toLowerCase().includes('quota'))
  ) {
    window.dispatchEvent(new CustomEvent('firestore-quota-exceeded'));
  }

  const errInfo: FirestoreErrorInfo = {
    error: errMessage,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return false;
  }
}

if (typeof window !== 'undefined') {
  testConnection();
}

function isJwtExpiringSoon(token: string, bufferSec = 300): boolean {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(base64));
    const exp = Number(json?.exp || 0);
    if (!exp) return false;
    return exp - Math.floor(Date.now() / 1000) < bufferSec;
  } catch {
    return false;
  }
}

export async function getAdminAuthHeaders(forceRefresh = false): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) return {};
  try {
    let token = await user.getIdToken(forceRefresh);
    if (token && !forceRefresh && isJwtExpiringSoon(token, 300)) {
      token = await user.getIdToken(true);
    }
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    try {
      const fresh = await user.getIdToken(true);
      return fresh ? { Authorization: `Bearer ${fresh}` } : {};
    } catch {
      return {};
    }
  }
}
