import 'firebase/auth';
import 'firebase/firestore';
import {type FirebaseApp, getApp, getApps, initializeApp} from 'firebase/app';
import {
  type Auth,
  browserLocalPersistence,
  getAuth,
  setPersistence,
} from 'firebase/auth';
import {
  doc,
  type Firestore,
  getDocFromServer,
  getFirestore,
} from 'firebase/firestore';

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
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

export interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
}

function readEnvString(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^['"]|['"]$/g, '').trim();
}

export function normalizeFirebaseAuthDomain(value: unknown): string {
  const raw = readEnvString(value);
  if (!raw) return '';

  const withoutProtocol = raw.replace(/^https?:\/\//i, '');
  const hostOnly = withoutProtocol.split(/[/?#]/, 1)[0] ?? '';
  return hostOnly.replace(/\.+$/, '').trim();
}

export function isValidFirebaseAuthDomain(domain: string): boolean {
  if (!domain || /\s/.test(domain)) return false;
  if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) {
    return false;
  }
  if (!domain.includes('.')) return false;
  return /^[a-z0-9.-]+$/i.test(domain);
}

export function getFirebaseWebConfig(): FirebaseWebConfig {
  return {
    apiKey: readEnvString(import.meta.env.VITE_FIREBASE_API_KEY),
    authDomain: normalizeFirebaseAuthDomain(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN),
    projectId: readEnvString(import.meta.env.VITE_FIREBASE_PROJECT_ID) || 'jeenex-live',
    storageBucket: readEnvString(import.meta.env.VITE_FIREBASE_STORAGE_BUCKET),
    messagingSenderId: readEnvString(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID),
    appId: readEnvString(import.meta.env.VITE_FIREBASE_APP_ID),
  };
}

export function isFirebaseConfigured(): boolean {
  const cfg = getFirebaseWebConfig();
  return Boolean(
    cfg.apiKey &&
      isValidFirebaseAuthDomain(cfg.authDomain) &&
      cfg.projectId &&
      cfg.appId
  );
}

let cachedServices: FirebaseServices | null = null;
let persistenceConfigured = false;
let connectionTested = false;

export function initializeFirebaseServices(): FirebaseServices | null {
  if (!isFirebaseConfigured()) {
    return null;
  }

  if (cachedServices) {
    return cachedServices;
  }

  try {
    const config = getFirebaseWebConfig();
    const app = getApps().length > 0 ? getApp() : initializeApp(config);
    const auth = getAuth(app);

    if (!persistenceConfigured) {
      persistenceConfigured = true;
      void setPersistence(auth, browserLocalPersistence).catch(() => {
        // Fallback safely if persistence is restricted in embedded frames
      });
    }

    const db = getFirestore(app);
    cachedServices = {app, auth, db};
    return cachedServices;
  } catch (error) {
    console.error('Firebase initialization failed:', error);
    return null;
  }
}

export function getFirebaseApp(): FirebaseApp | null {
  return initializeFirebaseServices()?.app ?? null;
}

export function getFirebaseAuth(): Auth | null {
  return initializeFirebaseServices()?.auth ?? null;
}

export function getFirebaseDb(): Firestore | null {
  return initializeFirebaseServices()?.db ?? null;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const auth = getFirebaseAuth();
  const currentUser = auth?.currentUser ?? null;

  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: currentUser?.uid ?? null,
      email: currentUser?.email ?? null,
      emailVerified: currentUser?.emailVerified ?? null,
      isAnonymous: currentUser?.isAnonymous ?? null,
      tenantId: currentUser?.tenantId ?? null,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) ?? [],
    },
  };

  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<void> {
  if (connectionTested) return;
  const services = initializeFirebaseServices();
  if (!services) return;

  connectionTested = true;
  try {
    await getDocFromServer(doc(services.db, 'test', 'connection'));
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.toLowerCase().includes('the client is offline')
    ) {
      console.error('Please check your Firebase configuration (Firestore client is offline).');
    }
  }
}
