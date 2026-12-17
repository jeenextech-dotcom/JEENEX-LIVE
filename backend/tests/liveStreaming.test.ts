import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {after, before, describe, it} from 'node:test';
import {Router} from 'express';
import {WebSocket} from 'ws';
import {createApp} from '../src/app.js';
import {resetEnvCacheForTests} from '../src/config/env.js';
import {closePool} from '../src/db/pool.js';
import {createLiveRouter} from '../src/routes/v1/live.js';
import {encryptToken} from '../src/security/tokenEncryption.js';
import {
  checkFacebookLiveEligibility,
  createFacebookLiveBroadcast,
  endFacebookLiveBroadcast,
  pollFacebookLiveStatus,
} from '../src/services/live/facebookLiveService.js';
import {
  buildFfmpegRtmpArgs,
  detectFfmpegRelayCapabilities,
  LiveRelayProcessManager,
  scrubRtmpSecretsFromText,
} from '../src/services/live/ffmpegRelayService.js';
import {
  checkInstagramLiveEligibility,
  createInstagramLiveBroadcast,
  endInstagramLiveBroadcast,
  INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE,
  pollInstagramLiveStatus,
} from '../src/services/live/instagramLiveService.js';
import {
  InMemoryLiveSessionStore,
  LiveSessionCoordinator,
} from '../src/services/live/liveSessionService.js';
import {attachLiveWebSocketServer} from '../src/services/live/liveWebSocketServer.js';
import {
  checkYouTubeLiveEligibility,
  createYouTubeLiveBroadcast,
  endYouTubeLiveBroadcast,
  pollYouTubeLiveStatus,
} from '../src/services/live/youtubeLiveService.js';
import {
  InMemoryFacebookConnectionStore,
} from '../src/services/platforms/facebookOAuthService.js';
import {
  InMemoryYouTubeConnectionStore,
} from '../src/services/platforms/youtubeOAuthService.js';
import type {PlatformConnectionDoc} from '../src/services/platforms/youtubePublishingService.js';

const TEST_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
const ORIGINAL_ENV = {...process.env};

