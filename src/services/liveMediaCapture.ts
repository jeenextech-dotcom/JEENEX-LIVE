import type {
  LiveAspectRatio,
  LiveCaptionLanguage,
  LiveCaptionStylePreset,
  LiveCaptionTextSize,
  VideoResolutionOption,
} from '../types/app';

export const LIVE_RECORDER_MIME_CANDIDATES = [
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=h264,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm',
  'video/mp4',
] as const;

export function pickSupportedRecorderMimeType(
  isTypeSupported?: (mimeType: string) => boolean
): string | null {
  const checker =
    isTypeSupported ??
    (typeof MediaRecorder !== 'undefined' &&
    typeof MediaRecorder.isTypeSupported === 'function'
      ? (mime: string) => MediaRecorder.isTypeSupported(mime)
      : null);

  if (!checker) {
    return null;
  }

  for (const candidate of LIVE_RECORDER_MIME_CANDIDATES) {
    try {
      if (checker(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore probe error and try next MIME candidate
    }
  }

  return null;
}

export function resolveCaptureVideoDimensions(
  resolution: VideoResolutionOption,
  aspectRatio: LiveAspectRatio = '16:9'
): {
  width: number;
  height: number;
  videoBitsPerSecond: number;
} {
  let width = 1280;
  let height = 720;
  let videoBitsPerSecond = 2_500_000;

  if (resolution === '1080p') {
    width = 1920;
    height = 1080;
    videoBitsPerSecond = 3_500_000;
  } else if (resolution === '480p') {
    width = 854;
    height = 480;
    videoBitsPerSecond = 1_500_000;
  }

  if (aspectRatio === '9:16') {
    return {width: height, height: width, videoBitsPerSecond};
  }
  return {width, height, videoBitsPerSecond};
}

export const LIVE_RECORDER_ANDROID_MIME_CANDIDATES = [
  'video/webm;codecs=h264,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm',
  'video/mp4',
] as const;

export const LIVE_WS_BACKPRESSURE_HIGH_WATER_BYTES = 1_572_864; // 1.5 MiB
export const LIVE_WS_BACKPRESSURE_LOW_WATER_BYTES = 524_288; // 512 KiB
export const LIVE_WS_BACKPRESSURE_CRITICAL_BYTES = 4_194_304; // 4.0 MiB

export function isAndroidWebViewRuntime(userAgentOverride?: string): boolean {
  const ua =
    userAgentOverride ??
    (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  if (!ua) return false;
  const isAndroid = /Android/i.test(ua);
  if (!isAndroid) return false;
  const hasWebViewToken = /;\s*wv\)|Version\/[\d.]+.*Chrome\//i.test(ua);
  if (hasWebViewToken) return true;
  if (typeof window !== 'undefined') {
    const cap = (
      window as unknown as {
        Capacitor?: {isNativePlatform?: () => boolean; getPlatform?: () => string};
      }
    ).Capacitor;
    if (
      cap &&
      typeof cap.isNativePlatform === 'function' &&
      cap.isNativePlatform() &&
      typeof cap.getPlatform === 'function' &&
      cap.getPlatform() === 'android'
    ) {
      return true;
    }
  }
  return false;
}

export interface AdaptiveLiveProcessingProfile {
  effectiveResolution: VideoResolutionOption;
  width: number;
  height: number;
  videoBitsPerSecond: number;
  targetFps: number;
  timesliceMs: number;
  isAndroidAdaptive: boolean;
}

export function resolveAdaptiveLiveProcessingProfile(params: {
  resolution: VideoResolutionOption;
  aspectRatio?: LiveAspectRatio;
  isAndroidWebView?: boolean;
}): AdaptiveLiveProcessingProfile {
  const aspectRatio = params.aspectRatio ?? '16:9';
  const useAndroidAdaptive = params.isAndroidWebView ?? isAndroidWebViewRuntime();

  if (!useAndroidAdaptive) {
    const desktopDims = resolveCaptureVideoDimensions(params.resolution, aspectRatio);
    return {
      effectiveResolution: params.resolution,
      width: desktopDims.width,
      height: desktopDims.height,
      videoBitsPerSecond: desktopDims.videoBitsPerSecond,
      targetFps: 30,
      timesliceMs: 250,
      isAndroidAdaptive: false,
    };
  }

  // Android WebView safety profile: cap live canvas/encoding at 720p, 24fps, 2.2 Mbps, 500ms chunks
  // while preserving genuine 9:16 portrait or 16:9 landscape output.
  const effectiveResolution: VideoResolutionOption =
    params.resolution === '480p' ? '480p' : '720p';
  const dims = resolveCaptureVideoDimensions(effectiveResolution, aspectRatio);
  const videoBitsPerSecond = effectiveResolution === '480p' ? 1_500_000 : 2_200_000;

  return {
    effectiveResolution,
    width: dims.width,
    height: dims.height,
    videoBitsPerSecond,
    targetFps: 24,
    timesliceMs: 500,
    isAndroidAdaptive: true,
  };
}

export function evaluateLiveWsBackpressure(params: {
  bufferedAmount: number;
  isThrottled: boolean;
  isHeaderChunk?: boolean;
}): {
  shouldSend: boolean;
  nextThrottled: boolean;
  level: 'ok' | 'throttled' | 'critical';
} {
  const buffered = Number.isFinite(params.bufferedAmount)
    ? Math.max(0, params.bufferedAmount)
    : 0;

  if (params.isHeaderChunk) {
    return {
      shouldSend: true,
      nextThrottled: params.isThrottled,
      level:
        buffered >= LIVE_WS_BACKPRESSURE_CRITICAL_BYTES
          ? 'critical'
          : buffered >= LIVE_WS_BACKPRESSURE_HIGH_WATER_BYTES
            ? 'throttled'
            : 'ok',
    };
  }

  if (buffered >= LIVE_WS_BACKPRESSURE_CRITICAL_BYTES) {
    return {shouldSend: false, nextThrottled: true, level: 'critical'};
  }
  if (buffered >= LIVE_WS_BACKPRESSURE_HIGH_WATER_BYTES) {
    return {shouldSend: false, nextThrottled: true, level: 'throttled'};
  }
  if (params.isThrottled && buffered > LIVE_WS_BACKPRESSURE_LOW_WATER_BYTES) {
    return {shouldSend: false, nextThrottled: true, level: 'throttled'};
  }

  return {shouldSend: true, nextThrottled: false, level: 'ok'};
}

function pickLiveRecorderMimeTypeForRuntime(isAndroidWebView: boolean): string | null {
  if (!isAndroidWebView) {
    return pickSupportedRecorderMimeType();
  }
  const checker =
    typeof MediaRecorder !== 'undefined' &&
    typeof MediaRecorder.isTypeSupported === 'function'
      ? (mime: string) => MediaRecorder.isTypeSupported(mime)
      : null;
  if (!checker) return null;
  for (const candidate of LIVE_RECORDER_ANDROID_MIME_CANDIDATES) {
    try {
      if (checker(candidate)) return candidate;
    } catch {
      // Ignore probe error and try next MIME candidate
    }
  }
  return null;
}

export function resolveCaptureConstraints(params: {
  resolution: VideoResolutionOption;
  aspectRatio?: LiveAspectRatio;
  cameraFacing: 'front' | 'back';
}): MediaStreamConstraints {
  const aspectRatio = params.aspectRatio ?? '16:9';
  const dims = resolveCaptureVideoDimensions(params.resolution, aspectRatio);
  return {
    video: {
      width: {ideal: dims.width},
      height: {ideal: dims.height},
      aspectRatio: {ideal: aspectRatio === '9:16' ? 9 / 16 : 16 / 9},
      frameRate: {ideal: 30, max: 30},
      facingMode: params.cameraFacing === 'back' ? 'environment' : 'user',
    },
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  };
}

export function formatMediaCaptureError(error: unknown): string {
  const errName =
    typeof error === 'object' && error !== null && 'name' in error
      ? String((error as {name?: unknown}).name ?? '')
      : '';
  const errMessage = error instanceof Error ? error.message : '';

  switch (errName) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Camera or microphone permission was denied. Allow browser camera/mic access and click Retry Camera.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No camera or microphone was detected on this device.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Camera or microphone is currently in use by another app or browser tab.';
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'Selected camera resolution or lens is not supported on this device.';
    default:
      return (
        errMessage ||
        'Unable to access camera and microphone. Verify HTTPS and browser permissions.'
      );
  }
}

export function applyStreamTrackStates(
  stream: MediaStream | null,
  states: {micEnabled: boolean; cameraEnabled: boolean}
): void {
  if (!stream) return;
  for (const track of stream.getAudioTracks()) {
    track.enabled = states.micEnabled;
  }
  for (const track of stream.getVideoTracks()) {
    track.enabled = states.cameraEnabled;
  }
}

export function stopMediaStreamTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already stopped track
    }
  }
}

