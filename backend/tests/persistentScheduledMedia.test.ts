import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {afterEach, describe, it} from 'node:test';
import {resetEnvCacheForTests} from '../src/config/env.js';
import {
  assertPersistentStorageReadyForSchedule,
  cleanupOrphanedEphemeralRelayDirectory,
  cleanupUnusedOrDueMedia,
  getCloudStorageUsage,
  openEphemeralMediaForDelivery,
  POST_PUBLISH_CLEANUP_DELAY_MS,
  resetEphemeralMediaStoreForTests,
  resolveStagedEphemeralMediaForJob,
  stageEphemeralInstagramCoverImage,
  stageEphemeralInstagramVideoStream,
} from '../src/services/media/ephemeralMediaRelayService.js';
import {
  isPathInsideTempDir,
  S3CompatibleObjectStorageClient,
  setPersistentCloudStorageForTests,
  type ListedStorageObject,
  type ObjectMetadataInfo,
  type ObjectReadRange,
  type PersistentObjectStorageClient,
} from '../src/services/media/persistentMediaStorage.js';
import type {PublishingStore} from '../src/services/publishing/publishingJobService.js';
import {computeOverallJobStatus} from '../src/services/publishing/publishingStatusService.js';
import {classifyInstagramScheduleEligibility} from '../src/services/publishing/publishingJobService.js';
import {runInstagramScheduledPublishTick} from '../src/services/publishing/scheduledPublishingWorker.js';
import type {ContentLibraryRecord, PublishingJobRecord} from '../src/types/publishing.js';

class InMemoryCloudBucket implements PersistentObjectStorageClient {
  readonly backend = 's3' as const;
  readonly bucketName = 'jeenex-test-r2-bucket';
  public objects = new Map<string, {bytes: Buffer; contentType: string}>();
  public corruptNextHead = false;

