import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getFacebookPermissionSummary,
  parseOAuthReturnSearch,
  reconcilePlatformAccountAfterSync,
} from '../src/services/platformConnectionSync.ts';
import type {PlatformAccount} from '../src/types/app.ts';

const DISCONNECTED_YT: PlatformAccount = {
  id: 'youtube',
  name: 'YouTube',
  status: 'disconnected',
  accountHandle: 'Not Connected',
  accountId: null,
  profilePictureUrl: null,
};

test('parseOAuthReturnSearch extracts YouTube, Facebook, and Instagram OAuth return hints', () => {
  assert.deepEqual(
    parseOAuthReturnSearch('?youtube_oauth=connected&yt_handle=%40JeenexTech'),
    {
      platform: 'youtube',
      status: 'connected',
      handle: '@JeenexTech',
      message: undefined,
    }
  );

  assert.deepEqual(
    parseOAuthReturnSearch('?youtube_oauth=error&oauth_error=Access+denied'),
    {
      platform: 'youtube',
      status: 'error',
      handle: undefined,
      message: 'Access denied',
    }
  );

  assert.deepEqual(
    parseOAuthReturnSearch('?facebook_oauth=connected&fb_page=Jeenex+Live&fb_pages=2'),
    {
      platform: 'facebook',
      status: 'connected',
      handle: 'Jeenex Live',
      pageCount: 2,
      message: undefined,
    }
  );
});

test('reconcilePlatformAccountAfterSync preserves connected YouTube state across transient backend sync errors', () => {
  const oauthReturn = parseOAuthReturnSearch(
    '?youtube_oauth=connected&yt_handle=%40JeenexLive'
  );

  const reconciled = reconcilePlatformAccountAfterSync({
    platformId: 'youtube',
    fallbackAccount: DISCONNECTED_YT,
    backendConnections: null,
    backendFetchError: 'HTTP 503 Service Unavailable',
    recentOAuthReturn: oauthReturn,
  });

  assert.equal(reconciled.status, 'connected');
  assert.equal(reconciled.accountHandle, '@JeenexLive');
  assert.ok(reconciled.note?.includes('HTTP 503 Service Unavailable'));
});

test('reconcilePlatformAccountAfterSync updates to full backend channel details once backend sync succeeds', () => {
  const oauthReturn = parseOAuthReturnSearch(
    '?youtube_oauth=connected&yt_handle=%40JeenexLive'
  );

  const reconciled = reconcilePlatformAccountAfterSync({
    platformId: 'youtube',
    fallbackAccount: {
      ...DISCONNECTED_YT,
      status: 'connected',
      accountHandle: '@JeenexLive',
    },
    backendConnections: [
      {
        platform: 'youtube',
        accountId: 'UCjeenexReal123',
        accountName: '@JeenexLive',
        profilePictureUrl: 'https://yt3.ggpht.com/avatar.jpg',
        connectionStatus: 'connected',
        apiConfigured: true,
        requiredScopes: ['https://www.googleapis.com/auth/youtube.upload'],
        note: 'Connected to YouTube channel.',
      },
    ],
    backendFetchError: null,
    recentOAuthReturn: oauthReturn,
  });

  assert.equal(reconciled.status, 'connected');
  assert.equal(reconciled.accountId, 'UCjeenexReal123');
  assert.equal(reconciled.accountHandle, '@JeenexLive');
  assert.equal(reconciled.profilePictureUrl, 'https://yt3.ggpht.com/avatar.jpg');
});

