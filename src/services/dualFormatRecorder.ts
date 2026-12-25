import type {
  DualFormatRecordingQuality,
  VideoResolutionOption,
} from '../types/app';
import {
  formatMediaCaptureError,
  isAndroidWebViewRuntime,
  pickSupportedRecorderMimeType,
  resolveCaptureConstraints,
  stopMediaStreamTracks,
} from './liveMediaCapture';

const TEMP_CHUNKS_DB_NAME = 'jeenex_live_temp_chunks_v1';
const TEMP_CHUNKS_STORE = 'batches';
const TEMP_SPILL_FLUSH_THRESHOLD_BYTES = 4 * 1024 * 1024; // Flush to IDB every 4 MiB to keep RAM bounded
const TEMP_IN_MEMORY_FALLBACK_MAX_BYTES = 24 * 1024 * 1024; // Hard safety cap if IDB spill fails on Android

interface TempChunkBatchRecord {
  id: string;
  recordingId: string;
  seq: number;
  blob: Blob;
}

function openTempChunksDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(TEMP_CHUNKS_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(TEMP_CHUNKS_STORE)) {
          const store = db.createObjectStore(TEMP_CHUNKS_STORE, {keyPath: 'id'});
          store.createIndex('recordingId', 'recordingId', {unique: false});
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeTempChunkBatch(
  recordingId: string,
  seq: number,
  blob: Blob
): Promise<boolean> {
  const db = await openTempChunksDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(TEMP_CHUNKS_STORE, 'readwrite');
      const record: TempChunkBatchRecord = {
        id: `${recordingId}:${String(seq).padStart(6, '0')}`,
        recordingId,
        seq,
        blob,
      };
      tx.objectStore(TEMP_CHUNKS_STORE).put(record);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      try {
        db.close();
      } catch {
        // Ignore
      }
      resolve(false);
    }
  });
}

async function readTempChunkBatches(recordingId: string): Promise<Blob[]> {
  const db = await openTempChunksDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(TEMP_CHUNKS_STORE, 'readonly');
      const idx = tx.objectStore(TEMP_CHUNKS_STORE).index('recordingId');
      const req = idx.getAll(recordingId);
      req.onsuccess = () => {
        const rows = (req.result as TempChunkBatchRecord[] | undefined) ?? [];
        rows.sort((a, b) => a.seq - b.seq);
        db.close();
        resolve(rows.map((r) => r.blob));
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      try {
        db.close();
      } catch {
        // Ignore
      }
      resolve([]);
    }
  });
}

async function deleteTempChunkBatches(recordingId: string): Promise<void> {
  const db = await openTempChunksDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(TEMP_CHUNKS_STORE, 'readwrite');
      const store = tx.objectStore(TEMP_CHUNKS_STORE);
      const req = store.index('recordingId').getAllKeys(recordingId);
      req.onsuccess = () => {
        const keys = req.result ?? [];
        for (const key of keys) {
          store.delete(key);
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      try {
        db.close();
      } catch {
        // Ignore
      }
      resolve();
    }
  });
}

export interface DualRecordingCapability {
  supported: boolean;
  reason: string | null;
  targetWidth: number;
  targetHeight: number;
  resolutionLabel: '1080p' | '720p';
  targetFps: number;
  videoBitsPerSecond: number;
  mimeType: string | null;
}

export interface OrientationCheckInput {
  videoWidth?: number;
  videoHeight?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  screenOrientationType?: string | null;
  screenOrientationAngle?: number | null;
}

