import assert from 'node:assert/strict';
import fs from 'node:fs';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {after, before, describe, it} from 'node:test';
import {Router} from 'express';
import {createApp} from '../src/app.js';
import {parseEnv, resetEnvCacheForTests} from '../src/config/env.js';
import {createPublishRouter} from '../src/routes/v1/publish.js';
import {
  resetEphemeralMediaStoreForTests,
  stageEphemeralInstagramVideoStream,
} from '../src/services/media/ephemeralMediaRelayService.js';
import {
  setPersistentCloudStorageForTests,
  type ListedStorageObject,
  type ObjectMetadataInfo,
  type ObjectReadRange,
  type PersistentObjectStorageClient,
} from '../src/services/media/persistentMediaStorage.js';
import {
  buildImmediatePublishClaim,
  classifyUnifiedScheduleEligibility,
  type ClaimImmediatePublishResult,
  type PublishingStore,
} from '../src/services/publishing/publishingJobService.js';
import {computeOverallJobStatus} from '../src/services/publishing/publishingStatusService.js';
import {
  createUnifiedScheduledJob,
  publishScheduledJobNow,
  runInstagramScheduledPublishTick,
} from '../src/services/publishing/scheduledPublishingWorker.js';
import type {
  ContentLibraryRecord,
  PlatformPublishOutcome,
  PublishingJobRecord,
} from '../src/types/publishing.js';

class InMemoryCloudStorage implements PersistentObjectStorageClient {
  public readonly backend = 's3' as const;
  public readonly bucketName = 'jeenex-test-r2';
  public readonly isR2 = true;
  public objects = new Map<string, {body: Buffer; contentType: string}>();

  async putObject(params: {
    key: string;
    body: Buffer | string;
    filePath?: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<void> {
    const buf = params.filePath
      ? fs.readFileSync(params.filePath)
      : Buffer.isBuffer(params.body)
        ? params.body
        : Buffer.from(params.body, 'utf8');
    this.objects.set(params.key, {body: buf, contentType: params.contentType});
  }

  async headObject(key: string): Promise<ObjectMetadataInfo> {
    const obj = this.objects.get(key);
    if (!obj) return {exists: false, sizeBytes: 0, contentType: null};
    return {exists: true, sizeBytes: obj.body.length, contentType: obj.contentType};
  }

  async getObjectStream(key: string, range?: ObjectReadRange) {
    const obj = this.objects.get(key);
    if (!obj) {
      throw new Error(`Missing test object ${key}`);
    }
    const slice = range ? obj.body.subarray(range.start, range.end + 1) : obj.body;
    return {
      stream: Readable.from([slice]),
      contentLength: slice.length,
      totalBytes: obj.body.length,
    };
  }

  async getObjectBuffer(key: string): Promise<Buffer | null> {
    return this.objects.get(key)?.body ?? null;
  }

  async deleteObject(key: string): Promise<boolean> {
    return this.objects.delete(key);
  }

  async listObjects(prefix: string): Promise<ListedStorageObject[]> {
    return Array.from(this.objects.entries())
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, val]) => ({key, sizeBytes: val.body.length}));
  }

  async copyObject(sourceKey: string, destinationKey: string): Promise<void> {
    const src = this.objects.get(sourceKey);
    if (!src) throw new Error(`Missing source ${sourceKey}`);
    this.objects.set(destinationKey, {body: Buffer.from(src.body), contentType: src.contentType});
  }

  createPresignedGetUrl(key: string): string {
    return `https://r2.test.example.com/${encodeURIComponent(key)}?sig=mock`;
  }
}

class InMemoryPublishNowStore implements PublishingStore {
  public jobs = new Map<string, PublishingJobRecord>();
  public library = new Map<string, ContentLibraryRecord>();
  public audits: Array<{userId: string; action: string; metadata: Record<string, unknown>}> = [];

  async getJobById(jobId: string): Promise<PublishingJobRecord | null> {
    const job = this.jobs.get(jobId);
    return job ? structuredClone(job) : null;
  }

  async findJobByIdempotencyKey(userId: string, idempotencyKey: string) {
    for (const job of this.jobs.values()) {
      if (job.userId === userId && job.idempotencyKey === idempotencyKey) {
        return structuredClone(job);
      }
    }
    return null;
  }

  async listJobsByUser(userId: string, limitCount = 50): Promise<PublishingJobRecord[]> {
    return Array.from(this.jobs.values())
      .filter((job) => job.userId === userId)
      .slice(0, limitCount)
      .map((job) => structuredClone(job));
  }

