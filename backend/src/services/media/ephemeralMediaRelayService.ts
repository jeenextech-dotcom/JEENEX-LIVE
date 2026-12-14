import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {Readable} from 'node:stream';
import {getEnv} from '../../config/env.js';
import {AppError} from '../../utils/errors.js';
import {logger} from '../../utils/logger.js';
import {isBlockedHostOrIp} from './mediaStorageService.js';

export const INSTAGRAM_MAX_MEDIA_BYTES = 1024 * 1024 * 1024; // 1 GB Meta Reels limit
export const EPHEMERAL_MEDIA_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_EPHEMERAL_MEDIA_DIR = path.join(os.tmpdir(), 'jeenex-ig-relay');

const MEDIA_ID_REGEX = /^igm_[a-f0-9]{24,48}$/;

export interface EphemeralInstagramMediaRecord {
  mediaId: string;
  userId: string;
  jobId: string;
  fileName: string;
  filePath: string;
  mimeType: string;
  fileSizeBytes: number;
  token: string;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface EphemeralMediaRelayOptions {
  storageDir?: string;
  ttlMs?: number;
  maxBytes?: number;
  nowMs?: number;
}

export interface ParsedByteRange {
  start: number;
  end: number;
}

export type OpenEphemeralDeliveryResult =
  | {
      status: 'ok';
      mediaId: string;
      mimeType: string;
      totalBytes: number;
      start: number;
      end: number;
      contentLength: number;
      isPartial: boolean;
      createStream: () => fs.ReadStream;
    }
  | {status: 'unauthorized'}
  | {status: 'not_found'}
  | {status: 'expired'}
  | {status: 'range_not_satisfiable'; totalBytes: number};

const ephemeralStore = new Map<string, EphemeralInstagramMediaRecord>();
let cleanupTimerStarted = false;

function ensureCleanupTimer(): void {
  if (cleanupTimerStarted) return;
  cleanupTimerStarted = true;
  const timer = setInterval(() => {
    void cleanupExpiredEphemeralMedia();
  }, 2 * 60 * 1000);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
}

function constantTimeTokenEquals(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function normalizeInstagramVideoMimeType(
  rawMimeType: string | undefined | null,
  fileName: string | undefined | null
): string | null {
  const mime = (rawMimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'video/mp4' || mime === 'video/x-m4v') {
    return 'video/mp4';
  }
  if (mime === 'video/quicktime') {
    return 'video/quicktime';
  }

  const lowerName = (fileName ?? '').trim().toLowerCase();
  if (lowerName.endsWith('.mp4') || lowerName.endsWith('.m4v')) {
    return 'video/mp4';
  }
  if (lowerName.endsWith('.mov')) {
    return 'video/quicktime';
  }

  return null;
}

export function resolvePublicBackendHttpsOrigin(options: {
  explicitOrigin?: string | null;
  allowHttpForLocalTest?: boolean;
} = {}): string {
  const env = getEnv();
  const candidate =
    options.explicitOrigin?.trim() ||
    env.BACKEND_URL?.trim() ||
    env.RENDER_EXTERNAL_URL?.trim() ||
    '';

  if (!candidate) {
    throw new AppError(
      'Backend public HTTPS origin (BACKEND_URL or RENDER_EXTERNAL_URL) is required for automatic Instagram Reels delivery.',
      {
        statusCode: 503,
        code: 'INSTAGRAM_PUBLIC_BACKEND_URL_REQUIRED',
        expose: true,
      }
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new AppError(
      'Configured backend public URL is invalid and cannot serve Instagram Reels media.',
      {
        statusCode: 503,
        code: 'INSTAGRAM_PUBLIC_BACKEND_URL_REQUIRED',
        expose: true,
      }
    );
  }

  if (parsed.protocol !== 'https:' && !options.allowHttpForLocalTest) {
    throw new AppError(
      'Instagram Graph API requires an HTTPS backend URL (BACKEND_URL / RENDER_EXTERNAL_URL must use https://).',
      {
        statusCode: 503,
        code: 'INSTAGRAM_PUBLIC_BACKEND_URL_REQUIRED',
        expose: true,
      }
    );
  }

  if (
    !options.allowHttpForLocalTest &&
    isBlockedHostOrIp(parsed.hostname)
  ) {
    throw new AppError(
      'Instagram Reels delivery cannot use a local or private backend hostname.',
      {
        statusCode: 503,
        code: 'INSTAGRAM_PUBLIC_BACKEND_URL_REQUIRED',
        expose: true,
      }
    );
  }

  return parsed.origin;
}

export function buildEphemeralInstagramDeliveryUrl(params: {
  mediaId: string;
  token: string;
  publicOrigin?: string | null;
  mediaRoutePrefix?: string;
  allowHttpForLocalTest?: boolean;
}): string {
  const origin = resolvePublicBackendHttpsOrigin({
    explicitOrigin: params.publicOrigin,
    allowHttpForLocalTest: params.allowHttpForLocalTest,
  });
  const prefix = (params.mediaRoutePrefix ?? '/api/v1/publishing').replace(/\/+$/, '');
  const url = new URL(`${origin}${prefix}/media/ig/${encodeURIComponent(params.mediaId)}`);
  url.searchParams.set('token', params.token);
  return url.toString();
}

export function parseHttpRangeHeader(
  rangeHeader: string | undefined,
  totalBytes: number
):
  | {hasRange: false}
  | {hasRange: true; valid: true; start: number; end: number}
  | {hasRange: true; valid: false} {
  const trimmed = rangeHeader?.trim();
  if (!trimmed) {
    return {hasRange: false};
  }
  if (!trimmed.toLowerCase().startsWith('bytes=')) {
    return {hasRange: true, valid: false};
  }
  const spec = trimmed.slice(6).trim();
  // Reject multi-range specs or empty specs
  if (!spec || spec.includes(',')) {
    return {hasRange: true, valid: false};
  }
  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) {
    return {hasRange: true, valid: false};
  }

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  if (totalBytes <= 0) {
    return {hasRange: true, valid: false};
  }

  // Suffix byte range: bytes=-N
  if (!startStr) {
    if (!/^\d+$/.test(endStr)) {
      return {hasRange: true, valid: false};
    }
    const suffixLen = Number(endStr);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) {
      return {hasRange: true, valid: false};
    }
    const start = Math.max(0, totalBytes - suffixLen);
    return {
      hasRange: true,
      valid: true,
      start,
      end: totalBytes - 1,
    };
  }

  if (!/^\d+$/.test(startStr) || (endStr && !/^\d+$/.test(endStr))) {
    return {hasRange: true, valid: false};
  }

  const start = Number(startStr);
  const end = endStr ? Math.min(totalBytes - 1, Number(endStr)) : totalBytes - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= totalBytes ||
    end < start
  ) {
    return {hasRange: true, valid: false};
  }

