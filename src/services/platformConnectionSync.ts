import type {
  FacebookCapabilitiesSummary,
  FacebookGranularScopeEntry,
  PlatformAccount,
  PlatformId,
} from '../types/app';
import type {BackendPlatformConnectionSummary} from './publishingApiService';

export interface OAuthReturnHint {
  platform: PlatformId;
  status: 'connected' | 'error';
  handle?: string;
  pageCount?: number;
  message?: string;
  errorCode?: string;
}

function parseOAuthParams(params: URLSearchParams): OAuthReturnHint | null {
  const errorCode = params.get('oauth_error_code') || undefined;

  const ytStatus = params.get('youtube_oauth');
  if (ytStatus === 'connected' || ytStatus === 'error') {
    return {
      platform: 'youtube',
      status: ytStatus,
      handle: params.get('yt_handle') || undefined,
      message: params.get('oauth_error') || undefined,
      ...(errorCode ? {errorCode} : {}),
    };
  }

  const fbStatus = params.get('facebook_oauth');
  if (fbStatus === 'connected' || fbStatus === 'error') {
    const rawCount = Number(params.get('fb_pages') || '0');
    return {
      platform: 'facebook',
      status: fbStatus,
      handle: params.get('fb_page') || undefined,
      pageCount: Number.isFinite(rawCount) && rawCount > 0 ? rawCount : undefined,
      message: params.get('oauth_error') || undefined,
      ...(errorCode ? {errorCode} : {}),
    };
  }

  const igStatus = params.get('instagram_oauth');
  if (igStatus === 'connected' || igStatus === 'error') {
    return {
      platform: 'instagram',
      status: igStatus,
      handle: params.get('ig_handle') || undefined,
      message: params.get('oauth_error') || undefined,
      ...(errorCode ? {errorCode} : {}),
    };
  }

  return null;
}

