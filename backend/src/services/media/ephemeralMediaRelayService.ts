import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {Readable} from 'node:stream';
import {getEnv} from '../../config/env.js';
import {AppError} from '../../utils/errors.js';
import {logger} from '../../utils/logger.js';
import {isBlockedHostOrIp} from './mediaStorageService.js';
import {
  buildR2JobPrefix,
  DEFAULT_PRESIGNED_URL_TTL_SECONDS,
  getConfiguredCloudStorageClient,
  getPersistentStorageDiagnostics,
  isAllowedR2ObjectKey,
  isProductionEnvironment,
  LEGACY_PREFIX_IG_SCHEDULED,
  R2_PREFIX_FAILED,
  R2_PREFIX_PROCESSED,
  R2_PREFIX_PUBLISHED_BACKUP,
  R2_PREFIX_SCHEDULED,
  R2_PREFIX_TEMP,
  resolveActiveMediaStorageBackend,
  sanitizeR2KeySegment,
  type PersistentMediaBackendType,
  type PersistentObjectStorageClient,
} from './persistentMediaStorage.js';

export const INSTAGRAM_MAX_MEDIA_BYTES = 1024 * 1024 * 1024; // 1 GB Meta Reels limit
export const INSTAGRAM_MAX_COVER_BYTES = 8 * 1024 * 1024; // 8 MB Meta IG cover image limit
export const EPHEMERAL_MEDIA_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const POST_PUBLISH_CLEANUP_DELAY_MS = 24 * 60 * 60 * 1000; // 24 hours after successful publish
export const DEFAULT_CLOUD_STORAGE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB storage quota
export const DEFAULT_EPHEMERAL_MEDIA_DIR = path.join(os.tmpdir(), 'jeenex-ig-relay');
export const CLOUD_SCHEDULED_PREFIX = R2_PREFIX_SCHEDULED;
const ALL_CLOUD_MEDIA_PREFIXES = [
  R2_PREFIX_SCHEDULED,
  R2_PREFIX_FAILED,
  R2_PREFIX_PUBLISHED_BACKUP,
  R2_PREFIX_TEMP,
  LEGACY_PREFIX_IG_SCHEDULED,
] as const;

const MEDIA_ID_REGEX = /^igm_[a-f0-9]{24,48}$/;

export type EphemeralInstagramMediaKind = 'video' | 'cover';
export type EphemeralInstagramMediaPurpose = 'immediate' | 'schedule';
export type EphemeralMediaLifecycleStatus =
  | 'staged'
  | 'published_pending_cleanup'
  | 'failed_retained';

export interface EphemeralInstagramMediaRecord {
  mediaId: string;
  userId: string;
  jobId: string;
  kind: EphemeralInstagramMediaKind;
  purpose: EphemeralInstagramMediaPurpose;
  lifecycleStatus?: EphemeralMediaLifecycleStatus;
  storageBackend?: PersistentMediaBackendType;
  objectKey?: string | null;
  metaObjectKey?: string | null;
  fileName: string;
  filePath: string;
  storageDir: string;
  mimeType: string;
  fileSizeBytes: number;
  token: string;
  createdAtMs: number;
  expiresAtMs: number;
  publishedAtMs?: number | null;
  deleteAfterMs?: number | null;
  verifiedAtMs?: number | null;
}

export interface CloudStorageUsageSummary {
  usedBytes: number;
  userUsedBytes: number;
  quotaBytes: number;
  remainingBytes: number;
  fileCount: number;
  userFileCount: number;
  stagedScheduledCount: number;
  pendingCleanupCount: number;
  failedRetainedCount: number;
  postPublishCleanupDelayHours: number;
  storageBackend: PersistentMediaBackendType | 'configured_dir' | 'local_relay_disk';
  configuredDir: boolean;
}

export interface EphemeralMediaRelayOptions {
  storageDir?: string;
  ttlMs?: number;
  maxBytes?: number;
  quotaBytes?: number;
  nowMs?: number;
  purpose?: EphemeralInstagramMediaPurpose;
}

export interface StagedMediaResult {
  mediaId: string;
  mimeType: string;
  fileSizeBytes: number;
  expiresAt: string;
  storageBackend: PersistentMediaBackendType;
  verified: boolean;
  objectKey?: string | null;
  metaObjectKey?: string | null;
  bucketName?: string | null;
}

export function resolveConfiguredMediaStorageDir(explicitDir?: string): string {
  if (explicitDir?.trim()) {
    return path.resolve(explicitDir.trim());
  }
  try {
    const envDir = getEnv().MEDIA_STORAGE_DIR;
    if (envDir?.trim()) {
      return path.resolve(envDir.trim());
    }
  } catch {
    // Fall back safely when env is not initialized
  }
  return path.resolve(DEFAULT_EPHEMERAL_MEDIA_DIR);
}

export function resolveConfiguredMediaQuotaBytes(explicitQuotaBytes?: number): number {
  if (
    typeof explicitQuotaBytes === 'number' &&
    Number.isFinite(explicitQuotaBytes) &&
    explicitQuotaBytes > 0
  ) {
    return Math.floor(explicitQuotaBytes);
  }
  try {
    const envQuota = getEnv().MEDIA_STORAGE_QUOTA_BYTES;
    if (typeof envQuota === 'number' && Number.isFinite(envQuota) && envQuota > 0) {
      return Math.floor(envQuota);
    }
  } catch {
    // Fall back safely to default 10 GB quota
  }
  return DEFAULT_CLOUD_STORAGE_QUOTA_BYTES;
}

export function assertPersistentStorageReadyForSchedule(options?: {
  storageDir?: string;
}): PersistentMediaBackendType {
  const diagnostics = getPersistentStorageDiagnostics(options?.storageDir);
  if (diagnostics.activeBackend === 'ephemeral_local' && isProductionEnvironment()) {
    const r2Hint = diagnostics.r2PartialConfig && diagnostics.r2MissingVars.length > 0
      ? ` Missing Cloudflare R2 variable(s): ${diagnostics.r2MissingVars.join(', ')}.`
      : '';
    throw new AppError(
      `Persistent media storage is required for scheduled publishing in production (temporary /tmp storage is wiped on Render restarts). Configure Cloudflare R2 (R2_ACCOUNT_ID or R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME), S3-compatible storage, FIREBASE_STORAGE_BUCKET, or a mounted Render disk via MEDIA_STORAGE_DIR.${r2Hint}`,
      {
        statusCode: 503,
        code: 'PERSISTENT_MEDIA_STORAGE_NOT_CONFIGURED',
        details: {
          requiredOptions: [
            '(R2_ACCOUNT_ID or R2_ENDPOINT) + R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY + R2_BUCKET_NAME (Cloudflare R2)',
            'S3_BUCKET + S3_ACCESS_KEY_ID + S3_SECRET_ACCESS_KEY (+ S3_ENDPOINT)',
            'FIREBASE_STORAGE_BUCKET (uses existing Firebase Admin credentials)',
            'MEDIA_STORAGE_DIR pointing to a mounted persistent disk outside /tmp',
          ],
          r2PartialConfig: diagnostics.r2PartialConfig,
          r2MissingVars: diagnostics.r2MissingVars,
          envLoadError: diagnostics.envLoadError,
        },
        expose: true,
      }
    );
  }
  return diagnostics.activeBackend;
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
      createStream: () => Readable | Promise<Readable>;
    }
  | {status: 'unauthorized'}
  | {status: 'not_found'}
  | {status: 'expired'}
  | {status: 'range_not_satisfiable'; totalBytes: number};

const ephemeralStore = new Map<string, EphemeralInstagramMediaRecord>();
let cleanupTimerStarted = false;

