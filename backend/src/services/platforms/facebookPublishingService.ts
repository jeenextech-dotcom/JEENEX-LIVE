import {getEnv} from '../../config/env.js';
import {decryptToken} from '../../security/tokenEncryption.js';
import type {
  FacebookContentPayload,
  PlatformPublishOutcome,
  PublishingSourceType,
  VideoFileReference,
} from '../../types/publishing.js';
import {loadUserPlatformConnection} from './youtubePublishingService.js';

export const FACEBOOK_REQUIRED_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'publish_video',
];

export function isMetaApiConfigured(): boolean {
  const env = getEnv();
  return Boolean(env.META_APP_ID && env.META_APP_SECRET);
}

export interface FacebookPublishInput {
  userId: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  content: FacebookContentPayload;
}

export async function publishToFacebook(
  input: FacebookPublishInput
): Promise<PlatformPublishOutcome> {
  if (!input.content.enabled) {
    return {
      platform: 'facebook',
      status: 'not_selected',
      postId: null,
      publishedUrl: null,
      errorCode: null,
      errorMessage: null,
    };
  }

  if (!isMetaApiConfigured()) {
    return {
      platform: 'facebook',
      status: 'integration_pending',
      postId: null,
      publishedUrl: null,
      errorCode: 'META_API_NOT_CONFIGURED',
      errorMessage:
        'Meta Graph API credentials (META_APP_ID and META_APP_SECRET) are not configured on the backend.',
    };
  }

  const connection = await loadUserPlatformConnection(input.userId, 'facebook');
  if (!connection || connection.connectionStatus !== 'connected' || !connection.encryptedAccessToken) {
    return {
      platform: 'facebook',
      status: 'integration_pending',
      postId: null,
      publishedUrl: null,
      errorCode: 'FACEBOOK_PAGE_NOT_CONNECTED',
      errorMessage:
        'No authorized Facebook Page token is stored for this account. Connect your Facebook Page via Meta OAuth to publish.',
    };
  }

  try {
    const pageToken = decryptToken(connection.encryptedAccessToken, {
      aad: `${input.userId}:facebook`,
    });
    if (!pageToken) {
      return {
        platform: 'facebook',
        status: 'integration_pending',
        postId: null,
        publishedUrl: null,
        errorCode: 'FACEBOOK_TOKEN_MISSING',
        errorMessage: 'Facebook Page access token is empty. Reconnect your Facebook Page.',
      };
    }
  } catch {
    return {
      platform: 'facebook',
      status: 'failed',
      postId: null,
      publishedUrl: null,
      errorCode: 'FACEBOOK_TOKEN_DECRYPT_FAILED',
      errorMessage:
        'Stored Facebook Page access token could not be decrypted. Reconnect your Facebook Page.',
    };
  }

  return {
    platform: 'facebook',
    status: 'integration_pending',
    postId: null,
    publishedUrl: null,
    errorCode: 'FACEBOOK_MEDIA_STREAM_REQUIRED',
    errorMessage:
      'Facebook Page token is present, but Meta Graph API resumable video/reel upload requires an active media file stream or temporary media URL.',
  };
}
