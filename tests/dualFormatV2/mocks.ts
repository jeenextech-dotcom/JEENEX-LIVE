/**
 * JEENEX LIVE – Dual Format 2.0 Isolated Test Mocks & Reference Guards
 *
 * Strictly test-only mocks for FFmpeg lifecycle, R2 storage (single PUT + multipart),
 * WebSocket ingest/ticket authority, unified upgrade routing, and audit-recommended guards.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DualFormatV2FfmpegProcessManager,
  FfmpegProcessStatus,
} from '../../backend/src/services/live/dualFormatV2/ffmpegProcessManager.ts';
import type {DualOutputPipelinePlan} from '../../backend/src/services/live/dualFormatV2/dualOutputPipeline.ts';
import {scrubDualFormatSecrets} from '../../backend/src/services/live/dualFormatV2/errors.ts';
import {
  DUAL_FORMAT_V2_R2_RECORDINGS_PREFIX,
  buildLiveRecordingR2Keys,
} from '../../backend/src/services/live/dualFormatV2/r2RecordingUploader.ts';

// ---------------------------------------------------------------------------
// 1. Mock FFmpeg Process Manager (Output A / Output B isolation & shutdown)
// ---------------------------------------------------------------------------

export interface MockFfmpegInstanceOptions {
  simulateStdoutIgnoredOrDrained?: boolean;
  simulateForceKillRequired?: boolean;
  failOutputBOnWriteCount?: number;
}

export function createMockFfmpegProcessManager(options: MockFfmpegInstanceOptions = {}) {
  const sessions = new Map<
    string,
    {
      status: FfmpegProcessStatus;
      plan: DualOutputPipelinePlan;
      writtenChunks: Buffer[];
      outputARecordingBytes: number;
      outputBAlive: boolean;
      stopSequence: string[];
      onExit: (status: FfmpegProcessStatus) => void;
      onStderrWarning: (scrubbedLine: string) => void;
      stdoutDrained: boolean;
    }
  >();

  const manager: DualFormatV2FfmpegProcessManager = {
    async spawnPipeline(params) {
      if (sessions.has(params.sessionId)) {
        throw new Error(`FFmpeg session already running: ${params.sessionId}`);
      }
      const status: FfmpegProcessStatus = {
        sessionId: params.sessionId,
        pid: 40000 + sessions.size,
        state: 'running',
        stdinWritableLengthBytes: 0,
        chunksWritten: 0,
        bytesWritten: 0,
        startedAt: new Date().toISOString(),
        exitedAt: null,
        exitCode: null,
        exitSignal: null,
        scrubbedLastError: null,
      };
      sessions.set(params.sessionId, {
        status,
        plan: params.plan,
        writtenChunks: [],
        outputARecordingBytes: 0,
        outputBAlive: params.plan.hasOutputBYouTube,
        stopSequence: [],
        onExit: params.onExit,
        onStderrWarning: params.onStderrWarning,
        stdoutDrained: options.simulateStdoutIgnoredOrDrained ?? true,
      });
      return {...status};
    },

    writeChunk(sessionId, payload) {
      const entry = sessions.get(sessionId);
      if (!entry || entry.status.state !== 'running') {
        return {ok: false, stdinWritableLengthBytes: 0, error: 'Process not running'};
      }
      entry.writtenChunks.push(Buffer.from(payload));
      entry.status.chunksWritten += 1;
      entry.status.bytesWritten += payload.byteLength;
      if (entry.plan.hasOutputARecording) {
        entry.outputARecordingBytes += payload.byteLength;
      }

      // Simulate YouTube RTMPS Output B failure while keeping Output A recording alive.
      if (
        options.failOutputBOnWriteCount &&
        entry.status.chunksWritten === options.failOutputBOnWriteCount &&
        entry.outputBAlive
      ) {
        entry.outputBAlive = false;
        const scrubbed = scrubDualFormatSecrets(
          'Output B rtmps://a.rtmps.youtube.com/live2/secret-yt-key disconnected'
        );
        entry.status.scrubbedLastError = scrubbed;
        entry.onStderrWarning(scrubbed);
      }

      return {ok: true, stdinWritableLengthBytes: entry.status.stdinWritableLengthBytes};
    },

    async stopGracefully(sessionId) {
      const entry = sessions.get(sessionId);
      if (!entry) return null;
      entry.status.state = 'stopping';
      entry.stopSequence.push('stdin_end');
      entry.stopSequence.push('wait_for_close');

      if (options.simulateForceKillRequired) {
        entry.stopSequence.push('SIGTERM');
        entry.stopSequence.push('SIGKILL');
        entry.status.exitSignal = 'SIGKILL';
        entry.status.exitCode = null;
      } else {
        entry.status.exitSignal = null;
        entry.status.exitCode = 0;
      }

      entry.status.state = 'exited';
      entry.status.exitedAt = new Date().toISOString();
      const finalStatus = {...entry.status};
      entry.onExit(finalStatus);
      return finalStatus;
    },

    getStatus(sessionId) {
      const entry = sessions.get(sessionId);
      return entry ? {...entry.status} : null;
    },
  };

  return {
    manager,
    getInternals: (sessionId: string) => sessions.get(sessionId) ?? null,
    emitStderr: (sessionId: string, rawLine: string) => {
      const entry = sessions.get(sessionId);
      if (!entry) return;
      const scrubbed = scrubDualFormatSecrets(rawLine);
      entry.status.scrubbedLastError = scrubbed;
      entry.onStderrWarning(scrubbed);
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Mock R2 Storage Client (Prefix guard, single PUT, multipart, headObject)
// ---------------------------------------------------------------------------

export interface MockR2StoredObject {
  key: string;
  data: Buffer;
  contentType: string;
  sha256Hex: string;
  uploadedAt: string;
  uploadMode: 'single_put' | 'multipart';
  partCount: number;
}

export interface MockR2Options {
  multipartThresholdBytes?: number;
  failNextPutCount?: number;
  failPartNumberOnce?: number;
  corruptSizeOnHeadForKey?: string;
}

export function createMockR2StorageClient(options: MockR2Options = {}) {
  const objects = new Map<string, MockR2StoredObject>();
  const multipartSessions = new Map<
    string,
    {key: string; contentType: string; parts: Map<number, Buffer>; aborted: boolean}
  >();
  let remainingPutFailures = options.failNextPutCount ?? 0;
  let failedPartOnce = false;
  let putAttempts = 0;
  let multipartUploadCount = 0;

  function assertAllowedLiveRecordingKey(key: string): void {
    if (!key || key.startsWith('/') || key.includes('\\') || key.includes('\0')) {
      throw new Error(`Unsafe R2 key rejected: ${key}`);
    }
    if (/[\x00-\x1f\x7f]/.test(key)) {
      throw new Error('Control characters are not allowed in R2 key');
    }
    const segs = key.split('/');
    if (segs.some((s) => s === '.' || s === '..' || s.length === 0)) {
      throw new Error(`Invalid path segment in R2 key: ${key}`);
    }
    if (!key.startsWith(DUAL_FORMAT_V2_R2_RECORDINGS_PREFIX)) {
      throw new Error(`Key outside ${DUAL_FORMAT_V2_R2_RECORDINGS_PREFIX} prefix rejected: ${key}`);
    }
  }

  function assertOwnerKey(userId: string, key: string): void {
    assertAllowedLiveRecordingKey(key);
    const safeUser = userId.trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'unknown';
    const expectedPrefix = `${DUAL_FORMAT_V2_R2_RECORDINGS_PREFIX}${safeUser}/`;
    if (!key.startsWith(expectedPrefix)) {
      throw new Error('Forbidden: object key does not belong to requesting user.');
    }
  }

  async function putObject(params: {
    userId: string;
    key: string;
    data: Buffer;
    contentType: string;
    skipIfExists?: boolean;
  }): Promise<{key: string; mode: 'single_put' | 'multipart' | 'deduplicated'; sizeBytes: number}> {
    assertOwnerKey(params.userId, params.key);
    putAttempts += 1;

    if (params.skipIfExists && objects.has(params.key)) {
      const existing = objects.get(params.key)!;
      if (existing.data.byteLength === params.data.byteLength) {
        return {key: params.key, mode: 'deduplicated', sizeBytes: existing.data.byteLength};
      }
    }

    if (remainingPutFailures > 0) {
      remainingPutFailures -= 1;
      throw new Error('Simulated transient R2 upload failure (HTTP 503)');
    }

    const threshold = options.multipartThresholdBytes ?? 100 * 1024 * 1024;
    if (params.data.byteLength > threshold) {
      const uploadId = `mp_${crypto.randomBytes(6).toString('hex')}`;
      multipartUploadCount += 1;
      const partSize = Math.max(1, Math.ceil(threshold / 2));
      multipartSessions.set(uploadId, {
        key: params.key,
        contentType: params.contentType,
        parts: new Map(),
        aborted: false,
      });

      const session = multipartSessions.get(uploadId)!;
      try {
        let partNumber = 1;
        for (let offset = 0; offset < params.data.byteLength; offset += partSize) {
          if (
            options.failPartNumberOnce &&
            partNumber === options.failPartNumberOnce &&
            !failedPartOnce
          ) {
            failedPartOnce = true;
            throw new Error(`Simulated multipart failure on part ${partNumber}`);
          }
          session.parts.set(partNumber, params.data.subarray(offset, offset + partSize));
          partNumber += 1;
        }
        const ordered = Array.from(session.parts.entries())
          .sort(([a], [b]) => a - b)
          .map(([, buf]) => buf);
        const combined = Buffer.concat(ordered);
        const sha256Hex = crypto.createHash('sha256').update(combined).digest('hex');
        objects.set(params.key, {
          key: params.key,
          data: combined,
          contentType: params.contentType,
          sha256Hex,
          uploadedAt: new Date().toISOString(),
          uploadMode: 'multipart',
          partCount: ordered.length,
        });
        multipartSessions.delete(uploadId);
        return {key: params.key, mode: 'multipart', sizeBytes: combined.byteLength};
      } catch (err) {
        session.aborted = true;
        throw err;
      }
    }

    const sha256Hex = crypto.createHash('sha256').update(params.data).digest('hex');
    objects.set(params.key, {
      key: params.key,
      data: Buffer.from(params.data),
      contentType: params.contentType,
      sha256Hex,
      uploadedAt: new Date().toISOString(),
      uploadMode: 'single_put',
      partCount: 1,
    });
    return {key: params.key, mode: 'single_put', sizeBytes: params.data.byteLength};
  }

  async function headObject(key: string): Promise<{
    exists: boolean;
    sizeBytes: number;
    contentType: string | null;
    sha256Hex: string | null;
  }> {
    assertAllowedLiveRecordingKey(key);
    const obj = objects.get(key);
    if (!obj) return {exists: false, sizeBytes: 0, contentType: null, sha256Hex: null};
    const sizeBytes =
      options.corruptSizeOnHeadForKey === key ? obj.data.byteLength - 17 : obj.data.byteLength;
    return {
      exists: true,
      sizeBytes,
      contentType: obj.contentType,
      sha256Hex: obj.sha256Hex,
    };
  }

  function createPresignedGetUrl(params: {
    userId: string;
    key: string;
    fileName: string;
    expiresInSeconds: number;
  }): {url: string; expiresAt: string} {
    assertOwnerKey(params.userId, params.key);
    const clampedTtl = Math.min(Math.max(Math.floor(params.expiresInSeconds), 60), 3600);
    const expiresAt = new Date(Date.now() + clampedTtl * 1000).toISOString();
    const fakeSig = crypto.randomBytes(16).toString('hex');
    const url = new URL(`https://example-bucket.r2.cloudflarestorage.com/${params.key}`);
    url.searchParams.set('X-Amz-Expires', String(clampedTtl));
    url.searchParams.set('X-Amz-Credential', 'TESTKEY/auto/s3/aws4_request');
    url.searchParams.set('X-Amz-Signature', fakeSig);
    url.searchParams.set(
      'response-content-disposition',
      `attachment; filename="${params.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}"`
    );
    return {url: url.toString(), expiresAt};
  }

  async function deleteObject(userId: string, key: string): Promise<boolean> {
    assertOwnerKey(userId, key);
    return objects.delete(key);
  }

  /** Upload with bounded retries, headObject size verification, and safe temp file deletion. */
  async function uploadTempFileSafely(params: {
    userId: string;
    sessionId: string;
    recordingId: string;
    localFilePath: string;
    fileName: string;
    contentType: string;
    maxAttempts?: number;
  }) {
    const data = await fs.readFile(params.localFilePath);
    const keys = buildLiveRecordingR2Keys({
      userId: params.userId,
      sessionId: params.sessionId,
      recordingId: params.recordingId,
      fileName: params.fileName,
    });
    const maxAttempts = params.maxAttempts ?? 3;
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const res = await putObject({
          userId: params.userId,
          key: keys.objectKey,
          data,
          contentType: params.contentType,
          skipIfExists: true,
        });
        const head = await headObject(keys.objectKey);
        if (!head.exists || head.sizeBytes !== data.byteLength) {
          throw new Error(
            `Uploaded size verification failed (expected ${data.byteLength}, got ${head.sizeBytes})`
          );
        }
        // Only remove local temp file AFTER verified upload.
        await fs.unlink(params.localFilePath);
        return {
          ...res,
          objectKey: keys.objectKey,
          metaObjectKey: keys.metaObjectKey,
          attempts: attempt,
        };
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Upload failed after retries');
  }

  return {
    objects,
    multipartSessions,
    putObject,
    headObject,
    createPresignedGetUrl,
    deleteObject,
    uploadTempFileSafely,
    getStats: () => ({
      objectCount: objects.size,
      putAttempts,
      multipartUploadCount,
      abortedMultiparts: Array.from(multipartSessions.values()).filter((m) => m.aborted).length,
    }),
  };
}