export function isCameraInPortraitOrientation(input: OrientationCheckInput): boolean {
  const wp = input.viewportWidth ?? 0;
  const hp = input.viewportHeight ?? 0;
  const orient = (input.screenOrientationType ?? '').toLowerCase();
  const angle =
    typeof input.screenOrientationAngle === 'number' &&
    Number.isFinite(input.screenOrientationAngle)
      ? Math.abs(input.screenOrientationAngle)
      : null;

  // Trust a landscape browser viewport first so portrait/stale mobile sensor buffers
  // cannot trigger a false "rotate to landscape" warning when the device is in landscape.
  if (wp > 0 && hp > 0 && wp > hp) {
    return false;
  }

  // Also trust explicit landscape rotation angles (90 / -90 / 270 deg) during layout transitions.
  if (angle === 90 || angle === 270) {
    return false;
  }

  if (orient.startsWith('landscape')) {
    return false;
  }
  if (orient.startsWith('portrait')) {
    return true;
  }

  if (wp > 0 && hp > 0 && wp < 1024) {
    return hp > wp;
  }

  const vw = input.videoWidth ?? 0;
  const vh = input.videoHeight ?? 0;
  if (vw > 0 && vh > 0) {
    return vh > vw;
  }

  return false;
}

export function detectDualRecordingCapability(params?: {
  videoTrack?: MediaStreamTrack | null;
  requestedQuality?: DualFormatRecordingQuality;
  requestedMinFps?: number;
  hasMediaRecorder?: boolean;
  supportedMimeType?: string | null;
  isAndroidWebView?: boolean;
}): DualRecordingCapability {
  const requestedQuality = params?.requestedQuality ?? '1080p';
  const requestedMinFps = params?.requestedMinFps ?? 30;
  const useAndroidAdaptive = params?.isAndroidWebView ?? isAndroidWebViewRuntime();
  const hasRecorder =
    params?.hasMediaRecorder ?? typeof MediaRecorder !== 'undefined';

  if (!hasRecorder) {
    return {
      supported: false,
      reason: 'Simultaneous 16:9 recording is not supported because this browser lacks MediaRecorder.',
      targetWidth: 1920,
      targetHeight: 1080,
      resolutionLabel: '1080p',
      targetFps: 30,
      videoBitsPerSecond: 5_000_000,
      mimeType: null,
    };
  }

  const mimeType =
    params?.supportedMimeType !== undefined
      ? params.supportedMimeType
      : pickSupportedRecorderMimeType();

  if (!mimeType) {
    return {
      supported: false,
      reason: 'Simultaneous 16:9 recording is unavailable because no compatible browser video codec was found.',
      targetWidth: 1920,
      targetHeight: 1080,
      resolutionLabel: '1080p',
      targetFps: 30,
      videoBitsPerSecond: 5_000_000,
      mimeType: null,
    };
  }

  const settings = params?.videoTrack?.getSettings?.() ?? {};
  const srcWidth = typeof settings.width === 'number' ? settings.width : 0;
  const srcHeight = typeof settings.height === 'number' ? settings.height : 0;
  const srcFps = typeof settings.frameRate === 'number' ? settings.frameRate : 0;

  // On Android WebView cap simultaneous 16:9 recording at 720p/24fps to protect renderer RAM/CPU.
  const canUse1080p =
    !useAndroidAdaptive &&
    requestedQuality === '1080p' &&
    (srcWidth === 0 || Math.max(srcWidth, srcHeight) >= 1280);

  const resolutionLabel: '1080p' | '720p' = canUse1080p ? '1080p' : '720p';
  const targetWidth = resolutionLabel === '1080p' ? 1920 : 1280;
  const targetHeight = resolutionLabel === '1080p' ? 1080 : 720;
  const videoBitsPerSecond = useAndroidAdaptive
    ? 2_500_000
    : resolutionLabel === '1080p'
      ? 5_000_000
      : 2_800_000;
  const targetFps = useAndroidAdaptive
    ? Math.min(24, srcFps > 0 ? Math.max(15, Math.round(srcFps)) : 24)
    : srcFps > 0 && srcFps < requestedMinFps
      ? Math.max(15, Math.round(srcFps))
      : Math.max(30, requestedMinFps);

  return {
    supported: true,
    reason: null,
    targetWidth,
    targetHeight,
    resolutionLabel,
    targetFps,
    videoBitsPerSecond,
    mimeType,
  };
}

