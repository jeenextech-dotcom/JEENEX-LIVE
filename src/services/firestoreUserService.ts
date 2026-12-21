import type {User as FirebaseUser} from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  getFirebaseAuth,
  getFirebaseDb,
  handleFirestoreError,
  OperationType,
} from './firebaseClient';

export interface FirestoreUserRecord {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string | null;
}

export interface SyncUserProfileResult {
  isNewUser: boolean;
  profile: FirestoreUserRecord;
}

const inFlightSyncByUid = new Map<string, Promise<SyncUserProfileResult>>();

function getConfiguredBackendBaseUrl(): string | null {
  const raw = import.meta.env.VITE_BACKEND_API_URL as string | undefined;
  const cleaned = typeof raw === 'string' ? raw.trim().replace(/^['"]|['"]$/g, '').trim() : '';
  return cleaned ? cleaned.replace(/\/+$/, '').replace(/\/api\/v1$/i, '') : null;
}

function sanitizeDisplayName(raw: string | null | undefined, email: string): string {
  const trimmed = raw?.trim();
  if (trimmed && trimmed.length >= 1) {
    return trimmed.slice(0, 100);
  }
  const emailPrefix = email.split('@')[0]?.trim();
  if (emailPrefix && emailPrefix.length >= 1) {
    return emailPrefix.slice(0, 100);
  }
  return 'JEENEX Creator';
}

function sanitizeEmail(raw: string | null | undefined): string {
  return (raw ?? '').trim().slice(0, 254);
}

function resolveFirebaseUserEmail(firebaseUser: FirebaseUser): string {
  const directEmail = sanitizeEmail(firebaseUser.email);
  if (directEmail) {
    return directEmail;
  }
  const providerEmail = firebaseUser.providerData
    ?.map((provider) => sanitizeEmail(provider?.email))
    .find((candidate) => candidate.length > 0);
  return providerEmail ?? '';
}

function sanitizePhotoUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  return trimmed ? trimmed.slice(0, 1000) : null;
}

async function syncUserProfileViaBackendFallback(
  firebaseUser: FirebaseUser,
  preferredDisplayName?: string
): Promise<SyncUserProfileResult | null> {
  const baseUrl = getConfiguredBackendBaseUrl();
  if (!baseUrl) return null;

  try {
    const idToken = await firebaseUser.getIdToken();
    if (!idToken) return null;

    const getRes = await fetch(`${baseUrl}/api/v1/user/profile`, {
      headers: {Authorization: `Bearer ${idToken}`},
    });
    if (!getRes.ok) return null;
    const getJson = (await getRes.json()) as {
      success?: boolean;
      data?: {profile?: FirestoreUserRecord & {createdAt?: string | null; updatedAt?: string | null}};
    };
    let profile = getJson.data?.profile;
    if (!getJson.success || !profile) return null;

    const cleanedPreferred = preferredDisplayName?.trim();
    if (cleanedPreferred && cleanedPreferred !== profile.displayName) {
      const putRes = await fetch(`${baseUrl}/api/v1/user/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          displayName: cleanedPreferred.slice(0, 100),
          photoURL: sanitizePhotoUrl(firebaseUser.photoURL),
        }),
      });
      if (putRes.ok) {
        const putJson = (await putRes.json()) as {
          success?: boolean;
          data?: {profile?: FirestoreUserRecord};
        };
        if (putJson.success && putJson.data?.profile) {
          profile = putJson.data.profile;
        }
      }
    }

    return {
      isNewUser: false,
      profile: {
        uid: profile.uid || firebaseUser.uid,
        displayName: sanitizeDisplayName(
          preferredDisplayName || profile.displayName,
          profile.email || resolveFirebaseUserEmail(firebaseUser)
        ),
        email: sanitizeEmail(profile.email || resolveFirebaseUserEmail(firebaseUser)),
        photoURL: sanitizePhotoUrl(profile.photoURL ?? firebaseUser.photoURL),
      },
    };
  } catch {
    return null;
  }
}

async function performUserProfileSync(
  firebaseUser: FirebaseUser,
  preferredDisplayName?: string
): Promise<SyncUserProfileResult> {
  const db = getFirebaseDb();
  const uid = firebaseUser.uid;
  const email = resolveFirebaseUserEmail(firebaseUser);
  const fallbackName = sanitizeDisplayName(
    preferredDisplayName || firebaseUser.displayName,
    email
  );
  const photoURL = sanitizePhotoUrl(firebaseUser.photoURL);

  if (!db) {
    return {
      isNewUser: false,
      profile: {
        uid,
        displayName: fallbackName,
        email,
        photoURL,
      },
    };
  }

  // Unverified Email/Password signups cannot write directly under strict firestore.rules
  // (which require email_verified == true). Sync through the authenticated backend Admin API cleanly.
  if (!firebaseUser.emailVerified) {
    const backendSynced = await syncUserProfileViaBackendFallback(
      firebaseUser,
      preferredDisplayName || firebaseUser.displayName || undefined
    );
    if (backendSynced) {
      return backendSynced;
    }
    return {
      isNewUser: false,
      profile: {
        uid,
        displayName: fallbackName,
        email,
        photoURL,
      },
    };
  }

  const userDocPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  let existingSnap;
  try {
    existingSnap = await getDoc(userRef);
  } catch (error) {
    const backendFallback = await syncUserProfileViaBackendFallback(
      firebaseUser,
      preferredDisplayName
    );
    if (backendFallback) return backendFallback;
    handleFirestoreError(error, OperationType.GET, userDocPath);
  }

  if (!existingSnap.exists()) {
    try {
      await setDoc(userRef, {
        uid,
        displayName: fallbackName,
        email,
        photoURL,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      return {
        isNewUser: true,
        profile: {
          uid,
          displayName: fallbackName,
          email,
          photoURL,
        },
      };
    } catch (createError) {
      let serverSnapAfterCreateError = null;
      try {
        serverSnapAfterCreateError = await getDocFromServer(userRef);
      } catch {
        serverSnapAfterCreateError = null;
      }

      if (!serverSnapAfterCreateError?.exists()) {
        const backendFallback = await syncUserProfileViaBackendFallback(
          firebaseUser,
          preferredDisplayName
        );
        if (backendFallback) {
          return {
            ...backendFallback,
            isNewUser: true,
          };
        }
        handleFirestoreError(createError, OperationType.CREATE, userDocPath);
      }
      existingSnap = serverSnapAfterCreateError;
    }
  }

  const existingData = existingSnap.data() as Partial<FirestoreUserRecord>;
  const resolvedEmail = sanitizeEmail(email || existingData.email);
  const resolvedDisplayName = sanitizeDisplayName(
    preferredDisplayName || existingData.displayName || fallbackName,
    resolvedEmail
  );
  const resolvedPhotoUrl =
    photoURL ?? sanitizePhotoUrl(existingData.photoURL ?? null);

  try {
    await updateDoc(userRef, {
      displayName: resolvedDisplayName,
      email: resolvedEmail,
      photoURL: resolvedPhotoUrl,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    const backendFallback = await syncUserProfileViaBackendFallback(
      firebaseUser,
      resolvedDisplayName
    );
    if (backendFallback) return backendFallback;
    handleFirestoreError(error, OperationType.UPDATE, userDocPath);
  }

  return {
    isNewUser: false,
    profile: {
      uid,
      displayName: resolvedDisplayName,
      email: resolvedEmail,
      photoURL: resolvedPhotoUrl,
    },
  };
}

export async function syncUserProfileOnLogin(
  firebaseUser: FirebaseUser,
  options?: {preferredDisplayName?: string}
): Promise<SyncUserProfileResult> {
  const uid = firebaseUser.uid;
  const preferredDisplayName = options?.preferredDisplayName?.trim();
  const cacheKey = preferredDisplayName ? `${uid}:${preferredDisplayName}` : uid;
  const existingPromise = inFlightSyncByUid.get(cacheKey);
  if (existingPromise) {
    return existingPromise;
  }

  const syncPromise = performUserProfileSync(firebaseUser, preferredDisplayName).finally(
    () => {
      if (inFlightSyncByUid.get(cacheKey) === syncPromise) {
        inFlightSyncByUid.delete(cacheKey);
      }
    }
  );

  inFlightSyncByUid.set(cacheKey, syncPromise);
  return syncPromise;
}

export async function updateFirestoreUserProfile(
  uid: string,
  updates: {
    displayName: string;
    email: string;
    photoURL?: string | null;
  }
): Promise<void> {
  const db = getFirebaseDb();
  const currentAuthUser = getFirebaseAuth()?.currentUser ?? null;
  const authEmail = currentAuthUser ? resolveFirebaseUserEmail(currentAuthUser) : '';
  const rawInputEmail = sanitizeEmail(updates.email);
  const sanitizedDisplayName = sanitizeDisplayName(
    updates.displayName,
    rawInputEmail || authEmail
  );
  const sanitizedPhotoUrl = sanitizePhotoUrl(updates.photoURL ?? null);

  // Route through authenticated backend API when unverified or when Firestore client write is unavailable
  const updateViaBackend = async (): Promise<boolean> => {
    const baseUrl = getConfiguredBackendBaseUrl();
    if (!baseUrl || !currentAuthUser) return false;
    try {
      const idToken = await currentAuthUser.getIdToken();
      if (!idToken) return false;
      const response = await fetch(`${baseUrl}/api/v1/user/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          displayName: sanitizedDisplayName,
          photoURL: sanitizedPhotoUrl,
        }),
      });
      return response.ok;
    } catch {
      return false;
    }
  };

  if (!db || (currentAuthUser && !currentAuthUser.emailVerified)) {
    const ok = await updateViaBackend();
    if (ok || !db) return;
  }

  const userDocPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  let existingSnap;
  try {
    existingSnap = await getDoc(userRef);
  } catch (error) {
    if (await updateViaBackend()) return;
    handleFirestoreError(error, OperationType.GET, userDocPath);
  }

  if (!existingSnap.exists()) {
    const emailForCreate = rawInputEmail.length >= 3 ? rawInputEmail : authEmail;
    try {
      await setDoc(userRef, {
        uid,
        displayName: sanitizedDisplayName,
        email: emailForCreate,
        photoURL: sanitizedPhotoUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      if (await updateViaBackend()) return;
      handleFirestoreError(error, OperationType.CREATE, userDocPath);
    }
    return;
  }

  const existingData = existingSnap.data() as Partial<FirestoreUserRecord>;
  const existingEmail = sanitizeEmail(existingData.email);
  const resolvedEmail =
    rawInputEmail.length >= 3
      ? rawInputEmail
      : existingEmail.length >= 3
        ? existingEmail
        : authEmail;

  try {
    await updateDoc(userRef, {
      displayName: sanitizedDisplayName,
      email: resolvedEmail,
      photoURL: sanitizedPhotoUrl,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (await updateViaBackend()) return;
    handleFirestoreError(error, OperationType.UPDATE, userDocPath);
  }
}
