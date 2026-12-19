import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {Router} from 'express';
import {createApp} from '../src/app.js';
import {resetEnvCacheForTests} from '../src/config/env.js';
import {closePool} from '../src/db/pool.js';
import {createPublishRouter} from '../src/routes/v1/publish.js';
import {encryptToken} from '../src/security/tokenEncryption.js';
import {
  buildEphemeralInstagramDeliveryUrl,
  cleanupExpiredEphemeralMedia,
  cleanupOrphanedEphemeralRelayDirectory,
  getStagedEphemeralMediaForJob,
  openEphemeralMediaForDelivery,
  resetEphemeralMediaStoreForTests,
  resolvePublicBackendHttpsOrigin,
  stageEphemeralInstagramVideoStream,
} from '../src/services/media/ephemeralMediaRelayService.js';
import type {PlatformConnectionDoc} from '../src/services/platforms/youtubePublishingService.js';
import {uploadFacebookThumbnailToVideo} from '../src/services/platforms/facebookPublishingService.js';
import {InMemoryFacebookConnectionStore} from '../src/services/platforms/facebookOAuthService.js';
import type {PublishingStore} from '../src/services/publishing/publishingJobService.js';
import type {ContentLibraryRecord, PublishingJobRecord} from '../src/types/publishing.js';

class InMemoryPublishingStore implements PublishingStore {
  public jobs = new Map<string, PublishingJobRecord>();
  public library = new Map<string, ContentLibraryRecord>();
  public audits: Array<{userId: string; action: string; metadata: Record<string, unknown>}> = [];

