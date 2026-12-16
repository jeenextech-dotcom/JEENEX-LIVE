import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {after, before, describe, it} from 'node:test';
import {Router} from 'express';
import {createApp} from '../src/app.js';
import {resetEnvCacheForTests} from '../src/config/env.js';
import {closePool} from '../src/db/pool.js';
import {createPlatformsRouter} from '../src/routes/v1/platforms.js';
import {decryptToken} from '../src/security/tokenEncryption.js';
import {
  handleInstagramOAuthCallback,
  InMemoryInstagramConnectionStore,
  InMemoryOAuthStateStore,
  INSTAGRAM_LOGIN_SCOPES,
  INSTAGRAM_OAUTH_CALLBACK_PATH,
  resolveInstagramRedirectUri,
  startInstagramOAuthFlow,
} from '../src/services/platforms/instagramOAuthService.js';
import {publishToInstagram} from '../src/services/platforms/instagramPublishingService.js';

describe('Instagram API with Unified Login OAuth Flow (Facebook Login for Business)', () => {
  const TEST_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  const TEST_META_APP_ID = '1122334455667788';
  const TEST_META_APP_SECRET = 'super_secret_meta_app_secret_do_not_leak';
  const TEST_CONFIG_ID = '9988776655443322';
  const EXPECTED_REDIRECT_URI = `https://jeenex-live-backend.onrender.com${INSTAGRAM_OAUTH_CALLBACK_PATH}`;

  let baseUrl = '';
  let closeServer: () => Promise<void>;
  let stateStore: InMemoryOAuthStateStore;
  let connectionStore: InMemoryInstagramConnectionStore;

  let nextFetchScenario:
    | 'success_assigned'
    | 'success_page_fallback'
    | 'token_error'
    | 'empty_assigned_accounts'
    | 'discovery_error' = 'success_assigned';
  let capturedTokenExchangeUrl = '';
  let capturedGraphCalls: string[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    capturedGraphCalls.push(urlStr);

    // Must never call legacy standalone Instagram OAuth endpoints or /me directly as IG account
    assert.ok(!urlStr.includes('api.instagram.com/oauth/access_token'));
    assert.ok(!urlStr.includes('graph.instagram.com'));

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/oauth/access_token')) {
      capturedTokenExchangeUrl = urlStr;
      const parsed = new URL(urlStr);
      assert.equal(parsed.searchParams.get('client_id'), TEST_META_APP_ID);
      assert.equal(parsed.searchParams.get('client_secret'), TEST_META_APP_SECRET);

      if (nextFetchScenario === 'token_error') {
        return new Response(
          JSON.stringify({
            error: {
              message: 'Error validating verification code.',
              type: 'OAuthException',
              code: 100,
            },
          }),
          {status: 400, headers: {'Content-Type': 'application/json'}}
        );
      }

      return new Response(
        JSON.stringify({
          access_token: 'EAA_UNIFIED_SUAT_TOKEN_SECRET_VALUE',
          token_type: 'bearer',
          expires_in: 5184000,
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (urlStr === 'https://graph.facebook.com/v25.0/me/permissions') {
      assert.equal(
        new Headers(init?.headers).get('authorization'),
        'Bearer EAA_UNIFIED_SUAT_TOKEN_SECRET_VALUE'
      );
      const perms =
        nextFetchScenario === 'success_page_fallback'
          ? [
              {permission: 'instagram_basic', status: 'granted'},
              {permission: 'instagram_content_publish', status: 'granted'},
              {permission: 'pages_show_list', status: 'granted'},
            ]
          : [
              {permission: 'instagram_basic', status: 'granted'},
              {permission: 'instagram_content_publish', status: 'granted'},
            ];
      return new Response(JSON.stringify({data: perms}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/me/assigned_instagram_accounts')) {
      assert.equal(
        new Headers(init?.headers).get('authorization'),
        'Bearer EAA_UNIFIED_SUAT_TOKEN_SECRET_VALUE'
      );
      if (nextFetchScenario === 'discovery_error') {
        return new Response(
          JSON.stringify({
            error: {
              message: 'Insufficient permissions for assigned_instagram_accounts.',
              type: 'OAuthException',
              code: 200,
            },
          }),
          {status: 403, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (
        nextFetchScenario === 'empty_assigned_accounts' ||
        nextFetchScenario === 'success_page_fallback'
      ) {
        return new Response(JSON.stringify({data: []}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }

      return new Response(
        JSON.stringify({
          data: [
            {
              id: '1784140000001',
              username: 'jeenex_business',
              name: 'Jeenex Business Studio',
              profile_picture_url: 'https://cdn.example.com/ig-avatar.jpg',
            },
          ],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/me/accounts')) {
      assert.equal(
        new Headers(init?.headers).get('authorization'),
        'Bearer EAA_UNIFIED_SUAT_TOKEN_SECRET_VALUE'
      );
      if (nextFetchScenario === 'success_page_fallback') {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: '100200300',
                name: 'JEENEX Official Page',
                instagram_business_account: {
                  id: '1784140000002',
                  username: 'jeenex_page_ig',
                  name: 'Jeenex Page IG',
                  profile_picture_url: 'https://cdn.example.com/ig-page.jpg',
                },
              },
            ],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      return new Response(JSON.stringify({data: []}), {status: 200});
    }

    return new Response(JSON.stringify({error: {message: `Unexpected URL: ${urlStr}`}}), {
      status: 500,
    });
  };

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.FRONTEND_URL = 'https://jeenex-live.onrender.com';
    process.env.BACKEND_URL = 'https://jeenex-live-backend.onrender.com';
    process.env.META_APP_ID = TEST_META_APP_ID;
    process.env.META_APP_SECRET = TEST_META_APP_SECRET;
    process.env.META_LOGIN_CONFIG_ID = TEST_CONFIG_ID;
    process.env.TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    delete process.env.INSTAGRAM_APP_ID;
    delete process.env.INSTAGRAM_APP_SECRET;
    delete process.env.INSTAGRAM_OAUTH_REDIRECT_URI;
    resetEnvCacheForTests();

    stateStore = new InMemoryOAuthStateStore();
    connectionStore = new InMemoryInstagramConnectionStore();

    const extraRouter = Router();
    extraRouter.use(
      '/test-platforms',
      createPlatformsRouter({
        stateStore,
        connectionStore,
        fetchFn: mockFetch,
        verifyToken: async (token: string) => {
          if (token === 'valid-user-1') {
            return {uid: 'user-oauth-1', email: 'creator1@jeenex.tech'};
          }
          if (token === 'valid-user-2') {
            return {uid: 'user-oauth-2', email: 'creator2@jeenex.tech'};
          }
          throw new Error('Invalid Firebase ID token');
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
    await closePool();
    delete process.env.META_APP_ID;
    delete process.env.META_APP_SECRET;
    delete process.env.META_LOGIN_CONFIG_ID;
    delete process.env.BACKEND_URL;
    delete process.env.TOKEN_ENCRYPTION_KEY;
    resetEnvCacheForTests();
  });

  it('1. Rejects unauthenticated start/disconnect and fails clearly if META_LOGIN_CONFIG_ID is missing', async () => {
    const startNoAuth = await fetch(`${baseUrl}/api/v1/platforms/instagram/oauth/start`, {
      method: 'POST',
    });
    assert.equal(startNoAuth.status, 401);

    const disconnectNoAuth = await fetch(
      `${baseUrl}/api/v1/platforms/instagram/disconnect`,
      {method: 'POST'}
    );
    assert.equal(disconnectNoAuth.status, 401);

    const deleteNoAuth = await fetch(
      `${baseUrl}/api/v1/platforms/instagram/connection`,
      {method: 'DELETE'}
    );
    assert.equal(deleteNoAuth.status, 401);

    const statusRes = await fetch(`${baseUrl}/api/v1/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as {
      data: {capabilities: {oauthEnabled: boolean}};
    };
    assert.equal(statusBody.data.capabilities.oauthEnabled, true);

    // Temporarily unset META_LOGIN_CONFIG_ID to verify clear 503 error & oauthEnabled=false
    delete process.env.META_LOGIN_CONFIG_ID;
    resetEnvCacheForTests();
    try {
      const statusWithoutConfig = await fetch(`${baseUrl}/api/v1/status`);
      const bodyWithoutConfig = (await statusWithoutConfig.json()) as {
        data: {capabilities: {oauthEnabled: boolean}};
      };
      assert.equal(bodyWithoutConfig.data.capabilities.oauthEnabled, false);

      const startWithoutConfig = await fetch(
        `${baseUrl}/api/v1/test-platforms/instagram/oauth/start`,
        {
          method: 'POST',
          headers: {Authorization: 'Bearer valid-user-1'},
        }
      );
      assert.equal(startWithoutConfig.status, 503);
      const errBody = (await startWithoutConfig.json()) as {error: {code: string}};
      assert.equal(errBody.error.code, 'META_LOGIN_CONFIG_ID_MISSING');
    } finally {
      process.env.META_LOGIN_CONFIG_ID = TEST_CONFIG_ID;
      resetEnvCacheForTests();
    }
  });

  it('2. Generates Facebook Login for Business authorizeUrl with config_id (no standalone IG scopes, signed state)', async () => {
    const startRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/start`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-user-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({origin: 'https://evil-phishing.example.com'}),
      }
    );
    assert.equal(startRes.status, 200);
    const rawText = await startRes.text();
    assert.ok(!rawText.includes(TEST_META_APP_SECRET));
    assert.ok(!rawText.includes(TEST_ENCRYPTION_KEY));

    const payload = JSON.parse(rawText) as {
      success: boolean;
      data: {
        authorizeUrl: string;
        redirectUri: string;
        expiresAt: string;
        scopes: string[];
      };
    };
    assert.equal(payload.success, true);
    assert.equal(payload.data.redirectUri, EXPECTED_REDIRECT_URI);
    assert.deepEqual(payload.data.scopes, [...INSTAGRAM_LOGIN_SCOPES]);
    assert.ok(!Number.isNaN(Date.parse(payload.data.expiresAt)));

    const authUrl = new URL(payload.data.authorizeUrl);
    assert.equal(authUrl.origin, 'https://www.facebook.com');
    assert.equal(authUrl.pathname, '/v25.0/dialog/oauth');
    assert.equal(authUrl.searchParams.get('client_id'), TEST_META_APP_ID);
    assert.equal(authUrl.searchParams.get('config_id'), TEST_CONFIG_ID);
    assert.equal(authUrl.searchParams.get('redirect_uri'), EXPECTED_REDIRECT_URI);
    assert.equal(authUrl.searchParams.get('response_type'), 'code');
    assert.equal(authUrl.searchParams.get('response_mode'), 'query');
    assert.equal(authUrl.searchParams.get('auth_type'), 'rerequest');
    // Permissions must come from saved Meta configuration, not standalone IG scope query param
    assert.equal(authUrl.searchParams.get('scope'), null);
    assert.ok((authUrl.searchParams.get('state') ?? '').split('.').length === 3);
  });

  it('3. Rejects missing, tampered, unknown, and expired OAuth states cleanly', async () => {
    const missingStateJson = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?code=SOME_CODE`,
      {headers: {Accept: 'application/json'}, redirect: 'manual'}
    );
    assert.equal(missingStateJson.status, 400);
    const missingJsonBody = (await missingStateJson.json()) as {
      error: {code: string};
    };
    assert.equal(missingJsonBody.error.code, 'OAUTH_STATE_MISSING');

    const missingStateBrowser = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?code=SOME_CODE`,
      {headers: {Accept: 'text/html'}, redirect: 'manual'}
    );
    assert.equal(missingStateBrowser.status, 302);
    const location = new URL(missingStateBrowser.headers.get('location') ?? '');
    assert.equal(location.origin, 'https://jeenex-live.onrender.com');
    assert.equal(location.searchParams.get('instagram_oauth'), 'error');
    assert.equal(location.searchParams.get('oauth_error_code'), 'OAUTH_STATE_MISSING');

    const startRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/start`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer valid-user-1'},
      }
    );
    const startJson = (await startRes.json()) as {data: {authorizeUrl: string}};
    const state = new URL(startJson.data.authorizeUrl).searchParams.get('state')!;
    const tamperedState = `${state.slice(0, -4)}XXXX`;

    const tamperedRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?code=C1&state=${encodeURIComponent(tamperedState)}`,
      {headers: {Accept: 'application/json'}}
    );
    assert.equal(tamperedRes.status, 401);
    const tamperedBody = (await tamperedRes.json()) as {error: {code: string}};
    assert.equal(tamperedBody.error.code, 'INVALID_OAUTH_STATE');

    const pastNow = Date.now() - 20 * 60 * 1000;
    const oldStart = await startInstagramOAuthFlow(
      {userId: 'user-oauth-1'},
      {stateStore, nowMs: pastNow}
    );
    const expiredResult = await handleInstagramOAuthCallback(
      {code: 'C_OLD', state: oldStart.state},
      {stateStore, connectionStore, fetchFn: mockFetch, nowMs: Date.now()}
    );
    assert.equal(expiredResult.ok, false);
    if (!expiredResult.ok) {
      assert.equal(expiredResult.httpStatus, 401);
      assert.equal(expiredResult.errorCode, 'OAUTH_STATE_EXPIRED');
    }
  });

  it('4. Rejects missing authorization code after valid state consumption', async () => {
    const startRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/start`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer valid-user-1'},
      }
    );
    const startJson = (await startRes.json()) as {data: {authorizeUrl: string}};
    const state = new URL(startJson.data.authorizeUrl).searchParams.get('state')!;

    const missingCodeRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?state=${encodeURIComponent(state)}`,
      {headers: {Accept: 'application/json'}}
    );
    assert.equal(missingCodeRes.status, 400);
    const body = (await missingCodeRes.json()) as {error: {code: string}};
    assert.equal(body.error.code, 'OAUTH_CODE_MISSING');

    const replayRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?code=REPLAY&state=${encodeURIComponent(state)}`,
      {headers: {Accept: 'application/json'}}
    );
    assert.equal(replayRes.status, 401);
  });

  it('5. Handles Meta authorization denial cleanly and consumes state', async () => {
    const startRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/start`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer valid-user-1'},
      }
    );
    const startJson = (await startRes.json()) as {data: {authorizeUrl: string}};
    const state = new URL(startJson.data.authorizeUrl).searchParams.get('state')!;

    const deniedRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?error=access_denied&error_reason=user_denied&error_description=Permissions+error&state=${encodeURIComponent(state)}`,
      {headers: {Accept: 'text/html'}, redirect: 'manual'}
    );
    assert.equal(deniedRes.status, 302);
    const location = new URL(deniedRes.headers.get('location') ?? '');
    assert.equal(location.searchParams.get('instagram_oauth'), 'error');
    assert.equal(location.searchParams.get('oauth_error_code'), 'OAUTH_ACCESS_DENIED');
    assert.equal(location.searchParams.get('oauth_error'), 'Permissions error');

    const replayRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?code=AFTER_DENIAL&state=${encodeURIComponent(state)}`,
      {headers: {Accept: 'application/json'}}
    );
    assert.equal(replayRes.status, 401);
  });

  it('6. Handles Graph token exchange failure, empty assigned IG accounts, and discovery error without saving connection', async () => {
    for (const scenario of [
      {
        mode: 'token_error',
        expectedStatus: 502,
        expectedCode: 'INSTAGRAM_TOKEN_EXCHANGE_FAILED',
      },
      {
        mode: 'empty_assigned_accounts',
        expectedStatus: 400,
        expectedCode: 'INSTAGRAM_NO_ACCOUNT_ASSIGNED',
      },
      {
        mode: 'discovery_error',
        expectedStatus: 502,
        expectedCode: 'INSTAGRAM_ACCOUNT_DISCOVERY_FAILED',
      },
    ] as const) {
      nextFetchScenario = scenario.mode;
      const startRes = await fetch(
        `${baseUrl}/api/v1/test-platforms/instagram/oauth/start`,
        {
          method: 'POST',
          headers: {Authorization: 'Bearer valid-user-2'},
        }
      );
      const startJson = (await startRes.json()) as {data: {authorizeUrl: string}};
      const state = new URL(startJson.data.authorizeUrl).searchParams.get('state')!;

      const cbRes = await fetch(
        `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?code=CODE_${scenario.mode}&state=${encodeURIComponent(state)}`,
        {headers: {Accept: 'application/json'}}
      );
      assert.equal(cbRes.status, scenario.expectedStatus);
      const errBody = (await cbRes.json()) as {error: {code: string}};
      assert.equal(errBody.error.code, scenario.expectedCode);
      assert.equal(connectionStore.connections.has('user-oauth-2_instagram'), false);
    }
  });

  it('7. Exchanges code via graph.facebook.com, discovers assigned IG Business account, encrypts token with AAD, and publishes on graph.facebook.com', async () => {
    nextFetchScenario = 'success_assigned';
    capturedTokenExchangeUrl = '';
    capturedGraphCalls = [];

    const startRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/start`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-user-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({origin: 'https://jeenex-live.onrender.com'}),
      }
    );
    const startJson = (await startRes.json()) as {
      data: {authorizeUrl: string; redirectUri: string};
    };
    const authorizeParams = new URL(startJson.data.authorizeUrl).searchParams;
    const state = authorizeParams.get('state')!;

    const cbRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback/?code=UNIFIED_CODE_123%23_&state=${encodeURIComponent(state)}`,
      {headers: {Accept: 'text/html'}, redirect: 'manual'}
    );
    assert.equal(cbRes.status, 302);
    const redirectLoc = cbRes.headers.get('location') ?? '';
    assert.ok(!redirectLoc.includes('EAA_UNIFIED_SUAT_TOKEN'));
    assert.ok(!redirectLoc.includes(TEST_META_APP_SECRET));
    assert.ok(!redirectLoc.includes('UNIFIED_CODE_123'));

    const redirectUrl = new URL(redirectLoc);
    assert.equal(redirectUrl.origin, 'https://jeenex-live.onrender.com');
    assert.equal(redirectUrl.searchParams.get('instagram_oauth'), 'connected');
    assert.equal(redirectUrl.searchParams.get('ig_handle'), '@jeenex_business');

    // Exact redirect_uri and cleaned code sent to graph.facebook.com/v25.0/oauth/access_token
    const tokenParsed = new URL(capturedTokenExchangeUrl);
    assert.equal(tokenParsed.searchParams.get('redirect_uri'), startJson.data.redirectUri);
    assert.equal(tokenParsed.searchParams.get('code'), 'UNIFIED_CODE_123');

    // Discovered via assigned_instagram_accounts (never assumed /me returns IG account)
    assert.ok(
      capturedGraphCalls.some((u) =>
        u.startsWith('https://graph.facebook.com/v25.0/me/assigned_instagram_accounts')
      )
    );
    assert.ok(!capturedGraphCalls.some((u) => u.endsWith('/v25.0/me')));

    // Single-use state replay rejected
    const replayRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?code=UNIFIED_CODE_123&state=${encodeURIComponent(state)}`,
      {headers: {Accept: 'application/json'}}
    );
    assert.equal(replayRes.status, 401);

    // Encrypted storage check (AES-256-GCM bound to userId:instagram, apiHost = 'facebook')
    const storedDoc = connectionStore.connections.get('user-oauth-1_instagram') as Record<
      string,
      unknown
    >;
    assert.ok(storedDoc);
    assert.equal(storedDoc.connectionStatus, 'connected');
    assert.equal(storedDoc.accountId, '1784140000001');
    assert.equal(storedDoc.accountName, '@jeenex_business');
    assert.equal(storedDoc.apiHost, 'facebook');
    assert.equal(storedDoc.oauthProvider, 'instagram_unified_login');
    assert.deepEqual(storedDoc.grantedScopes, [
      'instagram_basic',
      'instagram_content_publish',
    ]);

    const encrypted = storedDoc.encryptedAccessToken as string;
    assert.ok(encrypted.startsWith('v1:'));
    assert.ok(!encrypted.includes('EAA_UNIFIED_SUAT_TOKEN'));
    assert.equal(
      decryptToken(encrypted, {aad: 'user-oauth-1:instagram'}),
      'EAA_UNIFIED_SUAT_TOKEN_SECRET_VALUE'
    );
    assert.throws(() => decryptToken(encrypted, {aad: 'user-oauth-2:instagram'}));

    // Audit log must never leak tokens or secrets
    const auditSerialized = JSON.stringify(connectionStore.audits);
    assert.ok(!auditSerialized.includes('EAA_UNIFIED_SUAT_TOKEN'));
    assert.ok(!auditSerialized.includes(TEST_META_APP_SECRET));

    // Connections API returns clean summary without encrypted token
    const connsRes = await fetch(`${baseUrl}/api/v1/test-platforms/connections`, {
      headers: {Authorization: 'Bearer valid-user-1'},
    });
    assert.equal(connsRes.status, 200);
    const connsRaw = await connsRes.text();
    assert.ok(!connsRaw.includes('EAA_UNIFIED_SUAT_TOKEN'));
    assert.ok(!connsRaw.includes('encryptedAccessToken'));
    const connsBody = JSON.parse(connsRaw) as {
      data: {
        connections: Array<{
          platform: string;
          accountId: string | null;
          accountName: string | null;
          connectionStatus: string;
          apiConfigured: boolean;
        }>;
      };
    };
    const igConn = connsBody.data.connections.find((c) => c.platform === 'instagram');
    assert.ok(igConn);
    assert.equal(igConn.connectionStatus, 'connected');
    assert.equal(igConn.accountName, '@jeenex_business');
    assert.equal(igConn.accountId, '1784140000001');
    assert.equal(igConn.apiConfigured, true);

    // Downstream publishToInstagram uses graph.facebook.com/v25.0 with decrypted token
    const igPublishUrls: string[] = [];
    const publishOutcome = await publishToInstagram(
      {
        userId: 'user-oauth-1',
        sourceType: 'short',
        videoFileReference: {
          fileName: 'reel.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 2_000_000,
          durationSeconds: 20,
          aspectRatio: '9:16',
          temporaryMediaUrl: 'https://cdn.example.com/reel.mp4',
        },
        content: {
          enabled: true,
          caption: 'Published via Instagram Unified Login',
          hashtags: ['#jeenex'],
          shareToFeed: true,
        },
      },
      {
        pollIntervalMs: 0,
        loadConnection: async () => ({
          accountId: storedDoc.accountId as string,
          accountName: storedDoc.accountName as string,
          connectionStatus: storedDoc.connectionStatus as string,
          encryptedAccessToken: storedDoc.encryptedAccessToken as string,
          tokenExpiry: storedDoc.tokenExpiry as string | null,
          grantedScopes: storedDoc.grantedScopes as string[],
          apiHost: storedDoc.apiHost as 'facebook' | 'instagram',
        }),
        fetchFn: async (url) => {
          const u = String(url);
          igPublishUrls.push(u);
          if (u.endsWith('/media')) {
            return new Response(JSON.stringify({id: 'CONT_900'}), {status: 200});
          }
          if (u.includes('/CONT_900')) {
            return new Response(JSON.stringify({status_code: 'FINISHED'}), {status: 200});
          }
          if (u.endsWith('/media_publish')) {
            return new Response(JSON.stringify({id: 'MEDIA_900'}), {status: 200});
          }
          return new Response(
            JSON.stringify({id: 'MEDIA_900', permalink: 'https://www.instagram.com/reel/ABC/'}),
            {status: 200}
          );
        },
      }
    );
    assert.equal(publishOutcome.status, 'published');
    assert.equal(publishOutcome.postId, 'MEDIA_900');
    assert.ok(
      igPublishUrls.every((u) => u.startsWith('https://graph.facebook.com/v25.0/'))
    );
    assert.ok(
      igPublishUrls[0]?.startsWith('https://graph.facebook.com/v25.0/1784140000001/media')
    );
  });

  it('8. Supports Page-linked IG discovery fallback when pages_show_list granted and cleanly disconnects Instagram', async () => {
    nextFetchScenario = 'success_page_fallback';
    const startRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/start`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer valid-user-2'},
      }
    );
    const startJson = (await startRes.json()) as {data: {authorizeUrl: string}};
    const state = new URL(startJson.data.authorizeUrl).searchParams.get('state')!;

    const cbJsonRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?code=PAGE_FALLBACK_CODE&state=${encodeURIComponent(state)}`,
      {headers: {Accept: 'application/json'}}
    );
    assert.equal(cbJsonRes.status, 200);
    const cbRaw = await cbJsonRes.text();
    assert.ok(!cbRaw.includes('EAA_UNIFIED_SUAT_TOKEN'));
    const cbJson = JSON.parse(cbRaw) as {
      success: boolean;
      data: {
        connected: boolean;
        connection: {accountId: string; accountName: string; apiHost: string};
      };
    };
    assert.equal(cbJson.success, true);
    assert.equal(cbJson.data.connected, true);
    assert.equal(cbJson.data.connection.accountId, '1784140000002');
    assert.equal(cbJson.data.connection.accountName, '@jeenex_page_ig');
    assert.equal(cbJson.data.connection.apiHost, 'facebook');

    // Disconnect via POST /instagram/disconnect
    const discRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/disconnect`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer valid-user-2'},
      }
    );
    assert.equal(discRes.status, 200);
    const discBody = (await discRes.json()) as {
      success: boolean;
      data: {
        disconnected: boolean;
        connection: {connectionStatus: string; accountName: string | null};
      };
    };
    assert.equal(discBody.success, true);
    assert.equal(discBody.data.disconnected, true);
    assert.equal(discBody.data.connection.connectionStatus, 'disconnected');
    assert.equal(discBody.data.connection.accountName, null);

    const storedAfterDisconnect = connectionStore.connections.get(
      'user-oauth-2_instagram'
    ) as Record<string, unknown>;
    assert.equal(storedAfterDisconnect.connectionStatus, 'disconnected');
    assert.equal(storedAfterDisconnect.encryptedAccessToken, null);

    // Also verify DELETE /instagram/connection works cleanly for user-1
    const delRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/connection`,
      {
        method: 'DELETE',
        headers: {Authorization: 'Bearer valid-user-1'},
      }
    );
    assert.equal(delRes.status, 200);
    const stored1AfterDel = connectionStore.connections.get(
      'user-oauth-1_instagram'
    ) as Record<string, unknown>;
    assert.equal(stored1AfterDel.connectionStatus, 'disconnected');
    assert.equal(stored1AfterDel.encryptedAccessToken, null);
  });

  it('9. Reports Meta OAuth status diagnostics and classifies Meta App Not Active errors clearly', async () => {
    const statusRes = await fetch(`${baseUrl}/api/v1/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as {
      data: {
        capabilities: {
          metaAppConfigured: boolean;
          metaGraphVersion: string;
          metaLoginConfigIdEnabled: boolean;
          instagramOAuthEnabled: boolean;
          instagramRedirectUri: string | null;
        };
      };
    };
    assert.equal(statusBody.data.capabilities.metaAppConfigured, true);
    assert.equal(statusBody.data.capabilities.metaGraphVersion, 'v25.0');
    assert.equal(statusBody.data.capabilities.metaLoginConfigIdEnabled, true);
    assert.equal(statusBody.data.capabilities.instagramOAuthEnabled, true);
    assert.equal(
      statusBody.data.capabilities.instagramRedirectUri,
      EXPECTED_REDIRECT_URI
    );

    const startRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/start`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer valid-user-1'},
      }
    );
    const startJson = (await startRes.json()) as {data: {authorizeUrl: string}};
    const authUrl = new URL(startJson.data.authorizeUrl);
    assert.equal(
      authUrl.searchParams.get('override_default_response_type'),
      'true'
    );
    const state = authUrl.searchParams.get('state')!;

    const appNotActiveRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?error_code=1349048&error_message=${encodeURIComponent(
        'App Not Active: This app is not accessible right now'
      )}&state=${encodeURIComponent(state)}`,
      {headers: {Accept: 'text/html'}, redirect: 'manual'}
    );
    assert.equal(appNotActiveRes.status, 302);
    const redirectLocation = new URL(
      appNotActiveRes.headers.get('location') ?? ''
    );
    assert.equal(redirectLocation.searchParams.get('instagram_oauth'), 'error');
    assert.equal(
      redirectLocation.searchParams.get('oauth_error_code'),
      'META_APP_NOT_ACTIVE'
    );
    assert.match(
      redirectLocation.searchParams.get('oauth_error') ?? '',
      /Live Mode|App Not Active/i
    );
  });

  it('10. Serves fragment-recovery bridge on empty browser callback and supports POST form_post callbacks', async () => {
    const emptyBrowserRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback`,
      {headers: {Accept: 'text/html'}, redirect: 'manual'}
    );
    assert.equal(emptyBrowserRes.status, 200);
    const cspHeader = emptyBrowserRes.headers.get('content-security-policy') ?? '';
    assert.match(cspHeader, /script-src 'nonce-[A-Za-z0-9+/=]+'/);
    const html = await emptyBrowserRes.text();
    assert.match(html, /window\.location\.hash/);
    assert.match(html, /_ig_hash_checked/);

    const afterHashCheckEmptyRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?_ig_hash_checked=1`,
      {headers: {Accept: 'text/html'}, redirect: 'manual'}
    );
    assert.equal(afterHashCheckEmptyRes.status, 302);
    const missingRedirect = new URL(afterHashCheckEmptyRes.headers.get('location') ?? '');
    assert.equal(missingRedirect.searchParams.get('instagram_oauth'), 'error');
    assert.equal(missingRedirect.searchParams.get('oauth_error_code'), 'OAUTH_STATE_MISSING');

    nextFetchScenario = 'success_assigned';
    const startRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/start`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer valid-user-2'},
      }
    );
    const startJson = (await startRes.json()) as {data: {authorizeUrl: string}};
    const state = new URL(startJson.data.authorizeUrl).searchParams.get('state')!;

    const formBody = new URLSearchParams({
      code: 'FORM_POST_CODE_456',
      state,
    });
    const postCbRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: formBody.toString(),
      }
    );
    assert.equal(postCbRes.status, 200);
    const postCbJson = (await postCbRes.json()) as {
      success: boolean;
      data: {connected: boolean; connection: {accountName: string}};
    };
    assert.equal(postCbJson.success, true);
    assert.equal(postCbJson.data.connected, true);
    assert.equal(postCbJson.data.connection.accountName, '@jeenex_business');
  });

  it('11. Normalizes origin-only INSTAGRAM_OAUTH_REDIRECT_URI and surfaces exact redirect_uri on Meta URL Blocked errors', async () => {
    const prevRedirectOverride = process.env.INSTAGRAM_OAUTH_REDIRECT_URI;
    try {
      process.env.INSTAGRAM_OAUTH_REDIRECT_URI =
        'https://jeenex-live-backend.onrender.com/?ignored=1#frag';
      resetEnvCacheForTests();
      assert.equal(resolveInstagramRedirectUri(), EXPECTED_REDIRECT_URI);

      process.env.INSTAGRAM_OAUTH_REDIRECT_URI = `${EXPECTED_REDIRECT_URI}/`;
      resetEnvCacheForTests();
      assert.equal(resolveInstagramRedirectUri(), EXPECTED_REDIRECT_URI);
    } finally {
      if (prevRedirectOverride === undefined) {
        delete process.env.INSTAGRAM_OAUTH_REDIRECT_URI;
      } else {
        process.env.INSTAGRAM_OAUTH_REDIRECT_URI = prevRedirectOverride;
      }
      resetEnvCacheForTests();
    }

    const startRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/start`,
      {
        method: 'POST',
        headers: {Authorization: 'Bearer valid-user-1'},
      }
    );
    const startJson = (await startRes.json()) as {data: {authorizeUrl: string}};
    const state = new URL(startJson.data.authorizeUrl).searchParams.get('state')!;

    const blockedMsg =
      "URL Blocked: This redirect failed because the redirect URI is not whitelisted in the app's Client OAuth Settings. Make sure Client and Web OAuth Login are on and add all your app domains as Valid OAuth Redirect URIs.";

    const blockedRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/instagram/oauth/callback?error_code=1349168&error_message=${encodeURIComponent(
        blockedMsg
      )}&state=${encodeURIComponent(state)}`,
      {headers: {Accept: 'text/html'}, redirect: 'manual'}
    );
    assert.equal(blockedRes.status, 302);
    const redirectLocation = new URL(blockedRes.headers.get('location') ?? '');
    assert.equal(redirectLocation.searchParams.get('instagram_oauth'), 'error');
    assert.equal(
      redirectLocation.searchParams.get('oauth_error_code'),
      'OAUTH_AUTHORIZATION_ERROR'
    );
    const errText = redirectLocation.searchParams.get('oauth_error') ?? '';
    assert.match(errText, /URL Blocked/i);
    assert.ok(errText.includes(EXPECTED_REDIRECT_URI));
    assert.match(errText, /Valid OAuth Redirect URIs/i);
  });
});


