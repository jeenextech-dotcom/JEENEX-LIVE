import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {Router} from 'express';
import {createApp} from '../src/app.js';
import {parseEnv, resetEnvCacheForTests} from '../src/config/env.js';
import {createPublishRouter} from '../src/routes/v1/publish.js';
import {encryptToken} from '../src/security/tokenEncryption.js';
import {
  cleanupOrphanedEphemeralRelayDirectory,
  cleanupUnusedOrDueMedia,
  getCloudStorageUsage,
  POST_PUBLISH_CLEANUP_DELAY_MS,
  resetEphemeralMediaStoreForTests,
} from '../src/services/media/ephemeralMediaRelayService.js';
import {
  checkHttpsMediaUrlAccessibility,
  inspectMediaUrlExpiry,
} from '../src/services/media/mediaStorageService.js';
import {publishToInstagram} from '../src/services/platforms/instagramPublishingService.js';
import {
  classifyInstagramScheduleEligibility,
  type PublishingStore,
} from '../src/services/publishing/publishingJobService.js';
import {computeOverallJobStatus} from '../src/services/publishing/publishingStatusService.js';
import {
  registerSharedBackgroundScheduler,
  resetSharedSchedulerForTests,
  startInstagramBackgroundScheduler,
  triggerInstagramSchedulerWakeCatchUp,
} from '../src/services/publishing/backgroundScheduler.js';
import {
  cancelScheduledPublishingJob,
  createInstagramScheduledJob,
  runInstagramScheduledPublishTick,
  updateOrRescheduleScheduledJob,
} from '../src/services/publishing/scheduledPublishingWorker.js';
import type {ContentLibraryRecord, PublishingJobRecord} from '../src/types/publishing.js';

class InMemoryScheduleStore implements PublishingStore {
  public jobs = new Map<string, PublishingJobRecord>();
  public library = new Map<string, ContentLibraryRecord>();
  public audits: Array<{userId: string; action: string; metadata: Record<string, unknown>}> = [];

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

  async listJobsByUser(userId: string, limitCount = 50): Promise<PublishingJobRecord[]> {
    return Array.from(this.jobs.values())
      .filter((job) => job.userId === userId)
      .slice(0, limitCount)
      .map((job) => structuredClone(job));
  }

  async listDueScheduledJobs(
    nowIso: string,
    limitCount = 20,
    options?: {userId?: string}
  ): Promise<PublishingJobRecord[]> {
    const nowMs = Date.parse(nowIso);
    return Array.from(this.jobs.values())
      .filter((job) => {
        if (options?.userId && job.userId !== options.userId) return false;
        if (job.cancelledAt || job.overallStatus === 'cancelled') return false;
        if (job.overallStatus !== 'scheduled' && job.overallStatus !== 'publishing') return false;
        if (job.scheduledAt && Date.parse(job.scheduledAt) > nowMs) return false;
        if (job.retryAfterAt && Date.parse(job.retryAfterAt) > nowMs) return false;
        return true;
      })
      .sort((a, b) => (a.scheduledAt ?? '').localeCompare(b.scheduledAt ?? ''))
      .slice(0, limitCount)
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

    const reason = classifyInstagramScheduleEligibility(job, nowMs, lockTtlMs);
    if (reason !== 'eligible') {
      return null;
    }

    const nextStatuses = {
      ...job.platformStatuses,
      instagram: 'uploading' as const,
    };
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

  async appendAuditLog(
    userId: string,
    action: string,
    metadata: Record<string, unknown>
  ): Promise<void> {
    this.audits.push({userId, action, metadata});
  }
}

function buildSampleInstagramJobInput(overrides: {
  temporaryMediaUrl?: string | null;
  scheduledAt?: string;
  instagramScheduleFallback?: 'auto' | 'reminder';
  idempotencyKey?: string;
} = {}) {
  return {
    userId: 'user-ig-1',
    idempotencyKey: overrides.idempotencyKey,
    sourceType: 'short' as const,
    videoFileReference: {
      fileName: 'physics_reel.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 18_500_000,
      durationSeconds: 45,
      width: 1080,
      height: 1920,
      aspectRatio: '9:16',
      storageProvider: 'external_url' as const,
      temporaryMediaUrl:
        overrides.temporaryMediaUrl === undefined
          ? 'https://media.jeenex.tech/reels/physics_reel.mp4'
          : overrides.temporaryMediaUrl,
    },
    thumbnailReference: null,
    youtubeContent: {
      enabled: false,
      title: '',
      description: '',
      hashtags: [],
      tags: [],
      privacy: 'private' as const,
    },
    facebookContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      publishingType: 'reel' as const,
    },
    instagramContent: {
      enabled: true,
      accountId: '178414000012345',
      accountHandle: '@jeenexlive',
      caption: 'JEE Physics Quick Trick!',
      hashtags: ['#JEE', '#PhysicsReels'],
      shareToFeed: true,
    },
    scheduledAt: overrides.scheduledAt ?? '2026-12-10T18:00:00.000Z',
    scheduleTimezone: 'Asia/Kolkata',
    instagramScheduleFallback: overrides.instagramScheduleFallback ?? 'auto',
  };
}

