import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createFileFromDeviceMediaRecord,
  deleteDeviceMediaRecord,
  getDeviceMediaByJobId,
  getDeviceMediaRecord,
  getDeviceMediaStorageEstimate,
  isDeviceIndexedDbSupported,
  linkDeviceMediaToJob,
  saveDeviceMediaFile,
} from '../src/services/deviceMediaStorage.ts';
import {validatePublishingClient} from '../src/services/mediaValidationService.ts';
import type {PlatformAccount, PlatformId} from '../src/types/app.ts';
import type {VideoFileReference} from '../src/types/publishing.ts';

function createMockIndexedDbFactory(): IDBFactory {
  const databases = new Map<string, Map<string, Map<string, Record<string, unknown>>>>();

  function makeRequest<T>(executor: () => T): IDBRequest<T> {
    const req = {
      result: undefined as unknown as T,
      error: null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    } as unknown as IDBRequest<T>;

    queueMicrotask(() => {
      try {
        (req as unknown as {result: T}).result = executor();
        req.onsuccess?.(new Event('success'));
      } catch (err) {
        (req as unknown as {error: DOMException}).error = err as DOMException;
        req.onerror?.(new Event('error'));
      }
    });
    return req;
  }

  return {
    open(name: string) {
      let dbStores = databases.get(name);
      const isNew = !dbStores;
      if (!dbStores) {
        dbStores = new Map();
        databases.set(name, dbStores);
      }

      const openReq = {
        result: null as unknown as IDBDatabase,
        error: null,
        transaction: null as unknown as IDBTransaction,
        onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
      } as unknown as IDBOpenDBRequest;

      const storeIndexes = new Map<string, Set<string>>();

      function getStoreMap(storeName: string): Map<string, Record<string, unknown>> {
        let map = dbStores!.get(storeName);
        if (!map) {
          map = new Map();
          dbStores!.set(storeName, map);
        }
        return map;
      }

      function createObjectStoreApi(storeName: string): IDBObjectStore {
        const indexSet = storeIndexes.get(storeName) ?? new Set<string>();
        storeIndexes.set(storeName, indexSet);

        return {
          indexNames: {
            contains: (idxName: string) => indexSet.has(idxName),
          } as unknown as DOMStringList,
          createIndex(idxName: string) {
            indexSet.add(idxName);
            return {} as IDBIndex;
          },
          put(value: Record<string, unknown>) {
            return makeRequest(() => {
              const key = String(value.mediaId);
              getStoreMap(storeName).set(key, {...value});
              return key;
            });
          },
          get(key: string) {
            return makeRequest(() => getStoreMap(storeName).get(String(key)));
          },
          delete(key: string) {
            return makeRequest(() => {
              getStoreMap(storeName).delete(String(key));
              return undefined;
            });
          },
          index(idxName: string) {
            return {
              getAll(query: string) {
                return makeRequest(() =>
                  Array.from(getStoreMap(storeName).values()).filter(
                    (row) => row[idxName] === query
                  )
                );
              },
            } as unknown as IDBIndex;
          },
        } as unknown as IDBObjectStore;
      }

      const dbApi = {
        objectStoreNames: {
          contains: (storeName: string) => dbStores!.has(storeName),
        } as unknown as DOMStringList,
        createObjectStore(storeName: string) {
          getStoreMap(storeName);
          return createObjectStoreApi(storeName);
        },
        transaction(storeName: string) {
          const tx = {
            error: null,
            oncomplete: null as ((ev: Event) => void) | null,
            onerror: null as ((ev: Event) => void) | null,
            onabort: null as ((ev: Event) => void) | null,
            objectStore: (nameToOpen: string) => createObjectStoreApi(nameToOpen || storeName),
          } as unknown as IDBTransaction;

          setTimeout(() => {
            tx.oncomplete?.(new Event('complete'));
          }, 0);
          return tx;
        },
        close() {
          // no-op in memory mock
        },
      } as unknown as IDBDatabase;

      queueMicrotask(() => {
        (openReq as unknown as {result: IDBDatabase}).result = dbApi;
        if (isNew) {
          openReq.onupgradeneeded?.(new Event('upgradeneeded') as IDBVersionChangeEvent);
        }
        openReq.onsuccess?.(new Event('success'));
      });

      return openReq;
    },
  } as unknown as IDBFactory;
}

