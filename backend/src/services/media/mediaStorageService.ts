import net from 'node:net';
import {getEnv} from '../../config/env.js';

export interface MediaStorageCapabilities {
  provider: 'none' | 'external_url' | 's3_compatible';
  supportsTemporaryDirectUpload: boolean;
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

export function getMediaStorageCapabilities(): MediaStorageCapabilities {
  const env = getEnv();
  const provider = env.MEDIA_STORAGE_PROVIDER;

  if (provider === 's3_compatible') {
    return {
      provider,
      supportsTemporaryDirectUpload: true,
      requiresExternalHttpsUrlForInstagram: true,
      note: 'Temporary object storage is configured via S3-compatible provider; temporary media URLs are still validated against SSRF policies.',
    };
  }

  if (provider === 'external_url') {
    return {
      provider,
      supportsTemporaryDirectUpload: false,
      requiresExternalHttpsUrlForInstagram: true,
      note: 'Firebase Spark and Render disk are not used for video binaries. YouTube/Facebook use direct API upload streams once OAuth is connected; Instagram Reels requires a temporary public HTTPS media URL.',
    };
  }

  return {
    provider: 'none',
    supportsTemporaryDirectUpload: false,
    requiresExternalHttpsUrlForInstagram: true,
    note: 'No external media storage provider is enabled. Choose an S3/R2/Cloudflare or Firebase Blaze storage upgrade before auto-hosting large binaries.',
  };
}
