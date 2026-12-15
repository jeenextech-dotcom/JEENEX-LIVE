import {
  AppSettingsState,
  HistorySessionItem,
  PlatformAccount,
  PlatformId,
  ScheduledLiveItem,
  UserProfile,
} from '../types/app';
import type {
  CompletedLiveDraftContext,
  ContentLibraryRecord,
  PublishingJobRecord,
} from '../types/publishing';

const STORAGE_PREFIX = 'jeenex_live_v1_';

export interface PrototypePersistedState {
  isAuthenticated: boolean;
  user: UserProfile;
  platforms: Record<PlatformId, PlatformAccount>;
  schedules: ScheduledLiveItem[];
  history: HistorySessionItem[];
  settings: AppSettingsState;
  publishingJobs: PublishingJobRecord[];
  contentLibrary: ContentLibraryRecord[];
  latestCompletedLive: CompletedLiveDraftContext | null;
}

export function getScopedStorageKey(userId: string): string {
  const safeUid = userId.replace(/[^a-zA-Z0-9_-]/g, '') || 'prototype-preview-user';
  return `${STORAGE_PREFIX}user_${safeUid}_records`;
}

export function buildCleanCustomerDefaults(
  defaults: PrototypePersistedState,
  userId?: string
): PrototypePersistedState {
  const cleanPlatforms: Record<PlatformId, PlatformAccount> = {
    youtube: {
      ...defaults.platforms.youtube,
      status: 'disconnected',
      connectionState: 'disconnected',
      isExpired: false,
      accountId: null,
      accountHandle: 'Not Connected',
      profilePictureUrl: null,
      scopes: undefined,
      facebookCapabilities: undefined,
    },
    facebook: {
      ...defaults.platforms.facebook,
      status: 'disconnected',
      connectionState: 'disconnected',
      isExpired: false,
      accountId: null,
      accountHandle: 'Not Connected',
      profilePictureUrl: null,
      scopes: undefined,
      facebookCapabilities: undefined,
    },
    instagram: {
      ...defaults.platforms.instagram,
      status: 'disconnected',
      connectionState: 'disconnected',
      isExpired: false,
      accountId: null,
      accountHandle: 'Not Connected',
      profilePictureUrl: null,
      scopes: undefined,
      facebookCapabilities: undefined,
    },
  };

  return {
    ...defaults,
    isAuthenticated: false,
    user: {
      ...defaults.user,
      uid: userId && userId !== 'prototype-preview-user' ? userId : defaults.user.uid,
      name: userId && userId !== 'prototype-preview-user' ? 'JEENEX Creator' : defaults.user.name,
      contact: userId && userId !== 'prototype-preview-user' ? '' : defaults.user.contact,
      email: userId && userId !== 'prototype-preview-user' ? '' : defaults.user.email,
      avatarUrl: undefined,
      authProvider:
        userId && userId !== 'prototype-preview-user' ? 'email' : defaults.user.authProvider,
      bio: userId && userId !== 'prototype-preview-user' ? '' : defaults.user.bio,
    },
    platforms: cleanPlatforms,
    schedules: [],
    history: [],
    publishingJobs: [],
    contentLibrary: [],
    latestCompletedLive: null,
  };
}

export function loadPrototypeState(
  defaults: PrototypePersistedState,
  userId?: string
): PrototypePersistedState {
  const isAuthenticatedCustomer = Boolean(
    userId && userId !== 'prototype-preview-user'
  );
  const effectiveDefaults = isAuthenticatedCustomer
    ? buildCleanCustomerDefaults(defaults, userId)
    : defaults;

  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return effectiveDefaults;
    }

    const activeUid =
      userId ??
      window.localStorage.getItem(`${STORAGE_PREFIX}active_uid`) ??
      defaults.user.uid;

    // Authenticated customers must NEVER inherit legacy unscoped storage or another customer's records.
    const raw = isAuthenticatedCustomer
      ? window.localStorage.getItem(getScopedStorageKey(activeUid))
      : window.localStorage.getItem(getScopedStorageKey(activeUid)) ??
        window.localStorage.getItem(`${STORAGE_PREFIX}state`);

    if (!raw) return effectiveDefaults;
    const parsed = JSON.parse(raw) as Partial<PrototypePersistedState>;
    return {
      isAuthenticated: parsed.isAuthenticated ?? effectiveDefaults.isAuthenticated,
      user: {...effectiveDefaults.user, ...parsed.user},
      platforms: {...effectiveDefaults.platforms, ...parsed.platforms},
      schedules: parsed.schedules ?? effectiveDefaults.schedules,
      history: parsed.history ?? effectiveDefaults.history,
      settings: {...effectiveDefaults.settings, ...parsed.settings},
      publishingJobs: parsed.publishingJobs ?? effectiveDefaults.publishingJobs ?? [],
      contentLibrary: parsed.contentLibrary ?? effectiveDefaults.contentLibrary ?? [],
      latestCompletedLive:
        parsed.latestCompletedLive ?? effectiveDefaults.latestCompletedLive ?? null,
    };
  } catch {
    return effectiveDefaults;
  }
}

export function savePrototypeState(state: PrototypePersistedState): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const uid = state.user.uid || 'prototype-preview-user';
    window.localStorage.setItem(`${STORAGE_PREFIX}active_uid`, uid);
    window.localStorage.setItem(getScopedStorageKey(uid), JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in sandboxed iframes
  }
}

export function clearActivePrototypeSessionStorage(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(`${STORAGE_PREFIX}active_uid`);
  } catch {
    // Ignore storage errors
  }
}
