import type {LiveAspectRatio, PlatformId} from './app';

export type PublishingSourceType = 'live_recording' | 'video' | 'short';

export type ScheduleMode = 'immediate' | 'scheduled';

export type PlatformScheduleType =
  | 'native'
  | 'backend_scheduler'
  | 'manual_reminder'
  | 'none';

export type PlatformPublishStatus =
  | 'not_selected'
  | 'draft'
  | 'waiting'
  | 'scheduled'
  | 'reminder_pending'
  | 'uploading'
  | 'processing'
  | 'published'
  | 'failed'
  | 'cancelled'
  | 'integration_pending';

export type PlatformThumbnailStatus =
  | 'not_applicable'
  | 'pending'
  | 'applied'
  | 'failed'
  | 'unsupported';

export interface PlatformThumbnailState {
  status: PlatformThumbnailStatus;
  thumbnailUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: string | null;
}

export type JobOverallStatus =
  | 'draft'
  | 'waiting'
  | 'scheduled'
  | 'reminder_pending'
  | 'publishing'
  | 'published'
  | 'partial_failed'
  | 'failed'
  | 'cancelled'
  | 'integration_pending';

export type PlanTier = 'free_personal' | 'creator' | 'professional';

export interface PlanCapabilities {
  tier: PlanTier;
  label: string;
  multiPlatformLive: boolean;
  videoPublishing: boolean;
  shortsReelsPublishing: boolean;
  maxPlatformsPerJob: number;
  scheduledPublishing: boolean;
  teamSeats: number;
}

export interface VideoFileReference {
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds: number;
  width?: number | null;
  height?: number | null;
  aspectRatio?: string | null;
  storageProvider: 'local_device_reference' | 'external_url';
  deviceMediaId?: string | null;
  temporaryMediaUrl?: string | null;
  r2ObjectKey?: string | null;
  r2CoverObjectKey?: string | null;
  r2BucketName?: string | null;
}

export interface ThumbnailReference {
  fileName: string;
  mimeType: string;
  width?: number | null;
  height?: number | null;
  deviceMediaId?: string | null;
}

export interface YouTubeContentPayload {
  enabled: boolean;
  channelId?: string | null;
  channelName?: string | null;
  title: string;
  description: string;
  hashtags: string[];
  tags: string[];
  privacy: 'public' | 'private' | 'unlisted';
  thumbnailName?: string | null;
  publishAt?: string | null;
  scheduleTimezone?: string | null;
}

export interface YouTubeUploadSessionPayload {
  jobId: string;
  uploadUrl: string;
  channelId: string;
  channelName: string;
  scheduledPublishAt: string | null;
  effectivePrivacy: 'public' | 'private' | 'unlisted';
}

export interface FacebookContentPayload {
  enabled: boolean;
  pageId?: string | null;
  pageName?: string | null;
  title?: string;
  caption: string;
  hashtags: string[];
  publishingType: 'video' | 'reel';
  coverImageName?: string | null;
  publishAt?: string | null;
  scheduleTimezone?: string | null;
}

export interface FacebookUploadSessionPayload {
  jobId: string;
  pageId: string;
  pageName: string;
  publishingType: 'video' | 'reel';
  uploadSessionId: string | null;
  videoId: string;
  recommendedChunkSizeBytes: number;
  scheduledPublishAt: string | null;
}

export interface InstagramContentPayload {
  enabled: boolean;
  accountId?: string | null;
  accountHandle?: string | null;
  caption: string;
  hashtags: string[];
  shareToFeed: boolean;
  coverImageName?: string | null;
  publishAt?: string | null;
  scheduleTimezone?: string | null;
  temporaryMediaUrl?: string | null;
  scheduleFallback?: 'auto' | 'reminder';
}

export interface InstagramUploadSessionPayload {
  jobId: string;
  accountId: string;
  accountHandle: string;
  maxFileSizeBytes: number;
  expiresInMinutes: number;
}

export interface PlatformRetryEntry {
  attempts: number;
  lastError: string | null;
  lastErrorCode: string | null;
  lastAttemptAt: string | null;
}

export interface PublishingJobRecord {
  jobId: string;
  userId: string;
  idempotencyKey?: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  thumbnailReference: ThumbnailReference | null;
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
  platformStatuses: Record<PlatformId, PlatformPublishStatus>;
  platformPostIds: Record<PlatformId, string | null>;
  publishedUrls: Record<PlatformId, string | null>;
  platformThumbnailStates?: Partial<Record<PlatformId, PlatformThumbnailState>>;
  retryInformation: Record<PlatformId, PlatformRetryEntry>;
  overallStatus: JobOverallStatus;
  scheduleMode?: ScheduleMode;
  scheduledAt?: string | null;
  scheduleTimezone?: string | null;
  platformScheduleTypes?: Record<PlatformId, PlatformScheduleType>;
  instagramScheduleFallback?: 'auto' | 'reminder';
  instagramReminderNote?: string | null;
  cancelledAt?: string | null;
  executionLockId?: string | null;
  lockedAt?: string | null;
  retryAfterAt?: string | null;
  retryCount?: number;
  platformRetryAfterAt?: Partial<Record<PlatformId, string | null>>;
  platformRetryCounts?: Partial<Record<PlatformId, number>>;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface ContentLibraryRecord {
  contentId: string;
  userId: string;
  jobId: string | null;
  sourceType: PublishingSourceType;
  title: string;
  thumbnailName: string | null;
  durationSeconds: number;
  aspectRatio: string | null;
  overallStatus: JobOverallStatus;
  platformStatuses: Record<PlatformId, PlatformPublishStatus>;
  publishedUrls: Record<PlatformId, string | null>;
  platformThumbnailStates?: Partial<Record<PlatformId, PlatformThumbnailState>>;
  scheduleMode?: ScheduleMode;
  scheduledAt?: string | null;
  scheduleTimezone?: string | null;
  platformScheduleTypes?: Record<PlatformId, PlatformScheduleType>;
  cancelledAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformValidationCheck {
  platform: PlatformId;
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface CompletedLiveDraftContext {
  sessionId: string;
  title: string;
  description: string;
  durationSeconds: number;
  endedAt: string;
  aspectRatio?: LiveAspectRatio;
  selectedPlatforms: Record<PlatformId, boolean>;
  sampleStats: {views: number; likes: number; comments: number};
}

export interface LocalVideoSelection {
  reference: VideoFileReference;
  previewObjectUrl: string;
  file?: File;
}

export interface LocalThumbnailSelection {
  reference: ThumbnailReference;
  previewObjectUrl: string;
  file?: File;
}
