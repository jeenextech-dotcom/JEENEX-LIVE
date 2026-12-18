import type {LocalThumbnailSelection} from './publishing';

export type AppScreen =
  | 'splash'
  | 'auth'
  | 'dashboard'
  | 'studio'
  | 'broadcast'
  | 'live_completed'
  | 'upload_video'
  | 'upload_shorts'
  | 'content'
  | 'recordings'
  | 'schedule'
  | 'analytics'
  | 'connections'
  | 'history'
  | 'settings';

export type PlatformId = 'youtube' | 'facebook' | 'instagram';

export type PlatformConnectionState = 'connected' | 'disconnected';

export type LivePlatformStatus =
  | 'Connected'
  | 'Preparing'
  | 'Connecting'
  | 'Live'
  | 'Reconnecting'
  | 'Ended'
  | 'Failed'
  | 'Disconnected'
  | 'Not Available';

export type VideoQualityOption = 'Standard (SD)' | 'High (HD)' | 'Ultra (Full HD)';
export type VideoResolutionOption = '480p' | '720p' | '1080p';
export type BitrateOption = '2500 kbps' | '4500 kbps' | '6000 kbps';
export type CameraOrientationOption = 'Portrait (9:16)' | 'Landscape (16:9)' | 'Auto';
export type LiveAspectRatio = '9:16' | '16:9';
export type AppLanguageOption = 'English' | 'Hindi' | 'Spanish' | 'French';

export type AuthProvider = 'google' | 'email' | 'prototype_preview';

export interface GoogleIdentityProfile {
  googleSub: string;
  email: string;
  name: string;
  avatarUrl?: string;
  authProvider?: 'google' | 'email';
  emailVerified?: boolean;
}

export interface UserProfile {
  uid: string;
  name: string;
  contact: string;
  email?: string;
  avatarUrl?: string;
  authProvider?: AuthProvider;
  emailVerified?: boolean;
  bio: string;
  rememberMe: boolean;
}

export interface FacebookGranularScopeEntry {
  scope: string;
  targetIds: string[];
}

export interface FacebookCapabilitiesSummary {
  configuredMode: 'business_config' | 'custom_scopes' | 'scope_fallback';
  businessConfigIdEnabled: boolean;
  canDiscoverPages: boolean;
  canReadEngagement: boolean;
  canPublishVideos: boolean;
  canPublishReels: boolean;
  canStreamLive: boolean;
  hasPagesManagePosts: boolean;
  hasPublishVideo: boolean;
  hasGranularPageAccess: boolean;
  hasRequiredPageTask: boolean;
  activePageTasks: string[];
  pageTokenValid: boolean | null;
  pageTokenScopes: string[];
  granularScopes: FacebookGranularScopeEntry[];
  missingPublishingScopes: string[];
  permissionsCheckedAt: string | null;
}

export interface PlatformAccount {
  id: PlatformId;
  name: string;
  status: PlatformConnectionState;
  connectionState?: 'connected' | 'disconnected' | 'expired' | 'integration_pending';
  isExpired?: boolean;
  accountId?: string | null;
  accountHandle: string;
  profilePictureUrl?: string | null;
  scopes?: string[];
  facebookCapabilities?: FacebookCapabilitiesSummary;
  note?: string;
}

export type DualFormatRecordingQuality = '1080p' | '720p';

export interface DualFormatRecordingConfig {
  enabled: boolean;
  format: '16:9';
  quality: DualFormatRecordingQuality;
  minFps: 30;
}

export interface LocalRecordingItem {
  id: string;
  userId: string;
  sessionId: string;
  title: string;
  createdAt: string;
  durationSeconds: number;
  fileSizeBytes: number;
  format: '16:9' | '9:16';
  resolutionLabel: string;
  width: number;
  height: number;
  fps: number;
  mimeType: string;
  fileName: string;
  status: 'recording' | 'finalizing' | 'saved' | 'failed';
  liveStreamAspectRatio: LiveAspectRatio;
  thumbnailDataUrl: string | null;
  errorMessage?: string | null;
}

export interface StudioConfig {
  title: string;
  description: string;
  cameraFacing: 'front' | 'back';
  micEnabled: boolean;
  cameraEnabled: boolean;
  quality: VideoQualityOption;
  resolution: VideoResolutionOption;
  aspectRatio: LiveAspectRatio;
  liveThumbnail: LocalThumbnailSelection | null;
  selectedPlatforms: Record<PlatformId, boolean>;
  dualFormatRecording?: DualFormatRecordingConfig;
}

export interface ScheduledLiveItem {
  id: string;
  date: string;
  time: string;
  title: string;
  description: string;
  platforms: PlatformId[];
}

export interface HistorySessionItem {
  id: string;
  title: string;
  date: string;
  startTime: string;
  duration: string;
  platforms: PlatformId[];
  thumbnailUrl: string;
  thumbnailDeviceMediaId?: string | null;
  aspectRatio?: LiveAspectRatio;
  description: string;
  isSample?: boolean;
  watchUrls?: Partial<Record<PlatformId, string>>;
  sampleStats: {
    views: number;
    likes: number;
    comments: number;
  };
  platformBreakdown: Record<
    PlatformId,
    {
      enabled: boolean;
      statusLabel: string;
      sampleViews: number;
      watchUrl?: string;
    }
  >;
}

export interface AppSettingsState {
  autoRecordLocalCopy: boolean;
  lowLatencyMode: boolean;
  streamChatOverlay: boolean;
  videoQuality: VideoQualityOption;
  resolution: VideoResolutionOption;
  bitrate: BitrateOption;
  cameraOrientation: CameraOrientationOption;
  defaultStartScreen: 'dashboard' | 'studio';
  confirmBeforeGoingLive: boolean;
  scheduledReminders: boolean;
  connectionAlerts: boolean;
  language: AppLanguageOption;
}

export type LiveCaptionLanguage = 'hi' | 'en';
export type LiveCaptionTextSize = 'sm' | 'md' | 'lg';
export type LiveCaptionStylePreset = 'orange' | 'glass' | 'classic';

export interface LiveChatComment {
  id: string;
  platform: PlatformId;
  authorName: string;
  authorAvatarUrl?: string | null;
  message: string;
  createdAt: string;
  isHost?: boolean;
}

export interface LiveChatPlatformAvailability {
  available: boolean;
  canReply: boolean;
  reason: string | null;
}

export interface LiveChatPollResponse {
  sessionId: string;
  comments: LiveChatComment[];
  nextYouTubePageToken: string | null;
  availability: Record<PlatformId, LiveChatPlatformAvailability>;
  checkedAt: string;
}

