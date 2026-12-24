import {ChangeEvent, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  AlertCircle,
  Camera,
  CameraOff,
  CheckCircle2,
  ImagePlus,
  Mic,
  MicOff,
  Radio,
  RefreshCw,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import type {LiveEligibilitySnapshot} from '../services/liveStreamingApiService';
import {
  detectDualRecordingCapability,
  isCameraInPortraitOrientation,
} from '../services/dualFormatRecorder';
import {extractImageDimensionsFromFile} from '../services/mediaValidationService';
import {getFacebookPermissionSummary} from '../services/platformConnectionSync';
import {
  DualFormatRecordingConfig,
  DualFormatRecordingQuality,
  LiveAspectRatio,
  PlatformAccount,
  PlatformId,
  StudioConfig,
  VideoQualityOption,
  VideoResolutionOption,
} from '../types/app';

interface LiveStudioScreenProps {
  config: StudioConfig;
  platforms: Record<PlatformId, PlatformAccount>;
  mediaStream: MediaStream | null;
  cameraError: string | null;
  isAcquiringCamera: boolean;
  eligibility: LiveEligibilitySnapshot | null;
  isCheckingEligibility: boolean;
  isGoogleSignedIn: boolean;
  onRetryCamera: () => void;
  onRefreshEligibility: () => void;
  onUpdateConfig: (next: StudioConfig) => void;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  onStartLiveConfirmed: () => Promise<string | null>;
}

const PLATFORM_IDS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

export function LiveStudioScreen({
  config,
  platforms,
  mediaStream,
  cameraError,
  isAcquiringCamera,
  eligibility,
  isCheckingEligibility,
  isGoogleSignedIn,
  onRetryCamera,
  onRefreshEligibility,
  onUpdateConfig,
  onOpenConnectFlow,
  onStartLiveConfirmed,
}: LiveStudioScreenProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [videoDims, setVideoDims] = useState<{width: number; height: number}>({
    width: 0,
    height: 0,
  });
  const [viewportDims, setViewportDims] = useState<{
    width: number;
    height: number;
    orientationType: string | null;
    orientationAngle: number | null;
  }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 720,
    orientationType:
      typeof screen !== 'undefined' ? screen.orientation?.type ?? null : null,
    orientationAngle:
      typeof screen !== 'undefined' && typeof screen.orientation?.angle === 'number'
        ? screen.orientation.angle
        : null,
  }));
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const dualConfig: DualFormatRecordingConfig = config.dualFormatRecording ?? {
    enabled: false,
    format: '16:9',
    quality: '1080p',
    minFps: 30,
  };

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;
    if (videoEl.srcObject !== mediaStream) {
      videoEl.srcObject = mediaStream;
    }
    const syncDims = () => {
      setVideoDims({
        width: videoEl.videoWidth || 0,
        height: videoEl.videoHeight || 0,
      });
    };
    syncDims();
    videoEl.addEventListener('loadedmetadata', syncDims);
    videoEl.addEventListener('resize', syncDims);
    return () => {
      videoEl.removeEventListener('loadedmetadata', syncDims);
      videoEl.removeEventListener('resize', syncDims);
    };
  }, [mediaStream, config.cameraEnabled]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let delayedTimer: number | null = null;
    const readOrientationType = (): string | null => {
      if (typeof screen !== 'undefined' && screen.orientation?.type) {
        return screen.orientation.type;
      }
      if (typeof window.matchMedia === 'function') {
        if (window.matchMedia('(orientation: landscape)').matches) {
          return 'landscape-primary';
        }
        if (window.matchMedia('(orientation: portrait)').matches) {
          return 'portrait-primary';
        }
      }
      return null;
    };
    const readOrientationAngle = (): number | null => {
      if (typeof screen !== 'undefined' && typeof screen.orientation?.angle === 'number') {
        return screen.orientation.angle;
      }
      const legacyOrientation = (window as unknown as {orientation?: unknown}).orientation;
      if (typeof legacyOrientation === 'number' && Number.isFinite(legacyOrientation)) {
        return legacyOrientation;
      }
      return null;
    };
    const updateViewport = () => {
      setViewportDims({
        width: window.visualViewport?.width
          ? Math.round(window.visualViewport.width)
          : window.innerWidth,
        height: window.visualViewport?.height
          ? Math.round(window.visualViewport.height)
          : window.innerHeight,
        orientationType: readOrientationType(),
        orientationAngle: readOrientationAngle(),
      });
    };
    const handleOrientationChange = () => {
      updateViewport();
      if (delayedTimer !== null) window.clearTimeout(delayedTimer);
      delayedTimer = window.setTimeout(updateViewport, 120);
    };
    updateViewport();
    window.addEventListener('resize', updateViewport);
    window.addEventListener('orientationchange', handleOrientationChange);
    window.visualViewport?.addEventListener('resize', updateViewport);
    const screenOrient =
      typeof screen !== 'undefined' ? screen.orientation : undefined;
    screenOrient?.addEventListener?.('change', handleOrientationChange);
    const landscapeMedia =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(orientation: landscape)')
        : null;
    landscapeMedia?.addEventListener?.('change', handleOrientationChange);
    return () => {
      if (delayedTimer !== null) window.clearTimeout(delayedTimer);
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('orientationchange', handleOrientationChange);
      window.visualViewport?.removeEventListener('resize', updateViewport);
      screenOrient?.removeEventListener?.('change', handleOrientationChange);
      landscapeMedia?.removeEventListener?.('change', handleOrientationChange);
    };
  }, []);

  useEffect(() => {
    if (!confirmOpen || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [confirmOpen]);

  const isInstagramLiveBlocked = Boolean(
    eligibility && !eligibility.platforms.instagram.eligible
  );

  const selectedCount = PLATFORM_IDS.filter((id) => {
    if (!config.selectedPlatforms[id] || platforms[id].status !== 'connected') {
      return false;
    }
    if (id === 'instagram' && isInstagramLiveBlocked) {
      return false;
    }
    return true;
  }).length;

  const togglePlatform = (id: PlatformId) => {
    if (platforms[id].status !== 'connected') {
      onOpenConnectFlow(platforms[id]);
      return;
    }
    if (id === 'instagram' && isInstagramLiveBlocked) {
      setValidationError(
        eligibility?.platforms.instagram.message ||
          'Instagram Live API is currently unavailable for this account.'
      );
      return;
    }
    onUpdateConfig({
      ...config,
      selectedPlatforms: {
        ...config.selectedPlatforms,
        [id]: !config.selectedPlatforms[id],
      },
    });
  };

  const handleRequestStart = () => {
    setValidationError(null);
    setStartError(null);
    if (!mediaStream) {
      setValidationError(
        cameraError ||
          'Allow camera and microphone access before starting your live broadcast.'
      );
      return;
    }
    if (!config.title.trim()) {
      setValidationError('Please enter a Live Title before starting your broadcast.');
      return;
    }
    if (selectedCount === 0) {
      setValidationError(
        'Select at least one eligible connected platform (YouTube or Facebook Page).'
      );
      return;
    }
    if (!isGoogleSignedIn) {
      setValidationError(
        'Sign in to your account and connect YouTube or Facebook Page before going live.'
      );
      return;
    }
    setConfirmOpen(true);
  };

  const handleConfirmGoLive = async () => {
    if (isStarting) return;
    setIsStarting(true);
    setStartError(null);
    const err = await onStartLiveConfirmed();
    setIsStarting(false);
    if (err) {
      setStartError(err);
    } else {
      setConfirmOpen(false);
    }
  };

  const micActive = Boolean(config.micEnabled && mediaStream);
  const isPortrait = config.aspectRatio === '9:16';
  const showDualLandscapeViewport = dualConfig.enabled;
  const dualCapability = detectDualRecordingCapability({
    videoTrack: mediaStream?.getVideoTracks()[0] ?? null,
    requestedQuality: dualConfig.quality,
    requestedMinFps: dualConfig.minFps,
  });
  const isPortraitOrientationWarning =
    dualConfig.enabled &&
    isCameraInPortraitOrientation({
      videoWidth: videoDims.width,
      videoHeight: videoDims.height,
      viewportWidth: viewportDims.width,
      viewportHeight: viewportDims.height,
      screenOrientationType: viewportDims.orientationType,
      screenOrientationAngle: viewportDims.orientationAngle,
    });

  const updateDualConfig = (patch: Partial<DualFormatRecordingConfig>) => {
    onUpdateConfig({
      ...config,
      dualFormatRecording: {
        ...dualConfig,
        ...patch,
      },
    });
  };

  const handleLiveThumbnailChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (config.liveThumbnail?.previewObjectUrl) {
      URL.revokeObjectURL(config.liveThumbnail.previewObjectUrl);
    }
    const extracted = await extractImageDimensionsFromFile(file);
    onUpdateConfig({
      ...config,
      liveThumbnail: extracted,
    });
    e.target.value = '';
  };

  const handleRemoveLiveThumbnail = () => {
    if (config.liveThumbnail?.previewObjectUrl) {
      URL.revokeObjectURL(config.liveThumbnail.previewObjectUrl);
    }
    onUpdateConfig({
      ...config,
      liveThumbnail: null,
    });
  };

  return (
    <div className="space-y-5">
      {/* Compact Glowing Live Studio Banner */}
      <section className="studio-hero-banner rounded-[22px] p-4 sm:px-5 sm:py-4">
        <img
          src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 h-full w-3/5 object-cover opacity-26 mix-blend-screen"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-10 right-8 h-24 w-44 rounded-full bg-[#FF6A00]/42 blur-2xl"
        />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FF3B30] to-[#FF6A00] text-white shadow-[0_0_20px_rgba(255,75,30,0.5)]">
              <Radio className="h-5.5 w-5.5" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-display text-lg font-extrabold text-white sm:text-xl">
                Live <span className="text-[#FFB020]">Studio</span>
              </h2>
              <p className="text-xs text-slate-200/85">
                Multi-platform live broadcast setup
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <PlatformIcon platform="youtube" size="sm" />
            <PlatformIcon platform="facebook" size="sm" />
            <PlatformIcon platform="instagram" size="sm" />
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left/Top: Real Camera Preview & Hardware Controls */}
        <div className="space-y-4 lg:col-span-7">
          <div className="studio-glass overflow-hidden rounded-2xl">
            {/* Top Preview Bar */}
            <div className="flex items-center justify-between gap-3 border-b border-[#E2E8F0] bg-[#0A162E] px-4 py-3 text-white">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#E53935] px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-white">
                  <Radio className="h-3 w-3" aria-hidden="true" />
                  Studio Standby
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateConfig({
                      ...config,
                      cameraFacing: config.cameraFacing === 'front' ? 'back' : 'front',
                    })
                  }
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/20 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-[#FF8A00]" aria-hidden="true" />
                  {config.cameraFacing === 'front' ? 'Front Lens' : 'Rear Lens'}
                </button>
              </div>

              <div className="flex items-center gap-2 font-mono text-xs text-slate-200 tabular-nums">
                <span>{config.aspectRatio}</span>
                <span aria-hidden="true">·</span>
                <span>{config.resolution}</span>
                <span aria-hidden="true">·</span>
                <span>{config.quality.split(' ')[0]}</span>
              </div>
            </div>

            {/* Real Device Camera Preview Viewport + Audio Signal Indicator */}
            <div className="w-full bg-[#040B1D] flex items-center justify-center">
              <div
                className={`relative bg-[#040B1D] overflow-hidden ${
                  isPortrait && !showDualLandscapeViewport
                    ? 'aspect-[9/16] w-full max-w-[260px] sm:max-w-[290px]'
                    : 'aspect-video w-full'
                }`}
              >
                {config.cameraEnabled && mediaStream ? (
                  <>
                    <video
                      ref={videoRef}
                      autoPlay
                      muted
                      playsInline
                      className={`h-full w-full object-cover ${
                        config.cameraFacing === 'front' ? '-scale-x-100' : ''
                      }`}
                    />
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/25" />

                    {/* Reference Photo 01 Dual Format Framing Overlay (ONLY when Dual Format Recording is ON) */}
                    {dualConfig.enabled && (
                      <div
                        aria-label="Dual Format 16:9 and Live Area framing guide"
                        className="pointer-events-none absolute inset-0 flex flex-col items-center justify-between p-2.5"
                      >
                        <div className="h-full w-full rounded-xl border-2 border-amber-400/85 relative flex items-center justify-center overflow-hidden">
                          {isPortrait && (
                            <div className="h-full aspect-[9/16] max-w-full rounded-lg border-2 border-dashed border-white/90 bg-black/10 flex flex-col items-center justify-center px-1.5 text-center shadow-inner">
                              <span
                                aria-hidden="true"
                                className="select-none rounded border border-white/40 bg-[#040B1D]/75 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-white/95 mb-1"
                              >
                                LIVE
                              </span>
                              <p className="font-display text-xs font-extrabold text-white leading-tight">
                                9:16
                              </p>
                              <p className="text-[10px] font-semibold text-slate-200 leading-tight">
                                Live Area (Portrait)
                              </p>
                            </div>
                          )}
                          <div className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-lg border border-amber-400/90 bg-[#040B1D]/85 px-2.5 py-1 text-center shadow">
                            <p className="text-[10px] font-extrabold text-amber-300 whitespace-nowrap">
                              16:9 Recording Area (Full Video)
                            </p>
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                <div className="flex h-full w-full flex-col items-center justify-center bg-[#060F28] p-6 text-center text-white">
                  <CameraOff className="mb-3 h-10 w-10 text-slate-400" aria-hidden="true" />
                  <p className="font-display text-base font-semibold">
                    {!config.cameraEnabled
                      ? 'Camera Turned Off'
                      : cameraError
                        ? 'Camera Unavailable'
                        : isAcquiringCamera
                          ? 'Connecting Camera & Mic...'
                          : 'Camera Permission Needed'}
                  </p>
                  <p className="mt-1 max-w-sm text-xs text-slate-300">
                    {!config.cameraEnabled
                      ? 'Audio-only feed active · Tap Cam ON to enable video'
                      : cameraError ||
                        'Allow camera and microphone permissions in your browser to preview your live broadcast.'}
                  </p>
                  {cameraError && (
                    <button
                      type="button"
                      onClick={onRetryCamera}
                      className="btn-studio-orange mt-3 h-9 rounded-lg px-4 text-xs font-bold cursor-pointer"
                    >
                      Retry Camera
                    </button>
                  )}
                </div>
              )}

              {/* Vertical Hardware Audio Level Bar matching mockup */}
              <div
                aria-hidden="true"
                className="absolute right-3 top-1/2 flex -translate-y-1/2 flex-col gap-1 rounded-lg bg-black/55 p-1.5 backdrop-blur-xs"
              >
                {[8, 7, 6, 5, 4, 3, 2, 1].map((bar) => (
                  <span
                    key={bar}
                    className={`h-1.5 w-3 rounded-xs ${
                      !micActive
                        ? 'bg-slate-700'
                        : bar >= 7
                          ? 'bg-[#E53935]/70'
                          : bar >= 5
                            ? 'bg-amber-400/80'
                            : 'bg-emerald-400'
                    }`}
                  />
                ))}
              </div>

              {/* Preview Footer Overlay */}
              <div className="absolute bottom-3 left-4 right-12 flex items-center justify-between text-xs font-medium text-white">
                <span>
                  {mediaStream && config.cameraEnabled
                    ? `Live Camera Feed (${config.cameraFacing === 'front' ? 'Front' : 'Back'})`
                    : !config.cameraEnabled
                      ? 'Camera Off'
                      : 'No Camera Signal'}
                </span>
                  <span className={micActive ? 'text-emerald-300' : 'text-slate-400'}>
                    {micActive ? 'Mic Ready' : 'Mic Muted'}
                  </span>
                </div>
              </div>
            </div>

            {/* Hardware Controls Bar */}
            <div className="grid grid-cols-2 gap-2.5 border-t border-[#E2E8F0] bg-[#F8FAFC] p-4 sm:grid-cols-4">
              <button
                type="button"
                onClick={() =>
                  onUpdateConfig({...config, micEnabled: !config.micEnabled})
                }
                className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold transition-colors cursor-pointer ${
                  config.micEnabled
                    ? 'border-[#CBD5E1] bg-white text-[#0A162E] hover:bg-slate-50'
                    : 'border-rose-300 bg-rose-50 text-rose-700'
                }`}
              >
                {config.micEnabled ? (
                  <>
                    <Mic className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                    Mic ON
                  </>
                ) : (
                  <>
                    <MicOff className="h-4 w-4" aria-hidden="true" />
                    Mic OFF
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  onUpdateConfig({...config, cameraEnabled: !config.cameraEnabled})
                }
                className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold transition-colors cursor-pointer ${
                  config.cameraEnabled
                    ? 'border-[#CBD5E1] bg-white text-[#0A162E] hover:bg-slate-50'
                    : 'border-rose-300 bg-rose-50 text-rose-700'
                }`}
              >
                {config.cameraEnabled ? (
                  <>
                    <Camera className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                    Cam ON
                  </>
                ) : (
                  <>
                    <CameraOff className="h-4 w-4" aria-hidden="true" />
                    Cam OFF
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  onUpdateConfig({
                    ...config,
                    cameraFacing: config.cameraFacing === 'front' ? 'back' : 'front',
                  })
                }
                className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[#CBD5E1] bg-white px-3 text-xs font-semibold text-[#0A162E] hover:bg-slate-50 cursor-pointer"
              >
                <Video className="h-4 w-4 text-[#0A162E]" aria-hidden="true" />
                {config.cameraFacing === 'front' ? 'Front' : 'Back'}
              </button>

              <div className="flex items-center">
                <select
                  aria-label="Resolution"
                  value={config.resolution}
                  onChange={(e) =>
                    onUpdateConfig({
                      ...config,
                      resolution: e.target.value as VideoResolutionOption,
                    })
                  }
                  className="studio-input h-11 w-full rounded-xl px-3 text-xs font-semibold cursor-pointer"
                >
                  <option value="480p">480p SD</option>
                  <option value="720p">720p HD</option>
                  <option value="1080p">1080p FHD</option>
                </select>
              </div>
            </div>
          </div>

          {/* Aspect Ratio & Quality Selector Card */}
          <div className="studio-glass rounded-2xl p-4 space-y-4">
            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-[#0A162E]">Live Aspect Ratio</p>
                <span className="text-[11px] text-[#64748B]">
                  {config.aspectRatio === '9:16' ? 'Vertical mobile feed' : 'Widescreen HD feed'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    {value: '16:9', label: '16:9 – Landscape'},
                    {value: '9:16', label: '9:16 – Portrait'},
                  ] as Array<{value: LiveAspectRatio; label: string}>
                ).map((opt) => {
                  const active = config.aspectRatio === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => onUpdateConfig({...config, aspectRatio: opt.value})}
                      className={`min-h-[42px] rounded-xl border px-3 text-xs font-semibold transition-colors cursor-pointer ${
                        active
                          ? 'border-[#FF6A00] bg-[#FF6A00] text-white shadow-sm'
                          : 'border-[#CBD5E1] bg-[#F8FAFC] text-[#475569] hover:bg-slate-100 hover:text-[#0A162E]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <p className="mb-2 text-xs font-bold text-[#0A162E]">Video Quality</p>
              <div className="grid grid-cols-3 gap-2">
                {(
                  ['Standard (SD)', 'High (HD)', 'Ultra (Full HD)'] as VideoQualityOption[]
                ).map((q) => {
                  const active = config.quality === q;
                  return (
                    <button
                      key={q}
                      type="button"
                      onClick={() => onUpdateConfig({...config, quality: q})}
                      className={`min-h-[42px] rounded-xl border px-2 text-xs font-semibold transition-colors cursor-pointer ${
                        active
                          ? 'border-[#0A162E] bg-[#0A162E] text-white shadow-sm'
                          : 'border-[#CBD5E1] bg-[#F8FAFC] text-[#475569] hover:bg-slate-100 hover:text-[#0A162E]'
                      }`}
                    >
                      {q}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Separate Optional Feature: Dual Format Recording (16:9) (Default OFF) */}
          <div
            className={`studio-glass rounded-2xl p-4 space-y-3.5 transition-colors ${
              dualConfig.enabled
                ? 'border-[#FF6A00] ring-1 ring-[#FF6A00]/25'
                : 'border-[#E2E8F0]'
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FF6A00]/12 text-[#FF6A00]">
                  <Video className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-[#0A162E]">
                      Dual Format Recording (16:9)
                    </h3>
                    <span className="text-[11px] font-semibold text-[#FF6A00]">
                      Optional
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-[#64748B]">
                    Live {config.aspectRatio} के साथ Full 16:9 Video भी रिकॉर्ड करें
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={dualConfig.enabled}
                aria-label="Dual Format Recording (16:9)"
                onClick={() => {
                  const nextEnabled = !dualConfig.enabled;
                  onUpdateConfig({
                    ...config,
                    aspectRatio: nextEnabled ? '9:16' : config.aspectRatio,
                    dualFormatRecording: {
                      ...dualConfig,
                      enabled: nextEnabled,
                    },
                  });
                }}
                className={`relative inline-flex h-8 w-16 shrink-0 items-center rounded-full border transition-colors cursor-pointer px-1 ${
                  dualConfig.enabled
                    ? 'border-emerald-600 bg-emerald-600 justify-end'
                    : 'border-slate-300 bg-slate-300 justify-start'
                }`}
              >
                <span
                  className={`px-1 text-[10px] font-extrabold ${
                    dualConfig.enabled ? 'order-1 mr-auto text-white' : 'order-2 ml-auto text-[#0A162E]'
                  }`}
                >
                  {dualConfig.enabled ? 'ON' : 'OFF'}
                </span>
                <span
                  className={`h-6 w-6 rounded-full bg-white shadow transition-transform ${
                    dualConfig.enabled ? 'order-2' : 'order-1'
                  }`}
                />
              </button>
            </div>

            {dualConfig.enabled && (
              <div className="space-y-3 border-t border-[#E2E8F0] pt-3">
                {isPortraitOrientationWarning && (
                  <div
                    role="alert"
                    className="flex items-center gap-3 rounded-xl border border-rose-300 bg-[#B71C1C] px-3.5 py-2.5 text-white shadow-sm"
                  >
                    <Video className="h-5 w-5 shrink-0 text-amber-200" aria-hidden="true" />
                    <p className="text-xs font-bold sm:text-sm">
                      Please set your camera to Landscape.
                    </p>
                  </div>
                )}

                {!dualCapability.supported && (
                  <div
                    role="alert"
                    className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
                  >
                    {dualCapability.reason ||
                      'Simultaneous 16:9 recording is unsupported on this browser; live stream will continue unaffected.'}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 text-xs">
                  <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#64748B]">Recording Format</span>
                    <span className="font-bold text-[#0A162E]">16:9 (Landscape)</span>
                  </div>

                  <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 flex items-center justify-between gap-2">
                    <label
                      htmlFor="dual-rec-quality"
                      className="font-semibold text-[#64748B]"
                    >
                      Recording Quality
                    </label>
                    <select
                      id="dual-rec-quality"
                      value={dualConfig.quality}
                      onChange={(e) =>
                        updateDualConfig({
                          quality: e.target.value as DualFormatRecordingQuality,
                        })
                      }
                      className="bg-transparent font-bold text-[#0A162E] focus:outline-none cursor-pointer"
                    >
                      <option value="1080p">1080p (FHD)</option>
                      <option value="720p">720p (HD)</option>
                    </select>
                  </div>

                  <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#64748B]">Frame Rate (FPS)</span>
                    <span className="font-bold text-[#0A162E] tabular-nums">
                      {dualCapability.targetFps} FPS (Min)
                    </span>
                  </div>

                  <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#64748B]">Save Location</span>
                    <span className="font-bold text-emerald-700">JEENEX LIVE (App)</span>
                  </div>
                </div>

                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5 text-[11px] text-[#334155] space-y-1">
                  <p className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                    <span>
                      Live will stream in{' '}
                      {config.aspectRatio === '9:16'
                        ? '9:16 (Portrait)'
                        : '16:9 (Landscape)'}
                      .
                    </span>
                  </p>
                  <p className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                    <span>Full video will record in 16:9 (Landscape).</span>
                  </p>
                  <p className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                    <span>Video will be saved automatically in the app.</span>
                  </p>
                  <p className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#FF6A00] shrink-0" aria-hidden="true" />
                    <span>You can download it from Recordings.</span>
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right/Bottom: Platform Selection, Stream Info & START LIVE */}
        <div className="space-y-5 lg:col-span-5">
          {/* Platform Selection Checkboxes */}
          <div className="studio-glass rounded-2xl p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-[#0A162E]">
                  Go Live On
                </h2>
                <p className="mt-0.5 text-xs text-[#64748B]">
                  Real multi-platform live streaming from your camera via authenticated relay
                </p>
              </div>
              {isGoogleSignedIn && (
                <button
                  type="button"
                  onClick={onRefreshEligibility}
                  disabled={isCheckingEligibility}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2.5 text-[11px] font-semibold text-[#0A162E] hover:bg-slate-50 disabled:opacity-60 cursor-pointer shrink-0"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${isCheckingEligibility ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  Check
                </button>
              )}
            </div>

            {eligibility && !eligibility.relay.available && (
              <div
                role="alert"
                className="mt-3 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
                <div>
                  <p className="font-bold">Live Relay Not Available on Host</p>
                  <p className="mt-0.5">{eligibility.relay.reason}</p>
                </div>
              </div>
            )}

            <div className="mt-4 divide-y divide-[#E2E8F0]">
              {PLATFORM_IDS.map((id) => {
                const p = platforms[id];
                const isConnected = p.status === 'connected';
                const platformEligibility = eligibility?.platforms[id];
                const isIgUnavailable = id === 'instagram' && isInstagramLiveBlocked;
                const checked = isConnected && !isIgUnavailable && config.selectedPlatforms[id];

                const fbPerms =
                  id === 'facebook' && isConnected
                    ? getFacebookPermissionSummary(p)
                    : null;

                let statusLine = isConnected
                  ? fbPerms && !fbPerms.canStreamLive
                    ? `${p.accountHandle} · Live approval needed`
                    : `Connected · ${p.accountHandle}`
                  : 'Not Connected';
                let statusColorClass = isConnected
                  ? fbPerms && !fbPerms.canStreamLive
                    ? 'text-amber-700'
                    : 'text-emerald-700'
                  : 'text-[#64748B]';

                if (isConnected && platformEligibility) {
                  if (platformEligibility.eligible) {
                    statusLine = `${p.accountHandle} · Live Ready`;
                    statusColorClass = 'text-emerald-700';
                  } else if (id === 'instagram') {
                    statusLine = platformEligibility.message;
                    statusColorClass = 'text-amber-700';
                  } else {
                    statusLine = platformEligibility.message;
                    statusColorClass = 'text-rose-700';
                  }
                }

                return (
                  <div
                    key={id}
                    className="flex min-h-[60px] items-center justify-between gap-3 py-2.5"
                  >
                    <label className="flex flex-1 items-start gap-3 cursor-pointer">
                      <div className="pt-0.5">
                        <PlatformIcon platform={id} size="sm" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#0A162E]">{p.name}</p>
                        <p className={`text-xs font-medium ${statusColorClass}`}>
                          {statusLine}
                        </p>
                        {id === 'instagram' && isIgUnavailable && (
                          <p className="mt-0.5 text-[11px] text-[#64748B]">
                            Reels publishing remains unaffected in Shorts / Reels.
                          </p>
                        )}
                      </div>
                    </label>

                    {isConnected ? (
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={isIgUnavailable}
                        onChange={() => togglePlatform(id)}
                        aria-label={`Stream to ${p.name}`}
                        className="h-5 w-5 rounded accent-[#FF6A00] disabled:opacity-40 cursor-pointer shrink-0"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenConnectFlow(p)}
                        className="btn-studio-navy h-9 rounded-lg px-3 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Connect
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Live Title & Description */}
          <div className="studio-glass rounded-2xl p-5 space-y-4">
            <div>
              <label htmlFor="live-title" className="block text-xs font-bold text-[#0A162E]">
                Live Title
              </label>
              <input
                id="live-title"
                type="text"
                value={config.title}
                onChange={(e) => onUpdateConfig({...config, title: e.target.value})}
                placeholder="Enter broadcast title"
                maxLength={100}
                className="studio-input mt-1.5 h-11 w-full rounded-xl px-3.5 text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="live-description"
                className="block text-xs font-bold text-[#0A162E]"
              >
                Live Description
              </label>
              <textarea
                id="live-description"
                rows={3}
                value={config.description}
                onChange={(e) =>
                  onUpdateConfig({...config, description: e.target.value})
                }
                placeholder="What is this live stream about?"
                maxLength={500}
                className="studio-input mt-1.5 w-full rounded-xl p-3.5 text-sm"
              />
            </div>

            {/* Live Stream Thumbnail Upload & Preview */}
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#0A162E]">Live Stream Thumbnail</p>
                  <p className="truncate text-[11px] text-[#64748B]">
                    Applied on YouTube Live &amp; Facebook Live when supported
                  </p>
                </div>
                <label className="btn-studio-navy inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold">
                  <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                  {config.liveThumbnail ? 'Change' : 'Upload Thumbnail'}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => void handleLiveThumbnailChange(e)}
                    className="sr-only"
                  />
                </label>
              </div>

              {config.liveThumbnail && (
                <div className="flex items-center justify-between gap-2.5 rounded-lg border border-[#E2E8F0] bg-white p-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <img
                      src={config.liveThumbnail.previewObjectUrl}
                      alt="Selected live stream thumbnail preview"
                      className={`rounded-md bg-slate-100 object-cover shrink-0 ${
                        isPortrait ? 'h-14 w-9' : 'h-12 w-20'
                      }`}
                    />
                    <div className="min-w-0 text-xs">
                      <p className="truncate font-semibold text-[#0A162E]">
                        {config.liveThumbnail.reference.fileName}
                      </p>
                      <p className="text-[11px] text-[#64748B] tabular-nums">
                        {config.liveThumbnail.reference.width && config.liveThumbnail.reference.height
                          ? `${config.liveThumbnail.reference.width}x${config.liveThumbnail.reference.height}px`
                          : config.liveThumbnail.reference.mimeType}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleRemoveLiveThumbnail}
                    aria-label="Remove live thumbnail"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#64748B] hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

              {config.liveThumbnail && config.selectedPlatforms.instagram && !isInstagramLiveBlocked && (
                <p className="text-[11px] text-amber-700">
                  Note: Instagram Live API does not support custom live thumbnail uploads.
                </p>
              )}
            </div>

            {validationError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
              >
                {validationError}
              </div>
            )}

            <button
              type="button"
              onClick={handleRequestStart}
              className="btn-studio-orange flex h-12 w-full items-center justify-center gap-2 rounded-xl px-6 text-sm font-bold cursor-pointer"
            >
              <Radio className="h-4 w-4" aria-hidden="true" />
              Go Live to Selected Platforms
            </button>
          </div>
        </div>
      </div>

      {/* Confirmation Modal Before Starting Real Broadcast (Portaled above bottom nav & safe areas) */}
      {confirmOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[70] flex items-end justify-center overflow-hidden bg-[#020617]/82 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[calc(76px+env(safe-area-inset-bottom)+0.75rem)] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] backdrop-blur-sm sm:items-center max-lg:landscape:items-center max-lg:landscape:pt-[max(0.5rem,env(safe-area-inset-top))] max-lg:landscape:pb-[calc(76px+env(safe-area-inset-bottom)+0.5rem)] max-lg:landscape:pl-[max(0.75rem,env(safe-area-inset-left))] max-lg:landscape:pr-[max(0.75rem,env(safe-area-inset-right))] lg:items-center lg:pt-4 lg:pb-4 lg:pl-4 lg:pr-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="start-live-modal-title"
          >
            <div className="studio-glass flex max-h-full min-h-0 w-full max-w-md flex-col overflow-hidden rounded-3xl text-[#0F172A] shadow-2xl sm:rounded-2xl max-lg:landscape:max-w-xl max-lg:landscape:rounded-2xl">
              {/* Sticky Modal Header */}
              <div className="shrink-0 flex items-start justify-between gap-3 border-b border-[#E2E8F0] px-4 py-3 sm:px-5 sm:py-3.5 max-lg:landscape:px-4 max-lg:landscape:py-2">
                <div className="min-w-0">
                  <h2
                    id="start-live-modal-title"
                    className="font-display text-lg font-bold leading-tight text-[#0A162E] max-lg:landscape:text-base"
                  >
                    Confirm Live Broadcast
                  </h2>
                  <p className="mt-0.5 text-xs leading-snug text-[#64748B] max-lg:landscape:text-[11px]">
                    Real broadcasts will be created on selected connected platforms
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isStarting}
                  onClick={() => setConfirmOpen(false)}
                  aria-label="Cancel broadcast start"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#64748B] hover:bg-slate-100 hover:text-[#0A162E] disabled:opacity-50 cursor-pointer max-lg:landscape:h-8 max-lg:landscape:w-8"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Scrollable Confirmation Details */}
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 sm:px-5 sm:py-3.5 max-lg:landscape:px-4 max-lg:landscape:py-2">
                <div className="space-y-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-[#475569] sm:p-4 max-lg:landscape:grid max-lg:landscape:grid-cols-2 max-lg:landscape:gap-x-4 max-lg:landscape:gap-y-2 max-lg:landscape:space-y-0 max-lg:landscape:p-3">
                  <p className="break-words">
                    <span className="font-semibold text-[#0A162E]">Title:</span>{' '}
                    {config.title}
                  </p>
                  <p className="break-words">
                    <span className="font-semibold text-[#0A162E]">Stream Setup:</span>{' '}
                    {config.aspectRatio === '9:16' ? '9:16 Portrait' : '16:9 Landscape'} ·{' '}
                    {config.resolution} · {config.quality} ·{' '}
                    {config.micEnabled ? 'Mic ON' : 'Mic OFF'} ·{' '}
                    {config.cameraEnabled ? 'Camera ON' : 'Camera OFF'}
                  </p>
                  {config.liveThumbnail && (
                    <div className="flex items-center gap-2.5 pt-1 max-lg:landscape:pt-0.5">
                      <img
                        src={config.liveThumbnail.previewObjectUrl}
                        alt="Live broadcast thumbnail preview"
                        className="h-10 w-16 rounded-md object-cover bg-slate-200 shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="font-semibold text-[#0A162E]">Live Thumbnail Ready</p>
                        <p className="truncate text-[11px] text-[#64748B]">
                          {config.liveThumbnail.reference.fileName}
                        </p>
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-1 max-lg:landscape:pt-0.5">
                    <span className="font-semibold text-[#0A162E]">Targets:</span>
                    {PLATFORM_IDS.filter(
                      (id) =>
                        config.selectedPlatforms[id] &&
                        platforms[id].status === 'connected' &&
                        !(id === 'instagram' && isInstagramLiveBlocked)
                    ).map((id) => (
                      <span
                        key={id}
                        className="inline-flex items-center gap-1 font-medium text-emerald-700"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        {platforms[id].name}
                      </span>
                    ))}
                  </div>
                </div>

                {startError && (
                  <div
                    role="alert"
                    className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 max-lg:landscape:mt-2"
                  >
                    {startError}
                  </div>
                )}
              </div>

              {/* Sticky Action Footer — always visible above bottom nav and safe area */}
              <div className="shrink-0 flex items-center gap-2.5 border-t border-[#E2E8F0] bg-white px-4 py-3 sm:gap-3 sm:px-5 sm:py-3.5 max-lg:landscape:px-4 max-lg:landscape:py-2">
                <button
                  type="button"
                  disabled={isStarting}
                  onClick={() => setConfirmOpen(false)}
                  className="h-11 min-w-0 flex-1 rounded-xl border border-[#CBD5E1] bg-white px-3 text-[13px] font-semibold text-[#0A162E] hover:bg-slate-50 disabled:opacity-60 cursor-pointer whitespace-nowrap sm:text-sm max-lg:landscape:h-10"
                >
                  Review Setup
                </button>
                <button
                  type="button"
                  disabled={isStarting}
                  onClick={() => void handleConfirmGoLive()}
                  className="inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#E53935] to-[#FF4B47] px-3 text-[13px] font-bold text-white shadow-md hover:brightness-110 disabled:opacity-60 cursor-pointer whitespace-nowrap sm:px-4 sm:text-sm max-lg:landscape:h-10"
                >
                  <Radio className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {isStarting ? 'Starting Live...' : 'Start Live'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
