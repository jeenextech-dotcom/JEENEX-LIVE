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

async function performUserProfileSync(
  firebaseUser: FirebaseUser
): Promise<SyncUserProfileResult> {
  const db = getFirebaseDb();
  const uid = firebaseUser.uid;
  const email = resolveFirebaseUserEmail(firebaseUser);
  const fallbackName = sanitizeDisplayName(firebaseUser.displayName, email);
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

  const userDocPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  let existingSnap;
  try {
    existingSnap = await getDoc(userRef);
  } catch (error) {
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
        handleFirestoreError(createError, OperationType.CREATE, userDocPath);
      }
      existingSnap = serverSnapAfterCreateError;
    }
  }

  const existingData = existingSnap.data() as Partial<FirestoreUserRecord>;
  const resolvedEmail = sanitizeEmail(email || existingData.email);
  const resolvedDisplayName = sanitizeDisplayName(
    existingData.displayName || fallbackName,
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
  firebaseUser: FirebaseUser
): Promise<SyncUserProfileResult> {
  const uid = firebaseUser.uid;
  const existingPromise = inFlightSyncByUid.get(uid);
  if (existingPromise) {
    return existingPromise;
  }

  const syncPromise = performUserProfileSync(firebaseUser).finally(() => {
    if (inFlightSyncByUid.get(uid) === syncPromise) {
      inFlightSyncByUid.delete(uid);
    }
  });

  inFlightSyncByUid.set(uid, syncPromise);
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
  if (!db) return;

  const userDocPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);
  const currentAuthUser = getFirebaseAuth()?.currentUser ?? null;
  const authEmail = currentAuthUser ? resolveFirebaseUserEmail(currentAuthUser) : '';
  const rawInputEmail = sanitizeEmail(updates.email);
  const sanitizedDisplayName = sanitizeDisplayName(
    updates.displayName,
    rawInputEmail || authEmail
  );
  const sanitizedPhotoUrl = sanitizePhotoUrl(updates.photoURL ?? null);

  let existingSnap;
  try {
    existingSnap = await getDoc(userRef);
  } catch (error) {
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
    handleFirestoreError(error, OperationType.UPDATE, userDocPath);
  }
}
