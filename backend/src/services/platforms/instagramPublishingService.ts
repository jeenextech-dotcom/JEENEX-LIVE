import {decryptToken} from '../../security/tokenEncryption.js';
import type {
  InstagramContentPayload,
  PlatformPublishOutcome,
  PublishingSourceType,
  VideoFileReference,
} from '../../types/publishing.js';
import {validateTemporaryMediaUrl} from '../media/mediaStorageService.js';
import {isMetaApiConfigured} from './facebookPublishingService.js';
import {loadUserPlatformConnection} from './youtubePublishingService.js';

export const INSTAGRAM_REQUIRED_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
  'pages_show_list',
];

export interface InstagramPublishInput {
  userId: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  content: InstagramContentPayload;
}

export async function publishToInstagram(
  input: InstagramPublishInput
): Promise<PlatformPublishOutcome> {
  if (!input.content.enabled) {
    return {
      platform: 'instagram',
      status: 'not_selected',
      postId: null,
      publishedUrl: null,
      errorCode: null,
      errorMessage: null,
    };
  }

  const tempUrlValidation = validateTemporaryMediaUrl(input.videoFileReference.temporaryMediaUrl);
  if (!tempUrlValidation.valid) {
    return {
      platform: 'instagram',
      status: 'failed',
      postId: null,
      publishedUrl: null,
      errorCode: 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED',
      errorMessage:
        tempUrlValidation.reason ??
        'Instagram Graph API requires a valid temporary public HTTPS video URL.',
    };
  }

  if (!isMetaApiConfigured()) {
    return {
      platform: 'instagram',
      status: 'integration_pending',
      postId: null,
      publishedUrl: null,
      errorCode: 'META_API_NOT_CONFIGURED',
      errorMessage:
        'Meta Graph API credentials (META_APP_ID and META_APP_SECRET) are not configured on the backend.',
    };
  }

  const connection = await loadUserPlatformConnection(input.userId, 'instagram');
  if (!connection || connection.connectionStatus !== 'connected' || !connection.encryptedAccessToken) {
    return {
      platform: 'instagram',
      status: 'integration_pending',
      postId: null,
      publishedUrl: null,
      errorCode: 'INSTAGRAM_ACCOUNT_NOT_CONNECTED',
      errorMessage:
        'No authorized Instagram Professional account token is stored. Connect your Instagram Business/Creator account via Meta OAuth.',
    };
  }

  try {
    const token = decryptToken(connection.encryptedAccessToken, {
      aad: `${input.userId}:instagram`,
    });
    if (!token) {
      return {
        platform: 'instagram',
        status: 'integration_pending',
        postId: null,
        publishedUrl: null,
        errorCode: 'INSTAGRAM_TOKEN_MISSING',
        errorMessage: 'Instagram access token is empty. Reconnect your Instagram account.',
      };
    }
  } catch {
    return {
      platform: 'instagram',
      status: 'failed',
      postId: null,
      publishedUrl: null,
      errorCode: 'INSTAGRAM_TOKEN_DECRYPT_FAILED',
      errorMessage:
        'Stored Instagram access token could not be decrypted. Reconnect your Instagram Professional account.',
    };
  }

  return {
    platform: 'instagram',
    status: 'integration_pending',
    postId: null,
    publishedUrl: null,
    errorCode: 'INSTAGRAM_GRAPH_PUBLISH_PENDING',
    errorMessage:
      'Instagram Graph API Reel container publishing requires Meta App Review approval for instagram_content_publish.',
  };
}
