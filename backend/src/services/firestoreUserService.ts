import {FieldValue, Timestamp} from 'firebase-admin/firestore';
import {getFirebaseAdminDb} from '../config/firebaseAdmin.js';
import type {AuthenticatedFirebaseUser} from '../middleware/firebaseAuth.js';

export interface UserProfileDto {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

function toIsoString(value: unknown): string | null {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'string') {
    return value;
  }
  return null;
}

function mapDocToDto(
  uid: string,
  data: Record<string, unknown>
): UserProfileDto {
  return {
    uid: typeof data.uid === 'string' ? data.uid : uid,
    displayName:
      typeof data.displayName === 'string' ? data.displayName : 'JEENEX Creator',
    email: typeof data.email === 'string' ? data.email : '',
    photoURL: typeof data.photoURL === 'string' ? data.photoURL : null,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export async function getOrCreateFirestoreUserProfile(
  authUser: AuthenticatedFirebaseUser
): Promise<UserProfileDto> {
  const db = getFirebaseAdminDb();
  const userRef = db.collection('users').doc(authUser.uid);
  const snapshot = await userRef.get();

  if (!snapshot.exists) {
    const initialDisplayName =
      authUser.name?.trim() ||
      authUser.email?.split('@')[0] ||
      'JEENEX Creator';
    const initialEmail = authUser.email?.trim() ?? '';
    const initialPhotoUrl = authUser.picture?.trim() || null;

    await userRef.set({
      uid: authUser.uid,
      displayName: initialDisplayName.slice(0, 100),
      email: initialEmail.slice(0, 254),
      photoURL: initialPhotoUrl ? initialPhotoUrl.slice(0, 1000) : null,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    await db.collection('audit_logs').add({
      userId: authUser.uid,
      action: 'USER_PROFILE_CREATED',
      timestamp: FieldValue.serverTimestamp(),
      metadata: {
        source: 'backend_api',
      },
    });

    const created = await userRef.get();
    return mapDocToDto(authUser.uid, created.data() ?? {});
  }

  return mapDocToDto(authUser.uid, snapshot.data() ?? {});
}

export async function updateFirestoreUserProfile(
  authUser: AuthenticatedFirebaseUser,
  updates: {
    displayName: string;
    photoURL?: string | null;
  }
): Promise<UserProfileDto> {
  const db = getFirebaseAdminDb();
  const userRef = db.collection('users').doc(authUser.uid);
  const snapshot = await userRef.get();

  const sanitizedDisplayName = updates.displayName.trim().slice(0, 100);
  const sanitizedPhotoUrl =
    updates.photoURL === undefined
      ? undefined
      : updates.photoURL
        ? updates.photoURL.trim().slice(0, 1000)
        : null;

  if (!snapshot.exists) {
    await userRef.set({
      uid: authUser.uid,
      displayName: sanitizedDisplayName,
      email: (authUser.email ?? '').trim().slice(0, 254),
      photoURL:
        sanitizedPhotoUrl !== undefined
          ? sanitizedPhotoUrl
          : authUser.picture?.trim() || null,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  } else {
    const patch: Record<string, unknown> = {
      displayName: sanitizedDisplayName,
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (sanitizedPhotoUrl !== undefined) {
      patch.photoURL = sanitizedPhotoUrl;
    }
    await userRef.update(patch);
  }

  await db.collection('audit_logs').add({
    userId: authUser.uid,
    action: 'USER_PROFILE_UPDATED',
    timestamp: FieldValue.serverTimestamp(),
    metadata: {
      source: 'backend_api',
      updatedFields:
        sanitizedPhotoUrl !== undefined
          ? ['displayName', 'photoURL']
          : ['displayName'],
    },
  });

  const updated = await userRef.get();
  return mapDocToDto(authUser.uid, updated.data() ?? {});
}
