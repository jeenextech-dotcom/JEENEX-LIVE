import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {Readable} from 'node:stream';
import {after, before, describe, it} from 'node:test';
import {Router} from 'express';
import {createApp} from '../src/app.js';
import {resetEnvCacheForTests} from '../src/config/env.js';
import {closePool} from '../src/db/pool.js';
import {createPlatformsRouter} from '../src/routes/v1/platforms.js';
import {createPublishRouter} from '../src/routes/v1/publish.js';
import {decryptToken, encryptToken} from '../src/security/tokenEncryption.js';
import {
  evaluateFacebookPageCapabilities,
  FACEBOOK_DISCOVERY_SCOPES,
  FACEBOOK_OAUTH_CALLBACK_PATH,
  FACEBOOK_OAUTH_SCOPES,
  FACEBOOK_PUBLISHING_SCOPES,
  handleFacebookOAuthCallback,
  InMemoryFacebookConnectionStore,
  selectFacebookPage,
  startFacebookOAuthFlow,
  verifyAndRefreshFacebookPermissions,
} from '../src/services/platforms/facebookOAuthService.js';
import {
  initiateFacebookUploadSession,
  publishToFacebook,
  streamFacebookReelBinary,
  transferFacebookVideoChunk,
  uploadFacebookThumbnailToVideo,
  verifyAndCompleteFacebookUpload,
} from '../src/services/platforms/facebookPublishingService.js';
import {checkFacebookLiveEligibility} from '../src/services/live/facebookLiveService.js';
import {InMemoryOAuthStateStore} from '../src/services/platforms/instagramOAuthService.js';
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