export async function acquireCameraMicStream(params: {
  resolution: VideoResolutionOption;
  aspectRatio?: LiveAspectRatio;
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

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(
      resolveCaptureConstraints({
        resolution: params.resolution,
        aspectRatio: params.aspectRatio,
        cameraFacing: params.cameraFacing,
      })
    );
  } catch (error) {
    const errName =
      typeof error === 'object' && error !== null && 'name' in error
        ? String((error as {name?: unknown}).name ?? '')
        : '';
    if (errName === 'OverconstrainedError' || errName === 'ConstraintNotSatisfiedError') {
      // Fallback for webcams/mobile lenses that reject strict aspectRatio/facingMode constraints
      stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
    } else {
      throw new Error(formatMediaCaptureError(error));
    }
  }

  applyStreamTrackStates(stream, {
    micEnabled: params.micEnabled,
    cameraEnabled: params.cameraEnabled,
  });
  return stream;
}

export async function acquireVideoTrackForFacing(params: {
  resolution: VideoResolutionOption;
  aspectRatio?: LiveAspectRatio;
  cameraFacing: 'front' | 'back';
  currentDeviceId?: string | null;
}): Promise<{track: MediaStreamTrack; switchedToAlternateDevice: boolean}> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    throw new Error('Camera switching requires browser getUserMedia support.');
  }

  const aspectRatio = params.aspectRatio ?? '16:9';
  const dims = resolveCaptureVideoDimensions(params.resolution, aspectRatio);
  const desiredFacing = params.cameraFacing === 'back' ? 'environment' : 'user';

  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: {ideal: dims.width},
        height: {ideal: dims.height},
        aspectRatio: {ideal: aspectRatio === '9:16' ? 9 / 16 : 16 / 9},
        frameRate: {ideal: 30, max: 30},
        facingMode: {exact: desiredFacing},
      },
      audio: false,
    });
  } catch {
    // Retry with ideal facingMode or alternate camera deviceId if exact facingMode is unavailable
    try {
      const devices =
        typeof navigator.mediaDevices.enumerateDevices === 'function'
          ? (await navigator.mediaDevices.enumerateDevices()).filter(
              (d) => d.kind === 'videoinput'
            )
          : [];
      const alternate =
        params.currentDeviceId && devices.length > 1
          ? devices.find((d) => d.deviceId && d.deviceId !== params.currentDeviceId)
          : undefined;

      stream = await navigator.mediaDevices.getUserMedia({
        video: alternate
          ? {
              deviceId: {exact: alternate.deviceId},
              width: {ideal: dims.width},
              height: {ideal: dims.height},
              aspectRatio: {ideal: aspectRatio === '9:16' ? 9 / 16 : 16 / 9},
            }
          : {
              width: {ideal: dims.width},
              height: {ideal: dims.height},
              aspectRatio: {ideal: aspectRatio === '9:16' ? 9 / 16 : 16 / 9},
              facingMode: {ideal: desiredFacing},
            },
        audio: false,
      });
    } catch (fallbackError) {
      throw new Error(formatMediaCaptureError(fallbackError));
    }
  }

  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    stopMediaStreamTracks(stream);
    throw new Error('Selected camera lens did not provide an active video track.');
  }

  const nextDeviceId = videoTrack.getSettings().deviceId ?? null;
  return {
    track: videoTrack,
    switchedToAlternateDevice: Boolean(
      !params.currentDeviceId || !nextDeviceId || nextDeviceId !== params.currentDeviceId
    ),
  };
}

