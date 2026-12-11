import {getEnv} from '../../config/env.js';
import {getFirebaseAdminDb} from '../../config/firebaseAdmin.js';
import {decryptToken} from '../../security/tokenEncryption.js';
import type {
  PlatformPublishOutcome,
  PublishingSourceType,
  VideoFileReference,
  YouTubeContentPayload,
} from '../../types/publishing.js';

export const YOUTUBE_REQUIRED_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
];

export function isYouTubeApiConfigured(): boolean {
  const env = getEnv();
  return Boolean(env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET);
}

export interface PlatformConnectionDoc {
  accountId?: string;
  accountName?: string;
  connectionStatus?: string;
  encryptedAccessToken?: string | null;
  tokenExpiry?: string | null;
  grantedScopes?: string[];
  apiHost?: 'facebook' | 'instagram';
}

export async function loadUserPlatformConnection(
  userId: string,
  platform: 'youtube' | 'facebook' | 'instagram'
): Promise<PlatformConnectionDoc | null> {
  try {
    const db = getFirebaseAdminDb();
    const doc = await db.collection('platform_connections').doc(`${userId}_${platform}`).get();
    if (doc.exists) {
      return (doc.data() as PlatformConnectionDoc) ?? null;
    }
    const querySnap = await db
      .collection('platform_connections')
      .where('userId', '==', userId)
      .where('platform', '==', platform)
      .limit(1)
      .get();
    const firstDoc = querySnap.docs[0];
    if (!firstDoc) {
      return null;
    }
    return (firstDoc.data() as PlatformConnectionDoc) ?? null;
  } catch {
    return null;
  }
}

export interface YouTubePublishInput {
  userId: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  content: YouTubeContentPayload;
}

export async function publishToYouTube(
  input: YouTubePublishInput
): Promise<PlatformPublishOutcome> {
  if (!input.content.enabled) {
    return {
      platform: 'youtube',
      status: 'not_selected',
      postId: null,
      publishedUrl: null,
      errorCode: null,
      errorMessage: null,
    };
  }

  if (!isYouTubeApiConfigured()) {
    return {
      platform: 'youtube',
      status: 'integration_pending',
      postId: null,
      publishedUrl: null,
      errorCode: 'YOUTUBE_API_NOT_CONFIGURED',
      errorMessage:
        'YouTube Data API v3 OAuth credentials (YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET) are not configured on the backend.',
    };
  }

  const connection = await loadUserPlatformConnection(input.userId, 'youtube');
  if (!connection || connection.connectionStatus !== 'connected' || !connection.encryptedAccessToken) {
    return {
      platform: 'youtube',
      status: 'integration_pending',
      postId: null,
      publishedUrl: null,
      errorCode: 'YOUTUBE_CHANNEL_NOT_CONNECTED',
      errorMessage:
        'No authorized YouTube channel token is stored for this account. Connect your YouTube channel via Google OAuth to publish.',
    };
  }

  let accessToken: string;
  try {
    accessToken = decryptToken(connection.encryptedAccessToken, {
      aad: `${input.userId}:youtube`,
    });
  } catch {
    return {
      platform: 'youtube',
      status: 'failed',
      postId: null,
      publishedUrl: null,
      errorCode: 'YOUTUBE_TOKEN_DECRYPT_FAILED',
      errorMessage:
        'Stored YouTube access token could not be decrypted. Reconnect your YouTube channel.',
    };
  }

  if (!accessToken) {
    return {
      platform: 'youtube',
      status: 'integration_pending',
      postId: null,
      publishedUrl: null,
      errorCode: 'YOUTUBE_TOKEN_MISSING',
      errorMessage: 'YouTube OAuth access token is empty. Reconnect your YouTube channel.',
    };
  }

  // Real binary stream upload requires an uploaded video binary stream or temporary signed URL
  // transferred via YouTube Data API v3 resumable upload endpoint. Never fabricate post IDs.
  return {
    platform: 'youtube',
    status: 'integration_pending',
    postId: null,
    publishedUrl: null,
    errorCode: 'YOUTUBE_RESUMABLE_STREAM_REQUIRED',
    errorMessage:
      'YouTube OAuth session is ready, but direct video binary streaming to youtube.googleapis.com/upload/youtube/v3/videos requires configuring a temporary media upload stream.',
  };
}