test('reconcilePlatformAccountAfterSync sets disconnected when backend genuinely reports disconnected or OAuth returned error', () => {
  const genuinelyDisconnected = reconcilePlatformAccountAfterSync({
    platformId: 'youtube',
    fallbackAccount: {
      ...DISCONNECTED_YT,
      status: 'connected',
      accountHandle: '@OldChannel',
      accountId: 'UCold',
    },
    backendConnections: [
      {
        platform: 'youtube',
        accountId: null,
        accountName: null,
        connectionStatus: 'disconnected',
        apiConfigured: true,
        requiredScopes: [],
        note: 'YouTube account not connected.',
      },
    ],
    backendFetchError: null,
    recentOAuthReturn: null,
  });

  assert.equal(genuinelyDisconnected.status, 'disconnected');
  assert.equal(genuinelyDisconnected.accountId, null);
  assert.equal(genuinelyDisconnected.accountHandle, 'Not Connected');

  const errorReturn = parseOAuthReturnSearch(
    '?youtube_oauth=error&oauth_error=Channel+not+found'
  );
  const failedOAuth = reconcilePlatformAccountAfterSync({
    platformId: 'youtube',
    fallbackAccount: DISCONNECTED_YT,
    backendConnections: null,
    backendFetchError: null,
    recentOAuthReturn: errorReturn,
  });

  assert.equal(failedOAuth.status, 'disconnected');
  assert.equal(failedOAuth.note, 'Channel not found');
});

test('reconcilePlatformAccountAfterSync propagates grantedScopes and enriches post-OAuth backend disconnected mismatch', () => {
  const oauthReturn = parseOAuthReturnSearch(
    '?youtube_oauth=connected&yt_handle=%40JeenexLive'
  );

  const mismatched = reconcilePlatformAccountAfterSync({
    platformId: 'youtube',
    fallbackAccount: DISCONNECTED_YT,
    backendConnections: [
      {
        platform: 'youtube',
        accountId: null,
        accountName: null,
        connectionStatus: 'disconnected',
        apiConfigured: true,
        requiredScopes: ['https://www.googleapis.com/auth/youtube.upload'],
        grantedScopes: [],
        note: 'No YouTube channel connected.',
      },
    ],
    backendFetchError: null,
    recentOAuthReturn: oauthReturn,
  });

  assert.equal(mismatched.status, 'disconnected');
  assert.ok(mismatched.note?.includes('OAuth completed, but the backend could not verify'));

  const fbConnected = reconcilePlatformAccountAfterSync({
    platformId: 'facebook',
    fallbackAccount: {
      ...DISCONNECTED_YT,
      id: 'facebook',
      name: 'Facebook',
    },
    backendConnections: [
      {
        platform: 'facebook',
        accountId: 'page_999',
        accountName: 'JEENEX Official',
        connectionStatus: 'connected',
        apiConfigured: true,
        requiredScopes: [
          'pages_show_list',
          'pages_read_engagement',
          'pages_manage_posts',
          'publish_video',
        ],
        grantedScopes: ['pages_show_list', 'pages_manage_posts'],
        note: 'Connected without publish_video.',
      },
    ],
    backendFetchError: null,
    recentOAuthReturn: null,
  });

  assert.equal(fbConnected.status, 'connected');
  assert.deepEqual(fbConnected.scopes, ['pages_show_list', 'pages_manage_posts']);
});

test('DEFAULT_PLATFORMS defaults YouTube, Facebook, and Instagram to disconnected (no fake linked accounts)', async () => {
  const {DEFAULT_PLATFORMS} = await import('../src/data/seedData.ts');
  assert.equal(DEFAULT_PLATFORMS.youtube.status, 'disconnected');
  assert.equal(DEFAULT_PLATFORMS.youtube.accountId, null);
  assert.equal(DEFAULT_PLATFORMS.facebook.status, 'disconnected');
  assert.equal(DEFAULT_PLATFORMS.facebook.accountId, null);
  assert.equal(DEFAULT_PLATFORMS.instagram.status, 'disconnected');
  assert.equal(DEFAULT_PLATFORMS.instagram.accountId, null);
});

