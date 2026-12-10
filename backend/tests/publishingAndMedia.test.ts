import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import {after, before, describe, it} from 'node:test';
import {Router} from 'express';
import {createApp} from '../src/app.js';
import {resetEnvCacheForTests} from '../src/config/env.js';
import {createPlatformsRouter} from '../src/routes/v1/platforms.js';
import {createPublishRouter} from '../src/routes/v1/publish.js';
import {validateTemporaryMediaUrl} from '../src/services/media/mediaStorageService.js';
import {validateMultiPlatformPublishing} from '../src/services/publishing/mediaValidationService.js';
import {
  createAndExecutePublishingJob,
  retryPublishingJobPlatforms,
} from '../src/services/publishing/multiPlatformPublishService.js';
import type {PublishingStore} from '../src/services/publishing/publishingJobService.js';
import type {ContentLibraryRecord, PublishingJobRecord} from '../src/types/publishing.js';

class InMemoryPublishingStore implements PublishingStore {
  public jobs = new Map<string, PublishingJobRecord>();
  public library = new Map<string, ContentLibraryRecord>();
  public audits: Array<{userId: string; action: string; metadata: Record<string, unknown>}> = [];

  async getJobById(jobId: string): Promise<PublishingJobRecord | null> {
    return this.jobs.get(jobId) ?? null;
  }

  async findJobByIdempotencyKey(
    userId: string,
    idempotencyKey: string
  ): Promise<PublishingJobRecord | null> {
    for (const job of this.jobs.values()) {
      if (job.userId === userId && job.idempotencyKey === idempotencyKey) {
        return job;
      }
    }
    return null;
  }

  async listJobsByUser(userId: string, limitCount = 50): Promise<PublishingJobRecord[]> {
    return Array.from(this.jobs.values())
      .filter((job) => job.userId === userId)
      .slice(0, limitCount);
  }