  async getJobById(jobId: string): Promise<PublishingJobRecord | null> {
    const found = this.jobs.get(jobId);
    return found ? structuredClone(found) : null;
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

describe('Automatic Ephemeral Instagram Reels Upload & HTTPS Relay', () => {
  const TEST_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  const TEST_UID = 'user_ig_auto_1';
  const OTHER_UID = 'user_ig_other_2';
  const SAMPLE_VIDEO_BYTES = Buffer.from(
    '000000206674797069736f6d0000020069736f6d69736f326d703431' + 'AA'.repeat(256),
    'hex'
  );

  let tempDir = '';
  let baseUrl = '';
  let closeServer: () => Promise<void>;
  let store: InMemoryPublishingStore;
  let nextMetaScenario: 'success' | 'container_error' = 'success';
  let capturedVideoUrlSentToMeta = '';
  let capturedCoverUrlSentToMeta: string | null = null;
  let metaHeadStatus = 0;
  let metaRangeStatus = 0;
  let metaFetchedByteLength = 0;

  let mockConnection: PlatformConnectionDoc;

  const listMediaFiles = async (dir: string): Promise<string[]> => {
    const entries = await fs.promises.readdir(dir, {withFileTypes: true});
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  };

  const listSidecarFiles = async (dir: string): Promise<string[]> => {
    const metaDir = path.join(dir, '.meta');
    try {
      const entries = await fs.promises.readdir(metaDir, {withFileTypes: true});
      return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
    } catch {
      return [];
    }
  };

  before(async () => {
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'jeenex-ig-test-'));
    process.env.NODE_ENV = 'test';
    process.env.TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    process.env.META_APP_ID = '1122334455667788';
    process.env.META_APP_SECRET = 'meta_test_secret_value';
    process.env.META_LOGIN_CONFIG_ID = '9988776655443322';
    resetEnvCacheForTests();

    mockConnection = {
      userId: TEST_UID,
      platform: 'instagram',
      connectionStatus: 'connected',
      accountId: '17841400009999999',
      accountName: '@jeenex_live_test',
      grantedScopes: ['instagram_basic', 'instagram_content_publish'],
      encryptedAccessToken: encryptToken('EAAG_IG_AUTO_PUBLISH_TOKEN_SECRET', {
        aad: `${TEST_UID}:instagram`,
      }),
      encryptedRefreshToken: null,
      tokenExpiry: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      apiHost: 'facebook',
    };

    store = new InMemoryPublishingStore();

    const mockFetch: typeof fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input.toString();

      if (urlStr === 'https://graph.facebook.com/v25.0/17841400009999999/media') {
        const bodyParams = new URLSearchParams(String(init?.body ?? ''));
        assert.equal(bodyParams.get('media_type'), 'REELS');
        const deliveryUrl = bodyParams.get('video_url') ?? '';
        capturedVideoUrlSentToMeta = deliveryUrl;
        capturedCoverUrlSentToMeta = bodyParams.get('cover_url');

        // Exercise real HTTP HEAD + Range GET against our ephemeral relay route
        const headRes = await fetch(deliveryUrl, {method: 'HEAD'});
        metaHeadStatus = headRes.status;

        const rangeRes = await fetch(deliveryUrl, {
          method: 'GET',
          headers: {Range: 'bytes=0-15'},
        });
        metaRangeStatus = rangeRes.status;
        const fullRes = await fetch(deliveryUrl, {method: 'GET'});
        const fullBuf = Buffer.from(await fullRes.arrayBuffer());
        metaFetchedByteLength = fullBuf.length;

        if (nextMetaScenario === 'container_error') {
          return new Response(
            JSON.stringify({
              error: {
                message: 'Meta could not validate Reel video encoding.',
                code: 36000,
              },
            }),
            {status: 400, headers: {'Content-Type': 'application/json'}}
          );
        }

        return new Response(JSON.stringify({id: 'ig_container_9001'}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }

      if (urlStr.startsWith('https://graph.facebook.com/v25.0/ig_container_9001')) {
        return new Response(
          JSON.stringify({status_code: 'FINISHED', status: 'Finished processing'}),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (urlStr === 'https://graph.facebook.com/v25.0/17841400009999999/media_publish') {
        return new Response(JSON.stringify({id: '18000000000012345'}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }

      if (urlStr.startsWith('https://graph.facebook.com/v25.0/18000000000012345')) {
        return new Response(
          JSON.stringify({
            id: '18000000000012345',
            permalink: 'https://www.instagram.com/reel/AUTO_IG_REEL/',
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      throw new Error(`Unexpected fetch URL in IG auto-publish test: ${urlStr}`);
    };

    const relayConfig = {origin: ''};
    const wrappedPublishRouter = createPublishRouter({
      verifyToken: async (token) => {
        if (token === 'token-user-1') {
          return {uid: TEST_UID, email: 'creator1@jeenex.test'};
        }
        if (token === 'token-user-2') {
          return {uid: OTHER_UID, email: 'creator2@jeenex.test'};
        }
        throw new Error('Invalid test token');
      },
      store,
      loadInstagramConnection: async (uid) =>
        uid === TEST_UID ? mockConnection : null,
      fetchFn: mockFetch,
      ephemeralStorageDir: tempDir,
      get publicRelayOrigin() {
        return relayConfig.origin;
      },
      mediaRelayRoutePrefix: '/api/v1/test-ig',
      allowInsecureRelayForTest: true,
      instagramMaxPollAttempts: 2,
      instagramPollIntervalMs: 0,
    });

    const extraRouter = Router();
    extraRouter.use('/test-ig', wrappedPublishRouter);
    const app = createApp(extraRouter);

    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    relayConfig.origin = baseUrl;

    closeServer = () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
  });

  after(async () => {
    resetEphemeralMediaStoreForTests();
    await closeServer();
    await closePool();
    await fs.promises.rm(tempDir, {recursive: true, force: true});
    resetEnvCacheForTests();
  });

  it('reports automatic Instagram media relay capability and accepts local videos without temporaryMediaUrl', async () => {
    const capRes = await fetch(`${baseUrl}/api/v1/test-ig/media/capabilities`, {
      headers: {Authorization: 'Bearer token-user-1'},
    });
    assert.equal(capRes.status, 200);
    const capJson = (await capRes.json()) as {
      data: {
        requiresExternalHttpsUrlForInstagram: boolean;
        supportsAutomaticInstagramRelay: boolean;
      };
    };
    assert.equal(capJson.data.requiresExternalHttpsUrlForInstagram, false);
    assert.equal(capJson.data.supportsAutomaticInstagramRelay, true);

    const valRes = await fetch(`${baseUrl}/api/v1/test-ig/validate`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sourceType: 'short',
        videoFileReference: {
          fileName: 'device_reel.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: SAMPLE_VIDEO_BYTES.length,
          durationSeconds: 20,
          width: 1080,
          height: 1920,
          aspectRatio: '9:16',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_vid_1',
          temporaryMediaUrl: null,
        },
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
          publishingType: 'reel',
        },
        instagramContent: {
          enabled: true,
          caption: 'Auto IG Reel validation',
          hashtags: ['#JeenexLive'],
          shareToFeed: true,
        },
      }),
    });
    assert.equal(valRes.status, 200);
    const valJson = (await valRes.json()) as {
      data: {valid: boolean; checks: {instagram: {valid: boolean}}};
    };
    assert.equal(valJson.data.valid, true);
    assert.equal(valJson.data.checks.instagram.valid, true);
  });

  it('publishes an Instagram Reel automatically from a local video stream, supports HTTP Range, never leaks tokens, and deletes temp file immediately', async () => {
    nextMetaScenario = 'success';
    capturedVideoUrlSentToMeta = '';
    metaHeadStatus = 0;
    metaRangeStatus = 0;
    metaFetchedByteLength = 0;

    // 1. Create deferred Instagram publishing job without temporaryMediaUrl
    const createRes = await fetch(`${baseUrl}/api/v1/test-ig/jobs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'publish',
        sourceType: 'short',
        deferInstagramClientUpload: true,
        videoFileReference: {
          fileName: 'auto_reel.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: SAMPLE_VIDEO_BYTES.length,
          durationSeconds: 18,
          width: 1080,
          height: 1920,
          aspectRatio: '9:16',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_auto_1',
          temporaryMediaUrl: null,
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
          publishingType: 'reel',
        },
        instagramContent: {
          enabled: true,
          caption: 'Published with zero manual URLs!',
          hashtags: ['#AutoReels'],
          shareToFeed: true,
        },
      }),
    });

    assert.equal(createRes.status, 200);
    const createJson = (await createRes.json()) as {
      data: {
        job: {jobId: string; platformStatuses: {instagram: string}};
        instagramUploadSession?: {jobId: string; accountId: string};
      };
    };
    const jobId = createJson.data.job.jobId;
    assert.equal(createJson.data.job.platformStatuses.instagram, 'uploading');
    assert.equal(createJson.data.instagramUploadSession?.jobId, jobId);

    // 2. Stream local video binary to backend ephemeral staging
    const uploadRes = await fetch(
      `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/instagram/media`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-user-1',
          'Content-Type': 'video/mp4',
          'X-File-Name': 'auto_reel.mp4',
        },
        body: SAMPLE_VIDEO_BYTES,
      }
    );
    assert.equal(uploadRes.status, 201);
    const uploadText = await uploadRes.text();
    const uploadJson = JSON.parse(uploadText) as {
      data: {mediaId: string; fileSizeBytes: number; token?: string; url?: string};
    };
    assert.match(uploadJson.data.mediaId, /^igm_/);
    assert.equal(uploadJson.data.fileSizeBytes, SAMPLE_VIDEO_BYTES.length);
    // Security: capability token and signed URL must NEVER be exposed to the client
    assert.equal(uploadJson.data.token, undefined);
    assert.equal(uploadJson.data.url, undefined);
    assert.ok(!uploadText.includes('token='));

    // Reject unauthorized user attempting to publish/abort another user's job
    const unauthorizedPublish = await fetch(
      `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/instagram/publish`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer token-user-2'},
      }
    );
    assert.equal(unauthorizedPublish.status, 404);

    // Temp file and sidecar metadata must exist before publish runs
    const stagedFilesBefore = await listMediaFiles(tempDir);
    assert.equal(stagedFilesBefore.length, 1);
    assert.equal((await listSidecarFiles(tempDir)).length, 1);

    // 3. Trigger Meta Reels publish -> verify HEAD/Range/GET delivery -> verify immediate deletion
    const pubRes = await fetch(
      `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/instagram/publish`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer token-user-1'},
      }
    );
    assert.equal(pubRes.status, 200);
    const pubText = await pubRes.text();
    const pubJson = JSON.parse(pubText) as {
      data: {
        job: {
          overallStatus: string;
          platformStatuses: {instagram: string};
          platformPostIds: {instagram: string | null};
          publishedUrls: {instagram: string | null};
          videoFileReference: {temporaryMediaUrl?: string | null};
        };
      };
    };

    assert.equal(pubJson.data.job.overallStatus, 'published');
    assert.equal(pubJson.data.job.platformStatuses.instagram, 'published');
    assert.equal(pubJson.data.job.platformPostIds.instagram, '18000000000012345');
    assert.equal(
      pubJson.data.job.publishedUrls.instagram,
      'https://www.instagram.com/reel/AUTO_IG_REEL/'
    );
    assert.equal(pubJson.data.job.videoFileReference.temporaryMediaUrl ?? null, null);
    assert.ok(!pubText.includes('token='));

    // Confirm Meta actually fetched HEAD + 206 Partial Content + Full bytes
    assert.equal(metaHeadStatus, 200);
    assert.equal(metaRangeStatus, 206);
    assert.equal(metaFetchedByteLength, SAMPLE_VIDEO_BYTES.length);
    assert.ok(capturedVideoUrlSentToMeta.includes('/api/v1/test-ig/media/ig/igm_'));

    // Temp file and sidecar metadata MUST be deleted immediately after publish
    const stagedFilesAfter = await listMediaFiles(tempDir);
    assert.equal(stagedFilesAfter.length, 0);
    assert.equal((await listSidecarFiles(tempDir)).length, 0);

    // Subsequent fetch to previously used signed URL must fail cleanly (404)
    const afterFetch = await fetch(capturedVideoUrlSentToMeta);
    assert.equal(afterFetch.status, 404);
  });

  it('cleans up temporary file in finally even when Meta Graph API rejects container creation and supports retry', async () => {
    nextMetaScenario = 'container_error';

    const createRes = await fetch(`${baseUrl}/api/v1/test-ig/jobs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'publish',
        sourceType: 'short',
        deferInstagramClientUpload: true,
        videoFileReference: {
          fileName: 'retry_reel.mov',
          mimeType: 'video/quicktime',
          fileSizeBytes: SAMPLE_VIDEO_BYTES.length,
          durationSeconds: 15,
          width: 1080,
          height: 1920,
          aspectRatio: '9:16',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_retry_1',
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
          publishingType: 'reel',
        },
        instagramContent: {
          enabled: true,
          caption: 'Retry test Reel',
          hashtags: [],
          shareToFeed: false,
        },
      }),
    });
    const {
      data: {
        job: {jobId},
      },
    } = (await createRes.json()) as {data: {job: {jobId: string}}};

    const uploadRes = await fetch(
      `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/instagram/media`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-user-1',
          'Content-Type': 'video/quicktime',
          'X-File-Name': 'retry_reel.mov',
        },
        body: SAMPLE_VIDEO_BYTES,
      }
    );
    assert.equal(uploadRes.status, 201);

    const failPubRes = await fetch(
      `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/instagram/publish`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer token-user-1'},
      }
    );
    assert.equal(failPubRes.status, 200);
    const failPubJson = (await failPubRes.json()) as {
      data: {
        job: {
          platformStatuses: {instagram: string};
          retryInformation: {instagram: {lastError: string | null}};
        };
      };
    };
    assert.equal(failPubJson.data.job.platformStatuses.instagram, 'failed');
    assert.match(
      failPubJson.data.job.retryInformation.instagram.lastError ?? '',
      /Meta could not validate Reel video encoding/
    );
    // Token/URL must never leak into stored error
    assert.ok(
      !(failPubJson.data.job.retryInformation.instagram.lastError ?? '').includes(
        'token='
      )
    );

    // Temp file and sidecar metadata MUST be deleted immediately even on failure
    assert.equal((await listMediaFiles(tempDir)).length, 0);
    assert.equal((await listSidecarFiles(tempDir)).length, 0);

    // Retry cleanly and succeed
    nextMetaScenario = 'success';
    const retryRes = await fetch(
      `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/retry`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-user-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          platforms: ['instagram'],
          deferInstagramClientUpload: true,
        }),
      }
    );
    assert.equal(retryRes.status, 200);

    const reuploadRes = await fetch(
      `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/instagram/media`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-user-1',
          'Content-Type': 'video/quicktime',
          'X-File-Name': 'retry_reel.mov',
        },
        body: SAMPLE_VIDEO_BYTES,
      }
    );
    assert.equal(reuploadRes.status, 201);

    const retryPubRes = await fetch(
      `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/instagram/publish`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer token-user-1'},
      }
    );
    assert.equal(retryPubRes.status, 200);
    const retryPubJson = (await retryPubRes.json()) as {
      data: {job: {platformStatuses: {instagram: string}}};
    };
    assert.equal(retryPubJson.data.job.platformStatuses.instagram, 'published');
    assert.equal((await listMediaFiles(tempDir)).length, 0);
    assert.equal((await listSidecarFiles(tempDir)).length, 0);
  });

  it('rejects wrong capability tokens (403), invalid byte ranges (416), and expires stale relay files automatically', async () => {
    const baseNowMs = Date.now();
    const staged = await stageEphemeralInstagramVideoStream(
      {
        userId: TEST_UID,
        jobId: 'job_direct_unit',
        fileName: 'clip.mp4',
        mimeType: 'video/mp4',
        sourceStream: SAMPLE_VIDEO_BYTES,
      },
      {storageDir: tempDir, ttlMs: 35_000, nowMs: baseNowMs}
    );

    const record = getStagedEphemeralMediaForJob(TEST_UID, 'job_direct_unit', baseNowMs + 1_000);
    assert.ok(record);

    const badTokenRes = await openEphemeralMediaForDelivery(
      staged.mediaId,
      'wrong-token',
      undefined,
      baseNowMs + 1_000
    );
    assert.equal(badTokenRes.status, 'unauthorized');

    // Verify 416 range handling directly
    const invalidRange = await openEphemeralMediaForDelivery(
      staged.mediaId,
      record.token,
      'bytes=999999-1000000',
      baseNowMs + 1_000
    );
    assert.equal(invalidRange.status, 'range_not_satisfiable');

    const badTokenHttpRes = await fetch(
      buildEphemeralInstagramDeliveryUrl({
        mediaId: staged.mediaId,
        token: 'invalid',
        publicOrigin: baseUrl,
        mediaRoutePrefix: '/api/v1/test-ig',
        allowHttpForLocalTest: true,
      })
    );
    assert.equal(badTokenHttpRes.status, 403);

    const badRangeHttpRes = await fetch(
      buildEphemeralInstagramDeliveryUrl({
        mediaId: staged.mediaId,
        token: record.token,
        publicOrigin: baseUrl,
        mediaRoutePrefix: '/api/v1/test-ig',
        allowHttpForLocalTest: true,
      }),
      {headers: {Range: 'bytes=999999-1000000'}}
    );
    assert.equal(badRangeHttpRes.status, 416);

    // Force expiry cleanup past ttl
    const removed = await cleanupExpiredEphemeralMedia({
      storageDir: tempDir,
      nowMs: baseNowMs + 40_000,
      ttlMs: 35_000,
    });
    assert.equal(removed, 1);
    assert.equal((await listMediaFiles(tempDir)).length, 0);
    assert.equal((await listSidecarFiles(tempDir)).length, 0);
  });

  it('resolves BACKEND_URL or RENDER_EXTERNAL_URL strictly as HTTPS in production and cleans up orphaned files on restart', async () => {
    const prevBackendUrl = process.env.BACKEND_URL;
    const prevRenderUrl = process.env.RENDER_EXTERNAL_URL;
    try {
      process.env.BACKEND_URL = 'https://jeenex-live-docker.onrender.com/';
      process.env.RENDER_EXTERNAL_URL = 'https://fallback-render.onrender.com';
      resetEnvCacheForTests();
      assert.equal(
        resolvePublicBackendHttpsOrigin(),
        'https://jeenex-live-docker.onrender.com'
      );

      delete process.env.BACKEND_URL;
      process.env.RENDER_EXTERNAL_URL = 'https://jeenex-live-docker.onrender.com';
      resetEnvCacheForTests();
      assert.equal(
        resolvePublicBackendHttpsOrigin(),
        'https://jeenex-live-docker.onrender.com'
      );

      process.env.RENDER_EXTERNAL_URL = 'http://localhost:4000';
      resetEnvCacheForTests();
      assert.throws(() => resolvePublicBackendHttpsOrigin(), /requires an HTTPS backend URL/);
    } finally {
      if (prevBackendUrl === undefined) delete process.env.BACKEND_URL;
      else process.env.BACKEND_URL = prevBackendUrl;
      if (prevRenderUrl === undefined) delete process.env.RENDER_EXTERNAL_URL;
      else process.env.RENDER_EXTERNAL_URL = prevRenderUrl;
      resetEnvCacheForTests();
    }

    // Verify startup orphan cleanup removes leftover files from prior process
    await stageEphemeralInstagramVideoStream(
      {
        userId: TEST_UID,
        jobId: 'job_orphan_restart',
        fileName: 'orphan.mp4',
        mimeType: 'video/mp4',
        sourceStream: SAMPLE_VIDEO_BYTES,
      },
      {storageDir: tempDir}
    );
    assert.equal((await listMediaFiles(tempDir)).length, 1);
    const cleaned = await cleanupOrphanedEphemeralRelayDirectory(tempDir);
    assert.equal(cleaned, 1);
    assert.equal((await listMediaFiles(tempDir)).length, 0);
    assert.equal((await listSidecarFiles(tempDir)).length, 0);
  });

  it('handles concurrent Instagram uploads across distinct jobs and blocks duplicate concurrent publish on the same job (409)', async () => {
    nextMetaScenario = 'success';

    const makeJob = async (name: string) => {
      const createRes = await fetch(`${baseUrl}/api/v1/test-ig/jobs`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-user-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          mode: 'publish',
          sourceType: 'short',
          deferInstagramClientUpload: true,
          videoFileReference: {
            fileName: `${name}.mp4`,
            mimeType: 'video/mp4',
            fileSizeBytes: SAMPLE_VIDEO_BYTES.length,
            durationSeconds: 18,
            width: 1080,
            height: 1920,
            aspectRatio: '9:16',
            storageProvider: 'local_device_reference',
            deviceMediaId: `dev_${name}`,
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
            publishingType: 'reel',
          },
          instagramContent: {
            enabled: true,
            caption: `Concurrent test ${name}`,
            hashtags: [],
            shareToFeed: true,
          },
        }),
      });
      const json = (await createRes.json()) as {data: {job: {jobId: string}}};
      const jobId = json.data.job.jobId;
      const uploadRes = await fetch(
        `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/instagram/media`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer token-user-1',
            'Content-Type': 'video/mp4',
            'X-File-Name': `${name}.mp4`,
          },
          body: SAMPLE_VIDEO_BYTES,
        }
      );
      assert.equal(uploadRes.status, 201);
      return jobId;
    };

    const [jobA, jobB] = await Promise.all([makeJob('concurrent_a'), makeJob('concurrent_b')]);
    assert.equal((await listMediaFiles(tempDir)).length, 2);

    // Concurrent publish of two distinct jobs both succeed cleanly
    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobA)}/instagram/publish`, {
        method: 'POST',
        headers: {Authorization: 'Bearer token-user-1'},
      }),
      fetch(`${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobB)}/instagram/publish`, {
        method: 'POST',
        headers: {Authorization: 'Bearer token-user-1'},
      }),
    ]);
    assert.equal(resA.status, 200);
    assert.equal(resB.status, 200);
    const jsonA = (await resA.json()) as {data: {job: {platformStatuses: {instagram: string}}}};
    const jsonB = (await resB.json()) as {data: {job: {platformStatuses: {instagram: string}}}};
    assert.equal(jsonA.data.job.platformStatuses.instagram, 'published');
    assert.equal(jsonB.data.job.platformStatuses.instagram, 'published');
    assert.equal((await listMediaFiles(tempDir)).length, 0);
    assert.equal((await listSidecarFiles(tempDir)).length, 0);

    // Duplicate concurrent publish on the exact same job returns 409 conflict without double posting
    const jobC = await makeJob('concurrent_dup');
    const [firstC, secondC] = await Promise.all([
      fetch(`${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobC)}/instagram/publish`, {
        method: 'POST',
        headers: {Authorization: 'Bearer token-user-1'},
      }),
      fetch(`${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobC)}/instagram/publish`, {
        method: 'POST',
        headers: {Authorization: 'Bearer token-user-1'},
      }),
    ]);
    const statuses = [firstC.status, secondC.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);
    assert.equal((await listMediaFiles(tempDir)).length, 0);
    assert.equal((await listSidecarFiles(tempDir)).length, 0);
  });

  it('stages Instagram JPEG cover via /instagram/thumbnail, forwards cover_url to Meta, and cleans up both video and cover', async () => {
    nextMetaScenario = 'success';
    capturedVideoUrlSentToMeta = '';
    capturedCoverUrlSentToMeta = null;

    const createRes = await fetch(`${baseUrl}/api/v1/test-ig/jobs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'publish',
        sourceType: 'short',
        deferInstagramClientUpload: true,
        videoFileReference: {
          fileName: 'covered_reel.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: SAMPLE_VIDEO_BYTES.length,
          durationSeconds: 18,
          width: 1080,
          height: 1920,
          aspectRatio: '9:16',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_vid_cover',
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
          privacy: 'public',
        },
        facebookContent: {
          enabled: false,
          caption: '',
          hashtags: [],
          publishingType: 'reel',
        },
        instagramContent: {
          enabled: true,
          caption: 'Covered Reel test',
          hashtags: ['#Reels'],
          shareToFeed: true,
        },
      }),
    });
    assert.equal(createRes.status, 200);
    const {
      data: {
        job: {jobId},
      },
    } = (await createRes.json()) as {data: {job: {jobId: string}}};

    const uploadVidRes = await fetch(
      `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/instagram/media`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-user-1',
          'Content-Type': 'video/mp4',
          'X-File-Name': 'covered_reel.mp4',
        },
        body: SAMPLE_VIDEO_BYTES,
      }
    );
    assert.equal(uploadVidRes.status, 201);

    const uploadCoverRes = await fetch(
      `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/instagram/thumbnail`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-user-1',
          'Content-Type': 'image/jpeg',
          'X-File-Name': 'cover.jpg',
        },
        body: Buffer.from('ffd8ffe000104a4649460001', 'hex'),
      }
    );
    assert.equal(uploadCoverRes.status, 201);
    assert.equal((await listMediaFiles(tempDir)).length, 2);
    assert.equal((await listSidecarFiles(tempDir)).length, 2);

    const pubRes = await fetch(
      `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/instagram/publish`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer token-user-1'},
      }
    );
    assert.equal(pubRes.status, 200);
    assert.ok(capturedCoverUrlSentToMeta?.includes('/media/ig/'));
    assert.equal((await listMediaFiles(tempDir)).length, 0);
    assert.equal((await listSidecarFiles(tempDir)).length, 0);
  });

  it('honestly skips Facebook Reel custom thumbnails and catches HTTP 200 {success: false} on Facebook thumbnail uploads', async () => {
    const createReelRes = await fetch(`${baseUrl}/api/v1/test-ig/jobs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'draft',
        sourceType: 'short',
        videoFileReference: {
          fileName: 'fb_reel.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: SAMPLE_VIDEO_BYTES.length,
          durationSeconds: 18,
          width: 1080,
          height: 1920,
          aspectRatio: '9:16',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_fb_reel',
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
          enabled: true,
          caption: 'FB Reel Test',
          hashtags: [],
          publishingType: 'reel',
        },
        instagramContent: {
          enabled: false,
          caption: '',
          hashtags: [],
          shareToFeed: true,
        },
      }),
    });
    assert.equal(createReelRes.status, 201);
    const {
      data: {
        job: {jobId},
      },
    } = (await createReelRes.json()) as {data: {job: {jobId: string}}};

    const reelThumbRes = await fetch(
      `${baseUrl}/api/v1/test-ig/jobs/${encodeURIComponent(jobId)}/facebook/thumbnail?videoId=9876543210`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-user-1',
          'Content-Type': 'image/jpeg',
        },
        body: Buffer.from('ffd8ffe000104a4649460001', 'hex'),
      }
    );
    assert.equal(reelThumbRes.status, 200);
    const reelThumbJson = (await reelThumbRes.json()) as {
      data: {uploaded: boolean; warningCode: string};
    };
    assert.equal(reelThumbJson.data.uploaded, false);
    assert.equal(
      reelThumbJson.data.warningCode,
      'FACEBOOK_REEL_CUSTOM_THUMBNAIL_UNSUPPORTED'
    );

    const fbConnStore = new InMemoryFacebookConnectionStore();
    const nowIso = new Date().toISOString();
    await fbConnStore.upsertFacebookConnection({
      userId: TEST_UID,
      platform: 'facebook',
      accountId: 'pg_thumb_1',
      accountName: 'Thumb Page',
      accountDisplayName: 'Thumb Page',
      connectionStatus: 'connected',
      encryptedAccessToken: encryptToken('fb_user_tok', {aad: `${TEST_UID}:facebook`}),
      encryptedRefreshToken: null,
      tokenType: 'bearer',
      tokenExpiry: new Date(Date.now() + 3600_000).toISOString(),
      grantedScopes: ['pages_manage_posts', 'pages_show_list'],
      activePageId: 'pg_thumb_1',
      activePageName: 'Thumb Page',
      activePageEncryptedAccessToken: encryptToken('fb_page_tok', {
        aad: `${TEST_UID}:facebook:pg_thumb_1`,
      }),
      activePageTasks: ['MANAGE', 'CREATE_CONTENT'],
      pages: [],
      oauthProvider: 'meta_facebook_oauth',
      connectedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const fbThumbOutcome = await uploadFacebookThumbnailToVideo(
      {
        userId: TEST_UID,
        pageId: 'pg_thumb_1',
        videoId: '1234567890',
        imageBuffer: Buffer.from('ffd8ffe000104a4649460001', 'hex'),
        mimeType: 'image/jpeg',
      },
      {
        connectionStore: fbConnStore,
        fetchFn: async () =>
          new Response(JSON.stringify({success: false}), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          }),
      }
    );
    assert.equal(fbThumbOutcome.uploaded, false);
    assert.equal(fbThumbOutcome.warningCode, 'FACEBOOK_THUMBNAIL_UPLOAD_FAILED');
  });
});