export async function acquireDualFormatCameraMicStream(params: {
  dualQuality: DualFormatRecordingQuality;
  liveResolution: VideoResolutionOption;
  cameraFacing: 'front' | 'back';
  micEnabled: boolean;
  cameraEnabled: boolean;
}): Promise<MediaStream> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    throw new Error(
      'Camera and microphone capture requires a secure HTTPS browser context supporting getUserMedia.'
    );
  }

  // Open camera sensor in uncropped 16:9 landscape while LiveCompositeController crops cleanly for 9:16 Live when needed.
  const targetWidth = params.dualQuality === '1080p' ? 1920 : 1280;
  const targetHeight = params.dualQuality === '1080p' ? 1080 : 720;

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: {ideal: targetWidth},
        height: {ideal: targetHeight},
        aspectRatio: {ideal: 16 / 9},
        frameRate: {ideal: 30, min: 24},
        facingMode: params.cameraFacing === 'back' ? 'environment' : 'user',
      },
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err) {
    const errName =
      typeof err === 'object' && err !== null && 'name' in err
        ? String((err as {name?: unknown}).name ?? '')
        : '';
    if (errName === 'OverconstrainedError' || errName === 'ConstraintNotSatisfiedError') {
      try {
        stream = await navigator.mediaDevices.getUserMedia(
          resolveCaptureConstraints({
            resolution: params.liveResolution,
            aspectRatio: '16:9',
            cameraFacing: params.cameraFacing,
          })
        );
      } catch (fallbackErr) {
        throw new Error(formatMediaCaptureError(fallbackErr));
      }
    } else {
      throw new Error(formatMediaCaptureError(err));
    }
  }

  for (const track of stream.getAudioTracks()) {
    track.enabled = params.micEnabled;
  }
  for (const track of stream.getVideoTracks()) {
    track.enabled = params.cameraEnabled;
  }
  return stream;
}

export interface DualRecordingFinalizeResult {
  ok: true;
  blob: Blob;
  thumbnailDataUrl: string | null;
  durationSeconds: number;
  width: number;
  height: number;
  resolutionLabel: '1080p' | '720p';
  fps: number;
  mimeType: string;
}

export interface DualRecordingFailureResult {
  ok: false;
  errorMessage: string;
}

export interface DualFormatRecorderController {
  isActive: () => boolean;
  getCapability: () => DualRecordingCapability;
  getThumbnailDataUrl: () => string | null;
  setFacing: (facing: 'front' | 'back') => void;
  setCameraEnabled: (enabled: boolean) => void;
  refreshVideoSource: () => void;
  stopAndFinalize: () => Promise<DualRecordingFinalizeResult | DualRecordingFailureResult>;
  dispose: () => void;
}

