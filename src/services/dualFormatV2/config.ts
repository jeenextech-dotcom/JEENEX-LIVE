/**
 * JEENEX LIVE – Dual Format 2.0 Frontend Feature Flag & Defaults (Scaffold Only)
 *
 * Defaults to FALSE so the current live pipeline remains completely unchanged.
 */

export interface DualFormatV2ClientConfig {
  enabled: boolean;
  wsPath: string;
  captureAspectRatio: '16:9';
  preferredWidth: number;
  preferredHeight: number;
  preferredFps: 24 | 30;
  timesliceMs: number;
  wsHighWaterBytes: number;
  wsLowWaterBytes: number;
  wsCriticalBytes: number;
  uiStatusSyncIntervalMs: number;
}

export function resolveDualFormatV2ClientConfig(
  envOverride?: Record<string, string | undefined>
): DualFormatV2ClientConfig {
  const rawFlag =
    envOverride?.VITE_DUAL_FORMAT_V2_ENABLED ??
    (typeof import.meta !== 'undefined' &&
    typeof (import.meta as unknown as {env?: Record<string, string | undefined>}).env === 'object'
      ? (import.meta as unknown as {env?: Record<string, string | undefined>}).env
          ?.VITE_DUAL_FORMAT_V2_ENABLED
      : undefined);

  const normalized = (rawFlag ?? '').trim().toLowerCase();
  const enabled = normalized === 'true' || normalized === '1';

  return {
    enabled,
    wsPath: '/api/v1/live/v2/ws',
    captureAspectRatio: '16:9',
    preferredWidth: 1280,
    preferredHeight: 720,
    preferredFps: 30,
    timesliceMs: 500,
    wsHighWaterBytes: 1_572_864,
    wsLowWaterBytes: 524_288,
    wsCriticalBytes: 4_194_304,
    uiStatusSyncIntervalMs: 2000,
  };
}