export interface LiveCompositeRenderState {
  cameraEnabled: boolean;
  micEnabled: boolean;
  facing: 'front' | 'back';
  overlayEnabled: boolean;
  overlayText: string;
  captionEnabled: boolean;
  captionText: string;
  captionLanguage: LiveCaptionLanguage;
  captionTextSize: LiveCaptionTextSize;
  captionStyle: LiveCaptionStylePreset;
}

export interface LiveCompositeController {
  getBroadcastStream: () => MediaStream;
  getPreviewStream: () => MediaStream;
  getSourceVideoElement?: () => HTMLVideoElement | null;
  setState: (patch: Partial<LiveCompositeRenderState>) => void;
  flipCamera: (
    nextFacing: 'front' | 'back'
  ) => Promise<{
    previewStream: MediaStream;
    switchedPhysicalLens: boolean;
    notice?: string;
  }>;
  dispose: () => void;
}

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    }
  }

  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines.slice(0, maxLines);
}

export function computeCoverCropRect(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): {sx: number; sy: number; sw: number; sh: number} {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) {
    return {sx: 0, sy: 0, sw: Math.max(0, srcW), sh: Math.max(0, srcH)};
  }
  const srcRatio = srcW / srcH;
  const dstRatio = dstW / dstH;

  if (Math.abs(srcRatio - dstRatio) < 0.0001) {
    return {sx: 0, sy: 0, sw: srcW, sh: srcH};
  }

  if (srcRatio > dstRatio) {
    // Source is wider than target (e.g. 16:9 sensor -> 9:16 live output): center-crop horizontally.
    const sw = srcH * dstRatio;
    return {sx: (srcW - sw) / 2, sy: 0, sw, sh: srcH};
  }

  // Source is taller than target (e.g. 9:16 sensor -> 16:9 output): center-crop vertically.
  const sh = srcW / dstRatio;
  return {sx: 0, sy: (srcH - sh) / 2, sw: srcW, sh};
}

