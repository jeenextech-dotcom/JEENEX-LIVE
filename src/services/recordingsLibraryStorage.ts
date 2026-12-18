import type {LocalRecordingItem} from '../types/app';

const RECORDINGS_DB_NAME = 'jeenex_live_recordings_v1';
const RECORDINGS_DB_VERSION = 1;
const META_STORE_NAME = 'recordings_meta';
const BLOB_STORE_NAME = 'recordings_blob';

export interface RecordingBlobEntry {
  id: string;
  userId: string;
  blob: Blob;
  updatedAt: string;
}

export interface RecordingsStorageOptions {
  indexedDbFactory?: IDBFactory | null;
  nowIso?: string;
}

export interface RecordingsStorageEstimate {
  supported: boolean;
  recordingCount: number;
  usedByUserBytes: number;
  browserUsageBytes: number | null;
  browserQuotaBytes: number | null;
}

function resolveIdbFactory(explicit?: IDBFactory | null): IDBFactory | null {
  if (explicit !== undefined) {
    return explicit;
  }
  if (typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && globalThis.indexedDB) {
    return globalThis.indexedDB;
  }
  return null;
}

function openRecordingsDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = idb.open(RECORDINGS_DB_NAME, RECORDINGS_DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      const metaStore = db.objectStoreNames.contains(META_STORE_NAME)
        ? request.transaction?.objectStore(META_STORE_NAME) ?? null
        : db.createObjectStore(META_STORE_NAME, {keyPath: 'id'});

      if (metaStore && !metaStore.indexNames.contains('userId')) {
        metaStore.createIndex('userId', 'userId', {unique: false});
      }

      if (!db.objectStoreNames.contains(BLOB_STORE_NAME)) {
        db.createObjectStore(BLOB_STORE_NAME, {keyPath: 'id'});
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Unable to open JEENEX LIVE Recordings Library database.'));
  });
}

function runStoreRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function awaitTxComplete(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

export function sanitizeDownloadFileName(title: string, mimeType: string): string {
  const safeBase =
    title
      .trim()
      .replace(/[^\p{L}\p{N}_-]+/gu, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'JEENEX_LIVE_16x9';
  const ext = mimeType.toLowerCase().includes('mp4') ? 'mp4' : 'webm';
  return `${safeBase}_16x9.${ext}`;
}

export async function saveFinalizedRecording(
  input: {
    meta: LocalRecordingItem;
    blob: Blob;
  },
  options: RecordingsStorageOptions = {}
): Promise<{ok: true; item: LocalRecordingItem} | {ok: false; errorMessage: string}> {
  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb) {
    return {
      ok: false,
      errorMessage: 'Browser IndexedDB storage is unavailable on this device.',
    };
  }

  if (!input.blob || input.blob.size === 0) {
    return {
      ok: false,
      errorMessage: 'Recorded video buffer was empty and could not be saved.',
    };
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const finalizedMeta: LocalRecordingItem = {
    ...input.meta,
    fileSizeBytes: input.blob.size,
    mimeType: input.blob.type || input.meta.mimeType || 'video/webm',
    fileName: sanitizeDownloadFileName(
      input.meta.title,
      input.blob.type || input.meta.mimeType || 'video/webm'
    ),
    status: 'saved',
    errorMessage: null,
  };

  let db: IDBDatabase | null = null;
  try {
    db = await openRecordingsDb(idb);
    const tx = db.transaction([META_STORE_NAME, BLOB_STORE_NAME], 'readwrite');
    const metaStore = tx.objectStore(META_STORE_NAME);
    const blobStore = tx.objectStore(BLOB_STORE_NAME);

    await runStoreRequest(metaStore.put(finalizedMeta));
    await runStoreRequest(
      blobStore.put({
        id: finalizedMeta.id,
        userId: finalizedMeta.userId,
        blob: input.blob,
        updatedAt: nowIso,
      } satisfies RecordingBlobEntry)
    );
    await awaitTxComplete(tx);
    return {ok: true, item: finalizedMeta};
  } catch (err) {
    return {
      ok: false,
      errorMessage:
        err instanceof Error
          ? err.message
          : 'Storage quota exceeded or IndexedDB write failed while saving recording.',
    };
  } finally {
    db?.close();
  }
}

export async function listUserRecordings(
  userId: string,
  options: RecordingsStorageOptions = {}
): Promise<LocalRecordingItem[]> {
  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb || !userId.trim()) return [];

  let db: IDBDatabase | null = null;
  try {
    db = await openRecordingsDb(idb);
    const tx = db.transaction(META_STORE_NAME, 'readonly');
    const store = tx.objectStore(META_STORE_NAME);
    const index = store.index('userId');
    const records = (await runStoreRequest(index.getAll(userId))) as
      | LocalRecordingItem[]
      | undefined;

    return (records ?? [])
      .filter((r) => r.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

export async function getRecordingBlob(
  recordingId: string,
  userId: string,
  options: RecordingsStorageOptions = {}
): Promise<Blob | null> {
  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb || !recordingId.trim()) return null;

  let db: IDBDatabase | null = null;
  try {
    db = await openRecordingsDb(idb);
    const tx = db.transaction(BLOB_STORE_NAME, 'readonly');
    const store = tx.objectStore(BLOB_STORE_NAME);
    const entry = (await runStoreRequest(store.get(recordingId))) as
      | RecordingBlobEntry
      | undefined;
    if (!entry || entry.userId !== userId) return null;
    return entry.blob;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function renameRecording(
  recordingId: string,
  userId: string,
  nextTitle: string,
  options: RecordingsStorageOptions = {}
): Promise<LocalRecordingItem | null> {
  const cleanTitle = nextTitle.trim();
  if (!cleanTitle || !recordingId.trim()) return null;

  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb) return null;

  let db: IDBDatabase | null = null;
  try {
    db = await openRecordingsDb(idb);
    const tx = db.transaction(META_STORE_NAME, 'readwrite');
    const store = tx.objectStore(META_STORE_NAME);
    const existing = (await runStoreRequest(store.get(recordingId))) as
      | LocalRecordingItem
      | undefined;
    if (!existing || existing.userId !== userId) return null;

    const updated: LocalRecordingItem = {
      ...existing,
      title: cleanTitle,
      fileName: sanitizeDownloadFileName(cleanTitle, existing.mimeType),
    };
    await runStoreRequest(store.put(updated));
    await awaitTxComplete(tx);
    return updated;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function deleteRecording(
  recordingId: string,
  userId: string,
  options: RecordingsStorageOptions = {}
): Promise<boolean> {
  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb || !recordingId.trim()) return false;

  let db: IDBDatabase | null = null;
  try {
    db = await openRecordingsDb(idb);
    const tx = db.transaction([META_STORE_NAME, BLOB_STORE_NAME], 'readwrite');
    const metaStore = tx.objectStore(META_STORE_NAME);
    const blobStore = tx.objectStore(BLOB_STORE_NAME);

    const existing = (await runStoreRequest(metaStore.get(recordingId))) as
      | LocalRecordingItem
      | undefined;
    if (!existing || existing.userId !== userId) return false;

    await runStoreRequest(metaStore.delete(recordingId));
    await runStoreRequest(blobStore.delete(recordingId));
    await awaitTxComplete(tx);
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

export async function getRecordingsStorageEstimate(
  userId: string,
  options: RecordingsStorageOptions = {}
): Promise<RecordingsStorageEstimate> {
  const recordings = await listUserRecordings(userId, options);
  const usedByUserBytes = recordings.reduce(
    (sum, item) => sum + (item.fileSizeBytes || 0),
    0
  );

  let browserUsageBytes: number | null = null;
  let browserQuotaBytes: number | null = null;
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.storage &&
      typeof navigator.storage.estimate === 'function'
    ) {
      const est = await navigator.storage.estimate();
      browserUsageBytes = typeof est.usage === 'number' ? est.usage : null;
      browserQuotaBytes = typeof est.quota === 'number' ? est.quota : null;
    }
  } catch {
    // Ignore restricted quota telemetry
  }

  return {
    supported: Boolean(resolveIdbFactory(options.indexedDbFactory)),
    recordingCount: recordings.length,
    usedByUserBytes,
    browserUsageBytes,
    browserQuotaBytes,
  };
}