  async putObject(params: {
    key: string;
    body: Buffer | string;
    filePath?: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<void> {
    const bytes = params.filePath
      ? await fs.promises.readFile(params.filePath)
      : Buffer.isBuffer(params.body)
        ? Buffer.from(params.body)
        : Buffer.from(params.body, 'utf8');
    this.objects.set(params.key, {bytes, contentType: params.contentType});
  }

  async headObject(key: string): Promise<ObjectMetadataInfo> {
    if (this.corruptNextHead) {
      this.corruptNextHead = false;
      return {exists: true, sizeBytes: 1, contentType: 'video/mp4'};
    }
    const obj = this.objects.get(key);
    if (!obj) {
      return {exists: false, sizeBytes: 0, contentType: null};
    }
    return {exists: true, sizeBytes: obj.bytes.length, contentType: obj.contentType};
  }

  async getObjectStream(
    key: string,
    range?: ObjectReadRange
  ): Promise<{stream: Readable; contentLength: number; totalBytes: number}> {
    const obj = this.objects.get(key);
    if (!obj) {
      throw new Error(`Missing cloud object: ${key}`);
    }
    const totalBytes = obj.bytes.length;
    const slice = range
      ? obj.bytes.subarray(range.start, range.end + 1)
      : obj.bytes;
    return {
      stream: Readable.from(slice),
      contentLength: slice.length,
      totalBytes,
    };
  }

  async getObjectBuffer(key: string): Promise<Buffer | null> {
    const obj = this.objects.get(key);
    return obj ? Buffer.from(obj.bytes) : null;
  }

  async deleteObject(key: string): Promise<boolean> {
    return this.objects.delete(key);
  }

  async listObjects(prefix: string): Promise<ListedStorageObject[]> {
    const out: ListedStorageObject[] = [];
    for (const [key, obj] of this.objects.entries()) {
      if (key.startsWith(prefix)) {
        out.push({key, sizeBytes: obj.bytes.length});
      }
    }
    return out;
  }
}

class MemoryJobStore implements PublishingStore {
  public jobs = new Map<string, PublishingJobRecord>();
  public library = new Map<string, ContentLibraryRecord>();

  async getJobById(jobId: string): Promise<PublishingJobRecord | null> {
    const job = this.jobs.get(jobId);
    return job ? structuredClone(job) : null;
  }

  async findJobByIdempotencyKey(): Promise<PublishingJobRecord | null> {
    return null;
  }

  async listJobsByUser(userId: string): Promise<PublishingJobRecord[]> {
    return Array.from(this.jobs.values())
      .filter((j) => j.userId === userId)
      .map((j) => structuredClone(j));
  }

  async listDueScheduledJobs(nowIso: string): Promise<PublishingJobRecord[]> {
    const nowMs = Date.parse(nowIso);
    return Array.from(this.jobs.values())
      .filter((j) => classifyInstagramScheduleEligibility(j, nowMs) === 'eligible')
      .map((j) => structuredClone(j));
  }

  async acquireScheduleLock(
    jobId: string,
    lockId: string,
    nowIso: string,
    lockTtlMs: number
  ): Promise<PublishingJobRecord | null> {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (classifyInstagramScheduleEligibility(job, Date.parse(nowIso), lockTtlMs) !== 'eligible') {
      return null;
    }
    const nextStatuses = {...job.platformStatuses, instagram: 'uploading' as const};
    const updated: PublishingJobRecord = {
      ...structuredClone(job),
      executionLockId: lockId,
      lockedAt: nowIso,
      platformStatuses: nextStatuses,
      overallStatus: computeOverallJobStatus(nextStatuses),
      updatedAt: nowIso,
    };
    this.jobs.set(jobId, updated);
    return structuredClone(updated);
  }

  async saveJob(job: PublishingJobRecord): Promise<void> {
    this.jobs.set(job.jobId, structuredClone(job));
  }

  async upsertContentLibrary(item: ContentLibraryRecord): Promise<void> {
    this.library.set(item.contentId, structuredClone(item));
  }

  async appendAuditLog(): Promise<void> {
    // No-op for unit test
  }
}

function makeScheduledIgJob(jobId: string, scheduledAt: string): PublishingJobRecord {
  return {
    jobId,
    userId: 'creator-cloud-1',
    sourceType: 'short',
    videoFileReference: {
      fileName: 'reel.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 16,
      durationSeconds: 30,
      width: 1080,
      height: 1920,
      aspectRatio: '9:16',
      storageProvider: 'local_device_reference',
      deviceMediaId: 'local_dev_1',
      temporaryMediaUrl: null,
    },
    thumbnailReference: {
      fileName: 'cover.jpg',
      mimeType: 'image/jpeg',
    },
    youtubeContent: {
      enabled: false,
      title: '',
      description: '',
      hashtags: [],
      tags: [],
      privacy: 'private',
    },
    facebookContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      publishingType: 'reel',
    },
    instagramContent: {
      enabled: true,
      accountId: '178414000012345',
      accountHandle: '@jeenexlive',
      caption: 'Cloud persisted Reel',
      hashtags: [],
      shareToFeed: true,
    },
    platformStatuses: {
      youtube: 'not_selected',
      facebook: 'not_selected',
      instagram: 'scheduled',
    },
    platformPostIds: {youtube: null, facebook: null, instagram: null},
    publishedUrls: {youtube: null, facebook: null, instagram: null},
    retryInformation: {
      youtube: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      facebook: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      instagram: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
    },
    overallStatus: 'scheduled',
    scheduleMode: 'scheduled',
    scheduledAt,
    scheduleTimezone: 'Asia/Kolkata',
    platformScheduleTypes: {
      youtube: 'none',
      facebook: 'none',
      instagram: 'backend_scheduler',
    },
    instagramScheduleFallback: 'auto',
    instagramReminderNote: null,
    cancelledAt: null,
    executionLockId: null,
    lockedAt: null,
    retryAfterAt: null,
    retryCount: 0,
    createdAt: scheduledAt,
    updatedAt: scheduledAt,
    completedAt: null,
  };
}

describe('Persistent Cloud Media Storage for Scheduled Instagram Publishing', () => {
  const originalEnv = {...process.env};

  afterEach(() => {
    setPersistentCloudStorageForTests(null);
    resetEphemeralMediaStoreForTests();
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
    resetEnvCacheForTests();
  });

  it('refuses /tmp fallback for scheduled publishing in production and accepts non-temp persistent disk', () => {
    assert.equal(isPathInsideTempDir('/tmp/jeenex-ig-relay'), true);
    assert.equal(isPathInsideTempDir(path.join(os.tmpdir(), 'abc')), true);
    assert.equal(isPathInsideTempDir('/var/data/jeenex-media'), false);

    process.env.NODE_ENV = 'production';
    process.env.FRONTEND_URL = 'https://jeenex-live.onrender.com';
    delete process.env.S3_BUCKET;
    delete process.env.S3_ACCESS_KEY_ID;
    delete process.env.S3_SECRET_ACCESS_KEY;
    delete process.env.FIREBASE_STORAGE_BUCKET;
    delete process.env.MEDIA_STORAGE_DIR;
    resetEnvCacheForTests();

    assert.throws(
      () => assertPersistentStorageReadyForSchedule(),
      (err: unknown) =>
        Boolean(err && typeof err === 'object' && (err as {code?: string}).code === 'PERSISTENT_MEDIA_STORAGE_NOT_CONFIGURED')
    );

    process.env.MEDIA_STORAGE_DIR = '/tmp/ephemeral-bad';
    resetEnvCacheForTests();
    assert.throws(
      () => assertPersistentStorageReadyForSchedule(),
      (err: unknown) =>
        Boolean(err && typeof err === 'object' && (err as {code?: string}).code === 'PERSISTENT_MEDIA_STORAGE_NOT_CONFIGURED')
    );

    process.env.MEDIA_STORAGE_DIR = '/var/data/jeenex-media';
    resetEnvCacheForTests();
    assert.equal(assertPersistentStorageReadyForSchedule(), 'persistent_disk');
  });

  it('stores local sidecar metadata INSIDE storageDir/.meta and preserves scheduled media across restart cleanup', async () => {
    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'jeenex-local-meta-'));
    try {
      const staged = await stageEphemeralInstagramVideoStream(
        {
          userId: 'creator-disk-1',
          jobId: 'job_disk_1',
          fileName: 'disk_reel.mp4',
          mimeType: 'video/mp4',
          sourceStream: Buffer.from('000000206674797069736f6d12345678', 'hex'),
        },
        {storageDir: tempDir, purpose: 'schedule', ttlMs: 3_600_000}
      );

      assert.equal(staged.verified, true);
      const insideMetaPath = path.join(tempDir, '.meta', `${staged.mediaId}.json`);
      const legacySiblingMetaDir = `${tempDir}.meta`;
      assert.equal(fs.existsSync(insideMetaPath), true, 'Sidecar must live inside storageDir/.meta');
      assert.equal(fs.existsSync(legacySiblingMetaDir), false, 'Must not write outside storageDir');

      // Simulate restart + orphan sweep
      resetEphemeralMediaStoreForTests();
      const cleaned = await cleanupOrphanedEphemeralRelayDirectory(tempDir);
      assert.equal(cleaned, 0);

      const resolved = await resolveStagedEphemeralMediaForJob(
        'creator-disk-1',
        'job_disk_1',
        Date.now(),
        'video',
        tempDir
      );
      assert.ok(resolved);
      assert.equal(resolved.mediaId, staged.mediaId);
    } finally {
      await fs.promises.rm(tempDir, {recursive: true, force: true});
    }
  });