// ---------------------------------------------------------------------------
// 3. Mock WebSocket Ticket Authority, Ingest Client & Unified Upgrade Router
// ---------------------------------------------------------------------------

export function createMockTicketAuthority(hmacSecret = 'test-hmac-secret-32-bytes-minimum!!') {
  const activeNonces = new Map<string, {userId: string; nonce: string; expiresAtMs: number}>();
  const key = crypto.createHash('sha256').update(`jeenex-live-ws-v2:${hmacSecret}`).digest();

  function sign(sessionId: string, userId: string, nonce: string, expiresAtMs: number): string {
    const payload = `${sessionId}.${userId}.${nonce}.${expiresAtMs}`;
    const sig = crypto.createHmac('sha256', key).update(payload).digest('base64url');
    return `${nonce}.${expiresAtMs}.${sig}`;
  }

  function issueTicket(params: {sessionId: string; userId: string; ttlMs?: number}) {
    const nonce = crypto.randomBytes(16).toString('hex');
    const expiresAtMs = Date.now() + (params.ttlMs ?? 120_000);
    activeNonces.set(params.sessionId, {userId: params.userId, nonce, expiresAtMs});
    return {
      ticket: sign(params.sessionId, params.userId, nonce, expiresAtMs),
      expiresAtMs,
    };
  }

  function verifyAndConsume(params: {
    sessionId: string;
    ticket: string;
    expectedUserId?: string;
  }): {ok: true; userId: string} | {ok: false; reason: string} {
    const entry = activeNonces.get(params.sessionId);
    if (!entry) return {ok: false, reason: 'Ticket not found or already consumed'};
    if (params.expectedUserId && entry.userId !== params.expectedUserId) {
      return {ok: false, reason: 'Session ownership mismatch'};
    }
    const parts = params.ticket.split('.');
    if (parts.length !== 3) return {ok: false, reason: 'Malformed ticket'};
    const [nonce, expStr, providedSig] = parts as [string, string, string];
    const expiresAtMs = Number(expStr);
    if (!nonce || !Number.isFinite(expiresAtMs) || Date.now() > expiresAtMs) {
      return {ok: false, reason: 'Ticket expired'};
    }
    if (nonce !== entry.nonce) return {ok: false, reason: 'Ticket nonce mismatch'};

    const expectedTicket = sign(params.sessionId, entry.userId, nonce, expiresAtMs);
    const expectedSig = expectedTicket.split('.')[2] ?? '';
    const a = Buffer.from(providedSig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return {ok: false, reason: 'Invalid ticket signature'};
    }

    activeNonces.delete(params.sessionId);
    return {ok: true, userId: entry.userId};
  }

  return {issueTicket, verifyAndConsume};
}

