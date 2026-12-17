import type {LiveAspectRatio, VideoResolutionOption} from '../types/app';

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

export function createLiveMediaRecorder(params: {
  stream: MediaStream;
  resolution: VideoResolutionOption;
  aspectRatio?: LiveAspectRatio;
  timesliceMs?: number;
  onChunk: (chunk: Blob) => void;
  onError?: (message: string) => void;
}): MediaRecorder {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('This browser does not support MediaRecorder live streaming.');
  }

  const mimeType = pickSupportedRecorderMimeType();
  const dims = resolveCaptureVideoDimensions(params.resolution, params.aspectRatio);

  const options: MediaRecorderOptions = {
    videoBitsPerSecond: dims.videoBitsPerSecond,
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

  recorder.start(params.timesliceMs ?? 1000);
  return recorder;
}