const CONNECTED_PLATFORMS: Record<PlatformId, PlatformAccount> = {
  youtube: {
    id: 'youtube',
    name: 'YouTube',
    status: 'connected',
    handle: '@jeenex',
    followersLabel: '10K',
    scopes: ['youtube.upload'],
  },
  facebook: {
    id: 'facebook',
    name: 'Facebook',
    status: 'connected',
    handle: 'JEENEX Page',
    followersLabel: '5K',
    scopes: ['pages_manage_posts'],
  },
  instagram: {
    id: 'instagram',
    name: 'Instagram',
    status: 'connected',
    handle: '@jeenex_ig',
    followersLabel: '8K',
    scopes: ['instagram_content_publish'],
  },
};

test('saves, reads, links to job, estimates usage, and deletes device media in IndexedDB', async () => {
  const idb = createMockIndexedDbFactory();
  assert.equal(isDeviceIndexedDbSupported(idb), true);
  assert.equal(isDeviceIndexedDbSupported(null), false);

  const videoBlob = new File([new Uint8Array(1024)], 'reel-clip.mp4', {type: 'video/mp4'});
  const thumbBlob = new File([new Uint8Array(256)], 'cover.jpg', {type: 'image/jpeg'});

  const savedVideo = await saveDeviceMediaFile(
    {
      userId: 'user_1',
      kind: 'video',
      file: videoBlob,
    },
    {indexedDbFactory: idb, nowIso: '2026-12-11T10:00:00.000Z'}
  );
  assert.equal(savedVideo.storedInIndexedDb, true);
  assert.ok(savedVideo.mediaId?.startsWith('dev_video_'));
  assert.equal(savedVideo.fileSizeBytes, 1024);

  const savedThumb = await saveDeviceMediaFile(
    {
      userId: 'user_1',
      kind: 'thumbnail',
      file: thumbBlob,
    },
    {indexedDbFactory: idb, nowIso: '2026-12-11T10:00:01.000Z'}
  );
  assert.equal(savedThumb.storedInIndexedDb, true);
  assert.ok(savedThumb.mediaId?.startsWith('dev_thumbnail_'));

  // Cross-user isolation check
  assert.equal(
    await getDeviceMediaRecord(savedVideo.mediaId, 'other_user', {indexedDbFactory: idb}),
    null
  );

  const fetchedVideo = await getDeviceMediaRecord(savedVideo.mediaId, 'user_1', {
    indexedDbFactory: idb,
  });
  assert.ok(fetchedVideo);
  assert.equal(fetchedVideo.fileName, 'reel-clip.mp4');
  const restoredFile = createFileFromDeviceMediaRecord(fetchedVideo);
  assert.equal(restoredFile.name, 'reel-clip.mp4');
  assert.equal(restoredFile.size, 1024);

  // Link to a job and retrieve by jobId
  await linkDeviceMediaToJob(
    'user_1',
    [savedVideo.mediaId, savedThumb.mediaId],
    'job_abc',
    {indexedDbFactory: idb}
  );
  const byJob = await getDeviceMediaByJobId('user_1', 'job_abc', {indexedDbFactory: idb});
  assert.equal(byJob.video?.mediaId, savedVideo.mediaId);
  assert.equal(byJob.thumbnail?.mediaId, savedThumb.mediaId);

  // Storage estimate for user
  const estimate = await getDeviceMediaStorageEstimate('user_1', {indexedDbFactory: idb});
  assert.equal(estimate.supported, true);
  assert.equal(estimate.itemCount, 2);
  assert.equal(estimate.usedByUserBytes, 1280);

  // Delete video and verify cleared state returns null gracefully
  const deleted = await deleteDeviceMediaRecord(savedVideo.mediaId, 'user_1', {
    indexedDbFactory: idb,
  });
  assert.equal(deleted, true);
  assert.equal(
    await getDeviceMediaRecord(savedVideo.mediaId, 'user_1', {indexedDbFactory: idb}),
    null
  );
});

