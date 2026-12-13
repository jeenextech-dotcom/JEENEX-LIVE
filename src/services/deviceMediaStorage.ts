const DB_NAME = 'jeenex_live_device_media_v1';
const DB_VERSION = 1;
const STORE_NAME = 'device_media';

export interface DeviceMediaRecord {
  mediaId: string;
  userId: string;
  kind: 'video' | 'thumbnail';
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  blob: Blob;
  linkedJobId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SaveDeviceMediaInput {
  userId: string;
  kind: 'video' | 'thumbnail';
  file: Blob & {name?: string};
  fileName?: string;
  linkedJobId?: string | null;
  mediaId?: string;
}

export interface SaveDeviceMediaResult {
  mediaId: string | null;
  storedInIndexedDb: boolean;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  errorMessage?: string;
}

export interface DeviceStorageEstimate {
  supported: boolean;
  itemCount: number;
  usedByUserBytes: number;
  browserUsageBytes: number | null;
  browserQuotaBytes: number | null;
}

export interface DeviceMediaStorageOptions {
  indexedDbFactory?: IDBFactory | null;
  nowIso?: string;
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

export function isDeviceIndexedDbSupported(explicit?: IDBFactory | null): boolean {
  return Boolean(resolveIdbFactory(explicit));
}

function generateDeviceMediaId(kind: 'video' | 'thumbnail'): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `dev_${kind}_${randomPart}`;
}

function openDeviceMediaDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = idb.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      const store = db.objectStoreNames.contains(STORE_NAME)
        ? request.transaction?.objectStore(STORE_NAME) ?? null
        : db.createObjectStore(STORE_NAME, {keyPath: 'mediaId'});

      if (store) {
        if (!store.indexNames.contains('userId')) {
          store.createIndex('userId', 'userId', {unique: false});
        }
        if (!store.indexNames.contains('linkedJobId')) {
          store.createIndex('linkedJobId', 'linkedJobId', {unique: false});
        }
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Unable to open browser IndexedDB storage.'));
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

export async function saveDeviceMediaFile(
  input: SaveDeviceMediaInput,
  options: DeviceMediaStorageOptions = {}
): Promise<SaveDeviceMediaResult> {
  const fileName = input.fileName || input.file.name || `${input.kind}_media`;
  const mimeType =
    input.file.type || (input.kind === 'video' ? 'video/mp4' : 'image/jpeg');
  const fileSizeBytes = input.file.size;

  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb) {
    return {
      mediaId: null,
      storedInIndexedDb: false,
      fileName,
      mimeType,
      fileSizeBytes,
      errorMessage: 'Browser IndexedDB storage is not available in this context.',
    };
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const mediaId = input.mediaId ?? generateDeviceMediaId(input.kind);
  let db: IDBDatabase | null = null;

  try {
    db = await openDeviceMediaDb(idb);
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const record: DeviceMediaRecord = {
      mediaId,
      userId: input.userId,
      kind: input.kind,
      fileName,
      mimeType,
      fileSizeBytes,
      blob: input.file,
      linkedJobId: input.linkedJobId ?? null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await runStoreRequest(store.put(record));
    await awaitTxComplete(tx);

    return {
      mediaId,
      storedInIndexedDb: true,
      fileName,
      mimeType,
      fileSizeBytes,
    };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'Browser storage quota exceeded or IndexedDB write blocked.';
    return {
      mediaId: null,
      storedInIndexedDb: false,
      fileName,
      mimeType,
      fileSizeBytes,
      errorMessage: message,
    };
  } finally {
    db?.close();
  }
}

export async function getDeviceMediaRecord(
  mediaId: string | null | undefined,
  userId?: string,
  options: DeviceMediaStorageOptions = {}
): Promise<DeviceMediaRecord | null> {
  const trimmedId = mediaId?.trim();
  if (!trimmedId) return null;

  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb) return null;

  let db: IDBDatabase | null = null;
  try {
    db = await openDeviceMediaDb(idb);
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const record = (await runStoreRequest(store.get(trimmedId))) as
      | DeviceMediaRecord
      | undefined;
    if (!record) return null;
    if (userId && record.userId !== userId) return null;
    return record;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function linkDeviceMediaToJob(
  userId: string,
  mediaIds: Array<string | null | undefined>,
  jobId: string,
  options: DeviceMediaStorageOptions = {}
): Promise<void> {
  const uniqueIds = Array.from(
    new Set(mediaIds.map((id) => id?.trim() ?? '').filter(Boolean))
  );
  if (uniqueIds.length === 0) return;

  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb) return;

  const nowIso = options.nowIso ?? new Date().toISOString();
  let db: IDBDatabase | null = null;
  try {
    db = await openDeviceMediaDb(idb);
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);

    for (const mediaId of uniqueIds) {
      const existing = (await runStoreRequest(store.get(mediaId))) as
        | DeviceMediaRecord
        | undefined;
      if (existing && existing.userId === userId) {
        await runStoreRequest(
          store.put({
            ...existing,
            linkedJobId: jobId,
            updatedAt: nowIso,
          })
        );
      }
    }
    await awaitTxComplete(tx);
  } catch {
    // Non-fatal: metadata in Firestore/localStorage still remains intact
  } finally {
    db?.close();
  }
}

export async function getDeviceMediaByJobId(
  userId: string,
  jobId: string,
  options: DeviceMediaStorageOptions = {}
): Promise<{
  video: DeviceMediaRecord | null;
  thumbnail: DeviceMediaRecord | null;
}> {
  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb || !jobId.trim()) {
    return {video: null, thumbnail: null};
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openDeviceMediaDb(idb);
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const index = store.index('linkedJobId');
    const records = (await runStoreRequest(index.getAll(jobId))) as
      | DeviceMediaRecord[]
      | undefined;

    const owned = (records ?? []).filter((r) => r.userId === userId);
    const video = owned.find((r) => r.kind === 'video') ?? null;
    const thumbnail = owned.find((r) => r.kind === 'thumbnail') ?? null;
    return {video, thumbnail};
  } catch {
    return {video: null, thumbnail: null};
  } finally {
    db?.close();
  }
}

export async function deleteDeviceMediaRecord(
  mediaId: string | null | undefined,
  userId?: string,
  options: DeviceMediaStorageOptions = {}
): Promise<boolean> {
  const trimmedId = mediaId?.trim();
  if (!trimmedId) return false;

  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb) return false;