  async listDueScheduledJobs(nowIso: string, limitCount = 20, options?: {userId?: string}) {
    const nowMs = Date.parse(nowIso);
    return Array.from(this.jobs.values())
      .filter((job) => {
        if (options?.userId && job.userId !== options.userId) return false;
        return classifyUnifiedScheduleEligibility(job, nowMs) === 'eligible';
      })
      .slice(0, limitCount)
      .map((job) => structuredClone(job));
  }

  async acquireScheduleLock(
    jobId: string,
    lockId: string,
    nowIso: string,
    lockTtlMs: number
  ): Promise<PublishingJobRecord | null> {
    const existing = this.jobs.get(jobId);
    if (!existing) return null;
    const nowMs = Date.parse(nowIso);
    if (classifyUnifiedScheduleEligibility(existing, nowMs, lockTtlMs) !== 'eligible') {
      return null;
    }
    const nextStatuses = {...existing.platformStatuses};
    for (const p of ['youtube', 'facebook', 'instagram'] as const) {
      if (nextStatuses[p] === 'scheduled') nextStatuses[p] = 'uploading';
    }
    const updated: PublishingJobRecord = {
      ...structuredClone(existing),
      executionLockId: lockId,
      lockedAt: nowIso,
      platformStatuses: nextStatuses,
      overallStatus: computeOverallJobStatus(nextStatuses),
      updatedAt: nowIso,
    };
    this.jobs.set(jobId, updated);
    return structuredClone(updated);
  }

  async claimJobForImmediatePublish(
    jobId: string,
    userId: string,
    lockId: string,
    nowIso: string,
    lockTtlMs: number
  ): Promise<ClaimImmediatePublishResult> {
    const existing = this.jobs.get(jobId);
    if (!existing) return {status: 'not_found'};
    const claim = buildImmediatePublishClaim(existing, userId, lockId, nowIso, lockTtlMs);
    if (claim.status === 'claimed') {
      this.jobs.set(jobId, structuredClone(claim.job));
    }
    return claim;
  }

  async saveJob(job: PublishingJobRecord): Promise<void> {
    this.jobs.set(job.jobId, structuredClone(job));
  }

  async upsertContentLibrary(item: ContentLibraryRecord): Promise<void> {
    this.library.set(item.contentId, structuredClone(item));
  }

  async appendAuditLog(userId: string, action: string, metadata: Record<string, unknown>) {
    this.audits.push({userId, action, metadata});
  }
}

async function seedScheduledMultiPlatformJob(params: {
  store: InMemoryPublishNowStore;
  storageDir: string;
  userId?: string;
  nowMs: number;
  enableYouTube?: boolean;
  enableFacebook?: boolean;
  enableInstagram?: boolean;
}): Promise<PublishingJobRecord> {
  const userId = params.userId ?? 'creator_now_1';
  const futureIso = new Date(params.nowMs + 2 * 60 * 60 * 1000).toISOString();
  const job = await createUnifiedScheduledJob(
    {
      userId,
      sourceType: 'short',
      videoFileReference: {
        fileName: 'reel.mp4',
        mimeType: 'video/mp4',
        fileSizeBytes: 2048,
        durationSeconds: 30,
        width: 1080,
        height: 1920,
        aspectRatio: '9:16',
        storageProvider: 'local_device_reference',
        deviceMediaId: 'dev_reel_1',
      },
      thumbnailReference: null,
      youtubeContent: {
        enabled: params.enableYouTube ?? true,
        title: 'Scheduled Reel YT',
        description: 'Desc',
        hashtags: ['#reel'],
        tags: ['reel'],
        privacy: 'public',
      },
      facebookContent: {
        enabled: params.enableFacebook ?? true,
        pageId: 'page_123',
        title: 'Scheduled Reel FB',
        caption: 'FB caption',
        hashtags: ['#reel'],
        publishingType: 'reel',
      },
      instagramContent: {
        enabled: params.enableInstagram ?? true,
        accountId: 'ig_123',
        accountHandle: '@jeenex',
        caption: 'IG caption',
        hashtags: ['#reel'],
        shareToFeed: true,
      },
      scheduledAt: futureIso,
      scheduleTimezone: 'Asia/Kolkata',
      instagramScheduleFallback: 'auto',
    },
    {
      store: params.store,
      nowMs: params.nowMs,
      ephemeralStorageDir: params.storageDir,
    }
  );

  const payload = Buffer.alloc(2048, 0x42);
  await stageEphemeralInstagramVideoStream(
    {
      userId,
      jobId: job.jobId,
      body: undefined,
      fileName: 'reel.mp4',
      mimeType: 'video/mp4',
      sourceStream: Readable.from([payload]),
    },
    {
      storageDir: params.storageDir,
      purpose: 'schedule',
      ttlMs: 24 * 60 * 60 * 1000,
    }
  );

  return job;
}