  return {
    hasRange: true,
    valid: true,
    start,
    end,
  };
}

async function unlinkSafe(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      logger.warn('Failed to remove ephemeral Instagram relay file', {code});
    }
  }
}

export async function cleanupExpiredEphemeralMedia(
  options: {storageDir?: string; nowMs?: number; ttlMs?: number} = {}
): Promise<number> {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? EPHEMERAL_MEDIA_TTL_MS;
  const storageDir = options.storageDir ?? DEFAULT_EPHEMERAL_MEDIA_DIR;
  let removed = 0;

  for (const [mediaId, entry] of ephemeralStore.entries()) {
    if (entry.expiresAtMs <= nowMs) {
      ephemeralStore.delete(mediaId);
      await unlinkSafe(entry.filePath);
      removed += 1;
    }
  }

  try {
    const entries = await fs.promises.readdir(storageDir, {withFileTypes: true});
    for (const dirEntry of entries) {
      if (!dirEntry.isFile()) continue;
      const fullPath = path.join(storageDir, dirEntry.name);
      const tracked = Array.from(ephemeralStore.values()).some(
        (item) => item.filePath === fullPath
      );
      if (tracked) continue;
      const stat = await fs.promises.stat(fullPath).catch(() => null);
      if (stat && nowMs - stat.mtimeMs >= ttlMs) {
        await unlinkSafe(fullPath);
        removed += 1;
      }
    }
  } catch {
    // Directory may not exist yet; safe to ignore
  }

  return removed;
}

export async function deleteEphemeralInstagramMedia(mediaId: string): Promise<boolean> {
  const existing = ephemeralStore.get(mediaId);
  if (!existing) {
    return false;
  }
  ephemeralStore.delete(mediaId);
  await unlinkSafe(existing.filePath);
  return true;
}

