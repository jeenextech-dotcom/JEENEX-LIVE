import type {
  FacebookContentPayload,
  InstagramContentPayload,
  PlatformId,
  PlatformValidationCheck,
  PublishingSourceType,
  VideoFileReference,
  YouTubeContentPayload,
} from '../../types/publishing.js';
import {validateTemporaryMediaUrl} from '../media/mediaStorageService.js';

export interface ValidatePublishingInput {
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
}

const SUPPORTED_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-m4v',
]);

const SUPPORTED_REELS_MIME_TYPES = new Set(['video/mp4', 'video/quicktime']);

function hasSupportedExtension(fileName: string, allowedExts: string[]): boolean {
  const lower = fileName.trim().toLowerCase();
  return allowedExts.some((ext) => lower.endsWith(ext));
}

function isSupportedVideoMimeOrExt(
  video: VideoFileReference,
  allowedMimes: Set<string>,
  allowedExts: string[]
): boolean {
  const mime = video.mimeType.trim().toLowerCase();
  if (mime && allowedMimes.has(mime)) {
    return true;
  }
  return hasSupportedExtension(video.fileName, allowedExts);
}

function isVerticalVideo(video: VideoFileReference): boolean | null {
  if (typeof video.width === 'number' && typeof video.height === 'number' && video.width > 0 && video.height > 0) {
    return video.height > video.width;
  }
  const ratio = video.aspectRatio?.trim();
  if (!ratio) return null;
  if (ratio === '9:16' || ratio === '4:5' || ratio === '2:3') return true;
  if (ratio === '16:9' || ratio === '1:1' || ratio === '4:3') return false;
  return null;
}

function isVerticalOrSquareVideo(video: VideoFileReference): boolean | null {
  if (typeof video.width === 'number' && typeof video.height === 'number' && video.width > 0 && video.height > 0) {
    return video.height >= video.width;
  }
  const ratio = video.aspectRatio?.trim();
  if (!ratio) return null;
  if (ratio === '9:16' || ratio === '4:5' || ratio === '2:3' || ratio === '1:1') return true;
  if (ratio === '16:9' || ratio === '4:3') return false;
  return null;
}