export function createMockUpgradeRouter() {
  return function dispatchUpgrade(pathname: string): {
    status: 101 | 404;
    handler: 'v1_live_ws' | 'v2_live_ws' | 'not_found';
  } {
    if (pathname === '/api/v1/live/ws') return {status: 101, handler: 'v1_live_ws'};
    if (pathname === '/api/v1/live/v2/ws') return {status: 101, handler: 'v2_live_ws'};
    return {status: 404, handler: 'not_found'};
  };
}

export interface IngestFrameEvent {
  sequenceNumber: number;
  isHeaderChunk: boolean;
  payload: Buffer;
}

/**
 * Container-safe ingest receiver model:
 * - Requires header chunk first (EBML magic for WebM/MKV).
 * - Validates strict monotonic sequence numbers.
 * - Rejects a second header chunk on an already-active FFmpeg pipe (prevents corruption on reconnect).
 * - Never drops arbitrary mid-stream container slices during backpressure.
 */
export function createContainerSafeIngestGuard(params: {
  highWaterBytes: number;
  lowWaterBytes: number;
  criticalBytes: number;
}) {
  let receivedHeader = false;
  let lastSeq = -1;
  let throttled = false;
  let droppedMidStreamSlices = 0;

  return {
    ingest(frame: IngestFrameEvent, currentBacklogBytes: number): {
      accepted: boolean;
      action: 'write' | 'pause_client' | 'abort_session' | 'reject_corrupt';
      reason?: string;
    } {
      const hasEbmlMagic =
        frame.payload.byteLength >= 4 &&
        frame.payload[0] === 0x1a &&
        frame.payload[1] === 0x45 &&
        frame.payload[2] === 0xdf &&
        frame.payload[3] === 0xa3;

      if (!receivedHeader) {
        if (!frame.isHeaderChunk || !hasEbmlMagic) {
          return {
            accepted: false,
            action: 'reject_corrupt',
            reason: 'First chunk must be a valid container initialization header.',
          };
        }
        receivedHeader = true;
        lastSeq = frame.sequenceNumber;
        return {accepted: true, action: 'write'};
      }

      if (frame.isHeaderChunk && hasEbmlMagic) {
        return {
          accepted: false,
          action: 'reject_corrupt',
          reason: 'Cannot append a new container header to an active FFmpeg pipe on reconnect.',
        };
      }

      if (frame.sequenceNumber !== lastSeq + 1) {
        return {
          accepted: false,
          action: 'reject_corrupt',
          reason: `Out-of-order or gapped sequence number (expected ${lastSeq + 1}, got ${frame.sequenceNumber}).`,
        };
      }

      // Sustained critical backlog terminates cleanly instead of corrupting the stream by dropping slices.
      if (currentBacklogBytes >= params.criticalBytes) {
        return {
          accepted: false,
          action: 'abort_session',
          reason: 'Critical ingest backlog reached; closing cleanly to finalize recording.',
        };
      }

      if (currentBacklogBytes >= params.highWaterBytes) {
        throttled = true;
        // Frame is accepted into controlled flow/pause state — NEVER silently dropped.
        lastSeq = frame.sequenceNumber;
        return {accepted: true, action: 'pause_client'};
      }

      if (throttled && currentBacklogBytes <= params.lowWaterBytes) {
        throttled = false;
      }

      lastSeq = frame.sequenceNumber;
      return {accepted: true, action: throttled ? 'pause_client' : 'write'};
    },
    getStats: () => ({receivedHeader, lastSeq, throttled, droppedMidStreamSlices}),
  };
}