function buildCloudObjectKeys(
  userId: string,
  jobId: string,
  mediaId: string,
  ext: string,
  options?: {
    purpose?: EphemeralInstagramMediaPurpose;
    kind?: EphemeralInstagramMediaKind;
    prefix?:
      | typeof R2_PREFIX_TEMP
      | typeof R2_PREFIX_SCHEDULED
      | typeof R2_PREFIX_PUBLISHED_BACKUP
      | typeof R2_PREFIX_FAILED
      | typeof LEGACY_PREFIX_IG_SCHEDULED;
  }
): {objectKey: string; metaObjectKey: string; jobPrefix: string} {
  const prefix =
    options?.prefix ??
    (options?.purpose === 'immediate' ? R2_PREFIX_TEMP : R2_PREFIX_SCHEDULED);
  const jobPrefix = buildR2JobPrefix(prefix, userId, jobId);
  const baseName =
    options?.purpose === 'schedule'
      ? options.kind === 'cover'
        ? 'cover'
        : 'source'
      : sanitizeR2KeySegment(mediaId);
  const safeExt = ext.replace(/[^a-zA-Z0-9.]/g, '');
  const metaName = sanitizeR2KeySegment(mediaId);
  return {
    jobPrefix,
    objectKey: `${jobPrefix}${baseName}${safeExt}`,
    metaObjectKey: `${jobPrefix}${metaName}.meta.json`,
  };
}

function getAllCloudJobPrefixes(userId: string, jobId: string): string[] {
  return [
    buildR2JobPrefix(R2_PREFIX_SCHEDULED, userId, jobId),
    buildR2JobPrefix(R2_PREFIX_FAILED, userId, jobId),
    buildR2JobPrefix(R2_PREFIX_PUBLISHED_BACKUP, userId, jobId),
    buildR2JobPrefix(R2_PREFIX_TEMP, userId, jobId),
    buildR2JobPrefix(LEGACY_PREFIX_IG_SCHEDULED, userId, jobId),
  ];
}

// Primary sidecar directory sits INSIDE storageDir so mounted persistent disks keep videos AND metadata together.
function getSidecarDir(storageDir: string): string {
  return path.join(path.resolve(storageDir), '.meta');
}

// Legacy sibling directory kept read-only for backward compatibility with older staged files.
function getLegacySidecarDir(storageDir: string): string {
  return path.resolve(`${path.resolve(storageDir)}.meta`);
}

function getSidecarFilePath(storageDir: string, mediaId: string): string | null {
  if (!MEDIA_ID_REGEX.test(mediaId)) {
    return null;
  }
  return path.join(getSidecarDir(storageDir), `${mediaId}.json`);
}

function getLegacySidecarFilePath(storageDir: string, mediaId: string): string | null {
  if (!MEDIA_ID_REGEX.test(mediaId)) {
    return null;
  }
  return path.join(getLegacySidecarDir(storageDir), `${mediaId}.json`);
}

async function writeFileAtomicAndSync(filePath: string, data: string | Buffer): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), {recursive: true});
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const handle = await fs.promises.open(tmpPath, 'w');
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.promises.rename(tmpPath, filePath);
}

async function syncFileToDisk(filePath: string): Promise<void> {
  const handle = await fs.promises.open(filePath, 'r+');
  try {
    await handle.sync();
  } catch {
    // Some filesystems do not support fsync on read-write handles
  } finally {
    await handle.close();
  }
}

async function writeSidecarRecord(record: EphemeralInstagramMediaRecord): Promise<void> {
  const jsonPayload = JSON.stringify(record);
  const isCloudRecord =
    (record.storageBackend === 's3' || record.storageBackend === 'firebase_storage') &&
    Boolean(record.metaObjectKey);

  if (isCloudRecord) {
    const cloud = getConfiguredCloudStorageClient();
    if (cloud && record.metaObjectKey) {
      await cloud.putObject({
        key: record.metaObjectKey,
        body: jsonPayload,
        contentType: 'application/json',
        sizeBytes: Buffer.byteLength(jsonPayload, 'utf8'),
      });
    }
    return;
  }

  const sidecarPath = getSidecarFilePath(record.storageDir, record.mediaId);
  if (!sidecarPath) return;
  await writeFileAtomicAndSync(sidecarPath, jsonPayload);
}

function parseSidecarJson(
  raw: string,
  expectedMediaId?: string
): EphemeralInstagramMediaRecord | null {
  try {
    const parsed = JSON.parse(raw) as Partial<EphemeralInstagramMediaRecord>;
    if (
      !parsed ||
      typeof parsed.mediaId !== 'string' ||
      !MEDIA_ID_REGEX.test(parsed.mediaId) ||
      (expectedMediaId && parsed.mediaId !== expectedMediaId) ||
      typeof parsed.userId !== 'string' ||
      !parsed.userId ||
      typeof parsed.jobId !== 'string' ||
      !parsed.jobId ||
      typeof parsed.mimeType !== 'string' ||
      !parsed.mimeType ||
      typeof parsed.token !== 'string' ||
      !parsed.token ||
      typeof parsed.expiresAtMs !== 'number' ||
      typeof parsed.createdAtMs !== 'number'
    ) {
      return null;
    }

    const storageBackend: PersistentMediaBackendType =
      parsed.storageBackend === 's3' ||
      parsed.storageBackend === 'firebase_storage' ||
      parsed.storageBackend === 'persistent_disk'
        ? parsed.storageBackend
        : 'ephemeral_local';

    const isCloud =
      storageBackend === 's3' || storageBackend === 'firebase_storage';

    let resolvedDir = '';
    let resolvedFile = '';
    if (isCloud) {
      if (
        typeof parsed.objectKey !== 'string' ||
        !isAllowedR2ObjectKey(parsed.objectKey) ||
        typeof parsed.metaObjectKey !== 'string' ||
        !isAllowedR2ObjectKey(parsed.metaObjectKey)
      ) {
        return null;
      }
      resolvedDir = typeof parsed.storageDir === 'string' ? parsed.storageDir : '';
      resolvedFile = parsed.objectKey;
    } else {
      if (
        typeof parsed.filePath !== 'string' ||
        !parsed.filePath ||
        typeof parsed.storageDir !== 'string' ||
        !parsed.storageDir
      ) {
        return null;
      }
      resolvedDir = path.resolve(parsed.storageDir);
      resolvedFile = path.resolve(parsed.filePath);
      if (!resolvedFile.startsWith(`${resolvedDir}${path.sep}`)) {
        return null;
      }
    }

    const lifecycleStatus: EphemeralMediaLifecycleStatus =
      parsed.lifecycleStatus === 'published_pending_cleanup' ||
      parsed.lifecycleStatus === 'failed_retained'
        ? parsed.lifecycleStatus
        : 'staged';

    return {
      mediaId: parsed.mediaId,
      userId: parsed.userId,
      jobId: parsed.jobId,
      kind: parsed.kind === 'cover' ? 'cover' : 'video',
      purpose: parsed.purpose === 'schedule' ? 'schedule' : 'immediate',
      lifecycleStatus,
      storageBackend,
      objectKey: typeof parsed.objectKey === 'string' ? parsed.objectKey : null,
      metaObjectKey: typeof parsed.metaObjectKey === 'string' ? parsed.metaObjectKey : null,
      fileName: typeof parsed.fileName === 'string' ? parsed.fileName : 'media',
      filePath: resolvedFile,
      storageDir: resolvedDir,
      mimeType: parsed.mimeType,
      fileSizeBytes: typeof parsed.fileSizeBytes === 'number' ? parsed.fileSizeBytes : 0,
      token: parsed.token,
      createdAtMs: parsed.createdAtMs,
      expiresAtMs: parsed.expiresAtMs,
      publishedAtMs: typeof parsed.publishedAtMs === 'number' ? parsed.publishedAtMs : null,
      deleteAfterMs: typeof parsed.deleteAfterMs === 'number' ? parsed.deleteAfterMs : null,
      verifiedAtMs: typeof parsed.verifiedAtMs === 'number' ? parsed.verifiedAtMs : null,
    };
  } catch {
    return null;
  }
}

function isCloudStoredRecord(rec: EphemeralInstagramMediaRecord): boolean {
  return (
    (rec.storageBackend === 's3' || rec.storageBackend === 'firebase_storage') &&
    Boolean(rec.objectKey && rec.metaObjectKey)
  );
}

