import assert from 'node:assert/strict';
import test from 'node:test';
import {
  retryPublishingJobPlatformsWithSession,
  type PlatformPublishAdapters,
} from '../src/services/publishing/multiPlatformPublishService.js';
import type {PublishingStore} from '../src/services/publishing/publishingJobService.js';
import type {
  ContentLibraryRecord,
  PlatformId,
  PublishingJobRecord,
} from '../src/types/publishing.js';

class InMemoryPublishingStore implements PublishingStore {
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
    _nowIso: string,
    _limitCount = 20,
    _options?: {userId?: string}
  ): Promise<PublishingJobRecord[]> {
    return [];
  }

  async acquireScheduleLock(
    _jobId: string,
    _lockId: string,
    _nowIso: string,
    _lockTtlMs: number
  ): Promise<PublishingJobRecord | null> {
    return null;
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

function createMixedJob(): PublishingJobRecord {
  return {
    jobId: 'job-retry-guard-1',
    userId: 'user-1',
    sourceType: 'short',
    videoFileReference: {
      fileName: 'clip.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 1024,
      durationSeconds: 15,
      storageProvider: 'local_device_reference',
    },
    thumbnailReference: null,
    youtubeContent: {
      enabled: true,
      title: 'Test Clip',
      description: 'Desc',
      hashtags: [],
      tags: ['test'],
      privacy: 'public',
      publishAt: null,
    },
    facebookContent: {
      enabled: true,
      title: 'Test Clip',
      caption: 'Desc',
      hashtags: [],
      publishingType: 'reel',
      publishAt: null,
    },
    instagramContent: {
      enabled: true,
      caption: 'Test Clip',
      hashtags: [],
      shareToFeed: true,
      publishAt: null,
    },
    platformStatuses: {
      youtube: 'published',
      facebook: 'scheduled',
      instagram: 'failed',
    },
    platformPostIds: {
      // Intentionally null to ensure retry guard relies on status, not just postId.
      youtube: null,
      facebook: null,
      instagram: null,
    },
    publishedUrls: {
      youtube: 'https://youtube.com/shorts/already-live',
      facebook: null,
      instagram: null,
    },
    retryInformation: {
      youtube: {attempts: 1, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      facebook: {attempts: 1, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      instagram: {
        attempts: 1,
        lastError: 'Previous transient IG failure',
        lastErrorCode: 'IG_TEMP_ERR',
        lastAttemptAt: '2026-12-21T08:00:00.000Z',
      },
    },
    overallStatus: 'partial_failed',
    createdAt: '2026-12-21T08:00:00.000Z',
    updatedAt: '2026-12-21T08:01:00.000Z',
    completedAt: null,
  };
}

test('retryPublishingJobPlatformsWithSession never republishes published or scheduled platforms even without platformPostId', async () => {
  const store = new InMemoryPublishingStore();
  const job = createMixedJob();
  await store.saveJob(job);

  const calledPlatforms: PlatformId[] = [];
  const adapters: PlatformPublishAdapters = {
    youtube: async () => {
      calledPlatforms.push('youtube');
      return {
        platform: 'youtube',
        status: 'published',
        postId: 'yt-dup',
        publishedUrl: 'https://youtube.com/shorts/dup',
        errorCode: null,
        errorMessage: null,
      };
    },
    facebook: async () => {
      calledPlatforms.push('facebook');
      return {
        platform: 'facebook',
        status: 'published',
        postId: 'fb-dup',
        publishedUrl: 'https://facebook.com/reel/dup',
        errorCode: null,
        errorMessage: null,
      };
    },
    instagram: async () => {
      calledPlatforms.push('instagram');
      return {
        platform: 'instagram',
        status: 'published',
        postId: 'ig-ok-1',
        publishedUrl: 'https://instagram.com/reel/ig-ok-1',
        errorCode: null,
        errorMessage: null,
      };
    },
  };

  const result = await retryPublishingJobPlatformsWithSession(
    job.jobId,
    job.userId,
    ['youtube', 'facebook', 'instagram'],
    {store, adapters}
  );

  assert.deepEqual(calledPlatforms, ['instagram']);
  assert.equal(result.job.platformStatuses.youtube, 'published');
  assert.equal(result.job.platformStatuses.facebook, 'scheduled');
  assert.equal(result.job.platformStatuses.instagram, 'published');
  assert.equal(result.job.retryInformation.youtube.attempts, 1);
  assert.equal(result.job.retryInformation.facebook.attempts, 1);
  assert.equal(result.job.retryInformation.instagram.attempts, 2);
  assert.equal(result.job.publishedUrls.youtube, 'https://youtube.com/shorts/already-live');
  assert.equal(result.job.publishedUrls.instagram, 'https://instagram.com/reel/ig-ok-1');
});
