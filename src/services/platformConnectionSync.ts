import type {PlatformAccount, PlatformId} from '../types/app';
import type {BackendPlatformConnectionSummary} from './publishingApiService';

export interface OAuthReturnHint {
  platform: PlatformId;
  status: 'connected' | 'error';
  handle?: string;
  pageCount?: number;
  message?: string;
}

export function parseOAuthReturnSearch(search: string): OAuthReturnHint | null {
  if (!search) return null;
  const params = new URLSearchParams(search);

  const ytStatus = params.get('youtube_oauth');
  if (ytStatus === 'connected' || ytStatus === 'error') {
    return {
      platform: 'youtube',
      status: ytStatus,
      handle: params.get('yt_handle') || undefined,
      message: params.get('oauth_error') || undefined,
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
    };
  }

  const igStatus = params.get('instagram_oauth');
  if (igStatus === 'connected' || igStatus === 'error') {
    return {
      platform: 'instagram',
      status: igStatus,
      handle: params.get('ig_handle') || undefined,
      message: params.get('oauth_error') || undefined,
    };
  }

  return null;
}

export function reconcilePlatformAccountAfterSync(params: {
  platformId: PlatformId;
  fallbackAccount: PlatformAccount;
  backendConnections: BackendPlatformConnectionSummary[] | null;
  backendFetchError: string | null;
  recentOAuthReturn: OAuthReturnHint | null;
}): PlatformAccount {
  const {
    platformId,
    fallbackAccount,
    backendConnections,
    backendFetchError,
    recentOAuthReturn,
  } = params;

  const matchingReturn =
    recentOAuthReturn && recentOAuthReturn.platform === platformId
      ? recentOAuthReturn
      : null;

  const backendConn = backendConnections?.find((c) => c.platform === platformId);
  if (backendConn) {
    const isConnected = backendConn.connectionStatus === 'connected';
    const scopes =
      backendConn.grantedScopes && backendConn.grantedScopes.length > 0
        ? backendConn.grantedScopes
        : backendConn.requiredScopes;
    const note =
      !isConnected && matchingReturn?.status === 'error' && matchingReturn.message
        ? matchingReturn.message
        : !isConnected &&
            matchingReturn?.status === 'connected' &&
            backendConn.connectionStatus === 'disconnected'
          ? `${backendConn.note} (OAuth completed, but the backend could not verify a persisted connection — ensure backend Firestore Admin credentials are configured.)`
          : backendConn.note;
    return {
      ...fallbackAccount,
      accountId: backendConn.accountId,
      profilePictureUrl: backendConn.profilePictureUrl ?? null,
      status: isConnected ? 'connected' : 'disconnected',
      accountHandle:
        isConnected && backendConn.accountName
          ? backendConn.accountName
          : 'Not Connected',
      ...(scopes.length > 0 ? {scopes} : {}),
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
        accountHandle: handleLabel,
        note: backendFetchError
          ? `Connected (${handleLabel}). Backend status refresh failed: ${backendFetchError}`
          : fallbackAccount.note,
      };
    }

    return {
      ...fallbackAccount,
      accountId: null,
      profilePictureUrl: null,
      status: 'disconnected',
      accountHandle: 'Not Connected',
      note:
        matchingReturn.message ||
        'OAuth authorization did not complete. Reconnect in Connected Platforms.',
    };
  }

  if (!fallbackAccount.accountId) {
    return {
      ...fallbackAccount,
      accountId: null,
      profilePictureUrl: null,
      status: 'disconnected',
      accountHandle: 'Not Connected',
      note: 'Connect via official OAuth in Connected Platforms.',
    };
  }

  return fallbackAccount;
}
