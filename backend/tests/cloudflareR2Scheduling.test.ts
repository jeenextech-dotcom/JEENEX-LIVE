import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Readable} from 'node:stream';
import test from 'node:test';
import {parseEnv, resetEnvCacheForTests} from '../src/config/env.js';
import {
  assertPersistentStorageReadyForSchedule,
  stageEphemeralInstagramVideoStream,
} from '../src/services/media/ephemeralMediaRelayService.js';
import {
  assertSafeObjectKey,
  getConfiguredCloudStorageClient,
  getPersistentStorageDiagnostics,
  isAllowedR2ObjectKey,
  MAX_PRESIGNED_URL_TTL_SECONDS,
  MIN_PRESIGNED_URL_TTL_SECONDS,
  R2_PREFIX_FAILED,
  R2_PREFIX_PUBLISHED_BACKUP,
  R2_PREFIX_SCHEDULED,
  resolveR2Endpoint,
  S3CompatibleObjectStorageClient,
  setPersistentCloudStorageForTests,
  type PersistentObjectStorageClient,
} from '../src/services/media/persistentMediaStorage.js';
import {
  classifyUnifiedScheduleEligibility,
  type PublishingStore,
} from '../src/services/publishing/publishingJobService.js';
import {
  createUnifiedScheduledJob,
  runUnifiedScheduledPublishTick,
} from '../src/services/publishing/scheduledPublishingWorker.js';
import type {
  ContentLibraryRecord,
  PublishingJobRecord,
} from '../src/types/publishing.js';

class InMemoryR2Bucket implements PersistentObjectStorageClient {
  readonly backend = 's3' as const;
  readonly isR2 = true;
  readonly bucketName = 'jeenex-live-media';
  readonly objects = new Map<string, {bytes: Buffer; contentType: string}>();
  presignCounter = 0;
  readonly copies: Array<{source: string; dest: string}> = [];