function isRecordDueForCleanup(
  rec: EphemeralInstagramMediaRecord,
  nowMs: number
): boolean {
  if (nowMs <= 0) return false;
  const status = rec.lifecycleStatus ?? 'staged';
  // Failed scheduled videos are ALWAYS retained for safe manual/auto retry
  if (status === 'failed_retained') {
    return false;
  }
  // Successfully published scheduled media is ONLY deleted after 24 hours (deleteAfterMs)
  if (status === 'published_pending_cleanup') {
    return typeof rec.deleteAfterMs === 'number' && nowMs >= rec.deleteAfterMs;
  }
  // Active scheduled videos must not be swept before publishing succeeds
  if (rec.purpose === 'schedule') {
    return false;
  }
  return rec.expiresAtMs <= nowMs;
}

function hydrateFromSidecarSync(
  storageDir: string,
  nowMs: number,
  targetMediaId?: string
): EphemeralInstagramMediaRecord | null {
  const resolvedStorageDir = resolveConfiguredMediaStorageDir(storageDir);
  const dirsToCheck = [
    getSidecarDir(resolvedStorageDir),
    getLegacySidecarDir(resolvedStorageDir),
  ];

  try {
    if (targetMediaId) {
      const candidatePaths = [
        getSidecarFilePath(resolvedStorageDir, targetMediaId),
        getLegacySidecarFilePath(resolvedStorageDir, targetMediaId),
      ].filter((p): p is string => Boolean(p));

      for (const sidecarPath of candidatePaths) {
        if (!fs.existsSync(sidecarPath)) continue;
        const raw = fs.readFileSync(sidecarPath, 'utf8');
        const rec = parseSidecarJson(raw, targetMediaId);
        if (!rec || isRecordDueForCleanup(rec, nowMs)) continue;
        if (!fs.existsSync(rec.filePath)) continue;
        ephemeralStore.set(rec.mediaId, rec);
        return rec;
      }
      return null;
    }

    for (const sidecarDir of dirsToCheck) {
      if (!fs.existsSync(sidecarDir)) continue;
      const files = fs.readdirSync(sidecarDir, {withFileTypes: true});
      for (const entry of files) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const raw = fs.readFileSync(path.join(sidecarDir, entry.name), 'utf8');
        const rec = parseSidecarJson(raw);
        if (!rec || isRecordDueForCleanup(rec, nowMs)) continue;
        if (!fs.existsSync(rec.filePath)) continue;
        if (!ephemeralStore.has(rec.mediaId)) {
          ephemeralStore.set(rec.mediaId, rec);
        }
      }
    }
  } catch {
    // Ignore missing or unreadable sidecar directories
  }
  return null;
}

async function hydrateCloudRecords(
  cloud: PersistentObjectStorageClient,
  prefix: string,
  nowMs: number
): Promise<EphemeralInstagramMediaRecord[]> {
  const loaded: EphemeralInstagramMediaRecord[] = [];
  const listed = await cloud.listObjects(prefix);
  const metaKeys = listed
    .map((item) => item.key)
    .filter((key) => key.endsWith('.meta.json'));

  for (const metaKey of metaKeys) {
    try {
      const buf = await cloud.getObjectBuffer(metaKey);
      if (!buf) continue;
      const rec = parseSidecarJson(buf.toString('utf8'));
      if (!rec) continue;
      if (isRecordDueForCleanup(rec, nowMs)) continue;
      ephemeralStore.set(rec.mediaId, rec);
      loaded.push(rec);
    } catch {
      // Ignore individual unreadable metadata files during scan
    }
  }

  return loaded;
}