// ---------------------------------------------------------------------------
// 4. Audit-Recommended Reference Security Helpers (for regression testing)
// ---------------------------------------------------------------------------

export function scrubExtendedSecrets(raw: string): string {
  return scrubDualFormatSecrets(raw)
    .replace(/(rtmps?:\/\/[^/\s"'|]+\/[^/\s"'|]+\/)([^\s"'|?&]+)/gi, '$1[REDACTED_KEY]')
    .replace(/([?&](?:key|auth|sig|token|X-Amz-Signature|X-Amz-Credential)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(R2_SECRET_ACCESS_KEY["']?\s*[:=]\s*["']?)[^\s"',&]+/gi, '$1[REDACTED_SECRET]');
}

export function isStrictSafeYouTubeRtmpUrl(rawUrl: string): boolean {
  if (/[\s[\]|"'\\]/.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'rtmps:' && parsed.protocol !== 'rtmp:') return false;
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.youtube.com');
  } catch {
    return false;
  }
}

export function resolveSafeTempPath(baseDir: string, sessionId: string): string {
  const safeId = sessionId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96) || 'session';
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, `${safeId}.source_16x9.mkv`);
  if (!resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)) {
    throw new Error('Resolved temp path escapes configured temp directory.');
  }
  return resolvedTarget;
}

