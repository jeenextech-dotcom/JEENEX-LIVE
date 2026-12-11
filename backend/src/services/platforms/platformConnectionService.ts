import {getFirebaseAdminDb} from '../../config/firebaseAdmin.js';
import type {PlatformConnectionSummary, PlatformId} from '../../types/publishing.js';
import {FACEBOOK_REQUIRED_SCOPES, isMetaApiConfigured} from './facebookPublishingService.js';
import {isInstagramOAuthConfigured} from './instagramOAuthService.js';
import {INSTAGRAM_REQUIRED_SCOPES} from './instagramPublishingService.js';
import {isYouTubeApiConfigured, YOUTUBE_REQUIRED_SCOPES} from './youtubePublishingService.js';

interface RawConnectionDoc {
  platform?: PlatformId;
  accountId?: string | null;
  accountName?: string | null;
  connectionStatus?: 'connected' | 'disconnected' | 'expired' | 'revoked' | 'error';
  encryptedAccessToken?: string | null;
  tokenExpiry?: string | null;
}

export async function listUserPlatformConnections(
  userId: string
): Promise<PlatformConnectionSummary[]> {
  const docsByPlatform = new Map<PlatformId, RawConnectionDoc>();

  try {
    const db = getFirebaseAdminDb();
    const deterministicIgSnap = await db
      .collection('platform_connections')
      .doc(`${userId}_instagram`)
      .get();
    if (deterministicIgSnap.exists) {
      const igData = deterministicIgSnap.data() as RawConnectionDoc;
      docsByPlatform.set('instagram', {...igData, platform: 'instagram'});
    }

    const snap = await db
      .collection('platform_connections')
      .where('userId', '==', userId)
      .get();
    for (const doc of snap.docs) {
      const data = doc.data() as RawConnectionDoc;
      if (data.platform && !docsByPlatform.has(data.platform)) {
        docsByPlatform.set(data.platform, data);
      }
    }
  } catch {
    // Firebase Admin may not be initialized in unit/local preview mode; fall back honestly to disconnected/integration_pending
  }

  const youtubeDoc = docsByPlatform.get('youtube');
  const facebookDoc = docsByPlatform.get('facebook');
  const instagramDoc = docsByPlatform.get('instagram');

  const ytConfigured = isYouTubeApiConfigured();
  const metaConfigured = isMetaApiConfigured();
  const igConfigured = isInstagramOAuthConfigured();

  const youtubeSummary: PlatformConnectionSummary = {
    platform: 'youtube',
    accountId: youtubeDoc?.accountId ?? null,
    accountName: youtubeDoc?.accountName ?? null,
    connectionStatus:
      youtubeDoc?.connectionStatus === 'connected' && youtubeDoc.encryptedAccessToken
        ? 'connected'
        : ytConfigured
          ? 'disconnected'
          : 'integration_pending',
    apiConfigured: ytConfigured,
    requiredScopes: YOUTUBE_REQUIRED_SCOPES,
    note: ytConfigured
      ? youtubeDoc?.connectionStatus === 'connected'
        ? 'YouTube channel connected.'
        : 'YouTube Data API v3 is configured; authorize a YouTube channel via Google OAuth.'
      : 'Configure YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET on the backend to enable live/video uploads.',
  };

  const facebookSummary: PlatformConnectionSummary = {
    platform: 'facebook',
    accountId: facebookDoc?.accountId ?? null,
    accountName: facebookDoc?.accountName ?? null,
    connectionStatus:
      facebookDoc?.connectionStatus === 'connected' && facebookDoc.encryptedAccessToken
        ? 'connected'
        : metaConfigured
          ? 'disconnected'
          : 'integration_pending',
    apiConfigured: metaConfigured,
    requiredScopes: FACEBOOK_REQUIRED_SCOPES,
    note: metaConfigured
      ? facebookDoc?.connectionStatus === 'connected'
        ? 'Facebook Page connected.'
        : 'Meta Graph API is configured; authorize a Facebook Page via Meta Login.'
      : 'Configure META_APP_ID and META_APP_SECRET on the backend to enable Facebook Page publishing.',
  };

  const igTokenExpiryMs = instagramDoc?.tokenExpiry
    ? Date.parse(instagramDoc.tokenExpiry)
    : Number.NaN;
  const igTokenExpired =
    !Number.isNaN(igTokenExpiryMs) && igTokenExpiryMs <= Date.now();
  const igHasToken = Boolean(
    instagramDoc?.connectionStatus === 'connected' &&
      instagramDoc.encryptedAccessToken &&
      !igTokenExpired
  );

  const instagramSummary: PlatformConnectionSummary = {
    platform: 'instagram',
    accountId: igHasToken ? (instagramDoc?.accountId ?? null) : null,
    accountName: igHasToken ? (instagramDoc?.accountName ?? null) : null,
    connectionStatus: igHasToken
      ? 'connected'
      : igTokenExpired
        ? 'expired'
        : igConfigured
          ? 'disconnected'
          : 'integration_pending',
    apiConfigured: igConfigured,
    requiredScopes: INSTAGRAM_REQUIRED_SCOPES,
    note: igHasToken
      ? `Connected via Instagram Business Login (${instagramDoc?.accountName ?? 'Professional'}).`
      : igTokenExpired
        ? 'Instagram OAuth access token has expired. Reconnect your Instagram Professional account.'
        : igConfigured
          ? 'Instagram Business Login is configured; authorize your Instagram Professional account.'
          : 'Configure META_APP_ID and META_APP_SECRET (or INSTAGRAM_APP_ID / INSTAGRAM_APP_SECRET) on the backend to enable Instagram OAuth.',
  };

  return [youtubeSummary, facebookSummary, instagramSummary];
}
