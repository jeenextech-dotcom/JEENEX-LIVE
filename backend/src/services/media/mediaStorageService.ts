import dns from 'node:dns/promises';
import net from 'node:net';
import {getEnv} from '../../config/env.js';

export interface MediaStorageCapabilities {
  provider: 'none' | 'external_url';
  supportsDeviceIndexedDbStorage: boolean;
  supportsAutomaticInstagramRelay: boolean;
  requiresExternalHttpsUrlForInstagram: boolean;
  note: string;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
]);

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === undefined || b === undefined) return true;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateOrReservedIpv6(rawIp: string): boolean {
  const normalized = rawIp.toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) {
    return true;
  }
  const mappedPrefix = '::ffff:';
  if (normalized.startsWith(mappedPrefix)) {
    const ipv4Candidate = normalized.slice(mappedPrefix.length);
    if (net.isIPv4(ipv4Candidate)) {
      return isPrivateOrReservedIpv4(ipv4Candidate);
    }
  }
  return false;
}

function isBlockedResolvedIp(address: string): boolean {
  const ipType = net.isIP(address);
  if (ipType === 4) return isPrivateOrReservedIpv4(address);
  if (ipType === 6) return isPrivateOrReservedIpv6(address);
  return true;
}

export function isBlockedHostOrIp(rawHostname: string): boolean {
  const hostname = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost')
  ) {
    return true;
  }
  const ipType = net.isIP(hostname);
  if (ipType !== 0) {
    return isBlockedResolvedIp(hostname);
  }
  return false;
}

export interface TemporaryMediaUrlValidationResult {
  valid: boolean;
  normalizedUrl: string | null;
  reason: string | null;
}

export function validateTemporaryMediaUrl(rawUrl: string | null | undefined): TemporaryMediaUrlValidationResult {
  const trimmed = rawUrl?.trim() ?? '';
  if (!trimmed) {
    return {
      valid: false,
      normalizedUrl: null,
      reason: 'A public HTTPS temporary media URL is required.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalizedUrl: null,
      reason: 'Temporary media URL is not a valid URL.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalizedUrl: null,
      reason: 'Temporary media URL must use HTTPS.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalizedUrl: null,
      reason: 'Temporary media URL must not contain embedded credentials.',
    };
  }

  if (parsed.port && parsed.port !== '443') {
    return {
      valid: false,
      normalizedUrl: null,
      reason: 'Temporary media URL must use standard HTTPS port 443.',
    };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost')
  ) {
    return {
      valid: false,
      normalizedUrl: null,
      reason: 'Private, loopback, or internal hostnames are not permitted.',
    };
  }

  const ipType = net.isIP(hostname);
  if (ipType === 4 && isPrivateOrReservedIpv4(hostname)) {
    return {
      valid: false,
      normalizedUrl: null,
      reason: 'Private or reserved IPv4 addresses are not permitted.',
    };
  }
  if (ipType === 6 && isPrivateOrReservedIpv6(hostname)) {
    return {
      valid: false,
      normalizedUrl: null,
      reason: 'Private or reserved IPv6 addresses are not permitted.',
    };
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    reason: null,
  };
}

export interface MediaUrlExpiryInspection {
  hasExpiryParam: boolean;
  expiresAtIso: string | null;
  isAlreadyExpired: boolean;
  expiresBeforeScheduledTime: boolean;
  reason: string | null;
}

function parseCompactAmzDate(raw: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(raw.trim());
  if (!m) return null;
  return Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6])
  );
}

