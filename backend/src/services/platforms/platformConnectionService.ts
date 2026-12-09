import {getFirebaseAdminDb} from '../../config/firebaseAdmin.js';
import type {PlatformConnectionSummary, PlatformId} from '../../types/publishing.js';
import {FACEBOOK_REQUIRED_SCOPES, isMetaApiConfigured} from './facebookPublishingService.js';
import {INSTAGRAM_REQUIRED_SCOPES} from './instagramPublishingService.js';
import {isYouTubeApiConfigured, YOUTUBE_REQUIRED_SCOPES} from './youtubePublishingService.js';

interface RawConnectionDoc {
  platform?: PlatformId;
  accountId?: string;
  accountName?: string;
  connectionStatus?: 'connected' | 'disconnected' | 'expired' | 'revoked' | 'error';
  encryptedAccessToken?: string | null;
}

export async function listUserPlatformConnections(
  userId: string
): Promise<PlatformConnectionSummary[]> {
  const docsByPlatform = new Map<PlatformId, RawConnectionDoc>();

  try {
    const db = getFirebaseAdminDb();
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

  const instagramSummary: PlatformConnectionSummary = {
    platform: 'instagram',
    accountId: instagramDoc?.accountId ?? null,
    accountName: instagramDoc?.accountName ?? null,
    connectionStatus:
      instagramDoc?.connectionStatus === 'connected' && instagramDoc.encryptedAccessToken
        ? 'connected'
        : metaConfigured
          ? 'disconnected'
          : 'integration_pending',
    apiConfigured: metaConfigured,
    requiredScopes: INSTAGRAM_REQUIRED_SCOPES,
    note: metaConfigured
      ? instagramDoc?.connectionStatus === 'connected'
        ? 'Instagram Professional account connected.'
        : 'Meta Graph API is configured; authorize a linked Instagram Business/Creator account.'
      : 'Configure META_APP_ID and META_APP_SECRET on the backend to enable Instagram Reels publishing.',
  };

  return [youtubeSummary, facebookSummary, instagramSummary];
}