export function createLiveCompositeController(params: {
  sourceStream: MediaStream;
  resolution: VideoResolutionOption;
  aspectRatio?: LiveAspectRatio;
  captureAspectRatio?: LiveAspectRatio;
  isAndroidWebView?: boolean;
  initialState: LiveCompositeRenderState;
}): LiveCompositeController {
  let activeSourceStream = params.sourceStream;
  const aspectRatio = params.aspectRatio ?? '16:9';
  const sourceCaptureAspectRatio = params.captureAspectRatio ?? aspectRatio;
  const profile = resolveAdaptiveLiveProcessingProfile({
    resolution: params.resolution,
    aspectRatio,
    isAndroidWebView: params.isAndroidWebView,
  });
  let state: LiveCompositeRenderState = {...params.initialState};

  applyStreamTrackStates(activeSourceStream, {
    micEnabled: state.micEnabled,
    cameraEnabled: state.cameraEnabled,
  });

  if (
    typeof document === 'undefined' ||
    typeof HTMLCanvasElement === 'undefined' ||
    typeof HTMLCanvasElement.prototype.captureStream !== 'function'
  ) {
    return {
      getBroadcastStream: () => activeSourceStream,
      getPreviewStream: () => activeSourceStream,
      setState: (patch) => {
        state = {...state, ...patch};
        applyStreamTrackStates(activeSourceStream, {
          micEnabled: state.micEnabled,
          cameraEnabled: state.cameraEnabled,
        });
      },
      flipCamera: async (nextFacing) => {
        const currentVideo = activeSourceStream.getVideoTracks()[0];
        const res = await acquireVideoTrackForFacing({
          resolution: params.resolution,
          aspectRatio: sourceCaptureAspectRatio,
          cameraFacing: nextFacing,
          currentDeviceId: currentVideo?.getSettings().deviceId ?? null,
        });
        if (currentVideo) {
          activeSourceStream.removeTrack(currentVideo);
          currentVideo.stop();
        }
        res.track.enabled = state.cameraEnabled;
        activeSourceStream.addTrack(res.track);
        state.facing = nextFacing;
        return {
          previewStream: activeSourceStream,
          switchedPhysicalLens: res.switchedToAlternateDevice,
          notice: res.switchedToAlternateDevice
            ? undefined
            : 'Single camera detected; switched preview framing.',
        };
      },
      dispose: () => {
        // External teardown stops activeSourceStream tracks
      },
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = profile.width;
  canvas.height = profile.height;
  const ctx = canvas.getContext('2d');

  // Video-only mirror stream keeps <video> playback silent and prevents mic feedback.
  // Keep it mounted offscreen in the DOM so Android Chrome/WebView never throttles frame decoding.
  const videoElement = document.createElement('video');
  videoElement.muted = true;
  videoElement.playsInline = true;
  videoElement.autoplay = true;
  videoElement.setAttribute('aria-hidden', 'true');
  videoElement.style.position = 'fixed';
  videoElement.style.left = '-9999px';
  videoElement.style.top = '0';
  videoElement.style.width = '1px';
  videoElement.style.height = '1px';
  videoElement.style.opacity = '0.001';
  videoElement.style.pointerEvents = 'none';
  if (document.body) {
    document.body.appendChild(videoElement);
  }

  const syncVideoElementSource = () => {
    const vTracks = activeSourceStream.getVideoTracks();
    const videoOnlyStream = new MediaStream(vTracks);
    videoElement.srcObject = videoOnlyStream;
    void videoElement.play().catch(() => undefined);
  };
  syncVideoElementSource();

  // AudioContext + GainNode routes microphone continuously to MediaRecorder even if muted cleanly
  let audioCtx: AudioContext | null = null;
  let audioGain: GainNode | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  let audioSource: MediaStreamAudioSourceNode | null = null;

  const AudioContextCtor =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as unknown as {webkitAudioContext?: typeof AudioContext})
          .webkitAudioContext
      : undefined;

  if (AudioContextCtor && activeSourceStream.getAudioTracks().length > 0) {
    try {
      audioCtx = new AudioContextCtor();
      if (audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => undefined);
      }
      audioSource = audioCtx.createMediaStreamSource(
        new MediaStream(activeSourceStream.getAudioTracks())
      );
      audioGain = audioCtx.createGain();
      audioGain.gain.value = state.micEnabled ? 1 : 0;
      audioDest = audioCtx.createMediaStreamDestination();
      audioSource.connect(audioGain);
      audioGain.connect(audioDest);
    } catch {
      audioCtx = null;
      audioGain = null;
      audioDest = null;
    }
  }

  const canvasStream = canvas.captureStream(profile.targetFps);
  const broadcastStream = new MediaStream();
  for (const vTrack of canvasStream.getVideoTracks()) {
    broadcastStream.addTrack(vTrack);
  }
  const mixedAudioTracks = audioDest
    ? audioDest.stream.getAudioTracks()
    : activeSourceStream.getAudioTracks();
  for (const aTrack of mixedAudioTracks) {
    broadcastStream.addTrack(aTrack);
  }

  const renderFrame = () => {
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;

    ctx.fillStyle = '#040B1D';
    ctx.fillRect(0, 0, w, h);

    const hasLiveVideo =
      state.cameraEnabled &&
      videoElement.readyState >= 2 &&
      videoElement.videoWidth > 0 &&
      videoElement.videoHeight > 0 &&
      activeSourceStream
        .getVideoTracks()
        .some((t) => t.enabled && t.readyState === 'live');

    if (hasLiveVideo) {
      const crop = computeCoverCropRect(
        videoElement.videoWidth,
        videoElement.videoHeight,
        w,
        h
      );

      ctx.save();
      if (state.facing === 'front') {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(
        videoElement,
        crop.sx,
        crop.sy,
        crop.sw,
        crop.sh,
        0,
        0,
        w,
        h
      );
      ctx.restore();
    } else {
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#040B1D');
      grad.addColorStop(1, '#0C1E44');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.textAlign = 'center';
      ctx.font = `700 ${Math.round(h * 0.042)}px sans-serif`;
      ctx.fillText('Camera Paused', w / 2, h / 2 - 8);
      ctx.fillStyle = 'rgba(148,163,184,0.9)';
      ctx.font = `500 ${Math.round(h * 0.024)}px sans-serif`;
      ctx.fillText('JEENEX LIVE Broadcast Audio Active', w / 2, h / 2 + 24);
    }

    if (state.overlayEnabled && state.overlayText.trim()) {
      const overlayFontSize = Math.max(18, Math.round(h * 0.028));
      ctx.font = `700 ${overlayFontSize}px sans-serif`;
      const label = state.overlayText.trim().slice(0, 48);
      const pillW = Math.min(w * 0.72, ctx.measureText(label).width + 44);
      const pillH = overlayFontSize + 22;
      const px = Math.round(w * 0.03);
      const py = Math.round(h * 0.04);

      ctx.fillStyle = 'rgba(7, 19, 48, 0.86)';
      ctx.beginPath();
      ctx.roundRect(px, py, pillW, pillH, 12);
      ctx.fill();
      ctx.strokeStyle = '#FF6A00';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + 20, py + pillH / 2);
    }

    if (state.captionEnabled && state.captionText.trim()) {
      const fontPx =
        state.captionTextSize === 'lg'
          ? Math.max(26, Math.round(h * 0.042))
          : state.captionTextSize === 'sm'
            ? Math.max(18, Math.round(h * 0.028))
            : Math.max(22, Math.round(h * 0.034));
      ctx.font = `700 ${fontPx}px "Noto Sans Devanagari", system-ui, sans-serif`;
      const boxMarginX = Math.round(w * 0.04);
      const boxW = w - boxMarginX * 2;
      const badgeW = Math.min(185, Math.round(w * 0.2));
      const textMaxW = boxW - badgeW - 44;
      const lines = wrapCanvasLines(ctx, state.captionText, textMaxW, 2);
      if (lines.length > 0) {
        const lineHeight = Math.round(fontPx * 1.28);
        const boxH = Math.max(62, lines.length * lineHeight + 28);
        const boxY = h - boxH - Math.round(h * 0.035);

        ctx.save();
        if (state.captionStyle === 'orange') {
          const capGrad = ctx.createLinearGradient(boxMarginX, boxY, boxMarginX + boxW, boxY);
          capGrad.addColorStop(0, 'rgba(138, 52, 0, 0.94)');
          capGrad.addColorStop(0.5, 'rgba(196, 82, 6, 0.94)');
          capGrad.addColorStop(1, 'rgba(138, 52, 0, 0.94)');
          ctx.fillStyle = capGrad;
        } else if (state.captionStyle === 'glass') {
          ctx.fillStyle = 'rgba(7, 19, 48, 0.88)';
        } else {
          ctx.fillStyle = 'rgba(0, 0, 0, 0.90)';
        }

        ctx.beginPath();
        ctx.roundRect(boxMarginX, boxY, boxW, boxH, 16);
        ctx.fill();
        ctx.strokeStyle =
          state.captionStyle === 'classic' ? 'rgba(255,255,255,0.45)' : '#FF6A00';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // CC Badge
        const ccPad = 14;
        const ccW = 44;
        const ccH = 30;
        const ccY = boxY + (boxH - ccH) / 2;
        ctx.fillStyle = state.captionStyle === 'classic' ? '#FFFFFF' : '#FF3B30';
        ctx.beginPath();
        ctx.roundRect(boxMarginX + ccPad, ccY, ccW, ccH, 8);
        ctx.fill();

        ctx.fillStyle = state.captionStyle === 'classic' ? '#000000' : '#FFFFFF';
        ctx.font = `800 16px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('CC', boxMarginX + ccPad + ccW / 2, ccY + ccH / 2 + 1);

        ctx.fillStyle = '#FFFFFF';
        ctx.font = `800 14px sans-serif`;
        ctx.textAlign = 'left';
        ctx.fillText('LIVE', boxMarginX + ccPad + ccW + 10, ccY + 8);
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.font = `600 11px sans-serif`;
        ctx.fillText('Auto Caption', boxMarginX + ccPad + ccW + 10, ccY + 23);

        // Caption lines
        ctx.fillStyle = '#FFFFFF';
        ctx.font = `700 ${fontPx}px "Noto Sans Devanagari", system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const textCenterX = boxMarginX + badgeW + (boxW - badgeW) / 2;
        const totalTextH = lines.length * lineHeight;
        const startY = boxY + (boxH - totalTextH) / 2 + lineHeight / 2;
        lines.forEach((line, idx) => {
          ctx.fillText(line, textCenterX, startY + idx * lineHeight);
        });
        ctx.restore();
      }
    }
  };

  let disposed = false;
  let rafId: number | null = null;
  let fallbackTimerId: number | null = null;
  let lastRenderTimeMs = 0;
  const frameIntervalMs = Math.max(16, Math.round(1000 / profile.targetFps));

  const scheduleNextFrame = () => {
    if (disposed) return;
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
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
    if (disposed) return;
    if (nowMs - lastRenderTimeMs >= frameIntervalMs - 2) {
      lastRenderTimeMs = nowMs;
      renderFrame();
    }
    scheduleNextFrame();
  };

  const handleVideoFrameReady = () => {
    if (!disposed) {
      lastRenderTimeMs = performance.now();
      renderFrame();
    }
  };
  videoElement.addEventListener('loadeddata', handleVideoFrameReady);
  videoElement.addEventListener('playing', handleVideoFrameReady);

  renderFrame();
  lastRenderTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  scheduleNextFrame();

  return {
    getBroadcastStream: () => broadcastStream,
    getPreviewStream: () => activeSourceStream,
    getSourceVideoElement: () => videoElement,
    setState: (patch) => {
      state = {...state, ...patch};
      applyStreamTrackStates(activeSourceStream, {
        micEnabled: state.micEnabled,
        cameraEnabled: state.cameraEnabled,
      });
      if (audioGain && audioCtx) {
        try {
          audioGain.gain.setTargetAtTime(
            state.micEnabled ? 1 : 0,
            audioCtx.currentTime,
            0.02
          );
        } catch {
          audioGain.gain.value = state.micEnabled ? 1 : 0;
        }
      }
    },
    flipCamera: async (nextFacing) => {
      const currentVideo = activeSourceStream.getVideoTracks()[0];
      const currentDeviceId = currentVideo?.getSettings().deviceId ?? null;
      const res = await acquireVideoTrackForFacing({
        resolution: params.resolution,
        aspectRatio: sourceCaptureAspectRatio,
        cameraFacing: nextFacing,
        currentDeviceId,
      });

      if (currentVideo) {
        activeSourceStream.removeTrack(currentVideo);
        try {
          currentVideo.stop();
        } catch {
          // Ignore
        }
      }
      res.track.enabled = state.cameraEnabled;
      activeSourceStream.addTrack(res.track);
      state.facing = nextFacing;
      syncVideoElementSource();

      return {
        previewStream: activeSourceStream,
        switchedPhysicalLens: res.switchedToAlternateDevice,
        notice: res.switchedToAlternateDevice
          ? undefined
          : 'Only one camera lens detected on this device; preview orientation updated.',
      };
    },
    dispose: () => {
      disposed = true;
      if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (fallbackTimerId !== null) {
        window.clearTimeout(fallbackTimerId);
        fallbackTimerId = null;
      }
      videoElement.removeEventListener('loadeddata', handleVideoFrameReady);
      videoElement.removeEventListener('playing', handleVideoFrameReady);
      try {
        videoElement.pause();
        videoElement.srcObject = null;
        videoElement.remove();
      } catch {
        // Ignore
      }
      stopMediaStreamTracks(canvasStream);
      stopMediaStreamTracks(broadcastStream);
      if (audioSource) {
        try {
          audioSource.disconnect();
        } catch {
          // Ignore
        }
      }
      if (audioGain) {
        try {
          audioGain.disconnect();
        } catch {
          // Ignore
        }
      }
      if (audioCtx) {
        void audioCtx.close().catch(() => undefined);
      }
    },
  };
}