test('handles unavailable IndexedDB gracefully without throwing', async () => {
  const blob = new Blob(['demo'], {type: 'video/mp4'});
  const result = await saveDeviceMediaFile(
    {userId: 'user_1', kind: 'video', file: blob, fileName: 'clip.mp4'},
    {indexedDbFactory: null}
  );
  assert.equal(result.storedInIndexedDb, false);
  assert.equal(result.mediaId, null);
  assert.match(result.errorMessage ?? '', /IndexedDB/i);
});

test('allows YouTube & Facebook with device-only storage while requiring public HTTPS URL for automatic Instagram publishing', () => {
  const deviceOnlyVideo: VideoFileReference = {
    fileName: 'short.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: 5_000_000,
    durationSeconds: 30,
    width: 1080,
    height: 1920,
    aspectRatio: '9:16',
    storageProvider: 'local_device_reference',
    deviceMediaId: 'dev_video_123',
    temporaryMediaUrl: null,
  };

  // YouTube + Facebook work with local device IndexedDB reference
  const ytFbResult = validatePublishingClient({
    sourceType: 'short',
    video: deviceOnlyVideo,
    platforms: CONNECTED_PLATFORMS,
    youtubeContent: {
      enabled: true,
      title: 'Device stored short',
      description: 'Testing device storage',
      tags: [],
      privacyStatus: 'public',
      categoryId: '22',
      publishingType: 'short',
    },
    facebookContent: {
      enabled: true,
      title: 'FB Reel',
      caption: 'Testing device storage',
      privacyStatus: 'public',
      publishingType: 'reel',
    },
    instagramContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      publishingType: 'reel',
      shareToFeed: true,
    },
  });
  assert.equal(ytFbResult.valid, true);
  assert.equal(ytFbResult.checks.youtube.valid, true);
  assert.equal(ytFbResult.checks.facebook.valid, true);

  // Instagram must NOT pass validation with only IndexedDB/local_device_reference
  const igMissingUrl = validatePublishingClient({
    sourceType: 'short',
    video: deviceOnlyVideo,
    platforms: CONNECTED_PLATFORMS,
    youtubeContent: {
      enabled: false,
      title: '',
      description: '',
      tags: [],
      privacyStatus: 'public',
      categoryId: '22',
      publishingType: 'short',
    },
    facebookContent: {
      enabled: false,
      title: '',
      caption: '',
      privacyStatus: 'public',
      publishingType: 'reel',
    },
    instagramContent: {
      enabled: true,
      caption: 'IG Reel',
      hashtags: ['#live'],
      publishingType: 'reel',
      shareToFeed: true,
    },
  });
  assert.equal(igMissingUrl.valid, false);
  assert.equal(igMissingUrl.checks.instagram.valid, false);
  assert.match(
    igMissingUrl.checks.instagram.errors.join(' '),
    /Browser IndexedDB storage alone cannot be fetched by Instagram servers/i
  );

  // Instagram passes once a public HTTPS temporaryMediaUrl is supplied
  const igWithHttpsUrl = validatePublishingClient({
    sourceType: 'short',
    video: {
      ...deviceOnlyVideo,
      storageProvider: 'external_url',
      temporaryMediaUrl: 'https://cdn.example.com/reel.mp4',
    },
    platforms: CONNECTED_PLATFORMS,
    youtubeContent: {
      enabled: false,
      title: '',
      description: '',
      tags: [],
      privacyStatus: 'public',
      categoryId: '22',
      publishingType: 'short',
    },
    facebookContent: {
      enabled: false,
      title: '',
      caption: '',
      privacyStatus: 'public',
      publishingType: 'reel',
    },
    instagramContent: {
      enabled: true,
      caption: 'IG Reel',
      hashtags: ['#live'],
      publishingType: 'reel',
      shareToFeed: true,
    },
  });
  assert.equal(igWithHttpsUrl.valid, true);
  assert.equal(igWithHttpsUrl.checks.instagram.valid, true);
});