export function createDualFormatRecorderController(params: {
  sourceStream: MediaStream;
  requestedQuality: DualFormatRecordingQuality;
  minFps?: number;
  initialFacing: 'front' | 'back';
  initialCameraEnabled: boolean;
  sharedVideoElement?: HTMLVideoElement | null;
  isAndroidWebView?: boolean;
  onError?: (message: string) => void;
}): DualFormatRecorderController {
  const useAndroidAdaptive = params.isAndroidWebView ?? isAndroidWebViewRuntime();
  const sourceVideoTrack = params.sourceStream.getVideoTracks()[0] ?? null;
  const capability = detectDualRecordingCapability({
    videoTrack: sourceVideoTrack,
    requestedQuality: params.requestedQuality,
    requestedMinFps: params.minFps ?? 30,
    isAndroidWebView: useAndroidAdaptive,
  });

  if (!capability.supported || !capability.mimeType) {
    const errMsg =
      capability.reason ||
      'Simultaneous 16:9 recording is not supported on this device.';
    params.onError?.(errMsg);
    return {
      isActive: () => false,
      getCapability: () => capability,
      getThumbnailDataUrl: () => null,
      setFacing: () => undefined,
      setCameraEnabled: () => undefined,
      refreshVideoSource: () => undefined,
      stopAndFinalize: async () => ({ok: false, errorMessage: errMsg}),
      dispose: () => undefined,
    };
  }

  const canUseCanvas =
    typeof document !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function';

  let cameraEnabled = params.initialCameraEnabled;
  let active = true;
  let disposed = false;
  let finalized = false;
  let capturedThumbnailDataUrl: string | null = null;
  const startedAtMs = Date.now();
  const tempRecordingId = `tmp_dual_${startedAtMs}_${Math.random().toString(36).slice(2, 8)}`;
  const chunks: Blob[] = [];
  let inMemoryBytes = 0;
  let spillSeq = 0;
  let hasSpilledToIdb = false;
  let activeSpillChain: Promise<void> = Promise.resolve();
  let spillLimitExceeded = false;

  const scheduleSpillIfNeeded = () => {
    if (chunks.length === 0 || inMemoryBytes < TEMP_SPILL_FLUSH_THRESHOLD_BYTES) {
      return;
    }
    if (typeof indexedDB === 'undefined') {
      if (useAndroidAdaptive && inMemoryBytes >= TEMP_IN_MEMORY_FALLBACK_MAX_BYTES) {
        spillLimitExceeded = true;
        active = false;
        params.onError?.(
          'Dual Format Recording paused to prevent Android memory exhaustion. Live broadcast continues normally.'
        );
        try {
          if (recorder && recorder.state !== 'inactive') {
            recorder.stop();
          }
        } catch {
          // Ignore stop error
        }
      }
      return;
    }

    const batchBlob = new Blob(chunks.splice(0, chunks.length), {
      type: capability.mimeType || 'video/webm',
    });
    const seq = spillSeq;
    spillSeq += 1;
    inMemoryBytes = 0;

    activeSpillChain = activeSpillChain.then(async () => {
      const ok = await writeTempChunkBatch(tempRecordingId, seq, batchBlob);
      if (ok) {
        hasSpilledToIdb = true;
        return;
      }
      // Fallback: restore batch into memory only within safety ceiling
      if (useAndroidAdaptive && inMemoryBytes + batchBlob.size > TEMP_IN_MEMORY_FALLBACK_MAX_BYTES) {
        spillLimitExceeded = true;
        active = false;
        params.onError?.(
          'Dual Format Recording stopped to protect device memory. Live broadcast continues normally.'
        );
        try {
          if (recorder && recorder.state !== 'inactive') {
            recorder.stop();
          }
        } catch {
          // Ignore stop error
        }
        return;
      }
      chunks.unshift(batchBlob);
      inMemoryBytes += batchBlob.size;
    });
  };

  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  const usesSharedVideoElement = Boolean(params.sharedVideoElement);
  let hiddenVideo: HTMLVideoElement | null = params.sharedVideoElement ?? null;
  let canvasStream: MediaStream | null = null;
  let recordingStream: MediaStream | null = null;
  let clonedAudioTracks: MediaStreamTrack[] = [];
  let rafId: number | null = null;
  let fallbackTimerId: number | null = null;
  let recorder: MediaRecorder | null = null;

  const captureThumbnailFrame = () => {
    if (!canvas || capturedThumbnailDataUrl) return;
    try {
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = 480;
      thumbCanvas.height = 270;
      const tCtx = thumbCanvas.getContext('2d');
      if (!tCtx) return;
      tCtx.drawImage(canvas, 0, 0, 480, 270);
      capturedThumbnailDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.82);
    } catch {
      // Ignore thumbnail snapshot failure cleanly
    }
  };

  const syncHiddenVideoSource = () => {
    if (!hiddenVideo || usesSharedVideoElement) return;
    const vTracks = params.sourceStream.getVideoTracks();
    hiddenVideo.srcObject = new MediaStream(vTracks);
    void hiddenVideo.play().catch(() => undefined);
  };

  const cancelFrameLoop = () => {
    if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (fallbackTimerId !== null) {
      window.clearTimeout(fallbackTimerId);
      fallbackTimerId = null;
    }
  };

  try {
    if (canUseCanvas) {
      canvas = document.createElement('canvas');
      canvas.width = capability.targetWidth;
      canvas.height = capability.targetHeight;
      ctx = canvas.getContext('2d');

      if (!hiddenVideo) {
        hiddenVideo = document.createElement('video');
        hiddenVideo.muted = true;
        hiddenVideo.playsInline = true;
        hiddenVideo.autoplay = true;
        syncHiddenVideoSource();
      }

      const drawFullLandscapeFrame = () => {
        if (!ctx || !canvas || !hiddenVideo) return;
        const w = canvas.width;
        const h = canvas.height;
        ctx.fillStyle = '#040B1D';
        ctx.fillRect(0, 0, w, h);

        const hasLive =
          cameraEnabled &&
          hiddenVideo.readyState >= 2 &&
          hiddenVideo.videoWidth > 0 &&
          hiddenVideo.videoHeight > 0 &&
          params.sourceStream
            .getVideoTracks()
            .some((t) => t.enabled && t.readyState === 'live');

        if (hasLive) {
          const vw = hiddenVideo.videoWidth;
          const vh = hiddenVideo.videoHeight;
          // Contain scaling preserves the FULL uncropped landscape field without cutting off sides.
          const scale = Math.min(w / vw, h / vh);
          const drawW = vw * scale;
          const drawH = vh * scale;
          const dx = (w - drawW) / 2;
          const dy = (h - drawH) / 2;

          // Draw unmirrored so recorded text and signage remain readable (preview stays mirrored in UI).
          ctx.drawImage(hiddenVideo, dx, dy, drawW, drawH);

          if (!capturedThumbnailDataUrl) {
            captureThumbnailFrame();
          }
        } else {
          ctx.fillStyle = '#06112B';
          ctx.fillRect(0, 0, w, h);
          ctx.fillStyle = 'rgba(255,255,255,0.85)';
          ctx.textAlign = 'center';
          ctx.font = `700 ${Math.round(h * 0.04)}px sans-serif`;
          ctx.fillText('Camera Paused', w / 2, h / 2);
        }
      };

      const frameIntervalMs = Math.max(16, Math.round(1000 / capability.targetFps));
      let lastDrawMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

      const scheduleNextFrame = () => {
        if (disposed || !active) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          fallbackTimerId = window.setTimeout(() => {
            fallbackTimerId = null;
            tickFrame(performance.now());
          }, frameIntervalMs);
          return;
        }
        if (typeof window.requestAnimationFrame === 'function') {
          rafId = window.requestAnimationFrame((nowMs) => {
            rafId = null;
            tickFrame(nowMs);
          });
        } else {
          fallbackTimerId = window.setTimeout(() => {
            fallbackTimerId = null;
            tickFrame(performance.now());
          }, frameIntervalMs);
        }
      };

      const tickFrame = (nowMs: number) => {
        if (disposed || !active) return;
        if (nowMs - lastDrawMs >= frameIntervalMs - 2) {
          lastDrawMs = nowMs;
          drawFullLandscapeFrame();
        }
        scheduleNextFrame();
      };

      drawFullLandscapeFrame();
      scheduleNextFrame();

      canvasStream = canvas.captureStream(capability.targetFps);
      recordingStream = new MediaStream();
      for (const vt of canvasStream.getVideoTracks()) {
        recordingStream.addTrack(vt);
      }
      // Clone audio tracks so stopping/disposing the dual recorder never stops the live broadcast mic
      clonedAudioTracks = params.sourceStream.getAudioTracks().map((t) => t.clone());
      for (const at of clonedAudioTracks) {
        recordingStream.addTrack(at);
      }
    } else {
      recordingStream = params.sourceStream;
    }

    recorder = new MediaRecorder(recordingStream, {
      mimeType: capability.mimeType,
      videoBitsPerSecond: capability.videoBitsPerSecond,
      audioBitsPerSecond: 128_000,
    });

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0 && !spillLimitExceeded) {
        chunks.push(event.data);
        inMemoryBytes += event.data.size;
        scheduleSpillIfNeeded();
      }
    };

    recorder.onerror = () => {
      active = false;
      params.onError?.(
        'Simultaneous 16:9 recording stopped due to a device encoding error. Live broadcast continues normally.'
      );
    };

    recorder.start(1000);
  } catch (err) {
    active = false;
    disposed = true;
    const message =
      err instanceof Error
        ? `Dual Format Recording could not start (${err.message}). Live broadcast continues normally.`
        : 'Simultaneous 16:9 recording is unsupported on this device. Live broadcast continues normally.';
    params.onError?.(message);
    cancelFrameLoop();
    stopMediaStreamTracks(canvasStream);
    for (const at of clonedAudioTracks) {
      try {
        at.stop();
      } catch {
        // Ignore
      }
    }
    return {
      isActive: () => false,
      getCapability: () => capability,
      getThumbnailDataUrl: () => null,
      setFacing: () => undefined,
      setCameraEnabled: () => undefined,
      refreshVideoSource: () => undefined,
      stopAndFinalize: async () => ({ok: false, errorMessage: message}),
      dispose: () => undefined,
    };
  }

  const cleanupResources = () => {
    disposed = true;
    cancelFrameLoop();
    if (!usesSharedVideoElement) {
      try {
        if (hiddenVideo) {
          hiddenVideo.pause();
          hiddenVideo.srcObject = null;
        }
      } catch {
        // Ignore
      }
    }
    stopMediaStreamTracks(canvasStream);
    for (const at of clonedAudioTracks) {
      try {
        at.stop();
      } catch {
        // Ignore
      }
    }
    clonedAudioTracks = [];
  };

  return {
    isActive: () => active,
    getCapability: () => capability,
    getThumbnailDataUrl: () => capturedThumbnailDataUrl,
    setFacing: () => {
      // Orientation mirroring is preview-only so recorded 16:9 text/signage stays readable.
    },
    setCameraEnabled: (enabled) => {
      cameraEnabled = enabled;
    },
    refreshVideoSource: () => {
      syncHiddenVideoSource();
    },
    stopAndFinalize: async () => {
      if (finalized) {
        return {ok: false, errorMessage: 'Dual format recording already finalized.'};
      }
      finalized = true;
      active = false;

      if (!recorder) {
        cleanupResources();
        return {ok: false, errorMessage: 'Dual recorder was not initialized.'};
      }

      if (!capturedThumbnailDataUrl) {
        captureThumbnailFrame();
      }

      const finalMimeType = recorder.mimeType || capability.mimeType || 'video/webm';

      try {
        if (recorder.state !== 'inactive') {
          await new Promise<void>((resolve) => {
            const timeoutId = window.setTimeout(() => resolve(), 6000);
            const rec = recorder!;
            const prevStop = rec.onstop;
            rec.onstop = (ev) => {
              window.clearTimeout(timeoutId);
              if (typeof prevStop === 'function') {
                prevStop.call(rec, ev);
              }
              resolve();
            };
            try {
              rec.stop();
            } catch {
              window.clearTimeout(timeoutId);
              resolve();
            }
          });
        }
      } finally {
        cleanupResources();
      }

      await activeSpillChain.catch(() => undefined);
      const spilledBatches = hasSpilledToIdb
        ? await readTempChunkBatches(tempRecordingId)
        : [];
      const blobParts = [...spilledBatches, ...chunks];
      const blob = new Blob(blobParts, {type: finalMimeType});
      chunks.length = 0;
      inMemoryBytes = 0;
      if (hasSpilledToIdb) {
        void deleteTempChunkBatches(tempRecordingId);
      }

      if (blob.size === 0) {
        return {
          ok: false,
          errorMessage: 'Dual Format Recording produced an empty video file.',
        };
      }

      const durationSeconds = Math.max(
        1,
        Math.round((Date.now() - startedAtMs) / 1000)
      );

      return {
        ok: true,
        blob,
        thumbnailDataUrl: capturedThumbnailDataUrl,
        durationSeconds,
        width: capability.targetWidth,
        height: capability.targetHeight,
        resolutionLabel: capability.resolutionLabel,
        fps: capability.targetFps,
        mimeType: finalMimeType,
      };
    },
    dispose: () => {
      active = false;
      try {
        if (recorder && recorder.state !== 'inactive') {
          recorder.stop();
        }
      } catch {
        // Ignore
      }
      chunks.length = 0;
      inMemoryBytes = 0;
      if (hasSpilledToIdb) {
        void deleteTempChunkBatches(tempRecordingId);
      }
      cleanupResources();
    },
  };
}