export async function deleteEphemeralInstagramMediaForJob(
  userId: string,
  jobId: string
): Promise<number> {
  let deletedCount = 0;
  for (const [mediaId, entry] of ephemeralStore.entries()) {
    if (entry.userId === userId && entry.jobId === jobId) {
      ephemeralStore.delete(mediaId);
      await unlinkSafe(entry.filePath);
      deletedCount += 1;
    }
  }
  return deletedCount;
}

export function getStagedEphemeralMediaForJob(
  userId: string,
  jobId: string,
  nowMs: number = Date.now()
): EphemeralInstagramMediaRecord | null {
  let latest: EphemeralInstagramMediaRecord | null = null;
  for (const entry of ephemeralStore.values()) {
    if (entry.userId !== userId || entry.jobId !== jobId) continue;
    if (entry.expiresAtMs <= nowMs) continue;
    if (!latest || entry.createdAtMs > latest.createdAtMs) {
      latest = entry;
    }
  }
  return latest ? {...latest} : null;
}

export async function stageEphemeralInstagramVideoStream(
  params: {
    userId: string;
    jobId: string;
    fileName: string;
    mimeType?: string | null;
    sourceStream: Readable | Buffer | Uint8Array;
  },
  options: EphemeralMediaRelayOptions = {}
): Promise<{
  mediaId: string;
  mimeType: string;
  fileSizeBytes: number;
  expiresAt: string;
}> {
  ensureCleanupTimer();

  const normalizedMime = normalizeInstagramVideoMimeType(
    params.mimeType,
    params.fileName
  );
  if (!normalizedMime) {
    throw new AppError(
      'Instagram Reels require an MP4 or MOV video file.',
      {
        statusCode: 400,
        code: 'INSTAGRAM_UNSUPPORTED_VIDEO_FORMAT',
        expose: true,
      }
    );
  }

  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = Math.max(30_000, options.ttlMs ?? EPHEMERAL_MEDIA_TTL_MS);
  const maxBytes = Math.max(1024, options.maxBytes ?? INSTAGRAM_MAX_MEDIA_BYTES);
  const storageDir = options.storageDir ?? DEFAULT_EPHEMERAL_MEDIA_DIR;

  await cleanupExpiredEphemeralMedia({storageDir, nowMs, ttlMs});
  // Replace any older staged clip for the same user+job so retries stay clean
  await deleteEphemeralInstagramMediaForJob(params.userId, params.jobId);

  await fs.promises.mkdir(storageDir, {recursive: true});

  const mediaId = `igm_${crypto.randomBytes(16).toString('hex')}`;
  const ext = normalizedMime === 'video/quicktime' ? '.mov' : '.mp4';
  const filePath = path.join(storageDir, `${mediaId}${ext}`);
  const token = crypto.randomBytes(32).toString('base64url');

  let writtenBytes = 0;

  try {
    if (Buffer.isBuffer(params.sourceStream) || params.sourceStream instanceof Uint8Array) {
      const buf = Buffer.isBuffer(params.sourceStream)
        ? params.sourceStream
        : Buffer.from(params.sourceStream);
      if (buf.length === 0) {
        throw new AppError('Uploaded video file is empty (0 bytes).', {
          statusCode: 400,
          code: 'INSTAGRAM_EMPTY_VIDEO_FILE',
          expose: true,
        });
      }
      if (buf.length > maxBytes) {
        throw new AppError(
          'Video exceeds Instagram Reels 1 GB maximum file size limit.',
          {
            statusCode: 413,
            code: 'INSTAGRAM_VIDEO_TOO_LARGE',
            expose: true,
          }
        );
      }
      await fs.promises.writeFile(filePath, buf);
      writtenBytes = buf.length;
    } else {
      await new Promise<void>((resolve, reject) => {
        const readable = params.sourceStream as Readable;
        const writer = fs.createWriteStream(filePath, {flags: 'wx'});
        let settled = false;

        const fail = (err: unknown) => {
          if (settled) return;
          settled = true;
          readable.destroy();
          writer.destroy();
          reject(err);
        };

        readable.on('data', (chunk: Buffer | string) => {
          const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          writtenBytes += bufChunk.length;
          if (writtenBytes > maxBytes) {
            fail(
              new AppError(
                'Video exceeds Instagram Reels 1 GB maximum file size limit.',
                {
                  statusCode: 413,
                  code: 'INSTAGRAM_VIDEO_TOO_LARGE',
                  expose: true,
                }
              )
            );
            return;
          }
          if (!writer.write(bufChunk)) {
            readable.pause();
          }
        });

        writer.on('drain', () => {
          readable.resume();
        });

        readable.on('end', () => {
          writer.end();
        });

        readable.on('aborted', () => {
          fail(
            new AppError('Video upload connection was interrupted before completion.', {
              statusCode: 400,
              code: 'INSTAGRAM_UPLOAD_ABORTED',
              expose: true,
            })
          );
        });

        readable.on('error', (err) => fail(err));
        writer.on('error', (err) => fail(err));
        writer.on('finish', () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        });
      });

      if (writtenBytes <= 0) {
        throw new AppError('Uploaded video file is empty (0 bytes).', {
          statusCode: 400,
          code: 'INSTAGRAM_EMPTY_VIDEO_FILE',
          expose: true,
        });
      }
    }
  } catch (error) {
    await unlinkSafe(filePath);
    throw error;
  }

  const record: EphemeralInstagramMediaRecord = {
    mediaId,
    userId: params.userId,
    jobId: params.jobId,
    fileName: params.fileName,
    filePath,
    mimeType: normalizedMime,
    fileSizeBytes: writtenBytes,
    token,
    createdAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs,
  };
  ephemeralStore.set(mediaId, record);

  logger.info('Staged ephemeral Instagram media for automatic Reel delivery', {
    userId: params.userId,
    jobId: params.jobId,
    mediaId,
    mimeType: normalizedMime,
    fileSizeBytes: writtenBytes,
  });

  return {
    mediaId,
    mimeType: normalizedMime,
    fileSizeBytes: writtenBytes,
    expiresAt: new Date(record.expiresAtMs).toISOString(),
  };
}

