import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import {GoogleIdentityProfile} from '../types/app';
import {
  getFirebaseAuth,
  initializeFirebaseServices,
  isFirebaseConfigured,
} from './firebaseClient';
import {syncUserProfileOnLogin} from './firestoreUserService';

export const GOOGLE_IDENTITY_SCOPES = ['openid', 'email', 'profile'] as const;

export type GoogleAuthStartResult =
  | {
      status: 'unconfigured_prototype';
      message: string;
      requiredSetup: string[];
    }
  | {
      status: 'authenticated';
      identity: GoogleIdentityProfile;
      isNewUser: boolean;
    }
  | {
      status: 'cancelled' | 'error';
      code?: string;
      message: string;
    };

export function isGoogleAuthConfigured(): boolean {
  return isFirebaseConfigured();
}

export function createScopedUserId(firebaseUid: string): string {
  const normalized = firebaseUid.replace(/[^a-zA-Z0-9_-]/g, '');
  return normalized || 'unknown_uid';
}

function mapFirebaseAuthError(error: unknown): GoogleAuthStartResult {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as {code?: unknown}).code ?? '')
      : '';

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return {
      status: 'cancelled',
      code,
      message: 'Google Sign-In was cancelled before completion.',
    };
  }

  if (code === 'auth/popup-blocked') {
    return {
      status: 'error',
      code,
      message:
        'The sign-in popup was blocked by your browser. Please allow popups for this site and try again.',
    };
  }

  if (code === 'auth/unauthorized-domain') {
    return {
      status: 'error',
      code,
      message:
        'This domain is not yet authorized in Firebase Authentication settings. Add your Render domain under Authorized Domains in Firebase Console.',
    };
  }

  if (code === 'auth/network-request-failed') {
    return {
      status: 'error',
      code,
      message: 'Network error during Google Sign-In. Check your connection and try again.',
    };
  }

  const rawMessage = error instanceof Error ? error.message : '';
  if (
    code === 'permission-denied' ||
    rawMessage.toLowerCase().includes('missing or insufficient permissions')
  ) {
    return {
      status: 'error',
      code: 'firestore/permission-denied',
      message:
        'Google Sign-In succeeded, but Firestore blocked profile sync (Missing or insufficient permissions). Deploy firestore.rules to Firebase project "jeenex-live" and verify your account email is verified.',
    };
  }

  return {
    status: 'error',
    code: code || 'auth/unknown',
    message:
      rawMessage ||
      'Unable to complete Google Sign-In right now. Please try again.',
  };
}

export async function startGoogleSignIn(): Promise<GoogleAuthStartResult> {
  const auth = initializeFirebaseServices()?.auth ?? getFirebaseAuth();
  if (!auth) {
    return {
      status: 'unconfigured_prototype',
      message:
        'Firebase Web configuration environment variables (VITE_FIREBASE_*) are not configured in this build.',
      requiredSetup: [
        'Add VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_STORAGE_BUCKET, VITE_FIREBASE_MESSAGING_SENDER_ID, and VITE_FIREBASE_APP_ID to Render Static Site environment variables.',
        'Authorize your Render domain in Firebase Console -> Authentication -> Settings -> Authorized domains.',
        'Keep YouTube, Facebook, and Instagram channel authorizations separate from basic Google sign-in.',
      ],
    };
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({prompt: 'select_account'});

  try {
    const credential = await signInWithPopup(auth, provider);
    const synced = await syncUserProfileOnLogin(credential.user);

    return {
      status: 'authenticated',
      isNewUser: synced.isNewUser,
      identity: {
        googleSub: synced.profile.uid,
        email: synced.profile.email,
        name: synced.profile.displayName,
        avatarUrl: synced.profile.photoURL ?? undefined,
      },
    };
  } catch (error) {
    return mapFirebaseAuthError(error);
  }
}

export function subscribeToFirebaseAuthState(
  onUserChanged: (user: FirebaseUser | null) => void
): () => void {
  const auth = getFirebaseAuth();
  if (!auth) {
    return () => undefined;
  }
  return onAuthStateChanged(auth, onUserChanged);
}

export async function getCurrentFirebaseIdToken(
  forceRefresh = false
): Promise<string | null> {
  const auth = getFirebaseAuth();
  if (!auth?.currentUser) {
    return null;
  }
  return auth.currentUser.getIdToken(forceRefresh);
}

export async function signOutFirebase(): Promise<void> {
  const auth = getFirebaseAuth();
  if (!auth) return;
  await signOut(auth);
}
