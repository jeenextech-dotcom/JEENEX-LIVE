import {
  AppSettingsState,
  HistorySessionItem,
  PlatformAccount,
  PlatformId,
  ScheduledLiveItem,
  UserProfile,
} from '../types/app';

const STORAGE_PREFIX = 'jeenex_live_v1_';

export interface PrototypePersistedState {
  isAuthenticated: boolean;
  user: UserProfile;
  platforms: Record<PlatformId, PlatformAccount>;
  schedules: ScheduledLiveItem[];
  history: HistorySessionItem[];
  settings: AppSettingsState;
}

function getScopedStorageKey(userId: string): string {
  const safeUid = userId.replace(/[^a-zA-Z0-9_-]/g, '') || 'prototype-preview-user';
  return `${STORAGE_PREFIX}user_${safeUid}_records`;
}

export function loadPrototypeState(
  defaults: PrototypePersistedState,
  userId?: string
): PrototypePersistedState {
  try {
    const activeUid =
      userId ??
      window.localStorage.getItem(`${STORAGE_PREFIX}active_uid`) ??
      defaults.user.uid;
    const raw =
      window.localStorage.getItem(getScopedStorageKey(activeUid)) ??
      window.localStorage.getItem(`${STORAGE_PREFIX}state`);

    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PrototypePersistedState>;
    return {
      isAuthenticated: parsed.isAuthenticated ?? defaults.isAuthenticated,
      user: {...defaults.user, ...parsed.user},
      platforms: {...defaults.platforms, ...parsed.platforms},
      schedules: parsed.schedules ?? defaults.schedules,
      history: parsed.history ?? defaults.history,
      settings: {...defaults.settings, ...parsed.settings},
    };
  } catch {
    return defaults;
  }
}

export function savePrototypeState(state: PrototypePersistedState): void {
  try {
    const uid = state.user.uid || 'prototype-preview-user';
    window.localStorage.setItem(`${STORAGE_PREFIX}active_uid`, uid);
    window.localStorage.setItem(getScopedStorageKey(uid), JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in sandboxed iframes
  }
}
