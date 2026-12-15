import type {PlatformAccount, PlatformId} from '../types/app';

export const CONNECT_ALL_PLATFORM_ORDER: PlatformId[] = [
  'youtube',
  'facebook',
  'instagram',
];

const CONNECT_ALL_SESSION_KEY = 'jeenex_live_connect_all_v1';

export interface ConnectAllSessionState {
  active: boolean;
  skipped: PlatformId[];
  userId?: string;
}

export function getPendingConnectPlatforms(
  platforms: Record<PlatformId, PlatformAccount>,
  skippedPlatforms: PlatformId[] = []
): PlatformId[] {
  const skipped = new Set(skippedPlatforms);
  return CONNECT_ALL_PLATFORM_ORDER.filter((id) => {
    if (skipped.has(id)) return false;
    return platforms[id].status !== 'connected';
  });
}

export function getNextPlatformToConnect(
  platforms: Record<PlatformId, PlatformAccount>,
  skippedPlatforms: PlatformId[] = []
): PlatformId | null {
  return getPendingConnectPlatforms(platforms, skippedPlatforms)[0] ?? null;
}

export function isConnectAllFlowComplete(
  platforms: Record<PlatformId, PlatformAccount>,
  skippedPlatforms: PlatformId[] = []
): boolean {
  return getNextPlatformToConnect(platforms, skippedPlatforms) === null;
}

export function readConnectAllSession(): ConnectAllSessionState | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(CONNECT_ALL_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ConnectAllSessionState>;
    if (!parsed.active) return null;
    const skipped = Array.isArray(parsed.skipped)
      ? parsed.skipped.filter(
          (id): id is PlatformId =>
            id === 'youtube' || id === 'facebook' || id === 'instagram'
        )
      : [];
    return {
      active: true,
      skipped,
      ...(typeof parsed.userId === 'string' ? {userId: parsed.userId} : {}),
    };
  } catch {
    return null;
  }
}

export function persistConnectAllSession(state: ConnectAllSessionState): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    if (!state.active) {
      window.sessionStorage.removeItem(CONNECT_ALL_SESSION_KEY);
      return;
    }
    window.sessionStorage.setItem(CONNECT_ALL_SESSION_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors in sandboxed contexts
  }
}

export function clearConnectAllSession(): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.removeItem(CONNECT_ALL_SESSION_KEY);
  } catch {
    // Ignore storage errors
  }
}