export function validateYouTubePublishing(
  sourceType: PublishingSourceType,
  video: VideoFileReference,
  content: YouTubeContentPayload
): PlatformValidationCheck {
  if (!content.enabled) {
    return {platform: 'youtube', valid: true, errors: [], warnings: []};
  }

  const errors: string[] = [];
  const warnings: string[] = [];

  if (!video.fileName.trim()) {
    errors.push('Select a recorded or device video file before publishing to YouTube.');
  }

  if (
    !isSupportedVideoMimeOrExt(video, SUPPORTED_VIDEO_MIME_TYPES, ['.mp4', '.mov', '.webm', '.m4v'])
  ) {
    errors.push('YouTube requires MP4, MOV, M4V, or WebM video format.');
  }

  if (video.durationSeconds <= 0) {
    errors.push('Video duration must be greater than 0 seconds.');
  }

  if (sourceType === 'short') {
    if (video.durationSeconds > 180) {
      errors.push('YouTube Shorts maximum duration is 180 seconds (3 minutes).');
    }
    const verticalOrSquare = isVerticalOrSquareVideo(video);
    if (verticalOrSquare === false) {
      errors.push('YouTube Shorts must be vertical (9:16) or square (1:1).');
    } else if (verticalOrSquare === null) {
      warnings.push('Video dimensions were not detected; ensure the clip is vertical or square for Shorts.');
    }
  } else if (video.durationSeconds > 43200) {
    errors.push('YouTube standard video upload limit is 12 hours (43,200 seconds).');
  }

  const titleLen = content.title.trim().length;
  if (titleLen === 0) {
    errors.push('YouTube title is required.');
  } else if (titleLen > 100) {
    errors.push('YouTube title must be 100 characters or fewer.');
  }

  if (content.description.length > 5000) {
    errors.push('YouTube description must be 5,000 characters or fewer.');
  }

  if (content.tags.length > 30) {
    errors.push('YouTube allows up to 30 tags.');
  }
  const tagsTotalChars = content.tags
    .map((t) => t.replace(/^#+/, '').trim())
    .filter(Boolean)
    .join(',').length;
  if (tagsTotalChars > 500) {
    errors.push('YouTube tags combined must be 500 characters or fewer.');
  }

  if (content.publishAt) {
    const publishAtMs = Date.parse(content.publishAt);
    if (Number.isNaN(publishAtMs)) {
      errors.push('YouTube scheduled publishAt must be a valid ISO-8601 date-time string.');
    } else if (publishAtMs < Date.now() + 2 * 60 * 1000) {
      errors.push('YouTube scheduled publish time must be at least 2 minutes in the future.');
    } else if (content.privacy !== 'private') {
      warnings.push(
        'YouTube sets scheduled videos to Private until the scheduled publish time.'
      );
    }
  }

  return {
    platform: 'youtube',
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export function validateFacebookPublishing(
  sourceType: PublishingSourceType,
  video: VideoFileReference,
  content: FacebookContentPayload
): PlatformValidationCheck {
  if (!content.enabled) {
    return {platform: 'facebook', valid: true, errors: [], warnings: []};
  }

  const errors: string[] = [];
  const warnings: string[] = [];

  if (!video.fileName.trim()) {
    errors.push('Select a video file before publishing to Facebook Page.');
  }

  if (video.durationSeconds <= 0) {
    errors.push('Video duration must be greater than 0 seconds.');
  }

  const isReel = sourceType === 'short' || content.publishingType === 'reel';
  if (isReel) {
    if (!isSupportedVideoMimeOrExt(video, SUPPORTED_REELS_MIME_TYPES, ['.mp4', '.mov'])) {
      errors.push('Facebook Reels require MP4 or MOV format.');
    }
    if (video.durationSeconds < 3 || video.durationSeconds > 90) {
      errors.push('Facebook Reels duration must be between 3 and 90 seconds.');
    }
    const vertical = isVerticalVideo(video);
    if (vertical === false) {
      errors.push('Facebook Reels require a vertical aspect ratio (9:16 recommended).');
    } else if (vertical === null) {
      warnings.push('Video dimensions were not detected; verify vertical 9:16 orientation for Facebook Reels.');
    }
  } else {
    if (!isSupportedVideoMimeOrExt(video, SUPPORTED_VIDEO_MIME_TYPES, ['.mp4', '.mov', '.webm', '.m4v'])) {
      errors.push('Facebook Page videos require MP4, MOV, M4V, or WebM format.');
    }
    if (video.durationSeconds > 14400) {
      errors.push('Facebook Page video duration limit is 4 hours (14,400 seconds).');
    }
  }

  if ((content.title?.trim().length ?? 0) > 255) {
    errors.push('Facebook video title must be 255 characters or fewer.');
  }

  if (content.caption.length > 63206) {
    errors.push('Facebook caption exceeds the 63,206 character limit.');
  }

  if (content.publishAt) {
    const publishAtMs = Date.parse(content.publishAt);
    const nowMs = Date.now();
    if (Number.isNaN(publishAtMs)) {
      errors.push('Facebook scheduled publishAt must be a valid ISO-8601 date-time string.');
    } else if (publishAtMs < nowMs + 10 * 60 * 1000) {
      errors.push('Facebook scheduled publish time must be at least 10 minutes in the future.');
    } else if (publishAtMs > nowMs + 29 * 24 * 60 * 60 * 1000) {
      errors.push('Facebook scheduled publish time must be within 29 days.');
    }
  }

  if (!content.caption.trim() && !content.title?.trim()) {
    warnings.push('Adding a Facebook caption or title improves Page post reach.');
  }

  return {
    platform: 'facebook',
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export function validateInstagramPublishing(
  sourceType: PublishingSourceType,
  video: VideoFileReference,
  content: InstagramContentPayload
): PlatformValidationCheck {
  if (!content.enabled) {
    return {platform: 'instagram', valid: true, errors: [], warnings: []};
  }

  const errors: string[] = [];
  const warnings: string[] = [];

  if (!video.fileName.trim()) {
    errors.push('Select a video file before publishing to Instagram.');
  }

  if (!isSupportedVideoMimeOrExt(video, SUPPORTED_REELS_MIME_TYPES, ['.mp4', '.mov'])) {
    errors.push('Instagram Reels Graph API requires MP4 or MOV format.');
  }

  if (video.durationSeconds < 3 || video.durationSeconds > 90) {
    if (sourceType === 'short') {
      errors.push('Instagram Reels duration must be between 3 and 90 seconds.');
    } else {
      errors.push(
        'Instagram Graph API publishes videos as Reels (max 90 seconds). Trim or upload a <= 90s vertical clip for Instagram, or disable Instagram for this long-form upload.'
      );
    }
  }

  const vertical = isVerticalVideo(video);
  if (vertical === false) {
    errors.push('Instagram Reels require a vertical aspect ratio (9:16 recommended, 4:5 minimum).');
  } else if (vertical === null) {
    warnings.push('Video dimensions were not detected; ensure vertical 9:16 framing for Instagram Reels.');
  }

  const fullCaption = [
    content.caption.trim(),
    content.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' '),
  ]
    .filter(Boolean)
    .join(' ');

  if (fullCaption.length > 2200) {
    errors.push('Instagram Reel caption plus hashtags must be 2,200 characters or fewer.');
  }

  const providedTempUrl = video.temporaryMediaUrl?.trim();
  if (providedTempUrl) {
    const tempUrlCheck = validateTemporaryMediaUrl(providedTempUrl);
    if (!tempUrlCheck.valid) {
      errors.push(
        `Instagram Graph API requires a public HTTPS temporary media URL: ${tempUrlCheck.reason}`
      );
    }
  }

  return {
    platform: 'instagram',
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export function validateMultiPlatformPublishing(
  input: ValidatePublishingInput
): {
  valid: boolean;
  enabledPlatforms: PlatformId[];
  checks: Record<PlatformId, PlatformValidationCheck>;
} {
  const youtube = validateYouTubePublishing(
    input.sourceType,
    input.videoFileReference,
    input.youtubeContent
  );
  const facebook = validateFacebookPublishing(
    input.sourceType,
    input.videoFileReference,
    input.facebookContent
  );
  const instagram = validateInstagramPublishing(
    input.sourceType,
    input.videoFileReference,
    input.instagramContent
  );

  const enabledPlatforms: PlatformId[] = [];
  if (input.youtubeContent.enabled) enabledPlatforms.push('youtube');
  if (input.facebookContent.enabled) enabledPlatforms.push('facebook');
  if (input.instagramContent.enabled) enabledPlatforms.push('instagram');

  const valid =
    enabledPlatforms.length > 0 &&
    (!input.youtubeContent.enabled || youtube.valid) &&
    (!input.facebookContent.enabled || facebook.valid) &&
    (!input.instagramContent.enabled || instagram.valid);

  return {
    valid,
    enabledPlatforms,
    checks: {
      youtube,
      facebook,
      instagram,
    },
  };
}