describe('Scheduled Reel Publish Now', () => {
  let tmpDir: string;
  let cloud: InMemoryCloudStorage;

  before(() => {
    resetEnvCacheForTests();
    parseEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      APP_VERSION: '1.0.0',
      FIREBASE_PROJECT_ID: 'jeenex-test',
      RENDER_EXTERNAL_URL: 'https://jeenex-live-backend.onrender.com',
      TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
    });
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jeenex-publish-now-'));
    cloud = new InMemoryCloudStorage();
    setPersistentCloudStorageForTests(cloud);
  });

  after(() => {
    setPersistentCloudStorageForTests(null);
    resetEphemeralMediaStoreForTests();
    resetEnvCacheForTests();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('invalidates the pending schedule BEFORE calling platform APIs and prevents duplicate scheduled publishing', async () => {
    const store = new InMemoryPublishNowStore();
    const nowMs = Date.parse('2026-12-24T12:00:00.000Z');
    const job = await seedScheduledMultiPlatformJob({store, storageDir: tmpDir, nowMs});

    const calledPlatforms: string[] = [];
    const midFlightSnapshots: PublishingJobRecord[] = [];

    const checkScheduleInvalidated = async (platform: string) => {
      calledPlatforms.push(platform);
      const snap = await store.getJobById(job.jobId);
      assert.ok(snap);
      assert.equal(snap.scheduledAt, null, 'scheduledAt must be cleared before platform call');
      assert.equal(snap.scheduleMode, 'immediate');
      assert.equal(snap.platformScheduleTypes?.[platform as 'youtube'], 'none');
      assert.ok(snap.executionLockId, 'execution lock must be held during publish-now');
      assert.equal(snap.overallStatus, 'publishing');
      midFlightSnapshots.push(snap);
    };

    const result = await publishScheduledJobNow(job.jobId, job.userId, {
      store,
      nowMs,
      nowIso: new Date(nowMs).toISOString(),
      ephemeralStorageDir: tmpDir,
      publicRelayOrigin: 'https://jeenex-live-backend.onrender.com',
      youtubeStreamAdapter: async (input, opts): Promise<PlatformPublishOutcome> => {
        assert.equal(opts?.omitPublishAt, true);
        assert.equal(input.content.publishAt, null);
        await checkScheduleInvalidated('youtube');
        return {
          platform: 'youtube',
          status: 'published',
          postId: 'yt_now_1',
          publishedUrl: 'https://youtube.com/shorts/yt_now_1',
          errorCode: null,
          errorMessage: null,
        };
      },
      facebookAdapter: async (input, opts): Promise<PlatformPublishOutcome> => {
        assert.equal(opts?.publishImmediatelyAtDueTime, true);
        assert.equal(input.content.publishAt, null);
        await checkScheduleInvalidated('facebook');
        return {
          platform: 'facebook',
          status: 'published',
          postId: 'fb_now_1',
          publishedUrl: 'https://facebook.com/reel/fb_now_1',
          errorCode: null,
          errorMessage: null,
        };
      },
      instagramAdapter: async (): Promise<PlatformPublishOutcome> => {
        await checkScheduleInvalidated('instagram');
        return {
          platform: 'instagram',
          status: 'published',
          postId: 'ig_now_1',
          publishedUrl: 'https://instagram.com/reel/ig_now_1/',
          errorCode: null,
          errorMessage: null,
        };
      },
    });

    assert.deepEqual(calledPlatforms, ['youtube', 'facebook', 'instagram']);
    assert.equal(midFlightSnapshots.length, 3);
    assert.equal(result.job.overallStatus, 'published');
    assert.equal(result.job.scheduledAt, null);
    assert.equal(result.job.scheduleMode, 'immediate');
    assert.equal(result.job.completedAt, new Date(nowMs).toISOString());
    assert.equal(result.job.executionLockId, null);
    assert.deepEqual(result.job.platformPostIds, {
      youtube: 'yt_now_1',
      facebook: 'fb_now_1',
      instagram: 'ig_now_1',
    });

    // Running scheduler tick past the original scheduled time MUST NOT publish again.
    const laterMs = nowMs + 5 * 60 * 60 * 1000;
    const tick = await runInstagramScheduledPublishTick({
      store,
      nowMs: laterMs,
      nowIso: new Date(laterMs).toISOString(),
      ephemeralStorageDir: tmpDir,
      youtubeStreamAdapter: async () => {
        throw new Error('YouTube must never be called twice!');
      },
      facebookAdapter: async () => {
        throw new Error('Facebook must never be called twice!');
      },
      instagramAdapter: async () => {
        throw new Error('Instagram must never be called twice!');
      },
    });
    assert.equal(tick.processed, 0);
  });

  it('reports partial_failed honestly when one platform fails and does NOT mark entire Reel as Published', async () => {
    const store = new InMemoryPublishNowStore();
    const nowMs = Date.parse('2026-12-24T13:00:00.000Z');
    const job = await seedScheduledMultiPlatformJob({store, storageDir: tmpDir, nowMs});

    const result = await publishScheduledJobNow(job.jobId, job.userId, {
      store,
      nowMs,
      nowIso: new Date(nowMs).toISOString(),
      ephemeralStorageDir: tmpDir,
      publicRelayOrigin: 'https://jeenex-live-backend.onrender.com',
      youtubeStreamAdapter: async () => ({
        platform: 'youtube',
        status: 'published',
        postId: 'yt_ok',
        publishedUrl: 'https://youtube.com/shorts/yt_ok',
        errorCode: null,
        errorMessage: null,
      }),
      facebookAdapter: async () => ({
        platform: 'facebook',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: 'FACEBOOK_API_ERROR',
        errorMessage: 'Meta rate limit reached.',
      }),
      instagramAdapter: async () => ({
        platform: 'instagram',
        status: 'published',
        postId: 'ig_ok',
        publishedUrl: 'https://instagram.com/reel/ig_ok/',
        errorCode: null,
        errorMessage: null,
      }),
    });

    assert.equal(result.job.overallStatus, 'partial_failed');
    assert.equal(result.job.completedAt, null);
    assert.equal(result.job.scheduledAt, null);
    assert.equal(result.job.platformStatuses.youtube, 'published');
    assert.equal(result.job.platformStatuses.facebook, 'failed');
    assert.equal(result.job.platformStatuses.instagram, 'published');
    assert.equal(result.job.retryInformation.facebook.lastError, 'Meta rate limit reached.');
    assert.equal(
      result.results.filter((r) => r.status === 'published').length,
      2
    );
    assert.equal(
      result.results.filter((r) => r.status === 'failed').length,
      1
    );

    // Confirm scheduler tick does NOT re-run the invalidated failed platform
    const tick = await runInstagramScheduledPublishTick({
      store,
      nowMs: nowMs + 5 * 60 * 60 * 1000,
      ephemeralStorageDir: tmpDir,
    });
    assert.equal(tick.processed, 0);
  });

  it('skips already-published platforms, blocks duplicate in-flight requests, and enforces ownership/state errors', async () => {
    const store = new InMemoryPublishNowStore();
    const nowMs = Date.parse('2026-12-24T14:00:00.000Z');
    const job = await seedScheduledMultiPlatformJob({store, storageDir: tmpDir, nowMs});

    // Mark YouTube as already published
    await store.saveJob({
      ...job,
      platformStatuses: {...job.platformStatuses, youtube: 'published'},
      platformPostIds: {...job.platformPostIds, youtube: 'yt_already'},
      publishedUrls: {
        ...job.publishedUrls,
        youtube: 'https://youtube.com/shorts/yt_already',
      },
    });

    // Wrong owner -> 404
    await assert.rejects(
      () => publishScheduledJobNow(job.jobId, 'other_user', {store, nowMs, ephemeralStorageDir: tmpDir}),
      (err: unknown) => (err as {statusCode?: number}).statusCode === 404
    );

    let ytCalls = 0;
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const firstRun = publishScheduledJobNow(job.jobId, job.userId, {
      store,
      nowMs,
      ephemeralStorageDir: tmpDir,
      publicRelayOrigin: 'https://jeenex-live-backend.onrender.com',
      youtubeStreamAdapter: async () => {
        ytCalls += 1;
        return {
          platform: 'youtube',
          status: 'published',
          postId: 'yt_dup',
          publishedUrl: null,
          errorCode: null,
          errorMessage: null,
        };
      },
      facebookAdapter: async () => {
        await gate;
        return {
          platform: 'facebook',
          status: 'published',
          postId: 'fb_2',
          publishedUrl: 'https://facebook.com/reel/fb_2',
          errorCode: null,
          errorMessage: null,
        };
      },
      instagramAdapter: async () => ({
        platform: 'instagram',
        status: 'published',
        postId: 'ig_2',
        publishedUrl: 'https://instagram.com/reel/ig_2/',
        errorCode: null,
        errorMessage: null,
      }),
    });

    // Give firstRun a microtask to acquire lock and enter adapter
    await new Promise((r) => setTimeout(r, 25));

    // Concurrent second tap -> 409 JOB_CURRENTLY_PUBLISHING
    await assert.rejects(
      () => publishScheduledJobNow(job.jobId, job.userId, {store, nowMs, ephemeralStorageDir: tmpDir}),
      (err: unknown) =>
        (err as {statusCode?: number; code?: string}).statusCode === 409 &&
        (err as {code?: string}).code === 'JOB_CURRENTLY_PUBLISHING'
    );

    releaseFirst();
    const done = await firstRun;
    assert.equal(ytCalls, 0, 'Already-published YouTube must not be republished');
    assert.equal(done.job.overallStatus, 'published');

    // Third tap after completion -> 409 JOB_ALREADY_PUBLISHED
    await assert.rejects(
      () => publishScheduledJobNow(job.jobId, job.userId, {store, nowMs, ephemeralStorageDir: tmpDir}),
      (err: unknown) =>
        (err as {statusCode?: number; code?: string}).statusCode === 409 &&
        (err as {code?: string}).code === 'JOB_ALREADY_PUBLISHED'
    );
  });

  it('serves authenticated POST /api/v1/test-publish-now/jobs/:jobId/publish-now HTTP endpoint', async () => {
    const store = new InMemoryPublishNowStore();
    const nowMs = Date.parse('2026-12-24T15:00:00.000Z');
    const job = await seedScheduledMultiPlatformJob({
      store,
      storageDir: tmpDir,
      userId: 'http_user',
      nowMs,
      enableYouTube: false,
      enableFacebook: false,
      enableInstagram: true,
    });

    const extraRouter = Router();
    extraRouter.use(
      '/test-publish-now',
      createPublishRouter({
        store,
        ephemeralStorageDir: tmpDir,
        publicRelayOrigin: 'https://jeenex-live-backend.onrender.com',
        verifyToken: async (token) => {
          if (token === 'token-owner') return {uid: 'http_user', email: 'owner@test.local'};
          if (token === 'token-other') return {uid: 'other_user', email: 'other@test.local'};
          throw new Error('Invalid token');
        },
        instagramAdapter: async () => ({
          platform: 'instagram',
          status: 'published',
          postId: 'ig_http_1',
          publishedUrl: 'https://instagram.com/reel/ig_http_1/',
          errorCode: null,
          errorMessage: null,
        }),
      })
    );
    const app = createApp(extraRouter);

    const server = app.listen(0);
    try {
      const addr = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${addr.port}/api/v1/test-publish-now`;

      // Unauthenticated -> 401
      const unauth = await fetch(`${baseUrl}/jobs/${job.jobId}/publish-now`, {
        method: 'POST',
      });
      assert.equal(unauth.status, 401);

      // Non-owner -> 404
      const forbidden = await fetch(`${baseUrl}/jobs/${job.jobId}/publish-now`, {
        method: 'POST',
        headers: {Authorization: 'Bearer token-other'},
      });
      assert.equal(forbidden.status, 404);

      // Owner -> 200 published
      const ok = await fetch(`${baseUrl}/jobs/${job.jobId}/publish-now`, {
        method: 'POST',
        headers: {Authorization: 'Bearer token-owner'},
      });
      assert.equal(ok.status, 200);
      const body = (await ok.json()) as {
        success: boolean;
        data: {job: PublishingJobRecord; executedPlatforms: string[]; results: Array<{platform: string; status: string}>};
      };
      assert.equal(body.success, true);
      assert.equal(body.data.job.overallStatus, 'published');
      assert.equal(body.data.job.scheduledAt, null);
      assert.deepEqual(body.data.executedPlatforms, ['instagram']);
      assert.equal(body.data.results[0]?.status, 'published');
    } finally {
      server.close();
    }
  });
});