test('parseOAuthReturnSearch extracts oauth_error_code and reconcilePlatformAccountAfterSync retains backend/OAuth diagnostics on Refresh Status', () => {
  const errReturn = parseOAuthReturnSearch(
    '?youtube_oauth=error&oauth_error_code=FIRESTORE_NOT_CONFIGURED&oauth_error=Firestore+credentials+missing'
  );
  assert.equal(errReturn?.errorCode, 'FIRESTORE_NOT_CONFIGURED');

  // Refresh Status after backend /connections 503 should keep backendFetchError + preservedOAuthError
  const onRefreshFailure = reconcilePlatformAccountAfterSync({
    platformId: 'youtube',
    fallbackAccount: DISCONNECTED_YT,
    backendConnections: null,
    backendFetchError: '[FIRESTORE_NOT_CONFIGURED] Firebase Admin Firestore credentials missing.',
    recentOAuthReturn: null,
    preservedOAuthError: '[FIRESTORE_NOT_CONFIGURED] Firestore credentials missing',
  });
  assert.equal(onRefreshFailure.status, 'disconnected');
  assert.ok(onRefreshFailure.note?.includes('[FIRESTORE_NOT_CONFIGURED]'));

  // Refresh Status returning disconnected should preserve prior OAuth failure context instead of hiding it
  const onRefreshStillDisconnected = reconcilePlatformAccountAfterSync({
    platformId: 'youtube',
    fallbackAccount: DISCONNECTED_YT,
    backendConnections: [
      {
        platform: 'youtube',
        accountId: null,
        accountName: null,
        connectionStatus: 'disconnected',
        apiConfigured: true,
        requiredScopes: [],
        note: 'YouTube Data API v3 is configured; authorize your YouTube channel via Google OAuth.',
      },
    ],
    backendFetchError: null,
    recentOAuthReturn: null,
    preservedOAuthError: '[YOUTUBE_NO_CHANNEL_FOUND] No YouTube channel found on this Google account.',
  });
  assert.equal(onRefreshStillDisconnected.status, 'disconnected');
  assert.ok(
    onRefreshStillDisconnected.note?.includes('[YOUTUBE_NO_CHANNEL_FOUND]')
  );
});

test('reconcilePlatformAccountAfterSync never falls back to requiredScopes for connected Facebook pages and getFacebookPermissionSummary reports least-privilege capabilities honestly', () => {
  const unverifiedConn = reconcilePlatformAccountAfterSync({
    platformId: 'facebook',
    fallbackAccount: {
      ...DISCONNECTED_YT,
      id: 'facebook',
      name: 'Facebook',
    },
    backendConnections: [
      {
        platform: 'facebook',
        accountId: 'page_101',
        accountName: 'JEENEX Discovery',
        connectionStatus: 'connected',
        apiConfigured: true,
        requiredScopes: [
          'pages_show_list',
          'pages_read_engagement',
          'pages_manage_posts',
          'publish_video',
        ],
        grantedScopes: [],
        note: 'Facebook Page connected, but Meta did not confirm permissions.',
      },
    ],
    backendFetchError: null,
    recentOAuthReturn: null,
  });

  assert.equal(unverifiedConn.status, 'connected');
  assert.deepEqual(unverifiedConn.scopes, []);

  const unverifiedSummary = getFacebookPermissionSummary(unverifiedConn);
  assert.equal(unverifiedSummary.canPublishVideos, false);
  assert.equal(unverifiedSummary.canStreamLive, false);
  assert.equal(unverifiedSummary.capabilityLabel, 'Permissions Unverified');

  const discoverySummary = getFacebookPermissionSummary({
    status: 'connected',
    scopes: ['pages_show_list'],
  });
  assert.equal(discoverySummary.canDiscoverPages, true);
  assert.equal(discoverySummary.canPublishVideos, false);
  assert.equal(discoverySummary.canStreamLive, false);
  assert.match(discoverySummary.warningMessage ?? '', /pages_manage_posts/);

  const publishingSummary = getFacebookPermissionSummary({
    status: 'connected',
    scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'],
  });
  assert.equal(publishingSummary.canPublishVideos, true);
  assert.equal(publishingSummary.canStreamLive, false);
  assert.match(publishingSummary.warningMessage ?? '', /publish_video/);

  const fullSummary = getFacebookPermissionSummary({
    status: 'connected',
    scopes: [
      'pages_show_list',
      'pages_read_engagement',
      'pages_manage_posts',
      'publish_video',
    ],
  });
  assert.equal(fullSummary.canPublishVideos, true);
  assert.equal(fullSummary.canStreamLive, true);
  assert.equal(fullSummary.warningMessage, null);
});