export function validateBoundedStartRequest(input: {
  sessionId: string;
  userId: string;
  title: string;
  description: string;
  maxWsChunkBytes: number;
  maxRecordingBytes: number;
}): {ok: true} | {ok: false; reason: string} {
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(input.sessionId)) {
    return {ok: false, reason: 'Invalid sessionId format'};
  }
  if (!input.userId.trim() || input.userId.length > 128) {
    return {ok: false, reason: 'Invalid userId'};
  }
  const cleanTitle = input.title.trim();
  if (cleanTitle.length < 1 || cleanTitle.length > 100) {
    return {ok: false, reason: 'Title must be 1–100 characters'};
  }
  if (input.description.length > 5000) {
    return {ok: false, reason: 'Description exceeds 5000 characters'};
  }
  if (input.maxWsChunkBytes <= 0 || input.maxWsChunkBytes > 10 * 1024 * 1024) {
    return {ok: false, reason: 'maxWsChunkBytes out of safe bounds (1 B – 10 MiB)'};
  }
  if (input.maxRecordingBytes <= 0 || input.maxRecordingBytes > 8 * 1024 * 1024 * 1024) {
    return {ok: false, reason: 'maxRecordingBytes out of safe bounds (1 B – 8 GiB)'};
  }
  return {ok: true};
}