function ensureCleanupTimer(): void {
  if (cleanupTimerStarted) return;
  cleanupTimerStarted = true;
  const timer = setInterval(() => {
    void cleanupUnusedOrDueMedia();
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

export function resolveDeliveryUrlForStagedMedia(
  record: EphemeralInstagramMediaRecord,
  options: {
    publicOrigin?: string | null;
    mediaRoutePrefix?: string;
    allowHttpForLocalTest?: boolean;
    presignedExpiresSeconds?: number;
  } = {}
): string {
  if (isCloudStoredRecord(record) && record.objectKey) {
    const cloud = getConfiguredCloudStorageClient();
    if (cloud?.createPresignedGetUrl) {
      try {
        const signed = cloud.createPresignedGetUrl(
          record.objectKey,
          options.presignedExpiresSeconds ?? DEFAULT_PRESIGNED_URL_TTL_SECONDS
        );
        if (
          signed.startsWith('https://') ||
          (options.allowHttpForLocalTest && signed.startsWith('http://'))
        ) {
          return signed;
        }
      } catch {
        // Fall through to authenticated backend HTTPS relay URL
      }
    }
  }

  return buildEphemeralInstagramDeliveryUrl({
    mediaId: record.mediaId,
    token: record.token,
    publicOrigin: options.publicOrigin,
    mediaRoutePrefix: options.mediaRoutePrefix,
    allowHttpForLocalTest: options.allowHttpForLocalTest,
  });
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

async function removeRecordFiles(entry: EphemeralInstagramMediaRecord): Promise<void> {
  if (isCloudStoredRecord(entry)) {
    const cloud = getConfiguredCloudStorageClient();
    if (cloud) {
      if (entry.objectKey) {
        await cloud.deleteObject(entry.objectKey).catch(() => false);
      }
      if (entry.metaObjectKey) {
        await cloud.deleteObject(entry.metaObjectKey).catch(() => false);
      }
    }
    return;
  }

  await unlinkSafe(entry.filePath);
  const sidecarPath = getSidecarFilePath(entry.storageDir, entry.mediaId);
  if (sidecarPath) {
    await unlinkSafe(sidecarPath);
  }
  const legacyPath = getLegacySidecarFilePath(entry.storageDir, entry.mediaId);
  if (legacyPath) {
    await unlinkSafe(legacyPath);
  }
}

async function readFirstByteFromStream(stream: Readable): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    let bytesRead = 0;
    const onData = (chunk: Buffer | string) => {
      bytesRead += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      if (bytesRead >= 1) {
        cleanup();
        stream.destroy();
        resolve(bytesRead);
      }
    };
    const onEnd = () => {
      cleanup();
      resolve(bytesRead);
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', onError);
    };
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
  });
}

async function verifyPersistedMediaRecord(
  record: EphemeralInstagramMediaRecord,
  cloud: PersistentObjectStorageClient | null
): Promise<void> {
  if (isCloudStoredRecord(record)) {
    if (!cloud || !record.objectKey || !record.metaObjectKey) {
      throw new AppError(
        'Cloud storage backend became unavailable before verifying the uploaded media.',
        {
          statusCode: 503,
          code: 'MEDIA_PERSISTENCE_VERIFICATION_FAILED',
          expose: true,
        }
      );
    }

    const head = await cloud.headObject(record.objectKey);
    if (!head.exists || head.sizeBytes !== record.fileSizeBytes || head.sizeBytes <= 0) {
      throw new AppError(
        'Uploaded scheduled media could not be verified in cloud storage (size mismatch or missing object).',
        {
          statusCode: 502,
          code: 'MEDIA_PERSISTENCE_VERIFICATION_FAILED',
          expose: true,
        }
      );
    }

    const readCheck = await cloud.getObjectStream(record.objectKey, {start: 0, end: 0});
    const firstBytes = await readFirstByteFromStream(readCheck.stream);
    if (firstBytes < 1) {
      throw new AppError(
        'Uploaded scheduled media object is not readable from cloud storage.',
        {
          statusCode: 502,
          code: 'MEDIA_PERSISTENCE_VERIFICATION_FAILED',
          expose: true,
        }
      );
    }

    const metaBuf = await cloud.getObjectBuffer(record.metaObjectKey);
    const parsedMeta = metaBuf ? parseSidecarJson(metaBuf.toString('utf8'), record.mediaId) : null;
    if (
      !parsedMeta ||
      parsedMeta.userId !== record.userId ||
      parsedMeta.jobId !== record.jobId ||
      parsedMeta.fileSizeBytes !== record.fileSizeBytes
    ) {
      throw new AppError(
        'Uploaded scheduled media metadata could not be verified in cloud storage.',
        {
          statusCode: 502,
          code: 'MEDIA_PERSISTENCE_VERIFICATION_FAILED',
          expose: true,
        }
      );
    }
    return;
  }

  const stat = await fs.promises.stat(record.filePath).catch(() => null);
  if (!stat || !stat.isFile() || stat.size !== record.fileSizeBytes || stat.size <= 0) {
    throw new AppError(
      'Uploaded scheduled media file could not be verified on disk (size mismatch or missing file).',
      {
        statusCode: 502,
        code: 'MEDIA_PERSISTENCE_VERIFICATION_FAILED',
        expose: true,
      }
    );
  }

  const handle = await fs.promises.open(record.filePath, 'r');
  try {
    const probe = Buffer.alloc(1);
    const {bytesRead} = await handle.read(probe, 0, 1, 0);
    if (bytesRead < 1) {
      throw new AppError(
        'Uploaded scheduled media file is not readable on disk.',
        {
          statusCode: 502,
          code: 'MEDIA_PERSISTENCE_VERIFICATION_FAILED',
          expose: true,
        }
      );
    }
  } finally {
    await handle.close();
  }

  const sidecarPath = getSidecarFilePath(record.storageDir, record.mediaId);
  const rawSidecar = sidecarPath
    ? await fs.promises.readFile(sidecarPath, 'utf8').catch(() => '')
    : '';
  const parsedSidecar = rawSidecar ? parseSidecarJson(rawSidecar, record.mediaId) : null;
  if (
    !parsedSidecar ||
    parsedSidecar.userId !== record.userId ||
    parsedSidecar.jobId !== record.jobId ||
    parsedSidecar.fileSizeBytes !== record.fileSizeBytes
  ) {
    throw new AppError(
      'Uploaded scheduled media metadata could not be verified on disk.',
      {
        statusCode: 502,
        code: 'MEDIA_PERSISTENCE_VERIFICATION_FAILED',
        expose: true,
      }
    );
  }
}

export async function cleanupExpiredEphemeralMedia(
  options: {storageDir?: string; nowMs?: number; ttlMs?: number} = {}
): Promise<number> {
  const nowMs = options.nowMs ?? Date.now();
  const orphanTtlMs = options.ttlMs ?? EPHEMERAL_MEDIA_TTL_MS;
  const storageDir = resolveConfiguredMediaStorageDir(options.storageDir);
  let removed = 0;

  // Hydrate active/retained/pending-cleanup records from local sidecars first
  hydrateFromSidecarSync(storageDir, 0);

  // Clean due records in cloud storage (published 24h ago or expired immediate)
  const cloud = getConfiguredCloudStorageClient();
  if (cloud) {
    const seenMetaKeys = new Set<string>();
    for (const prefix of ALL_CLOUD_MEDIA_PREFIXES) {
      try {
        const listed = await cloud.listObjects(prefix);
        const metaKeys = listed
          .map((item) => item.key)
          .filter((key) => key.endsWith('.meta.json'));

        for (const metaKey of metaKeys) {
          if (seenMetaKeys.has(metaKey)) continue;
          seenMetaKeys.add(metaKey);
          const buf = await cloud.getObjectBuffer(metaKey).catch(() => null);
          const rec = buf ? parseSidecarJson(buf.toString('utf8')) : null;
          if (rec && isRecordDueForCleanup(rec, nowMs)) {
            ephemeralStore.delete(rec.mediaId);
            await removeRecordFiles(rec);
            removed += 1;
          }
        }
      } catch (error) {
        logger.warn('Failed sweeping expired cloud scheduled media', {
          prefix,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  // Clean due records from in-memory map (matching local dir or cloud)
  for (const [mediaId, entry] of ephemeralStore.entries()) {
    if (isCloudStoredRecord(entry)) {
      if (isRecordDueForCleanup(entry, nowMs)) {
        ephemeralStore.delete(mediaId);
        await removeRecordFiles(entry);
        removed += 1;
      }
      continue;
    }
    if (path.resolve(entry.storageDir) !== storageDir) continue;
    if (isRecordDueForCleanup(entry, nowMs)) {
      ephemeralStore.delete(mediaId);
      await removeRecordFiles(entry);
      removed += 1;
    }
  }

  // Clean expired or corrupted local sidecars (both primary .meta and legacy sibling .meta)
  for (const sidecarDir of [getSidecarDir(storageDir), getLegacySidecarDir(storageDir)]) {
    try {
      const sidecarEntries = await fs.promises.readdir(sidecarDir, {withFileTypes: true});
      for (const sEntry of sidecarEntries) {
        if (!sEntry.isFile() || !sEntry.name.endsWith('.json')) continue;
        const sidecarPath = path.join(sidecarDir, sEntry.name);
        const raw = await fs.promises.readFile(sidecarPath, 'utf8').catch(() => '');
        const rec = parseSidecarJson(raw);
        if (!rec || isRecordDueForCleanup(rec, nowMs)) {
          if (rec) {
            ephemeralStore.delete(rec.mediaId);
            await unlinkSafe(rec.filePath);
            removed += 1;
          }
          await unlinkSafe(sidecarPath);
        }
      }
    } catch {
      // Sidecar directory may not exist
    }
  }

  // Clean ONLY untracked orphan local files older than orphanTtlMs
  try {
    const entries = await fs.promises.readdir(storageDir, {withFileTypes: true});
    for (const dirEntry of entries) {
      if (!dirEntry.isFile()) continue;
      const fullPath = path.resolve(path.join(storageDir, dirEntry.name));
      const tracked = Array.from(ephemeralStore.values()).some(
        (item) => !isCloudStoredRecord(item) && path.resolve(item.filePath) === fullPath
      );
      if (tracked) continue;
      const stat = await fs.promises.stat(fullPath).catch(() => null);
      if (stat && nowMs - stat.mtimeMs >= orphanTtlMs) {
        await unlinkSafe(fullPath);
        removed += 1;
      }
    }
  } catch {
    // Directory may not exist yet; safe to ignore
  }

  return removed;
}

export async function cleanupUnusedOrDueMedia(
  options: {storageDir?: string; nowMs?: number} = {}
): Promise<number> {
  return cleanupExpiredEphemeralMedia({
    storageDir: options.storageDir,
    nowMs: options.nowMs ?? Date.now(),
    ttlMs: EPHEMERAL_MEDIA_TTL_MS,
  });
}

export async function markScheduledMediaPublishedForDelayedCleanup(
  userId: string,
  jobId: string,
  nowMs: number = Date.now(),
  delayMs: number = POST_PUBLISH_CLEANUP_DELAY_MS,
  storageDir?: string
): Promise<{updatedCount: number; deleteAfterIso: string | null}> {
  const resolvedDir = resolveConfiguredMediaStorageDir(storageDir);
  hydrateFromSidecarSync(resolvedDir, 0);

  const cloud = getConfiguredCloudStorageClient();
  if (cloud) {
    for (const jobPrefix of getAllCloudJobPrefixes(userId, jobId)) {
      await hydrateCloudRecords(cloud, jobPrefix, 0).catch(() => []);
    }
  }

  const safeDelayMs = Math.max(60_000, delayMs);
  const deleteAfterMs = nowMs + safeDelayMs;
  let updatedCount = 0;

  for (const [mediaId, entry] of ephemeralStore.entries()) {
    if (entry.userId !== userId || entry.jobId !== jobId) continue;

    // On real Cloudflare R2 buckets, archive published media into published-backup/{userId}/{jobId}/
    // (15-day R2 lifecycle rule) and remove it from scheduled/.
    if (
      cloud?.isR2 &&
      cloud.copyObject &&
      isCloudStoredRecord(entry) &&
      entry.objectKey &&
      entry.metaObjectKey &&
      !entry.objectKey.startsWith(R2_PREFIX_PUBLISHED_BACKUP)
    ) {
      const oldObjectKey = entry.objectKey;
      const oldMetaObjectKey = entry.metaObjectKey;
      const ext = path.extname(oldObjectKey) || (entry.kind === 'cover' ? '.jpg' : '.mp4');
      const backupKeys = buildCloudObjectKeys(userId, jobId, entry.mediaId, ext, {
        purpose: 'schedule',
        kind: entry.kind,
        prefix: R2_PREFIX_PUBLISHED_BACKUP,
      });
      try {
        await cloud.copyObject(oldObjectKey, backupKeys.objectKey);
        const backupHead = await cloud.headObject(backupKeys.objectKey);
        if (backupHead.exists && backupHead.sizeBytes === entry.fileSizeBytes) {
          const archived: EphemeralInstagramMediaRecord = {
            ...entry,
            lifecycleStatus: 'published_pending_cleanup',
            objectKey: backupKeys.objectKey,
            metaObjectKey: backupKeys.metaObjectKey,
            filePath: backupKeys.objectKey,
            publishedAtMs: nowMs,
            deleteAfterMs,
            expiresAtMs: Math.max(entry.expiresAtMs, deleteAfterMs),
          };
          ephemeralStore.set(mediaId, archived);
          await writeSidecarRecord(archived);
          await cloud.deleteObject(oldObjectKey).catch(() => false);
          await cloud.deleteObject(oldMetaObjectKey).catch(() => false);
          updatedCount += 1;
          continue;
        }
      } catch (archiveErr) {
        logger.warn('Failed archiving published media to published-backup/; retaining in scheduled/', {
          userId,
          jobId,
          error: archiveErr instanceof Error ? archiveErr.message : String(archiveErr),
        });
      }
    }

    const updated: EphemeralInstagramMediaRecord = {
      ...entry,
      lifecycleStatus: 'published_pending_cleanup',
      publishedAtMs: nowMs,
      deleteAfterMs,
      expiresAtMs: Math.max(entry.expiresAtMs, deleteAfterMs),
    };
    ephemeralStore.set(mediaId, updated);
    await writeSidecarRecord(updated);
    updatedCount += 1;
  }

  return {
    updatedCount,
    deleteAfterIso: updatedCount > 0 ? new Date(deleteAfterMs).toISOString() : null,
  };
}

export async function markScheduledMediaFailedRetained(
  userId: string,
  jobId: string,
  storageDir?: string
): Promise<number> {
  const resolvedDir = resolveConfiguredMediaStorageDir(storageDir);
  hydrateFromSidecarSync(resolvedDir, 0);

  const cloud = getConfiguredCloudStorageClient();
  if (cloud) {
    for (const jobPrefix of getAllCloudJobPrefixes(userId, jobId)) {
      await hydrateCloudRecords(cloud, jobPrefix, 0).catch(() => []);
    }
  }

  let updatedCount = 0;

  for (const [mediaId, entry] of ephemeralStore.entries()) {
    if (entry.userId !== userId || entry.jobId !== jobId) continue;

    if (
      cloud?.isR2 &&
      cloud.copyObject &&
      isCloudStoredRecord(entry) &&
      entry.objectKey &&
      entry.metaObjectKey &&
      !entry.objectKey.startsWith(R2_PREFIX_FAILED)
    ) {
      const oldObjectKey = entry.objectKey;
      const oldMetaObjectKey = entry.metaObjectKey;
      const ext = path.extname(oldObjectKey) || (entry.kind === 'cover' ? '.jpg' : '.mp4');
      const failedKeys = buildCloudObjectKeys(userId, jobId, entry.mediaId, ext, {
        purpose: 'schedule',
        kind: entry.kind,
        prefix: R2_PREFIX_FAILED,
      });
      try {
        await cloud.copyObject(oldObjectKey, failedKeys.objectKey);
        const failedHead = await cloud.headObject(failedKeys.objectKey);
        if (failedHead.exists && failedHead.sizeBytes === entry.fileSizeBytes) {
          const retained: EphemeralInstagramMediaRecord = {
            ...entry,
            purpose: 'schedule',
            lifecycleStatus: 'failed_retained',
            objectKey: failedKeys.objectKey,
            metaObjectKey: failedKeys.metaObjectKey,
            filePath: failedKeys.objectKey,
            deleteAfterMs: null,
          };
          ephemeralStore.set(mediaId, retained);
          await writeSidecarRecord(retained);
          await cloud.deleteObject(oldObjectKey).catch(() => false);
          await cloud.deleteObject(oldMetaObjectKey).catch(() => false);
          updatedCount += 1;
          continue;
        }
      } catch (archiveErr) {
        logger.warn('Failed archiving failed media to failed/; retaining in scheduled/', {
          userId,
          jobId,
          error: archiveErr instanceof Error ? archiveErr.message : String(archiveErr),
        });
      }
    }

    const updated: EphemeralInstagramMediaRecord = {
      ...entry,
      purpose: 'schedule',
      lifecycleStatus: 'failed_retained',
      deleteAfterMs: null,
    };
    ephemeralStore.set(mediaId, updated);
    await writeSidecarRecord(updated);
    updatedCount += 1;
  }

  return updatedCount;
}

export async function getCloudStorageUsage(
  options: {userId?: string; storageDir?: string; quotaBytes?: number} = {}
): Promise<CloudStorageUsageSummary> {
  const resolvedDir = resolveConfiguredMediaStorageDir(options.storageDir);
  const quotaBytes = resolveConfiguredMediaQuotaBytes(options.quotaBytes);
  hydrateFromSidecarSync(resolvedDir, 0);

  const cloud = getConfiguredCloudStorageClient();
  if (cloud) {
    for (const prefix of ALL_CLOUD_MEDIA_PREFIXES) {
      await hydrateCloudRecords(cloud, prefix, 0).catch(() => []);
    }
  }

  let usedBytes = 0;
  let userUsedBytes = 0;
  let fileCount = 0;
  let userFileCount = 0;
  let stagedScheduledCount = 0;
  let pendingCleanupCount = 0;
  let failedRetainedCount = 0;

  for (const entry of ephemeralStore.values()) {
    let size = 0;
    if (isCloudStoredRecord(entry)) {
      if (!cloud || !entry.objectKey) continue;
      size = entry.fileSizeBytes;
      if (size <= 0) {
        const head = await cloud.headObject(entry.objectKey).catch(() => null);
        if (!head?.exists) continue;
        size = head.sizeBytes;
      }
    } else {
      if (path.resolve(entry.storageDir) !== resolvedDir) continue;
      const stat = await fs.promises.stat(entry.filePath).catch(() => null);
      if (!stat || !stat.isFile()) continue;
      size = stat.size > 0 ? stat.size : entry.fileSizeBytes;
    }

    usedBytes += size;
    fileCount += 1;

    const status = entry.lifecycleStatus ?? 'staged';
    if (status === 'published_pending_cleanup') {
      pendingCleanupCount += 1;
    } else if (status === 'failed_retained') {
      failedRetainedCount += 1;
    } else if (entry.purpose === 'schedule') {
      stagedScheduledCount += 1;
    }

    if (options.userId && entry.userId === options.userId) {
      userUsedBytes += size;
      userFileCount += 1;
    }
  }

  const activeBackend = resolveActiveMediaStorageBackend(options.storageDir);
  let envHasCustomDir = false;
  try {
    envHasCustomDir = Boolean(getEnv().MEDIA_STORAGE_DIR?.trim());
  } catch {
    envHasCustomDir = false;
  }
  const configuredDir = Boolean(
    activeBackend !== 'ephemeral_local' || options.storageDir?.trim() || envHasCustomDir
  );

  return {
    usedBytes,
    userUsedBytes,
    quotaBytes,
    remainingBytes: Math.max(0, quotaBytes - usedBytes),
    fileCount,
    userFileCount,
    stagedScheduledCount,
    pendingCleanupCount,
    failedRetainedCount,
    postPublishCleanupDelayHours: Math.round(POST_PUBLISH_CLEANUP_DELAY_MS / (60 * 60 * 1000)),
    storageBackend:
      activeBackend === 's3' || activeBackend === 'firebase_storage' || activeBackend === 'persistent_disk'
        ? activeBackend
        : configuredDir
          ? 'configured_dir'
          : 'local_relay_disk',
    configuredDir,
  };
}

export async function deleteEphemeralInstagramMedia(mediaId: string): Promise<boolean> {
  const existing = ephemeralStore.get(mediaId);
  if (!existing) {
    return false;
  }
  ephemeralStore.delete(mediaId);
  await removeRecordFiles(existing);
  return true;
}

export async function deleteEphemeralInstagramMediaForJob(
  userId: string,
  jobId: string,
  kind?: EphemeralInstagramMediaKind,
  storageDir?: string
): Promise<number> {
  const resolvedDir = resolveConfiguredMediaStorageDir(storageDir);
  hydrateFromSidecarSync(resolvedDir, 0);

  const cloud = getConfiguredCloudStorageClient();
  if (cloud) {
    for (const jobPrefix of getAllCloudJobPrefixes(userId, jobId)) {
      await hydrateCloudRecords(cloud, jobPrefix, 0).catch(() => []);
    }
  }

  let deletedCount = 0;
  for (const [mediaId, entry] of ephemeralStore.entries()) {
    if (
      entry.userId === userId &&
      entry.jobId === jobId &&
      (!kind || entry.kind === kind)
    ) {
      ephemeralStore.delete(mediaId);
      await removeRecordFiles(entry);
      deletedCount += 1;
    }
  }
  return deletedCount;
}

export interface DeletedHistoryMediaResult {
  deletedCloudObjects: number;
  deletedLocalFiles: number;
  cloudConfigured: boolean;
}

function getAllHistoryMediaPrefixes(userId: string, jobId: string): string[] {
  return [
    buildR2JobPrefix(R2_PREFIX_SCHEDULED, userId, jobId),
    buildR2JobPrefix(R2_PREFIX_PROCESSED, userId, jobId),
    buildR2JobPrefix(R2_PREFIX_FAILED, userId, jobId),
    buildR2JobPrefix(R2_PREFIX_PUBLISHED_BACKUP, userId, jobId),
    buildR2JobPrefix(R2_PREFIX_TEMP, userId, jobId),
    buildR2JobPrefix(LEGACY_PREFIX_IG_SCHEDULED, userId, jobId),
  ];
}

function isAuthorizedHistoryObjectKey(key: string, allowedPrefixes: string[]): boolean {
  if (!key || !isAllowedR2ObjectKey(key)) return false;
  if (key.includes('..') || key.includes('\\')) return false;
  const segments = key.split('/');
  if (segments.some((seg) => seg === '.' || seg === '..' || seg.length === 0)) {
    return false;
  }
  return allowedPrefixes.some((prefix) => key.startsWith(prefix));
}

/**
 * Removes all local staged media and Cloudflare R2 / cloud storage objects belonging
 * strictly to the specified (userId, jobId) pair. Any unrelated file, other job's media,
 * or other user's key is rejected before deletion.
 */
export async function deleteAllMediaForDeletedHistoryJob(
  userId: string,
  jobId: string,
  options?: {
    explicitKeys?: Array<string | null | undefined>;
    storageDir?: string;
  }
): Promise<DeletedHistoryMediaResult> {
  const safeUserId = userId.trim();
  const safeJobId = jobId.trim();
  if (!safeUserId || !safeJobId) {
    return {
      deletedCloudObjects: 0,
      deletedLocalFiles: 0,
      cloudConfigured: Boolean(getConfiguredCloudStorageClient()),
    };
  }

  const deletedLocalFiles = await deleteEphemeralInstagramMediaForJob(
    safeUserId,
    safeJobId,
    undefined,
    options?.storageDir
  );

  const cloud = getConfiguredCloudStorageClient();
  if (!cloud) {
    return {
      deletedCloudObjects: 0,
      deletedLocalFiles,
      cloudConfigured: false,
    };
  }

  const allowedPrefixes = getAllHistoryMediaPrefixes(safeUserId, safeJobId);
  const keysToDelete = new Set<string>();

  for (const prefix of allowedPrefixes) {
    const objects = await cloud.listObjects(prefix);
    for (const obj of objects) {
      if (isAuthorizedHistoryObjectKey(obj.key, allowedPrefixes)) {
        keysToDelete.add(obj.key);
      }
    }
  }

  for (const rawKey of options?.explicitKeys ?? []) {
    const candidate = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (candidate && isAuthorizedHistoryObjectKey(candidate, allowedPrefixes)) {
      keysToDelete.add(candidate);
    }
  }

  let deletedCloudObjects = 0;
  for (const key of keysToDelete) {
    const deleted = await cloud.deleteObject(key);
    if (deleted) {
      deletedCloudObjects += 1;
    }
  }

  return {
    deletedCloudObjects,
    deletedLocalFiles,
    cloudConfigured: true,
  };
}

export function getStagedEphemeralMediaForJob(
  userId: string,
  jobId: string,
  nowMs: number = Date.now(),
  kind: EphemeralInstagramMediaKind = 'video',
  storageDir?: string
): EphemeralInstagramMediaRecord | null {
  const resolvedDir = resolveConfiguredMediaStorageDir(storageDir);
  let latest: EphemeralInstagramMediaRecord | null = null;
  for (const entry of ephemeralStore.values()) {
    if (entry.userId !== userId || entry.jobId !== jobId) continue;
    if ((entry.kind ?? 'video') !== kind) continue;
    if (isRecordDueForCleanup(entry, nowMs)) continue;
    if (!latest || entry.createdAtMs > latest.createdAtMs) {
      latest = entry;
    }
  }
  if (!latest) {
    hydrateFromSidecarSync(resolvedDir, nowMs);
    for (const entry of ephemeralStore.values()) {
      if (entry.userId !== userId || entry.jobId !== jobId) continue;
      if ((entry.kind ?? 'video') !== kind) continue;
      if (isRecordDueForCleanup(entry, nowMs)) continue;
      if (!latest || entry.createdAtMs > latest.createdAtMs) {
        latest = entry;
      }
    }
  }
  return latest ? {...latest} : null;
}

export async function resolveStagedEphemeralMediaForJob(
  userId: string,
  jobId: string,
  nowMs: number = Date.now(),
  kind: EphemeralInstagramMediaKind = 'video',
  storageDir?: string
): Promise<EphemeralInstagramMediaRecord | null> {
  const localMatch = getStagedEphemeralMediaForJob(userId, jobId, nowMs, kind, storageDir);
  if (localMatch) {
    return localMatch;
  }

  const cloud = getConfiguredCloudStorageClient();
  if (!cloud) {
    return null;
  }

  for (const jobPrefix of getAllCloudJobPrefixes(userId, jobId)) {
    const records = await hydrateCloudRecords(cloud, jobPrefix, nowMs).catch(() => []);
    let latest: EphemeralInstagramMediaRecord | null = null;
    for (const entry of records) {
      if (entry.userId !== userId || entry.jobId !== jobId) continue;
      if ((entry.kind ?? 'video') !== kind) continue;
      if (isRecordDueForCleanup(entry, nowMs)) continue;
      if (!latest || entry.createdAtMs > latest.createdAtMs) {
        latest = entry;
      }
    }
    if (latest) {
      return {...latest};
    }
  }
  return null;
}

async function writeSourceToFile(
  filePath: string,
  sourceStream: Readable | Buffer | Uint8Array,
  allowedByQuota: number,
  maxBytes: number
): Promise<number> {
  let writtenBytes = 0;

  if (Buffer.isBuffer(sourceStream) || sourceStream instanceof Uint8Array) {
    const buf = Buffer.isBuffer(sourceStream)
      ? sourceStream
      : Buffer.from(sourceStream);
    if (buf.length === 0) {
      throw new AppError('Uploaded video file is empty (0 bytes).', {
        statusCode: 400,
        code: 'INSTAGRAM_EMPTY_VIDEO_FILE',
        expose: true,
      });
    }
    if (buf.length > allowedByQuota) {
      const isQuotaErr = buf.length <= maxBytes;
      throw new AppError(
        isQuotaErr
          ? 'Insufficient space remaining in the 10 GB cloud scheduling storage quota.'
          : 'Video exceeds Instagram Reels 1 GB maximum file size limit.',
        {
          statusCode: isQuotaErr ? 507 : 413,
          code: isQuotaErr ? 'STORAGE_QUOTA_EXCEEDED' : 'INSTAGRAM_VIDEO_TOO_LARGE',
          expose: true,
        }
      );
    }
    await fs.promises.writeFile(filePath, buf);
    await syncFileToDisk(filePath);
    return buf.length;
  }

  await new Promise<void>((resolve, reject) => {
    const readable = sourceStream as Readable;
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
      if (writtenBytes > allowedByQuota) {
        const isQuotaErr = writtenBytes <= maxBytes;
        fail(
          new AppError(
            isQuotaErr
              ? 'Insufficient space remaining in the 10 GB cloud scheduling storage quota.'
              : 'Video exceeds Instagram Reels 1 GB maximum file size limit.',
            {
              statusCode: isQuotaErr ? 507 : 413,
              code: isQuotaErr ? 'STORAGE_QUOTA_EXCEEDED' : 'INSTAGRAM_VIDEO_TOO_LARGE',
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

  await syncFileToDisk(filePath);
  return writtenBytes;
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
): Promise<StagedMediaResult> {
  ensureCleanupTimer();

  const purpose: EphemeralInstagramMediaPurpose =
    options.purpose === 'schedule' ? 'schedule' : 'immediate';

  const activeBackend =
    purpose === 'schedule'
      ? assertPersistentStorageReadyForSchedule({storageDir: options.storageDir})
      : resolveActiveMediaStorageBackend(options.storageDir);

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
  const quotaBytes = resolveConfiguredMediaQuotaBytes(options.quotaBytes);
  const storageDir = resolveConfiguredMediaStorageDir(options.storageDir);
  const cloud =
    activeBackend === 's3' || activeBackend === 'firebase_storage'
      ? getConfiguredCloudStorageClient()
      : null;

  // Run safe cleanup of only expired immediate / 24h-elapsed published / orphan files first
  await cleanupExpiredEphemeralMedia({storageDir, nowMs, ttlMs: EPHEMERAL_MEDIA_TTL_MS});
  // Replace only prior staged video for the same user+job (preserve staged cover image if already uploaded)
  await deleteEphemeralInstagramMediaForJob(params.userId, params.jobId, 'video', storageDir);

  const usageBefore = await getCloudStorageUsage({
    userId: params.userId,
    storageDir,
    quotaBytes,
  });
  const allowedByQuota = Math.min(maxBytes, usageBefore.remainingBytes);
  if (usageBefore.remainingBytes <= 0) {
    throw new AppError(
      'Cloud scheduling storage quota (10 GB) is full. Wait for published videos to auto-clean after 24 hours or cancel unused scheduled posts.',
      {
        statusCode: 507,
        code: 'STORAGE_QUOTA_EXCEEDED',
        expose: true,
      }
    );
  }

  const mediaId = `igm_${crypto.randomBytes(16).toString('hex')}`;
  const ext = normalizedMime === 'video/quicktime' ? '.mov' : '.mp4';
  const token = crypto.randomBytes(32).toString('base64url');

  let record: EphemeralInstagramMediaRecord;

  if (cloud) {
    const spoolPath = path.join(os.tmpdir(), `jeenex-upload-${mediaId}${ext}`);
    const {objectKey, metaObjectKey} = buildCloudObjectKeys(
      params.userId,
      params.jobId,
      mediaId,
      ext,
      {purpose, kind: 'video'}
    );
    let writtenBytes = 0;

    try {
      writtenBytes = await writeSourceToFile(
        spoolPath,
        params.sourceStream,
        allowedByQuota,
        maxBytes
      );

      await cloud.putObject({
        key: objectKey,
        body: '',
        filePath: spoolPath,
        contentType: normalizedMime,
        sizeBytes: writtenBytes,
      });

      record = {
        mediaId,
        userId: params.userId,
        jobId: params.jobId,
        kind: 'video',
        purpose,
        lifecycleStatus: 'staged',
        storageBackend: cloud.backend,
        objectKey,
        metaObjectKey,
        fileName: params.fileName,
        filePath: objectKey,
        storageDir: '',
        mimeType: normalizedMime,
        fileSizeBytes: writtenBytes,
        token,
        createdAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs,
        publishedAtMs: null,
        deleteAfterMs: null,
        verifiedAtMs: nowMs,
      };

      await writeSidecarRecord(record);
      await verifyPersistedMediaRecord(record, cloud);
      ephemeralStore.set(mediaId, record);
    } catch (error) {
      await cloud.deleteObject(objectKey).catch(() => false);
      await cloud.deleteObject(metaObjectKey).catch(() => false);
      throw error;
    } finally {
      await unlinkSafe(spoolPath);
    }
  } else {
    await fs.promises.mkdir(storageDir, {recursive: true});
    const filePath = path.join(storageDir, `${mediaId}${ext}`);
    const sidecarPath = getSidecarFilePath(storageDir, mediaId);

    try {
      const writtenBytes = await writeSourceToFile(
        filePath,
        params.sourceStream,
        allowedByQuota,
        maxBytes
      );

      record = {
        mediaId,
        userId: params.userId,
        jobId: params.jobId,
        kind: 'video',
        purpose,
        lifecycleStatus: 'staged',
        storageBackend: activeBackend,
        objectKey: null,
        metaObjectKey: null,
        fileName: params.fileName,
        filePath,
        storageDir,
        mimeType: normalizedMime,
        fileSizeBytes: writtenBytes,
        token,
        createdAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs,
        publishedAtMs: null,
        deleteAfterMs: null,
        verifiedAtMs: nowMs,
      };

      await writeSidecarRecord(record);
      await verifyPersistedMediaRecord(record, null);
      ephemeralStore.set(mediaId, record);
    } catch (error) {
      await unlinkSafe(filePath);
      if (sidecarPath) {
        await unlinkSafe(sidecarPath);
      }
      throw error;
    }
  }

  logger.info('Staged and verified Instagram media for automatic Reel delivery', {
    userId: params.userId,
    jobId: params.jobId,
    mediaId,
    purpose,
    storageBackend: record.storageBackend,
    mimeType: normalizedMime,
    fileSizeBytes: record.fileSizeBytes,
    verified: true,
  });

  return {
    mediaId,
    mimeType: normalizedMime,
    fileSizeBytes: record.fileSizeBytes,
    expiresAt: new Date(record.expiresAtMs).toISOString(),
    storageBackend: record.storageBackend ?? activeBackend,
    verified: true,
    objectKey: record.objectKey ?? null,
    metaObjectKey: record.metaObjectKey ?? null,
    bucketName: cloud?.bucketName ?? null,
  };
}

export async function stageEphemeralInstagramCoverImage(
  params: {
    userId: string;
    jobId: string;
    fileName: string;
    mimeType?: string | null;
    imageBuffer: Buffer | Uint8Array;
  },
  options: EphemeralMediaRelayOptions = {}
): Promise<StagedMediaResult> {
  ensureCleanupTimer();

  const purpose: EphemeralInstagramMediaPurpose =
    options.purpose === 'schedule' ? 'schedule' : 'immediate';

  const activeBackend =
    purpose === 'schedule'
      ? assertPersistentStorageReadyForSchedule({storageDir: options.storageDir})
      : resolveActiveMediaStorageBackend(options.storageDir);

  const rawMime = (params.mimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (rawMime !== 'image/jpeg' && rawMime !== 'image/jpg') {
    throw new AppError(
      'Instagram Reels cover_url requires a JPEG image (convert PNG/WebP to JPEG before staging).',
      {
        statusCode: 400,
        code: 'INSTAGRAM_COVER_JPEG_REQUIRED',
        expose: true,
      }
    );
  }

  const buf = Buffer.isBuffer(params.imageBuffer)
    ? params.imageBuffer
    : Buffer.from(params.imageBuffer);
  if (buf.length === 0) {
    throw new AppError('Uploaded Instagram cover image is empty (0 bytes).', {
      statusCode: 400,
      code: 'INSTAGRAM_COVER_EMPTY',
      expose: true,
    });
  }
  const maxBytes = Math.min(
    INSTAGRAM_MAX_COVER_BYTES,
    Math.max(1024, options.maxBytes ?? INSTAGRAM_MAX_COVER_BYTES)
  );
  if (buf.length > maxBytes) {
    throw new AppError('Instagram Reels cover image exceeds 8 MB maximum limit.', {
      statusCode: 413,
      code: 'INSTAGRAM_COVER_TOO_LARGE',
      expose: true,
    });
  }

  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = Math.max(30_000, options.ttlMs ?? EPHEMERAL_MEDIA_TTL_MS);
  const storageDir = resolveConfiguredMediaStorageDir(options.storageDir);
  const cloud =
    activeBackend === 's3' || activeBackend === 'firebase_storage'
      ? getConfiguredCloudStorageClient()
      : null;

  await cleanupExpiredEphemeralMedia({storageDir, nowMs, ttlMs: EPHEMERAL_MEDIA_TTL_MS});
  await deleteEphemeralInstagramMediaForJob(params.userId, params.jobId, 'cover', storageDir);

  const mediaId = `igm_${crypto.randomBytes(16).toString('hex')}`;
  const token = crypto.randomBytes(32).toString('base64url');
  let record: EphemeralInstagramMediaRecord;

  if (cloud) {
    const {objectKey, metaObjectKey} = buildCloudObjectKeys(
      params.userId,
      params.jobId,
      mediaId,
      '.jpg',
      {purpose, kind: 'cover'}
    );
    try {
      await cloud.putObject({
        key: objectKey,
        body: buf,
        contentType: 'image/jpeg',
        sizeBytes: buf.length,
      });

      record = {
        mediaId,
        userId: params.userId,
        jobId: params.jobId,
        kind: 'cover',
        purpose,
        lifecycleStatus: 'staged',
        storageBackend: cloud.backend,
        objectKey,
        metaObjectKey,
        fileName: params.fileName || 'cover.jpg',
        filePath: objectKey,
        storageDir: '',
        mimeType: 'image/jpeg',
        fileSizeBytes: buf.length,
        token,
        createdAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs,
        publishedAtMs: null,
        deleteAfterMs: null,
        verifiedAtMs: nowMs,
      };

      await writeSidecarRecord(record);
      await verifyPersistedMediaRecord(record, cloud);
      ephemeralStore.set(mediaId, record);
    } catch (error) {
      await cloud.deleteObject(objectKey).catch(() => false);
      await cloud.deleteObject(metaObjectKey).catch(() => false);
      throw error;
    }
  } else {
    await fs.promises.mkdir(storageDir, {recursive: true});
    const filePath = path.join(storageDir, `${mediaId}.jpg`);
    const sidecarPath = getSidecarFilePath(storageDir, mediaId);

    try {
      await fs.promises.writeFile(filePath, buf);
      await syncFileToDisk(filePath);

      record = {
        mediaId,
        userId: params.userId,
        jobId: params.jobId,
        kind: 'cover',
        purpose,
        lifecycleStatus: 'staged',
        storageBackend: activeBackend,
        objectKey: null,
        metaObjectKey: null,
        fileName: params.fileName || 'cover.jpg',
        filePath,
        storageDir,
        mimeType: 'image/jpeg',
        fileSizeBytes: buf.length,
        token,
        createdAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs,
        publishedAtMs: null,
        deleteAfterMs: null,
        verifiedAtMs: nowMs,
      };

      await writeSidecarRecord(record);
      await verifyPersistedMediaRecord(record, null);
      ephemeralStore.set(mediaId, record);
    } catch (error) {
      await unlinkSafe(filePath);
      if (sidecarPath) {
        await unlinkSafe(sidecarPath);
      }
      throw error;
    }
  }

  logger.info('Staged and verified Instagram cover image for Reel delivery', {
    userId: params.userId,
    jobId: params.jobId,
    mediaId,
    purpose,
    storageBackend: record.storageBackend,
    fileSizeBytes: buf.length,
    verified: true,
  });

  return {
    mediaId,
    mimeType: 'image/jpeg',
    fileSizeBytes: buf.length,
    expiresAt: new Date(record.expiresAtMs).toISOString(),
    storageBackend: record.storageBackend ?? activeBackend,
    verified: true,
    objectKey: record.objectKey ?? null,
    metaObjectKey: record.metaObjectKey ?? null,
    bucketName: cloud?.bucketName ?? null,
  };
}

export async function openEphemeralMediaForDelivery(
  mediaId: string,
  providedToken: string | undefined | null,
  rangeHeader?: string,
  nowMs: number = Date.now(),
  storageDir?: string
): Promise<OpenEphemeralDeliveryResult> {
  if (!MEDIA_ID_REGEX.test(mediaId)) {
    return {status: 'not_found'};
  }
  const resolvedDir = resolveConfiguredMediaStorageDir(storageDir);
  let entry =
    ephemeralStore.get(mediaId) ??
    hydrateFromSidecarSync(resolvedDir, nowMs, mediaId);

  const cloud = getConfiguredCloudStorageClient();
  if (!entry && cloud) {
    for (const prefix of ALL_CLOUD_MEDIA_PREFIXES) {
      const records = await hydrateCloudRecords(cloud, prefix, nowMs).catch(
        () => []
      );
      entry = records.find((r) => r.mediaId === mediaId) ?? null;
      if (entry) break;
    }
  }

  if (!entry) {
    return {status: 'not_found'};
  }
  if (!providedToken || !constantTimeTokenEquals(providedToken, entry.token)) {
    return {status: 'unauthorized'};
  }
  if (isRecordDueForCleanup(entry, nowMs)) {
    ephemeralStore.delete(mediaId);
    await removeRecordFiles(entry);
    return {status: 'expired'};
  }

  if (isCloudStoredRecord(entry)) {
    if (!cloud || !entry.objectKey) {
      return {status: 'not_found'};
    }
    const head = await cloud.headObject(entry.objectKey).catch(() => null);
    if (!head || !head.exists || head.sizeBytes <= 0) {
      ephemeralStore.delete(mediaId);
      return {status: 'not_found'};
    }
    const totalBytes = head.sizeBytes;
    const parsedRange = parseHttpRangeHeader(rangeHeader, totalBytes);
    if (parsedRange.hasRange && !parsedRange.valid) {
      return {status: 'range_not_satisfiable', totalBytes};
    }
    const isPartial = parsedRange.hasRange;
    const start = parsedRange.hasRange ? parsedRange.start : 0;
    const end = parsedRange.hasRange ? parsedRange.end : totalBytes - 1;
    const contentLength = end - start + 1;
    const objectKey = entry.objectKey;

    return {
      status: 'ok',
      mediaId: entry.mediaId,
      mimeType: entry.mimeType,
      totalBytes,
      start,
      end,
      contentLength,
      isPartial,
      createStream: async () => {
        const res = await cloud.getObjectStream(
          objectKey,
          isPartial ? {start, end} : undefined
        );
        return res.stream;
      },
    };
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
  storageDir?: string,
  nowMs: number = Date.now()
): Promise<number> {
  ephemeralStore.clear();
  const resolvedDir = resolveConfiguredMediaStorageDir(storageDir);
  const preservedPaths = new Set<string>();

  for (const sidecarDir of [getSidecarDir(resolvedDir), getLegacySidecarDir(resolvedDir)]) {
    try {
      const sidecarEntries = await fs.promises.readdir(sidecarDir, {withFileTypes: true});
      for (const dirEntry of sidecarEntries) {
        if (!dirEntry.isFile() || !dirEntry.name.endsWith('.json')) continue;
        const sidecarPath = path.join(sidecarDir, dirEntry.name);
        const raw = await fs.promises.readFile(sidecarPath, 'utf8').catch(() => '');
        const rec = parseSidecarJson(raw);
        const fileStat = rec
          ? await fs.promises.stat(rec.filePath).catch(() => null)
          : null;

        const status = rec?.lifecycleStatus ?? 'staged';
        const shouldPreserve = Boolean(
          rec &&
            (rec.purpose === 'schedule' ||
              status === 'failed_retained' ||
              status === 'published_pending_cleanup') &&
            !isRecordDueForCleanup(rec, nowMs) &&
            fileStat?.isFile() &&
            fileStat.size > 0
        );

        if (shouldPreserve && rec) {
          ephemeralStore.set(rec.mediaId, rec);
          preservedPaths.add(path.resolve(rec.filePath));
        } else {
          await unlinkSafe(sidecarPath);
        }
      }
    } catch {
      // Sidecar dir may not exist yet
    }
  }

  let removed = 0;
  try {
    const entries = await fs.promises.readdir(resolvedDir, {withFileTypes: true});
    for (const dirEntry of entries) {
      if (!dirEntry.isFile()) continue;
      const fullPath = path.resolve(path.join(resolvedDir, dirEntry.name));
      if (preservedPaths.has(fullPath)) {
        continue;
      }
      await unlinkSafe(fullPath);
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