describe('Instagram Scheduled Publishing Backend, Worker, Security, and Cron API', () => {
  const validHexKey = crypto.randomBytes(32).toString('hex');
  const schedulerSecret = 'super-secret-cron-trigger-key-1234';
  let baseUrl = '';
  let closeServer: () => Promise<void>;
  const routeStore = new InMemoryScheduleStore();
  let mockTickPublishCount = 0;

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.FRONTEND_URL = 'https://jeenex-live.onrender.com';
    process.env.TOKEN_ENCRYPTION_KEY = validHexKey;
    process.env.SCHEDULER_CRON_SECRET = schedulerSecret;
    resetEnvCacheForTests();

    const verifyToken = async (token: string) => {
      if (token === 'creator-a') {
        return {
          uid: 'user-ig-1',
          email: 'creator@jeenex.tech',
          emailVerified: true,
          name: 'Creator A',
          picture: null,
        };
      }
      if (token === 'creator-b') {
        return {
          uid: 'user-ig-2',
          email: 'other@jeenex.tech',
          emailVerified: true,
          name: 'Creator B',
          picture: null,
        };
      }
      throw new Error('Unauthorized');
    };

    const extraRouter = Router();
    extraRouter.use(
      '/test-sched',
      createPublishRouter({
        verifyToken,
        store: routeStore,
        schedulerSecret,
        verifyMediaUrlAccessibility: async (rawUrl) => ({
          accessible: Boolean(rawUrl && rawUrl.startsWith('https://media.jeenex.tech/')),
          normalizedUrl: rawUrl ?? null,
          statusCode: rawUrl?.startsWith('https://media.jeenex.tech/') ? 200 : 404,
          contentType: 'video/mp4',
          contentLengthBytes: 18_500_000,
          expiresAtIso: null,
          errorCode: rawUrl?.startsWith('https://media.jeenex.tech/')
            ? null
            : 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
          reason: rawUrl?.startsWith('https://media.jeenex.tech/')
            ? null
            : 'Simulated unreachable HTTPS URL',
        }),
        instagramAdapter: async () => {
          mockTickPublishCount += 1;
          return {
            platform: 'instagram',
            status: 'published',
            postId: `ig_media_${mockTickPublishCount}`,
            publishedUrl: `https://www.instagram.com/reel/mock_${mockTickPublishCount}/`,
            errorCode: null,
            errorMessage: null,
          };
        },
      })
    );

    const app = createApp(extraRouter);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
  });

  after(async () => {
    await closeServer();
    delete process.env.SCHEDULER_CRON_SECRET;
    delete process.env.TOKEN_ENCRYPTION_KEY;
    resetEnvCacheForTests();
  });

  it('validates SCHEDULER_CRON_SECRET min length in env config', () => {
    assert.throws(
      () =>
        parseEnv({
          NODE_ENV: 'test',
          SCHEDULER_CRON_SECRET: 'too-short',
        }),
      /at least 16 characters/
    );
  });

  it('inspects signed HTTPS media URL expiry, DNS SSRF rebinding, and HTTP accessibility', async () => {
    const nowMs = Date.parse('2026-12-10T10:00:00.000Z');

    // Signed S3 URL expiring BEFORE scheduled publish time (18:00Z)
    const shortLivedUrl =
      'https://cdn.jeenex.tech/reel.mp4?X-Amz-Date=20261210T100000Z&X-Amz-Expires=3600';
    const expiryCheck = inspectMediaUrlExpiry(
      shortLivedUrl,
      '2026-12-10T18:00:00.000Z',
      nowMs
    );
    assert.equal(expiryCheck.hasExpiryParam, true);
    assert.equal(expiryCheck.isAlreadyExpired, false);
    assert.equal(expiryCheck.expiresBeforeScheduledTime, true);

    // DNS rebinding to private IP must be blocked
    const dnsRebindResult = await checkHttpsMediaUrlAccessibility(
      'https://rebind.attacker.example/reel.mp4',
      {
        lookupFn: async () => [{address: '127.0.0.1', family: 4}],
        fetchFn: async () => {
          throw new Error('Should never fetch private IP');
        },
      }
    );
    assert.equal(dnsRebindResult.accessible, false);
    assert.equal(dnsRebindResult.errorCode, 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED');

    // Non-video web viewer HTML page must be rejected
    const htmlPageResult = await checkHttpsMediaUrlAccessibility(
      'https://drive.example.com/view/123',
      {
        lookupFn: async () => [{address: '93.184.216.34', family: 4}],
        fetchFn: async () =>
          new Response('<html>Not a raw MP4</html>', {
            status: 200,
            headers: {'content-type': 'text/html; charset=utf-8'},
          }),
      }
    );
    assert.equal(htmlPageResult.accessible, false);
    assert.equal(htmlPageResult.errorCode, 'INSTAGRAM_MEDIA_URL_INACCESSIBLE');

    // Server rejecting HEAD (405) falls back cleanly to GET Range: bytes=0-0
    let seenMethods: string[] = [];
    const rangeFallbackResult = await checkHttpsMediaUrlAccessibility(
      'https://cdn.jeenex.tech/video.mp4',
      {
        lookupFn: async () => [{address: '93.184.216.34', family: 4}],
        fetchFn: async (_url, init) => {
          seenMethods.push(init?.method ?? 'GET');
          if (init?.method === 'HEAD') {
            return new Response(null, {status: 405});
          }
          return new Response(new Uint8Array([0]), {
            status: 206,
            headers: {'content-type': 'video/mp4', 'content-length': '1048576'},
          });
        },
      }
    );
    assert.deepEqual(seenMethods, ['HEAD', 'GET']);
    assert.equal(rangeFallbackResult.accessible, true);
    assert.equal(rangeFallbackResult.contentType, 'video/mp4');
  });

  it('publishes Reel via Meta Graph API v25.0 only when OAuth token and permissions are present', async () => {
    process.env.META_APP_ID = 'meta_app_123';
    process.env.META_APP_SECRET = 'meta_secret_123';
    resetEnvCacheForTests();

    const encrypted = encryptToken('EAAG_valid_ig_token', {
      key: validHexKey,
      aad: 'user-ig-1:instagram',
    });

    // Missing publish permission must fail honestly with integration_pending
    const noPermOutcome = await publishToInstagram(
      {
        userId: 'user-ig-1',
        sourceType: 'short',
        videoFileReference: buildSampleInstagramJobInput().videoFileReference,
        content: buildSampleInstagramJobInput().instagramContent,
      },
      {
        loadConnection: async () => ({
          accountId: '178414000012345',
          connectionStatus: 'connected',
          encryptedAccessToken: encrypted,
          grantedScopes: ['instagram_business_basic'],
        }),
      }
    );
    assert.equal(noPermOutcome.status, 'integration_pending');
    assert.equal(noPermOutcome.errorCode, 'INSTAGRAM_PERMISSION_MISSING');

    // Authorized connection executes container -> status poll -> media_publish -> permalink
    const apiCalls: string[] = [];
    let pollCount = 0;
    const publishedOutcome = await publishToInstagram(
      {
        userId: 'user-ig-1',
        sourceType: 'short',
        videoFileReference: buildSampleInstagramJobInput().videoFileReference,
        content: buildSampleInstagramJobInput().instagramContent,
      },
      {
        pollIntervalMs: 0,
        loadConnection: async () => ({
          accountId: '178414000012345',
          connectionStatus: 'connected',
          encryptedAccessToken: encrypted,
          grantedScopes: ['instagram_business_basic', 'instagram_business_content_publish'],
        }),
        fetchFn: async (input) => {
          const url = String(input);
          apiCalls.push(url);
          if (url.endsWith('/178414000012345/media')) {
            return new Response(JSON.stringify({id: 'creation_999'}), {status: 200});
          }
          if (url.includes('/creation_999')) {
            pollCount += 1;
            return new Response(
              JSON.stringify({
                status_code: pollCount === 1 ? 'IN_PROGRESS' : 'FINISHED',
              }),
              {status: 200}
            );
          }
          if (url.endsWith('/178414000012345/media_publish')) {
            return new Response(JSON.stringify({id: 'ig_published_777'}), {status: 200});
          }
          if (url.includes('/ig_published_777')) {
            return new Response(
              JSON.stringify({
                id: 'ig_published_777',
                permalink: 'https://www.instagram.com/reel/Cxyz123/',
              }),
              {status: 200}
            );
          }
          return new Response('{}', {status: 404});
        },
      }
    );

    assert.equal(publishedOutcome.status, 'published');
    assert.equal(publishedOutcome.postId, 'ig_published_777');
    assert.equal(publishedOutcome.publishedUrl, 'https://www.instagram.com/reel/Cxyz123/');
    assert.equal(pollCount, 2);
    assert.equal(apiCalls.length, 5);
  });

  it('supports HTTPS URL requirement, reminder fallback, atomic locks, retries, and duplicate prevention in worker', async () => {
    const store = new InMemoryScheduleStore();
    const baseNowMs = Date.parse('2026-12-10T10:00:00.000Z');
    const dueTimeIso = '2026-12-10T10:15:00.000Z';

    const okVerifier = async (rawUrl: string | null | undefined) => ({
      accessible: true,
      normalizedUrl: rawUrl ?? null,
      statusCode: 200,
      contentType: 'video/mp4',
      contentLengthBytes: 18_000_000,
      expiresAtIso: null,
      errorCode: null,
      reason: null,
    });

    // 1. Auto mode without HTTPS URL is rejected with clear fallback guidance
    await assert.rejects(
      () =>
        createInstagramScheduledJob(
          buildSampleInstagramJobInput({
            temporaryMediaUrl: null,
            scheduledAt: dueTimeIso,
            instagramScheduleFallback: 'auto',
          }),
          {store, nowMs: baseNowMs, verifyMediaUrlAccessibility: okVerifier}
        ),
      (err: Error & {code?: string}) => err.code === 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED'
    );

    // 2. Reminder mode without HTTPS URL saves reminder_pending and worker does NOT publish it
    const reminderJob = await createInstagramScheduledJob(
      buildSampleInstagramJobInput({
        temporaryMediaUrl: null,
        scheduledAt: dueTimeIso,
        instagramScheduleFallback: 'reminder',
      }),
      {store, nowMs: baseNowMs, verifyMediaUrlAccessibility: okVerifier}
    );
    assert.equal(reminderJob.overallStatus, 'reminder_pending');
    assert.equal(reminderJob.platformStatuses.instagram, 'reminder_pending');
    assert.equal(reminderJob.platformScheduleTypes?.instagram, 'manual_reminder');

    // 3. Auto scheduled job with idempotency deduplication
    const scheduledJob = await createInstagramScheduledJob(
      buildSampleInstagramJobInput({
        scheduledAt: dueTimeIso,
        idempotencyKey: 'sched-idem-1',
      }),
      {store, nowMs: baseNowMs, verifyMediaUrlAccessibility: okVerifier}
    );
    assert.equal(scheduledJob.overallStatus, 'scheduled');
    assert.equal(scheduledJob.platformStatuses.instagram, 'scheduled');

    const dupScheduledJob = await createInstagramScheduledJob(
      buildSampleInstagramJobInput({
        scheduledAt: dueTimeIso,
        idempotencyKey: 'sched-idem-1',
      }),
      {store, nowMs: baseNowMs, verifyMediaUrlAccessibility: okVerifier}
    );
    assert.equal(dupScheduledJob.jobId, scheduledJob.jobId);

    // 4. Not due yet at 10:10Z -> scanned 0
    const earlyTick = await runInstagramScheduledPublishTick({
      store,
      nowMs: Date.parse('2026-12-10T10:10:00.000Z'),
      verifyMediaUrlAccessibility: okVerifier,
      instagramAdapter: async () => {
        throw new Error('Must not run before scheduledAt');
      },
    });
    assert.equal(earlyTick.scanned, 0);

    // 5. Attempt 1 transient failure -> queued for retry (stays 'scheduled' with retryAfterAt)
    let igCalls = 0;
    const retryTick = await runInstagramScheduledPublishTick({
      store,
      nowMs: Date.parse('2026-12-10T10:16:00.000Z'),
      verifyMediaUrlAccessibility: okVerifier,
      instagramAdapter: async () => {
        igCalls += 1;
        return {
          platform: 'instagram',
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode: 'INSTAGRAM_GRAPH_NETWORK_ERROR',
          errorMessage: 'Temporary Meta gateway timeout',
        };
      },
    });
    assert.equal(retryTick.retried, 1);
    const afterRetry = await store.getJobById(scheduledJob.jobId);
    assert.equal(afterRetry?.overallStatus, 'scheduled');
    assert.equal(afterRetry?.retryCount, 1);
    assert.ok(afterRetry?.retryAfterAt);

    // 6. Concurrent ticks at retry window (10:20Z) publish EXACTLY ONCE via atomic lock
    const [tickA, tickB] = await Promise.all([
      runInstagramScheduledPublishTick({
        store,
        nowMs: Date.parse('2026-12-10T10:20:00.000Z'),
        verifyMediaUrlAccessibility: okVerifier,
        instagramAdapter: async () => {
          igCalls += 1;
          await new Promise((r) => setTimeout(r, 20));
          return {
            platform: 'instagram',
            status: 'published',
            postId: 'ig_final_001',
            publishedUrl: 'https://www.instagram.com/reel/final_001/',
            errorCode: null,
            errorMessage: null,
          };
        },
      }),
      runInstagramScheduledPublishTick({
        store,
        nowMs: Date.parse('2026-12-10T10:20:00.000Z'),
        verifyMediaUrlAccessibility: okVerifier,
        instagramAdapter: async () => {
          igCalls += 1;
          return {
            platform: 'instagram',
            status: 'published',
            postId: 'ig_duplicate_should_not_happen',
            publishedUrl: null,
            errorCode: null,
            errorMessage: null,
          };
        },
      }),
    ]);

    assert.equal(tickA.published + tickB.published, 1);
    assert.equal(igCalls, 2); // 1 transient fail + 1 publish only!
    const completed = await store.getJobById(scheduledJob.jobId);
    assert.equal(completed?.overallStatus, 'published');
    assert.equal(completed?.platformPostIds.instagram, 'ig_final_001');
    assert.equal(store.library.get(scheduledJob.jobId)?.overallStatus, 'published');

    // Reminder job must still remain reminder_pending untouched
    const remAfter = await store.getJobById(reminderJob.jobId);
    assert.equal(remAfter?.overallStatus, 'reminder_pending');
  });

  it('transitions job to failed after max retries and supports edit, reschedule, and cancel', async () => {
    const store = new InMemoryScheduleStore();
    const nowMs = Date.parse('2026-12-10T10:00:00.000Z');
    const okVerifier = async (rawUrl: string | null | undefined) => ({
      accessible: true,
      normalizedUrl: rawUrl ?? null,
      statusCode: 200,
      contentType: 'video/mp4',
      contentLengthBytes: 12_000_000,
      expiresAtIso: null,
      errorCode: null,
      reason: null,
    });

    const job = await createInstagramScheduledJob(
      buildSampleInstagramJobInput({scheduledAt: '2026-12-10T10:15:00.000Z'}),
      {store, nowMs, verifyMediaUrlAccessibility: okVerifier}
    );

    const transientFailAdapter = async () => ({
      platform: 'instagram' as const,
      status: 'failed' as const,
      postId: null,
      publishedUrl: null,
      errorCode: 'INSTAGRAM_CONTAINER_PROCESSING_TIMEOUT',
      errorMessage: 'Timeout',
    });

    // Attempt 1 (10:16) -> retried (retryCount 1, backoff 2m)
    await runInstagramScheduledPublishTick({
      store,
      nowMs: Date.parse('2026-12-10T10:16:00.000Z'),
      verifyMediaUrlAccessibility: okVerifier,
      instagramAdapter: transientFailAdapter,
    });
    // Attempt 2 (10:19) -> retried (retryCount 2, backoff 5m)
    await runInstagramScheduledPublishTick({
      store,
      nowMs: Date.parse('2026-12-10T10:19:00.000Z'),
      verifyMediaUrlAccessibility: okVerifier,
      instagramAdapter: transientFailAdapter,
    });
    // Attempt 3 (10:25) -> terminal failed!
    const third = await runInstagramScheduledPublishTick({
      store,
      nowMs: Date.parse('2026-12-10T10:25:00.000Z'),
      verifyMediaUrlAccessibility: okVerifier,
      instagramAdapter: transientFailAdapter,
    });
    assert.equal(third.failed, 1);
    assert.equal((await store.getJobById(job.jobId))?.overallStatus, 'failed');

    // Reschedule failed job back to scheduled with updated caption
    const rescheduled = await updateOrRescheduleScheduledJob(
      job.jobId,
      'user-ig-1',
      {
        scheduledAt: '2026-12-10T12:00:00.000Z',
        instagramContent: {caption: 'Updated Reel Caption'},
      },
      {store, nowMs: Date.parse('2026-12-10T10:30:00.000Z'), verifyMediaUrlAccessibility: okVerifier}
    );
    assert.equal(rescheduled.overallStatus, 'scheduled');
    assert.equal(rescheduled.retryCount, 0);
    assert.equal(rescheduled.instagramContent.caption, 'Updated Reel Caption');

    // Cancel job -> worker never runs it
    const cancelled = await cancelScheduledPublishingJob(job.jobId, 'user-ig-1', {
      store,
      nowMs: Date.parse('2026-12-10T10:35:00.000Z'),
    });
    assert.equal(cancelled.overallStatus, 'cancelled');
    const tickAfterCancel = await runInstagramScheduledPublishTick({
      store,
      nowMs: Date.parse('2026-12-10T12:05:00.000Z'),
      verifyMediaUrlAccessibility: okVerifier,
      instagramAdapter: async () => {
        throw new Error('Cancelled job must never run');
      },
    });
    assert.equal(tickAfterCancel.scanned, 0);
  });

  it('secures /scheduler/tick with X-Scheduler-Secret and serves schedule/edit/reschedule/cancel HTTP APIs', async () => {
    // Missing or wrong X-Scheduler-Secret -> 401
    const unauthTick = await fetch(`${baseUrl}/api/v1/test-sched/scheduler/tick`, {
      method: 'POST',
    });
    assert.equal(unauthTick.status, 401);

    const wrongSecretTick = await fetch(`${baseUrl}/api/v1/test-sched/scheduler/tick`, {
      method: 'POST',
      headers: {'X-Scheduler-Secret': 'wrong-secret'},
    });
    assert.equal(wrongSecretTick.status, 401);

    // Pre-validate HTTPS URL
    const urlCheckRes = await fetch(`${baseUrl}/api/v1/test-sched/validate-media-url`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer creator-a',
      },
      body: JSON.stringify({
        temporaryMediaUrl: 'https://media.jeenex.tech/clip_99.mp4',
      }),
    });
    assert.equal(urlCheckRes.status, 200);
    const urlCheckJson = (await urlCheckRes.json()) as {
      data: {accessible: boolean};
    };
    assert.equal(urlCheckJson.data.accessible, true);

    // Schedule job far in future -> save cleanly
    const futureAt = new Date(Date.now() + 3600_000).toISOString();
    const scheduleRes = await fetch(`${baseUrl}/api/v1/test-sched/jobs/schedule`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer creator-a',
      },
      body: JSON.stringify({
        ...buildSampleInstagramJobInput({scheduledAt: futureAt}),
        userId: undefined,
      }),
    });
    assert.equal(scheduleRes.status, 201);
    const scheduleJson = (await scheduleRes.json()) as {
      data: {job: PublishingJobRecord};
    };
    const jobId = scheduleJson.data.job.jobId;
    assert.equal(scheduleJson.data.job.overallStatus, 'scheduled');

    // Creator B cannot edit or cancel Creator A's job
    const forbiddenEdit = await fetch(`${baseUrl}/api/v1/test-sched/jobs/${jobId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer creator-b',
      },
      body: JSON.stringify({
        instagramContent: {caption: 'Hijack'},
      }),
    });
    assert.equal(forbiddenEdit.status, 404);

    // Creator A edits & reschedules via PATCH and POST /reschedule
    const nextFutureAt = new Date(Date.now() + 7200_000).toISOString();
    const rescheduleRes = await fetch(
      `${baseUrl}/api/v1/test-sched/jobs/${jobId}/reschedule`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer creator-a',
        },
        body: JSON.stringify({
          scheduledAt: nextFutureAt,
          scheduleTimezone: 'Asia/Kolkata',
        }),
      }
    );
    assert.equal(rescheduleRes.status, 200);

    // Move job due in store & trigger authorized /scheduler/tick
    const stored = await routeStore.getJobById(jobId);
    assert.ok(stored);
    stored.scheduledAt = new Date(Date.now() - 60_000).toISOString();
    await routeStore.saveJob(stored);

    const validTick = await fetch(`${baseUrl}/api/v1/test-sched/scheduler/tick`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Scheduler-Secret': schedulerSecret,
      },
      body: JSON.stringify({limit: 10}),
    });
    assert.equal(validTick.status, 200);
    const validTickText = await validTick.text();
    assert.ok(validTickText.length < 1000, `Expected compact tick response, got ${validTickText.length} bytes`);
    const tickJson = JSON.parse(validTickText) as {
      success: boolean;
      data: Record<string, unknown>;
    };
    assert.equal(tickJson.success, true);
    assert.equal(tickJson.data.published, 1);
    assert.deepEqual(Object.keys(tickJson.data).sort(), [
      'errorSummary',
      'executedAt',
      'failed',
      'integrationPending',
      'processed',
      'published',
      'retried',
      'scanned',
      'skippedLocked',
    ]);
    assert.equal('outcomes' in tickJson.data, false);
    assert.equal(validTickText.includes('user-ig-1'), false);
    assert.equal(validTickText.includes('publishedUrl'), false);

    // Cancel after already published returns 409 Conflict
    const cancelPublishedRes = await fetch(
      `${baseUrl}/api/v1/test-sched/jobs/${jobId}/cancel`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer creator-a'},
      }
    );
    assert.equal(cancelPublishedRes.status, 409);
  });

  it('keeps /scheduler/tick HTTP response tiny and bounded when multiple jobs fail with huge error messages', async () => {
    const busyStore = new InMemoryScheduleStore();
    const pastIso = new Date(Date.now() - 120_000).toISOString();

    for (let i = 0; i < 7; i += 1) {
      const job = await createInstagramScheduledJob(
        buildSampleInstagramJobInput({
          scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
          idempotencyKey: `huge-fail-${i}`,
        }),
        {
          store: busyStore,
          verifyMediaUrlAccessibility: async (rawUrl) => ({
            accessible: true,
            normalizedUrl: rawUrl ?? null,
            statusCode: 200,
            contentType: 'video/mp4',
            contentLengthBytes: 12_000_000,
            expiresAtIso: null,
            errorCode: null,
            reason: null,
          }),
        }
      );
      job.scheduledAt = pastIso;
      await busyStore.saveJob(job);
    }

    let failIdx = 0;
    const hugePadding = 'huge-error-padding-'.repeat(900);
    const localRouter = Router();
    localRouter.use(
      '/test-compact-fail',
      createPublishRouter({
        store: busyStore,
        schedulerSecret,
        verifyMediaUrlAccessibility: async (rawUrl) => ({
          accessible: true,
          normalizedUrl: rawUrl ?? null,
          statusCode: 200,
          contentType: 'video/mp4',
          contentLengthBytes: 12_000_000,
          expiresAtIso: null,
          errorCode: null,
          reason: null,
        }),
        instagramAdapter: async () => {
          const current = failIdx;
          failIdx += 1;
          return {
            platform: 'instagram',
            status: 'failed',
            postId: null,
            publishedUrl: null,
            errorCode: `IG_MOCK_ERR_${current}`,
            errorMessage: `Meta Graph API returned giant error #${current} token=secret_abc ${hugePadding}\nError: stack trace here`,
          };
        },
      })
    );

    const localApp = createApp(localRouter);
    const localServer = await new Promise<ReturnType<typeof localApp.listen>>((resolve) => {
      const s = localApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = localServer.address() as AddressInfo;
      // Trigger with empty POST body (exact cron-job.org pattern)
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/v1/test-compact-fail/scheduler/tick`, {
        method: 'POST',
        headers: {
          'X-Scheduler-Secret': schedulerSecret,
        },
      });
      assert.equal(res.status, 200);

      const rawText = await res.text();
      assert.ok(
        rawText.length < 1500,
        `Expected /scheduler/tick response < 1500 bytes, received ${rawText.length} bytes`
      );
      assert.equal(rawText.includes('huge-error-padding-'.repeat(10)), false);
      assert.equal(rawText.includes('stack trace here'), false);
      assert.equal(rawText.includes('secret_abc'), false);
      assert.equal(rawText.includes('user-ig-1'), false);
      assert.equal(rawText.includes('outcomes'), false);

      const json = JSON.parse(rawText) as {
        success: boolean;
        data: {
          scanned: number;
          processed: number;
          retried: number;
          failed: number;
          errorSummary: Array<{errorCode: string; count: number; message: string}>;
        };
      };
      assert.equal(json.success, true);
      assert.equal(json.data.scanned, 7);
      assert.equal(json.data.processed, 7);
      assert.equal(json.data.retried, 7);
      assert.equal(json.data.errorSummary.length, 5);
      for (const entry of json.data.errorSummary) {
        assert.ok(entry.message.length <= 120);
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        localServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it('returns a compact 500 JSON error without stack traces when scheduler tick throws an oversized error', async () => {
    const throwingStore = new InMemoryScheduleStore();
    throwingStore.listDueScheduledJobs = async () => {
      throw new Error(`Firestore failure access_token=top_secret ${'x'.repeat(12_000)}`);
    };

    const localRouter = Router();
    localRouter.use(
      '/test-compact-throw',
      createPublishRouter({
        store: throwingStore,
        schedulerSecret,
      })
    );

    const localApp = createApp(localRouter);
    const localServer = await new Promise<ReturnType<typeof localApp.listen>>((resolve) => {
      const s = localApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = localServer.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/v1/test-compact-throw/scheduler/tick`, {
        method: 'POST',
        headers: {
          'X-Scheduler-Secret': schedulerSecret,
        },
      });
      assert.equal(res.status, 500);

      const rawText = await res.text();
      assert.ok(
        rawText.length < 600,
        `Expected compact 500 error < 600 bytes, received ${rawText.length} bytes`
      );
      assert.equal(rawText.includes('top_secret'), false);
      assert.equal(rawText.includes('xxxx'), false);
      assert.equal(rawText.includes('stack'), false);

      const json = JSON.parse(rawText) as {
        success: boolean;
        error: {code: string; message: string};
      };
      assert.equal(json.success, false);
      assert.equal(json.error.code, 'SCHEDULER_TICK_FAILED');
    } finally {
      await new Promise<void>((resolve, reject) => {
        localServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it('prevents overlapping background scheduler runs, isolates errors, and stops cleanly', async () => {
    let activeCalls = 0;
    let totalCalls = 0;
    let capturedErrors = 0;

    const handle = startInstagramBackgroundScheduler({
      intervalMs: 60,
      runOnStart: false,
      onError: () => {
        capturedErrors += 1;
      },
      runTick: async () => {
        totalCalls += 1;
        activeCalls += 1;
        assert.equal(activeCalls, 1, 'Background ticks must never overlap');
        try {
          if (totalCalls === 1) {
            await new Promise((r) => setTimeout(r, 90));
            throw new Error('Transient tick failure');
          }
          return {
            executedAt: new Date().toISOString(),
            scanned: 0,
            processed: 0,
            published: 0,
            integrationPending: 0,
            retried: 0,
            failed: 0,
            skippedLocked: 0,
            outcomes: [],
          };
        } finally {
          activeCalls -= 1;
        }
      },
    });

    try {
      // Concurrently trigger twice while first tick is sleeping -> only 1 runs
      await Promise.all([handle.triggerNow(), handle.triggerNow()]);
      assert.equal(totalCalls, 1);
      assert.equal(capturedErrors, 1);

      // Next trigger runs cleanly after error recovery
      await handle.triggerNow();
      assert.equal(totalCalls, 2);
      assert.equal(handle.isRunning(), false);
    } finally {
      handle.stop();
    }

    const countAtStop = totalCalls;
    await handle.triggerNow();
    assert.equal(totalCalls, countAtStop);
  });

  it('supports Bearer secret on /scheduler/tick, throttled wake catch-up, stopAndDrain, and isolated POST /jobs/catch-up', async () => {
    const catchUpStore = new InMemoryScheduleStore();
    const pastIso = new Date(Date.now() - 180_000).toISOString();
    const futureIso = new Date(Date.now() + 3600_000).toISOString();

    const userAJob = await createInstagramScheduledJob(
      buildSampleInstagramJobInput({
        scheduledAt: futureIso,
        idempotencyKey: 'catchup-user-a',
      }),
      {
        store: catchUpStore,
        verifyMediaUrlAccessibility: async (rawUrl) => ({
          accessible: true,
          normalizedUrl: rawUrl ?? null,
          statusCode: 200,
          contentType: 'video/mp4',
          contentLengthBytes: 12_000_000,
          expiresAtIso: null,
          errorCode: null,
          reason: null,
        }),
      }
    );
    userAJob.scheduledAt = pastIso;
    await catchUpStore.saveJob(userAJob);

    const userBJob = await createInstagramScheduledJob(
      {
        ...buildSampleInstagramJobInput({
          scheduledAt: futureIso,
          idempotencyKey: 'catchup-user-b',
        }),
        userId: 'user-ig-2',
      },
      {
        store: catchUpStore,
        verifyMediaUrlAccessibility: async (rawUrl) => ({
          accessible: true,
          normalizedUrl: rawUrl ?? null,
          statusCode: 200,
          contentType: 'video/mp4',
          contentLengthBytes: 12_000_000,
          expiresAtIso: null,
          errorCode: null,
          reason: null,
        }),
      }
    );
    userBJob.scheduledAt = pastIso;
    await catchUpStore.saveJob(userBJob);

    const localRouter = Router();
    localRouter.use(
      '/test-catchup',
      createPublishRouter({
        store: catchUpStore,
        schedulerSecret,
        verifyToken: async (token) => {
          if (token === 'creator-a') return {uid: 'user-ig-1'};
          if (token === 'creator-b') return {uid: 'user-ig-2'};
          throw new Error('Unauthorized');
        },
        verifyMediaUrlAccessibility: async (rawUrl) => ({
          accessible: true,
          normalizedUrl: rawUrl ?? null,
          statusCode: 200,
          contentType: 'video/mp4',
          contentLengthBytes: 12_000_000,
          expiresAtIso: null,
          errorCode: null,
          reason: null,
        }),
        instagramAdapter: async ({userId}) => ({
          platform: 'instagram',
          status: 'published',
          postId: `ig_catchup_${userId}`,
          publishedUrl: `https://www.instagram.com/reel/${userId}/`,
          errorCode: null,
          errorMessage: null,
        }),
      })
    );

    const localApp = createApp(localRouter);
    const localServer = await new Promise<ReturnType<typeof localApp.listen>>((resolve) => {
      const s = localApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = localServer.address() as AddressInfo;

      // 1. Authenticated user catch-up processes ONLY creator-a's overdue job
      const unauthCatchUp = await fetch(
        `http://127.0.0.1:${addr.port}/api/v1/test-catchup/jobs/catch-up`,
        {method: 'POST'}
      );
      assert.equal(unauthCatchUp.status, 401);

      const userACatchUp = await fetch(
        `http://127.0.0.1:${addr.port}/api/v1/test-catchup/jobs/catch-up`,
        {
          method: 'POST',
          headers: {Authorization: 'Bearer creator-a'},
        }
      );
      assert.equal(userACatchUp.status, 200);
      const userAJson = (await userACatchUp.json()) as {
        success: boolean;
        data: {
          summary: {scanned: number; published: number};
          jobs: PublishingJobRecord[];
        };
      };
      assert.equal(userAJson.data.summary.scanned, 1);
      assert.equal(userAJson.data.summary.published, 1);
      assert.equal(
        (await catchUpStore.getJobById(userAJob.jobId))?.overallStatus,
        'published'
      );
      // User B's overdue job must remain untouched by User A's catch-up
      assert.equal(
        (await catchUpStore.getJobById(userBJob.jobId))?.overallStatus,
        'scheduled'
      );

      // 2. Authorization: Bearer <SCHEDULER_CRON_SECRET> triggers cron tick for remaining due job (User B)
      const bearerTickRes = await fetch(
        `http://127.0.0.1:${addr.port}/api/v1/test-catchup/scheduler/tick`,
        {
          method: 'POST',
          headers: {Authorization: `Bearer ${schedulerSecret}`},
        }
      );
      assert.equal(bearerTickRes.status, 200);
      const bearerJson = (await bearerTickRes.json()) as {
        success: boolean;
        data: {scanned: number; published: number};
      };
      assert.equal(bearerJson.data.scanned, 1);
      assert.equal(bearerJson.data.published, 1);
      assert.equal(
        (await catchUpStore.getJobById(userBJob.jobId))?.overallStatus,
        'published'
      );
    } finally {
      await new Promise<void>((resolve, reject) => {
        localServer.close((err) => (err ? reject(err) : resolve()));
      });
    }

    // 3. Throttled wake catch-up & graceful stopAndDrain
    resetSharedSchedulerForTests();
    let wakeCalls = 0;
    let tickFinished = false;
    const wakeHandle = startInstagramBackgroundScheduler({
      intervalMs: 60_000,
      runOnStart: false,
      runTick: async () => {
        wakeCalls += 1;
        await new Promise((r) => setTimeout(r, 40));
        tickFinished = true;
        return {
          executedAt: new Date().toISOString(),
          scanned: 0,
          processed: 0,
          published: 0,
          integrationPending: 0,
          retried: 0,
          failed: 0,
          skippedLocked: 0,
          outcomes: [],
        };
      },
    });
    registerSharedBackgroundScheduler(wakeHandle);

    assert.equal(triggerInstagramSchedulerWakeCatchUp('test_wake_1', 20_000), true);
    assert.equal(triggerInstagramSchedulerWakeCatchUp('test_wake_2', 20_000), false);
    await wakeHandle.stopAndDrain(1_000);
    assert.equal(wakeCalls, 1);
    assert.equal(tickFinished, true);
    resetSharedSchedulerForTests();
  });

  it('auto-schedules local device video + JPEG cover, survives restart hydration, publishes with cover_url, and handles missing staged media', async () => {
    const localTempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'jeenex-sched-local-')
    );
    const localStore = new InMemoryScheduleStore();
    const relayConfig = {origin: ''};
    let capturedCoverUrl: string | null = null;
    let capturedVideoUrl: string | null = null;

    const localRouter = Router();
    localRouter.use(
      '/test-local-sched',
      createPublishRouter({
        store: localStore,
        schedulerSecret,
        ephemeralStorageDir: localTempDir,
        get publicRelayOrigin() {
          return relayConfig.origin;
        },
        mediaRelayRoutePrefix: '/api/v1/test-local-sched',
        allowInsecureRelayForTest: true,
        verifyToken: async (token) => {
          if (token === 'creator-a') return {uid: 'user-ig-1'};
          throw new Error('Unauthorized');
        },
        instagramAdapter: async (input) => {
          capturedVideoUrl = input.videoFileReference.temporaryMediaUrl ?? null;
          capturedCoverUrl = input.coverUrl ?? null;
          return {
            platform: 'instagram',
            status: 'published',
            postId: 'ig_local_sched_post_1',
            publishedUrl: 'https://www.instagram.com/reel/LOCAL_SCHED/',
            errorCode: null,
            errorMessage: null,
          };
        },
      })
    );

    const localApp = createApp(localRouter);
    const localServer = await new Promise<ReturnType<typeof localApp.listen>>((resolve) => {
      const s = localApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = localServer.address() as AddressInfo;
      relayConfig.origin = `http://127.0.0.1:${addr.port}`;
      const futureAt = new Date(Date.now() + 3600_000).toISOString();

      // 1. Schedule local_device_reference job (no external temporaryMediaUrl required)
      const scheduleRes = await fetch(
        `${relayConfig.origin}/api/v1/test-local-sched/jobs/schedule`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer creator-a',
          },
          body: JSON.stringify({
            ...buildSampleInstagramJobInput({
              scheduledAt: futureAt,
              temporaryMediaUrl: null,
              instagramScheduleFallback: 'auto',
              idempotencyKey: 'local-sched-1',
            }),
            userId: undefined,
            videoFileReference: {
              fileName: 'device_sched_reel.mp4',
              mimeType: 'video/mp4',
              fileSizeBytes: 256,
              durationSeconds: 30,
              width: 1080,
              height: 1920,
              aspectRatio: '9:16',
              storageProvider: 'local_device_reference',
              deviceMediaId: 'dev_vid_sched_1',
              temporaryMediaUrl: null,
            },
          }),
        }
      );
      assert.equal(scheduleRes.status, 201);
      const schedJson = (await scheduleRes.json()) as {
        data: {job: PublishingJobRecord};
      };
      const jobId = schedJson.data.job.jobId;
      assert.equal(schedJson.data.job.platformStatuses.instagram, 'scheduled');
      assert.equal(
        schedJson.data.job.platformScheduleTypes?.instagram,
        'backend_scheduler'
      );

      // 2. Stage video & cover JPEG with ?purpose=schedule
      const stageVidRes = await fetch(
        `${relayConfig.origin}/api/v1/test-local-sched/jobs/${encodeURIComponent(jobId)}/instagram/media?purpose=schedule`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer creator-a',
            'Content-Type': 'video/mp4',
            'X-File-Name': 'device_sched_reel.mp4',
          },
          body: Buffer.from('000000206674797069736f6d', 'hex'),
        }
      );
      const stageVidJson = (await stageVidRes.json()) as {
        data: {
          mediaId: string;
          deliveryReady?: boolean;
          postPublishCleanupDelayHours?: number;
          storageUsage?: {usedBytes: number; fileCount: number; quotaBytes: number};
        };
      };
      assert.equal(stageVidJson.data.deliveryReady, true);
      assert.equal(stageVidJson.data.postPublishCleanupDelayHours, 24);
      assert.ok((stageVidJson.data.storageUsage?.usedBytes ?? 0) > 0);

      const stageCoverRes = await fetch(
        `${relayConfig.origin}/api/v1/test-local-sched/jobs/${encodeURIComponent(jobId)}/instagram/thumbnail?purpose=schedule`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer creator-a',
            'Content-Type': 'image/jpeg',
            'X-File-Name': 'cover.jpg',
          },
          body: Buffer.from('ffd8ffe000104a4649460001', 'hex'),
        }
      );
      assert.equal(stageCoverRes.status, 201);

      // 3. Simulate server restart: wipe in-memory map + run startup cleanup
      resetEphemeralMediaStoreForTests();
      const orphanCleaned = await cleanupOrphanedEphemeralRelayDirectory(localTempDir);
      assert.equal(orphanCleaned, 0, 'Schedule-staged files must survive server restart');

      // 4. Advance schedule due and run /scheduler/tick -> rehydrates from .meta sidecar & publishes with cover_url
      const storedJob = await localStore.getJobById(jobId);
      assert.ok(storedJob);
      storedJob.scheduledAt = new Date(Date.now() - 30_000).toISOString();
      await localStore.saveJob(storedJob);

      const tickRes = await fetch(
        `${relayConfig.origin}/api/v1/test-local-sched/scheduler/tick`,
        {
          method: 'POST',
          headers: {'X-Scheduler-Secret': schedulerSecret},
        }
      );
      assert.equal(tickRes.status, 200);
      const tickJson = (await tickRes.json()) as {data: {published: number}};
      assert.equal(tickJson.data.published, 1);
      assert.ok(capturedVideoUrl?.includes('/media/ig/'));
      assert.ok(capturedCoverUrl?.includes('/media/ig/'));

      const listLocalMediaFiles = async () =>
        (await fs.promises.readdir(localTempDir, {withFileTypes: true}))
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name);
      const listLocalSidecars = async () =>
        (await fs.promises.readdir(path.join(localTempDir, '.meta'), {withFileTypes: true}))
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name);

      // Published media must be RETAINED for 24 hours after successful publish (NOT deleted immediately)
      assert.equal(
        (await listLocalMediaFiles()).length,
        2,
        'Published scheduled media (video + cover) must be retained for 24 hours before cleanup'
      );
      assert.equal((await listLocalSidecars()).length, 2);

      const usageBefore24h = await getCloudStorageUsage({
        userId: 'user-ig-1',
        storageDir: localTempDir,
      });
      assert.equal(usageBefore24h.pendingCleanupCount, 2);
      assert.ok(usageBefore24h.usedBytes > 0);
      assert.equal(usageBefore24h.quotaBytes, 10 * 1024 * 1024 * 1024);

      // Cleanup at +23 hours must NOT delete published media
      const earlyCleanupCount = await cleanupUnusedOrDueMedia({
        storageDir: localTempDir,
        nowMs: Date.now() + 23 * 60 * 60 * 1000,
      });
      assert.equal(earlyCleanupCount, 0, 'Must NOT delete published scheduled video before 24 hours');
      assert.equal((await listLocalMediaFiles()).length, 2);

      // Cleanup at +24 hours + 1 min MUST delete published media and update storage usage to 0
      const dueCleanupCount = await cleanupUnusedOrDueMedia({
        storageDir: localTempDir,
        nowMs: Date.now() + POST_PUBLISH_CLEANUP_DELAY_MS + 60_000,
      });
      assert.equal(dueCleanupCount, 2, 'Must auto-delete published media 24 hours after publishing');
      assert.equal((await listLocalMediaFiles()).length, 0);
      assert.equal((await listLocalSidecars()).length, 0);

      const usageAfter24h = await getCloudStorageUsage({
        userId: 'user-ig-1',
        storageDir: localTempDir,
      });
      assert.equal(usageAfter24h.usedBytes, 0);
      assert.equal(usageAfter24h.pendingCleanupCount, 0);

      // 4b. GET /storage/usage endpoint must require auth and return quota summary
      const unauthUsage = await fetch(
        `${relayConfig.origin}/api/v1/test-local-sched/storage/usage`
      );
      assert.equal(unauthUsage.status, 401);
      const authUsage = await fetch(
        `${relayConfig.origin}/api/v1/test-local-sched/storage/usage`,
        {headers: {Authorization: 'Bearer creator-a'}}
      );
      assert.equal(authUsage.status, 200);
      const authUsageJson = (await authUsage.json()) as {
        success: boolean;
        data: {quotaBytes: number; postPublishCleanupDelayHours: number; usedBytes: number};
      };
      assert.equal(authUsageJson.success, true);
      assert.equal(authUsageJson.data.quotaBytes, 10 * 1024 * 1024 * 1024);
      assert.equal(authUsageJson.data.postPublishCleanupDelayHours, 24);
      assert.equal(authUsageJson.data.usedBytes, 0);

      // 5. Missing staged files on tick fail fast with INSTAGRAM_STAGED_MEDIA_MISSING
      const missingJob = await createInstagramScheduledJob(
        {
          ...buildSampleInstagramJobInput({
            scheduledAt: futureAt,
            temporaryMediaUrl: null,
            instagramScheduleFallback: 'auto',
            idempotencyKey: 'local-sched-missing',
          }),
          videoFileReference: {
            fileName: 'wiped.mp4',
            mimeType: 'video/mp4',
            fileSizeBytes: 128,
            durationSeconds: 15,
            width: 1080,
            height: 1920,
            aspectRatio: '9:16',
            storageProvider: 'local_device_reference',
            deviceMediaId: 'dev_vid_wiped',
            temporaryMediaUrl: null,
          },
        },
        {store: localStore}
      );
      missingJob.scheduledAt = new Date(Date.now() - 10_000).toISOString();
      await localStore.saveJob(missingJob);

      const missingTick = await runInstagramScheduledPublishTick({
        store: localStore,
        ephemeralStorageDir: localTempDir,
        publicRelayOrigin: relayConfig.origin,
        mediaRelayRoutePrefix: '/api/v1/test-local-sched',
        allowInsecureRelayForTest: true,
      });
      assert.equal(missingTick.failed, 1);
      assert.equal(missingTick.outcomes[0]?.errorCode, 'INSTAGRAM_STAGED_MEDIA_MISSING');
      assert.equal(missingTick.retried, 0);

      // 6. Terminal failure on a staged scheduled video MUST retain the file for retry
      const failJob = await createInstagramScheduledJob(
        {
          ...buildSampleInstagramJobInput({
            scheduledAt: futureAt,
            temporaryMediaUrl: null,
            instagramScheduleFallback: 'auto',
            idempotencyKey: 'local-sched-fail-retain',
          }),
          videoFileReference: {
            fileName: 'retain_on_fail.mp4',
            mimeType: 'video/mp4',
            fileSizeBytes: 12,
            durationSeconds: 15,
            width: 1080,
            height: 1920,
            aspectRatio: '9:16',
            storageProvider: 'local_device_reference',
            deviceMediaId: 'dev_vid_fail_retain',
            temporaryMediaUrl: null,
          },
        },
        {store: localStore}
      );
      const stageFailRes = await fetch(
        `${relayConfig.origin}/api/v1/test-local-sched/jobs/${encodeURIComponent(failJob.jobId)}/instagram/media?purpose=schedule`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer creator-a',
            'Content-Type': 'video/mp4',
            'X-File-Name': 'retain_on_fail.mp4',
          },
          body: Buffer.from('000000206674797069736f6d', 'hex'),
        }
      );
      assert.equal(stageFailRes.status, 201);
      failJob.scheduledAt = new Date(Date.now() - 10_000).toISOString();
      await localStore.saveJob(failJob);

      const failTick = await runInstagramScheduledPublishTick({
        store: localStore,
        ephemeralStorageDir: localTempDir,
        publicRelayOrigin: relayConfig.origin,
        mediaRelayRoutePrefix: '/api/v1/test-local-sched',
        allowInsecureRelayForTest: true,
        instagramAdapter: async () => ({
          platform: 'instagram',
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode: 'INSTAGRAM_OAUTH_TOKEN_EXPIRED',
          errorMessage: 'Simulated expired token',
        }),
      });
      assert.equal(failTick.failed, 1);

      // Even 48 hours later, failed retained video MUST NOT be auto-deleted
      const sweptAfter48h = await cleanupUnusedOrDueMedia({
        storageDir: localTempDir,
        nowMs: Date.now() + 48 * 60 * 60 * 1000,
      });
      assert.equal(sweptAfter48h, 0, 'Failed scheduled video must be retained for retry');
      const retainUsage = await getCloudStorageUsage({
        userId: 'user-ig-1',
        storageDir: localTempDir,
      });
      assert.equal(retainUsage.failedRetainedCount, 1);
      assert.ok(retainUsage.usedBytes > 0);
    } finally {
      resetEphemeralMediaStoreForTests();
      await fs.promises.rm(localTempDir, {recursive: true, force: true});
      await fs.promises.rm(`${localTempDir}.meta`, {recursive: true, force: true});
      await new Promise<void>((resolve, reject) => {
        localServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it('prevents false skippedLocked scans on YouTube/Facebook native scheduled jobs, recovers stale/corrupted locks, logs skip diagnostics, isolates secondary write failures, and blocks duplicate manual publish', async () => {
    const {
      FirestorePublishingStore,
      classifyInstagramScheduleEligibility,
      isScheduleLockActive,
    } = await import('../src/services/publishing/publishingJobService.js');
    const {publishStagedInstagramMedia} = await import(
      '../src/services/publishing/multiPlatformPublishService.js'
    );

    const nowMs = Date.parse('2026-12-19T10:00:00.000Z');
    const nowIso = new Date(nowMs).toISOString();

    const makeBaseJob = (
      jobId: string,
      overrides: Partial<PublishingJobRecord>
    ): PublishingJobRecord => ({
      jobId,
      userId: 'user-ig-1',
      sourceType: 'short',
      videoFileReference: {
        fileName: `${jobId}.mp4`,
        mimeType: 'video/mp4',
        fileSizeBytes: 2_000_000,
        durationSeconds: 30,
        width: 1080,
        height: 1920,
        aspectRatio: '9:16',
        storageProvider: 'external_url',
        temporaryMediaUrl: `https://media.jeenex.tech/${jobId}.mp4`,
      },
      thumbnailReference: null,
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
        caption: `Caption for ${jobId}`,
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
      scheduledAt: '2026-12-19T09:50:00.000Z',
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
      createdAt: '2026-12-19T09:00:00.000Z',
      updatedAt: '2026-12-19T09:00:00.000Z',
      completedAt: null,
      ...overrides,
    });

    const ytNativeJob1 = makeBaseJob('yt_native_1', {
      youtubeContent: {
        enabled: true,
        title: 'YT Scheduled 1',
        description: '',
        hashtags: [],
        tags: [],
        privacy: 'public',
      },
      instagramContent: {enabled: false, caption: '', hashtags: [], shareToFeed: true},
      platformStatuses: {youtube: 'scheduled', facebook: 'not_selected', instagram: 'not_selected'},
      platformScheduleTypes: {youtube: 'native', facebook: 'none', instagram: 'none'},
    });
    const fbNativeJob2 = makeBaseJob('fb_native_2', {
      facebookContent: {
        enabled: true,
        caption: 'FB Scheduled 2',
        hashtags: [],
        publishingType: 'video',
      },
      instagramContent: {enabled: false, caption: '', hashtags: [], shareToFeed: true},
      platformStatuses: {youtube: 'not_selected', facebook: 'scheduled', instagram: 'not_selected'},
      platformScheduleTypes: {youtube: 'none', facebook: 'native', instagram: 'none'},
    });
    const ytFbNativeJob3 = makeBaseJob('yt_fb_native_3', {
      youtubeContent: {
        enabled: true,
        title: 'YT/FB Scheduled 3',
        description: '',
        hashtags: [],
        tags: [],
        privacy: 'public',
      },
      facebookContent: {
        enabled: true,
        caption: 'FB part',
        hashtags: [],
        publishingType: 'reel',
      },
      instagramContent: {enabled: false, caption: '', hashtags: [], shareToFeed: true},
      platformStatuses: {youtube: 'scheduled', facebook: 'scheduled', instagram: 'not_selected'},
      platformScheduleTypes: {youtube: 'native', facebook: 'native', instagram: 'none'},
    });
    const igDueJob = makeBaseJob('ig_due_ok', {});
    const igStaleLockJob = makeBaseJob('ig_stale_lock', {
      overallStatus: 'publishing',
      platformStatuses: {youtube: 'not_selected', facebook: 'not_selected', instagram: 'uploading'},
      executionLockId: 'lock_old',
      lockedAt: new Date(nowMs - 11 * 60 * 1000).toISOString(),
    });
    const igFutureCorruptLockJob = makeBaseJob('ig_future_corrupt', {
      overallStatus: 'publishing',
      platformStatuses: {youtube: 'not_selected', facebook: 'not_selected', instagram: 'uploading'},
      executionLockId: 'lock_corrupt',
      lockedAt: new Date(nowMs + 2 * 60 * 60 * 1000).toISOString(),
    });
    const igActiveLockJob = makeBaseJob('ig_active_lock', {
      overallStatus: 'publishing',
      platformStatuses: {youtube: 'not_selected', facebook: 'not_selected', instagram: 'uploading'},
      executionLockId: 'lock_live',
      lockedAt: new Date(nowMs - 60 * 1000).toISOString(),
    });
    const igSmallSkewLockJob = makeBaseJob('ig_small_skew', {
      overallStatus: 'publishing',
      platformStatuses: {youtube: 'not_selected', facebook: 'not_selected', instagram: 'uploading'},
      executionLockId: 'lock_skew',
      lockedAt: new Date(nowMs + 30 * 1000).toISOString(),
    });

    assert.equal(isScheduleLockActive(igActiveLockJob, nowMs), true);
    assert.equal(isScheduleLockActive(igSmallSkewLockJob, nowMs), true);
    assert.equal(isScheduleLockActive(igStaleLockJob, nowMs), false);
    assert.equal(isScheduleLockActive(igFutureCorruptLockJob, nowMs), false);
    assert.equal(classifyInstagramScheduleEligibility(ytNativeJob1, nowMs), 'not_instagram_scheduler');
    assert.equal(classifyInstagramScheduleEligibility(igActiveLockJob, nowMs), 'active_lock');
    assert.equal(classifyInstagramScheduleEligibility(igDueJob, nowMs), 'eligible');
    assert.equal(classifyInstagramScheduleEligibility(igStaleLockJob, nowMs), 'eligible');
    assert.equal(classifyInstagramScheduleEligibility(igFutureCorruptLockJob, nowMs), 'eligible');

    const docs = [
      ytNativeJob1,
      fbNativeJob2,
      ytFbNativeJob3,
      igDueJob,
      igStaleLockJob,
      igFutureCorruptLockJob,
      igActiveLockJob,
      igSmallSkewLockJob,
    ];

    const buildQuery = (filters: Array<{field: string; op: string; value: unknown}>) => ({
      where(field: string, op: string, value: unknown) {
        return buildQuery([...filters, {field, op, value}]);
      },
      orderBy() {
        return buildQuery(filters);
      },
      limit() {
        return buildQuery(filters);
      },
      async get() {
        const matched = docs.filter((doc) =>
          filters.every((f) => {
            const val = (doc as unknown as Record<string, unknown>)[f.field];
            if (f.op === '==') return val === f.value;
            if (f.op === '<=') return typeof val === 'string' && typeof f.value === 'string' && val <= f.value;
            return false;
          })
        );
        return {docs: matched.map((item) => ({data: () => structuredClone(item)}))};
      },
    });

    const mockFirestore = {
      collection() {
        return buildQuery([]);
      },
    } as unknown as import('firebase-admin/firestore').Firestore;

    const fsStore = new FirestorePublishingStore(() => mockFirestore);
    const due = await fsStore.listDueScheduledJobs(nowIso, 20);
    assert.deepEqual(
      due.map((j) => j.jobId).sort(),
      ['ig_due_ok', 'ig_future_corrupt', 'ig_stale_lock'],
      'Must exclude 3 YouTube/Facebook native scheduled jobs and genuinely active locks while recovering stale and corrupted locks'
    );

    // Verify worker publishes eligible + stale/corrupt jobs once, logs SKIP_ACTIVE_LOCK on contention,
    // and survives secondary content_library / audit_log write failures without aborting the tick.
    const workerStore = new InMemoryScheduleStore();
    await workerStore.saveJob(igDueJob);
    await workerStore.saveJob(igStaleLockJob);
    await workerStore.saveJob(igFutureCorruptLockJob);
    await workerStore.saveJob(igActiveLockJob);

    workerStore.upsertContentLibrary = async () => {
      throw new Error('Transient content_library write failure');
    };
    workerStore.appendAuditLog = async () => {
      throw new Error('Transient audit_log write failure');
    };

    const publishedIds: string[] = [];
    const tickSummary = await runInstagramScheduledPublishTick({
      store: workerStore,
      nowMs,
      nowIso,
      verifyMediaUrlAccessibility: async (url) => ({
        accessible: true,
        normalizedUrl: url ?? null,
        statusCode: 200,
        contentType: 'video/mp4',
        expiresAtIso: null,
        errorCode: null,
        reason: null,
      }),
      instagramAdapter: async (input) => {
        publishedIds.push(input.videoFileReference.fileName);
        return {
          platform: 'instagram',
          status: 'published',
          postId: `ig_post_${input.videoFileReference.fileName}`,
          publishedUrl: `https://www.instagram.com/reel/${input.videoFileReference.fileName}/`,
          errorCode: null,
          errorMessage: null,
        };
      },
    });

    assert.equal(tickSummary.scanned, 4);
    assert.equal(tickSummary.published, 3);
    assert.equal(tickSummary.failed, 0);
    assert.equal(tickSummary.skippedLocked, 1);
    assert.equal(publishedIds.length, 3);

    const skippedOutcome = tickSummary.outcomes.find((o) => o.jobId === 'ig_active_lock');
    assert.equal(skippedOutcome?.action, 'skipped_locked');
    assert.equal(skippedOutcome?.errorCode, 'SKIP_ACTIVE_LOCK');

    // Second tick must NOT duplicate-publish any of the 3 published jobs
    const tick2 = await runInstagramScheduledPublishTick({
      store: workerStore,
      nowMs: nowMs + 30_000,
      nowIso: new Date(nowMs + 30_000).toISOString(),
      instagramAdapter: async () => {
        throw new Error('Should never duplicate publish already published jobs');
      },
    });
    assert.equal(tick2.published, 0);
    assert.equal(tick2.skippedLocked, 1);

    // Manual publish endpoint must reject while active scheduler lock is held
    await workerStore.saveJob({
      ...igActiveLockJob,
      lockedAt: new Date(Date.now() - 30_000).toISOString(),
    });
    await assert.rejects(
      () => publishStagedInstagramMedia('ig_active_lock', 'user-ig-1', {store: workerStore}),
      (err: unknown) =>
        Boolean(
          err &&
            typeof err === 'object' &&
            (err as {code?: string}).code === 'INSTAGRAM_PUBLISH_IN_PROGRESS'
        )
    );
  });
});


