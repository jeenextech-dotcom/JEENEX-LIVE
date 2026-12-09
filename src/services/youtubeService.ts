import type {PlatformAccount} from '../types/app';
import type {
  PublishingSourceType,
  VideoFileReference,
  YouTubeContentPayload,
} from '../types/publishing';
import {validatePublishingClient} from './mediaValidationService';

export const YOUTUBE_SERVICE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
] as const;

export function getYouTubePreflightStatus(params: {
  sourceType: PublishingSourceType;
  video: VideoFileReference | null;
  account: PlatformAccount;
  content: YouTubeContentPayload;
}) {
  const check = validatePublishingClient({
    sourceType: params.sourceType,
    video: params.video,
    platforms: {
      youtube: params.account,
      facebook: {id: 'facebook', name: 'Facebook', status: 'disconnected', accountHandle: ''},
      instagram: {id: 'instagram', name: 'Instagram', status: 'disconnected', accountHandle: ''},
    },
    youtubeContent: params.content,
    facebookContent: {enabled: false, caption: '', hashtags: [], publishingType: 'video'},
    instagramContent: {enabled: false, caption: '', hashtags: [], shareToFeed: true},
  });

  return check.checks.youtube;
}