  it('persists video + cover in cloud storage across empty-/tmp restarts, publishes, retains on failure, and auto-cleans 24h after success', async () => {
    const cloud = new InMemoryCloudBucket();
    setPersistentCloudStorageForTests(cloud);
    process.env.NODE_ENV = 'production';
    process.env.FRONTEND_URL = 'https://jeenex-live.onrender.com';
    process.env.BACKEND_URL = 'https://jeenex-live-docker.onrender.com';
    resetEnvCacheForTests();

    const baseNowMs = Date.parse('2026-12-19T12:00:00.000Z');
    const mp4Bytes = Buffer.from('000000206674797069736f6dabcdef01', 'hex');
    const jpgBytes = Buffer.from('ffd8ffe000104a4649460001ffd9', 'hex');

    // Stage video & JPEG cover to cloud storage
    const stagedVideo = await stageEphemeralInstagramVideoStream(
      {
        userId: 'creator-cloud-1',
        jobId: 'job_cloud_ok',
        fileName: 'reel.mp4',
        mimeType: 'video/mp4',
        sourceStream: mp4Bytes,
      },
      {purpose: 'schedule', nowMs: baseNowMs, ttlMs: 2 * 24 * 60 * 60 * 1000}
    );
    const stagedCover = await stageEphemeralInstagramCoverImage(
      {
        userId: 'creator-cloud-1',
        jobId: 'job_cloud_ok',
        fileName: 'cover.jpg',
        mimeType: 'image/jpeg',
        imageBuffer: jpgBytes,
      },
      {purpose: 'schedule', nowMs: baseNowMs, ttlMs: 2 * 24 * 60 * 60 * 1000}
    );

    assert.equal(stagedVideo.storageBackend, 's3');
    assert.equal(stagedVideo.verified, true);
    assert.equal(stagedCover.storageBackend, 's3');
    assert.equal(stagedCover.verified, true);
    assert.equal(cloud.objects.size, 4, 'video + video meta + cover + cover meta must be stored in cloud');

    // Simulate full container restart / fresh instance with empty memory and no local disk files
    resetEphemeralMediaStoreForTests();

    // Verify range delivery works straight from cloud storage
    const hydrated = await resolveStagedEphemeralMediaForJob(
      'creator-cloud-1',
      'job_cloud_ok',
      baseNowMs + 60_000,
      'video'
    );
    assert.ok(hydrated);
    const delivered = await openEphemeralMediaForDelivery(
      hydrated.mediaId,
      hydrated.token,
      'bytes=0-3',
      baseNowMs + 60_000
    );
    assert.equal(delivered.status, 'ok');
    if (delivered.status === 'ok') {
      const stream = await delivered.createStream();
      const chunks: Buffer[] = [];
      for await (const ch of stream) {
        chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
      }
      assert.deepEqual(Buffer.concat(chunks), mp4Bytes.subarray(0, 4));
    }

    // Run scheduler tick after another full memory wipe
    resetEphemeralMediaStoreForTests();
    const store = new MemoryJobStore();
    await store.saveJob(makeScheduledIgJob('job_cloud_ok', new Date(baseNowMs - 1000).toISOString()));

    let receivedVideoUrl: string | null = null;
    let receivedCoverUrl: string | null = null;
    const summary = await runInstagramScheduledPublishTick({
      store,
      nowMs: baseNowMs,
      nowIso: new Date(baseNowMs).toISOString(),
      publicRelayOrigin: 'https://jeenex-live-docker.onrender.com',
      instagramAdapter: async (input) => {
        receivedVideoUrl = input.videoFileReference.temporaryMediaUrl ?? null;
        receivedCoverUrl = input.coverUrl ?? null;
        return {
          platform: 'instagram',
          status: 'published',
          postId: 'ig_cloud_post_1',
          publishedUrl: 'https://www.instagram.com/reel/cloud1/',
          errorCode: null,
          errorMessage: null,
        };
      },
    });

    assert.equal(summary.published, 1);
    assert.equal(summary.failed, 0);
    assert.ok(receivedVideoUrl?.startsWith('https://jeenex-live-docker.onrender.com/api/v1/publishing/media/ig/'));
    assert.ok(receivedCoverUrl?.startsWith('https://jeenex-live-docker.onrender.com/api/v1/publishing/media/ig/'));

    // Before 24h: MUST still be retained in cloud storage
    const swept23h = await cleanupUnusedOrDueMedia({
      nowMs: baseNowMs + POST_PUBLISH_CLEANUP_DELAY_MS - 60_000,
    });
    assert.equal(swept23h, 0);
    assert.equal(cloud.objects.size, 4);

    // After 24h: MUST be deleted automatically from cloud storage
    const swept24h = await cleanupUnusedOrDueMedia({
      nowMs: baseNowMs + POST_PUBLISH_CLEANUP_DELAY_MS + 60_000,
    });
    assert.equal(swept24h, 2);
    assert.equal(cloud.objects.size, 0);

    // Verify failed job retains cloud media even after 48h
    await stageEphemeralInstagramVideoStream(
      {
        userId: 'creator-cloud-1',
        jobId: 'job_cloud_fail',
        fileName: 'fail_reel.mp4',
        mimeType: 'video/mp4',
        sourceStream: mp4Bytes,
      },
      {purpose: 'schedule', nowMs: baseNowMs}
    );
    resetEphemeralMediaStoreForTests();
    await store.saveJob(makeScheduledIgJob('job_cloud_fail', new Date(baseNowMs - 1000).toISOString()));

    const failTick = await runInstagramScheduledPublishTick({
      store,
      nowMs: baseNowMs,
      nowIso: new Date(baseNowMs).toISOString(),
      publicRelayOrigin: 'https://jeenex-live-docker.onrender.com',
      instagramAdapter: async () => ({
        platform: 'instagram',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: 'INSTAGRAM_OAUTH_TOKEN_EXPIRED',
        errorMessage: 'Token expired',
      }),
    });
    assert.equal(failTick.failed, 1);

    const swept48h = await cleanupUnusedOrDueMedia({
      nowMs: baseNowMs + 48 * 60 * 60 * 1000,
    });
    assert.equal(swept48h, 0);
    const usage = await getCloudStorageUsage({userId: 'creator-cloud-1'});
    assert.equal(usage.failedRetainedCount, 1);
    assert.equal(usage.storageBackend, 's3');
    assert.equal(usage.usedBytes, mp4Bytes.length);

    // Verification rollback: corrupt headObject must reject and delete broken objects
    cloud.corruptNextHead = true;
    await assert.rejects(
      () =>
        stageEphemeralInstagramVideoStream(
          {
            userId: 'creator-cloud-1',
            jobId: 'job_cloud_corrupt',
            fileName: 'corrupt.mp4',
            mimeType: 'video/mp4',
            sourceStream: mp4Bytes,
          },
          {purpose: 'schedule', nowMs: baseNowMs}
        ),
      (err: unknown) =>
        Boolean(err && typeof err === 'object' && (err as {code?: string}).code === 'MEDIA_PERSISTENCE_VERIFICATION_FAILED')
    );
    const corruptLeftovers = await cloud.listObjects('ig-scheduled/creator-cloud-1/job_cloud_corrupt/');
    assert.equal(corruptLeftovers.length, 0);
  });