export function createLiveMediaRecorder(params: {
  stream: MediaStream;
  resolution: VideoResolutionOption;
  aspectRatio?: LiveAspectRatio;
  timesliceMs?: number;
  isAndroidWebView?: boolean;
  onChunk: (chunk: Blob) => void;
  onError?: (message: string) => void;
}): MediaRecorder {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('This browser does not support MediaRecorder live streaming.');
  }

  const useAndroidAdaptive = params.isAndroidWebView ?? isAndroidWebViewRuntime();
  const mimeType = pickLiveRecorderMimeTypeForRuntime(useAndroidAdaptive);
  const profile = resolveAdaptiveLiveProcessingProfile({
    resolution: params.resolution,
    aspectRatio: params.aspectRatio,
    isAndroidWebView: useAndroidAdaptive,
  });

  const options: MediaRecorderOptions = {
    videoBitsPerSecond: profile.videoBitsPerSecond,
    audioBitsPerSecond: 128_000,
    ...(mimeType ? {mimeType} : {}),
  };

  const recorder = new MediaRecorder(params.stream, options);
  recorder.ondataavailable = (event: BlobEvent) => {
    if (event.data && event.data.size > 0) {
      params.onChunk(event.data);
    }
  };
  recorder.onerror = () => {
    params.onError?.('Browser MediaRecorder encountered a capture encoding error.');
  };

  recorder.start(params.timesliceMs ?? profile.timesliceMs);
  return recorder;
}