export async function openEphemeralMediaForDelivery(
  mediaId: string,
  providedToken: string | undefined | null,
  rangeHeader?: string,
  nowMs: number = Date.now()
): Promise<OpenEphemeralDeliveryResult> {
  if (!MEDIA_ID_REGEX.test(mediaId)) {
    return {status: 'not_found'};
  }
  const entry = ephemeralStore.get(mediaId);
  if (!entry) {
    return {status: 'not_found'};
  }
  if (!providedToken || !constantTimeTokenEquals(providedToken, entry.token)) {
    return {status: 'unauthorized'};
  }
  if (entry.expiresAtMs <= nowMs) {
    ephemeralStore.delete(mediaId);
    await unlinkSafe(entry.filePath);
    return {status: 'expired'};
  }

  const stat = await fs.promises.stat(entry.filePath).catch(() => null);
  if (!stat || !stat.isFile() || stat.size <= 0) {
    ephemeralStore.delete(mediaId);
    return {status: 'not_found'};
  }

  const totalBytes = stat.size;
  const parsedRange = parseHttpRangeHeader(rangeHeader, totalBytes);
  if (parsedRange.hasRange && !parsedRange.valid) {
    return {status: 'range_not_satisfiable', totalBytes};
  }

  const isPartial = parsedRange.hasRange;
  const start = parsedRange.hasRange ? parsedRange.start : 0;
  const end = parsedRange.hasRange ? parsedRange.end : totalBytes - 1;
  const contentLength = end - start + 1;

  return {
    status: 'ok',
    mediaId: entry.mediaId,
    mimeType: entry.mimeType,
    totalBytes,
    start,
    end,
    contentLength,
    isPartial,
    createStream: () => fs.createReadStream(entry.filePath, {start, end}),
  };
}

export async function cleanupOrphanedEphemeralRelayDirectory(
  storageDir: string = DEFAULT_EPHEMERAL_MEDIA_DIR
): Promise<number> {
  ephemeralStore.clear();
  let removed = 0;
  try {
    const entries = await fs.promises.readdir(storageDir, {withFileTypes: true});
    for (const dirEntry of entries) {
      if (!dirEntry.isFile()) continue;
      await unlinkSafe(path.join(storageDir, dirEntry.name));
      removed += 1;
    }
  } catch {
    // Directory may not exist yet; safe to ignore
  }
  return removed;
}

export function resetEphemeralMediaStoreForTests(): void {
  ephemeralStore.clear();
}