  async putObject(params: {
    key: string;
    body: Buffer | string;
    filePath?: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<void> {
    assertSafeObjectKey(params.key);
    let bytes: Buffer;
    if (params.filePath) {
      bytes = fs.readFileSync(params.filePath);
    } else if (Buffer.isBuffer(params.body)) {
      bytes = Buffer.from(params.body);
    } else {
      bytes = Buffer.from(params.body, 'utf8');
    }
    this.objects.set(params.key, {bytes, contentType: params.contentType});
  }

  async headObject(
    key: string
  ): Promise<{exists: boolean; sizeBytes: number; contentType?: string}> {
    assertSafeObjectKey(key);
    const obj = this.objects.get(key);
    if (!obj) return {exists: false, sizeBytes: 0};
    return {exists: true, sizeBytes: obj.bytes.length, contentType: obj.contentType};
  }

  async getObjectBuffer(key: string): Promise<Buffer | null> {
    assertSafeObjectKey(key);
    const obj = this.objects.get(key);
    return obj ? Buffer.from(obj.bytes) : null;
  }

  async getObjectStream(
    key: string,
    range?: {start: number; end: number}
  ): Promise<{stream: Readable; contentLength: number; totalBytes: number}> {
    assertSafeObjectKey(key);
    const obj = this.objects.get(key);
    if (!obj) {
      throw new Error(`Object not found: ${key}`);
    }
    const slice = range
      ? obj.bytes.subarray(range.start, range.end + 1)
      : obj.bytes;
    return {
      stream: Readable.from(slice),
      contentLength: slice.length,
      totalBytes: obj.bytes.length,
    };
  }

  async copyObject(sourceKey: string, destinationKey: string): Promise<void> {
    assertSafeObjectKey(sourceKey);
    assertSafeObjectKey(destinationKey);
    const obj = this.objects.get(sourceKey);
    if (!obj) {
      throw new Error(`Source object missing: ${sourceKey}`);
    }
    this.copies.push({source: sourceKey, dest: destinationKey});
    this.objects.set(destinationKey, {
      bytes: Buffer.from(obj.bytes),
      contentType: obj.contentType,
    });
  }

  createPresignedGetUrl(key: string, expiresInSeconds = 1800): string {
    assertSafeObjectKey(key);
    this.presignCounter += 1;
    const clamped = Math.max(
      MIN_PRESIGNED_URL_TTL_SECONDS,
      Math.min(MAX_PRESIGNED_URL_TTL_SECONDS, Math.floor(expiresInSeconds))
    );
    return `https://acct1234567890.r2.cloudflarestorage.com/${this.bucketName}/${key}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=${clamped}&X-Amz-Signature=sig_${this.presignCounter}`;
  }

  async deleteObject(key: string): Promise<boolean> {
    assertSafeObjectKey(key);
    return this.objects.delete(key);
  }

  async listObjects(prefix: string): Promise<Array<{key: string; sizeBytes: number}>> {
    const out: Array<{key: string; sizeBytes: number}> = [];
    for (const [k, v] of this.objects.entries()) {
      if (k.startsWith(prefix)) {
        out.push({key: k, sizeBytes: v.bytes.length});
      }
    }
    return out;
  }
}

class InMemoryPublishingStore implements PublishingStore {
  readonly jobs = new Map<string, PublishingJobRecord>();
  readonly library = new Map<string, ContentLibraryRecord>();
  readonly audits: Array<{userId: string; action: string; metadata: Record<string, unknown>}> = [];

  async getJobById(jobId: string): Promise<PublishingJobRecord | null> {
    const job = this.jobs.get(jobId);
    return job ? structuredClone(job) : null;
  }

  async findJobByIdempotencyKey(
    userId: string,
    idempotencyKey: string
  ): Promise<PublishingJobRecord | null> {
    for (const job of this.jobs.values()) {
      if (job.userId === userId && job.idempotencyKey === idempotencyKey) {
        return structuredClone(job);
      }
    }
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
      .filter((job) => classifyUnifiedScheduleEligibility(job, nowMs) === 'eligible')
      .map((job) => structuredClone(job));
  }

  async acquireScheduleLock(
    jobId: string,
    lockId: string,
    nowIso: string,
    lockTtlMs: number
  ): Promise<PublishingJobRecord | null> {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    const nowMs = Date.parse(nowIso);
    if (classifyUnifiedScheduleEligibility(job, nowMs, lockTtlMs) !== 'eligible') {
      return null;
    }
    const nextStatuses = {...job.platformStatuses};
    for (const p of ['youtube', 'facebook', 'instagram'] as const) {
      if (
        job.platformScheduleTypes?.[p] === 'backend_scheduler' &&
        nextStatuses[p] === 'scheduled' &&
        !job.platformPostIds[p]
      ) {
        nextStatuses[p] = 'uploading';
      }
    }
    const updated: PublishingJobRecord = {
      ...structuredClone(job),
      executionLockId: lockId,
      lockedAt: nowIso,
      platformStatuses: nextStatuses,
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

  async appendAuditLog(
    userId: string,
    action: string,
    metadata: Record<string, unknown>
  ): Promise<void> {
    this.audits.push({userId, action, metadata});
  }
}

test('R2 env vars derive Cloudflare R2 endpoint, auto region, and path-style client', () => {
  const prevEnv = {
    R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
    R2_ENDPOINT: process.env.R2_ENDPOINT,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    R2_BUCKET_NAME: process.env.R2_BUCKET_NAME,
  };
  try {
    const parsed = parseEnv({
      NODE_ENV: 'test',
      R2_ACCOUNT_ID: 'abcdef1234567890',
      R2_ACCESS_KEY_ID: 'test-r2-access-key',
      R2_SECRET_ACCESS_KEY: 'test-r2-secret-key',
      R2_BUCKET_NAME: 'jeenex-live-media',
    });
    assert.equal(parsed.R2_ACCOUNT_ID, 'abcdef1234567890');
    assert.equal(parsed.R2_BUCKET_NAME, 'jeenex-live-media');

    delete process.env.R2_ENDPOINT;
    process.env.R2_ACCOUNT_ID = 'abcdef1234567890';
    process.env.R2_ACCESS_KEY_ID = 'test-r2-access-key';
    process.env.R2_SECRET_ACCESS_KEY = 'test-r2-secret-key';
    process.env.R2_BUCKET_NAME = 'jeenex-live-media';
    resetEnvCacheForTests();
    setPersistentCloudStorageForTests(null);

    const client = getConfiguredCloudStorageClient();
    assert.ok(client);
    assert.equal(client.bucketName, 'jeenex-live-media');
    assert.equal(client.isR2, true);
    const signedUrl = client.createPresignedGetUrl?.(
      'scheduled/user1/job1/source.mp4',
      1800
    );
    assert.ok(signedUrl);
    assert.ok(
      signedUrl.startsWith(
        'https://abcdef1234567890.r2.cloudflarestorage.com/jeenex-live-media/scheduled/user1/job1/source.mp4?'
      )
    );
  } finally {
    setPersistentCloudStorageForTests(null);
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetEnvCacheForTests();
  }
});

test('R2 initializes from R2_ENDPOINT without R2_ACCOUNT_ID, takes precedence, and strips bucket suffix', () => {
  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    FRONTEND_URL: process.env.FRONTEND_URL,
    R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
    R2_ENDPOINT: process.env.R2_ENDPOINT,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    R2_BUCKET_NAME: process.env.R2_BUCKET_NAME,
  };
  try {
    // 1. R2_ENDPOINT only (no R2_ACCOUNT_ID), with trailing slash + accidental bucket path
    delete process.env.R2_ACCOUNT_ID;
    process.env.NODE_ENV = 'production';
    process.env.FRONTEND_URL = 'https://jeenex-live.example.com';
    process.env.R2_ENDPOINT =
      '"https://abcdef1234567890.r2.cloudflarestorage.com/jeenex-live-media/"';
    process.env.R2_ACCESS_KEY_ID = 'test-r2-access-key';
    process.env.R2_SECRET_ACCESS_KEY = 'test-r2-secret-key';
    process.env.R2_BUCKET_NAME = 'jeenex-live-media';
    resetEnvCacheForTests();
    setPersistentCloudStorageForTests(null);

    assert.equal(assertPersistentStorageReadyForSchedule(), 's3');
    const diagnostics = getPersistentStorageDiagnostics();
    assert.equal(diagnostics.r2Configured, true);
    assert.equal(diagnostics.persistentStorageConfigured, true);
    assert.equal(diagnostics.r2EndpointSource, 'R2_ENDPOINT');
    assert.deepEqual(diagnostics.r2MissingVars, []);

    const client = getConfiguredCloudStorageClient();
    assert.ok(client);
    const signedUrl = client.createPresignedGetUrl?.(
      'scheduled/user1/job1/source.mp4',
      900
    );
    assert.ok(signedUrl);
    assert.ok(
      signedUrl.startsWith(
        'https://abcdef1234567890.r2.cloudflarestorage.com/jeenex-live-media/scheduled/user1/job1/source.mp4?'
      )
    );
    assert.ok(!signedUrl.includes('/jeenex-live-media/jeenex-live-media/'));

    // 2. Explicit jurisdiction R2_ENDPOINT overrides R2_ACCOUNT_ID
    process.env.R2_ACCOUNT_ID = 'abcdef1234567890';
    process.env.R2_ENDPOINT = 'https://abcdef1234567890.eu.r2.cloudflarestorage.com/';
    resetEnvCacheForTests();
    const euClient = getConfiguredCloudStorageClient();
    assert.ok(euClient);
    const euUrl = euClient.createPresignedGetUrl?.('scheduled/u1/j1/source.mp4', 900);
    assert.ok(
      euUrl?.startsWith(
        'https://abcdef1234567890.eu.r2.cloudflarestorage.com/jeenex-live-media/scheduled/u1/j1/source.mp4?'
      )
    );
  } finally {
    setPersistentCloudStorageForTests(null);
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetEnvCacheForTests();
  }
});

test('R2_ENDPOINT rejects insecure/invalid URLs and partial config reports only missing var names', () => {
  assert.throws(() =>
    parseEnv({
      NODE_ENV: 'test',
      R2_ENDPOINT: 'http://abcdef1234567890.r2.cloudflarestorage.com',
    })
  );
  assert.throws(() =>
    parseEnv({
      NODE_ENV: 'test',
      R2_ENDPOINT: 'https://user:pass@abcdef1234567890.r2.cloudflarestorage.com',
    })
  );
  assert.throws(() =>
    parseEnv({
      NODE_ENV: 'test',
      R2_ENDPOINT: 'https://abcdef1234567890.r2.cloudflarestorage.com?foo=bar',
    })
  );
  assert.throws(() =>
    parseEnv({
      NODE_ENV: 'test',
      R2_ENDPOINT: 'https://example.com',
    })
  );
  assert.equal(
    resolveR2Endpoint(undefined, 'http://localhost:9000', 'jeenex-live-media').endpoint,
    null
  );

  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
    R2_ENDPOINT: process.env.R2_ENDPOINT,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    R2_BUCKET_NAME: process.env.R2_BUCKET_NAME,
  };
  try {
    process.env.NODE_ENV = 'test';
    delete process.env.R2_ACCOUNT_ID;
    delete process.env.R2_ENDPOINT;
    process.env.R2_ACCESS_KEY_ID = 'super-sensitive-access-key-value';
    delete process.env.R2_SECRET_ACCESS_KEY;
    process.env.R2_BUCKET_NAME = 'jeenex-live-media';
    resetEnvCacheForTests();
    setPersistentCloudStorageForTests(null);

    assert.equal(getConfiguredCloudStorageClient(), null);
    const diag = getPersistentStorageDiagnostics();
    assert.equal(diag.r2Configured, false);
    assert.equal(diag.r2PartialConfig, true);
    assert.deepEqual(diag.r2MissingVars, [
      'R2_ACCOUNT_ID or R2_ENDPOINT',
      'R2_SECRET_ACCESS_KEY',
    ]);
    assert.ok(!JSON.stringify(diag).includes('super-sensitive-access-key-value'));
  } finally {
    setPersistentCloudStorageForTests(null);
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetEnvCacheForTests();
  }
});

test('R2 object key validator blocks traversal, leading slash, backslash, and control chars', () => {
  assert.equal(isAllowedR2ObjectKey('scheduled/u1/j1/source.mp4'), true);
  assert.equal(isAllowedR2ObjectKey('published-backup/u1/j1/source.mp4'), true);
  assert.equal(isAllowedR2ObjectKey('failed/u1/j1/source.mp4'), true);
  assert.equal(isAllowedR2ObjectKey('temp/u1/j1/m1.mp4'), true);
  assert.equal(isAllowedR2ObjectKey('ig-scheduled/u1/j1/m1.mp4'), true);
  assert.equal(isAllowedR2ObjectKey('unknown-prefix/u1/j1/source.mp4'), false);

  assert.throws(() => assertSafeObjectKey('scheduled/../secret.mp4'));
  assert.throws(() => assertSafeObjectKey('/scheduled/u1/j1/source.mp4'));
  assert.throws(() => assertSafeObjectKey('scheduled\\u1\\j1\\source.mp4'));
  assert.throws(() => assertSafeObjectKey('scheduled/u1/j1/bad\nkey.mp4'));
});

test('S3CompatibleObjectStorageClient presigns bounded SigV4 URLs and sends copyObject header', async () => {
  const captured: Array<{url: string; method: string; headers: Headers}> = [];
  const client = new S3CompatibleObjectStorageClient({
    bucket: 'jeenex-live-media',
    accessKeyId: 'AKIA_TEST_KEY',
    secretAccessKey: 'SECRET_TEST_KEY',
    region: 'auto',
    endpoint: 'https://abcdef1234567890.r2.cloudflarestorage.com',
    forcePathStyle: true,
    isR2: true,
    fetchFn: async (input, init) => {
      captured.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
      });
      return new Response('', {status: 200});
    },
  });

  const urlLow = new URL(client.createPresignedGetUrl('scheduled/u1/j1/source.mp4', 5));
  assert.equal(urlLow.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(urlLow.searchParams.get('X-Amz-Expires'), String(MIN_PRESIGNED_URL_TTL_SECONDS));
  assert.ok(urlLow.searchParams.get('X-Amz-Signature'));

  const urlHigh = new URL(client.createPresignedGetUrl('scheduled/u1/j1/source.mp4', 99999));
  assert.equal(urlHigh.searchParams.get('X-Amz-Expires'), String(MAX_PRESIGNED_URL_TTL_SECONDS));

  await client.copyObject(
    'scheduled/u1/j1/source.mp4',
    'published-backup/u1/j1/source.mp4'
  );
  assert.equal(captured.length, 1);
  assert.equal(captured[0]!.method, 'PUT');
  assert.equal(
    captured[0]!.headers.get('x-amz-copy-source'),
    '/jeenex-live-media/scheduled/u1/j1/source.mp4'
  );
  assert.equal(captured[0]!.headers.get('x-amz-metadata-directive'), 'COPY');
});

test('Unified YT+FB+IG scheduled job retries ONLY IG with fresh signed R2 URL and archives to published-backup/', async () => {
  const r2 = new InMemoryR2Bucket();
  setPersistentCloudStorageForTests(r2);
  const store = new InMemoryPublishingStore();
  const baseMs = Date.parse('2026-12-20T12:00:00.000Z');
  const scheduledAt = new Date(baseMs + 30 * 60_000).toISOString();

  try {
    const job = await createUnifiedScheduledJob(
      {
        userId: 'creator_r2_1',
        sourceType: 'short',
        videoFileReference: {
          fileName: 'reel.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 12,
          durationSeconds: 30,
          width: 1080,
          height: 1920,
          aspectRatio: '9:16',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_r2_1',
        },
        thumbnailReference: null,
        youtubeContent: {
          enabled: true,
          title: 'Unified Short Title',
          description: 'Unified Short Desc',
          hashtags: ['#shorts'],
          tags: ['jeenex'],
          privacy: 'public',
          publishAt: scheduledAt,
        },
        facebookContent: {
          enabled: true,
          title: 'Unified Reel',
          caption: 'Unified Reel Caption',
          hashtags: ['#reels'],
          publishingType: 'reel',
          publishAt: scheduledAt,
        },
        instagramContent: {
          enabled: true,
          caption: 'Unified IG Caption',
          hashtags: ['#igreels'],
          shareToFeed: true,
          publishAt: scheduledAt,
        },
        scheduledAt,
        scheduleTimezone: 'Asia/Kolkata',
      },
      {store, nowMs: baseMs}
    );

    const staged = await stageEphemeralInstagramVideoStream(
      {
        userId: 'creator_r2_1',
        jobId: job.jobId,
        fileName: 'reel.mp4',
        mimeType: 'video/mp4',
        sourceStream: Buffer.from('video-bytes!'),
      },
      {purpose: 'schedule'}
    );
    assert.ok(staged.objectKey?.startsWith(`${R2_PREFIX_SCHEDULED}creator_r2_1/${job.jobId}/source.mp4`));

    // Verify metadata-only R2 object key check on bucket
    assert.equal(staged.bucketName, 'jeenex-live-media');
    assert.ok((await r2.listObjects(`${R2_PREFIX_SCHEDULED}creator_r2_1/${job.jobId}/`)).length >= 2);

    let ytCalls = 0;
    let fbCalls = 0;
    let igCalls = 0;
    const igUrls: string[] = [];

    // First tick at due time: YT succeeds, FB succeeds, IG fails with transient error
    const dueMs = baseMs + 31 * 60_000;
    const tick1 = await runUnifiedScheduledPublishTick({
      store,
      nowMs: dueMs,
      nowIso: new Date(dueMs).toISOString(),
      youtubeStreamAdapter: async () => {
        ytCalls += 1;
        return {
          platform: 'youtube',
          status: 'published',
          postId: 'yt_123456',
          publishedUrl: 'https://youtube.com/shorts/yt_123456',
          errorCode: null,
          errorMessage: null,
        };
      },
      facebookAdapter: async () => {
        fbCalls += 1;
        return {
          platform: 'facebook',
          status: 'published',
          postId: 'fb_987654',
          publishedUrl: 'https://www.facebook.com/reel/fb_987654',
          errorCode: null,
          errorMessage: null,
        };
      },
      instagramAdapter: async (input) => {
        igCalls += 1;
        igUrls.push(input.videoFileReference.temporaryMediaUrl ?? '');
        return {
          platform: 'instagram',
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode: 'INSTAGRAM_GRAPH_TEMPORARY_ERROR',
          errorMessage: 'Meta Graph API temporarily unavailable.',
        };
      },
    });

    assert.equal(tick1.scanned, 1);
    assert.equal(tick1.retried, 1);
    const afterTick1 = await store.getJobById(job.jobId);
    assert.ok(afterTick1);
    assert.equal(afterTick1.platformStatuses.youtube, 'published');
    assert.equal(afterTick1.platformStatuses.facebook, 'published');
    assert.equal(afterTick1.platformStatuses.instagram, 'scheduled');
    assert.equal(afterTick1.overallStatus, 'scheduled');
    assert.equal(afterTick1.executionLockId, null);
    // Media MUST remain in scheduled/ while IG retry is pending
    assert.ok((await r2.listObjects(`${R2_PREFIX_SCHEDULED}creator_r2_1/${job.jobId}/`)).length >= 2);
    assert.equal((await r2.listObjects(`${R2_PREFIX_PUBLISHED_BACKUP}creator_r2_1/${job.jobId}/`)).length, 0);

    // Second tick after backoff: ONLY IG runs, receives a fresh signed R2 URL, and succeeds
    const retryMs = dueMs + 5 * 60_000;
    const tick2 = await runUnifiedScheduledPublishTick({
      store,
      nowMs: retryMs,
      nowIso: new Date(retryMs).toISOString(),
      youtubeStreamAdapter: async () => {
        ytCalls += 1;
        throw new Error('YouTube must NOT be re-published on IG retry!');
      },
      facebookAdapter: async () => {
        fbCalls += 1;
        throw new Error('Facebook must NOT be re-published on IG retry!');
      },
      instagramAdapter: async (input) => {
        igCalls += 1;
        igUrls.push(input.videoFileReference.temporaryMediaUrl ?? '');
        return {
          platform: 'instagram',
          status: 'published',
          postId: 'ig_555666',
          publishedUrl: 'https://www.instagram.com/reel/ig_555666/',
          errorCode: null,
          errorMessage: null,
        };
      },
    });

    assert.equal(tick2.published, 1);
    assert.equal(ytCalls, 1);
    assert.equal(fbCalls, 1);
    assert.equal(igCalls, 2);
    assert.notEqual(igUrls[0], igUrls[1]); // Fresh presigned URL regenerated on retry

    const afterTick2 = await store.getJobById(job.jobId);
    assert.ok(afterTick2);
    assert.equal(afterTick2.overallStatus, 'published');
    assert.equal(afterTick2.executionLockId, null);
    assert.equal(afterTick2.platformPostIds.instagram, 'ig_555666');

    // Archived to published-backup/ and removed from scheduled/
    assert.ok((await r2.listObjects(`${R2_PREFIX_PUBLISHED_BACKUP}creator_r2_1/${job.jobId}/`)).length >= 2);
    assert.equal((await r2.listObjects(`${R2_PREFIX_SCHEDULED}creator_r2_1/${job.jobId}/`)).length, 0);
  } finally {
    setPersistentCloudStorageForTests(null);
  }
});

test('Terminal failure archives R2 media to failed/ and unexpected throw always releases lock', async () => {
  const r2 = new InMemoryR2Bucket();
  setPersistentCloudStorageForTests(r2);
  const store = new InMemoryPublishingStore();
  const baseMs = Date.parse('2026-12-20T14:00:00.000Z');
  const scheduledAt = new Date(baseMs + 20 * 60_000).toISOString();

  try {
    const job = await createUnifiedScheduledJob(
      {
        userId: 'creator_r2_fail',
        sourceType: 'short',
        videoFileReference: {
          fileName: 'fail.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 10,
          durationSeconds: 20,
          width: 1080,
          height: 1920,
          aspectRatio: '9:16',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_fail_1',
        },
        thumbnailReference: null,
        youtubeContent: {
          enabled: false,
          title: '',
          description: '',
          hashtags: [],
          tags: [],
          privacy: 'public',
        },
        facebookContent: {
          enabled: false,
          caption: '',
          hashtags: [],
        },
        instagramContent: {
          enabled: true,
          caption: 'Fail test',
          hashtags: [],
          shareToFeed: true,
          publishAt: scheduledAt,
        },
        scheduledAt,
      },
      {store, nowMs: baseMs}
    );

    await stageEphemeralInstagramVideoStream(
      {
        userId: 'creator_r2_fail',
        jobId: job.jobId,
        fileName: 'fail.mp4',
        mimeType: 'video/mp4',
        sourceStream: Buffer.from('fail-bytes'),
      },
      {purpose: 'schedule'}
    );

    const dueMs = baseMs + 25 * 60_000;
    const tick = await runUnifiedScheduledPublishTick({
      store,
      nowMs: dueMs,
      nowIso: new Date(dueMs).toISOString(),
      instagramAdapter: async () => {
        throw new Error('Sudden adapter crash');
      },
    });
    assert.equal(tick.retried, 1);
    const mid = await store.getJobById(job.jobId);
    assert.equal(mid?.executionLockId, null);
    assert.equal(mid?.lockedAt, null);

    // Exhaust remaining retries with non-retryable token error
    const tick2 = await runUnifiedScheduledPublishTick({
      store,
      nowMs: dueMs + 10 * 60_000,
      nowIso: new Date(dueMs + 10 * 60_000).toISOString(),
      instagramAdapter: async () => ({
        platform: 'instagram',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: 'INSTAGRAM_OAUTH_TOKEN_EXPIRED',
        errorMessage: 'Token expired.',
      }),
    });
    assert.equal(tick2.failed, 1);
    const done = await store.getJobById(job.jobId);
    assert.equal(done?.overallStatus, 'failed');
    assert.equal(done?.executionLockId, null);
    assert.ok((await r2.listObjects(`${R2_PREFIX_FAILED}creator_r2_fail/${job.jobId}/`)).length >= 2);
  } finally {
    setPersistentCloudStorageForTests(null);
  }
});
