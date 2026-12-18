import assert from 'node:assert/strict';
import type {Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {before, describe, it} from 'node:test';
import {Router} from 'express';
import {createApp} from '../src/app.js';
import {resetEnvCacheForTests} from '../src/config/env.js';
import {createLiveRouter} from '../src/routes/v1/live.js';
import {createPublishRouter} from '../src/routes/v1/publish.js';
import {encryptToken} from '../src/security/tokenEncryption.js';
import {
  buildStrictCaptionPrompt,
  filterCaptionTranscript,
  transcribeLiveCaptionAudio,
  type AudioInteractionsClient,
} from '../src/services/live/liveCaptionService.js';
import {
  InMemoryLiveSessionStore,
  LiveSessionCoordinator,
} from '../src/services/live/liveSessionService.js';
import type {
  FacebookConnectionRecord,
  FacebookConnectionStore,
} from '../src/services/platforms/facebookOAuthService.js';
import type {
  YouTubeConnectionRecord,
  YouTubeConnectionStore,
} from '../src/services/platforms/youtubeOAuthService.js';
import {createAndExecutePublishingJob} from '../src/services/publishing/multiPlatformPublishService.js';
import type {PublishingStore} from '../src/services/publishing/publishingJobService.js';
import type {ContentLibraryRecord, PublishingJobRecord} from '../src/types/publishing.js';

class TestPublishingStore implements PublishingStore {
  public jobs = new Map<string, PublishingJobRecord>();
  public library = new Map<string, ContentLibraryRecord>();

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
      .map((j) => structuredClone(j));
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

  async appendAuditLog(): Promise<void> {}
}

async function waitForListening(server: Server): Promise<AddressInfo> {
  await new Promise<void>((resolve) => {
    if (server.listening) {
      resolve();
    } else {
      server.once('listening', () => resolve());
    }
  });
  return server.address() as AddressInfo;
}

describe('Master Upgrade Backend Coverage (Thumbnail Retry, Live Chat, Strict AI Captions)', () => {
  before(() => {
    process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
    process.env.META_APP_ID = 'test-meta-app-id';
    process.env.META_APP_SECRET = 'test-meta-app-secret';
    process.env.YOUTUBE_CLIENT_ID = 'test-youtube-client-id';
    process.env.YOUTUBE_CLIENT_SECRET = 'test-youtube-client-secret';
    resetEnvCacheForTests();
  });

  it('filters hallucinations and noise tokens while calling gemini-3.5-transcribe cleanly', async () => {
    const promptHi = buildStrictCaptionPrompt('hi');
    assert.match(promptHi, /जो साफ समझ आए/);

    assert.deepEqual(filterCaptionTranscript('__NO_SPEECH__', 'hi'), {
      text: null,
      ignored: true,
      reason: 'no_clear_speech',
    });
    assert.deepEqual(filterCaptionTranscript('[utensils clanking]', 'en'), {
      text: null,
      ignored: true,
      reason: 'no_clear_speech',
    });
    assert.deepEqual(filterCaptionTranscript('Thanks for watching.', 'en'), {
      text: null,
      ignored: true,
      reason: 'filtered_hallucination_or_filler',
    });
    assert.deepEqual(
      filterCaptionTranscript('आज हम घर पर रेस्टोरेंट जैसा बटर पनीर बनाएंगे।', 'hi'),
      {
        text: 'आज हम घर पर रेस्टोरेंट जैसा बटर पनीर बनाएंगे।',
        ignored: false,
        reason: null,
      }
    );

    const calls: Array<{model: string; mime: string}> = [];
    const mockAiClient: AudioInteractionsClient = {
      interactions: {
        create: async (params) => {
          const audioPart = params.input.find(
            (part): part is {type: 'audio'; data: string; mime_type: string} =>
              part.type === 'audio'
          );
          calls.push({
            model: params.model,
            mime: audioPart?.mime_type ?? '',
          });
          return {
            outputs: [{type: 'text', text: 'बटर पनीर तैयार है।'}],
          };
        },
      },
    };

    const sampleAudioBase64 = Buffer.alloc(96, 0x41).toString('base64');
    const result = await transcribeLiveCaptionAudio(
      {
        audioBase64: sampleAudioBase64,
        mimeType: 'audio/wav',
        language: 'hi',
      },
      {aiClient: mockAiClient}
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.model, 'gemini-3.5-transcribe');
    assert.equal(calls[0]?.mime, 'audio/wav');
    assert.equal(result.ignored, false);
    assert.equal(result.text, 'बटर पनीर तैयार है।');
  });

  it('persists YouTube and Facebook thumbnail retry states without duplicating published videos', async () => {
    const store = new TestPublishingStore();
    let videoCreateCalls = 0;

    const job = await createAndExecutePublishingJob(
      {
        userId: 'user-thumb',
        idempotencyKey: 'thumb-retry-1',
        mode: 'publish',
        sourceType: 'video',
        videoFileReference: {
          fileName: 'butter_paneer.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 8_000_000,
          durationSeconds: 180,
          width: 1920,
          height: 1080,
          aspectRatio: '16:9',
          storageProvider: 'external_url',
          temporaryMediaUrl: 'https://cdn.example.com/butter_paneer.mp4',
        },
        thumbnailReference: {
          fileName: 'thumb.jpg',
          mimeType: 'image/jpeg',
          width: 1280,
          height: 720,
        },
        youtubeContent: {
          enabled: true,
          title: 'Butter Paneer Recipe',
          description: 'Clean recipe #ButterPaneer',
          hashtags: [],
          tags: ['ButterPaneer'],
          privacy: 'public',
        },
        facebookContent: {
          enabled: true,
          title: 'T'.repeat(255),
          caption: 'Facebook Page recipe post',
          hashtags: [],
          publishingType: 'video',
        },
        instagramContent: {
          enabled: false,
          caption: '',
          hashtags: [],
          shareToFeed: true,
        },
      },
      {
        store,
        adapters: {
          youtube: async () => {
            videoCreateCalls += 1;
            return {
              platform: 'youtube',
              status: 'published',
              postId: 'ytVid999999',
              publishedUrl: 'https://youtube.com/watch?v=ytVid999999',
              errorCode: null,
              errorMessage: null,
            };
          },
          facebook: async () => {
            videoCreateCalls += 1;
            return {
              platform: 'facebook',
              status: 'published',
              postId: '102938475610',
              publishedUrl: 'https://facebook.com/watch/?v=102938475610',
              errorCode: null,
              errorMessage: null,
            };
          },
        },
      }
    );

    assert.equal(videoCreateCalls, 2);

    const nowIso = new Date().toISOString();
    const ytConn: YouTubeConnectionRecord = {
      platform: 'youtube',
      userId: 'user-thumb',
      accountId: 'UCthumb',
      accountName: '@JeenexThumb',
      accountDisplayName: '@JeenexThumb',
      channelUrl: 'https://youtube.com/@JeenexThumb',
      profilePictureUrl: null,
      subscriberCount: '1000',
      connectionStatus: 'connected',
      encryptedAccessToken: encryptToken('yt-access', {aad: 'user-thumb:youtube'}),
      encryptedRefreshToken: null,
      tokenType: 'bearer',
      grantedScopes: ['https://www.googleapis.com/auth/youtube.upload'],
      tokenExpiry: new Date(Date.now() + 3600_000).toISOString(),
      oauthProvider: 'google_youtube_oauth',
      connectedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const fbConn: FacebookConnectionRecord = {
      userId: 'user-thumb',
      platform: 'facebook',
      accountId: '9988776655',
      accountName: 'JEENEX Page',
      accountDisplayName: 'JEENEX Page',
      pageUrl: 'https://facebook.com/9988776655',
      profilePictureUrl: null,
      connectionStatus: 'connected',
      encryptedAccessToken: encryptToken('fb-page-access', {aad: 'user-thumb:facebook'}),
      encryptedUserAccessToken: null,
      pages: [
        {
          pageId: '9988776655',
          pageName: 'JEENEX Page',
          pictureUrl: null,
          link: 'https://facebook.com/9988776655',
          tasks: ['CREATE_CONTENT', 'MANAGE'],
          encryptedAccessToken: encryptToken('fb-page-access', {
            aad: 'user-thumb:facebook:page:9988776655',
          }),
        },
      ],
      tokenType: 'bearer',
      tokenExpiry: new Date(Date.now() + 3600_000).toISOString(),
      grantedScopes: ['pages_manage_posts', 'pages_read_engagement', 'pages_show_list'],
      activePageTasks: ['CREATE_CONTENT', 'MANAGE'],
      pageTokenValid: true,
      oauthProvider: 'facebook_page_oauth',
      connectedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const youtubeConnectionStore = {
      getYouTubeConnectionRecord: async (uid: string) =>
        uid === 'user-thumb' ? ytConn : null,
      upsertYouTubeConnection: async () => {},
      updateYouTubeAccessToken: async () => {},
      markYouTubeConnectionExpired: async () => {},
      disconnectYouTubeConnection: async () => ({
        hadConnection: false,
        encryptedTokenToRevoke: null,
      }),
      getYouTubeConnectionSummary: async () => ({
        platform: 'youtube',
        connectionStatus: 'connected',
        accountId: 'UCthumb',
        accountName: '@JeenexThumb',
      }),
    } as unknown as YouTubeConnectionStore;

    const facebookConnectionStore = {
      getFacebookConnectionRecord: async (uid: string) =>
        uid === 'user-thumb' ? fbConn : null,
      upsertFacebookConnection: async () => {},
      selectActiveFacebookPage: async () => {},
      markFacebookConnectionExpired: async () => {},
      disconnectFacebookConnection: async () => ({
        hadConnection: false,
        encryptedUserTokenToRevoke: null,
      }),
      getFacebookConnectionSummary: async () => ({
        platform: 'facebook',
        connectionStatus: 'connected',
        accountId: '9988776655',
        accountName: 'JEENEX Page',
      }),
    } as unknown as FacebookConnectionStore;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('youtube/v3/thumbnails/set')) {
        return new Response(
          JSON.stringify({
            items: [{default: {url: 'https://i.ytimg.com/vi/ytVid999999/default.jpg'}}],
          }),
          {status: 200}
        );
      }
      if (url.includes('/102938475610/thumbnails') && init?.method === 'POST') {
        return new Response(JSON.stringify({id: 'fb_thumb_1', success: true}), {status: 200});
      }
      if (
        (url.includes('/102938475610/thumbnails') ||
          url.includes('/102938475610?fields=thumbnails')) &&
        (!init?.method || init.method === 'GET')
      ) {
        return new Response(
          JSON.stringify({
            thumbnails: {
              data: [
                {
                  id: 'fb_thumb_1',
                  is_preferred: true,
                  uri: 'https://scontent.fbcdn.net/thumb_pref.jpg',
                },
              ],
            },
          }),
          {status: 200}
        );
      }
      return new Response(JSON.stringify({}), {status: 404});
    };

    const verifyToken = async () => ({
      uid: 'user-thumb',
      email: 'creator@jeenex.tech',
      emailVerified: true,
    });

    const pubRouter = createPublishRouter({
      verifyToken,
      store,
      youtubeConnectionStore,
      facebookConnectionStore,
      fetchFn: mockFetch,
    });
    const testV1 = Router();
    testV1.use('/test-pub', pubRouter);
    const app = createApp(testV1);
    const server = app.listen(0, '127.0.0.1');

    try {
      const addr = await waitForListening(server);
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const ytRetryRes = await fetch(
        `${baseUrl}/api/v1/test-pub/jobs/${job.jobId}/youtube/thumbnail/retry`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer valid',
            'Content-Type': 'image/jpeg',
          },
          body: Buffer.from('ffd8ffe000104a4649460001', 'hex'),
        }
      );
      assert.equal(ytRetryRes.status, 200);
      const ytJson = (await ytRetryRes.json()) as {
        data: {
          uploaded: boolean;
          verified: boolean;
          thumbnailUrl?: string | null;
          job: PublishingJobRecord;
        };
      };
      assert.equal(ytJson.data.uploaded, true);
      assert.equal(ytJson.data.verified, true);
      assert.equal(ytJson.data.job.platformThumbnailStates?.youtube?.status, 'applied');

      const fbRetryRes = await fetch(
        `${baseUrl}/api/v1/test-pub/jobs/${job.jobId}/facebook/thumbnail/retry`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer valid',
            'Content-Type': 'image/jpeg',
          },
          body: Buffer.from('ffd8ffe000104a4649460001', 'hex'),
        }
      );
      assert.equal(fbRetryRes.status, 200);
      const fbJson = (await fbRetryRes.json()) as {
        data: {
          uploaded: boolean;
          verified: boolean;
          thumbnailUrl?: string | null;
          job: PublishingJobRecord;
        };
      };
      assert.equal(fbJson.data.uploaded, true);
      assert.equal(fbJson.data.verified, true);
      assert.equal(
        fbJson.data.thumbnailUrl,
        'https://scontent.fbcdn.net/thumb_pref.jpg'
      );
      assert.equal(fbJson.data.job.platformThumbnailStates?.facebook?.status, 'applied');

      // Video upload adapters were never re-invoked during thumbnail-only retries
      assert.equal(videoCreateCalls, 2);
    } finally {
      server.close();
    }
  });

  it('serves live session comments endpoint and strict /captions/transcribe endpoint', async () => {
    const store = new InMemoryLiveSessionStore();
    await store.saveSession({
      sessionId: 'live_chat_1',
      userId: 'user-live-chat',
      title: 'Cooking Show Live',
      description: '',
      resolution: '720p',
      aspectRatio: '16:9',
      privacyStatus: 'public',
      status: 'live',
      durationSeconds: 120,
      peakViewers: 45,
      startedAt: new Date().toISOString(),
      endedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      destinations: {
        youtube: {
          platform: 'youtube',
          selected: true,
          status: 'live',
          externalBroadcastId: null,
          watchUrl: null,
          concurrentViewers: 20,
          platformStatusRaw: 'live',
          errorCode: null,
          errorMessage: null,
        },
        facebook: {
          platform: 'facebook',
          selected: true,
          status: 'live',
          externalBroadcastId: null,
          watchUrl: null,
          concurrentViewers: 25,
          platformStatusRaw: 'LIVE',
          errorCode: null,
          errorMessage: null,
        },
        instagram: {
          platform: 'instagram',
          selected: true,
          status: 'not_available',
          externalBroadcastId: null,
          watchUrl: null,
          concurrentViewers: 0,
          platformStatusRaw: null,
          errorCode: 'INSTAGRAM_LIVE_UNAVAILABLE',
          errorMessage: 'Unavailable',
        },
      },
    });

    const coordinator = new LiveSessionCoordinator({store});
    const mockAiClient: AudioInteractionsClient = {
      interactions: {
        create: async () => ({
          outputs: [{type: 'text', text: '__NO_SPEECH__'}],
        }),
      },
    };
    const liveRouter = createLiveRouter({
      verifyToken: async () => ({
        uid: 'user-live-chat',
        email: 'host@jeenex.tech',
        emailVerified: true,
      }),
      coordinator,
      captionAiClient: mockAiClient,
    });
    const testV1 = Router();
    testV1.use('/test-live', liveRouter);
    const app = createApp(testV1);
    const server = app.listen(0, '127.0.0.1');

    try {
      const addr = await waitForListening(server);
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const commentsRes = await fetch(
        `${baseUrl}/api/v1/test-live/sessions/live_chat_1/comments`,
        {headers: {Authorization: 'Bearer valid'}}
      );
      assert.equal(commentsRes.status, 200);
      const commentsJson = (await commentsRes.json()) as {
        data: {
          comments: unknown[];
          availability: {instagram: {available: boolean}};
        };
      };
      assert.deepEqual(commentsJson.data.comments, []);
      assert.equal(commentsJson.data.availability.instagram.available, false);

      const capRes = await fetch(`${baseUrl}/api/v1/test-live/captions/transcribe`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          audioBase64: Buffer.alloc(96, 0x42).toString('base64'),
          mimeType: 'audio/wav',
          language: 'hi',
        }),
      });
      assert.equal(capRes.status, 200);
      const capJson = (await capRes.json()) as {
        data: {text: string | null; ignored: boolean};
      };
      assert.equal(capJson.data.ignored, true);
      assert.equal(capJson.data.text, null);
    } finally {
      server.close();
    }
  });
});