  it('S3CompatibleObjectStorageClient signs SigV4 requests and supports PUT/HEAD/Range GET/ListV2/DELETE over HTTP', async () => {
    const store = new Map<string, {bytes: Buffer; contentType: string}>();
    let sawSigV4 = false;

    const server = http.createServer(async (req, res) => {
      const auth = req.headers.authorization ?? '';
      if (auth.startsWith('AWS4-HMAC-SHA256 ')) {
        sawSigV4 = true;
      }
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const key = decodeURIComponent(reqUrl.pathname.replace(/^\/test-bucket\/?/, ''));

      if (req.method === 'GET' && reqUrl.searchParams.get('list-type') === '2') {
        const prefix = reqUrl.searchParams.get('prefix') ?? '';
        const items = Array.from(store.entries())
          .filter(([k]) => k.startsWith(prefix))
          .map(([k, v]) => `<Contents><Key>${k}</Key><Size>${v.bytes.length}</Size></Contents>`)
          .join('');
        res.writeHead(200, {'Content-Type': 'application/xml'});
        res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${items}</ListBucketResult>`);
        return;
      }

      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        for await (const ch of req) {
          chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
        }
        store.set(key, {
          bytes: Buffer.concat(chunks),
          contentType: String(req.headers['content-type'] ?? 'application/octet-stream'),
        });
        res.writeHead(200);
        res.end();
        return;
      }

      if (req.method === 'HEAD') {
        const item = store.get(key);
        if (!item) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Length': String(item.bytes.length),
          'Content-Type': item.contentType,
        });
        res.end();
        return;
      }

      if (req.method === 'GET') {
        const item = store.get(key);
        if (!item) {
          res.writeHead(404);
          res.end();
          return;
        }
        const range = req.headers.range;
        if (range && range.startsWith('bytes=')) {
          const [s, e] = range.slice(6).split('-');
          const start = Number(s);
          const end = e ? Number(e) : item.bytes.length - 1;
          const slice = item.bytes.subarray(start, end + 1);
          res.writeHead(206, {
            'Content-Length': String(slice.length),
            'Content-Range': `bytes ${start}-${end}/${item.bytes.length}`,
            'Content-Type': item.contentType,
          });
          res.end(slice);
          return;
        }
        res.writeHead(200, {
          'Content-Length': String(item.bytes.length),
          'Content-Type': item.contentType,
        });
        res.end(item.bytes);
        return;
      }

      if (req.method === 'DELETE') {
        store.delete(key);
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(405);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;

    try {
      const client = new S3CompatibleObjectStorageClient({
        bucket: 'test-bucket',
        accessKeyId: 'AKIA_TEST_KEY',
        secretAccessKey: 'SECRET_TEST_KEY',
        region: 'auto',
        endpoint: `http://127.0.0.1:${addr.port}`,
        forcePathStyle: true,
      });

      const payload = Buffer.from('hello-r2-streaming-bytes');
      await client.putObject({
        key: 'ig-scheduled/u1/j1/igm_1.mp4',
        body: payload,
        contentType: 'video/mp4',
        sizeBytes: payload.length,
      });
      assert.equal(sawSigV4, true);

      const head = await client.headObject('ig-scheduled/u1/j1/igm_1.mp4');
      assert.equal(head.exists, true);
      assert.equal(head.sizeBytes, payload.length);

      const listed = await client.listObjects('ig-scheduled/u1/');
      assert.equal(listed.length, 1);
      assert.equal(listed[0]?.key, 'ig-scheduled/u1/j1/igm_1.mp4');

      const rangeRead = await client.getObjectStream('ig-scheduled/u1/j1/igm_1.mp4', {
        start: 6,
        end: 7,
      });
      const chunks: Buffer[] = [];
      for await (const ch of rangeRead.stream) {
        chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
      }
      assert.equal(Buffer.concat(chunks).toString('utf8'), 'r2');

      const deleted = await client.deleteObject('ig-scheduled/u1/j1/igm_1.mp4');
      assert.equal(deleted, true);
      const afterDelete = await client.headObject('ig-scheduled/u1/j1/igm_1.mp4');
      assert.equal(afterDelete.exists, false);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});