export function parseOAuthReturnSearch(
  search: string,
  hash = ''
): OAuthReturnHint | null {
  if (search) {
    const fromSearch = parseOAuthParams(new URLSearchParams(search));
    if (fromSearch) return fromSearch;
  }

  if (hash) {
    const trimmedHash = hash.replace(/^#/, '').replace(/^\/\?/, '');
    const queryLike = trimmedHash.includes('?')
      ? trimmedHash.slice(trimmedHash.indexOf('?') + 1)
      : trimmedHash;
    if (queryLike) {
      return parseOAuthParams(new URLSearchParams(queryLike));
    }
  }

  return null;
}

export function reconcilePlatformAccountAfterSync(params: {
  platformId: PlatformId;
  fallbackAccount: PlatformAccount;
  backendConnections: BackendPlatformConnectionSummary[] | null;
  backendFetchError: string | null;
  recentOAuthReturn: OAuthReturnHint | null;
  preservedOAuthError?: string | null;
}): PlatformAccount {
  const {
    platformId,
    fallbackAccount,
    backendConnections,
    backendFetchError,
    recentOAuthReturn,
    preservedOAuthError = null,
  } = params;

  const matchingReturn =
    recentOAuthReturn && recentOAuthReturn.platform === platformId
      ? recentOAuthReturn
      : null;

  const formatReturnError = (hint: OAuthReturnHint): string | undefined => {
    if (!hint.message) return hint.errorCode;
    return hint.errorCode ? `[${hint.errorCode}] ${hint.message}` : hint.message;
  };

  const backendConn = backendConnections?.find((c) => c.platform === platformId);
  if (backendConn) {
    const isConnected = backendConn.connectionStatus === 'connected';
    const isExpired =
      backendConn.connectionStatus === 'expired' ||
      backendConn.connectionStatus === 'revoked';
    const connectionState: NonNullable<PlatformAccount['connectionState']> =
      isConnected
        ? 'connected'
        : isExpired
          ? 'expired'
          : backendConn.connectionStatus === 'integration_pending'
            ? 'integration_pending'
            : 'disconnected';
    // Never assume permissions are granted merely because they are listed in requiredScopes.
    const scopes = isConnected
      ? Array.isArray(backendConn.grantedScopes)
        ? backendConn.grantedScopes
        : []
      : backendConn.requiredScopes;
    const formattedReturnError =
      matchingReturn?.status === 'error' ? formatReturnError(matchingReturn) : undefined;
    const note =
      !isConnected && formattedReturnError
        ? formattedReturnError
        : !isConnected &&
            matchingReturn?.status === 'connected' &&
            backendConn.connectionStatus === 'disconnected'
          ? `${backendConn.note} (OAuth completed, but the backend could not verify a persisted connection — ensure backend Firestore Admin credentials are configured.)`
          : !isConnected && preservedOAuthError
            ? preservedOAuthError
            : isExpired && !backendConn.note
              ? 'Session expired — reconnect to continue.'
              : backendConn.note;
    return {
      ...fallbackAccount,
      accountId: backendConn.accountId,
      profilePictureUrl: backendConn.profilePictureUrl ?? null,
      status: isConnected ? 'connected' : 'disconnected',
      connectionState,
      isExpired,
      accountHandle:
        isConnected && backendConn.accountName
          ? backendConn.accountName
          : 'Not Connected',
      scopes,
      facebookCapabilities:
        isConnected && backendConn.facebookCapabilities
          ? backendConn.facebookCapabilities
          : undefined,
      note,
    };
  }

  if (matchingReturn) {
    if (matchingReturn.status === 'connected') {
      const handleLabel =
        matchingReturn.handle ||
        (platformId === 'youtube'
          ? '@youtube'
          : platformId === 'facebook'
            ? 'Facebook Page'
            : '@instagram');
      return {
        ...fallbackAccount,
        status: 'connected',
        connectionState: 'connected',
        isExpired: false,
        accountHandle: handleLabel,
        note: backendFetchError
          ? `Connected (${handleLabel}). Backend status refresh failed: ${backendFetchError}`
          : fallbackAccount.note,
      };
    }

    const formattedError =
      formatReturnError(matchingReturn) ||
      'OAuth authorization did not complete. Reconnect in Connected Platforms.';
    return {
      ...fallbackAccount,
      accountId: null,
      profilePictureUrl: null,
      status: 'disconnected',
      connectionState: 'disconnected',
      isExpired: false,
      accountHandle: 'Not Connected',
      facebookCapabilities: undefined,
      note: backendFetchError
        ? `${formattedError} · Sync error: ${backendFetchError}`
        : formattedError,
    };
  }

  if (!fallbackAccount.accountId) {
    const diagnosticNote =
      preservedOAuthError && backendFetchError
        ? `${preservedOAuthError} · Sync error: ${backendFetchError}`
        : backendFetchError || preservedOAuthError;
    return {
      ...fallbackAccount,
      accountId: null,
      profilePictureUrl: null,
      status: 'disconnected',
      connectionState: 'disconnected',
      isExpired: false,
      accountHandle: 'Not Connected',
      facebookCapabilities: undefined,
      note: diagnosticNote || 'Connect via official OAuth in Connected Platforms.',
    };
  }

  return fallbackAccount;
}

export interface FacebookPermissionSummary {
  isConnected: boolean;
  grantedScopes: string[];
  canDiscoverPages: boolean;
  canPublishVideos: boolean;
  canStreamLive: boolean;
  hasPagesManagePosts: boolean;
  hasGranularPageAccess: boolean;
  hasRequiredPageTask: boolean;
  pageTokenValid: boolean | null;
  activePageTasks: string[];
  granularScopes: FacebookGranularScopeEntry[];
  missingScopes: string[];
  errorCode: string | null;
  capabilityLabel: string;
  warningMessage: string | null;
}

const KNOWN_FACEBOOK_CAPABILITY_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'publish_video',
] as const;

