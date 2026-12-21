import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import {after, before, beforeEach, describe, it} from 'node:test';
import {Readable} from 'node:stream';
import {Router} from 'express';
import {createApp} from '../src/app.js';
import {resetEnvCacheForTests} from '../src/config/env.js';
import {
  setPersistentCloudStorageForTests,
  type ListedStorageObject,
  type ObjectMetadataInfo,
  type PersistentObjectStorageClient,
} from '../src/services/media/persistentMediaStorage.js';
import {createPublishRouter} from '../src/routes/v1/publish.js';
import type {PublishingStore} from '../src/services/publishing/publishingJobService.js';
import type {ContentLibraryRecord, PublishingJobRecord} from '../src/types/publishing.js';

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

  async listDueScheduledJobs(): Promise<PublishingJobRecord[]> {
    return [];
  }

  async acquireScheduleLock(): Promise<PublishingJobRecord | null> {
    return null;
  }

  async saveJob(job: PublishingJobRecord): Promise<void> {
    this.jobs.set(job.jobId, structuredClone(job));
  }

  async deleteJob(jobId: string, userId: string): Promise<boolean> {
    const existing = this.jobs.get(jobId);
    if (!existing || existing.userId !== userId) {
      return false;
    }
    this.jobs.delete(jobId);
    this.library.delete(jobId);
    return true;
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

class FakeR2StorageClient implements PersistentObjectStorageClient {
  public readonly backend = 's3' as const;
  public readonly bucketName = 'test-jeenex-r2';
  public readonly isR2 = true;
  public objects = new Set<string>();
  public deletedKeys: string[] = [];

  async putObject(params: {key: string}): Promise<void> {
    this.objects.add(params.key);
  }

  async headObject(key: string): Promise<ObjectMetadataInfo> {
    if (!this.objects.has(key)) {
      throw new Error('Not found');
    }
    return {contentLength: 100, contentType: 'video/mp4'};
  }

  async getObjectStream(key: string) {
    if (!this.objects.has(key)) throw new Error('Not found');
    return {stream: Readable.from(Buffer.from('ok')), contentLength: 2, totalBytes: 2};
  }

  async getObjectBuffer(key: string): Promise<Buffer | null> {
    return this.objects.has(key) ? Buffer.from('ok') : null;
  }

  async deleteObject(key: string): Promise<boolean> {
    this.deletedKeys.push(key);
    return this.objects.delete(key);
  }

  async listObjects(prefix: string): Promise<ListedStorageObject[]> {
    const nowIso = new Date().toISOString();
    return Array.from(this.objects)
      .filter((key) => key.startsWith(prefix))
      .map((key) => ({key, sizeBytes: 100, lastModified: nowIso}));
  }
}

function makeJob(overrides: Partial<PublishingJobRecord>): PublishingJobRecord {
  const jobId = overrides.jobId ?? 'job_default';
  const userId = overrides.userId ?? 'user-a';
  return {
    jobId,
    userId,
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
      title: 'Clip',
      description: '',
      hashtags: [],
      tags: [],
      privacy: 'public',
      publishAt: null,
    },
    facebookContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      publishingType: 'reel',
      publishAt: null,
    },
    instagramContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      shareToFeed: true,
      publishAt: null,
    },
    platformStatuses: {
      youtube: 'published',
      facebook: 'not_selected',
      instagram: 'not_selected',
    },
    platformPostIds: {
      youtube: 'yt-1',
      facebook: null,
      instagram: null,
    },
    publishedUrls: {
      youtube: 'https://youtube.com/shorts/yt-1',
      facebook: null,
      instagram: null,
    },
    retryInformation: {
      youtube: {attempts: 1, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      facebook: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      instagram: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
    },
    overallStatus: 'published',
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:05:00.000Z',
    completedAt: '2026-12-20T10:05:00.000Z',
    ...overrides,
  };
}

