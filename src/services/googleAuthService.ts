import {Capacitor} from '@capacitor/core';
import {
  createUserWithEmailAndPassword,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import {GoogleIdentityProfile} from '../types/app';
import {
  getFirebaseAuth,
  getFirebaseWebConfig,
  initializeFirebaseServices,
  isFirebaseConfigured,
  isValidFirebaseAuthDomain,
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

export function resolveFirebaseAuthProvider(
  firebaseUser: Pick<FirebaseUser, 'providerData'> | null | undefined
): 'google' | 'email' {
  const providers = firebaseUser?.providerData ?? [];
  if (providers.some((p) => p?.providerId === 'google.com')) {
    return 'google';
  }
  return 'email';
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
      message: 'Sign-In was cancelled before completion.',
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

  if (code === 'auth/email-already-in-use') {
    return {
      status: 'error',
      code,
      message:
        'An account already exists with this email address. Please sign in instead.',
    };
  }

  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found'
  ) {
    return {
      status: 'error',
      code,
      message: 'Incorrect email or password. Please check your credentials and try again.',
    };
  }

  if (code === 'auth/invalid-email') {
    return {
      status: 'error',
      code,
      message: 'Please enter a valid email address.',
    };
  }

  if (code === 'auth/weak-password') {
    return {
      status: 'error',
      code,
      message: 'Password must be at least 6 characters long.',
    };
  }

  if (code === 'auth/operation-not-allowed') {
    return {
      status: 'error',
      code,
      message:
        'Email/Password sign-in is not yet enabled in Firebase Authentication. Enable Email/Password in Firebase Console or continue with Google.',
    };
  }

  if (code === 'auth/too-many-requests') {
    return {
      status: 'error',
      code,
      message: 'Too many attempts. Please wait a few minutes and try again.',
    };
  }

  if (code === 'auth/network-request-failed') {
    return {
      status: 'error',
      code,
      message: 'Network error during sign-in. Check your connection and try again.',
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
        'Sign-In succeeded, but profile sync was blocked by Firestore rules.',
    };
  }

  return {
    status: 'error',
    code: code || 'auth/unknown',
    message:
      rawMessage ||
      'Unable to complete sign-in right now. Please try again.',
  };
}

function buildUnconfiguredResult(): GoogleAuthStartResult {
  return {
    status: 'unconfigured_prototype',
    message:
      'Firebase Web configuration environment variables (VITE_FIREBASE_*) are not configured in this build.',
    requiredSetup: [
      'Add VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_STORAGE_BUCKET, VITE_FIREBASE_MESSAGING_SENDER_ID, and VITE_FIREBASE_APP_ID to Render Static Site environment variables.',
      'Authorize your Render domain in Firebase Console -> Authentication -> Settings -> Authorized domains.',
      'Enable Google and Email/Password providers in Firebase Authentication -> Sign-in method.',
    ],
  };
}

function buildFallbackIdentityFromFirebaseUser(
  user: FirebaseUser
): GoogleIdentityProfile {
  const email =
    user.email?.trim() ||
    user.providerData?.find((p) => Boolean(p?.email))?.email?.trim() ||
    '';
  const name =
    user.displayName?.trim() || email.split('@')[0]?.trim() || 'JEENEX Creator';
  return {
    googleSub: user.uid,
    email,
    name,
    avatarUrl: user.photoURL ?? undefined,
    authProvider: resolveFirebaseAuthProvider(user),
    emailVerified: user.emailVerified,
  };
}

async function resolveAuthenticatedIdentity(
  user: FirebaseUser
): Promise<{identity: GoogleIdentityProfile; isNewUser: boolean}> {
  const isNative = Capacitor.isNativePlatform();
  if (!isNative) {
    const synced = await syncUserProfileOnLogin(user);
    return {
      isNewUser: synced.isNewUser,
      identity: {
        googleSub: synced.profile.uid,
        email: synced.profile.email,
        name: synced.profile.displayName,
        avatarUrl: synced.profile.photoURL ?? undefined,
        authProvider: 'google',
        emailVerified: user.emailVerified,
      },
    };
  }

  // On Android WebView, never block dashboard navigation forever if Firestore
  // profile sync stalls; fall back to the verified Firebase user profile and let
  // the background auth listener finish syncing.
  const syncPromise = syncUserProfileOnLogin(user).then((synced) => ({
    isNewUser: synced.isNewUser,
    identity: {
      googleSub: synced.profile.uid,
      email: synced.profile.email,
      name: synced.profile.displayName,
      avatarUrl: synced.profile.photoURL ?? undefined,
      authProvider: 'google' as const,
      emailVerified: user.emailVerified,
    },
  }));

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      syncPromise,
      new Promise<{identity: GoogleIdentityProfile; isNewUser: boolean}>(
        (resolve) => {
          timeoutId = setTimeout(() => {
            resolve({
              isNewUser: false,
              identity: buildFallbackIdentityFromFirebaseUser(user),
            });
          }, 5000);
        }
      ),
    ]);
  } catch {
    return {
      isNewUser: false,
      identity: buildFallbackIdentityFromFirebaseUser(user),
    };
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

export async function completePendingGoogleRedirect(): Promise<GoogleAuthStartResult | null> {
  if (!Capacitor.isNativePlatform()) {
    return null;
  }
  const auth = initializeFirebaseServices()?.auth ?? getFirebaseAuth();
  if (!auth) {
    return null;
  }
  try {
    const credential = await getRedirectResult(auth);
    if (!credential?.user) {
      return null;
    }
    const resolved = await resolveAuthenticatedIdentity(credential.user);
    return {
      status: 'authenticated',
      isNewUser: resolved.isNewUser,
      identity: resolved.identity,
    };
  } catch (error) {
    return mapFirebaseAuthError(error);
  }
}

export async function startGoogleSignIn(): Promise<GoogleAuthStartResult> {
  const firebaseConfig = getFirebaseWebConfig();
  if (!isValidFirebaseAuthDomain(firebaseConfig.authDomain)) {
    return {
      status: 'error',
      code: 'auth/invalid-auth-domain',
      message:
        'Firebase Auth domain is missing or malformed in this build. Verify VITE_FIREBASE_AUTH_DOMAIN is a clean hostname (e.g. your-project.firebaseapp.com) and rebuild the app.',
    };
  }

  const auth = initializeFirebaseServices()?.auth ?? getFirebaseAuth();
  if (!auth) {
    return buildUnconfiguredResult();
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({prompt: 'select_account'});

  try {
    const credential = await signInWithPopup(auth, provider);
    const resolved = await resolveAuthenticatedIdentity(credential.user);

    return {
      status: 'authenticated',
      isNewUser: resolved.isNewUser,
      identity: resolved.identity,
    };
  } catch (error) {
    return mapFirebaseAuthError(error);
  }
}

export async function signUpWithEmail(params: {
  name: string;
  email: string;
  password: string;
}): Promise<GoogleAuthStartResult> {
  const auth = initializeFirebaseServices()?.auth ?? getFirebaseAuth();
  if (!auth) {
    return buildUnconfiguredResult();
  }

  const trimmedName = params.name.trim();
  const trimmedEmail = params.email.trim();
  if (!trimmedName) {
    return {
      status: 'error',
      code: 'auth/invalid-display-name',
      message: 'Please enter your name or channel name.',
    };
  }
  if (!trimmedEmail || !trimmedEmail.includes('@')) {
    return {
      status: 'error',
      code: 'auth/invalid-email',
      message: 'Please enter a valid email address.',
    };
  }
  if (params.password.length < 6) {
    return {
      status: 'error',
      code: 'auth/weak-password',
      message: 'Password must be at least 6 characters long.',
    };
  }

  try {
    const credential = await createUserWithEmailAndPassword(
      auth,
      trimmedEmail,
      params.password
    );
    await updateProfile(credential.user, {displayName: trimmedName.slice(0, 100)}).catch(
      () => undefined
    );
    // Send verification email in background without blocking immediate onboarding
    void sendEmailVerification(credential.user).catch(() => undefined);

    const synced = await syncUserProfileOnLogin(credential.user, {
      preferredDisplayName: trimmedName.slice(0, 100),
    });

    return {
      status: 'authenticated',
      isNewUser: true,
      identity: {
        googleSub: synced.profile.uid,
        email: synced.profile.email || trimmedEmail,
        name: synced.profile.displayName || trimmedName,
        avatarUrl: synced.profile.photoURL ?? undefined,
        authProvider: 'email',
        emailVerified: credential.user.emailVerified,
      },
    };
  } catch (error) {
    return mapFirebaseAuthError(error);
  }
}

export async function signInWithEmail(params: {
  email: string;
  password: string;
}): Promise<GoogleAuthStartResult> {
  const auth = initializeFirebaseServices()?.auth ?? getFirebaseAuth();
  if (!auth) {
    return buildUnconfiguredResult();
  }

  const trimmedEmail = params.email.trim();
  if (!trimmedEmail || !trimmedEmail.includes('@')) {
    return {
      status: 'error',
      code: 'auth/invalid-email',
      message: 'Please enter a valid email address.',
    };
  }
  if (!params.password) {
    return {
      status: 'error',
      code: 'auth/missing-password',
      message: 'Please enter your password.',
    };
  }

  try {
    const credential = await signInWithEmailAndPassword(
      auth,
      trimmedEmail,
      params.password
    );
    const synced = await syncUserProfileOnLogin(credential.user);

    return {
      status: 'authenticated',
      isNewUser: synced.isNewUser,
      identity: {
        googleSub: synced.profile.uid,
        email: synced.profile.email || trimmedEmail,
        name: synced.profile.displayName,
        avatarUrl: synced.profile.photoURL ?? undefined,
        authProvider: 'email',
        emailVerified: credential.user.emailVerified,
      },
    };
  } catch (error) {
    return mapFirebaseAuthError(error);
  }
}

export async function sendCustomerPasswordReset(
  email: string
): Promise<{ok: boolean; message: string}> {
  const auth = initializeFirebaseServices()?.auth ?? getFirebaseAuth();
  if (!auth) {
    return {
      ok: false,
      message: 'Authentication service is not configured in this build.',
    };
  }
  const trimmedEmail = email.trim();
  if (!trimmedEmail || !trimmedEmail.includes('@')) {
    return {
      ok: false,
      message: 'Enter your account email address to receive a reset link.',
    };
  }
  try {
    await sendPasswordResetEmail(auth, trimmedEmail);
    return {
      ok: true,
      message: `Password reset email sent to ${trimmedEmail}. Check your inbox and spam folder.`,
    };
  } catch (error) {
    const mapped = mapFirebaseAuthError(error);
    return {
      ok: false,
      message:
        mapped.status === 'error'
          ? mapped.message
          : 'Unable to send password reset email right now.',
    };
  }
}

export async function resendCustomerVerificationEmail(): Promise<{
  ok: boolean;
  message: string;
}> {
  const auth = getFirebaseAuth();
  const user = auth?.currentUser;
  if (!user) {
    return {ok: false, message: 'Sign in first to verify your email address.'};
  }
  if (user.emailVerified) {
    return {ok: true, message: 'Your email address is already verified.'};
  }
  try {
    await sendEmailVerification(user);
    return {
      ok: true,
      message: `Verification link sent to ${user.email || 'your email'}.`,
    };
  } catch (error) {
    const mapped = mapFirebaseAuthError(error);
    return {
      ok: false,
      message:
        mapped.status === 'error'
          ? mapped.message
          : 'Unable to send verification email right now.',
    };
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