describe('Live streaming backend services, routes, and WebSocket ingest relay', () => {
  before(() => {
    process.env.NODE_ENV = 'test';
    process.env.TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    process.env.YOUTUBE_CLIENT_ID = 'yt-client-id-test';
    process.env.YOUTUBE_CLIENT_SECRET = 'yt-client-secret-test';
    process.env.META_APP_ID = 'meta-app-id-test';
    process.env.META_APP_SECRET = 'meta-app-secret-test';
    process.env.META_LOGIN_CONFIG_ID = 'meta-config-id-test';
    process.env.FRONTEND_URL = 'http://localhost:3000';
    resetEnvCacheForTests();
  });

  after(async () => {
    await closePool();
    process.env = {...ORIGINAL_ENV};
    resetEnvCacheForTests();
  });

  it('scrubs RTMP stream keys and builds valid FFmpeg single & multi-target args', async () => {
    const scrubbed = scrubRtmpSecretsFromText(
      'Error connecting to rtmps://a.rtmps.youtube.com/live2/secret-key-xyz-123 failed'
    );
    assert.ok(!scrubbed.includes('secret-key-xyz-123'));
    assert.ok(scrubbed.includes('[REDACTED_KEY]'));

    const singleArgs = buildFfmpegRtmpArgs({
      targets: [
        {
          platform: 'youtube',
          rtmpUrl: 'rtmps://a.rtmps.youtube.com/live2/yt-stream-key',
        },
      ],
      resolution: '720p',
      bitrateKbps: 2500,
      teeSupported: true,
    });
    assert.ok(singleArgs.includes('+genpts'));
    assert.ok(!singleArgs.includes('+genpts+nobuffer'));
    assert.ok(singleArgs.some((a) => a.includes("trunc(min(1280,iw)/2)*2")));
    assert.ok(singleArgs.includes('-f'));
    assert.ok(singleArgs.includes('flv'));
    assert.ok(singleArgs.includes('rtmps://a.rtmps.youtube.com/live2/yt-stream-key'));

    const portraitArgs = buildFfmpegRtmpArgs({
      targets: [
        {
          platform: 'youtube',
          rtmpUrl: 'rtmps://a.rtmps.youtube.com/live2/yt-portrait-key',
        },
      ],
      resolution: '720p',
      aspectRatio: '9:16',
      bitrateKbps: 2500,
      teeSupported: true,
    });
    assert.ok(
      portraitArgs.some((a) =>
        a.includes('scale=w=720:h=1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1')
      )
    );

    const teeArgs = buildFfmpegRtmpArgs({
      targets: [
        {platform: 'youtube', rtmpUrl: 'rtmps://a.rtmps.youtube.com/live2/yt-key'},
        {platform: 'facebook', rtmpUrl: 'rtmps://live-api-s.facebook.com:443/rtmp/fb-key'},
      ],
      resolution: '1080p',
      bitrateKbps: 4000,
      teeSupported: true,
    });
    assert.ok(teeArgs.includes('tee'));
    const teeOutput = teeArgs[teeArgs.length - 1] ?? '';
    assert.ok(teeOutput.includes('[f=flv:onfail=ignore]rtmps://a.rtmps.youtube.com/live2/yt-key|'));
    assert.ok(
      teeOutput.includes('[f=flv:onfail=ignore]rtmps://live-api-s.facebook.com:443/rtmp/fb-key')
    );

    assert.throws(() =>
      buildFfmpegRtmpArgs({
        targets: [{platform: 'youtube', rtmpUrl: 'https://invalid.example.com/stream'}],
        resolution: '720p',
        bitrateKbps: 2500,
        teeSupported: true,
      })
    );

    const caps = await detectFfmpegRelayCapabilities(true);
    assert.equal(typeof caps.available, 'boolean');
    if (caps.available) {
      assert.equal(caps.rtmpsSupported, true);
      assert.equal(caps.flvSupported, true);
    }
  });

  it('creates, polls, and ends YouTube Live broadcasts with real API calls & error mapping', async () => {
    const store = new InMemoryYouTubeConnectionStore();
    const nowIso = new Date().toISOString();
    await store.upsertYouTubeConnection({
      userId: 'user-yt-live',
      platform: 'youtube',
      accountId: 'UCtest123',
      accountName: '@JeenexLive',
      accountDisplayName: '@JeenexLive',
      channelUrl: 'https://www.youtube.com/channel/UCtest123',
      profilePictureUrl: null,
      subscriberCount: '100',
      connectionStatus: 'connected',
      encryptedAccessToken: encryptToken('yt-access-live', {aad: 'user-yt-live:youtube'}),
      encryptedRefreshToken: encryptToken('yt-refresh-live', {aad: 'user-yt-live:youtube'}),
      tokenType: 'bearer',
      tokenExpiry: new Date(Date.now() + 3600_000).toISOString(),
      grantedScopes: ['https://www.googleapis.com/auth/youtube.force-ssl'],
      oauthProvider: 'google_youtube_oauth',
      connectedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/liveBroadcasts?') && init?.method === 'GET') {
        return new Response(JSON.stringify({items: []}), {status: 200});
      }
      if (url.includes('/liveBroadcasts?') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({id: 'yt_bc_01', status: {lifeCycleStatus: 'ready'}}),
          {status: 200}
        );
      }
      if (url.includes('/liveStreams?') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'yt_st_01',
            cdn: {
              ingestionInfo: {
                streamName: 'yt-secret-key-99',
                rtmpsIngestionAddress: 'rtmps://a.rtmps.youtube.com/live2',
              },
            },
          }),
          {status: 200}
        );
      }
      if (url.includes('/liveBroadcasts/bind')) {
        return new Response(JSON.stringify({id: 'yt_bc_01'}), {status: 200});
      }
      if (url.includes('/liveBroadcasts?') && !init?.method) {
        return new Response(
          JSON.stringify({
            items: [{status: {lifeCycleStatus: 'live'}, statistics: {concurrentViewers: '42'}}],
          }),
          {status: 200}
        );
      }
      if (url.includes('/liveStreams?') && !init?.method) {
        return new Response(
          JSON.stringify({items: [{status: {streamStatus: 'active'}}]}),
          {status: 200}
        );
      }
      if (url.includes('/liveBroadcasts/transition')) {
        return new Response(
          JSON.stringify({id: 'yt_bc_01', status: {lifeCycleStatus: 'complete'}}),
          {status: 200}
        );
      }
      return new Response(JSON.stringify({}), {status: 404});
    };

    const elig = await checkYouTubeLiveEligibility('user-yt-live', {
      connectionStore: store,
      fetchFn: mockFetch,
    });
    assert.equal(elig.eligible, true);
    assert.equal(elig.channelName, '@JeenexLive');

    const created = await createYouTubeLiveBroadcast(
      {
        userId: 'user-yt-live',
        title: 'Seminar Live Keynote',
        description: 'Live multi-stream seminar',
        privacyStatus: 'public',
        resolution: '720p',
      },
      {connectionStore: store, fetchFn: mockFetch}
    );
    assert.equal(created.ok, true);
    if (created.ok) {
      assert.equal(created.broadcastId, 'yt_bc_01');
      assert.equal(created.streamId, 'yt_st_01');
      assert.equal(
        created.rtmpIngestUrl,
        'rtmps://a.rtmps.youtube.com/live2/yt-secret-key-99'
      );
      assert.equal(created.watchUrl, 'https://www.youtube.com/watch?v=yt_bc_01');
    }

    const polled = await pollYouTubeLiveStatus(
      {userId: 'user-yt-live', broadcastId: 'yt_bc_01', streamId: 'yt_st_01'},
      {connectionStore: store, fetchFn: mockFetch}
    );
    assert.equal(polled.ok, true);
    assert.equal(polled.lifeCycleStatus, 'live');
    assert.equal(polled.concurrentViewers, 42);

    const ended = await endYouTubeLiveBroadcast(
      {userId: 'user-yt-live', broadcastId: 'yt_bc_01'},
      {connectionStore: store, fetchFn: mockFetch}
    );
    assert.equal(ended.ok, true);
    assert.equal(ended.lifeCycleStatus, 'complete');

    const disabledFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 403,
            message: 'The user is not enabled for live streaming.',
            errors: [{reason: 'liveStreamingNotEnabled'}],
          },
        }),
        {status: 403}
      );
    const notEnabled = await checkYouTubeLiveEligibility('user-yt-live', {
      connectionStore: store,
      fetchFn: disabledFetch,
    });
    assert.equal(notEnabled.eligible, false);
    assert.equal(notEnabled.errorCode, 'YOUTUBE_LIVE_NOT_ENABLED');
  });

  it('creates, polls, and ends Facebook Page live broadcasts and maps eligibility rejections', async () => {
    const fbStore = new InMemoryFacebookConnectionStore();
    const fbNow = new Date().toISOString();
    const encryptedConnectionTok = encryptToken('fb-page-token-live', {
      aad: 'user-fb-live:facebook',
    });
    const encryptedPageTok = encryptToken('fb-page-token-live', {
      aad: 'user-fb-live:facebook:page:page_101',
    });
    await fbStore.upsertFacebookConnection({
      userId: 'user-fb-live',
      platform: 'facebook',
      accountId: 'page_101',
      accountName: 'JEENEX Official',
      accountDisplayName: 'JEENEX Official',
      pageUrl: 'https://www.facebook.com/page_101',
      profilePictureUrl: null,
      connectionStatus: 'connected',
      encryptedAccessToken: encryptedConnectionTok,
      encryptedUserAccessToken: null,
      tokenType: 'bearer',
      tokenExpiry: null,
      grantedScopes: ['pages_show_list', 'pages_manage_posts', 'publish_video'],
      oauthProvider: 'facebook_page_oauth',
      connectedAt: fbNow,
      createdAt: fbNow,
      updatedAt: fbNow,
      pages: [
        {
          pageId: 'page_101',
          pageName: 'JEENEX Official',
          pictureUrl: null,
          link: 'https://www.facebook.com/page_101',
          tasks: ['CREATE_CONTENT', 'MODERATE'],
          encryptedAccessToken: encryptedPageTok,
        },
      ],
    });

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/page_101/live_videos') && init?.method === 'GET') {
        return new Response(JSON.stringify({data: []}), {status: 200});
      }
      if (url.includes('/page_101/live_videos') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'fb_live_777',
            secure_stream_url: 'rtmps://live-api-s.facebook.com:443/rtmp/fb-key-777',
            permalink_url: '/jeenex/videos/777',
            status: 'UNPUBLISHED',
          }),
          {status: 200}
        );
      }
      if (url.includes('/fb_live_777') && init?.method === 'GET') {
        return new Response(
          JSON.stringify({
            id: 'fb_live_777',
            status: 'LIVE',
            live_views: 19,
            permalink_url: '/jeenex/videos/777',
          }),
          {status: 200}
        );
      }
      if (url.includes('/fb_live_777') && init?.method === 'POST') {
        return new Response(JSON.stringify({id: 'fb_live_777', status: 'LIVE_STOPPED'}), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({}), {status: 404});
    };

    const elig = await checkFacebookLiveEligibility('user-fb-live', {
      connectionStore: fbStore,
      fetchFn: mockFetch,
    });
    assert.equal(elig.eligible, true);
    assert.equal(elig.pageId, 'page_101');

    const created = await createFacebookLiveBroadcast(
      {
        userId: 'user-fb-live',
        title: 'Facebook Seminar Stream',
        description: 'Testing Facebook Live API',
      },
      {connectionStore: fbStore, fetchFn: mockFetch}
    );
    assert.equal(created.ok, true);
    if (created.ok) {
      assert.equal(created.liveVideoId, 'fb_live_777');
      assert.equal(created.watchUrl, 'https://www.facebook.com/jeenex/videos/777');
      assert.equal(
        created.rtmpIngestUrl,
        'rtmps://live-api-s.facebook.com:443/rtmp/fb-key-777'
      );
    }

    const polled = await pollFacebookLiveStatus(
      {userId: 'user-fb-live', pageId: 'page_101', liveVideoId: 'fb_live_777'},
      {connectionStore: fbStore, fetchFn: mockFetch}
    );
    assert.equal(polled.ok, true);
    assert.equal(polled.liveStatus, 'LIVE');
    assert.equal(polled.concurrentViewers, 19);

    const ended = await endFacebookLiveBroadcast(
      {userId: 'user-fb-live', pageId: 'page_101', liveVideoId: 'fb_live_777'},
      {connectionStore: fbStore, fetchFn: mockFetch}
    );
    assert.equal(ended.ok, true);
    assert.equal(ended.liveStatus, 'LIVE_STOPPED');
  });

  it('honestly marks Instagram Live unavailable when Meta API denies live_media while keeping Reels available', async () => {
    const conn: PlatformConnectionDoc = {
      platform: 'instagram',
      userId: 'user-ig-live',
      accountId: '1784140000123',
      accountName: '@jeenex_ig',
      connectionStatus: 'connected',
      encryptedAccessToken: encryptToken('ig-token-live', {aad: 'user-ig-live:instagram'}),
      grantedScopes: ['instagram_basic', 'instagram_content_publish'],
    };

    const deniedFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: {
            message: '(#10) Application does not have permission for this action',
            code: 10,
          },
        }),
        {status: 403}
      );

    const eligDenied = await checkInstagramLiveEligibility('user-ig-live', {
      loadConnection: async () => conn,
      fetchFn: deniedFetch,
    });
    assert.equal(eligDenied.connected, true);
    assert.equal(eligDenied.eligible, false);
    assert.equal(eligDenied.reelsAvailable, true);
    assert.equal(eligDenied.message, INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE);

    const createDenied = await createInstagramLiveBroadcast(
      {userId: 'user-ig-live', title: 'Test IG Live'},
      {loadConnection: async () => conn, fetchFn: deniedFetch}
    );
    assert.equal(createDenied.ok, false);
    if (!createDenied.ok) {
      assert.equal(createDenied.errorMessage, INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE);
    }

    // Also verify eligible path when Meta Live API is approved
    const allowedFetch: typeof fetch = async (_url, init) => {
      if (init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'ig_live_555',
            ingest_url: 'rtmps://live-upload.instagram.com:443/rtmp/',
            ingest_key: 'ig-key-secret-555',
            status: 'PREVIEW',
          }),
          {status: 200}
        );
      }
      return new Response(
        JSON.stringify({
          id: 'ig_live_555',
          live_status: 'LIVE',
          ingest_state: 'CONNECTED',
          ingest_is_ready_to_start: true,
        }),
        {status: 200}
      );
    };

    const igCreated = await createInstagramLiveBroadcast(
      {userId: 'user-ig-live', title: 'Eligible IG Live'},
      {loadConnection: async () => conn, fetchFn: allowedFetch}
    );
    assert.equal(igCreated.ok, true);

    const igPolled = await pollInstagramLiveStatus(
      {userId: 'user-ig-live', liveMediaId: 'ig_live_555'},
      {loadConnection: async () => conn, fetchFn: allowedFetch}
    );
    assert.equal(igPolled.ok, true);
    assert.equal(igPolled.liveStatus, 'LIVE');

    const igEnded = await endInstagramLiveBroadcast(
      {userId: 'user-ig-live', liveMediaId: 'ig_live_555'},
      {loadConnection: async () => conn, fetchFn: allowedFetch}
    );
    assert.equal(igEnded.ok, true);
  });

  it('orchestrates /api/v1/live REST routes + single-use WebSocket ingest + clean stop without leaking stream keys', async () => {
    const store = new InMemoryLiveSessionStore();
    const relayManager = new LiveRelayProcessManager();

    // Stub relay process methods on this test instance so we don't connect to real YouTube/Facebook RTMP servers
    let stoppedRelayCount = 0;
    const receivedChunks: Buffer[] = [];
    relayManager.startRelay = async (input) => ({
      sessionId: input.sessionId,
      active: true,
      startedAt: new Date().toISOString(),
      chunksReceived: 0,
      bytesReceived: 0,
      lastChunkAt: null,
      targetPlatforms: input.targets.map((t) => t.platform),
      exitCode: null,
      exitSignal: null,
      lastError: null,
    });
    relayManager.writeChunk = (_sessionId, data) => {
      receivedChunks.push(data);
      return true;
    };
    relayManager.getRelayMetrics = (sessionId) => ({
      sessionId,
      active: stoppedRelayCount === 0,
      startedAt: new Date().toISOString(),
      chunksReceived: receivedChunks.length,
      bytesReceived: receivedChunks.reduce((sum, b) => sum + b.byteLength, 0),
      lastChunkAt: receivedChunks.length > 0 ? new Date().toISOString() : null,
      targetPlatforms: ['youtube', 'facebook'],
      exitCode: null,
      exitSignal: null,
      lastError: null,
    });
    relayManager.stopRelay = async (sessionId) => {
      stoppedRelayCount += 1;
      return {
        sessionId,
        active: false,
        startedAt: new Date().toISOString(),
        chunksReceived: receivedChunks.length,
        bytesReceived: receivedChunks.reduce((sum, b) => sum + b.byteLength, 0),
        lastChunkAt: new Date().toISOString(),
        targetPlatforms: ['youtube', 'facebook'],
        exitCode: 0,
        exitSignal: null,
        lastError: null,
      };
    };

    const coordinator = new LiveSessionCoordinator({
      store,
      relayManager,
      detectRelay: async () => ({
        available: true,
        binaryPath: '/usr/bin/ffmpeg',
        rtmpsSupported: true,
        rtmpSupported: true,
        flvSupported: true,
        teeSupported: true,
        libx264Supported: true,
        aacSupported: true,
        reason: null,
      }),
      checkYouTubeEligibility: async () => ({
        connected: true,
        eligible: true,
        channelId: 'UCtest',
        channelName: '@JeenexLive',
        errorCode: null,
        message: 'YouTube Live ready (@JeenexLive).',
      }),
      createYouTubeBroadcast: async () => ({
        ok: true,
        broadcastId: 'yt_live_abc',
        streamId: 'yt_stream_abc',
        watchUrl: 'https://www.youtube.com/watch?v=yt_live_abc',
        rtmpIngestUrl: 'rtmps://a.rtmps.youtube.com/live2/yt-super-secret-stream-key',
        lifeCycleStatus: 'ready',
      }),
      pollYouTubeStatus: async () => ({
        ok: true,
        lifeCycleStatus: 'live',
        streamStatus: 'active',
        concurrentViewers: 15,
        errorMessage: null,
      }),
      endYouTubeBroadcast: async () => ({
        ok: true,
        lifeCycleStatus: 'complete',
        errorMessage: null,
      }),
      checkFacebookEligibility: async () => ({
        connected: true,
        eligible: true,
        pageId: 'pg_123',
        pageName: 'JEENEX Live Page',
        errorCode: null,
        message: 'Facebook Page Live ready.',
      }),
      createFacebookBroadcast: async () => ({
        ok: true,
        liveVideoId: 'fb_live_xyz',
        liveVideoVideoId: 'fb_live_xyz',
        pageId: 'pg_123',
        pageName: 'JEENEX Live Page',
        watchUrl: 'https://www.facebook.com/pg_123/videos/fb_live_xyz',
        rtmpIngestUrl: 'rtmps://live-api-s.facebook.com:443/rtmp/fb-super-secret-key',
        liveStatus: 'UNPUBLISHED',
      }),
      pollFacebookStatus: async () => ({
        ok: true,
        liveStatus: 'LIVE',
        concurrentViewers: 8,
        watchUrl: null,
        errorMessage: null,
      }),
      endFacebookBroadcast: async () => ({
        ok: true,
        liveStatus: 'LIVE_STOPPED',
        errorMessage: null,
      }),
      checkInstagramEligibility: async () => ({
        connected: true,
        eligible: false,
        reelsAvailable: true,
        accountId: '17841400',
        accountName: '@jeenex_ig',
        errorCode: 'INSTAGRAM_LIVE_UNAVAILABLE',
        message: INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE,
        detail: 'Requires Meta Live Tech Provider Advanced Access.',
      }),
      createInstagramBroadcast: async () => ({
        ok: false,
        notAvailable: true,
        errorCode: 'INSTAGRAM_LIVE_UNAVAILABLE',
        errorMessage: INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE,
        detail: 'Ineligible',
      }),
      uploadYouTubeThumbnail: async ({videoId}) => {
        assert.equal(videoId, 'yt_live_abc');
        return {uploaded: true};
      },
      uploadFacebookThumbnail: async ({videoId, pageId}) => {
        assert.equal(videoId, 'fb_live_xyz');
        assert.equal(pageId, 'pg_123');
        return {uploaded: true};
      },
    });

    const verifyToken = async (token: string) => ({
      uid: token === 'user-other' ? 'user-other' : 'user-live-1',
      email: 'creator@jeenex.tech',
      emailVerified: true,
    });

    const liveRouter = createLiveRouter({verifyToken, coordinator});
    const testV1 = Router();
    testV1.use('/test-live', liveRouter);
    const app = createApp(testV1);

    const server = app.listen(0, '127.0.0.1');
    attachLiveWebSocketServer(server, coordinator);
    await new Promise<void>((resolve) => {
      if (server.listening) {
        resolve();
      } else {
        server.once('listening', () => resolve());
      }
    });

    try {
      const addr = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      // 1. Unauthenticated request blocked
      const unauthRes = await fetch(`${baseUrl}/api/v1/test-live/eligibility`);
      assert.equal(unauthRes.status, 401);

      // 2. Eligibility returns honest IG unavailable message
      const eligRes = await fetch(`${baseUrl}/api/v1/test-live/eligibility`, {
        headers: {Authorization: 'Bearer valid-user'},
      });
      assert.equal(eligRes.status, 200);
      const eligJson = (await eligRes.json()) as {
        data: {platforms: {instagram: {eligible: boolean; message: string; reelsAvailable: boolean}}};
      };
      assert.equal(eligJson.data.platforms.instagram.eligible, false);
      assert.equal(eligJson.data.platforms.instagram.reelsAvailable, true);
      assert.equal(
        eligJson.data.platforms.instagram.message,
        INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE
      );

      // 3. Start multi-platform live session (YouTube + Facebook + IG attempted)
      const startRes = await fetch(`${baseUrl}/api/v1/test-live/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid-user',
        },
        body: JSON.stringify({
          title: 'Urgent Seminar Stream',
          description: 'Live keynote demo',
          resolution: '720p',
          aspectRatio: '9:16',
          privacyStatus: 'public',
          platforms: {youtube: true, facebook: true, instagram: true},
        }),
      });
      assert.equal(startRes.status, 201);
      const rawStartText = await startRes.text();
      assert.ok(!rawStartText.includes('yt-super-secret-stream-key'));
      assert.ok(!rawStartText.includes('fb-super-secret-key'));

      const startJson = JSON.parse(rawStartText) as {
        data: {
          session: {
            sessionId: string;
            aspectRatio: string;
            destinations: Record<string, {status: string; errorMessage: string | null}>;
          };
          wsTicket: string;
          wsPath: string;
        };
      };
      const {sessionId} = startJson.data.session;
      assert.equal(startJson.data.session.aspectRatio, '9:16');
      assert.equal(startJson.data.session.destinations.instagram.status, 'not_available');
      assert.equal(
        startJson.data.session.destinations.instagram.errorMessage,
        INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE
      );

      // 3b. Ownership check + custom live thumbnail application
      const forbiddenThumbRes = await fetch(
        `${baseUrl}/api/v1/test-live/sessions/${sessionId}/thumbnail`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer user-other',
            'Content-Type': 'image/jpeg',
          },
          body: Buffer.from('ffd8ffe000104a4649460001', 'hex'),
        }
      );
      assert.equal(forbiddenThumbRes.status, 404);

      const thumbRes = await fetch(
        `${baseUrl}/api/v1/test-live/sessions/${sessionId}/thumbnail`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer valid-user',
            'Content-Type': 'image/jpeg',
          },
          body: Buffer.from('ffd8ffe000104a4649460001', 'hex'),
        }
      );
      assert.equal(thumbRes.status, 200);
      const thumbJson = (await thumbRes.json()) as {
        data: {
          youtube?: {uploaded: boolean};
          facebook?: {uploaded: boolean};
          instagram?: {uploaded: boolean; warningCode: string};
        };
      };
      assert.equal(thumbJson.data.youtube?.uploaded, true);
      assert.equal(thumbJson.data.facebook?.uploaded, true);
      assert.equal(thumbJson.data.instagram?.uploaded, false);
      assert.equal(
        thumbJson.data.instagram?.warningCode,
        'INSTAGRAM_LIVE_THUMBNAIL_UNSUPPORTED'
      );

      // 4. Connect authenticated WebSocket & stream binary frame
      const wsUrl = `ws://127.0.0.1:${addr.port}${startJson.data.wsPath}?sessionId=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(startJson.data.wsTicket)}`;
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        ws.on('open', () => {
          ws.send(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42]));
        });
        ws.on('message', (msg) => {
          const parsed = JSON.parse(msg.toString()) as {type?: string};
          if (parsed.type === 'chunk_ack') {
            ws.close();
            resolve();
          }
        });
        ws.on('error', reject);
      });
      assert.equal(receivedChunks.length, 1);

      // 5. Replaying single-use ticket fails
      await assert.rejects(
        () =>
          new Promise<void>((resolve, reject) => {
            const replayWs = new WebSocket(wsUrl);
            replayWs.on('open', () => resolve());
            replayWs.on('error', (err) => reject(err));
          })
      );

      // 6. Other user cannot poll or stop session
      const forbiddenPoll = await fetch(`${baseUrl}/api/v1/test-live/sessions/${sessionId}`, {
        headers: {Authorization: 'Bearer user-other'},
      });
      assert.equal(forbiddenPoll.status, 404);

      // 7. Owner polls real viewers & live status
      const pollRes = await fetch(`${baseUrl}/api/v1/test-live/sessions/${sessionId}`, {
        headers: {Authorization: 'Bearer valid-user'},
      });
      assert.equal(pollRes.status, 200);
      const pollJson = (await pollRes.json()) as {
        data: {
          session: {
            status: string;
            totalConcurrentViewers: number;
            destinations: Record<string, {status: string; concurrentViewers: number}>;
          };
        };
      };
      assert.equal(pollJson.data.session.status, 'live');
      assert.equal(pollJson.data.session.totalConcurrentViewers, 23);
      assert.equal(pollJson.data.session.destinations.youtube.status, 'live');
      assert.equal(pollJson.data.session.destinations.facebook.status, 'live');

      // 8. Owner stops live session cleanly & checks history
      const stopRes = await fetch(`${baseUrl}/api/v1/test-live/sessions/${sessionId}/stop`, {
        method: 'POST',
        headers: {Authorization: 'Bearer valid-user'},
      });
      assert.equal(stopRes.status, 200);
      assert.equal(stoppedRelayCount, 1);

      const historyRes = await fetch(`${baseUrl}/api/v1/test-live/history`, {
        headers: {Authorization: 'Bearer valid-user'},
      });
      assert.equal(historyRes.status, 200);
      const historyJson = (await historyRes.json()) as {
        data: {sessions: Array<{sessionId: string; status: string; aspectRatio?: string}>};
      };
      assert.equal(historyJson.data.sessions.length, 1);
      assert.equal(historyJson.data.sessions[0]?.status, 'ended');
      assert.equal(historyJson.data.sessions[0]?.aspectRatio, '9:16');
    } finally {
      server.close();
    }
  });

  it('fails fast with 503 LIVE_RELAY_UNAVAILABLE if FFmpeg RTMPS relay is missing', async () => {
    const coordinatorNoFfmpeg = new LiveSessionCoordinator({
      store: new InMemoryLiveSessionStore(),
      detectRelay: async () => ({
        available: false,
        binaryPath: null,
        rtmpsSupported: false,
        rtmpSupported: false,
        flvSupported: false,
        teeSupported: false,
        libx264Supported: false,
        aacSupported: false,
        reason: 'FFmpeg not installed on server.',
      }),
    });

    await assert.rejects(
      () =>
        coordinatorNoFfmpeg.startLiveSession({
          userId: 'user-1',
          title: 'Seminar Demo',
          description: '',
          platforms: {youtube: true, facebook: false, instagram: false},
        }),
      (err: unknown) =>
        err instanceof Error &&
        'code' in err &&
        (err as {code?: string}).code === 'LIVE_RELAY_UNAVAILABLE'
    );
  });
});