test('parseOAuthReturnSearch & reconcilePlatformAccountAfterSync distinguish Page error codes and transition Facebook Page cleanly on status refresh', () => {
  const disconnectedFacebook: PlatformAccount = {
    id: 'facebook',
    name: 'Facebook',
    status: 'disconnected',
    accountHandle: 'Not Connected',
    accountId: null,
    profilePictureUrl: null,
  };

  for (const errorCode of [
    'FACEBOOK_SELECTED_PAGE_INACCESSIBLE',
    'FACEBOOK_PAGE_TOKEN_MISSING',
    'FACEBOOK_NO_PAGE_SELECTED',
    'FACEBOOK_PAGES_PERMISSION_MISSING',
  ]) {
    const msg = `Diagnostic message for ${errorCode}`;
    const parsed = parseOAuthReturnSearch(
      `?facebook_oauth=error&oauth_error_code=${encodeURIComponent(errorCode)}&oauth_error=${encodeURIComponent(msg)}`
    );
    assert.equal(parsed?.platform, 'facebook');
    assert.equal(parsed?.status, 'error');
    assert.equal(parsed?.errorCode, errorCode);

    const reconciled = reconcilePlatformAccountAfterSync({
      platformId: 'facebook',
      fallbackAccount: disconnectedFacebook,
      backendConnections: [
        {
          platform: 'facebook',
          accountId: null,
          accountName: null,
          connectionStatus: 'disconnected',
          apiConfigured: true,
          requiredScopes: ['pages_show_list'],
          note: 'Meta Graph API is configured; authorize a Facebook Page via Meta OAuth.',
        },
      ],
      backendFetchError: null,
      recentOAuthReturn: parsed,
    });
    assert.equal(reconciled.status, 'disconnected');
    assert.equal(reconciled.accountHandle, 'Not Connected');
    assert.equal(reconciled.note, `[${errorCode}] ${msg}`);
  }

  // Successful callback + backend /connections refresh links the real selected Page (e.g. vajan.fit)
  const successReturn = parseOAuthReturnSearch(
    '?facebook_oauth=connected&fb_page=vajan.fit&fb_pages=1'
  );
  assert.deepEqual(successReturn, {
    platform: 'facebook',
    status: 'connected',
    handle: 'vajan.fit',
    pageCount: 1,
    message: undefined,
  });

  const connectedReconciled = reconcilePlatformAccountAfterSync({
    platformId: 'facebook',
    fallbackAccount: disconnectedFacebook,
    backendConnections: [
      {
        platform: 'facebook',
        accountId: '607080901010',
        accountName: 'vajan.fit',
        profilePictureUrl: 'https://graph.facebook.com/vajan.fit/picture.jpg',
        pageCount: 1,
        connectionStatus: 'connected',
        apiConfigured: true,
        requiredScopes: [
          'pages_show_list',
          'pages_read_engagement',
          'pages_manage_posts',
          'publish_video',
        ],
        grantedScopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'],
        note: 'Facebook Page connected (vajan.fit) for Video & Reels.',
      },
    ],
    backendFetchError: null,
    recentOAuthReturn: successReturn,
  });

  assert.equal(connectedReconciled.status, 'connected');
  assert.equal(connectedReconciled.accountId, '607080901010');
  assert.equal(connectedReconciled.accountHandle, 'vajan.fit');
  assert.deepEqual(connectedReconciled.scopes, [
    'pages_show_list',
    'pages_read_engagement',
    'pages_manage_posts',
  ]);
});

