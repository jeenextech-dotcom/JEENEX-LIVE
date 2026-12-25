/**
 * JEENEX LIVE – Dual Format 2.0 YouTube RTMP Publisher Contract (Scaffold Only)
 *
 * Keeps YouTube stream keys and RTMPS ingest URLs strictly on the backend.
 * Tomorrow this adapter wraps the existing youtubeLiveService.ts without
 * duplicating OAuth token handling.
 */

import type {DualFormatV2OutputStatus, DualFormatV2PortraitProfile} from './types.js';

export interface YouTubeRtmpTargetSecret {
  broadcastId: string;
  streamId: string;
  watchUrl: string;
  /** Backend-only secret — NEVER serialize to API responses or logs. */
  rtmpsIngestUrl: string;
}

export interface YouTubePublishHealth {
  status: DualFormatV2OutputStatus;
  lifeCycleStatus: string | null;
  streamStatus: string | null;
  concurrentViewers: number;
  lastPolledAt: string | null;
  errorMessage: string | null;
}

const UNSAFE_RTMP_URL_CHARS = /[\s[\]|"'\\<>`\x00-\x1f\x7f]/;

export function isValidYouTubeRtmpTargetUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || UNSAFE_RTMP_URL_CHARS.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'rtmps:' && parsed.protocol !== 'rtmp:') {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    if (!parsed.pathname || parsed.pathname === '/') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.youtube.com');
  } catch {
    return false;
  }
}

export interface DualFormatV2YouTubePublisher {
  createBroadcastAndIngestTarget(params: {
    userId: string;
    title: string;
    description: string;
    privacyStatus: 'public' | 'unlisted' | 'private';
    profile: DualFormatV2PortraitProfile;
  }): Promise<YouTubeRtmpTargetSecret>;

  pollHealth(params: {
    userId: string;
    broadcastId: string;
    streamId: string;
  }): Promise<YouTubePublishHealth>;

  endBroadcast(params: {
    userId: string;
    broadcastId: string;
  }): Promise<void>;
}
