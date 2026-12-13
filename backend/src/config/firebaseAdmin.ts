import {
  cert,
  deleteApp,
  getApp,
  getApps,
  initializeApp,
  type App,
} from 'firebase-admin/app';
import {getAuth, type Auth} from 'firebase-admin/auth';
import {getFirestore, type Firestore} from 'firebase-admin/firestore';
import {getEnv} from './env.js';
import {AppError} from '../utils/errors.js';

export interface FirebaseAdminStatus {
  configured: boolean;
  authReady: boolean;
  firestoreReady: boolean;
  projectId: string | null;
}

export function getFirebaseAdminStatus(): FirebaseAdminStatus {
  const env = getEnv();
  const hasProjectId = Boolean(env.FIREBASE_PROJECT_ID);
  const hasServiceAccount = Boolean(
    env.FIREBASE_PROJECT_ID && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY
  );

  return {
    configured: hasProjectId,
    authReady: hasProjectId,
    firestoreReady: hasServiceAccount,
    projectId: env.FIREBASE_PROJECT_ID ?? null,
  };
}

export function getFirebaseAdminApp(): App | null {
  const env = getEnv();
  if (!env.FIREBASE_PROJECT_ID) {
    return null;
  }

  if (getApps().length > 0) {
    return getApp();
  }

  if (env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY) {
    return initializeApp({
      projectId: env.FIREBASE_PROJECT_ID,
      credential: cert({
        projectId: env.FIREBASE_PROJECT_ID,
        clientEmail: env.FIREBASE_CLIENT_EMAIL,
        privateKey: env.FIREBASE_PRIVATE_KEY,
      }),
    });
  }

  return initializeApp({
    projectId: env.FIREBASE_PROJECT_ID,
  });
}

export function getFirebaseAdminAuth(): Auth {
  const app = getFirebaseAdminApp();
  if (!app) {
    throw new AppError(
      'Firebase Admin Authentication is not configured on the server.',
      {
        statusCode: 503,
        code: 'FIREBASE_NOT_CONFIGURED',
        expose: true,
      }
    );
  }
  return getAuth(app);
}

export function assertFirestoreReadyInProduction(): void {
  const env = getEnv();
  const status = getFirebaseAdminStatus();
  if (env.NODE_ENV === 'production' && !status.firestoreReady) {
    throw new AppError(
      'Firebase Admin Firestore credentials (FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY, or FIREBASE_SERVICE_ACCOUNT_JSON) are not configured on the backend. Persistent OAuth state and platform connections require Firestore in production.',
      {
        statusCode: 503,
        code: 'FIRESTORE_NOT_CONFIGURED',
        expose: true,
      }
    );
  }
}

export function getFirebaseAdminDb(): Firestore {
  const status = getFirebaseAdminStatus();
  const app = getFirebaseAdminApp();
  if (!app || !status.firestoreReady) {
    throw new AppError(
      'Firebase Admin Firestore credentials (FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY, or FIREBASE_SERVICE_ACCOUNT_JSON) are not configured.',
      {
        statusCode: 503,
        code: 'FIRESTORE_NOT_CONFIGURED',
        expose: true,
      }
    );
  }
  return getFirestore(app);
}

export async function resetFirebaseAdminForTests(): Promise<void> {
  const apps = getApps();
  await Promise.all(apps.map((app) => deleteApp(app)));
}
