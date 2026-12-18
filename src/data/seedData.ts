import {
  AppSettingsState,
  HistorySessionItem,
  PlatformAccount,
  PlatformId,
  ScheduledLiveItem,
  StudioConfig,
  UserProfile,
} from '../types/app';
import {PrototypePersistedState} from '../services/prototypeStorage';

export const DEFAULT_USER: UserProfile = {
  uid: 'prototype-preview-user',
  name: 'Diksha Sharma',
  contact: 'diksha@jeenex.tech',
  email: 'diksha@jeenex.tech',
  authProvider: 'prototype_preview',
  bio: 'Multi-platform creator & live broadcaster',
  rememberMe: false,
};

export const DEFAULT_PLATFORMS: Record<PlatformId, PlatformAccount> = {
  youtube: {
    id: 'youtube',
    name: 'YouTube',
    status: 'disconnected',
    accountId: null,
    accountHandle: 'Not Connected',
    profilePictureUrl: null,
    note: 'Connect your YouTube channel via Google OAuth.',
  },
  facebook: {
    id: 'facebook',
    name: 'Facebook',
    status: 'disconnected',
    accountId: null,
    accountHandle: 'Not Connected',
    profilePictureUrl: null,
    note: 'Connect a Facebook Page you manage via Meta OAuth.',
  },
  instagram: {
    id: 'instagram',
    name: 'Instagram',
    status: 'disconnected',
    accountId: null,
    accountHandle: 'Not Connected',
    profilePictureUrl: null,
    note: 'Subject to official Instagram Live API eligibility',
  },
};

export const DEFAULT_STUDIO_CONFIG: StudioConfig = {
  title: 'Evening Tech & Creator Q&A',
  description: 'Live multi-stream broadcast from JEENEX LIVE Studio.',
  cameraFacing: 'front',
  micEnabled: true,
  cameraEnabled: true,
  quality: 'High (HD)',
  resolution: '1080p',
  aspectRatio: '16:9',
  liveThumbnail: null,
  selectedPlatforms: {
    youtube: true,
    facebook: true,
    instagram: false,
  },
  dualFormatRecording: {
    enabled: false,
    format: '16:9',
    quality: '1080p',
    minFps: 30,
  },
};

export const DEFAULT_SCHEDULES: ScheduledLiveItem[] = [
  {
    id: 'sch-101',
    date: '2026-12-10',
    time: '19:00',
    title: 'Weekly Product Showcase & Live Q&A',
    description: 'Walkthrough of new studio workflows and community questions.',
    platforms: ['youtube', 'facebook', 'instagram'],
  },
  {
    id: 'sch-102',
    date: '2026-12-12',
    time: '18:30',
    title: 'Weekend Creator Workshop',
    description: 'Lighting, mobile framing, and multi-platform audio tips.',
    platforms: ['youtube', 'facebook'],
  },
];

export const DEFAULT_HISTORY: HistorySessionItem[] = [
  {
    id: 'hist-01',
    title: 'Healthy Cooking Live',
    date: '08 Dec 2026',
    startTime: '07:00 PM',
    duration: '01:02:36',
    platforms: ['youtube', 'facebook', 'instagram'],
    thumbnailUrl: '/src/assets/images/broadcast_talk_desk_1796795143829.jpg',
    description: 'Sample prototype session covering quick evening meal prep and live audience questions.',
    sampleStats: {
      views: 2840,
      likes: 671,
      comments: 143,
    },
    platformBreakdown: {
      youtube: {enabled: true, statusLabel: 'Completed', sampleViews: 1420},
      facebook: {enabled: true, statusLabel: 'Completed', sampleViews: 890},
      instagram: {enabled: true, statusLabel: 'Completed', sampleViews: 530},
    },
  },
  {
    id: 'hist-02',
    title: 'Weight Loss & Mobility Tips',
    date: '06 Dec 2026',
    startTime: '07:00 PM',
    duration: '00:48:00',
    platforms: ['youtube', 'facebook'],
    thumbnailUrl: '/src/assets/images/keynote_live_stage_1796795141968.jpg',
    description: 'Sample prototype wellness coaching session streamed simultaneously to two channels.',
    sampleStats: {
      views: 3120,
      likes: 882,
      comments: 210,
    },
    platformBreakdown: {
      youtube: {enabled: true, statusLabel: 'Completed', sampleViews: 1940},
      facebook: {enabled: true, statusLabel: 'Completed', sampleViews: 1180},
      instagram: {enabled: false, statusLabel: 'Not Selected', sampleViews: 0},
    },
  },
  {
    id: 'hist-03',
    title: 'Creator Q&A Session',
    date: '03 Dec 2026',
    startTime: '07:00 PM',
    duration: '01:15:09',
    platforms: ['youtube', 'facebook', 'instagram'],
    thumbnailUrl: '/src/assets/images/cinema_grading_suite_1796795141617.jpg',
    description: 'Sample prototype community roundtable reviewing camera setup and studio acoustics.',
    sampleStats: {
      views: 4510,
      likes: 1240,
      comments: 326,
    },
    platformBreakdown: {
      youtube: {enabled: true, statusLabel: 'Completed', sampleViews: 2310},
      facebook: {enabled: true, statusLabel: 'Completed', sampleViews: 1250},
      instagram: {enabled: true, statusLabel: 'Completed', sampleViews: 950},
    },
  },
];

export const DEFAULT_SETTINGS: AppSettingsState = {
  autoRecordLocalCopy: true,
  lowLatencyMode: true,
  streamChatOverlay: true,
  videoQuality: 'High (HD)',
  resolution: '1080p',
  bitrate: '4500 kbps',
  cameraOrientation: 'Portrait (9:16)',
  defaultStartScreen: 'dashboard',
  confirmBeforeGoingLive: true,
  scheduledReminders: true,
  connectionAlerts: true,
  language: 'English',
};

export const INITIAL_PROTOTYPE_STATE: PrototypePersistedState = {
  isAuthenticated: false,
  user: DEFAULT_USER,
  platforms: DEFAULT_PLATFORMS,
  schedules: DEFAULT_SCHEDULES,
  history: DEFAULT_HISTORY,
  settings: DEFAULT_SETTINGS,
  publishingJobs: [],
  contentLibrary: [],
  latestCompletedLive: null,
};
