import type {PlatformAccount, PlatformId} from '../types/app';
import type {
  FacebookContentPayload,
  InstagramContentPayload,
  PlatformValidationCheck,
  PublishingSourceType,
  ThumbnailReference,
  VideoFileReference,
  YouTubeContentPayload,
} from '../types/publishing';
import {validateScheduledPublishTime} from '../utils/scheduleTimezone';
import {
  FACEBOOK_DESCRIPTION_API_MAX_CHARS,
  FACEBOOK_DESCRIPTION_UI_MAX_CHARS,
  FACEBOOK_TITLE_MAX_CHARS,
  INSTAGRAM_CAPTION_MAX_CHARS,
  YOUTUBE_DESCRIPTION_MAX_CHARS,
  YOUTUBE_TAGS_MAX_COUNT,
  YOUTUBE_TAGS_TOTAL_MAX_CHARS,
  YOUTUBE_TITLE_MAX_CHARS,
} from '../utils/uploadFormCopyAll';
import {getFacebookPermissionSummary} from './platformConnectionSync';

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
]);

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
}

export function formatDurationLabel(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function computeAspectRatioLabel(
  width?: number | null,
  height?: number | null
): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const ratio = width / height;
  if (Math.abs(ratio - 9 / 16) < 0.08) return '9:16';
  if (Math.abs(ratio - 16 / 9) < 0.08) return '16:9';
  if (Math.abs(ratio - 4 / 5) < 0.06) return '4:5';
  if (Math.abs(ratio - 1) < 0.06) return '1:1';
  if (Math.abs(ratio - 4 / 3) < 0.06) return '4:3';
  return height > width ? '9:16' : '16:9';
}

export async function extractVideoMetadataFromFile(file: File): Promise<{
  reference: VideoFileReference;
  previewObjectUrl: string;
  file: File;
}> {
  const previewObjectUrl = URL.createObjectURL(file);

  const metadata = await new Promise<{
    durationSeconds: number;
    width: number | null;
    height: number | null;
  }>((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    const cleanup = () => {
      video.removeAttribute('src');
      video.load();
    };
    const timeout = window.setTimeout(() => {
      cleanup();
      resolve({durationSeconds: 0, width: null, height: null});
    }, 5000);

    video.onloadedmetadata = () => {
      window.clearTimeout(timeout);
      const durationSeconds = Number.isFinite(video.duration)
        ? Math.max(1, Math.round(video.duration))
        : 0;
      const width = video.videoWidth > 0 ? video.videoWidth : null;
      const height = video.videoHeight > 0 ? video.videoHeight : null;
      cleanup();
      resolve({durationSeconds, width, height});
    };

    video.onerror = () => {
      window.clearTimeout(timeout);
      cleanup();
      resolve({durationSeconds: 0, width: null, height: null});
    };

    video.src = previewObjectUrl;
  });

  const aspectRatio = computeAspectRatioLabel(metadata.width, metadata.height);

  return {
    previewObjectUrl,
    file,
    reference: {
      fileName: file.name,
      mimeType: file.type || 'video/mp4',
      fileSizeBytes: file.size,
      durationSeconds: metadata.durationSeconds,
      width: metadata.width,
      height: metadata.height,
      aspectRatio,
      storageProvider: 'local_device_reference',
      temporaryMediaUrl: null,
    },
  };
}

export async function extractImageDimensionsFromFile(file: File): Promise<{
  reference: ThumbnailReference;
  previewObjectUrl: string;
  file: File;
}> {
  const previewObjectUrl = URL.createObjectURL(file);
  const dims = await new Promise<{width: number | null; height: number | null}>((resolve) => {
    const img = new Image();
    img.onload = () => resolve({width: img.naturalWidth || null, height: img.naturalHeight || null});
    img.onerror = () => resolve({width: null, height: null});
    img.src = previewObjectUrl;
  });

  return {
    previewObjectUrl,
    file,
    reference: {
      fileName: file.name,
      mimeType: file.type || 'image/jpeg',
      width: dims.width,
      height: dims.height,
    },
  };
}