describe('Publishing history deletion & Cloudflare R2 cleanup safety', () => {
  const store = new InMemoryPublishingStore();
  const fakeR2 = new FakeR2StorageClient();
  let baseUrl = '';
  let closeServer: () => Promise<void>;

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.FRONTEND_URL = 'https://jeenex-live.onrender.com';
    resetEnvCacheForTests();
    setPersistentCloudStorageForTests(fakeR2);

    const extraRouter = Router();
    extraRouter.use(
      '/test-history-publishing',
      createPublishRouter({
        store,
        verifyToken: async (token: string) => {
          if (token === 'token-user-a') {
            return {
              uid: 'user-a',
              email: 'a@example.com',
              emailVerified: true,
              name: 'User A',
              picture: null,
            };
          }
          if (token === 'token-user-b') {
            return {
              uid: 'user-b',
              email: 'b@example.com',
              emailVerified: true,
              name: 'User B',
              picture: null,
            };
          }
          throw new Error('Invalid token');
        },
      })
    );

    const app = createApp(extraRouter);

    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
  });

  after(async () => {
    setPersistentCloudStorageForTests(null);
    await closeServer();
  });

  beforeEach(() => {
    store.jobs.clear();
    store.library.clear();
    store.audits.length = 0;
    fakeR2.objects.clear();
    fakeR2.deletedKeys.length = 0;
  });

  it('rejects unauthenticated delete requests with 401', async () => {
    const res = await fetch(`${baseUrl}/api/v1/test-history-publishing/jobs`, {method: 'DELETE'});
    assert.equal(res.status, 401);
  });

  it('deletes a single completed job and ONLY its authorized R2 objects', async () => {
    const targetJob = makeJob({
      jobId: 'job_done_1',
      userId: 'user-a',
      videoFileReference: {
        fileName: 'done.mp4',
        mimeType: 'video/mp4',
        fileSizeBytes: 1024,
        durationSeconds: 15,
        storageProvider: 'local_device_reference',
        // Attempted cross-user key reference must be ignored by prefix guard.
        r2ObjectKey: 'scheduled/user-b/job_other_user/source.mp4',
      },
    });
    await store.saveJob(targetJob);
    await store.upsertContentLibrary({
      contentId: targetJob.jobId,
      userId: targetJob.userId,
      jobId: targetJob.jobId,
      sourceType: 'short',
      title: 'Clip',
      thumbnailName: null,
      durationSeconds: 15,
      aspectRatio: null,
      overallStatus: 'published',
      platformStatuses: targetJob.platformStatuses,
      publishedUrls: targetJob.publishedUrls,
      createdAt: targetJob.createdAt,
      updatedAt: targetJob.updatedAt,
    });

    // Owned R2 media under various prefixes for user-a / job_done_1
    fakeR2.objects.add('scheduled/user-a/job_done_1/source.mp4');
    fakeR2.objects.add('scheduled/user-a/job_done_1/cover.jpg');
    fakeR2.objects.add('processed/user-a/job_done_1/out.mp4');
    fakeR2.objects.add('published-backup/user-a/job_done_1/source.mp4');
    // Unrelated / other job / other user objects that MUST remain untouched
    fakeR2.objects.add('scheduled/user-a/job_active_sched/source.mp4');
    fakeR2.objects.add('scheduled/user-b/job_other_user/source.mp4');
    fakeR2.objects.add('misc/unrelated-file.mp4');

    const res = await fetch(`${baseUrl}/api/v1/test-history-publishing/jobs/job_done_1`, {
      method: 'DELETE',
      headers: {Authorization: 'Bearer token-user-a'},
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as {
      success: boolean;
      data: {deletedJobId: string; deletedCloudObjects: number};
    };
    assert.equal(json.success, true);
    assert.equal(json.data.deletedJobId, 'job_done_1');
    assert.equal(json.data.deletedCloudObjects, 4);

    assert.equal(store.jobs.has('job_done_1'), false);
    assert.equal(store.library.has('job_done_1'), false);
    assert.equal(fakeR2.objects.has('scheduled/user-a/job_done_1/source.mp4'), false);
    assert.equal(fakeR2.objects.has('processed/user-a/job_done_1/out.mp4'), false);
    assert.equal(fakeR2.objects.has('scheduled/user-a/job_active_sched/source.mp4'), true);
    assert.equal(fakeR2.objects.has('scheduled/user-b/job_other_user/source.mp4'), true);
    assert.equal(fakeR2.objects.has('misc/unrelated-file.mp4'), true);
  });

  it('refuses to delete another user job or an active scheduled job', async () => {
    await store.saveJob(makeJob({jobId: 'job_user_b', userId: 'user-b'}));
    await store.saveJob(
      makeJob({
        jobId: 'job_active_sched',
        userId: 'user-a',
        overallStatus: 'scheduled',
        platformStatuses: {
          youtube: 'scheduled',
          facebook: 'not_selected',
          instagram: 'not_selected',
        },
        scheduledAt: '2026-12-25T10:00:00.000Z',
      })
    );
    fakeR2.objects.add('scheduled/user-b/job_user_b/source.mp4');
    fakeR2.objects.add('scheduled/user-a/job_active_sched/source.mp4');

    const crossUserRes = await fetch(`${baseUrl}/api/v1/test-history-publishing/jobs/job_user_b`, {
      method: 'DELETE',
      headers: {Authorization: 'Bearer token-user-a'},
    });
    assert.equal(crossUserRes.status, 404);
    assert.equal(store.jobs.has('job_user_b'), true);
    assert.equal(fakeR2.objects.has('scheduled/user-b/job_user_b/source.mp4'), true);

    const activeRes = await fetch(`${baseUrl}/api/v1/test-history-publishing/jobs/job_active_sched`, {
      method: 'DELETE',
      headers: {Authorization: 'Bearer token-user-a'},
    });
    assert.equal(activeRes.status, 409);
    assert.equal(store.jobs.has('job_active_sched'), true);
    assert.equal(fakeR2.objects.has('scheduled/user-a/job_active_sched/source.mp4'), true);
  });

  it('Clear History deletes completed/failed/cancelled jobs while protecting active scheduled jobs and other users', async () => {
    await store.saveJob(makeJob({jobId: 'job_pub', userId: 'user-a', overallStatus: 'published'}));
    await store.saveJob(
      makeJob({
        jobId: 'job_fail',
        userId: 'user-a',
        overallStatus: 'failed',
        platformStatuses: {youtube: 'failed', facebook: 'not_selected', instagram: 'not_selected'},
      })
    );
    await store.saveJob(
      makeJob({
        jobId: 'job_cancel',
        userId: 'user-a',
        overallStatus: 'cancelled',
        platformStatuses: {
          youtube: 'cancelled',
          facebook: 'not_selected',
          instagram: 'not_selected',
        },
      })
    );
    await store.saveJob(
      makeJob({
        jobId: 'job_sched',
        userId: 'user-a',
        overallStatus: 'scheduled',
        platformStatuses: {
          youtube: 'not_selected',
          facebook: 'not_selected',
          instagram: 'scheduled',
        },
      })
    );
    await store.saveJob(makeJob({jobId: 'job_b', userId: 'user-b', overallStatus: 'published'}));

    fakeR2.objects.add('published-backup/user-a/job_pub/source.mp4');
    fakeR2.objects.add('failed/user-a/job_fail/source.mp4');
    fakeR2.objects.add('scheduled/user-a/job_sched/source.mp4');
    fakeR2.objects.add('published-backup/user-b/job_b/source.mp4');
    fakeR2.objects.add('unrelated/keep.mp4');

    const res = await fetch(`${baseUrl}/api/v1/test-history-publishing/jobs`, {
      method: 'DELETE',
      headers: {Authorization: 'Bearer token-user-a'},
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as {
      success: boolean;
      data: {
        deletedJobIds: string[];
        skippedProtectedCount: number;
        failedJobIds: string[];
        deletedCloudObjects: number;
      };
    };

    assert.equal(json.success, true);
    assert.deepEqual(json.data.deletedJobIds.sort(), ['job_cancel', 'job_fail', 'job_pub']);
    assert.equal(json.data.skippedProtectedCount, 1);
    assert.deepEqual(json.data.failedJobIds, []);
    assert.equal(json.data.deletedCloudObjects, 2);

    assert.equal(store.jobs.has('job_pub'), false);
    assert.equal(store.jobs.has('job_fail'), false);
    assert.equal(store.jobs.has('job_cancel'), false);
    assert.equal(store.jobs.has('job_sched'), true);
    assert.equal(store.jobs.has('job_b'), true);

    assert.equal(fakeR2.objects.has('published-backup/user-a/job_pub/source.mp4'), false);
    assert.equal(fakeR2.objects.has('failed/user-a/job_fail/source.mp4'), false);
    assert.equal(fakeR2.objects.has('scheduled/user-a/job_sched/source.mp4'), true);
    assert.equal(fakeR2.objects.has('published-backup/user-b/job_b/source.mp4'), true);
    assert.equal(fakeR2.objects.has('unrelated/keep.mp4'), true);
  });
});
