import type {PlatformId} from '../types/app';
import type {
  FacebookContentPayload,
  InstagramContentPayload,
  ThumbnailReference,
  VideoFileReference,
  YouTubeContentPayload,
} from '../types/publishing';
import type {ManualPlatformEdits} from '../utils/uploadFormCopyAll';

const DRAFT_DB_NAME = 'jeenex_live_upload_drafts_v1';
const DRAFT_DB_VERSION = 1;
const DRAFT_STORE_NAME = 'upload_drafts';
const LOCAL_STORAGE_PREFIX = 'jeenex_live_upload_draft_v1_';

export type UploadDraftModeType = 'video' | 'short';

export interface UploadFormDraftRecord {
  version: 1;
  draftKey: string;
  userId: string;
  modeType: UploadDraftModeType;
  updatedAtMs: number;
  sessionIdempotencyKey: string;
  videoReference: VideoFileReference | null;
  thumbnailReference: ThumbnailReference | null;
  commonTitle: string;
  commonDescription: string;
  commonTags: string[];
  pendingTagInput: string;
  manualEdits: ManualPlatformEdits;
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
  scheduleEnabled: boolean;
  scheduleDate: string;
  scheduleTime: string;
  scheduleTimezone: string;
  scheduleTargets: Record<PlatformId, boolean>;
}

export interface UploadDraftStorageOptions {
  indexedDbFactory?: IDBFactory | null;
  localStorageRef?: Storage | null;
}

export function buildUploadDraftKey(
  userId: string,
  modeType: UploadDraftModeType
): string {
  const safeUser = (userId || 'anonymous').trim().replace(/[^a-zA-Z0-9_.-]/g, '_');
  return `${safeUser}__${modeType}`;
}

function buildLocalStorageKey(
  userId: string,
  modeType: UploadDraftModeType
): string {
  return `${LOCAL_STORAGE_PREFIX}${buildUploadDraftKey(userId, modeType)}`;
}

function resolveIdbFactory(explicit?: IDBFactory | null): IDBFactory | null {
  if (explicit !== undefined) return explicit;
  if (
    typeof globalThis !== 'undefined' &&
    'indexedDB' in globalThis &&
    globalThis.indexedDB
  ) {
    return globalThis.indexedDB;
  }
  return null;
}

function resolveLocalStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function openDraftDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = idb.open(DRAFT_DB_NAME, DRAFT_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DRAFT_STORE_NAME)) {
        db.createObjectStore(DRAFT_STORE_NAME, {keyPath: 'draftKey'});
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Unable to open upload drafts IndexedDB.'));
  });
}

function isValidDraftRecord(value: unknown): value is UploadFormDraftRecord {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<UploadFormDraftRecord>;
  return (
    candidate.version === 1 &&
    typeof candidate.draftKey === 'string' &&
    typeof candidate.userId === 'string' &&
    (candidate.modeType === 'video' || candidate.modeType === 'short') &&
    typeof candidate.updatedAtMs === 'number' &&
    Number.isFinite(candidate.updatedAtMs)
  );
}

function readLocalDraftBackup(
  userId: string,
  modeType: UploadDraftModeType,
  storage: Storage | null
): UploadFormDraftRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(buildLocalStorageKey(userId, modeType));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidDraftRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveUploadDraftSync(
  draft: UploadFormDraftRecord,
  options: Pick<UploadDraftStorageOptions, 'localStorageRef'> = {}
): boolean {
  const storage = resolveLocalStorage(options.localStorageRef);
  if (!storage) return false;
  try {
    const existing = readLocalDraftBackup(draft.userId, draft.modeType, storage);
    if (existing && existing.updatedAtMs > draft.updatedAtMs) {
      return false;
    }
    storage.setItem(
      buildLocalStorageKey(draft.userId, draft.modeType),
      JSON.stringify(draft)
    );
    return true;
  } catch {
    return false;
  }
}

