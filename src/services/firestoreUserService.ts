import type {User as FirebaseUser} from 'firebase/auth';
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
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

export async function syncUserProfileOnLogin(
  firebaseUser: FirebaseUser
): Promise<SyncUserProfileResult> {
  const db = getFirebaseDb();
  const uid = firebaseUser.uid;
  const fallbackName =
    firebaseUser.displayName?.trim() ||
    firebaseUser.email?.split('@')[0] ||
    'JEENEX Creator';
  const email = firebaseUser.email?.trim() ?? '';
  const photoURL = firebaseUser.photoURL?.trim() || null;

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
        displayName: fallbackName.slice(0, 100),
        email: email.slice(0, 254),
        photoURL: photoURL ? photoURL.slice(0, 1000) : null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, userDocPath);
    }

    return {
      isNewUser: true,
      profile: {
        uid,
        displayName: fallbackName,
        email,
        photoURL,
      },
    };
  }

  const existingData = existingSnap.data() as Partial<FirestoreUserRecord>;
  const resolvedDisplayName =
    existingData.displayName?.trim() || fallbackName;

  try {
    await updateDoc(userRef, {
      displayName: resolvedDisplayName.slice(0, 100),
      email: (email || existingData.email || '').slice(0, 254),
      photoURL: photoURL ? photoURL.slice(0, 1000) : existingData.photoURL ?? null,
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
      email: email || existingData.email || '',
      photoURL: photoURL ?? existingData.photoURL ?? null,
    },
  };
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

  try {
    await updateDoc(userRef, {
      displayName: updates.displayName.trim().slice(0, 100),
      email: updates.email.trim().slice(0, 254),
      photoURL: updates.photoURL ? updates.photoURL.slice(0, 1000) : null,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userDocPath);
  }
}