describe('Facebook Complete OAuth, Multi-Page Selection, Page Video & Reels Upload, and Error Handling', () => {
  const TEST_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  const TEST_META_APP_ID = '987654321012345';
  const TEST_META_APP_SECRET = 'meta_app_super_secret_value_for_tests';
  const EXPECTED_REDIRECT_URI = `https://jeenex-live-backend.onrender.com${FACEBOOK_OAUTH_CALLBACK_PATH}`;
  const PAGE_ONE_ID = '102938475610';
  const PAGE_TWO_ID = '203948576120';

  let baseUrl = '';
  let closeServer: () => Promise<void>;
  let stateStore: InMemoryOAuthStateStore;
  let facebookConnectionStore: InMemoryFacebookConnectionStore;
  let publishingStore: InMemoryPublishingStore;

  let oauthScenario:
    | 'success_two_pages'
    | 'declined_permission'
    | 'declined_live_only'
    | 'discovery_minimal'
    | 'discovery_minimal_403'
    | 'empty_permissions'
    | 'no_pages'
    | 'granular_zero_targets'
    | 'selected_page_inaccessible_no_biz'
    | 'listed_page_missing_token'
    | 'profile_only_missing_pages_show_list'
    | 'paginated_accounts'
    | 'granular_target_ids_fallback'
    | 'business_owned_pages_fallback'
    | 'business_granular_id_only_fallback'
    | 'token_error' = 'success_two_pages';

  let uploadErrorScenario:
    | 'none'
    | 'expired_190'
    | 'permission_200' = 'none';

  let revokeCalled = false;
  let capturedChunkPageId = '';
  let capturedChunkSessionId = '';
  let capturedChunkStartOffset = '';
  let capturedChunkBytes = 0;
  let capturedReelRuploadUrl = '';
  let capturedReelAuthHeader = '';
  let capturedReelFileSize = '';
  let capturedReelBytes = 0;
  let capturedThumbBytes = 0;
  let capturedVideoFinishBody: URLSearchParams | null = null;
  let capturedReelFinishBody: URLSearchParams | null = null;

  const mockFetch: typeof fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input.toString();

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/oauth/access_token')) {
      const parsed = new URL(urlStr);
      if (parsed.searchParams.get('grant_type') === 'fb_exchange_token') {
        return new Response(
          JSON.stringify({
            access_token: 'fb_long_lived_user_token_secret',
            token_type: 'bearer',
            expires_in: 5184000,
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (oauthScenario === 'token_error') {
        return new Response(
          JSON.stringify({
            error: {message: 'Invalid verification code format.', code: 100},
          }),
          {status: 400, headers: {'Content-Type': 'application/json'}}
        );
      }

      assert.equal(parsed.searchParams.get('client_id'), TEST_META_APP_ID);
      assert.equal(parsed.searchParams.get('client_secret'), TEST_META_APP_SECRET);

      return new Response(
        JSON.stringify({
          access_token: 'fb_short_lived_user_token',
          token_type: 'bearer',
          expires_in: 3600,
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (urlStr === 'https://graph.facebook.com/v25.0/me/permissions') {
      if ((init?.method ?? 'GET').toUpperCase() === 'DELETE') {
        revokeCalled = true;
        return new Response(JSON.stringify({success: true}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }

      if (oauthScenario === 'declined_permission') {
        return new Response(
          JSON.stringify({
            data: [
              {permission: 'pages_show_list', status: 'declined'},
              {permission: 'pages_manage_posts', status: 'granted'},
            ],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (oauthScenario === 'declined_live_only') {
        return new Response(
          JSON.stringify({
            data: [
              {permission: 'pages_show_list', status: 'granted'},
              {permission: 'pages_read_engagement', status: 'granted'},
              {permission: 'pages_manage_posts', status: 'granted'},
              {permission: 'publish_video', status: 'declined'},
            ],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (
        oauthScenario === 'discovery_minimal' ||
        oauthScenario === 'discovery_minimal_403' ||
        oauthScenario === 'granular_zero_targets' ||
        oauthScenario === 'selected_page_inaccessible_no_biz' ||
        oauthScenario === 'listed_page_missing_token'
      ) {
        return new Response(
          JSON.stringify({
            data: [{permission: 'pages_show_list', status: 'granted'}],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (oauthScenario === 'profile_only_missing_pages_show_list') {
        return new Response(
          JSON.stringify({
            data: [{permission: 'public_profile', status: 'granted'}],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (
        oauthScenario === 'business_owned_pages_fallback' ||
        oauthScenario === 'business_granular_id_only_fallback'
      ) {
        return new Response(
          JSON.stringify({
            data: [
              {permission: 'pages_show_list', status: 'granted'},
              {permission: 'business_management', status: 'granted'},
            ],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (oauthScenario === 'empty_permissions') {
        return new Response(JSON.stringify({error: {message: 'Unavailable'}}), {
          status: 500,
          headers: {'Content-Type': 'application/json'},
        });
      }

      return new Response(
        JSON.stringify({
          data: FACEBOOK_OAUTH_SCOPES.map((perm) => ({
            permission: perm,
            status: 'granted',
          })),
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/debug_token')) {
      if (oauthScenario === 'profile_only_missing_pages_show_list') {
        return new Response(
          JSON.stringify({
            data: {
              app_id: TEST_META_APP_ID,
              type: 'USER',
              is_valid: true,
              scopes: ['public_profile'],
              granular_scopes: [],
            },
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      if (oauthScenario === 'granular_target_ids_fallback') {
        return new Response(
          JSON.stringify({
            data: {
              app_id: TEST_META_APP_ID,
              type: 'USER',
              is_valid: true,
              scopes: ['public_profile', 'pages_show_list'],
              granular_scopes: [
                {scope: 'pages_show_list', target_ids: ['304050607080']},
              ],
            },
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      if (oauthScenario === 'selected_page_inaccessible_no_biz') {
        return new Response(
          JSON.stringify({
            data: {
              app_id: TEST_META_APP_ID,
              type: 'USER',
              is_valid: true,
              scopes: ['public_profile', 'pages_show_list', 'pages_manage_posts'],
              granular_scopes: [
                {scope: 'pages_show_list', target_ids: ['909080807070']},
                {scope: 'pages_manage_posts', target_ids: ['909080807070']},
              ],
            },
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      if (oauthScenario === 'business_granular_id_only_fallback') {
        return new Response(
          JSON.stringify({
            data: {
              app_id: TEST_META_APP_ID,
              type: 'USER',
              is_valid: true,
              scopes: ['public_profile', 'pages_show_list', 'business_management'],
              granular_scopes: [
                {scope: 'pages_show_list', target_ids: []},
                {scope: 'business_management', target_ids: ['biz_granular_77']},
              ],
            },
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      if (oauthScenario === 'granular_zero_targets') {
        return new Response(
          JSON.stringify({
            data: {
              app_id: TEST_META_APP_ID,
              type: 'USER',
              is_valid: true,
              scopes: ['public_profile', 'pages_show_list'],
              granular_scopes: [{scope: 'pages_show_list', target_ids: []}],
            },
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      if (oauthScenario === 'no_pages') {
        return new Response(
          JSON.stringify({
            data: {
              app_id: TEST_META_APP_ID,
              type: 'USER',
              is_valid: true,
              scopes: ['public_profile', 'pages_show_list'],
              granular_scopes: [],
            },
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            app_id: TEST_META_APP_ID,
            type: 'USER',
            is_valid: true,
            scopes: ['public_profile', ...FACEBOOK_OAUTH_SCOPES],
            granular_scopes: [],
          },
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/me/accounts')) {
      const parsedAccounts = new URL(urlStr);
      if (
        oauthScenario === 'no_pages' ||
        oauthScenario === 'granular_zero_targets' ||
        oauthScenario === 'selected_page_inaccessible_no_biz' ||
        oauthScenario === 'granular_target_ids_fallback' ||
        oauthScenario === 'business_owned_pages_fallback' ||
        oauthScenario === 'business_granular_id_only_fallback'
      ) {
        return new Response(JSON.stringify({data: []}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }

      if (oauthScenario === 'listed_page_missing_token') {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: '5151515151',
                name: 'vajan.fit',
                tasks: ['ANALYZE'],
              },
            ],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (oauthScenario === 'paginated_accounts') {
        assert.equal(parsedAccounts.searchParams.get('access_token'), null);
        const afterCursor = parsedAccounts.searchParams.get('after');
        if (!afterCursor) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: PAGE_ONE_ID,
                  name: 'Paginated Page One',
                  access_token: 'fb_paginated_token_1',
                },
              ],
              paging: {
                next: 'https://graph.facebook.com/v25.0/me/accounts?fields=id,name,access_token,picture%7Burl%7D,link,tasks&limit=100&after=cursor_page_2&access_token=should_be_stripped',
              },
            }),
            {status: 200, headers: {'Content-Type': 'application/json'}}
          );
        }
        assert.equal(afterCursor, 'cursor_page_2');
        return new Response(
          JSON.stringify({
            data: [
              {
                id: PAGE_TWO_ID,
                name: 'Paginated Page Two',
                access_token: 'fb_paginated_token_2',
              },
            ],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (
        (oauthScenario === 'discovery_minimal' ||
          oauthScenario === 'discovery_minimal_403') &&
        urlStr.includes('picture%7Burl%7D')
      ) {
        const errStatus = oauthScenario === 'discovery_minimal_403' ? 403 : 400;
        return new Response(
          JSON.stringify({
            error: {
              message: '(#10) Field requires pages_read_engagement.',
              code: 10,
            },
          }),
          {status: errStatus, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (
        oauthScenario === 'discovery_minimal' ||
        oauthScenario === 'discovery_minimal_403'
      ) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: PAGE_ONE_ID,
                name: 'JEENEX Discovery Page',
                access_token: 'fb_page_disc_secret_token',
              },
            ],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      return new Response(
        JSON.stringify({
          data: [
            {
              id: PAGE_ONE_ID,
              name: 'JEENEX Creator Page',
              access_token: 'fb_page_one_secret_token',
              link: 'https://www.facebook.com/jeenexcreator',
              picture: {data: {url: 'https://graph.facebook.com/page1/pic.jpg'}},
              tasks: ['MANAGE', 'CREATE_CONTENT'],
            },
            {
              id: PAGE_TWO_ID,
              name: 'JEENEX Gaming Live',
              access_token: 'fb_page_two_secret_token',
              link: 'https://www.facebook.com/jeenexgaming',
              picture: {data: {url: 'https://graph.facebook.com/page2/pic.jpg'}},
              tasks: ['CREATE_CONTENT'],
            },
          ],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/304050607080')) {
      return new Response(
        JSON.stringify({
          id: '304050607080',
          name: 'JEENEX Granular Business Page',
          access_token: 'fb_granular_page_secret_token',
          tasks: ['MANAGE', 'CREATE_CONTENT'],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/909080807070')) {
      return new Response(
        JSON.stringify({
          error: {
            message: '(#200) Missing permission business_management for Page asset',
            code: 200,
          },
        }),
        {status: 403, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/5151515151')) {
      return new Response(
        JSON.stringify({
          id: '5151515151',
          name: 'vajan.fit',
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/me/businesses')) {
      if (oauthScenario === 'business_granular_id_only_fallback') {
        return new Response(JSON.stringify({data: []}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }
      return new Response(
        JSON.stringify({
          data: [{id: 'biz_9001', name: 'JEENEX Media Portfolio'}],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/biz_9001/owned_pages')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '405060708090',
              name: 'JEENEX Portfolio Owned Page',
              access_token: 'fb_portfolio_owned_secret_token',
              tasks: ['MANAGE'],
            },
          ],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/biz_granular_77/owned_pages')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '607080901010',
              name: 'vajan.fit',
              access_token: 'fb_vajan_fit_secret_token',
              tasks: ['MANAGE', 'CREATE_CONTENT'],
            },
          ],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (
      urlStr.startsWith('https://graph.facebook.com/v25.0/biz_9001/client_pages') ||
      urlStr.startsWith('https://graph.facebook.com/v25.0/biz_granular_77/client_pages') ||
      urlStr.startsWith('https://graph.facebook.com/v25.0/me/assigned_pages')
    ) {
      return new Response(JSON.stringify({data: []}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }

    // Meta Graph Video upload phases (start, transfer, finish)
    if (
      urlStr.startsWith('https://graph-video.facebook.com/v25.0/') &&
      urlStr.endsWith('/videos')
    ) {
      if (uploadErrorScenario === 'expired_190') {
        return new Response(
          JSON.stringify({
            error: {
              message: 'Error validating access token: Session has expired.',
              type: 'OAuthException',
              code: 190,
            },
          }),
          {status: 400, headers: {'Content-Type': 'application/json'}}
        );
      }
      if (uploadErrorScenario === 'permission_200') {
        return new Response(
          JSON.stringify({
            error: {
              message: '(#200) Permissions error: publish_video required via App Review.',
              type: 'OAuthException',
              code: 200,
            },
          }),
          {status: 403, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (init?.body instanceof FormData) {
        capturedChunkPageId = urlStr.split('/')[4] ?? '';
        capturedChunkSessionId = String(init.body.get('upload_session_id') ?? '');
        capturedChunkStartOffset = String(init.body.get('start_offset') ?? '');
        const chunkBlob = init.body.get('video_file_chunk') as Blob | null;
        capturedChunkBytes = chunkBlob ? chunkBlob.size : 0;
        return new Response(
          JSON.stringify({
            start_offset: String(Number(capturedChunkStartOffset) + capturedChunkBytes),
            end_offset: String(Number(capturedChunkStartOffset) + capturedChunkBytes),
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      const params = new URLSearchParams(String(init?.body ?? ''));
      const phase = params.get('upload_phase');
      if (phase === 'start') {
        return new Response(
          JSON.stringify({
            upload_session_id: 'fb_session_998877',
            video_id: '554433221100',
            start_offset: '0',
            end_offset: params.get('file_size'),
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (phase === 'finish') {
        capturedVideoFinishBody = params;
        return new Response(JSON.stringify({success: true}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }
    }

    // Meta Reels start & finish
    if (
      urlStr.startsWith('https://graph.facebook.com/v25.0/') &&
      urlStr.endsWith('/video_reels')
    ) {
      const params = new URLSearchParams(String(init?.body ?? ''));
      const phase = params.get('upload_phase');
      if (phase === 'start') {
        return new Response(
          JSON.stringify({
            video_id: '778899665544',
            upload_url: 'https://rupload.facebook.com/video-upload/v25.0/778899665544',
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      if (phase === 'finish') {
        capturedReelFinishBody = params;
        return new Response(JSON.stringify({success: true, post_id: '778899665544'}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }
    }

    // Meta Reels rupload streaming binary
    if (urlStr.startsWith('https://rupload.facebook.com/video-upload/v25.0/')) {
      const headers = new Headers(init?.headers);
      capturedReelRuploadUrl = urlStr;
      capturedReelAuthHeader = headers.get('authorization') ?? '';
      capturedReelFileSize = headers.get('file_size') ?? '';
      if (init?.body && typeof (init.body as ReadableStream).getReader === 'function') {
        const reader = (init.body as ReadableStream<Uint8Array>).getReader();
        let total = 0;
        while (true) {
          const {done, value} = await reader.read();
          if (done) break;
          total += value.byteLength;
        }
        capturedReelBytes = total;
      } else if (init?.body instanceof Uint8Array) {
        capturedReelBytes = init.body.byteLength;
      }
      return new Response(JSON.stringify({success: true}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }

    // Meta video thumbnail upload
    if (
      urlStr.startsWith('https://graph.facebook.com/v25.0/') &&
      urlStr.endsWith('/thumbnails')
    ) {
      assert.ok(init?.body instanceof FormData);
      const source = init.body.get('source') as Blob | null;
      capturedThumbBytes = source ? source.size : 0;
      return new Response(JSON.stringify({id: 'fb_thumb_123', success: true}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }

    // Meta video permalink lookup
    if (urlStr.startsWith('https://graph.facebook.com/v25.0/554433221100?')) {
      return new Response(
        JSON.stringify({
          id: '554433221100',
          permalink_url: '/jeenexgaming/videos/554433221100/',
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    if (urlStr.startsWith('https://graph.facebook.com/v25.0/778899665544?')) {
      return new Response(
        JSON.stringify({
          id: '778899665544',
          permalink_url: 'https://www.facebook.com/reel/778899665544',
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}}
      );
    }

    return new Response(
      JSON.stringify({error: {message: `Unexpected fetch URL in FB test: ${urlStr}`}}),
      {status: 500}
    );
  };

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.FRONTEND_URL = 'https://jeenex-live.onrender.com';
    process.env.BACKEND_URL = 'https://jeenex-live-backend.onrender.com';
    process.env.META_APP_ID = TEST_META_APP_ID;
    process.env.META_APP_SECRET = TEST_META_APP_SECRET;
    process.env.TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    delete process.env.FACEBOOK_OAUTH_REDIRECT_URI;
    delete process.env.FACEBOOK_LOGIN_CONFIG_ID;
    resetEnvCacheForTests();

    stateStore = new InMemoryOAuthStateStore();
    facebookConnectionStore = new InMemoryFacebookConnectionStore();
    publishingStore = new InMemoryPublishingStore();

    const verifyToken = async (token: string) => {
      if (token === 'valid-fb-user-1') {
        return {uid: 'fb-user-1', email: 'creator1@jeenex.tech'};
      }
      if (token === 'valid-fb-user-2') {
        return {uid: 'fb-user-2', email: 'creator2@jeenex.tech'};
      }
      throw new Error('Invalid Firebase ID token');
    };

    const extraRouter = Router();
    extraRouter.use(
      '/test-platforms',
      createPlatformsRouter({
        stateStore,
        facebookConnectionStore,
        fetchFn: mockFetch,
        verifyToken,
      })
    );
    extraRouter.use(
      '/test-publishing',
      createPublishRouter({
        store: publishingStore,
        facebookConnectionStore,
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
    delete process.env.META_APP_ID;
    delete process.env.META_APP_SECRET;
    delete process.env.FACEBOOK_OAUTH_REDIRECT_URI;
    delete process.env.FACEBOOK_LOGIN_CONFIG_ID;
    delete process.env.META_LOGIN_CONFIG_ID;
    delete process.env.BACKEND_URL;
    delete process.env.TOKEN_ENCRYPTION_KEY;
    resetEnvCacheForTests();
  });

  it('1. Rejects unauthenticated Facebook routes and reports 503 when Meta credentials are missing', async () => {
    const startNoAuth = await fetch(`${baseUrl}/api/v1/platforms/facebook/oauth/start`, {
      method: 'POST',
    });
    assert.equal(startNoAuth.status, 401);

    const pagesNoAuth = await fetch(`${baseUrl}/api/v1/platforms/facebook/pages`);
    assert.equal(pagesNoAuth.status, 401);

    const selectNoAuth = await fetch(`${baseUrl}/api/v1/platforms/facebook/pages/select`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({pageId: PAGE_ONE_ID}),
    });
    assert.equal(selectNoAuth.status, 401);

    const discNoAuth = await fetch(`${baseUrl}/api/v1/platforms/facebook/disconnect`, {
      method: 'POST',
    });
    assert.equal(discNoAuth.status, 401);

    const chunkNoAuth = await fetch(
      `${baseUrl}/api/v1/publishing/jobs/job_123/facebook/chunk?uploadSessionId=s1&startOffset=0`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/octet-stream'},
        body: new Uint8Array([1, 2, 3]),
      }
    );
    assert.equal(chunkNoAuth.status, 401);

    const reelNoAuth = await fetch(
      `${baseUrl}/api/v1/publishing/jobs/job_123/facebook/reel-upload?videoId=778899665544`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/octet-stream'},
        body: new Uint8Array([1, 2, 3]),
      }
    );
    assert.equal(reelNoAuth.status, 401);

    const completeNoAuth = await fetch(
      `${baseUrl}/api/v1/publishing/jobs/job_123/facebook/complete`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({videoId: '554433221100'}),
      }
    );
    assert.equal(completeNoAuth.status, 401);

    const savedId = process.env.META_APP_ID;
    delete process.env.META_APP_ID;
    resetEnvCacheForTests();
    try {
      const statusRes = await fetch(`${baseUrl}/api/v1/status`);
      const statusJson = (await statusRes.json()) as {
        data: {capabilities: {facebookOAuthEnabled: boolean}};
      };
      assert.equal(statusJson.data.capabilities.facebookOAuthEnabled, false);

      const startMissing = await fetch(
        `${baseUrl}/api/v1/test-platforms/facebook/oauth/start`,
        {
          method: 'POST',
          headers: {Authorization: 'Bearer valid-fb-user-1'},
        }
      );
      assert.equal(startMissing.status, 503);
      const startMissingJson = (await startMissing.json()) as {error: {code: string}};
      assert.equal(startMissingJson.error.code, 'FACEBOOK_OAUTH_NOT_CONFIGURED');
    } finally {
      process.env.META_APP_ID = savedId;
      resetEnvCacheForTests();
    }
  });

  it('2. Generates Meta Facebook OAuth URL with minimal permissions, CSRF state, and safe return origin', async () => {
    const statusRes = await fetch(`${baseUrl}/api/v1/status`);
    const statusJson = (await statusRes.json()) as {
      data: {capabilities: {facebookOAuthEnabled: boolean}};
    };
    assert.equal(statusJson.data.capabilities.facebookOAuthEnabled, true);

    const startRes = await fetch(`${baseUrl}/api/v1/test-platforms/facebook/oauth/start`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-fb-user-1',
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
    assert.deepEqual(body.data.scopes, [...FACEBOOK_OAUTH_SCOPES]);

    const authUrl = new URL(body.data.authorizeUrl);
    assert.equal(authUrl.origin, 'https://www.facebook.com');
    assert.equal(authUrl.pathname, '/v25.0/dialog/oauth');
    assert.equal(authUrl.searchParams.get('client_id'), TEST_META_APP_ID);
    assert.equal(authUrl.searchParams.get('redirect_uri'), EXPECTED_REDIRECT_URI);
    assert.equal(authUrl.searchParams.get('response_type'), 'code');
    assert.deepEqual(
      authUrl.searchParams.get('scope')?.split(','),
      [...FACEBOOK_OAUTH_SCOPES]
    );
    assert.equal((authUrl.searchParams.get('state') ?? '').split('.').length, 3);
  });

  it('3. Validates CSRF tampering/replay, declined permissions, zero pages, encrypts Page tokens, switches active Page, and prevents token leaks', async () => {
    // Tampered state fails
    const tampered = await handleFacebookOAuthCallback(
      {code: 'fb_code', state: 'bad.1700000000000.invalidsig'},
      {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(tampered.ok, false);
    if (!tampered.ok) {
      assert.equal(tampered.errorCode, 'INVALID_OAUTH_STATE');
    }

    // Declined permissions fail cleanly
    oauthScenario = 'declined_permission';
    const decFlow = await startFacebookOAuthFlow({userId: 'fb-user-1'}, {stateStore});
    const decRes = await handleFacebookOAuthCallback(
      {code: 'fb_code_dec', state: decFlow.state},
      {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(decRes.ok, false);
    if (!decRes.ok) {
      assert.equal(decRes.errorCode, 'FACEBOOK_PERMISSIONS_DECLINED');
    }

    // Zero managed pages fails cleanly
    oauthScenario = 'no_pages';
    const noPagesFlow = await startFacebookOAuthFlow({userId: 'fb-user-1'}, {stateStore});
    const noPagesRes = await handleFacebookOAuthCallback(
      {code: 'fb_code_none', state: noPagesFlow.state},
      {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(noPagesRes.ok, false);
    if (!noPagesRes.ok) {
      assert.equal(noPagesRes.errorCode, 'FACEBOOK_NO_PAGES_FOUND');
    }

    // Successful HTTP callback with 2 Pages redirects & encrypts tokens
    oauthScenario = 'success_two_pages';
    const startRes = await fetch(`${baseUrl}/api/v1/test-platforms/facebook/oauth/start`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-fb-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({origin: 'https://jeenex-live.onrender.com'}),
    });
    const startJson = (await startRes.json()) as {data: {authorizeUrl: string}};
    const state = new URL(startJson.data.authorizeUrl).searchParams.get('state')!;

    const cbRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/facebook/oauth/callback?code=fb_ok_code&state=${encodeURIComponent(state)}`,
      {redirect: 'manual'}
    );
    assert.equal(cbRes.status, 302);
    const redirectUrl = new URL(cbRes.headers.get('location')!);
    assert.equal(redirectUrl.origin, 'https://jeenex-live.onrender.com');
    assert.equal(redirectUrl.searchParams.get('facebook_oauth'), 'connected');
    assert.equal(redirectUrl.searchParams.get('fb_page'), 'JEENEX Creator Page');
    assert.equal(redirectUrl.searchParams.get('fb_pages'), '2');

    // Replay blocked
    const replayRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/facebook/oauth/callback?code=fb_ok_code&state=${encodeURIComponent(state)}`,
      {headers: {Accept: 'application/json'}}
    );
    assert.equal(replayRes.status, 401);

    // Encrypted tokens stored properly & zero leakage on public endpoints
    const saved = await facebookConnectionStore.getFacebookConnectionRecord('fb-user-1');
    assert.ok(saved?.encryptedAccessToken);
    assert.ok(saved?.encryptedUserAccessToken);
    assert.equal(
      decryptToken(saved.encryptedAccessToken, {aad: 'fb-user-1:facebook'}),
      'fb_page_one_secret_token'
    );
    assert.equal(
      decryptToken(saved.encryptedUserAccessToken, {aad: 'fb-user-1:facebook:user'}),
      'fb_long_lived_user_token_secret'
    );

    const connRes = await fetch(`${baseUrl}/api/v1/test-platforms/connections`, {
      headers: {Authorization: 'Bearer valid-fb-user-1'},
    });
    const connText = await connRes.text();
    assert.equal(connRes.status, 200);
    assert.ok(!connText.includes('fb_page_one_secret_token'));
    assert.ok(!connText.includes('fb_long_lived_user_token_secret'));

    const pagesRes = await fetch(`${baseUrl}/api/v1/test-platforms/facebook/pages`, {
      headers: {Authorization: 'Bearer valid-fb-user-1'},
    });
    const pagesText = await pagesRes.text();
    assert.equal(pagesRes.status, 200);
    assert.ok(!pagesText.includes('fb_page_one_secret_token'));
    assert.ok(!pagesText.includes('fb_page_two_secret_token'));
    const pagesJson = JSON.parse(pagesText) as {
      data: {activePageId: string; pages: Array<{pageId: string; isSelected: boolean}>};
    };
    assert.equal(pagesJson.data.activePageId, PAGE_ONE_ID);
    assert.equal(pagesJson.data.pages.length, 2);

    // Switch active Facebook Page to Page 2
    const switchRes = await fetch(`${baseUrl}/api/v1/test-platforms/facebook/pages/select`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-fb-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({pageId: PAGE_TWO_ID}),
    });
    assert.equal(switchRes.status, 200);
    const switchJson = (await switchRes.json()) as {
      data: {activePageId: string; connection: {accountName: string; accountId: string}};
    };
    assert.equal(switchJson.data.activePageId, PAGE_TWO_ID);
    assert.equal(switchJson.data.connection.accountName, 'JEENEX Gaming Live');

    const updatedRec = await facebookConnectionStore.getFacebookConnectionRecord('fb-user-1');
    assert.ok(updatedRec?.encryptedAccessToken);
    assert.equal(
      decryptToken(updatedRec.encryptedAccessToken, {aad: 'fb-user-1:facebook'}),
      'fb_page_two_secret_token'
    );
  });

  it('4. Publishes Facebook Page Video via chunked upload + thumbnail + scheduling & saves canonical URL', async () => {
    const futureSchedule = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

    const createRes = await fetch(`${baseUrl}/api/v1/test-publishing/jobs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-fb-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'idem_fb_video_001',
        mode: 'publish',
        sourceType: 'video',
        deferFacebookClientUpload: true,
        videoFileReference: {
          fileName: 'gaming_highlight.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 1024,
          durationSeconds: 185,
          width: 1920,
          height: 1080,
          aspectRatio: '16:9',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_fb_vid_1',
          temporaryMediaUrl: null,
        },
        thumbnailReference: {
          fileName: 'fb_thumb.jpg',
          mimeType: 'image/jpeg',
          width: 1280,
          height: 720,
          deviceMediaId: 'dev_fb_thumb_1',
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
          enabled: true,
          pageId: PAGE_TWO_ID,
          title: 'Evening Live Highlights',
          caption: 'Best moments from tonight.',
          hashtags: ['#Gaming', '#JeenexLive'],
          publishingType: 'video',
          publishAt: futureSchedule,
          scheduleTimezone: 'Asia/Kolkata',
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
        facebookUploadSession?: {
          pageId: string;
          publishingType: string;
          uploadSessionId: string;
          videoId: string;
        };
      };
    };

    const jobId = createJson.data.job.jobId;
    const session = createJson.data.facebookUploadSession!;
    assert.equal(createJson.data.job.platformStatuses.facebook, 'uploading');
    assert.equal(session.pageId, PAGE_TWO_ID);
    assert.equal(session.publishingType, 'video');
    assert.equal(session.uploadSessionId, 'fb_session_998877');
    assert.equal(session.videoId, '554433221100');

    // Cross-user chunk transfer blocked (404)
    const crossChunk = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/facebook/chunk?uploadSessionId=${session.uploadSessionId}&startOffset=0&pageId=${PAGE_TWO_ID}`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-2',
          'Content-Type': 'application/octet-stream',
        },
        body: new Uint8Array(1024),
      }
    );
    assert.equal(crossChunk.status, 404);

    // Valid chunk transfer
    const chunkRes = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/facebook/chunk?uploadSessionId=${session.uploadSessionId}&startOffset=0&pageId=${PAGE_TWO_ID}`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-1',
          'Content-Type': 'application/octet-stream',
        },
        body: new Uint8Array(1024),
      }
    );
    assert.equal(chunkRes.status, 200);
    assert.equal(capturedChunkPageId, PAGE_TWO_ID);
    assert.equal(capturedChunkSessionId, 'fb_session_998877');
    assert.equal(capturedChunkBytes, 1024);

    // Custom thumbnail upload
    const thumbRes = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/facebook/thumbnail?videoId=${session.videoId}&pageId=${PAGE_TWO_ID}`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-1',
          'Content-Type': 'image/jpeg',
        },
        body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      }
    );
    assert.equal(thumbRes.status, 200);
    const thumbJson = (await thumbRes.json()) as {data: {uploaded: boolean}};
    assert.equal(thumbJson.data.uploaded, true);
    assert.equal(capturedThumbBytes, 6);

    // Complete Page Video upload (scheduled)
    const completeRes = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/facebook/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          videoId: session.videoId,
          uploadSessionId: session.uploadSessionId,
        }),
      }
    );
    assert.equal(completeRes.status, 200);
    const completeJson = (await completeRes.json()) as {data: {job: PublishingJobRecord}};
    assert.equal(completeJson.data.job.platformStatuses.facebook, 'scheduled');
    assert.equal(
      completeJson.data.job.publishedUrls.facebook,
      'https://www.facebook.com/jeenexgaming/videos/554433221100/'
    );
    assert.equal(capturedVideoFinishBody?.get('published'), 'false');
    assert.ok(capturedVideoFinishBody?.get('scheduled_publish_time'));

    // Duplicate protection rejects completion with another videoId
    const dupComplete = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/facebook/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          videoId: '99999999999',
          uploadSessionId: session.uploadSessionId,
        }),
      }
    );
    assert.equal(dupComplete.status, 409);
  });

  it('5. Publishes Facebook Reel via rupload streaming, retries interrupted upload, handles code 200/190 errors, and revokes on disconnect', async () => {
    const createReelRes = await fetch(`${baseUrl}/api/v1/test-publishing/jobs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-fb-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'idem_fb_reel_001',
        mode: 'publish',
        sourceType: 'short',
        deferFacebookClientUpload: true,
        videoFileReference: {
          fileName: 'vertical_reel.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 2048,
          durationSeconds: 32,
          width: 1080,
          height: 1920,
          aspectRatio: '9:16',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_fb_reel_1',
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
          enabled: true,
          pageId: PAGE_TWO_ID,
          title: 'Quick Reel Tip',
          caption: 'Vertical 9:16 demo reel.',
          hashtags: ['#Reels'],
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
    assert.equal(createReelRes.status, 200);
    const createReelJson = (await createReelRes.json()) as {
      data: {
        job: PublishingJobRecord;
        facebookUploadSession?: {videoId: string; publishingType: string};
      };
    };
    const jobId = createReelJson.data.job.jobId;
    const videoId = createReelJson.data.facebookUploadSession!.videoId;
    assert.equal(createReelJson.data.facebookUploadSession?.publishingType, 'reel');

    // Simulate interrupted upload failure -> retry -> stream binary -> complete
    const failRes = await fetch(`${baseUrl}/api/v1/test-publishing/jobs/${jobId}/facebook/fail`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-fb-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        errorCode: 'FACEBOOK_DIRECT_UPLOAD_FAILED',
        errorMessage: 'Mobile network dropped mid-stream.',
      }),
    });
    assert.equal(failRes.status, 200);
    const failJson = (await failRes.json()) as {data: {job: PublishingJobRecord}};
    assert.equal(failJson.data.job.platformStatuses.facebook, 'failed');

    const retryRes = await fetch(`${baseUrl}/api/v1/test-publishing/jobs/${jobId}/retry`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-fb-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({platforms: ['facebook'], deferFacebookClientUpload: true}),
    });
    assert.equal(retryRes.status, 200);
    const retryJson = (await retryRes.json()) as {
      data: {facebookUploadSession?: {videoId: string}};
    };
    assert.equal(retryJson.data.facebookUploadSession?.videoId, videoId);

    const streamRes = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/facebook/reel-upload?videoId=${videoId}&pageId=${PAGE_TWO_ID}`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-1',
          'Content-Type': 'application/octet-stream',
        },
        body: new Uint8Array(2048),
      }
    );
    assert.equal(streamRes.status, 200);
    assert.equal(
      capturedReelRuploadUrl,
      `https://rupload.facebook.com/video-upload/v25.0/${videoId}`
    );
    assert.equal(capturedReelAuthHeader, 'OAuth fb_page_two_secret_token');
    assert.equal(capturedReelFileSize, '2048');
    assert.equal(capturedReelBytes, 2048);

    const completeReelRes = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/facebook/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({videoId}),
      }
    );
    assert.equal(completeReelRes.status, 200);
    const completedReel = (await completeReelRes.json()) as {
      data: {job: PublishingJobRecord};
    };
    assert.equal(completedReel.data.job.platformStatuses.facebook, 'published');
    assert.equal(
      completedReel.data.job.publishedUrls.facebook,
      'https://www.facebook.com/reel/778899665544'
    );
    assert.equal(capturedReelFinishBody?.get('video_state'), 'PUBLISHED');

    // Duplicate protection rejects post-publish upload calls with 409
    const dupChunkRes = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${jobId}/facebook/chunk?uploadSessionId=fb_session_998877&startOffset=0&pageId=${PAGE_TWO_ID}`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-1',
          'Content-Type': 'application/octet-stream',
        },
        body: new Uint8Array(512),
      }
    );
    assert.equal(dupChunkRes.status, 409);

    // Create a fresh active upload job to verify Meta permission (code 200 -> 403) and expired token (code 190 -> 401)
    const errJobRes = await fetch(`${baseUrl}/api/v1/test-publishing/jobs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-fb-user-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'idem_fb_err_001',
        mode: 'publish',
        sourceType: 'video',
        deferFacebookClientUpload: true,
        videoFileReference: {
          fileName: 'err_test.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 1024,
          durationSeconds: 30,
          width: 1280,
          height: 720,
          aspectRatio: '16:9',
          storageProvider: 'local_device_reference',
          deviceMediaId: 'dev_fb_err_1',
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
          enabled: true,
          pageId: PAGE_TWO_ID,
          title: 'Error Path Video',
          caption: 'Testing Meta error codes',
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
    assert.equal(errJobRes.status, 200);
    const errJobJson = (await errJobRes.json()) as {
      data: {job: PublishingJobRecord; facebookUploadSession?: {uploadSessionId: string}};
    };
    const errJobId = errJobJson.data.job.jobId;
    const errSessionId = errJobJson.data.facebookUploadSession?.uploadSessionId ?? 'fb_session_998877';

    // Meta permission / App Review error (code 200) -> 403 surfaceable error
    uploadErrorScenario = 'permission_200';
    const permErrRes = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${errJobId}/facebook/chunk?uploadSessionId=${encodeURIComponent(errSessionId)}&startOffset=0&pageId=${PAGE_TWO_ID}`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-1',
          'Content-Type': 'application/octet-stream',
        },
        body: new Uint8Array(512),
      }
    );
    assert.equal(permErrRes.status, 403);
    const permErrJson = (await permErrRes.json()) as {error: {code: string}};
    assert.equal(permErrJson.error.code, 'FACEBOOK_PERMISSION_OR_APP_REVIEW_REQUIRED');

    // Meta expired token error (code 190) marks connection expired
    uploadErrorScenario = 'expired_190';
    const expErrRes = await fetch(
      `${baseUrl}/api/v1/test-publishing/jobs/${errJobId}/facebook/chunk?uploadSessionId=${encodeURIComponent(errSessionId)}&startOffset=0&pageId=${PAGE_TWO_ID}`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-1',
          'Content-Type': 'application/octet-stream',
        },
        body: new Uint8Array(512),
      }
    );
    assert.equal(expErrRes.status, 401);
    const expiredRec = await facebookConnectionStore.getFacebookConnectionRecord('fb-user-1');
    assert.equal(expiredRec?.connectionStatus, 'expired');

    uploadErrorScenario = 'none';

    // Disconnect revokes Meta permissions and clears all encrypted tokens/pages
    revokeCalled = false;
    const discRes = await fetch(`${baseUrl}/api/v1/test-platforms/facebook/disconnect`, {
      method: 'POST',
      headers: {Authorization: 'Bearer valid-fb-user-1'},
    });
    assert.equal(discRes.status, 200);
    assert.equal(revokeCalled, true);

    const clearedRec = await facebookConnectionStore.getFacebookConnectionRecord('fb-user-1');
    assert.equal(clearedRec?.connectionStatus, 'disconnected');
    assert.equal(clearedRec?.encryptedAccessToken, null);
    assert.equal(clearedRec?.encryptedUserAccessToken, null);
    assert.deepEqual(clearedRec?.pages, []);

    // Reconnect restores encrypted Page + User tokens cleanly
    oauthScenario = 'success_two_pages';
    const reconnectStart = await fetch(`${baseUrl}/api/v1/test-platforms/facebook/oauth/start`, {
      method: 'POST',
      headers: {Authorization: 'Bearer valid-fb-user-1', 'Content-Type': 'application/json'},
      body: JSON.stringify({origin: 'https://jeenex-live.onrender.com'}),
    });
    const reconnectJson = (await reconnectStart.json()) as {data: {authorizeUrl: string}};
    const reconnectState = new URL(reconnectJson.data.authorizeUrl).searchParams.get('state')!;
    const reconnectCb = await fetch(
      `${baseUrl}/api/v1/test-platforms/facebook/oauth/callback?code=fb_reconnect&state=${encodeURIComponent(reconnectState)}`,
      {redirect: 'manual'}
    );
    assert.equal(reconnectCb.status, 302);
    const reconnectedRec = await facebookConnectionStore.getFacebookConnectionRecord('fb-user-1');
    assert.equal(reconnectedRec?.connectionStatus, 'connected');
    assert.ok(reconnectedRec?.encryptedAccessToken);
    assert.ok(reconnectedRec?.encryptedUserAccessToken);
    assert.equal(reconnectedRec?.pages.length, 2);
  });

  it('6. Handles Invalid Scopes error, scopeMode fallbacks, FACEBOOK_OAUTH_SCOPES override, and partial publish_video decline', async () => {
    // 1. Meta "Invalid Scopes" callback error maps to FACEBOOK_INVALID_SCOPES
    const invalidScopeFlow = await startFacebookOAuthFlow(
      {userId: 'fb-user-2'},
      {stateStore}
    );
    const invalidScopeRes = await handleFacebookOAuthCallback(
      {
        error: 'invalid_scope',
        errorDescription: 'Invalid Scopes: publish_video, pages_manage_posts.',
        state: invalidScopeFlow.state,
      },
      {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(invalidScopeRes.ok, false);
    if (!invalidScopeRes.ok) {
      assert.equal(invalidScopeRes.errorCode, 'FACEBOOK_INVALID_SCOPES');
      assert.match(invalidScopeRes.userMessage, /Invalid Scopes/i);
    }

    // 2. scopeMode: 'publishing' and 'discovery' request exact Meta scopes & bypass config_id
    process.env.FACEBOOK_LOGIN_CONFIG_ID = 'meta_cfg_12345';
    resetEnvCacheForTests();
    try {
      const statusRes = await fetch(`${baseUrl}/api/v1/status`);
      const statusJson = (await statusRes.json()) as {
        data: {
          capabilities: {
            facebookLoginConfigIdEnabled: boolean;
            effectiveFacebookScopes: string[];
          };
        };
      };
      assert.equal(statusJson.data.capabilities.facebookLoginConfigIdEnabled, true);
      assert.deepEqual(
        statusJson.data.capabilities.effectiveFacebookScopes,
        [...FACEBOOK_OAUTH_SCOPES]
      );

      const pubStart = await fetch(`${baseUrl}/api/v1/test-platforms/facebook/oauth/start`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-2',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({scopeMode: 'publishing'}),
      });
      assert.equal(pubStart.status, 200);
      const pubJson = (await pubStart.json()) as {
        data: {authorizeUrl: string; scopes: string[]; usingConfigId: boolean};
      };
      assert.deepEqual(pubJson.data.scopes, [...FACEBOOK_PUBLISHING_SCOPES]);
      assert.equal(pubJson.data.usingConfigId, false);

      const discStart = await fetch(`${baseUrl}/api/v1/test-platforms/facebook/oauth/start`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-2',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({scopeMode: 'discovery'}),
      });
      assert.equal(discStart.status, 200);
      const discJson = (await discStart.json()) as {
        data: {scopes: string[]; usingConfigId: boolean};
      };
      assert.deepEqual(discJson.data.scopes, [...FACEBOOK_DISCOVERY_SCOPES]);
      assert.equal(discJson.data.usingConfigId, false);
    } finally {
      delete process.env.FACEBOOK_LOGIN_CONFIG_ID;
      resetEnvCacheForTests();
    }

    // 3. Declining ONLY publish_video still connects Pages for VOD/Reels, while Live eligibility honestly flags missing publish_video
    oauthScenario = 'declined_live_only';
    const partialFlow = await startFacebookOAuthFlow({userId: 'fb-user-2'}, {stateStore});
    const partialRes = await handleFacebookOAuthCallback(
      {code: 'fb_partial_ok', state: partialFlow.state},
      {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(partialRes.ok, true);

    const partialSummary = await facebookConnectionStore.getFacebookConnectionSummary('fb-user-2');
    assert.equal(partialSummary.connectionStatus, 'connected');
    assert.deepEqual(partialSummary.grantedScopes, [
      'pages_show_list',
      'pages_read_engagement',
      'pages_manage_posts',
    ]);
    assert.match(partialSummary.note, /publish_video/i);

    const liveElig = await checkFacebookLiveEligibility('fb-user-2', {
      connectionStore: facebookConnectionStore,
      fetchFn: mockFetch,
    });
    assert.equal(liveElig.eligible, false);
    assert.equal(liveElig.errorCode, 'FACEBOOK_LIVE_PERMISSION_OR_ELIGIBILITY_ERROR');

    oauthScenario = 'success_two_pages';
  });

  it('7. Enforces FACEBOOK_LOGIN_CONFIG_ID separation from Instagram META_LOGIN_CONFIG_ID, supports discovery-only fallback, and never assumes unverified permissions', async () => {
    // 1. scopeMode: 'config' errors clearly when FACEBOOK_LOGIN_CONFIG_ID is unset
    delete process.env.FACEBOOK_LOGIN_CONFIG_ID;
    delete process.env.META_LOGIN_CONFIG_ID;
    resetEnvCacheForTests();

    const missingCfgRes = await fetch(
      `${baseUrl}/api/v1/test-platforms/facebook/oauth/start`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-fb-user-2',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({scopeMode: 'config'}),
      }
    );
    assert.equal(missingCfgRes.status, 503);
    const missingCfgJson = (await missingCfgRes.json()) as {error: {code: string}};
    assert.equal(missingCfgJson.error.code, 'FACEBOOK_LOGIN_CONFIG_NOT_CONFIGURED');

    // 2. Setting FACEBOOK_LOGIN_CONFIG_ID equal to META_LOGIN_CONFIG_ID (Instagram Unified Login) is rejected
    process.env.META_LOGIN_CONFIG_ID = 'ig_unified_cfg_999';
    process.env.FACEBOOK_LOGIN_CONFIG_ID = 'ig_unified_cfg_999';
    resetEnvCacheForTests();
    try {
      const conflictStatusRes = await fetch(`${baseUrl}/api/v1/status`);
      const conflictStatusJson = (await conflictStatusRes.json()) as {
        data: {
          capabilities: {
            facebookLoginConfigIdEnabled: boolean;
            facebookConfigIdConflict: boolean;
          };
        };
      };
      assert.equal(conflictStatusJson.data.capabilities.facebookLoginConfigIdEnabled, false);
      assert.equal(conflictStatusJson.data.capabilities.facebookConfigIdConflict, true);

      const conflictStartRes = await fetch(
        `${baseUrl}/api/v1/test-platforms/facebook/oauth/start`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer valid-fb-user-2',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({scopeMode: 'config'}),
        }
      );
      assert.equal(conflictStartRes.status, 400);
      const conflictJson = (await conflictStartRes.json()) as {error: {code: string}};
      assert.equal(conflictJson.error.code, 'FACEBOOK_CONFIG_ID_CONFLICT');
    } finally {
      delete process.env.FACEBOOK_LOGIN_CONFIG_ID;
      delete process.env.META_LOGIN_CONFIG_ID;
      resetEnvCacheForTests();
    }

    // 3. Dedicated FACEBOOK_LOGIN_CONFIG_ID emits config_id without scope= parameter
    process.env.META_LOGIN_CONFIG_ID = 'ig_unified_cfg_999';
    process.env.FACEBOOK_LOGIN_CONFIG_ID = 'fb_pages_cfg_777';
    resetEnvCacheForTests();
    try {
      const cfgStartRes = await fetch(
        `${baseUrl}/api/v1/test-platforms/facebook/oauth/start`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer valid-fb-user-2',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({scopeMode: 'config'}),
        }
      );
      assert.equal(cfgStartRes.status, 200);
      const cfgJson = (await cfgStartRes.json()) as {
        data: {
          authorizeUrl: string;
          usingConfigId: boolean;
          effectiveMode: string;
          scopes: string[];
        };
      };
      assert.equal(cfgJson.data.usingConfigId, true);
      assert.equal(cfgJson.data.effectiveMode, 'config');
      assert.deepEqual(cfgJson.data.scopes, []);
      const cfgUrl = new URL(cfgJson.data.authorizeUrl);
      assert.equal(cfgUrl.searchParams.get('config_id'), 'fb_pages_cfg_777');
      assert.equal(cfgUrl.searchParams.get('override_default_response_type'), 'true');
      assert.equal(cfgUrl.searchParams.get('auth_type'), 'rerequest');
      assert.equal(cfgUrl.searchParams.get('scope'), null);
    } finally {
      delete process.env.FACEBOOK_LOGIN_CONFIG_ID;
      delete process.env.META_LOGIN_CONFIG_ID;
      resetEnvCacheForTests();
    }

    // 4. Discovery-only (pages_show_list) succeeds via minimal /me/accounts fallback and blocks publishing/Live
    oauthScenario = 'discovery_minimal';
    const discFlow = await startFacebookOAuthFlow(
      {userId: 'fb-user-2', scopeMode: 'discovery'},
      {stateStore}
    );
    const discCb = await handleFacebookOAuthCallback(
      {code: 'fb_disc_only_code', state: discFlow.state},
      {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(discCb.ok, true);
    if (discCb.ok) {
      assert.equal(discCb.connection.accountName, 'JEENEX Discovery Page');
      assert.deepEqual(discCb.connection.grantedScopes, ['pages_show_list']);
    }
    const discSummary =
      await facebookConnectionStore.getFacebookConnectionSummary('fb-user-2');
    assert.deepEqual(discSummary.grantedScopes, ['pages_show_list']);
    assert.match(discSummary.note, /discovery only/i);

    const discUploadAttempt = await initiateFacebookUploadSession(
      {
        jobId: 'job_disc_blocked',
        userId: 'fb-user-2',
        sourceType: 'video',
        videoFileReference: {
          fileName: 'clip.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 1024,
          durationSeconds: 15,
          width: 1280,
          height: 720,
          aspectRatio: '16:9',
          storageProvider: 'local_device_reference',
        },
        content: {
          enabled: true,
          pageId: PAGE_ONE_ID,
          pageName: 'JEENEX Discovery Page',
          title: 'Test',
          caption: 'Test',
          hashtags: [],
          publishingType: 'video',
          coverImageName: null,
        },
      },
      {connectionStore: facebookConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(discUploadAttempt.ok, false);
    if (!discUploadAttempt.ok) {
      assert.equal(
        discUploadAttempt.errorCode,
        'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED'
      );
    }

    // 5. Failed /me/permissions lookup never assumes scopes were granted
    oauthScenario = 'empty_permissions';
    const emptyPermFlow = await startFacebookOAuthFlow(
      {userId: 'fb-user-2', scopeMode: 'full'},
      {stateStore}
    );
    const emptyPermCb = await handleFacebookOAuthCallback(
      {code: 'fb_empty_perms_code', state: emptyPermFlow.state},
      {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(emptyPermCb.ok, true);
    if (emptyPermCb.ok) {
      assert.deepEqual(emptyPermCb.connection.grantedScopes, []);
    }
    const emptySummary =
      await facebookConnectionStore.getFacebookConnectionSummary('fb-user-2');
    assert.deepEqual(emptySummary.grantedScopes, []);
    assert.match(emptySummary.note, /did not confirm/i);

    const unverifiedUpload = await initiateFacebookUploadSession(
      {
        jobId: 'job_unverified_blocked',
        userId: 'fb-user-2',
        sourceType: 'video',
        videoFileReference: {
          fileName: 'clip.mp4',
          mimeType: 'video/mp4',
          fileSizeBytes: 1024,
          durationSeconds: 15,
          width: 1280,
          height: 720,
          aspectRatio: '16:9',
          storageProvider: 'local_device_reference',
        },
        content: {
          enabled: true,
          pageId: PAGE_ONE_ID,
          pageName: 'JEENEX Creator Page',
          title: 'Test',
          caption: 'Test',
          hashtags: [],
          publishingType: 'video',
          coverImageName: null,
        },
      },
      {connectionStore: facebookConnectionStore, fetchFn: mockFetch}
    );
    assert.equal(unverifiedUpload.ok, false);
    if (!unverifiedUpload.ok) {
      assert.equal(
        unverifiedUpload.errorCode,
        'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED'
      );
    }

    const unverifiedLive = await checkFacebookLiveEligibility('fb-user-2', {
      connectionStore: facebookConnectionStore,
      fetchFn: mockFetch,
    });
    assert.equal(unverifiedLive.eligible, false);
    assert.equal(
      unverifiedLive.errorCode,
      'FACEBOOK_LIVE_PERMISSION_OR_ELIGIBILITY_ERROR'
    );

    oauthScenario = 'success_two_pages';
  });

  it('8. Diagnoses missing pages_show_list, follows /me/accounts pagination, recovers granular target_ids & Business Portfolio owned_pages, and never logs secrets', async () => {
    const emittedLogs: string[] = [];
    const origLog = console.log;
    const origWarn = console.warn;
    console.log = (...args: unknown[]) => {
      emittedLogs.push(args.map((a) => String(a)).join(' '));
      origLog(...args);
    };
    console.warn = (...args: unknown[]) => {
      emittedLogs.push(args.map((a) => String(a)).join(' '));
      origWarn(...args);
    };

    try {
      // 1. public_profile only -> explicit FACEBOOK_PAGES_PERMISSION_MISSING instead of false FACEBOOK_NO_PAGES_FOUND
      process.env.FACEBOOK_LOGIN_CONFIG_ID = 'fb_pages_cfg_777';
      resetEnvCacheForTests();
      oauthScenario = 'profile_only_missing_pages_show_list';
      const missingListFlow = await startFacebookOAuthFlow(
        {userId: 'fb-user-2', scopeMode: 'discovery'},
        {stateStore}
      );
      const missingListCb = await handleFacebookOAuthCallback(
        {code: 'fb_profile_only', state: missingListFlow.state},
        {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
      );
      assert.equal(missingListCb.ok, false);
      if (!missingListCb.ok) {
        assert.equal(missingListCb.errorCode, 'FACEBOOK_PAGES_PERMISSION_MISSING');
        assert.match(missingListCb.userMessage, /pages_show_list/i);
        assert.match(missingListCb.userMessage, /FACEBOOK_LOGIN_CONFIG_ID/i);
      }

      // 2. Paginated /me/accounts strips embedded query access_token and returns Pages from all cursors
      oauthScenario = 'paginated_accounts';
      const pagedFlow = await startFacebookOAuthFlow(
        {userId: 'fb-user-2', scopeMode: 'config'},
        {stateStore}
      );
      const pagedCb = await handleFacebookOAuthCallback(
        {code: 'fb_paged', state: pagedFlow.state},
        {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
      );
      assert.equal(pagedCb.ok, true);
      if (pagedCb.ok) {
        assert.equal(pagedCb.connection.pages.length, 2);
        assert.equal(pagedCb.connection.pages[0]?.pageName, 'Paginated Page One');
        assert.equal(pagedCb.connection.pages[1]?.pageName, 'Paginated Page Two');
      }

      // 3. debug_token granular_scopes target_ids fallback resolves real Page when /me/accounts is empty
      oauthScenario = 'granular_target_ids_fallback';
      const granularFlow = await startFacebookOAuthFlow(
        {userId: 'fb-user-2', scopeMode: 'config'},
        {stateStore}
      );
      const granularCb = await handleFacebookOAuthCallback(
        {code: 'fb_granular', state: granularFlow.state},
        {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
      );
      assert.equal(granularCb.ok, true);
      if (granularCb.ok) {
        assert.equal(granularCb.connection.accountId, '304050607080');
        assert.equal(granularCb.connection.accountName, 'JEENEX Granular Business Page');
      }

      // 4. Business Portfolio owned_pages fallback resolves Page when business_management is granted and /me/accounts is empty
      oauthScenario = 'business_owned_pages_fallback';
      const bizFlow = await startFacebookOAuthFlow(
        {userId: 'fb-user-2', scopeMode: 'config'},
        {stateStore}
      );
      const bizCb = await handleFacebookOAuthCallback(
        {code: 'fb_biz', state: bizFlow.state},
        {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
      );
      assert.equal(bizCb.ok, true);
      if (bizCb.ok) {
        assert.equal(bizCb.connection.accountId, '405060708090');
        assert.equal(bizCb.connection.accountName, 'JEENEX Portfolio Owned Page');
      }

      // 5. Verify zero token/secret exposure in structured diagnostic logs
      const allLogText = emittedLogs.join('\n');
      for (const secretValue of [
        TEST_META_APP_SECRET,
        'fb_short_lived_user_token',
        'fb_long_lived_user_token_secret',
        'fb_paginated_token_1',
        'fb_paginated_token_2',
        'fb_granular_page_secret_token',
        'fb_portfolio_owned_secret_token',
      ]) {
        assert.ok(
          !allLogText.includes(secretValue),
          `Diagnostic logs leaked secret value: ${secretValue}`
        );
      }
      assert.match(allLogText, /Facebook OAuth permissions and debug metadata inspected/);
    } finally {
      console.log = origLog;
      console.warn = origWarn;
      delete process.env.FACEBOOK_LOGIN_CONFIG_ID;
      resetEnvCacheForTests();
      oauthScenario = 'success_two_pages';
    }
  });

  it('9. Handles 403 minimal-fields fallback, distinct inaccessible/missing-token/unselected Page errors, business_management granular_scopes, config_id connection refresh, and zero log leaks', async () => {
    const emittedLogs: string[] = [];
    const origLog = console.log;
    const origWarn = console.warn;
    const origError = console.error;
    console.log = (...args: unknown[]) => {
      emittedLogs.push(args.map((a) => String(a)).join(' '));
      origLog(...args);
    };
    console.warn = (...args: unknown[]) => {
      emittedLogs.push(args.map((a) => String(a)).join(' '));
      origWarn(...args);
    };
    console.error = (...args: unknown[]) => {
      emittedLogs.push(args.map((a) => String(a)).join(' '));
      origError(...args);
    };

    try {
      process.env.FACEBOOK_LOGIN_CONFIG_ID = 'fb_pages_cfg_999';
      resetEnvCacheForTests();

      // 1. HTTP 403 on extended /me/accounts fields retries minimal id,name,access_token and succeeds
      oauthScenario = 'discovery_minimal_403';
      const flow403 = await startFacebookOAuthFlow(
        {userId: 'fb-user-2', scopeMode: 'discovery'},
        {stateStore}
      );
      const cb403 = await handleFacebookOAuthCallback(
        {code: 'fb_403_fallback', state: flow403.state},
        {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
      );
      assert.equal(cb403.ok, true);
      if (cb403.ok) {
        assert.equal(cb403.connection.accountName, 'JEENEX Discovery Page');
      }

      // 2. Selected Page ID present in granular_scopes but /me/accounts is [] and /{pageId} returns 403 -> FACEBOOK_SELECTED_PAGE_INACCESSIBLE
      oauthScenario = 'selected_page_inaccessible_no_biz';
      const inaccFlow = await startFacebookOAuthFlow(
        {userId: 'fb-user-2', scopeMode: 'config'},
        {stateStore}
      );
      const inaccCb = await handleFacebookOAuthCallback(
        {code: 'fb_inacc_code', state: inaccFlow.state},
        {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
      );
      assert.equal(inaccCb.ok, false);
      if (!inaccCb.ok) {
        assert.equal(inaccCb.errorCode, 'FACEBOOK_SELECTED_PAGE_INACCESSIBLE');
        assert.match(inaccCb.userMessage, /business_management/i);
        assert.match(inaccCb.userMessage, /granular_scopes/i);
      }

      // 3. Page listed in /me/accounts without access_token -> FACEBOOK_PAGE_TOKEN_MISSING
      oauthScenario = 'listed_page_missing_token';
      const noTokenFlow = await startFacebookOAuthFlow(
        {userId: 'fb-user-2', scopeMode: 'config'},
        {stateStore}
      );
      const noTokenCb = await handleFacebookOAuthCallback(
        {code: 'fb_missing_page_token', state: noTokenFlow.state},
        {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
      );
      assert.equal(noTokenCb.ok, false);
      if (!noTokenCb.ok) {
        assert.equal(noTokenCb.errorCode, 'FACEBOOK_PAGE_TOKEN_MISSING');
        assert.match(noTokenCb.userMessage, /did not return a Page access token/i);
      }

      // 4. granular_scopes has empty target_ids -> FACEBOOK_NO_PAGE_SELECTED
      oauthScenario = 'granular_zero_targets';
      const zeroTargetFlow = await startFacebookOAuthFlow(
        {userId: 'fb-user-2', scopeMode: 'config'},
        {stateStore}
      );
      const zeroTargetCb = await handleFacebookOAuthCallback(
        {code: 'fb_zero_targets', state: zeroTargetFlow.state},
        {stateStore, connectionStore: facebookConnectionStore, fetchFn: mockFetch}
      );
      assert.equal(zeroTargetCb.ok, false);
      if (!zeroTargetCb.ok) {
        assert.equal(zeroTargetCb.errorCode, 'FACEBOOK_NO_PAGE_SELECTED');
        assert.match(zeroTargetCb.userMessage, /0 Page assets/i);
      }

      // 5. Business Login Config HTTP start + callback resolves vajan.fit via granular business_management target_ids even when /me/accounts & /me/businesses are empty
      oauthScenario = 'business_granular_id_only_fallback';
      const cfgHttpStart = await fetch(
        `${baseUrl}/api/v1/test-platforms/facebook/oauth/start`,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer valid-fb-user-2',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            origin: 'https://jeenex-live.onrender.com',
            scopeMode: 'config',
          }),
        }
      );
      assert.equal(cfgHttpStart.status, 200);
      const cfgHttpStartJson = (await cfgHttpStart.json()) as {
        data: {authorizeUrl: string; usingConfigId: boolean; effectiveMode: string};
      };
      assert.equal(cfgHttpStartJson.data.usingConfigId, true);
      assert.equal(cfgHttpStartJson.data.effectiveMode, 'config');
      const cfgState = new URL(cfgHttpStartJson.data.authorizeUrl).searchParams.get('state')!;

      const cfgCbRes = await fetch(
        `${baseUrl}/api/v1/test-platforms/facebook/oauth/callback?code=fb_secret_auth_code_vajan&state=${encodeURIComponent(cfgState)}`,
        {redirect: 'manual'}
      );
      assert.equal(cfgCbRes.status, 302);
      const cfgRedirect = new URL(cfgCbRes.headers.get('location')!);
      assert.equal(cfgRedirect.searchParams.get('facebook_oauth'), 'connected');
      assert.equal(cfgRedirect.searchParams.get('fb_page'), 'vajan.fit');
      assert.equal(cfgRedirect.searchParams.get('fb_pages'), '1');

      // Verify persisted tokens (encrypted) + /connections + /facebook/pages
      const persisted = await facebookConnectionStore.getFacebookConnectionRecord('fb-user-2');
      assert.equal(persisted?.connectionStatus, 'connected');
      assert.equal(persisted?.accountId, '607080901010');
      assert.equal(persisted?.accountName, 'vajan.fit');
      assert.deepEqual(persisted?.grantedScopes, ['pages_show_list', 'business_management']);
      assert.ok(persisted?.encryptedAccessToken);
      assert.equal(
        decryptToken(persisted.encryptedAccessToken, {aad: 'fb-user-2:facebook'}),
        'fb_vajan_fit_secret_token'
      );

      const connRefreshRes = await fetch(`${baseUrl}/api/v1/test-platforms/connections`, {
        headers: {Authorization: 'Bearer valid-fb-user-2'},
      });
      assert.equal(connRefreshRes.status, 200);
      const connRefreshJson = (await connRefreshRes.json()) as {
        data: {
          connections: Array<{
            platform: string;
            connectionStatus: string;
            accountId: string | null;
            accountName: string | null;
            grantedScopes?: string[];
          }>;
        };
      };
      const fbSummary = connRefreshJson.data.connections.find(
        (c) => c.platform === 'facebook'
      );
      assert.equal(fbSummary?.connectionStatus, 'connected');
      assert.equal(fbSummary?.accountId, '607080901010');
      assert.equal(fbSummary?.accountName, 'vajan.fit');
      assert.deepEqual(fbSummary?.grantedScopes, [
        'pages_show_list',
        'business_management',
      ]);

      const pagesListRes = await fetch(`${baseUrl}/api/v1/test-platforms/facebook/pages`, {
        headers: {Authorization: 'Bearer valid-fb-user-2'},
      });
      assert.equal(pagesListRes.status, 200);
      const pagesListJson = (await pagesListRes.json()) as {
        data: {activePageId: string; pages: Array<{pageId: string; pageName: string}>};
      };
      assert.equal(pagesListJson.data.activePageId, '607080901010');
      assert.equal(pagesListJson.data.pages[0]?.pageName, 'vajan.fit');

      // 6. Verify ZERO secret/token/code values appear in captured logs
      const allLogs = emittedLogs.join('\n');
      for (const secret of [
        TEST_META_APP_SECRET,
        'fb_secret_auth_code_vajan',
        'fb_short_lived_user_token',
        'fb_long_lived_user_token_secret',
        'fb_page_disc_secret_token',
        'fb_vajan_fit_secret_token',
      ]) {
        assert.ok(!allLogs.includes(secret), `Secret leaked in logs: ${secret}`);
      }
      assert.match(allLogs, /Facebook OAuth permissions and debug metadata inspected/);
    } finally {
      console.log = origLog;
      console.warn = origWarn;
      console.error = origError;
      delete process.env.FACEBOOK_LOGIN_CONFIG_ID;
      resetEnvCacheForTests();
      oauthScenario = 'success_two_pages';
    }
  });

  it('10. Enforces business_config capability checks for vajan.fit, supports non-destructive /facebook/permissions/refresh upgrade, enforces granular target_ids & Page tasks, and publishes Reels with Page token', async () => {
    const emittedLogs: string[] = [];
    const origLog = console.log;
    const origWarn = console.warn;
    const origError = console.error;
    console.log = (...args: unknown[]) => {
      emittedLogs.push(args.map((a) => String(a)).join(' '));
      origLog(...args);
    };
    console.warn = (...args: unknown[]) => {
      emittedLogs.push(args.map((a) => String(a)).join(' '));
      origWarn(...args);
    };
    console.error = (...args: unknown[]) => {
      emittedLogs.push(args.map((a) => String(a)).join(' '));
      origError(...args);
    };

    const VAJAN_PAGE_ID = '607080901010';
    const OTHER_PAGE_ID = '708090101020';
    const USER_SHORT_TOKEN = 'fb_vajan_short_user_token_secret';
    const USER_LONG_TOKEN = 'fb_vajan_long_user_token_secret';
    const VAJAN_PAGE_TOKEN = 'fb_vajan_page_token_secret_xyz';
    const OTHER_PAGE_TOKEN = 'fb_other_page_token_secret_abc';

    let phase:
      | 'discovery_only'
      | 'publish_granted'
      | 'granular_page_excluded'
      | 'insufficient_page_tasks' = 'discovery_only';

    const localStateStore = new InMemoryOAuthStateStore();
    const localConnStore = new InMemoryFacebookConnectionStore();
    let localBaseUrl = '';
    let closeLocalServer: (() => Promise<void>) | null = null;

    const vajanFetch: typeof fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      const parsed = new URL(urlStr);

      if (urlStr.startsWith('https://graph.facebook.com/v25.0/oauth/access_token')) {
        if (parsed.searchParams.get('grant_type') === 'fb_exchange_token') {
          return new Response(
            JSON.stringify({access_token: USER_LONG_TOKEN, expires_in: 5184000}),
            {status: 200, headers: {'Content-Type': 'application/json'}}
          );
        }
        return new Response(
          JSON.stringify({access_token: USER_SHORT_TOKEN, expires_in: 3600}),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (urlStr.startsWith('https://graph.facebook.com/v25.0/me/permissions')) {
        if (phase === 'discovery_only') {
          return new Response(
            JSON.stringify({
              data: [
                {permission: 'pages_show_list', status: 'granted'},
                {permission: 'business_management', status: 'granted'},
                {permission: 'public_profile', status: 'granted'},
              ],
            }),
            {status: 200, headers: {'Content-Type': 'application/json'}}
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              {permission: 'pages_show_list', status: 'granted'},
              {permission: 'business_management', status: 'granted'},
              {permission: 'pages_read_engagement', status: 'granted'},
              {permission: 'pages_manage_posts', status: 'granted'},
              {permission: 'publish_video', status: 'granted'},
              {permission: 'public_profile', status: 'granted'},
            ],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (urlStr.startsWith('https://graph.facebook.com/v25.0/debug_token')) {
        const inputToken = parsed.searchParams.get('input_token');
        if (inputToken === VAJAN_PAGE_TOKEN || inputToken === OTHER_PAGE_TOKEN) {
          return new Response(
            JSON.stringify({
              data: {
                app_id: TEST_META_APP_ID,
                type: 'PAGE',
                is_valid: true,
                scopes:
                  phase === 'discovery_only'
                    ? ['pages_show_list', 'business_management']
                    : [
                        'pages_show_list',
                        'business_management',
                        'pages_read_engagement',
                        'pages_manage_posts',
                        'publish_video',
                      ],
              },
            }),
            {status: 200, headers: {'Content-Type': 'application/json'}}
          );
        }

        if (phase === 'discovery_only') {
          return new Response(
            JSON.stringify({
              data: {
                app_id: TEST_META_APP_ID,
                type: 'USER',
                is_valid: true,
                scopes: ['public_profile', 'pages_show_list', 'business_management'],
                granular_scopes: [
                  {scope: 'pages_show_list', target_ids: [VAJAN_PAGE_ID]},
                  {scope: 'business_management', target_ids: ['biz_vajan_1']},
                ],
              },
            }),
            {status: 200, headers: {'Content-Type': 'application/json'}}
          );
        }

        return new Response(
          JSON.stringify({
            data: {
              app_id: TEST_META_APP_ID,
              type: 'USER',
              is_valid: true,
              scopes: [
                'public_profile',
                'pages_show_list',
                'business_management',
                'pages_read_engagement',
                'pages_manage_posts',
                'publish_video',
              ],
              granular_scopes: [
                {scope: 'pages_show_list', target_ids: [VAJAN_PAGE_ID, OTHER_PAGE_ID]},
                {scope: 'pages_manage_posts', target_ids: [VAJAN_PAGE_ID]},
                {scope: 'publish_video', target_ids: [VAJAN_PAGE_ID]},
              ],
            },
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (urlStr.startsWith('https://graph.facebook.com/v25.0/me/accounts')) {
        return new Response(JSON.stringify({data: []}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }

      if (urlStr.startsWith('https://graph.facebook.com/v25.0/me/businesses')) {
        return new Response(
          JSON.stringify({
            data: [{id: 'biz_vajan_1', name: 'Vajan Fit Business'}],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (urlStr.startsWith('https://graph.facebook.com/v25.0/biz_vajan_1/owned_pages')) {
        const vajanTasks =
          phase === 'insufficient_page_tasks'
            ? ['ANALYZE']
            : ['MANAGE', 'CREATE_CONTENT', 'MODERATE'];
        return new Response(
          JSON.stringify({
            data: [
              {
                id: VAJAN_PAGE_ID,
                name: 'vajan.fit',
                access_token: VAJAN_PAGE_TOKEN,
                tasks: vajanTasks,
              },
              {
                id: OTHER_PAGE_ID,
                name: 'Secondary Unselected Page',
                access_token: OTHER_PAGE_TOKEN,
                tasks: ['MANAGE', 'CREATE_CONTENT'],
              },
            ],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (
        urlStr.startsWith(`https://graph.facebook.com/v25.0/${VAJAN_PAGE_ID}?`) ||
        urlStr.startsWith(`https://graph.facebook.com/v25.0/${OTHER_PAGE_ID}?`)
      ) {
        const isVajan = urlStr.includes(VAJAN_PAGE_ID);
        return new Response(
          JSON.stringify({
            id: isVajan ? VAJAN_PAGE_ID : OTHER_PAGE_ID,
            name: isVajan ? 'vajan.fit' : 'Secondary Unselected Page',
            tasks:
              isVajan && phase === 'insufficient_page_tasks'
                ? ['ANALYZE']
                : ['MANAGE', 'CREATE_CONTENT'],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      if (urlStr.startsWith(`https://graph.facebook.com/v25.0/${VAJAN_PAGE_ID}/video_reels`)) {
        const rawBody = typeof init?.body === 'string' ? init.body : '';
        const params = new URLSearchParams(rawBody);
        assert.equal(params.get('access_token'), VAJAN_PAGE_TOKEN);
        if (params.get('upload_phase') === 'start') {
          return new Response(
            JSON.stringify({
              video_id: '998877665544',
              upload_url: 'https://rupload.facebook.com/video-upload/v25.0/998877665544',
            }),
            {status: 200, headers: {'Content-Type': 'application/json'}}
          );
        }
        if (params.get('upload_phase') === 'finish') {
          return new Response(
            JSON.stringify({
              success: true,
              video_id: '998877665544',
            }),
            {status: 200, headers: {'Content-Type': 'application/json'}}
          );
        }
      }

      if (urlStr.startsWith('https://rupload.facebook.com/video-upload/v25.0/998877665544')) {
        const headers = init?.headers as Record<string, string> | undefined;
        assert.equal(headers?.Authorization, `OAuth ${VAJAN_PAGE_TOKEN}`);
        assert.equal(
          headers?.file_url,
          'https://jeenex-live-docker.onrender.com/api/v1/publishing/temp-media/reel_123'
        );
        return new Response(JSON.stringify({success: true}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }

      if (urlStr.startsWith(`https://graph.facebook.com/v25.0/998877665544`)) {
        return new Response(
          JSON.stringify({
            id: '998877665544',
            permalink_url: 'https://www.facebook.com/reel/998877665544',
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }

      return new Response(
        JSON.stringify({error: {message: `Unexpected fetch in test 10: ${urlStr}`}}),
        {status: 500}
      );
    };

    try {
      process.env.FACEBOOK_LOGIN_CONFIG_ID = '1157907136876932';
      resetEnvCacheForTests();

      const verifyToken = async (token: string) => {
        if (token === 'valid-vajan-user') {
          return {uid: 'fb-vajan-user', email: 'vajan@jeenex.tech'};
        }
        throw new Error('Unauthorized');
      };

      const localExtraRouter = Router();
      localExtraRouter.use(
        '/test-platforms',
        createPlatformsRouter({
          stateStore: localStateStore,
          facebookConnectionStore: localConnStore,
          fetchFn: vajanFetch,
          verifyToken,
        })
      );
      const localApp = createApp(localExtraRouter);
      const localServer = await new Promise<ReturnType<typeof localApp.listen>>((resolve) => {
        const s = localApp.listen(0, '127.0.0.1', () => resolve(s));
      });
      localBaseUrl = `http://127.0.0.1:${(localServer.address() as AddressInfo).port}`;
      closeLocalServer = () =>
        new Promise<void>((resolve, reject) => {
          localServer.close((err) => (err ? reject(err) : resolve()));
        });

      // Step 1: Connect via existing Business Login config ID 1157907136876932 with discovery-only grant
      const flow = await startFacebookOAuthFlow(
        {userId: 'fb-vajan-user', scopeMode: 'config'},
        {stateStore: localStateStore}
      );
      assert.equal(flow.usingConfigId, true);
      assert.equal(
        new URL(flow.authorizeUrl).searchParams.get('config_id'),
        '1157907136876932'
      );

      const cb = await handleFacebookOAuthCallback(
        {code: 'vajan_code_disc_secret', state: flow.state},
        {stateStore: localStateStore, connectionStore: localConnStore, fetchFn: vajanFetch}
      );
      assert.equal(cb.ok, true);
      if (cb.ok) {
        assert.equal(cb.connection.accountId, VAJAN_PAGE_ID);
        assert.equal(cb.connection.accountName, 'vajan.fit');
        assert.deepEqual(cb.connection.grantedScopes, [
          'pages_show_list',
          'business_management',
          'public_profile',
        ]);
      }

      const cbSummary =
        await localConnStore.getFacebookConnectionSummary('fb-vajan-user');
      assert.equal(cbSummary.facebookCapabilities?.businessConfigIdEnabled, true);
      assert.equal(cbSummary.facebookCapabilities?.canPublishVideos, false);
      assert.equal(cbSummary.facebookCapabilities?.hasPagesManagePosts, false);
      assert.match(
        cbSummary.note,
        /existing Facebook Login for Business configuration \(FACEBOOK_LOGIN_CONFIG_ID\)/i
      );
      assert.ok(
        !/or FACEBOOK_LOGIN_CONFIG_ID|or a dedicated FACEBOOK_LOGIN_CONFIG_ID/i.test(
          cbSummary.note
        )
      );

      const baseVideoRef = {
        fileName: 'vajan_reel.mp4',
        mimeType: 'video/mp4',
        fileSizeBytes: 2_000_000,
        durationSeconds: 30,
        width: 1080,
        height: 1920,
        aspectRatio: '9:16',
        storageProvider: 'local_device_reference' as const,
        temporaryMediaUrl:
          'https://jeenex-live-docker.onrender.com/api/v1/publishing/temp-media/reel_123',
      };
      const baseFbContent = {
        enabled: true,
        pageId: VAJAN_PAGE_ID,
        pageName: 'vajan.fit',
        title: 'Vajan Reel',
        caption: 'Vajan Fit Reel',
        hashtags: ['#VajanFit'],
        publishingType: 'reel' as const,
        coverImageName: null,
      };

      // All publishing & live paths cleanly block with FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED
      const blockedInit = await initiateFacebookUploadSession(
        {
          jobId: 'job_vajan_blocked_init',
          userId: 'fb-vajan-user',
          sourceType: 'short',
          videoFileReference: baseVideoRef,
          content: baseFbContent,
        },
        {connectionStore: localConnStore, fetchFn: vajanFetch}
      );
      assert.equal(blockedInit.ok, false);
      if (!blockedInit.ok) {
        assert.equal(blockedInit.errorCode, 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED');
      }

      const blockedComplete = await verifyAndCompleteFacebookUpload(
        {
          jobId: 'job_vajan_blocked_complete',
          userId: 'fb-vajan-user',
          sourceType: 'short',
          videoId: '998877665544',
          content: baseFbContent,
        },
        {connectionStore: localConnStore, fetchFn: vajanFetch}
      );
      assert.equal(blockedComplete.ok, false);
      if (!blockedComplete.ok) {
        assert.equal(
          blockedComplete.errorCode,
          'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED'
        );
      }

      const blockedPublish = await publishToFacebook(
        {
          jobId: 'job_vajan_blocked_publish',
          userId: 'fb-vajan-user',
          sourceType: 'short',
          videoFileReference: baseVideoRef,
          content: baseFbContent,
        },
        {connectionStore: localConnStore, fetchFn: vajanFetch}
      );
      assert.equal(blockedPublish.status, 'failed');
      assert.equal(blockedPublish.errorCode, 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED');

      const blockedLive = await checkFacebookLiveEligibility('fb-vajan-user', {
        connectionStore: localConnStore,
        fetchFn: vajanFetch,
      });
      assert.equal(blockedLive.eligible, false);
      assert.equal(
        blockedLive.errorCode,
        'FACEBOOK_LIVE_PERMISSION_OR_ELIGIBILITY_ERROR'
      );

      // Connection and tokens remained persisted intact (non-destructive)
      const stillStored = await localConnStore.getFacebookConnectionRecord('fb-vajan-user');
      assert.equal(stillStored?.connectionStatus, 'connected');
      assert.ok(stillStored?.encryptedAccessToken);

      // Step 2: Meta Dashboard config 1157907136876932 now grants pages_manage_posts & publish_video;
      // POST /facebook/permissions/refresh detects permissions live without disconnecting
      phase = 'publish_granted';
      const refreshHttp = await fetch(
        `${localBaseUrl}/api/v1/test-platforms/facebook/permissions/refresh`,
        {
          method: 'POST',
          headers: {Authorization: 'Bearer valid-vajan-user'},
        }
      );
      assert.equal(refreshHttp.status, 200);
      const refreshJson = (await refreshHttp.json()) as {
        success: boolean;
        data: {
          connection: {
            connectionStatus: string;
            grantedScopes: string[];
            facebookCapabilities?: {
              canPublishVideos: boolean;
              canStreamLive: boolean;
              hasPagesManagePosts: boolean;
              hasGranularPageAccess: boolean;
              hasRequiredPageTask: boolean;
              pageTokenValid: boolean | null;
            };
          };
        };
      };
      assert.equal(refreshJson.success, true);
      assert.equal(refreshJson.data.connection.connectionStatus, 'connected');
      assert.ok(refreshJson.data.connection.grantedScopes.includes('pages_manage_posts'));
      assert.ok(refreshJson.data.connection.grantedScopes.includes('publish_video'));
      assert.equal(
        refreshJson.data.connection.facebookCapabilities?.canPublishVideos,
        true
      );
      assert.equal(refreshJson.data.connection.facebookCapabilities?.canStreamLive, true);
      assert.equal(
        refreshJson.data.connection.facebookCapabilities?.hasGranularPageAccess,
        true
      );
      assert.equal(
        refreshJson.data.connection.facebookCapabilities?.hasRequiredPageTask,
        true
      );
      assert.equal(refreshJson.data.connection.facebookCapabilities?.pageTokenValid, true);

      // Reels publish via temporaryMediaUrl now executes start -> rupload -> finish with Page token
      const okPublish = await publishToFacebook(
        {
          jobId: 'job_vajan_ok_publish',
          userId: 'fb-vajan-user',
          sourceType: 'short',
          videoFileReference: baseVideoRef,
          content: baseFbContent,
        },
        {connectionStore: localConnStore, fetchFn: vajanFetch}
      );
      assert.equal(okPublish.status, 'published');
      assert.equal(okPublish.postId, '998877665544');
      assert.equal(
        okPublish.publishedUrl,
        'https://www.facebook.com/reel/998877665544'
      );

      // Step 3: Switching to OTHER_PAGE_ID excluded from pages_manage_posts granular_scopes blocks publishing
      const switchedOther = await selectFacebookPage('fb-vajan-user', OTHER_PAGE_ID, {
        connectionStore: localConnStore,
        fetchFn: vajanFetch,
      });
      assert.equal(switchedOther.connection.facebookCapabilities?.hasGranularPageAccess, false);
      assert.equal(switchedOther.connection.facebookCapabilities?.canPublishVideos, false);
      assert.equal(switchedOther.connection.facebookCapabilities?.canStreamLive, false);

      const granularBlocked = await publishToFacebook(
        {
          jobId: 'job_other_page_granular_blocked',
          userId: 'fb-vajan-user',
          sourceType: 'short',
          videoFileReference: baseVideoRef,
          content: {
            ...baseFbContent,
            pageId: OTHER_PAGE_ID,
            pageName: 'Secondary Unselected Page',
          },
        },
        {connectionStore: localConnStore, fetchFn: vajanFetch}
      );
      assert.equal(granularBlocked.status, 'failed');
      assert.equal(granularBlocked.errorCode, 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED');

      // Step 4: Insufficient Page tasks (e.g. ANALYZE only) on vajan.fit blocks publishing after refresh
      await selectFacebookPage('fb-vajan-user', VAJAN_PAGE_ID, {
        connectionStore: localConnStore,
        fetchFn: vajanFetch,
      });
      phase = 'insufficient_page_tasks';
      const taskRefresh = await verifyAndRefreshFacebookPermissions('fb-vajan-user', {
        connectionStore: localConnStore,
        fetchFn: vajanFetch,
      });
      assert.equal(taskRefresh.connection.facebookCapabilities?.hasRequiredPageTask, false);
      assert.equal(taskRefresh.connection.facebookCapabilities?.canPublishVideos, false);
      assert.equal(taskRefresh.connection.facebookCapabilities?.canStreamLive, false);

      const taskBlocked = await publishToFacebook(
        {
          jobId: 'job_vajan_task_blocked',
          userId: 'fb-vajan-user',
          sourceType: 'short',
          videoFileReference: baseVideoRef,
          content: baseFbContent,
        },
        {connectionStore: localConnStore, fetchFn: vajanFetch}
      );
      assert.equal(taskBlocked.status, 'failed');
      assert.equal(taskBlocked.errorCode, 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED');

      // Verify zero leaked secrets in captured logs
      const logsText = emittedLogs.join('\n');
      for (const secretVal of [
        USER_SHORT_TOKEN,
        USER_LONG_TOKEN,
        VAJAN_PAGE_TOKEN,
        OTHER_PAGE_TOKEN,
        'vajan_code_disc_secret',
        TEST_META_APP_SECRET,
      ]) {
        assert.ok(!logsText.includes(secretVal), `Secret leaked in logs: ${secretVal}`);
      }
    } finally {
      console.log = origLog;
      console.warn = origWarn;
      console.error = origError;
      if (closeLocalServer) {
        await closeLocalServer();
      }
      delete process.env.FACEBOOK_LOGIN_CONFIG_ID;
      resetEnvCacheForTests();
    }
  });

  it('11) enforces pages_manage_posts on chunk/stream/thumbnail endpoints, sets Content-Length for Readable streams, and rejects {success:false}', async () => {
    const store = new InMemoryFacebookConnectionStore();
    const userId = 'fb-stream-guard-user';
    const pageId = '554433221100';
    const pageToken = 'EAATEST_PAGE_STREAM_TOKEN_001';

    await store.upsertFacebookConnection({
      userId,
      platform: 'facebook',
      accountId: pageId,
      accountName: 'Stream Guard Page',
      accountDisplayName: 'Stream Guard Page',
      pageUrl: `https://www.facebook.com/${pageId}`,
      profilePictureUrl: null,
      connectionStatus: 'connected',
      encryptedAccessToken: encryptToken(pageToken, {aad: `${userId}:facebook`}),
      encryptedUserAccessToken: encryptToken('EAAUSER_STREAM_TOKEN', {
        aad: `${userId}:facebook:user`,
      }),
      tokenType: 'bearer',
      tokenExpiry: null,
      grantedScopes: ['pages_show_list', 'pages_read_engagement'],
      declinedScopes: [],
      debugTokenScopes: ['pages_show_list', 'pages_read_engagement'],
      granularScopes: [{scope: 'pages_show_list', targetIds: [pageId]}],
      activePageTasks: ['CREATE_CONTENT'],
      pageTokenScopes: ['pages_show_list'],
      pageTokenValid: true,
      permissionsCheckedAt: '2026-12-01T00:00:00.000Z',
      oauthAuthMode: 'oauth_scopes',
      oauthProvider: 'facebook_page_oauth',
      pages: [
        {
          pageId,
          pageName: 'Stream Guard Page',
          pictureUrl: null,
          link: `https://www.facebook.com/${pageId}`,
          tasks: ['CREATE_CONTENT'],
          encryptedAccessToken: encryptToken(pageToken, {
            aad: `${userId}:facebook:page:${pageId}`,
          }),
        },
      ],
      connectedAt: '2026-12-01T00:00:00.000Z',
      disconnectedAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });

    // Discovery-only connection must block chunk transfer, Reel streaming, and thumbnail upload
    const blockedChunk = await transferFacebookVideoChunk(
      {
        userId,
        pageId,
        uploadSessionId: 'fb_sess_blocked',
        startOffset: 0,
        chunkBuffer: Buffer.from('chunk-data'),
      },
      {connectionStore: store}
    );
    assert.equal(blockedChunk.ok, false);
    if (!blockedChunk.ok) {
      assert.equal(blockedChunk.httpStatus, 403);
      assert.equal(blockedChunk.errorCode, 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED');
    }

    const blockedStream = await streamFacebookReelBinary(
      {
        userId,
        pageId,
        videoId: '998811223344',
        fileSizeBytes: 10,
        bodyStream: Buffer.from('0123456789'),
      },
      {connectionStore: store}
    );
    assert.equal(blockedStream.ok, false);
    if (!blockedStream.ok) {
      assert.equal(blockedStream.httpStatus, 403);
      assert.equal(blockedStream.errorCode, 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED');
    }

    const blockedThumb = await uploadFacebookThumbnailToVideo(
      {
        userId,
        pageId,
        videoId: '998811223344',
        imageBuffer: Buffer.from('fake-jpg'),
        mimeType: 'image/jpeg',
      },
      {connectionStore: store}
    );
    assert.equal(blockedThumb.uploaded, false);
    assert.equal(blockedThumb.warningCode, 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED');

    // Grant pages_manage_posts + publish_video and test Readable stream Content-Length + {success:false} handling
    await store.updateFacebookPermissionMetadata(userId, {
      grantedScopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'publish_video'],
      declinedScopes: [],
      debugTokenScopes: ['pages_manage_posts', 'publish_video'],
      granularScopes: [{scope: 'pages_manage_posts', targetIds: [pageId]}],
      activePageTasks: ['CREATE_CONTENT'],
      pageTokenScopes: ['pages_manage_posts', 'publish_video'],
      pageTokenValid: true,
      permissionsCheckedAt: '2026-12-01T00:01:00.000Z',
      updatedAt: '2026-12-01T00:01:00.000Z',
    });

    let capturedHeaders: Record<string, string> = {};
    let capturedDuplex: unknown;
    const payload = Buffer.from('reel-bytes-123');
    const webStream = Readable.toWeb(Readable.from([payload])) as unknown as BodyInit;

    const streamOk = await streamFacebookReelBinary(
      {
        userId,
        pageId,
        videoId: '998811223344',
        fileSizeBytes: payload.length,
        bodyStream: webStream,
        isReadableStream: true,
      },
      {
        connectionStore: store,
        fetchFn: (async (_url, init) => {
          const headersObj = new Headers(init?.headers);
          headersObj.forEach((v, k) => {
            capturedHeaders[k.toLowerCase()] = v;
          });
          capturedDuplex = (init as {duplex?: string} | undefined)?.duplex;
          return new Response(JSON.stringify({success: true}), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          });
        }) as typeof fetch,
      }
    );
    assert.equal(streamOk.ok, true);
    assert.equal(capturedHeaders['content-length'], String(payload.length));
    assert.equal(capturedHeaders['offset'], '0');
    assert.equal(capturedHeaders['file_size'], String(payload.length));
    assert.equal(capturedHeaders['authorization'], `OAuth ${pageToken}`);
    assert.equal(capturedDuplex, 'half');

    // HTTP 200 with {success: false} on rupload must fail cleanly
    const streamFalse = await streamFacebookReelBinary(
      {
        userId,
        pageId,
        videoId: '998811223344',
        fileSizeBytes: 5,
        bodyStream: Buffer.from('12345'),
      },
      {
        connectionStore: store,
        fetchFn: (async () =>
          new Response(
            JSON.stringify({success: false, error: {message: 'Incomplete video binary'}}),
            {status: 200, headers: {'Content-Type': 'application/json'}}
          )) as typeof fetch,
      }
    );
    assert.equal(streamFalse.ok, false);

    // HTTP 200 with {success: false} on upload_phase=finish must fail cleanly
    const finishFalse = await verifyAndCompleteFacebookUpload(
      {
        userId,
        videoId: '998811223344',
        sourceType: 'short',
        content: {
          enabled: true,
          pageId,
          pageName: 'Stream Guard Page',
          caption: 'Reel caption',
          hashtags: ['#Reels'],
          publishingType: 'reel',
        },
      },
      {
        connectionStore: store,
        fetchFn: (async () =>
          new Response(
            JSON.stringify({success: false, error: {message: 'Finish phase rejected'}}),
            {status: 200, headers: {'Content-Type': 'application/json'}}
          )) as typeof fetch,
      }
    );
    assert.equal(finishFalse.ok, false);
  });

  it('12) verifyAndRefreshFacebookPermissions refreshes active Page token, unions multi-entry granular_scopes, normalizes lowercase tasks, and preserves data on transient /me/accounts failure', async () => {
    const store = new InMemoryFacebookConnectionStore();
    const userId = 'fb-refresh-token-user';
    const pageId = '667788990011';
    const stalePageToken = 'EAAPAGE_STALE_TOKEN_V1';
    const freshPageToken = 'EAAPAGE_FRESH_TOKEN_V2';
    const userToken = 'EAAUSER_REFRESH_TOKEN';

    await store.upsertFacebookConnection({
      userId,
      platform: 'facebook',
      accountId: pageId,
      accountName: 'Refresh Target Page',
      accountDisplayName: 'Refresh Target Page',
      pageUrl: `https://www.facebook.com/${pageId}`,
      profilePictureUrl: null,
      connectionStatus: 'connected',
      encryptedAccessToken: encryptToken(stalePageToken, {aad: `${userId}:facebook`}),
      encryptedUserAccessToken: encryptToken(userToken, {aad: `${userId}:facebook:user`}),
      tokenType: 'bearer',
      tokenExpiry: null,
      grantedScopes: ['pages_show_list'],
      declinedScopes: [],
      debugTokenScopes: ['pages_show_list'],
      granularScopes: [{scope: 'pages_show_list', targetIds: [pageId]}],
      activePageTasks: ['ANALYZE'],
      pageTokenScopes: ['pages_show_list'],
      pageTokenValid: true,
      permissionsCheckedAt: '2026-12-01T00:00:00.000Z',
      oauthAuthMode: 'oauth_scopes',
      oauthProvider: 'facebook_page_oauth',
      pages: [
        {
          pageId,
          pageName: 'Refresh Target Page',
          pictureUrl: null,
          link: `https://www.facebook.com/${pageId}`,
          tasks: ['ANALYZE'],
          encryptedAccessToken: encryptToken(stalePageToken, {
            aad: `${userId}:facebook:page:${pageId}`,
          }),
        },
      ],
      connectedAt: '2026-12-01T00:00:00.000Z',
      disconnectedAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });

    // Multi-entry granular_scopes + lowercase tasks capability check
    const directCaps = evaluateFacebookPageCapabilities(
      {
        accountId: pageId,
        grantedScopes: ['pages_show_list', 'pages_manage_posts'],
        granularScopes: [
          {scope: 'pages_manage_posts', targetIds: ['999999999999']},
          {scope: 'pages_manage_posts', targetIds: [pageId]},
        ],
        activePageTasks: ['create_content', 'moderate'],
        pageTokenValid: true,
      },
      {isConnected: true}
    );
    assert.equal(directCaps.hasGranularPageAccess, true);
    assert.equal(directCaps.hasRequiredPageTask, true);
    assert.equal(directCaps.canPublishVideos, true);

    let accountsShouldFail = false;
    const mockRefreshFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/me/permissions')) {
        return new Response(
          JSON.stringify({
            data: [
              {permission: 'pages_show_list', status: 'granted'},
              {permission: 'pages_read_engagement', status: 'granted'},
              {permission: 'pages_manage_posts', status: 'granted'},
              {permission: 'publish_video', status: 'granted'},
            ],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      if (url.includes('/debug_token')) {
        const parsed = new URL(url);
        const inspected = parsed.searchParams.get('input_token') ?? '';
        if (inspected === userToken) {
          return new Response(
            JSON.stringify({
              data: {
                is_valid: true,
                type: 'USER',
                scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'publish_video'],
                granular_scopes: [
                  {scope: 'pages_manage_posts', target_ids: ['111111111111']},
                  {scope: 'pages_manage_posts', target_ids: [pageId]},
                ],
              },
            }),
            {status: 200, headers: {'Content-Type': 'application/json'}}
          );
        }
        return new Response(
          JSON.stringify({
            data: {
              is_valid: true,
              type: 'PAGE',
              scopes:
                inspected === freshPageToken
                  ? ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'publish_video']
                  : ['pages_show_list'],
            },
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      if (url.includes('/me/accounts')) {
        if (accountsShouldFail) {
          return new Response(JSON.stringify({error: {message: 'Transient Graph failure'}}), {
            status: 500,
            headers: {'Content-Type': 'application/json'},
          });
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: pageId,
                name: 'Refresh Target Page',
                access_token: freshPageToken,
                link: `https://www.facebook.com/${pageId}`,
                tasks: ['create_content', 'advertise'],
              },
            ],
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      if (url.includes(`/${pageId}?`)) {
        return new Response(
          JSON.stringify({id: pageId, tasks: ['create_content', 'advertise']}),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      return new Response(JSON.stringify({data: []}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }) as typeof fetch;

    const refreshed = await verifyAndRefreshFacebookPermissions(userId, {
      connectionStore: store,
      fetchFn: mockRefreshFetch,
    });
    assert.equal(refreshed.refreshed, true);
    assert.equal(refreshed.tokenExpired, false);
    assert.equal(refreshed.diagnostics.pageDebugChecked, true);
    assert.equal(refreshed.connection.facebookCapabilities?.hasGranularPageAccess, true);
    assert.equal(refreshed.connection.facebookCapabilities?.hasRequiredPageTask, true);
    assert.equal(refreshed.connection.facebookCapabilities?.canPublishVideos, true);
    assert.ok(refreshed.diagnostics.pageTokenScopes.includes('pages_manage_posts'));

    const storedAfter = await store.getFacebookConnectionRecord(userId);
    assert.ok(storedAfter?.encryptedAccessToken);
    assert.equal(
      decryptToken(storedAfter.encryptedAccessToken, {aad: `${userId}:facebook`}),
      freshPageToken
    );

    // Transient /me/accounts 500 during refresh must non-destructively preserve freshPageToken
    accountsShouldFail = true;
    const secondRefresh = await verifyAndRefreshFacebookPermissions(userId, {
      connectionStore: store,
      fetchFn: mockRefreshFetch,
    });
    assert.equal(secondRefresh.connection.facebookCapabilities?.canPublishVideos, true);
    const storedAfterError = await store.getFacebookConnectionRecord(userId);
    assert.ok(storedAfterError?.encryptedAccessToken);
    assert.equal(
      decryptToken(storedAfterError.encryptedAccessToken, {aad: `${userId}:facebook`}),
      freshPageToken
    );
  });
});