export function inspectMediaUrlExpiry(
  rawUrl: string,
  scheduledAtIso?: string | null,
  nowMs: number = Date.now()
): MediaUrlExpiryInspection {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      hasExpiryParam: false,
      expiresAtIso: null,
      isAlreadyExpired: false,
      expiresBeforeScheduledTime: false,
      reason: null,
    };
  }

  let expiresAtMs: number | null = null;
  const params = parsed.searchParams;

  // Case 1: AWS S3 / R2 / GCS SigV4 (X-Amz-Date + X-Amz-Expires in seconds)
  const amzDate = params.get('X-Amz-Date') ?? params.get('x-amz-date');
  const amzExpires = params.get('X-Amz-Expires') ?? params.get('x-amz-expires');
  if (amzDate && amzExpires && /^\d+$/.test(amzExpires.trim())) {
    const startMs = parseCompactAmzDate(amzDate);
    if (startMs !== null) {
      expiresAtMs = startMs + Number(amzExpires.trim()) * 1000;
    }
  }

  // Case 2: CloudFront / GCS / Generic Unix-epoch `Expires` or `exp`
  if (expiresAtMs === null) {
    const epochParam = params.get('Expires') ?? params.get('expires') ?? params.get('exp');
    if (epochParam && /^\d{9,13}$/.test(epochParam.trim())) {
      const numeric = Number(epochParam.trim());
      expiresAtMs = epochParam.trim().length <= 10 ? numeric * 1000 : numeric;
    }
  }

  // Case 3: Azure Blob SAS (`se` ISO timestamp) or `expiresAt`
  if (expiresAtMs === null) {
    const isoParam = params.get('se') ?? params.get('expiresAt');
    if (isoParam) {
      const parsedMs = Date.parse(isoParam);
      if (!Number.isNaN(parsedMs)) {
        expiresAtMs = parsedMs;
      }
    }
  }

  if (expiresAtMs === null) {
    return {
      hasExpiryParam: false,
      expiresAtIso: null,
      isAlreadyExpired: false,
      expiresBeforeScheduledTime: false,
      reason: null,
    };
  }

  const expiresAtIso = new Date(expiresAtMs).toISOString();
  if (expiresAtMs <= nowMs) {
    return {
      hasExpiryParam: true,
      expiresAtIso,
      isAlreadyExpired: true,
      expiresBeforeScheduledTime: true,
      reason: `This signed HTTPS video URL expired at ${expiresAtIso}. Provide a non-expiring or longer-lived HTTPS URL.`,
    };
  }

  if (scheduledAtIso) {
    const scheduledMs = Date.parse(scheduledAtIso);
    // Require 5-minute buffer past scheduled publish time so Meta Graph API can download & process the Reel
    const FIVE_MINUTES_MS = 5 * 60 * 1000;
    if (!Number.isNaN(scheduledMs) && expiresAtMs <= scheduledMs + FIVE_MINUTES_MS) {
      return {
        hasExpiryParam: true,
        expiresAtIso,
        isAlreadyExpired: false,
        expiresBeforeScheduledTime: true,
        reason: `This signed HTTPS video URL expires at ${expiresAtIso}, before Instagram finishes publishing at ${scheduledAtIso}. Use a URL that stays valid past the scheduled time or use Reminder mode.`,
      };
    }
  }

  return {
    hasExpiryParam: true,
    expiresAtIso,
    isAlreadyExpired: false,
    expiresBeforeScheduledTime: false,
    reason: null,
  };
}

export interface MediaUrlAccessibilityResult {
  accessible: boolean;
  normalizedUrl: string | null;
  statusCode: number | null;
  contentType: string | null;
  contentLengthBytes: number | null;
  expiresAtIso: string | null;
  errorCode:
    | 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED'
    | 'INSTAGRAM_MEDIA_URL_EXPIRED'
    | 'INSTAGRAM_MEDIA_URL_INACCESSIBLE'
    | null;
  reason: string | null;
}

export type DnsLookupFn = (
  hostname: string
) => Promise<Array<{address: string; family: number}>>;

export interface MediaUrlAccessibilityOptions {
  scheduledAtIso?: string | null;
  nowMs?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  lookupFn?: DnsLookupFn;
}

const MAX_INSTAGRAM_VIDEO_BYTES = 1_073_741_824; // 1 GB max for Instagram Reels Graph API