export async function saveUploadDraft(
  draft: UploadFormDraftRecord,
  options: UploadDraftStorageOptions = {}
): Promise<boolean> {
  const savedLocal = saveUploadDraftSync(draft, options);
  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb) {
    return savedLocal;
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openDraftDb(idb);
    const savedIdb = await new Promise<boolean>((resolve, reject) => {
      const tx = db!.transaction(DRAFT_STORE_NAME, 'readwrite');
      const store = tx.objectStore(DRAFT_STORE_NAME);
      const getReq = store.get(draft.draftKey);
      let wrote = false;

      getReq.onsuccess = () => {
        const existing = getReq.result as unknown;
        if (isValidDraftRecord(existing) && existing.updatedAtMs > draft.updatedAtMs) {
          wrote = false;
          return;
        }
        store.put(draft);
        wrote = true;
      };
      getReq.onerror = () =>
        reject(getReq.error ?? new Error('Unable to inspect existing upload draft.'));
      tx.oncomplete = () => resolve(wrote);
      tx.onerror = () =>
        reject(tx.error ?? new Error('Unable to save upload draft to IndexedDB.'));
      tx.onabort = () =>
        reject(tx.error ?? new Error('Upload draft save transaction aborted.'));
    });
    return savedIdb || savedLocal;
  } catch {
    return savedLocal;
  } finally {
    db?.close();
  }
}

export async function loadUploadDraft(
  userId: string,
  modeType: UploadDraftModeType,
  options: UploadDraftStorageOptions = {}
): Promise<UploadFormDraftRecord | null> {
  const storage = resolveLocalStorage(options.localStorageRef);
  const localDraft = readLocalDraftBackup(userId, modeType, storage);
  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb) {
    return localDraft;
  }

  let db: IDBDatabase | null = null;
  let idbDraft: UploadFormDraftRecord | null = null;
  try {
    db = await openDraftDb(idb);
    const draftKey = buildUploadDraftKey(userId, modeType);
    idbDraft = await new Promise<UploadFormDraftRecord | null>((resolve, reject) => {
      const tx = db!.transaction(DRAFT_STORE_NAME, 'readonly');
      const store = tx.objectStore(DRAFT_STORE_NAME);
      const req = store.get(draftKey);
      req.onsuccess = () => {
        const raw = req.result as unknown;
        resolve(isValidDraftRecord(raw) ? raw : null);
      };
      req.onerror = () =>
        reject(req.error ?? new Error('Unable to read upload draft from IndexedDB.'));
    });
  } catch {
    idbDraft = null;
  } finally {
    db?.close();
  }

  if (idbDraft && localDraft) {
    return localDraft.updatedAtMs > idbDraft.updatedAtMs ? localDraft : idbDraft;
  }
  return idbDraft ?? localDraft;
}

export async function clearUploadDraft(
  userId: string,
  modeType: UploadDraftModeType,
  options: UploadDraftStorageOptions = {}
): Promise<void> {
  const storage = resolveLocalStorage(options.localStorageRef);
  if (storage) {
    try {
      storage.removeItem(buildLocalStorageKey(userId, modeType));
    } catch {
      // ignore storage errors
    }
  }

  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb) return;

  let db: IDBDatabase | null = null;
  try {
    db = await openDraftDb(idb);
    const draftKey = buildUploadDraftKey(userId, modeType);
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(DRAFT_STORE_NAME, 'readwrite');
      const store = tx.objectStore(DRAFT_STORE_NAME);
      store.delete(draftKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Unable to clear upload draft from IndexedDB.'));
      tx.onabort = () =>
        reject(tx.error ?? new Error('Upload draft clear transaction aborted.'));
    });
  } catch {
    // ignore IndexedDB delete errors
  } finally {
    db?.close();
  }
}

export function hasMeaningfulUploadDraftContent(input: {
  videoReference: VideoFileReference | null;
  thumbnailReference: ThumbnailReference | null;
  commonTitle: string;
  commonDescription: string;
  pendingTagInput: string;
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
  scheduleEnabled: boolean;
}): boolean {
  return Boolean(
    input.videoReference ||
      input.thumbnailReference ||
      input.commonTitle.trim() ||
      input.commonDescription.trim() ||
      input.pendingTagInput.trim() ||
      input.youtubeContent.title.trim() ||
      input.youtubeContent.description.trim() ||
      (input.facebookContent.title ?? '').trim() ||
      input.facebookContent.caption.trim() ||
      input.instagramContent.caption.trim() ||
      input.scheduleEnabled
  );
}
