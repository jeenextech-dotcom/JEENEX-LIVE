import type {PlatformAccount} from '../types/app';
import type {
  InstagramContentPayload,
  PublishingSourceType,
  VideoFileReference,
} from '../types/publishing';
import {validatePublishingClient} from './mediaValidationService';

export const INSTAGRAM_SERVICE_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
  'pages_show_list',
] as const;

export function getInstagramPreflightStatus(params: {
  sourceType: PublishingSourceType;
  video: VideoFileReference | null;
  account: PlatformAccount;
  content: InstagramContentPayload;
}) {
  const check = validatePublishingClient({
    sourceType: params.sourceType,
    video: params.video,
    platforms: {
      youtube: {id: 'youtube', name: 'YouTube', status: 'disconnected', accountHandle: ''},
      facebook: {id: 'facebook', name: 'Facebook', status: 'disconnected', accountHandle: ''},
      instagram: params.account,
    },
    youtubeContent: {
      enabled: false,
      title: '',
      description: '',
      hashtags: [],
      tags: [],
      privacy: 'public',
    },
    facebookContent: {enabled: false, caption: '', hashtags: [], publishingType: 'video'},
    instagramContent: params.content,
  });

  return check.checks.instagram;
}