export async function normalizeThumbnailForPlatform(
  file: File,
  options: {
    targetMime: 'image/jpeg' | 'image/png' | 'image/webp';
    maxBytes: number;
    maxWidth?: number;
    maxHeight?: number;
  }
): Promise<File> {
  const isSameMime = file.type.toLowerCase() === options.targetMime;
  if (
    isSameMime &&
    file.size > 0 &&
    file.size <= options.maxBytes &&
    !options.maxWidth &&
    !options.maxHeight
  ) {
    return file;
  }

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return file;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const loaded = await new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = objectUrl;
    });

    if (!loaded || loaded.naturalWidth <= 0 || loaded.naturalHeight <= 0) {
      return file;
    }

    const maxW = options.maxWidth ?? loaded.naturalWidth;
    const maxH = options.maxHeight ?? loaded.naturalHeight;
    const needsResize = loaded.naturalWidth > maxW || loaded.naturalHeight > maxH;
    if (isSameMime && file.size <= options.maxBytes && !needsResize) {
      return file;
    }

    const baseScale = Math.min(1, maxW / loaded.naturalWidth, maxH / loaded.naturalHeight);
    let targetW = Math.max(1, Math.round(loaded.naturalWidth * baseScale));
    let targetH = Math.max(1, Math.round(loaded.naturalHeight * baseScale));

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;

    const ext =
      options.targetMime === 'image/png'
        ? 'png'
        : options.targetMime === 'image/webp'
          ? 'webp'
          : 'jpg';
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'thumbnail';

    const renderBlob = (w: number, h: number, mime: string, quality: number) =>
      new Promise<Blob | null>((resolve) => {
        canvas.width = w;
        canvas.height = h;
        if (mime === 'image/jpeg') {
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, w, h);
        } else {
          ctx.clearRect(0, 0, w, h);
        }
        ctx.drawImage(loaded, 0, 0, w, h);
        canvas.toBlob((blob) => resolve(blob), mime, quality);
      });

    // Try progressive quality and slight dimension downscaling if image still exceeds maxBytes
    const qualities =
      options.targetMime === 'image/png' ? [0.92] : [0.9, 0.8, 0.68, 0.55];
    let bestBlob: Blob | null = null;

    for (let scaleAttempt = 0; scaleAttempt < 3; scaleAttempt += 1) {
      const w = Math.max(1, Math.round(targetW * Math.pow(0.78, scaleAttempt)));
      const h = Math.max(1, Math.round(targetH * Math.pow(0.78, scaleAttempt)));

      for (const q of qualities) {
        const mime =
          options.targetMime === 'image/png' && scaleAttempt > 0
            ? 'image/jpeg'
            : options.targetMime;
        const blob = await renderBlob(w, h, mime, q);
        if (blob && blob.size > 0) {
          bestBlob = blob;
          if (blob.size <= options.maxBytes) {
            const finalExt = mime === 'image/jpeg' ? 'jpg' : ext;
            return new File([blob], `${baseName}.${finalExt}`, {type: mime});
          }
        }
      }
    }

    if (bestBlob && bestBlob.size < file.size) {
      return new File([bestBlob], `${baseName}.${ext}`, {
        type: bestBlob.type || options.targetMime,
      });
    }
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function validateTemporaryMediaUrlClient(rawUrl: string | null | undefined): {
  valid: boolean;
  reason: string | null;
} {
  const trimmed = rawUrl?.trim() ?? '';
  if (!trimmed) {
    return {valid: false, reason: 'Public HTTPS temporary media URL is required for Instagram.'};
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {valid: false, reason: 'Temporary media URL must be a valid URL.'};
  }
  if (parsed.protocol !== 'https:') {
    return {valid: false, reason: 'Temporary media URL must use HTTPS.'};
  }
  if (parsed.username || parsed.password) {
    return {valid: false, reason: 'Temporary media URL cannot include credentials.'};
  }
  const host = parsed.hostname.toLowerCase();
  if (
    BLOCKED_HOSTS.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\.|^10\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return {valid: false, reason: 'Private or local addresses are not allowed for media URLs.'};
  }
  return {valid: true, reason: null};
}