  async listDueScheduledJobs(nowIso: string, limitCount = 20): Promise<PublishingJobRecord[]> {
    const nowMs = Date.parse(nowIso);
    return Array.from(this.jobs.values())
      .filter((job) => {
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
    if (job.cancelledAt || job.overallStatus === 'cancelled') return null;
    if (!job.instagramContent?.enabled || job.platformScheduleTypes?.instagram !== 'backend_scheduler') {
      return null;
    }
    if (job.platformStatuses.instagram === 'published' || Boolean(job.platformPostIds.instagram)) {
      return null;
    }
    if (job.platformStatuses.instagram !== 'scheduled' && job.platformStatuses.instagram !== 'uploading') {
      return null;
    }
    if (job.scheduledAt && Date.parse(job.scheduledAt) > nowMs) return null;
    if (job.retryAfterAt && Date.parse(job.retryAfterAt) > nowMs) return null;
    if (job.executionLockId && job.lockedAt) {
      const age = nowMs - Date.parse(job.lockedAt);
      if (!Number.isNaN(age) && age < lockTtlMs) return null;
    }
    const updated: PublishingJobRecord = {
      ...structuredClone(job),
      executionLockId: lockId,
      lockedAt: nowIso,
      platformStatuses: {...job.platformStatuses, instagram: 'uploading'},
      overallStatus: 'publishing',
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

describe('Phase 2 media validation, SSRF protection, and multi-platform publishing', () => {
  let baseUrl = '';
  let closeServer: () => Promise<void>;
  const routeStore = new InMemoryPublishingStore();

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.FRONTEND_URL = 'https://jeenex-live.onrender.com';
    delete process.env.YOUTUBE_CLIENT_ID;
    delete process.env.YOUTUBE_CLIENT_SECRET;
    delete process.env.META_APP_ID;
    delete process.env.META_APP_SECRET;
    resetEnvCacheForTests();

    const verifyToken = async (token: string) => {
      if (token === 'user-a-token') {
        return {
          uid: 'user-a',
          email: 'a@jeenex.tech',
          emailVerified: true,
          name: 'Creator A',
          picture: null,
        };
      }
      if (token === 'user-b-token') {
        return {
          uid: 'user-b',
          email: 'b@jeenex.tech',
          emailVerified: true,
          name: 'Creator B',
          picture: null,
        };
      }
      throw new Error('Invalid token');
    };

    const extraRouter = Router();
    extraRouter.use(
      '/test-publishing',
      createPublishRouter({
        verifyToken,
        store: routeStore,
      })
    );
    extraRouter.use(
      '/test-platforms',
      createPlatformsRouter({
        verifyToken,
      })
    );

    const app = createApp(extraRouter);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    closeServer = () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
  });

  after(async () => {
    await closeServer();
    resetEnvCacheForTests();
  });

  it('blocks SSRF targets and non-HTTPS temporary media URLs while allowing valid public HTTPS URLs', () => {
    assert.equal(validateTemporaryMediaUrl('http://cdn.example.com/reel.mp4').valid, false);
    assert.equal(validateTemporaryMediaUrl('https://127.0.0.1/reel.mp4').valid, false);
    assert.equal(validateTemporaryMediaUrl('https://169.254.169.254/latest/meta-data').valid, false);
    assert.equal(validateTemporaryMediaUrl('https://192.168.1.50/reel.mp4').valid, false);
    assert.equal(validateTemporaryMediaUrl('https://localhost/reel.mp4').valid, false);
    assert.equal(validateTemporaryMediaUrl('https://user:pass@cdn.example.com/reel.mp4').valid, false);

    const validResult = validateTemporaryMediaUrl('https://cdn.example.com/media/reel_01.mp4');
    assert.equal(validResult.valid, true);
    assert.equal(validResult.normalizedUrl, 'https://cdn.example.com/media/reel_01.mp4');
  });

  it('enforces platform-specific Shorts and Reels limits independently', () => {
    const result = validateMultiPlatformPublishing({
      sourceType: 'short',
      videoFileReference: {
        fileName: 'tip_vertical.mp4',
        mimeType: 'video/mp4',
        fileSizeBytes: 24_000_000,
        durationSeconds: 120,
        width: 1080,
        height: 1920,
        aspectRatio: '9:16',
        storageProvider: 'external_url',
        temporaryMediaUrl: 'https://cdn.example.com/tip_vertical.mp4',
      },
      youtubeContent: {
        enabled: true,
        title: 'Health & Fitness Daily Tip',
        description: 'Quick 2-minute breakdown for busy creators.',
        hashtags: ['#Shorts', '#Fitness'],
        tags: ['fitness', 'shorts'],
        privacy: 'public',
      },
      facebookContent: {
        enabled: true,
        caption: 'Quick 2-minute breakdown.',
        hashtags: ['#Reels'],
        publishingType: 'reel',
      },
      instagramContent: {
        enabled: true,
        caption: 'Quick 2-minute breakdown.',
        hashtags: ['#Reels'],
        shareToFeed: true,
      },
    });

    assert.equal(result.checks.youtube.valid, true);
    assert.equal(result.checks.facebook.valid, false);
    assert.equal(result.checks.instagram.valid, false);
    assert.equal(result.valid, false);
  });

  it('reports honest integration_pending when official OAuth credentials are missing and never fakes success', async () => {
    const store = new InMemoryPublishingStore();
    const job = await createAndExecutePublishingJob(
      {
        userId: 'user-a',
        mode: 'publish',
        sourceType: 'video',
        videoFileReference: {
          fileName: 'studio_episode.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 85_000_000,
          durationSeconds: 75,
          width: 1080,
          height: 1920,
          aspectRatio: '9:16',
          storageProvider: 'external_url',
          temporaryMediaUrl: 'https://cdn.example.com/studio_episode.mp4',
        },
        thumbnailReference: {
          fileName: 'cover.jpg',
          mimeType: 'image/jpeg',
          width: 1280,
          height: 720,
        },
        youtubeContent: {
          enabled: true,
          title: 'Episode 12 Launch',
          description: 'Full studio launch walkthrough.',
          hashtags: ['#JeenexLive'],
          tags: ['launch'],
          privacy: 'public',
        },
        facebookContent: {
          enabled: true,
          caption: 'Watch Episode 12 on Facebook Page.',
          hashtags: ['#JeenexLive'],
          publishingType: 'video',
        },
        instagramContent: {
          enabled: true,
          caption: 'Episode 12 highlight reel.',
          hashtags: ['#Reels'],
          shareToFeed: true,
        },
      },
      {store}
    );

    assert.equal(job.overallStatus, 'integration_pending');
    assert.equal(job.platformStatuses.youtube, 'integration_pending');
    assert.equal(job.platformStatuses.facebook, 'integration_pending');
    assert.equal(job.platformStatuses.instagram, 'integration_pending');
    assert.equal(job.platformPostIds.youtube, null);
    assert.equal(job.publishedUrls.youtube, null);
  });

  it('handles partial failure, prevents duplicate publishing, and retries only failed platforms', async () => {
    const store = new InMemoryPublishingStore();
    let ytCalls = 0;
    let fbAttempt = 0;

    const job = await createAndExecutePublishingJob(
      {
        userId: 'user-a',
        idempotencyKey: 'idem-001',
        mode: 'publish',
        sourceType: 'short',
        videoFileReference: {
          fileName: 'vertical_clip.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 12_000_000,
          durationSeconds: 45,
          width: 1080,
          height: 1920,
          aspectRatio: '9:16',
          storageProvider: 'external_url',
          temporaryMediaUrl: 'https://cdn.example.com/vertical_clip.mp4',
        },
        thumbnailReference: null,
        youtubeContent: {
          enabled: true,
          title: 'Short Clip',
          description: 'YouTube Short caption',
          hashtags: ['#Shorts'],
          tags: ['short'],
          privacy: 'public',
        },
        facebookContent: {
          enabled: true,
          caption: 'Facebook Reel caption',
          hashtags: ['#Reels'],
          publishingType: 'reel',
        },
        instagramContent: {
          enabled: true,
          caption: 'Instagram Reel caption',
          hashtags: ['#Reels'],
          shareToFeed: true,
        },
      },
      {
        store,
        adapters: {
          youtube: async () => {
            ytCalls += 1;
            return {
              platform: 'youtube',
              status: 'published',
              postId: 'yt_vid_001',
              publishedUrl: 'https://youtube.com/shorts/yt_vid_001',
              errorCode: null,
              errorMessage: null,
            };
          },
          facebook: async () => {
            fbAttempt += 1;
            if (fbAttempt === 1) {
              return {
                platform: 'facebook',
                status: 'failed',
                postId: null,
                publishedUrl: null,
                errorCode: 'META_TRANSIENT_500',
                errorMessage: 'Temporary Meta Graph timeout',
              };
            }
            return {
              platform: 'facebook',
              status: 'published',
              postId: 'fb_reel_001',
              publishedUrl: 'https://facebook.com/reel/fb_reel_001',
              errorCode: null,
              errorMessage: null,
            };
          },
          instagram: async () => ({
            platform: 'instagram',
            status: 'published',
            postId: 'ig_reel_001',
            publishedUrl: 'https://instagram.com/reel/ig_reel_001',
            errorCode: null,
            errorMessage: null,
          }),
        },
      }
    );

    assert.equal(job.overallStatus, 'partial_failed');
    assert.equal(job.platformStatuses.youtube, 'published');
    assert.equal(job.platformStatuses.facebook, 'failed');
    assert.equal(job.platformStatuses.instagram, 'published');

    // Idempotent duplicate submit returns the existing job without re-running adapters
    const duplicate = await createAndExecutePublishingJob(
      {
        userId: 'user-a',
        idempotencyKey: 'idem-001',
        mode: 'publish',
        sourceType: 'short',
        videoFileReference: job.videoFileReference,
        thumbnailReference: null,
        youtubeContent: job.youtubeContent,
        facebookContent: job.facebookContent,
        instagramContent: job.instagramContent,
      },
      {store}
    );
    assert.equal(duplicate.jobId, job.jobId);
    assert.equal(ytCalls, 1);

    // Retry should ONLY run Facebook and leave YouTube/Instagram untouched
    const retried = await retryPublishingJobPlatforms(job.jobId, 'user-a', ['facebook'], {
      store,
      adapters: {
        youtube: async () => {
          ytCalls += 1;
          throw new Error('Should not re-publish already published YouTube video');
        },
        facebook: async () => {
          fbAttempt += 1;
          return {
            platform: 'facebook',
            status: 'published',
            postId: 'fb_reel_001',
            publishedUrl: 'https://facebook.com/reel/fb_reel_001',
            errorCode: null,
            errorMessage: null,
          };
        },
        instagram: async () => {
          throw new Error('Should not re-publish already published Instagram reel');
        },
      },
    });

    assert.equal(ytCalls, 1);
    assert.equal(fbAttempt, 2);
    assert.equal(retried.overallStatus, 'published');
    assert.equal(retried.publishedUrls.facebook, 'https://facebook.com/reel/fb_reel_001');
  });

  it('requires authentication on publishing & platforms endpoints and isolates user jobs', async () => {
    const unauthConn = await fetch(`${baseUrl}/api/v1/platforms/connections`);
    assert.equal(unauthConn.status, 401);

    const unauthJobs = await fetch(`${baseUrl}/api/v1/publishing/jobs`);
    assert.equal(unauthJobs.status, 401);

    const connRes = await fetch(`${baseUrl}/api/v1/test-platforms/connections`, {
      headers: {Authorization: 'Bearer user-a-token'},
    });
    assert.equal(connRes.status, 200);
    const connData = (await connRes.json()) as {
      success: boolean;
      data: {connections: Array<{platform: string; connectionStatus: string}>};
    };
    assert.equal(connData.success, true);
    assert.equal(connData.data.connections.length, 3);

    // Create draft as User A
    const draftRes = await fetch(`${baseUrl}/api/v1/test-publishing/jobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer user-a-token',
      },
      body: JSON.stringify({
        mode: 'draft',
        sourceType: 'video',
        videoFileReference: {
          fileName: 'draft_video.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 5000000,
          durationSeconds: 180,
          width: 1920,
          height: 1080,
          aspectRatio: '16:9',
          storageProvider: 'local_device_reference',
          temporaryMediaUrl: null,
        },
        thumbnailReference: null,
        youtubeContent: {
          enabled: true,
          title: 'Draft Episode',
          description: 'Draft description',
          hashtags: ['#Jeenex'],
          tags: ['jeenex'],
          privacy: 'private',
        },
        facebookContent: {
          enabled: false,
          caption: '',
          hashtags: [],
          publishingType: 'video',
        },
        instagramContent: {
          enabled: false,
          caption: '',
          hashtags: [],
          shareToFeed: true,
        },
      }),
    });
    assert.equal(draftRes.status, 201);
    const draftPayload = (await draftRes.json()) as {
      data: {job: PublishingJobRecord};
    };
    const createdJobId = draftPayload.data.job.jobId;

    // User B cannot read User A's job
    const forbiddenJobRes = await fetch(`${baseUrl}/api/v1/test-publishing/jobs/${createdJobId}`, {
      headers: {Authorization: 'Bearer user-b-token'},
    });
    assert.equal(forbiddenJobRes.status, 404);
  });
});
