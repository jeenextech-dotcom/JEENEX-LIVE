import type {PlatformAccount} from '../types/app';
import type {
  FacebookContentPayload,
  PublishingSourceType,
  VideoFileReference,
} from '../types/publishing';
import {validatePublishingClient} from './mediaValidationService';

export const FACEBOOK_SERVICE_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'publish_video',
] as const;

export function getFacebookPreflightStatus(params: {
  sourceType: PublishingSourceType;
  video: VideoFileReference | null;
  account: PlatformAccount;
  content: FacebookContentPayload;
}) {
  const check = validatePublishingClient({
    sourceType: params.sourceType,
    video: params.video,
    platforms: {
      youtube: {id: 'youtube', name: 'YouTube', status: 'disconnected', accountHandle: ''},
      facebook: params.account,
      instagram: {id: 'instagram', name: 'Instagram', status: 'disconnected', accountHandle: ''},
    },
    youtubeContent: {
      enabled: false,
      title: '',
      description: '',
      hashtags: [],
      tags: [],
      privacy: 'public',
    },
    facebookContent: params.content,
    instagramContent: {enabled: false, caption: '', hashtags: [], shareToFeed: true},
  });

  return check.checks.facebook;
}
