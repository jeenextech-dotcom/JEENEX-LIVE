import {
  assertFirestoreReadyInProduction,
  getFirebaseAdminDb,
  getFirebaseAdminStatus,
} from '../../config/firebaseAdmin.js';
import type {
  FacebookGranularScopeEntry,
  PlatformConnectionSummary,
  PlatformId,
} from '../../types/publishing.js';
import {AppError} from '../../utils/errors.js';
import {logger} from '../../utils/logger.js';
import {
  buildFacebookConnectionSummary,
  getDefaultFacebookConnectionStore,
  type FacebookOAuthScopeMode,
} from './facebookOAuthService.js';
import {
  getDefaultInstagramConnectionStore,
  isInstagramOAuthConfigured,
} from './instagramOAuthService.js';
import {INSTAGRAM_REQUIRED_SCOPES} from './instagramPublishingService.js';
import {isYouTubeApiConfigured, YOUTUBE_REQUIRED_SCOPES} from './youtubePublishingService.js';
import {
  buildYouTubeConnectionSummary,
  getDefaultYouTubeConnectionStore,
} from './youtubeOAuthService.js';

interface RawConnectionDoc {
  platform?: PlatformId;
  accountId?: string | null;
  accountName?: string | null;
  profilePictureUrl?: string | null;
  pages?: Array<{pageId?: string; tasks?: string[]}> | null;
  connectionStatus?: 'connected' | 'disconnected' | 'expired' | 'revoked' | 'error';
  encryptedAccessToken?: string | null;
  encryptedRefreshToken?: string | null;
  tokenExpiry?: string | null;
  grantedScopes?: string[];
  declinedScopes?: string[];
  debugTokenScopes?: string[];
  granularScopes?: FacebookGranularScopeEntry[];
  activePageTasks?: string[];
  pageTokenScopes?: string[];
  pageTokenValid?: boolean | null;
  permissionsCheckedAt?: string | null;
  oauthAuthMode?: FacebookOAuthScopeMode | null;
}

export async function listUserPlatformConnections(
  userId: string
): Promise<PlatformConnectionSummary[]> {
  if (!getFirebaseAdminStatus().firestoreReady) {
    assertFirestoreReadyInProduction();
    const [ytSummary, fbSummary, igSummary] = await Promise.all([
      getDefaultYouTubeConnectionStore().getYouTubeConnectionSummary(userId),
      getDefaultFacebookConnectionStore().getFacebookConnectionSummary(userId),
      getDefaultInstagramConnectionStore().getInstagramConnectionSummary(userId),
    ]);
    return [
      {
        ...ytSummary,
        apiConfigured: isYouTubeApiConfigured(),
        requiredScopes: YOUTUBE_REQUIRED_SCOPES,
      },
      fbSummary,
      {
        ...igSummary,
        requiredScopes: INSTAGRAM_REQUIRED_SCOPES,
      },
    ];
  }

  const docsByPlatform = new Map<PlatformId, RawConnectionDoc>();

  try {
    const db = getFirebaseAdminDb();
    const [deterministicIgSnap, deterministicYtSnap, deterministicFbSnap] =
      await Promise.all([
        db.collection('platform_connections').doc(`${userId}_instagram`).get(),
        db.collection('platform_connections').doc(`${userId}_youtube`).get(),
        db.collection('platform_connections').doc(`${userId}_facebook`).get(),
      ]);
    if (deterministicIgSnap.exists) {
      const igData = deterministicIgSnap.data() as RawConnectionDoc;
      docsByPlatform.set('instagram', {...igData, platform: 'instagram'});
    }
    if (deterministicYtSnap.exists) {
      const ytData = deterministicYtSnap.data() as RawConnectionDoc;
      docsByPlatform.set('youtube', {...ytData, platform: 'youtube'});
    }
    if (deterministicFbSnap.exists) {
      const fbData = deterministicFbSnap.data() as RawConnectionDoc;
      docsByPlatform.set('facebook', {...fbData, platform: 'facebook'});
    }

    if (docsByPlatform.size < 3) {
      try {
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
      } catch (legacyQueryError) {
        logger.warn('Legacy platform_connections query failed; using deterministic records', {
          userId,
          message:
            legacyQueryError instanceof Error
              ? legacyQueryError.message
              : 'Unknown Firestore error',
        });
      }
    }
  } catch (error) {
    logger.error('Failed to read platform_connections from Firestore', {
      userId,
      message: error instanceof Error ? error.message : 'Unknown Firestore error',
    });
    throw new AppError(
      'Unable to read connected platform status from Firestore.',
      {
        statusCode: 503,
        code: 'PLATFORM_CONNECTIONS_READ_FAILED',
        expose: true,
      }
    );
  }

  const youtubeDoc = docsByPlatform.get('youtube');
  const facebookDoc = docsByPlatform.get('facebook');
  const instagramDoc = docsByPlatform.get('instagram');

  const igConfigured = isInstagramOAuthConfigured();

  const ytSummary = buildYouTubeConnectionSummary(youtubeDoc);
  const youtubeSummary: PlatformConnectionSummary = {
    ...ytSummary,
    apiConfigured: isYouTubeApiConfigured(),
    requiredScopes: YOUTUBE_REQUIRED_SCOPES,
  };

  const facebookSummary: PlatformConnectionSummary =
    buildFacebookConnectionSummary(facebookDoc);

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
      ? `Connected via Instagram Unified Login (${instagramDoc?.accountName ?? 'Professional'}).`
      : igTokenExpired
        ? 'Instagram OAuth access token has expired. Reconnect your Instagram Professional account.'
        : igConfigured
          ? 'Instagram API with Unified Login is configured; authorize your Instagram Professional account.'
          : 'Configure META_APP_ID, META_APP_SECRET, and META_LOGIN_CONFIG_ID on the backend to enable Instagram Unified Login.',
  };

  return [youtubeSummary, facebookSummary, instagramSummary];
}