test('getFacebookPermissionSummary uses existing business_config messaging and enforces granular Page access + Page tasks', () => {
  const bizDiscoverySummary = getFacebookPermissionSummary(
    {
      status: 'connected',
      scopes: ['pages_show_list', 'business_management'],
    },
    {businessConfigEnabled: true}
  );
  assert.equal(bizDiscoverySummary.canPublishVideos, false);
  assert.equal(bizDiscoverySummary.errorCode, 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED');
  assert.match(
    bizDiscoverySummary.warningMessage ?? '',
    /existing Meta Business Login configuration \(FACEBOOK_LOGIN_CONFIG_ID\)/i
  );
  assert.ok(
    !/or a dedicated FACEBOOK_LOGIN_CONFIG_ID/i.test(
      bizDiscoverySummary.warningMessage ?? ''
    )
  );

  // Granular Page target mismatch blocks publishing even if pages_manage_posts string is present
  const excludedPageReconciled = reconcilePlatformAccountAfterSync({
    platformId: 'facebook',
    fallbackAccount: {
      ...DISCONNECTED_YT,
      id: 'facebook',
      name: 'Facebook',
    },
    backendConnections: [
      {
        platform: 'facebook',
        accountId: '708090101020',
        accountName: 'Secondary Page',
        connectionStatus: 'connected',
        apiConfigured: true,
        requiredScopes: ['pages_show_list', 'pages_manage_posts', 'publish_video'],
        grantedScopes: ['pages_show_list', 'pages_manage_posts', 'publish_video'],
        facebookCapabilities: {
          configuredMode: 'business_config',
          businessConfigIdEnabled: true,
          canDiscoverPages: true,
          canReadEngagement: false,
          canPublishVideos: false,
          canPublishReels: false,
          canStreamLive: false,
          hasPagesManagePosts: true,
          hasPublishVideo: true,
          hasGranularPageAccess: false,
          hasRequiredPageTask: true,
          activePageTasks: ['MANAGE', 'CREATE_CONTENT'],
          pageTokenValid: true,
          pageTokenScopes: [],
          granularScopes: [
            {scope: 'pages_manage_posts', targetIds: ['607080901010']},
          ],
          missingPublishingScopes: ['pages_read_engagement'],
          permissionsCheckedAt: '2026-12-14T15:00:00.000Z',
        },
        note: 'Granular target mismatch.',
      },
    ],
    backendFetchError: null,
    recentOAuthReturn: null,
  });

  assert.equal(excludedPageReconciled.facebookCapabilities?.hasGranularPageAccess, false);
  const excludedSummary = getFacebookPermissionSummary(excludedPageReconciled, {
    businessConfigEnabled: true,
  });
  assert.equal(excludedSummary.hasGranularPageAccess, false);
  assert.equal(excludedSummary.canPublishVideos, false);
  assert.equal(excludedSummary.errorCode, 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED');
  assert.equal(excludedSummary.capabilityLabel, 'Page Excluded by Granular Access');

  // Insufficient Page tasks (ANALYZE only) blocks publishing
  const analyzeOnlySummary = getFacebookPermissionSummary({
    status: 'connected',
    scopes: ['pages_show_list', 'pages_manage_posts', 'publish_video'],
    facebookCapabilities: {
      configuredMode: 'business_config',
      businessConfigIdEnabled: true,
      canDiscoverPages: true,
      canReadEngagement: false,
      canPublishVideos: false,
      canPublishReels: false,
      canStreamLive: false,
      hasPagesManagePosts: true,
      hasPublishVideo: true,
      hasGranularPageAccess: true,
      hasRequiredPageTask: false,
      activePageTasks: ['ANALYZE'],
      pageTokenValid: true,
      pageTokenScopes: [],
      granularScopes: [],
      missingPublishingScopes: ['pages_read_engagement'],
      permissionsCheckedAt: '2026-12-14T15:00:00.000Z',
    },
  });
  assert.equal(analyzeOnlySummary.hasRequiredPageTask, false);
  assert.equal(analyzeOnlySummary.canPublishVideos, false);
  assert.equal(analyzeOnlySummary.capabilityLabel, 'Insufficient Page Role Tasks');
});

test('parseOAuthReturnSearch falls back to URL fragment hashes when query params are empty', () => {
  assert.deepEqual(
    parseOAuthReturnSearch('', '#instagram_oauth=connected&ig_handle=%40creator'),
    {
      platform: 'instagram',
      status: 'connected',
      handle: '@creator',
      message: undefined,
    }
  );

  assert.deepEqual(
    parseOAuthReturnSearch(
      '',
      '#/?instagram_oauth=error&oauth_error_code=OAUTH_STATE_MISSING&oauth_error=Missing+OAuth+state+parameter'
    ),
    {
      platform: 'instagram',
      status: 'error',
      handle: undefined,
      message: 'Missing OAuth state parameter',
      errorCode: 'OAUTH_STATE_MISSING',
    }
  );
});