function isAcceptableVideoContentType(contentType: string | null): boolean {
  if (!contentType) return true;
  const normalized = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!normalized) return true;
  if (normalized.startsWith('video/')) return true;
  if (
    normalized === 'application/octet-stream' ||
    normalized === 'binary/octet-stream' ||
    normalized === 'application/mp4'
  ) {
    return true;
  }
  return false;
}

export async function checkHttpsMediaUrlAccessibility(
  rawUrl: string | null | undefined,
  options: MediaUrlAccessibilityOptions = {}
): Promise<MediaUrlAccessibilityResult> {
  const syntaxCheck = validateTemporaryMediaUrl(rawUrl);
  if (!syntaxCheck.valid || !syntaxCheck.normalizedUrl) {
    return {
      accessible: false,
      normalizedUrl: null,
      statusCode: null,
      contentType: null,
      contentLengthBytes: null,
      expiresAtIso: null,
      errorCode: 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED',
      reason: syntaxCheck.reason,
    };
  }

  const expiryCheck = inspectMediaUrlExpiry(
    syntaxCheck.normalizedUrl,
    options.scheduledAtIso,
    options.nowMs
  );
  if (expiryCheck.isAlreadyExpired || expiryCheck.expiresBeforeScheduledTime) {
    return {
      accessible: false,
      normalizedUrl: syntaxCheck.normalizedUrl,
      statusCode: null,
      contentType: null,
      contentLengthBytes: null,
      expiresAtIso: expiryCheck.expiresAtIso,
      errorCode: 'INSTAGRAM_MEDIA_URL_EXPIRED',
      reason: expiryCheck.reason,
    };
  }

  const lookupFn: DnsLookupFn =
    options.lookupFn ??
    ((hostname: string) => dns.lookup(hostname, {all: true}));
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 6000;

  let currentUrl = syntaxCheck.normalizedUrl;

  for (let hop = 0; hop < 3; hop++) {
    const parsed = new URL(currentUrl);
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!net.isIP(hostname)) {
      let resolved: Array<{address: string; family: number}>;
      try {
        resolved = await lookupFn(hostname);
      } catch {
        return {
          accessible: false,
          normalizedUrl: syntaxCheck.normalizedUrl,
          statusCode: null,
          contentType: null,
          contentLengthBytes: null,
          expiresAtIso: expiryCheck.expiresAtIso,
          errorCode: 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
          reason: `Could not resolve hostname "${hostname}" for the HTTPS video URL.`,
        };
      }
      if (resolved.length === 0 || resolved.some((entry) => isBlockedResolvedIp(entry.address))) {
        return {
          accessible: false,
          normalizedUrl: syntaxCheck.normalizedUrl,
          statusCode: null,
          contentType: null,
          contentLengthBytes: null,
          expiresAtIso: expiryCheck.expiresAtIso,
          errorCode: 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED',
          reason: 'Resolved destination IP is private, loopback, or restricted.',
        };
      }
    }

    try {
      let response = await fetchFn(currentUrl, {
        method: 'HEAD',
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (response.status === 405 || response.status === 501) {
        response = await fetchFn(currentUrl, {
          method: 'GET',
          headers: {Range: 'bytes=0-0'},
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        });
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          return {
            accessible: false,
            normalizedUrl: syntaxCheck.normalizedUrl,
            statusCode: response.status,
            contentType: null,
            contentLengthBytes: null,
            expiresAtIso: expiryCheck.expiresAtIso,
            errorCode: 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
            reason: 'HTTPS media URL returned a redirect with no target location.',
          };
        }
        const redirected = new URL(location, currentUrl).toString();
        const redirectCheck = validateTemporaryMediaUrl(redirected);
        if (!redirectCheck.valid || !redirectCheck.normalizedUrl) {
          return {
            accessible: false,
            normalizedUrl: syntaxCheck.normalizedUrl,
            statusCode: response.status,
            contentType: null,
            contentLengthBytes: null,
            expiresAtIso: expiryCheck.expiresAtIso,
            errorCode: 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED',
            reason: `Unsafe redirect target blocked: ${redirectCheck.reason}`,
          };
        }
        currentUrl = redirectCheck.normalizedUrl;
        continue;
      }

      const contentType = response.headers.get('content-type');
      const rawLength = response.headers.get('content-length');
      const contentLengthBytes =
        rawLength && /^\d+$/.test(rawLength) ? Number.parseInt(rawLength, 10) : null;

      if (!response.ok && response.status !== 206) {
        return {
          accessible: false,
          normalizedUrl: currentUrl,
          statusCode: response.status,
          contentType,
          contentLengthBytes,
          expiresAtIso: expiryCheck.expiresAtIso,
          errorCode: 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
          reason: `HTTPS media URL returned HTTP ${response.status}. Ensure the video link is publicly readable without login cookies.`,
        };
      }

      if (!isAcceptableVideoContentType(contentType)) {
        return {
          accessible: false,
          normalizedUrl: currentUrl,
          statusCode: response.status,
          contentType,
          contentLengthBytes,
          expiresAtIso: expiryCheck.expiresAtIso,
          errorCode: 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
          reason: `HTTPS URL returned "${contentType}" instead of a direct video file (MP4/MOV). Avoid web page viewer links.`,
        };
      }

      if (contentLengthBytes !== null && contentLengthBytes === 0) {
        return {
          accessible: false,
          normalizedUrl: currentUrl,
          statusCode: response.status,
          contentType,
          contentLengthBytes,
          expiresAtIso: expiryCheck.expiresAtIso,
          errorCode: 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
          reason: 'HTTPS media URL returned an empty (0-byte) file.',
        };
      }

      if (
        contentLengthBytes !== null &&
        contentLengthBytes > MAX_INSTAGRAM_VIDEO_BYTES
      ) {
        return {
          accessible: false,
          normalizedUrl: currentUrl,
          statusCode: response.status,
          contentType,
          contentLengthBytes,
          expiresAtIso: expiryCheck.expiresAtIso,
          errorCode: 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
          reason: 'Video file exceeds Instagram Reels 1 GB maximum file size.',
        };
      }

      return {
        accessible: true,
        normalizedUrl: currentUrl,
        statusCode: response.status,
        contentType,
        contentLengthBytes,
        expiresAtIso: expiryCheck.expiresAtIso,
        errorCode: null,
        reason: null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      return {
        accessible: false,
        normalizedUrl: currentUrl,
        statusCode: null,
        contentType: null,
        contentLengthBytes: null,
        expiresAtIso: expiryCheck.expiresAtIso,
        errorCode: 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
        reason: `Unable to reach HTTPS media URL: ${msg}`,
      };
    }
  }

  return {
    accessible: false,
    normalizedUrl: currentUrl,
    statusCode: null,
    contentType: null,
    contentLengthBytes: null,
    expiresAtIso: expiryCheck.expiresAtIso,
    errorCode: 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
    reason: 'HTTPS media URL exceeded maximum allowed redirects.',
  };
}

export function getMediaStorageCapabilities(): MediaStorageCapabilities {
  const env = getEnv();
  const provider = env.MEDIA_STORAGE_PROVIDER;

  if (provider === 'external_url') {
    return {
      provider,
      supportsDeviceIndexedDbStorage: true,
      supportsAutomaticInstagramRelay: true,
      requiresExternalHttpsUrlForInstagram: false,
      note: 'Selected videos and thumbnails remain stored on your device in browser IndexedDB. Instagram Reels uploads stream automatically through a short-lived HTTPS relay and are deleted immediately after publishing.',
    };
  }

  return {
    provider: 'none',
    supportsDeviceIndexedDbStorage: true,
    supportsAutomaticInstagramRelay: true,
    requiresExternalHttpsUrlForInstagram: false,
    note: 'Videos and thumbnails remain stored on your device in browser IndexedDB. Instagram Reels uploads stream automatically through a short-lived HTTPS relay with zero permanent server storage.',
  };
}
