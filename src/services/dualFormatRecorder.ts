import type {
  DualFormatRecordingQuality,
  VideoResolutionOption,
} from '../types/app';
import {
  formatMediaCaptureError,
  pickSupportedRecorderMimeType,
  resolveCaptureConstraints,
  stopMediaStreamTracks,
} from './liveMediaCapture';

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
}): DualRecordingCapability {
  const requestedQuality = params?.requestedQuality ?? '1080p';
  const requestedMinFps = params?.requestedMinFps ?? 30;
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

  // Use 1080p when requested and camera/hardware does not cap below 1080p; otherwise step cleanly to 720p landscape.
  const canUse1080p =
    requestedQuality === '1080p' &&
    (srcWidth === 0 || Math.max(srcWidth, srcHeight) >= 1280);

  const resolutionLabel: '1080p' | '720p' = canUse1080p ? '1080p' : '720p';
  const targetWidth = resolutionLabel === '1080p' ? 1920 : 1280;
  const targetHeight = resolutionLabel === '1080p' ? 1080 : 720;
  const videoBitsPerSecond = resolutionLabel === '1080p' ? 5_000_000 : 2_800_000;
  const targetFps =
    srcFps > 0 && srcFps < requestedMinFps ? Math.max(15, Math.round(srcFps)) : Math.max(30, requestedMinFps);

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
  onError?: (message: string) => void;
}): DualFormatRecorderController {
  const sourceVideoTrack = params.sourceStream.getVideoTracks()[0] ?? null;
  const capability = detectDualRecordingCapability({
    videoTrack: sourceVideoTrack,
    requestedQuality: params.requestedQuality,
    requestedMinFps: params.minFps ?? 30,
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
  let finalized = false;
  let capturedThumbnailDataUrl: string | null = null;
  const startedAtMs = Date.now();
  const chunks: Blob[] = [];

  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  let hiddenVideo: HTMLVideoElement | null = null;
  let canvasStream: MediaStream | null = null;
  let recordingStream: MediaStream | null = null;
  let clonedAudioTracks: MediaStreamTrack[] = [];
  let renderTimer: number | null = null;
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
    if (!hiddenVideo) return;
    const vTracks = params.sourceStream.getVideoTracks();
    hiddenVideo.srcObject = new MediaStream(vTracks);
    void hiddenVideo.play().catch(() => undefined);
  };

  try {
    if (canUseCanvas) {
      canvas = document.createElement('canvas');
      canvas.width = capability.targetWidth;
      canvas.height = capability.targetHeight;
      ctx = canvas.getContext('2d');

      hiddenVideo = document.createElement('video');
      hiddenVideo.muted = true;
      hiddenVideo.playsInline = true;
      hiddenVideo.autoplay = true;
      syncHiddenVideoSource();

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

      drawFullLandscapeFrame();
      const frameIntervalMs = Math.max(16, Math.round(1000 / capability.targetFps));
      renderTimer = window.setInterval(drawFullLandscapeFrame, frameIntervalMs);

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
      if (event.data && event.data.size > 0) {
        chunks.push(event.data);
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
    const message =
      err instanceof Error
        ? `Dual Format Recording could not start (${err.message}). Live broadcast continues normally.`
        : 'Simultaneous 16:9 recording is unsupported on this device. Live broadcast continues normally.';
    params.onError?.(message);
    if (renderTimer !== null) {
      window.clearInterval(renderTimer);
      renderTimer = null;
    }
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
    if (renderTimer !== null) {
      window.clearInterval(renderTimer);
      renderTimer = null;
    }
    try {
      if (hiddenVideo) {
        hiddenVideo.pause();
        hiddenVideo.srcObject = null;
      }
    } catch {
      // Ignore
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

      const blob = new Blob(chunks, {type: finalMimeType});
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
      cleanupResources();
    },
  };
}
