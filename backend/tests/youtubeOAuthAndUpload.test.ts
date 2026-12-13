import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {after, before, describe, it} from 'node:test';
import {Router} from 'express';
import {createApp} from '../src/app.js';
import {resetEnvCacheForTests} from '../src/config/env.js';
import {closePool} from '../src/db/pool.js';
import {createPlatformsRouter} from '../src/routes/v1/platforms.js';
import {createPublishRouter} from '../src/routes/v1/publish.js';
import {decryptToken, encryptToken} from '../src/security/tokenEncryption.js';
import {
  InMemoryOAuthStateStore,
} from '../src/services/platforms/instagramOAuthService.js';
import {
  disconnectYouTubeAccount,
  getValidYouTubeAccessToken,
  handleYouTubeOAuthCallback,
  InMemoryYouTubeConnectionStore,
  startYouTubeOAuthFlow,
  YOUTUBE_OAUTH_CALLBACK_PATH,
  YOUTUBE_OAUTH_SCOPES,
} from '../src/services/platforms/youtubeOAuthService.js';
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

describe('YouTube Complete OAuth, Offline Refresh Token, Resumable Upload & Scheduling', () => {
  const TEST_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  const TEST_YT_CLIENT_ID = '1234567890-abcdefg.apps.googleusercontent.com';
  const TEST_YT_CLIENT_SECRET = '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secret';
  const EXPECTED_REDIRECT_URI = `https://jeenex-live-backend.onrender.com${YOUTUBE_OAUTH_CALLBACK_PATH}`;
  const OWN_CHANNEL_ID = 'UCjeenexLiveChannel123';
  const OTHER_CHANNEL_ID = 'UCotherUnauthorizedChannel999';

  let baseUrl = '';
  let closeServer: () => Promise<void>;
  let stateStore: InMemoryOAuthStateStore;
  let youtubeConnectionStore: InMemoryYouTubeConnectionStore;
  let publishingStore: InMemoryPublishingStore;

  let oauthScenario:
    | 'success'
    | 'success_no_refresh_token'
    | 'upload_scope_denied'
    | 'no_channel'
    | 'token_error' = 'success';

  let resumableScenario:
    | 'success'
    | 'init_401_then_refresh_ok'
    | 'bad_location_origin' = 'success';

  let thumbnailScenario: 'success' | 'forbidden_unverified' = 'success';
  let verifyScenario: 'owned' | 'wrong_channel' | 'not_found' = 'owned';
  let refreshScenario: 'success' | 'invalid_grant' = 'success';

  let capturedResumableInitBody: Record<string, unknown> | null = null;
  let capturedResumableInitHeaders: Record<string, string> = {};
  let capturedThumbBytes = 0;
  let capturedThumbMime = '';
  let capturedRevokeBody = '';
  let resumableInitAttempts = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input.toString();

    if (urlStr === 'https://oauth2.googleapis.com/token') {
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      const params = new URLSearchParams(bodyStr);
      const grantType = params.get('grant_type');
      assert.equal(params.get('client_id'), TEST_YT_CLIENT_ID);
      assert.equal(params.get('client_secret'), TEST_YT_CLIENT_SECRET);

      if (grantType === 'refresh_token') {
        if (refreshScenario === 'invalid_grant') {
          return new Response(
            JSON.stringify({
              error: 'invalid_grant',
              error_description: 'Token has been expired or revoked.',
            }),
            {status: 400, headers: {'Content-Type': 'application/json'}}
          );
        }
        return new Response(
          JSON.stringify({
            access_token: 'ya29.refreshed_access_token_value',
            expires_in: 3600,
            token_type: 'Bearer',
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (oauthScenario === 'token_error') {
        return new Response(
          JSON.stringify({
            error: 'invalid_grant',
            error_description: 'Malformed auth code.',
          }),
          {status: 400, headers: {'Content-Type': 'application/json'}}
        );
      }

      const grantedScopes =
        oauthScenario === 'upload_scope_denied'
          ? 'https://www.googleapis.com/auth/youtube.readonly'
          : YOUTUBE_OAUTH_SCOPES.join(' ');

      const payload: Record<string, unknown> = {
        access_token: 'ya29.initial_access_token_secret',
        expires_in: 3600,
        scope: grantedScopes,
        token_type: 'Bearer',
      };
      if (oauthScenario !== 'success_no_refresh_token') {
        payload.refresh_token = '1//0g_offline_refresh_token_secret';
      }

      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }

    if (urlStr.startsWith('https://oauth2.googleapis.com/revoke')) {
      capturedRevokeBody = typeof init?.body === 'string' ? init.body : '';
      return new Response(null, {status: 200});
    }

    if (urlStr.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
      assert.ok(
        new Headers(init?.headers)
          .get('authorization')
          ?.startsWith('Bearer ya29.')
      );
      if (oauthScenario === 'no_channel') {
        return new Response(JSON.stringify({items: []}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }
      return new Response(
        JSON.stringify({
          items: [
            {
              id: OWN_CHANNEL_ID,
              snippet: {
                title: 'JEENEX LIVE Studio',
                customUrl: '@jeenexlive',
                thumbnails: {
                  medium: {url: 'https://yt3.ggpht.com/avatar.jpg'},
                },
              },
              statistics: {
                subscriberCount: '15400',
              },
            },
          ],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (
      urlStr.startsWith(
        'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable'
      )
    ) {
      resumableInitAttempts += 1;
      const headers = new Headers(init?.headers);
      if (
        resumableScenario === 'init_401_then_refresh_ok' &&
        resumableInitAttempts === 1
      ) {
        return new Response(
          JSON.stringify({
            error: {code: 401, message: 'Invalid Credentials'},
          }),
          {status: 401, headers: {'Content-Type': 'application/json'}}
        );
      }

      capturedResumableInitBody = JSON.parse(String(init?.body ?? '{}'));
      capturedResumableInitHeaders = {
        authorization: headers.get('authorization') ?? '',
        contentType: headers.get('x-upload-content-type') ?? '',
        contentLength: headers.get('x-upload-content-length') ?? '',
        origin: headers.get('origin') ?? '',
      };

      const location =
        resumableScenario === 'bad_location_origin'
          ? 'https://evil.example.net/upload'
          : 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=XA29837_SESSION';

      return new Response(null, {
        status: 200,
        headers: {Location: location},
      });
    }

    if (urlStr.startsWith('https://www.googleapis.com/upload/youtube/v3/thumbnails/set')) {
      const headers = new Headers(init?.headers);
      capturedThumbMime = headers.get('content-type') ?? '';
      const rawBody = init?.body;
      if (rawBody instanceof Uint8Array) {
        capturedThumbBytes = rawBody.byteLength;
      } else if (Buffer.isBuffer(rawBody)) {
        capturedThumbBytes = rawBody.length;
      }

      if (thumbnailScenario === 'forbidden_unverified') {
        return new Response(
          JSON.stringify({
            error: {
              code: 403,
              message: 'The authenticated user doesn\'t have permissions to upload and set custom video thumbnails.',
              errors: [{reason: 'forbidden'}],
            },
          }),
          {status: 403, headers: {'Content-Type': 'application/json'}}
        );
      }

      return new Response(JSON.stringify({items: [{default: {url: 'https://i.ytimg.com/vi/abc/default.jpg'}}]}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }

    if (urlStr.startsWith('https://www.googleapis.com/youtube/v3/videos?')) {
      if (verifyScenario === 'not_found') {
        return new Response(JSON.stringify({items: []}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }
      const parsed = new URL(urlStr);
      const vidId = parsed.searchParams.get('id') ?? 'ytVid_987654';
      const isImmediateVideo = vidId === 'ytStdVid_1122';
      return new Response(
        JSON.stringify({
          items: [
            {
              id: vidId,
              snippet: {
                channelId:
                  verifyScenario === 'wrong_channel'
                    ? OTHER_CHANNEL_ID
                    : OWN_CHANNEL_ID,
                title: 'Verified Video',
              },
              status: isImmediateVideo
                ? {
                    privacyStatus: 'unlisted',
                    uploadStatus: 'uploaded',
                  }
                : {
                    privacyStatus: 'private',
                    publishAt: '2027-01-15T14:00:00.000Z',
                    uploadStatus: 'uploaded',
                  },
            },
          ],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    return new Response(
      JSON.stringify({error: {message: `Unexpected fetch URL in test: ${urlStr}`}}),
      {status: 500}
    );
  };

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.FRONTEND_URL = 'https://jeenex-live.onrender.com';
    process.env.BACKEND_URL = 'https://jeenex-live-backend.onrender.com';
    process.env.YOUTUBE_CLIENT_ID = TEST_YT_CLIENT_ID;
    process.env.YOUTUBE_CLIENT_SECRET = TEST_YT_CLIENT_SECRET;
    process.env.TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    delete process.env.YOUTUBE_OAUTH_REDIRECT_URI;
    resetEnvCacheForTests();

    stateStore = new InMemoryOAuthStateStore();
    youtubeConnectionStore = new InMemoryYouTubeConnectionStore();
    publishingStore = new InMemoryPublishingStore();

    const verifyToken = async (token: string) => {
      if (token === 'valid-yt-user-1') {
        return {uid: 'yt-user-1', email: 'creator1@jeenex.tech'};
      }
      if (token === 'valid-yt-user-2') {
        return {uid: 'yt-user-2', email: 'creator2@jeenex.tech'};
      }
      throw new Error('Invalid Firebase ID token');
    };

    const extraRouter = Router();
    extraRouter.use(
      '/test-platforms',
      createPlatformsRouter({
        stateStore,
        youtubeConnectionStore,
        fetchFn: mockFetch,
        verifyToken,
      })
    );
    extraRouter.use(
      '/test-publishing',
      createPublishRouter({
        store: publishingStore,
        youtubeConnectionStore,
        fetchFn: mockFetch,
        verifyToken,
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
    await closePool();
    delete process.env.YOUTUBE_CLIENT_ID;
    delete process.env.YOUTUBE_CLIENT_SECRET;
    delete process.env.YOUTUBE_OAUTH_REDIRECT_URI;
    delete process.env.BACKEND_URL;
    delete process.env.TOKEN_ENCRYPTION_KEY;
    resetEnvCacheForTests();
  });

  it('1. Rejects unauthenticated YouTube endpoints and reports 503 when credentials are missing', async () => {
    const startNoAuth = await fetch(`${baseUrl}/api/v1/platforms/youtube/oauth/start`, {
      method: 'POST',
    });
    assert.equal(startNoAuth.status, 401);

    const discNoAuth = await fetch(`${baseUrl}/api/v1/platforms/youtube/disconnect`, {
      method: 'POST',
    });
    assert.equal(discNoAuth.status, 401);

    const delNoAuth = await fetch(`${baseUrl}/api/v1/platforms/youtube/connection`, {
      method: 'DELETE',
    });
    assert.equal(delNoAuth.status, 401);

    const thumbNoAuth = await fetch(
      `${baseUrl}/api/v1/publishing/jobs/job_123/youtube/thumbnail?videoId=abcDEF12`,
      {
        method: 'POST',
        headers: {'Content-Type': 'image/jpeg'},
        body: new Uint8Array([1, 2, 3]),
      }
    );
    assert.equal(thumbNoAuth.status, 401);

    const completeNoAuth = await fetch(
      `${baseUrl}/api/v1/publishing/jobs/job_123/youtube/complete`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({videoId: 'abcDEF12'}),
      }
    );
    assert.equal(completeNoAuth.status, 401);

    const savedId = process.env.YOUTUBE_CLIENT_ID;
    delete process.env.YOUTUBE_CLIENT_ID;
    resetEnvCacheForTests();
    try {
      const statusRes = await fetch(`${baseUrl}/api/v1/status`);
      const statusJson = (await statusRes.json()) as {
        data: {capabilities: {youtubeOAuthEnabled: boolean}};
      };
      assert.equal(statusJson.data.capabilities.youtubeOAuthEnabled, false);

      const startMissing = await fetch(
        `${baseUrl}/api/v1/test-platforms/youtube/oauth/start`,
        {
          method: 'POST',
          headers: {Authorization: 'Bearer valid-yt-user-1'},
        }
      );
      assert.equal(startMissing.status, 503);
      const startMissingJson = (await startMissing.json()) as {
        error: {code: string};
      };
      assert.equal(startMissingJson.error.code, 'YOUTUBE_OAUTH_NOT_CONFIGURED');
    } finally {
      process.env.YOUTUBE_CLIENT_ID = savedId;
      resetEnvCacheForTests();
    }
  });

  it('2. Generates Google YouTube OAuth URL with offline refresh consent, exact 3 scopes, signed state, and safe origin', async () => {
    const statusRes = await fetch(`${baseUrl}/api/v1/status`);
    const statusJson = (await statusRes.json()) as {
      data: {capabilities: {youtubeOAuthEnabled: boolean}};
    };
    assert.equal(statusJson.data.capabilities.youtubeOAuthEnabled, true);

    const startRes = await fetch(`${baseUrl}/api/v1/test-platforms/youtube/oauth/start`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-yt-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({origin: 'https://evil-attacker.example.com'}),
    });
    assert.equal(startRes.status, 200);
    const body = (await startRes.json()) as {
      success: boolean;
      data: {authorizeUrl: string; redirectUri: string; scopes: string[]};
    };

    assert.equal(body.success, true);
    assert.equal(body.data.redirectUri, EXPECTED_REDIRECT_URI);
    assert.deepEqual(body.data.scopes, [...YOUTUBE_OAUTH_SCOPES]);

    const authUrl = new URL(body.data.authorizeUrl);
    assert.equal(authUrl.origin, 'https://accounts.google.com');
    assert.equal(authUrl.pathname, '/o/oauth2/v2/auth');
    assert.equal(authUrl.searchParams.get('client_id'), TEST_YT_CLIENT_ID);
    assert.equal(authUrl.searchParams.get('redirect_uri'), EXPECTED_REDIRECT_URI);
    assert.equal(authUrl.searchParams.get('response_type'), 'code');
    assert.equal(authUrl.searchParams.get('access_type'), 'offline');
    assert.equal(authUrl.searchParams.get('prompt'), 'consent');
    assert.equal(authUrl.searchParams.get('include_granted_scopes'), 'true');
    assert.deepEqual(
      authUrl.searchParams.get('scope')?.split(' '),
      [...YOUTUBE_OAUTH_SCOPES]
    );
    assert.equal((authUrl.searchParams.get('state') ?? '').split('.').length, 3);
  });

  it('3. Validates state tampering/replay, denied scopes, missing channel, and encrypts offline refresh token with AES-256-GCM', async () => {
    // Tampered state rejected
    const tamperedRes = await handleYouTubeOAuthCallback(
      {code: 'auth_code', state: 'bad.1700000000000.invalidsig'},
      {stateStore, connectionStore: youtubeConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(tamperedRes.ok, false);
    if (!tamperedRes.ok) {
      assert.equal(tamperedRes.errorCode, 'INVALID_OAUTH_STATE');
    }

    // access_denied error consumes state
    const deniedFlow = await startYouTubeOAuthFlow(
      {userId: 'yt-user-1'},
      {stateStore}
    );
    const deniedRes = await handleYouTubeOAuthCallback(
      {error: 'access_denied', state: deniedFlow.state},
      {stateStore, connectionStore: youtubeConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(deniedRes.ok, false);
    if (!deniedRes.ok) {
      assert.equal(deniedRes.errorCode, 'OAUTH_ACCESS_DENIED');
    }

    // Denied youtube.upload scope rejected
    oauthScenario = 'upload_scope_denied';
    const scopeDeniedFlow = await startYouTubeOAuthFlow(
      {userId: 'yt-user-1'},
      {stateStore}
    );
    const scopeDeniedRes = await handleYouTubeOAuthCallback(
      {code: 'auth_code_1', state: scopeDeniedFlow.state},
      {stateStore, connectionStore: youtubeConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(scopeDeniedRes.ok, false);
    if (!scopeDeniedRes.ok) {
      assert.equal(scopeDeniedRes.errorCode, 'YOUTUBE_UPLOAD_SCOPE_DENIED');
    }

    // No channel on Google account rejected cleanly
    oauthScenario = 'no_channel';
    const noChannelFlow = await startYouTubeOAuthFlow(
      {userId: 'yt-user-1'},
      {stateStore}
    );
    const noChannelRes = await handleYouTubeOAuthCallback(
      {code: 'auth_code_2', state: noChannelFlow.state},
      {stateStore, connectionStore: youtubeConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(noChannelRes.ok, false);
    if (!noChannelRes.ok) {
      assert.equal(noChannelRes.errorCode, 'YOUTUBE_NO_CHANNEL_FOUND');
    }

    // Success callback via HTTP route redirects to FRONTEND_URL cleanly
    oauthScenario = 'success';
    const startRes = await fetch(`${baseUrl}/api/v1/test-platforms/youtube/oauth/start`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-yt-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({origin: 'https://jeenex-live.onrender.com'}),
    });
    const startBody = (await startRes.json()) as {data: {authorizeUrl: string}};
    const state = new URL(startBody.data.authorizeUrl).searchParams.get('state')!;

    const cbRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/youtube/oauth/callback?code=google_code_ok&state=${encodeURIComponent(state)}`,
      {redirect: 'manual'}
    );
    assert.equal(cbRes.status, 302);
    const redirectLocation = cbRes.headers.get('location')!;
    const redirectUrl = new URL(redirectLocation);
    assert.equal(redirectUrl.origin, 'https://jeenex-live.onrender.com');
    assert.equal(redirectUrl.searchParams.get('youtube_oauth'), 'connected');
    assert.equal(redirectUrl.searchParams.get('yt_handle'), '@jeenexlive');

    // Replay of same state fails
    const replayRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/youtube/oauth/callback?code=google_code_ok&state=${encodeURIComponent(state)}`,
      {headers: {Accept: 'application/json'}}
    );
    assert.equal(replayRes.status, 401);

    // Encrypted tokens stored with exact AADs, never returned in GET /connections
    const savedRecord = await youtubeConnectionStore.getYouTubeConnectionRecord('yt-user-1');
    assert.ok(savedRecord);
    assert.equal(savedRecord.accountId, OWN_CHANNEL_ID);
    assert.equal(savedRecord.accountName, '@jeenexlive');
    assert.equal(savedRecord.channelUrl, 'https://www.youtube.com/@jeenexlive');
    assert.ok(savedRecord.encryptedAccessToken);
    assert.ok(savedRecord.encryptedRefreshToken);
    assert.notEqual(savedRecord.encryptedAccessToken, 'ya29.initial_access_token_secret');
    assert.notEqual(savedRecord.encryptedRefreshToken, '1//0g_offline_refresh_token_secret');

    assert.equal(
      decryptToken(savedRecord.encryptedAccessToken, {aad: 'yt-user-1:youtube'}),
      'ya29.initial_access_token_secret'
    );
    assert.equal(
      decryptToken(savedRecord.encryptedRefreshToken, {aad: 'yt-user-1:youtube:refresh'}),
      '1//0g_offline_refresh_token_secret'
    );

    const connRes = await fetch(`${baseUrl}/api/v1/test-platforms/connections`, {
      headers: {Authorization: 'Bearer valid-yt-user-1'},
    });
    const connText = await connRes.text();
    assert.equal(connRes.status, 200);
    assert.ok(!connText.includes('ya29.initial_access_token_secret'));
    assert.ok(!connText.includes('1//0g_offline_refresh_token_secret'));

    // Reconnect omitting refresh_token preserves previously encrypted refresh token
    oauthScenario = 'success_no_refresh_token';
    const reconnectFlow = await startYouTubeOAuthFlow(
      {userId: 'yt-user-1'},
      {stateStore}
    );
    const reconnectRes = await handleYouTubeOAuthCallback(
      {code: 'reconnect_code', state: reconnectFlow.state},
      {stateStore, connectionStore: youtubeConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(reconnectRes.ok, true);
    const afterReconnect = await youtubeConnectionStore.getYouTubeConnectionRecord('yt-user-1');
    assert.ok(afterReconnect?.encryptedRefreshToken);
    oauthScenario = 'success';
  });

  it('4. Auto-refreshes expired access tokens with encrypted refresh token, marks expired on invalid_grant, and revokes on disconnect', async () => {
    // Force access token expiry in the past
    const existing = await youtubeConnectionStore.getYouTubeConnectionRecord('yt-user-1');
    assert.ok(existing);
    await youtubeConnectionStore.upsertYouTubeConnection({
      ...existing,
      tokenExpiry: new Date(Date.now() - 120_000).toISOString(),
    });

    refreshScenario = 'success';
    const tokenRes = await getValidYouTubeAccessToken('yt-user-1', {
      connectionStore: youtubeConnectionStore,
      fetchFn: mockFetch,
    });
    assert.equal(tokenRes.ok, true);
    if (tokenRes.ok) {
      assert.equal(tokenRes.refreshed, true);
      assert.equal(tokenRes.accessToken, 'ya29.refreshed_access_token_value');
    }

    // Revoked/expired refresh token marks connection as expired
    refreshScenario = 'invalid_grant';
    const failedRefresh = await getValidYouTubeAccessToken('yt-user-1', {
      connectionStore: youtubeConnectionStore,
      fetchFn: mockFetch,
      forceRefresh: true,
    });
    assert.equal(failedRefresh.ok, false);
    if (!failedRefresh.ok) {
      assert.equal(failedRefresh.errorCode, 'YOUTUBE_OAUTH_TOKEN_EXPIRED');
    }
    const expiredSummary = await youtubeConnectionStore.getYouTubeConnectionSummary('yt-user-1');
    assert.equal(expiredSummary.connectionStatus, 'expired');

    // Disconnect calls Google revoke & clears tokens
    refreshScenario = 'success';
    const reconnected = await youtubeConnectionStore.getYouTubeConnectionRecord('yt-user-1');
    assert.ok(reconnected);
    await youtubeConnectionStore.upsertYouTubeConnection({
      ...reconnected,
      connectionStatus: 'connected',
      encryptedAccessToken: encryptToken('ya29.valid_again', {aad: 'yt-user-1:youtube'}),
      encryptedRefreshToken: encryptToken('1//0g_offline_refresh_token_secret', {
        aad: 'yt-user-1:youtube:refresh',
      }),
      tokenExpiry: new Date(Date.now() + 3_600_000).toISOString(),
    });

    capturedRevokeBody = '';
    const discRes = await fetch(`${baseUrl}/api/v1/test-platforms/youtube/disconnect`, {
      method: 'POST',
      headers: {Authorization: 'Bearer valid-yt-user-1'},
    });
    assert.equal(discRes.status, 200);
    assert.match(capturedRevokeBody, /token=/);

    const afterDisconnect = await youtubeConnectionStore.getYouTubeConnectionRecord('yt-user-1');
    assert.equal(afterDisconnect?.connectionStatus, 'disconnected');
    assert.equal(afterDisconnect?.encryptedAccessToken, null);
    assert.equal(afterDisconnect?.encryptedRefreshToken, null);

    // Also verify helper disconnect directly on empty store
    const cleanDisc = await disconnectYouTubeAccount('yt-user-2', {
      connectionStore: youtubeConnectionStore,
      fetchFn: mockFetch,
    });
    assert.equal(cleanDisc.disconnected, true);
  });

  it('5. Executes resumable session init (Shorts + publishAt), 401 refresh recovery, custom thumbnail upload, ownership verification, and duplicate protection', async () => {
    // Re-seed connected account for yt-user-1
    await youtubeConnectionStore.upsertYouTubeConnection({
      userId: 'yt-user-1',
      platform: 'youtube',
      accountId: OWN_CHANNEL_ID,
      accountName: '@jeenexlive',
      accountDisplayName: 'JEENEX LIVE Studio',
      channelUrl: 'https://www.youtube.com/@jeenexlive',
      profilePictureUrl: null,
      subscriberCount: '15400',
      connectionStatus: 'connected',
      encryptedAccessToken: encryptToken('ya29.active_token', {aad: 'yt-user-1:youtube'}),
      encryptedRefreshToken: encryptToken('1//0g_offline_refresh_token_secret', {
        aad: 'yt-user-1:youtube:refresh',
      }),
      tokenType: 'bearer',
      tokenExpiry: new Date(Date.now() + 3_600_000).toISOString(),
      grantedScopes: [...YOUTUBE_OAUTH_SCOPES],
      oauthProvider: 'google_youtube_oauth',
      connectedAt: new Date().toISOString(),
      disconnectedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const futureIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    resumableScenario = 'init_401_then_refresh_ok';
    resumableInitAttempts = 0;

    const createRes = await fetch(`${baseUrl}/api/v1/test-publishing/jobs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-yt-user-1',
        Origin: 'https://jeenex-live.onrender.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'idem_yt_short_001',
        mode: 'publish',
        sourceType: 'short',
        deferYouTubeClientUpload: true,
        videoFileReference: {
          fileName: 'morning_short.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 12_500_000,
          durationSeconds: 45,
          width: 1080,
          height: 1920,
          aspectRatio: '9:16',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_video_short_1',
          temporaryMediaUrl: null,
        },
        thumbnailReference: {
          fileName: 'cover.jpg',
          mimeType: 'image/jpeg',
          width: 1280,
          height: 720,
          deviceMediaId: 'dev_thumb_1',
        },
        youtubeContent: {
          enabled: true,
          title: 'Daily AI Tip Short',
          description: 'Quick creator tip.',
          hashtags: ['#Creator'],
          tags: ['tips'],
          privacy: 'public',
          publishAt: futureIso,
          scheduleTimezone: 'Asia/Kolkata',
        },
        facebookContent: {
          enabled: false,
          caption: '',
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

    assert.equal(createRes.status, 200);
    const createJson = (await createRes.json()) as {
      data: {
        job: PublishingJobRecord;
        youtubeUploadSession?: {uploadUrl: string; channelId: string; effectivePrivacy: string};
      };
    };

    const jobId = createJson.data.job.jobId;
    assert.equal(resumableInitAttempts, 2); // 401 -> refreshed -> 200
    assert.equal(createJson.data.job.platformStatuses.youtube, 'uploading');
    assert.ok(
      createJson.data.youtubeUploadSession?.uploadUrl.startsWith(
        'https://www.googleapis.com/upload/youtube/v3/videos'
      )
    );
    assert.equal(createJson.data.youtubeUploadSession?.effectivePrivacy, 'private');
    assert.equal(capturedResumableInitHeaders.origin, 'https://jeenex-live.onrender.com');
    assert.equal(capturedResumableInitHeaders.contentLength, '12500000');

    const sentSnippet = capturedResumableInitBody?.snippet as {
      title: string;
      description: string;
      tags: string[];
    };
    const sentStatus = capturedResumableInitBody?.status as {
      privacyStatus: string;
      publishAt: string;
    };
    assert.match(sentSnippet.description, /#Shorts/);
    assert.equal(sentStatus.privacyStatus, 'private');
    assert.ok(sentStatus.publishAt);

    // Idempotency key returns same job without starting a duplicate session
    const dupIdemRes = await fetch(`${baseUrl}/api/v1/test-publishing/jobs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-yt-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'idem_yt_short_001',
        mode: 'publish',
        sourceType: 'short',
        deferYouTubeClientUpload: true,
        videoFileReference: {
          fileName: 'morning_short.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 12_500_000,
          durationSeconds: 45,
          width: 1080,
          height: 1920,
          aspectRatio: '9:16',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_video_short_1',
          temporaryMediaUrl: null,
        },
        thumbnailReference: null,
        youtubeContent: {
          enabled: true,
          title: 'Daily AI Tip Short',
          description: 'Quick creator tip.',
          hashtags: ['#Creator'],
          tags: ['tips'],
          privacy: 'public',
          publishAt: futureIso,
          scheduleTimezone: 'Asia/Kolkata',
        },
        facebookContent: {
          enabled: false,
          caption: '',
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
    const dupIdemJson = (await dupIdemRes.json()) as {
      data: {job: PublishingJobRecord; youtubeUploadSession?: unknown};
    };
    assert.equal(dupIdemJson.data.job.jobId, jobId);
    assert.equal(dupIdemJson.data.youtubeUploadSession, undefined);

    // Cross-user thumbnail upload returns 404
    const crossUserThumb = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/youtube/thumbnail?videoId=ytVid_987654`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-yt-user-2',
          'Content-Type': 'image/jpeg',
        },
        body: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      }
    );
    assert.equal(crossUserThumb.status, 404);

    // Valid custom thumbnail forwards bytes to YouTube thumbnails/set
    thumbnailScenario = 'success';
    const thumbRes = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/youtube/thumbnail?videoId=ytVid_987654`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-yt-user-1',
          'Content-Type': 'image/jpeg',
        },
        body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      }
    );
    assert.equal(thumbRes.status, 200);
    const thumbJson = (await thumbRes.json()) as {data: {uploaded: boolean}};
    assert.equal(thumbJson.data.uploaded, true);
    assert.equal(capturedThumbMime, 'image/jpeg');
    assert.equal(capturedThumbBytes, 6);

    // Non-verified channel warning on thumbnail is non-fatal
    thumbnailScenario = 'forbidden_unverified';
    const warnThumbRes = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/youtube/thumbnail?videoId=ytVid_987654`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-yt-user-1',
          'Content-Type': 'image/png',
        },
        body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      }
    );
    assert.equal(warnThumbRes.status, 200);
    const warnThumbJson = (await warnThumbRes.json()) as {
      data: {uploaded: boolean; warningCode?: string};
    };
    assert.equal(warnThumbJson.data.uploaded, false);
    assert.equal(warnThumbJson.data.warningCode, 'YOUTUBE_THUMBNAIL_VERIFICATION_REQUIRED');

    // Ownership verification rejects mismatched channelId (403)
    verifyScenario = 'wrong_channel';
    const mismatchComplete = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/youtube/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-yt-user-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({videoId: 'ytVid_987654'}),
      }
    );
    assert.equal(mismatchComplete.status, 403);

    // Verify succeeds for owned video & persists scheduled Shorts URL to permanent store/content_library
    verifyScenario = 'owned';
    const okComplete = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/youtube/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-yt-user-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({videoId: 'ytVid_987654'}),
      }
    );
    assert.equal(okComplete.status, 200);
    const completedJson = (await okComplete.json()) as {
      data: {job: PublishingJobRecord};
    };
    assert.equal(completedJson.data.job.platformStatuses.youtube, 'scheduled');
    assert.equal(completedJson.data.job.platformPostIds.youtube, 'ytVid_987654');
    assert.equal(
      completedJson.data.job.publishedUrls.youtube,
      'https://youtube.com/shorts/ytVid_987654'
    );
    assert.equal(
      publishingStore.library.get(jobId)?.publishedUrls.youtube,
      'https://youtube.com/shorts/ytVid_987654'
    );

    // Duplicate protection: completing with a DIFFERENT videoId on same job returns 409
    const duplicateComplete = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/youtube/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-yt-user-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({videoId: 'ytVid_DIFFERENT'}),
      }
    );
    assert.equal(duplicateComplete.status, 409);

    // Retrying an already scheduled/published YouTube job must NOT create a new upload session
    resumableInitAttempts = 0;
    const retryAlreadyDone = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/retry`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-yt-user-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({platforms: ['youtube'], deferYouTubeClientUpload: true}),
      }
    );
    assert.equal(retryAlreadyDone.status, 200);
    const retryDoneJson = (await retryAlreadyDone.json()) as {
      data: {youtubeUploadSession?: unknown};
    };
    assert.equal(retryDoneJson.data.youtubeUploadSession, undefined);
    assert.equal(resumableInitAttempts, 0);
  });

  it('6. Marks interrupted uploads as failed and retries cleanly with a fresh resumable upload session', async () => {
    resumableScenario = 'success';
    resumableInitAttempts = 0;

    const createRes = await fetch(`${baseUrl}/api/v1/test-publishing/jobs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-yt-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'publish',
        sourceType: 'video',
        deferYouTubeClientUpload: true,
        videoFileReference: {
          fileName: 'studio_episode.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 42_000_000,
          durationSeconds: 320,
          width: 1920,
          height: 1080,
          aspectRatio: '16:9',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_video_long_1',
          temporaryMediaUrl: null,
        },
        thumbnailReference: null,
        youtubeContent: {
          enabled: true,
          title: 'Episode 12 Full Recording',
          description: 'Full studio session.',
          hashtags: ['#Podcast'],
          tags: ['podcast'],
          privacy: 'unlisted',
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

    const createJson = (await createRes.json()) as {
      data: {job: PublishingJobRecord};
    };
    const jobId = createJson.data.job.jobId;

    // Report upload failure from browser
    const failRes = await fetch(`${baseUrl}/api/v1/test-publishing/jobs/${jobId}/youtube/fail`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-yt-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        errorCode: 'YOUTUBE_DIRECT_UPLOAD_FAILED',
        errorMessage: 'Connection reset during chunk 3.',
      }),
    });
    assert.equal(failRes.status, 200);
    const failJson = (await failRes.json()) as {data: {job: PublishingJobRecord}};
    assert.equal(failJson.data.job.platformStatuses.youtube, 'failed');
    assert.equal(failJson.data.job.overallStatus, 'failed');

    // Retry re-initiates resumable session cleanly
    const retryRes = await fetch(`${baseUrl}/api/v1/test-publishing/jobs/${jobId}/retry`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-yt-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({platforms: ['youtube'], deferYouTubeClientUpload: true}),
    });
    assert.equal(retryRes.status, 200);
    const retryJson = (await retryRes.json()) as {
      data: {
        job: PublishingJobRecord;
        youtubeUploadSession?: {uploadUrl: string};
      };
    };
    assert.equal(retryJson.data.job.platformStatuses.youtube, 'uploading');
    assert.ok(retryJson.data.youtubeUploadSession?.uploadUrl);

    // Completing standard video saves watch?v= URL and status 'published'
    const completeRes = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/youtube/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-yt-user-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({videoId: 'ytStdVid_1122'}),
      }
    );
    assert.equal(completeRes.status, 200);
    const completed = (await completeRes.json()) as {data: {job: PublishingJobRecord}};
    assert.equal(completed.data.job.platformStatuses.youtube, 'published');
    assert.equal(
      completed.data.job.publishedUrls.youtube,
      'https://www.youtube.com/watch?v=ytStdVid_1122'
    );
  });

  it('7. Surfaces OAUTH_PERSISTENCE_FAILED (503) instead of network error when Firestore persistence fails during OAuth callback', async () => {
    const failingStore: InMemoryYouTubeConnectionStore =
      new InMemoryYouTubeConnectionStore();
    failingStore.upsertYouTubeConnection = async () => {
      throw new Error('PERMISSION_DENIED: Cloud Firestore API unavailable.');
    };

    const flow = await startYouTubeOAuthFlow({userId: 'yt-user-1'}, {stateStore});
    const cbRes = await handleYouTubeOAuthCallback(
      {code: 'google_code_persist_fail', state: flow.state},
      {stateStore, connectionStore: failingStore, fetchFn: mockFetch}
    );

    assert.equal(cbRes.ok, false);
    if (!cbRes.ok) {
      assert.equal(cbRes.errorCode, 'OAUTH_PERSISTENCE_FAILED');
      assert.equal(cbRes.httpStatus, 503);
      assert.match(cbRes.userMessage, /Firestore/i);
    }
  });

  it('8. Refuses silent in-memory fallback in NODE_ENV=production when Firestore Admin is unconfigured', async () => {
    const {listUserPlatformConnections} = await import(
      '../src/services/platforms/platformConnectionService.js'
    );
    const prevNodeEnv = process.env.NODE_ENV;
    const prevProject = process.env.FIREBASE_PROJECT_ID;
    const prevEmail = process.env.FIREBASE_CLIENT_EMAIL;
    const prevKey = process.env.FIREBASE_PRIVATE_KEY;
    const prevSaJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.FIREBASE_CLIENT_EMAIL;
      delete process.env.FIREBASE_PRIVATE_KEY;
      delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      resetEnvCacheForTests();

      await assert.rejects(
        () => startYouTubeOAuthFlow({userId: 'yt-prod-user'}),
        (err: unknown) =>
          typeof err === 'object' &&
          err !== null &&
          (err as {code?: string}).code === 'FIRESTORE_NOT_CONFIGURED'
      );

      await assert.rejects(
        () => listUserPlatformConnections('yt-prod-user'),
        (err: unknown) =>
          typeof err === 'object' &&
          err !== null &&
          (err as {code?: string}).code === 'FIRESTORE_NOT_CONFIGURED'
      );

      const cbResult = await handleYouTubeOAuthCallback(
        {code: 'code_prod', state: 'state_prod'},
        {fetchFn: mockFetch}
      );
      assert.equal(cbResult.ok, false);
      if (!cbResult.ok) {
        assert.equal(cbResult.errorCode, 'FIRESTORE_NOT_CONFIGURED');
        assert.equal(cbResult.httpStatus, 503);
      }
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevProject === undefined) delete process.env.FIREBASE_PROJECT_ID;
      else process.env.FIREBASE_PROJECT_ID = prevProject;
      if (prevEmail === undefined) delete process.env.FIREBASE_CLIENT_EMAIL;
      else process.env.FIREBASE_CLIENT_EMAIL = prevEmail;
      if (prevKey === undefined) delete process.env.FIREBASE_PRIVATE_KEY;
      else process.env.FIREBASE_PRIVATE_KEY = prevKey;
      if (prevSaJson === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevSaJson;
      resetEnvCacheForTests();
    }
  });

  it('9. Fails OAUTH_PERSISTENCE_FAILED if read-after-write verification does not confirm connected tokens and includes profile/scopes in summary', async () => {
    const {buildYouTubeConnectionSummary} = await import(
      '../src/services/platforms/youtubeOAuthService.js'
    );

    const summary = buildYouTubeConnectionSummary({
      accountId: OWN_CHANNEL_ID,
      accountName: '@jeenexlive',
      profilePictureUrl: 'https://yt3.ggpht.com/test-avatar.jpg',
      connectionStatus: 'connected',
      encryptedAccessToken: 'enc_access',
      encryptedRefreshToken: 'enc_refresh',
      grantedScopes: [...YOUTUBE_OAUTH_SCOPES],
    });
    assert.equal(summary.connectionStatus, 'connected');
    assert.equal(summary.profilePictureUrl, 'https://yt3.ggpht.com/test-avatar.jpg');
    assert.deepEqual(summary.grantedScopes, [...YOUTUBE_OAUTH_SCOPES]);

    const staleReadStore = new InMemoryYouTubeConnectionStore();
    staleReadStore.getYouTubeConnectionRecord = async () => null;

    const flow = await startYouTubeOAuthFlow({userId: 'yt-user-verify'}, {stateStore});
    const cbRes = await handleYouTubeOAuthCallback(
      {code: 'google_code_stale_read', state: flow.state},
      {stateStore, connectionStore: staleReadStore, fetchFn: mockFetch}
    );
    assert.equal(cbRes.ok, false);
    if (!cbRes.ok) {
      assert.equal(cbRes.errorCode, 'OAUTH_PERSISTENCE_FAILED');
      assert.equal(cbRes.httpStatus, 503);
    }
  });
});