export function validatePublishingClient(params: {
  sourceType: PublishingSourceType;
  video: VideoFileReference | null;
  platforms: Record<PlatformId, PlatformAccount>;
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
}): {
  valid: boolean;
  enabledPlatforms: PlatformId[];
  checks: Record<PlatformId, PlatformValidationCheck>;
} {
  const {
    sourceType,
    video,
    platforms,
    youtubeContent,
    facebookContent,
    instagramContent,
  } = params;

  const isVertical =
    video?.width && video?.height
      ? video.height > video.width
      : video?.aspectRatio === '9:16' || video?.aspectRatio === '4:5';
  const isVerticalOrSquare =
    video?.width && video?.height
      ? video.height >= video.width
      : video?.aspectRatio === '9:16' ||
        video?.aspectRatio === '4:5' ||
        video?.aspectRatio === '1:1';

  const checks: Record<PlatformId, PlatformValidationCheck> = {
    youtube: {platform: 'youtube', valid: true, errors: [], warnings: []},
    facebook: {platform: 'facebook', valid: true, errors: [], warnings: []},
    instagram: {platform: 'instagram', valid: true, errors: [], warnings: []},
  };

  if (youtubeContent.enabled) {
    const errs = checks.youtube.errors;
    const warns = checks.youtube.warnings;
    if (!video) errs.push('Select a video file before publishing to YouTube.');
    if (video && video.durationSeconds <= 0) {
      errs.push('Video duration could not be verified (> 0s required).');
    }
    if (sourceType === 'short') {
      if (video && video.durationSeconds > 180) {
        errs.push('YouTube Shorts limit is 180 seconds (3 minutes).');
      }
      if (video && video.width && video.height && !isVerticalOrSquare) {
        errs.push('YouTube Shorts require vertical (9:16) or square (1:1) framing.');
      }
    }
    if (!youtubeContent.title.trim()) errs.push('YouTube title is required.');
    if (youtubeContent.title.length > YOUTUBE_TITLE_MAX_CHARS) {
      errs.push('YouTube title must be 100 characters or fewer.');
    }
    if (youtubeContent.description.length > YOUTUBE_DESCRIPTION_MAX_CHARS) {
      errs.push('YouTube description cannot exceed 5,000 characters.');
    }
    if (youtubeContent.tags.length > YOUTUBE_TAGS_MAX_COUNT) {
      errs.push('YouTube allows a maximum of 30 tags.');
    }
    if (youtubeContent.tags.join(',').length > YOUTUBE_TAGS_TOTAL_MAX_CHARS) {
      errs.push('YouTube tags combined cannot exceed 500 characters.');
    }
    if (youtubeContent.publishAt) {
      const schedCheck = validateScheduledPublishTime(youtubeContent.publishAt, {
        hasYouTube: true,
      });
      if (!schedCheck.valid) {
        errs.push(...schedCheck.errors);
      } else if (youtubeContent.privacy !== 'private') {
        warns.push(
          'YouTube requires scheduled uploads to stay Private until the scheduled publishAt time.'
        );
      }
    }
    if (platforms.youtube.status !== 'connected') {
      warns.push('YouTube OAuth channel not yet authorized; publish will mark Integration Pending.');
    }
    checks.youtube.valid = errs.length === 0;
  }

  if (facebookContent.enabled) {
    const errs = checks.facebook.errors;
    const warns = checks.facebook.warnings;
    if (!video) errs.push('Select a video file before publishing to Facebook Page.');
    if ((facebookContent.title?.length ?? 0) > FACEBOOK_TITLE_MAX_CHARS) {
      errs.push('Facebook title cannot exceed 255 characters.');
    }
    if (facebookContent.caption.length > FACEBOOK_DESCRIPTION_API_MAX_CHARS) {
      errs.push('Facebook description cannot exceed the 63,206 character Graph API limit.');
    } else if (facebookContent.caption.length > FACEBOOK_DESCRIPTION_UI_MAX_CHARS) {
      warns.push('Facebook description exceeds the recommended 8,000 character display length.');
    }
    const isReel = sourceType === 'short' || facebookContent.publishingType === 'reel';
    if (video && isReel) {
      if (video.durationSeconds < 3 || video.durationSeconds > 90) {
        errs.push('Facebook Reels duration must be between 3 and 90 seconds.');
      }
      if (video.width && video.height && !isVertical) {
        errs.push('Facebook Reels require a vertical 9:16 aspect ratio.');
      }
    }
    if (facebookContent.publishAt) {
      const schedCheck = validateScheduledPublishTime(facebookContent.publishAt, {
        hasFacebook: true,
      });
      if (!schedCheck.valid) {
        errs.push(...schedCheck.errors);
      }
    }
    if (platforms.facebook.status !== 'connected') {
      warns.push('Facebook Page OAuth not yet authorized; publish will mark Integration Pending.');
    } else if (
      Array.isArray(platforms.facebook.scopes) ||
      Boolean(platforms.facebook.facebookCapabilities)
    ) {
      const fbPerms = getFacebookPermissionSummary(platforms.facebook);
      if (!fbPerms.canPublishVideos) {
        const errCode = fbPerms.errorCode ?? 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED';
        errs.push(
          `[${errCode}] ${fbPerms.warningMessage ?? 'Connected Facebook Page is missing pages_manage_posts permission for Video & Reels publishing.'}`
        );
      }
    }
    checks.facebook.valid = errs.length === 0;
  }

  if (instagramContent.enabled) {
    const errs = checks.instagram.errors;
    const warns = checks.instagram.warnings;
    if (!video) errs.push('Select a video file before publishing to Instagram.');
    if (video) {
      if (video.durationSeconds < 3 || video.durationSeconds > 90) {
        errs.push(
          sourceType === 'short'
            ? 'Instagram Reels duration must be between 3 and 90 seconds.'
            : 'Instagram publishes videos as Reels (3–90s max). Upload a <= 90s vertical clip or uncheck Instagram.'
        );
      }
      if (video.width && video.height && !isVertical) {
        errs.push('Instagram Reels require a vertical aspect ratio (9:16 recommended).');
      }
      const normalizedMime = (video.mimeType || '').split(';')[0]?.trim().toLowerCase() ?? '';
      const lowerName = (video.fileName || '').trim().toLowerCase();
      const isSupportedContainer =
        normalizedMime === 'video/mp4' ||
        normalizedMime === 'video/x-m4v' ||
        normalizedMime === 'video/quicktime' ||
        lowerName.endsWith('.mp4') ||
        lowerName.endsWith('.m4v') ||
        lowerName.endsWith('.mov');
      if (!isSupportedContainer) {
        errs.push('Instagram Reels require an MP4 or MOV video file.');
      }
    }
    const fullCaption = [instagramContent.caption.trim(), instagramContent.hashtags.join(' ')]
      .filter(Boolean)
      .join(' ');
    if (fullCaption.length > INSTAGRAM_CAPTION_MAX_CHARS) {
      errs.push('Instagram caption cannot exceed 2,200 characters.');
    }
    if (instagramContent.publishAt) {
      const schedCheck = validateScheduledPublishTime(instagramContent.publishAt, {
        hasInstagram: true,
      });
      if (!schedCheck.valid) {
        errs.push(...schedCheck.errors);
      }
      const mode =
        instagramContent.scheduleFallback ??
        (instagramContent.temporaryMediaUrl?.trim() || video?.storageProvider === 'local_device_reference'
          ? 'auto'
          : 'reminder');
      const trimmedTempUrl = instagramContent.temporaryMediaUrl?.trim() ?? '';
      const hasLocalVideoFile = Boolean(
        video &&
          video.fileName &&
          (video.storageProvider === 'local_device_reference' || video.deviceMediaId)
      );
      if (mode === 'auto') {
        if (trimmedTempUrl) {
          const urlCheck = validateTemporaryMediaUrlClient(trimmedTempUrl);
          if (!urlCheck.valid) {
            errs.push(
              urlCheck.reason ??
                'Public HTTPS video URL is invalid for automatic Instagram scheduling.'
            );
          }
        } else if (!hasLocalVideoFile) {
          errs.push(
            'Select a local device video (<= 512 MB MP4/MOV) or enter a public HTTPS video URL for automatic Instagram scheduling, or switch to Scheduled Reminder.'
          );
        }
      }
    }
    if (platforms.instagram.status !== 'connected') {
      warns.push('Instagram Professional account not yet authorized; publish will mark Integration Pending.');
    }
    checks.instagram.valid = errs.length === 0;
  }

  const enabledPlatforms: PlatformId[] = [];
  if (youtubeContent.enabled) enabledPlatforms.push('youtube');
  if (facebookContent.enabled) enabledPlatforms.push('facebook');
  if (instagramContent.enabled) enabledPlatforms.push('instagram');

  const valid =
    enabledPlatforms.length > 0 &&
    (!youtubeContent.enabled || checks.youtube.valid) &&
    (!facebookContent.enabled || checks.facebook.valid) &&
    (!instagramContent.enabled || checks.instagram.valid);

  return {valid, enabledPlatforms, checks};
}