export function getFacebookPermissionSummary(
  account: Pick<PlatformAccount, 'status' | 'scopes' | 'facebookCapabilities'>,
  options: {businessConfigEnabled?: boolean} = {}
): FacebookPermissionSummary {
  const isConnected = account.status === 'connected';
  const grantedScopes =
    isConnected && Array.isArray(account.scopes)
      ? account.scopes.filter((s) => typeof s === 'string' && s.trim().length > 0)
      : [];

  if (!isConnected) {
    return {
      isConnected: false,
      grantedScopes: [],
      canDiscoverPages: false,
      canPublishVideos: false,
      canStreamLive: false,
      hasPagesManagePosts: false,
      hasGranularPageAccess: false,
      hasRequiredPageTask: false,
      pageTokenValid: null,
      activePageTasks: [],
      granularScopes: [],
      missingScopes: [],
      errorCode: null,
      capabilityLabel: 'Not Connected',
      warningMessage: null,
    };
  }

  const caps: FacebookCapabilitiesSummary | undefined = account.facebookCapabilities;
  const businessConfigEnabled =
    options.businessConfigEnabled ?? caps?.businessConfigIdEnabled ?? false;

  const canDiscoverPages = caps
    ? caps.canDiscoverPages
    : grantedScopes.includes('pages_show_list');
  const hasPagesManagePosts = caps
    ? caps.hasPagesManagePosts
    : grantedScopes.includes('pages_manage_posts');
  const hasGranularPageAccess = caps ? caps.hasGranularPageAccess : true;
  const hasRequiredPageTask = caps ? caps.hasRequiredPageTask : true;
  const pageTokenValid = caps ? caps.pageTokenValid : null;
  const activePageTasks = caps?.activePageTasks ?? [];
  const granularScopes = caps?.granularScopes ?? [];

  const canPublishVideos = caps
    ? caps.canPublishVideos
    : hasPagesManagePosts &&
      hasGranularPageAccess &&
      hasRequiredPageTask &&
      pageTokenValid !== false;
  const canStreamLive = caps
    ? caps.canStreamLive
    : grantedScopes.includes('publish_video') &&
      hasGranularPageAccess &&
      hasRequiredPageTask &&
      pageTokenValid !== false;
  const missingScopes = KNOWN_FACEBOOK_CAPABILITY_SCOPES.filter(
    (scope) => !grantedScopes.includes(scope)
  );

  let capabilityLabel: string;
  let warningMessage: string | null = null;
  let errorCode: string | null = null;

  if (grantedScopes.length === 0) {
    capabilityLabel = 'Permissions Unverified';
    errorCode = 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED';
    warningMessage =
      'Meta did not confirm any granted Facebook Page permissions (/me/permissions). Verify Meta Permissions or reconnect and approve Page permissions before publishing or going live.';
  } else if (!hasPagesManagePosts) {
    capabilityLabel = 'Discovery Only (Publishing Blocked)';
    errorCode = 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED';
    warningMessage = businessConfigEnabled
      ? 'Connected for Page discovery only — missing pages_manage_posts. Add pages_manage_posts inside your existing Meta Business Login configuration (FACEBOOK_LOGIN_CONFIG_ID), ensure Advanced Access / App Review approval if your app is in Live Mode, then reconnect or verify permissions.'
      : 'Connected for Page discovery only — missing pages_manage_posts. Video & Reels publishing and Facebook Live require Meta App Dashboard Page permission approval or a dedicated FACEBOOK_LOGIN_CONFIG_ID.';
  } else if (!hasGranularPageAccess) {
    capabilityLabel = 'Page Excluded by Granular Access';
    errorCode = 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED';
    warningMessage =
      'Meta granted pages_manage_posts only for other Page asset IDs — this Page is excluded in granular_scopes. Reconnect and select this Page for publishing access in Meta Login.';
  } else if (!hasRequiredPageTask) {
    capabilityLabel = 'Insufficient Page Role Tasks';
    errorCode = 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED';
    warningMessage = `Connected Facebook Page tasks [${activePageTasks.join(', ')}] do not include CREATE_CONTENT or MANAGE required for Video & Reels publishing.`;
  } else if (pageTokenValid === false) {
    capabilityLabel = 'Page Token Invalid';
    errorCode = 'FACEBOOK_OAUTH_TOKEN_EXPIRED';
    warningMessage =
      'Meta reported the active Page access token is invalid. Verify Meta Permissions or reconnect your Facebook Page.';
  } else if (!canStreamLive) {
    capabilityLabel = 'Video & Reels Ready (No Live)';
    warningMessage =
      'Connected for Video & Reels publishing, but missing publish_video. Facebook Live requires Live Video API approval in Meta App Dashboard.';
  } else {
    capabilityLabel = 'Video, Reels & Live Ready';
  }

  return {
    isConnected: true,
    grantedScopes,
    canDiscoverPages,
    canPublishVideos,
    canStreamLive,
    hasPagesManagePosts,
    hasGranularPageAccess,
    hasRequiredPageTask,
    pageTokenValid,
    activePageTasks,
    granularScopes,
    missingScopes,
    errorCode,
    capabilityLabel,
    warningMessage,
  };
}