  let db: IDBDatabase | null = null;
  try {
    db = await openDeviceMediaDb(idb);
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const existing = (await runStoreRequest(store.get(trimmedId))) as
      | DeviceMediaRecord
      | undefined;
    if (!existing) return false;
    if (userId && existing.userId !== userId) return false;

    await runStoreRequest(store.delete(trimmedId));
    await awaitTxComplete(tx);
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

export async function getDeviceMediaStorageEstimate(
  userId: string,
  options: DeviceMediaStorageOptions = {}
): Promise<DeviceStorageEstimate> {
  const idb = resolveIdbFactory(options.indexedDbFactory);
  if (!idb) {
    return {
      supported: false,
      itemCount: 0,
      usedByUserBytes: 0,
      browserUsageBytes: null,
      browserQuotaBytes: null,
    };
  }

  let itemCount = 0;
  let usedByUserBytes = 0;
  let db: IDBDatabase | null = null;

  try {
    db = await openDeviceMediaDb(idb);
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const index = store.index('userId');
    const records = (await runStoreRequest(index.getAll(userId))) as
      | DeviceMediaRecord[]
      | undefined;

    for (const item of records ?? []) {
      itemCount += 1;
      usedByUserBytes += item.fileSizeBytes || 0;
    }
  } catch {
    // Keep zero counts on failure
  } finally {
    db?.close();
  }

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
    // Ignore storage quota estimate restrictions
  }

  return {
    supported: true,
    itemCount,
    usedByUserBytes,
    browserUsageBytes,
    browserQuotaBytes,
  };
}

export function createFileFromDeviceMediaRecord(record: DeviceMediaRecord): File {
  if (record.blob instanceof File) {
    return record.blob;
  }
  return new File([record.blob], record.fileName, {
    type: record.mimeType,
  });
}
