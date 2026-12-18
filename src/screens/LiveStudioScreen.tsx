import {ChangeEvent, useEffect, useRef, useState} from 'react';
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
  }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 720,
    orientationType:
      typeof screen !== 'undefined' ? screen.orientation?.type ?? null : null,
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
    const updateViewport = () => {
      setViewportDims({
        width: window.innerWidth,
        height: window.innerHeight,
        orientationType:
          typeof screen !== 'undefined' ? screen.orientation?.type ?? null : null,
      });
    };
    window.addEventListener('resize', updateViewport);
    window.addEventListener('orientationchange', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('orientationchange', updateViewport);
    };
  }, []);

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
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left/Top: Real Camera Preview & Hardware Controls */}
        <div className="space-y-4 lg:col-span-7">
          <div className="studio-glass overflow-hidden rounded-2xl">
            {/* Top Preview Bar */}
            <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3 text-white">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#E53935]/90 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-white">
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
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-semibold text-slate-200 hover:bg-white/10 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                  {config.cameraFacing === 'front' ? 'Front Lens' : 'Rear Lens'}
                </button>
              </div>

              <div className="flex items-center gap-2 font-mono text-xs text-cyan-300 tabular-nums">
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
                        <div className="h-full w-full rounded-xl border-2 border-amber-400/85 relative flex items-center justify-center">
                          {isPortrait && (
                            <div className="h-[92%] w-[34%] min-w-[115px] rounded-xl border-2 border-dashed border-white/90 bg-black/15 flex flex-col items-center justify-center px-2 text-center shadow-inner">
                              <span className="rounded-full bg-[#E53935] px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-white mb-1.5">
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
            <div className="grid grid-cols-2 gap-2.5 border-t border-white/10 bg-[#050D22]/85 p-4 sm:grid-cols-4">
              <button
                type="button"
                onClick={() =>
                  onUpdateConfig({...config, micEnabled: !config.micEnabled})
                }
                className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold transition-colors cursor-pointer ${
                  config.micEnabled
                    ? 'border-cyan-400/30 bg-white/5 text-white hover:bg-white/10'
                    : 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                }`}
              >
                {config.micEnabled ? (
                  <>
                    <Mic className="h-4 w-4 text-cyan-300" aria-hidden="true" />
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
                    ? 'border-cyan-400/30 bg-white/5 text-white hover:bg-white/10'
                    : 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                }`}
              >
                {config.cameraEnabled ? (
                  <>
                    <Camera className="h-4 w-4 text-cyan-300" aria-hidden="true" />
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
                className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-semibold text-white hover:bg-white/10 cursor-pointer"
              >
                <Video className="h-4 w-4 text-cyan-300" aria-hidden="true" />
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
                <p className="text-xs font-bold text-white">Live Aspect Ratio</p>
                <span className="text-[11px] text-slate-400">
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
                          ? 'border-[#FF6A00] bg-gradient-to-r from-[#FF6A00] to-[#FF8533] text-white'
                          : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <p className="mb-2 text-xs font-bold text-white">Video Quality</p>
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
                          ? 'border-cyan-400 bg-gradient-to-r from-[#0D6EFD] to-[#0099FF] text-white'
                          : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white'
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
                ? 'border-amber-400/80 shadow-[0_0_24px_rgba(255,152,0,0.18)]'
                : 'border-white/10'
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-400/35 bg-amber-500/15 text-amber-300">
                  <Video className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-white">
                      Dual Format Recording (16:9)
                    </h3>
                    <span className="text-[11px] font-semibold text-cyan-300">
                      Optional
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-300">
                    Live {config.aspectRatio} के साथ Full 16:9 Video भी रिकॉर्ड करें
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={dualConfig.enabled}
                aria-label="Dual Format Recording (16:9)"
                onClick={() => updateDualConfig({enabled: !dualConfig.enabled})}
                className={`relative inline-flex h-8 w-16 shrink-0 items-center rounded-full border transition-colors cursor-pointer px-1 ${
                  dualConfig.enabled
                    ? 'border-emerald-300/60 bg-emerald-500 justify-end'
                    : 'border-white/20 bg-slate-800 justify-start'
                }`}
              >
                <span
                  className={`px-1 text-[10px] font-extrabold text-white ${
                    dualConfig.enabled ? 'order-1 mr-auto' : 'order-2 ml-auto text-slate-400'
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
              <div className="space-y-3 border-t border-white/10 pt-3">
                {isPortraitOrientationWarning && (
                  <div
                    role="alert"
                    className="flex items-center gap-3 rounded-xl border border-rose-400/60 bg-gradient-to-r from-[#8B1A1A] to-[#B71C1C] px-3.5 py-2.5 text-white shadow-md"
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
                    className="rounded-xl border border-amber-400/50 bg-amber-500/15 px-3 py-2 text-xs text-amber-200"
                  >
                    {dualCapability.reason ||
                      'Simultaneous 16:9 recording is unsupported on this browser; live stream will continue unaffected.'}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 text-xs">
                  <div className="rounded-xl border border-white/10 bg-[#040B1D]/80 px-3 py-2 flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-300">Recording Format</span>
                    <span className="font-bold text-white">16:9 (Landscape)</span>
                  </div>

                  <div className="rounded-xl border border-white/10 bg-[#040B1D]/80 px-3 py-1.5 flex items-center justify-between gap-2">
                    <label
                      htmlFor="dual-rec-quality"
                      className="font-semibold text-slate-300"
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
                      className="bg-transparent font-bold text-cyan-200 focus:outline-none cursor-pointer"
                    >
                      <option value="1080p" className="bg-[#071330]">
                        1080p (FHD)
                      </option>
                      <option value="720p" className="bg-[#071330]">
                        720p (HD)
                      </option>
                    </select>
                  </div>

                  <div className="rounded-xl border border-white/10 bg-[#040B1D]/80 px-3 py-2 flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-300">Frame Rate (FPS)</span>
                    <span className="font-bold text-white tabular-nums">
                      {dualCapability.targetFps} FPS (Min)
                    </span>
                  </div>

                  <div className="rounded-xl border border-white/10 bg-[#040B1D]/80 px-3 py-2 flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-300">Save Location</span>
                    <span className="font-bold text-emerald-300">JEENEX LIVE (App)</span>
                  </div>
                </div>

                <div className="rounded-xl border border-cyan-400/20 bg-[#040B1D]/65 px-3.5 py-2.5 text-[11px] text-slate-200 space-y-1">
                  <p className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                    <span>
                      Live will stream in{' '}
                      {config.aspectRatio === '9:16'
                        ? '9:16 (Portrait)'
                        : '16:9 (Landscape)'}
                      .
                    </span>
                  </p>
                  <p className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                    <span>Full video will record in 16:9 (Landscape).</span>
                  </p>
                  <p className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                    <span>Video will be saved automatically in the app.</span>
                  </p>
                  <p className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-cyan-300 shrink-0" aria-hidden="true" />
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
                <h2 className="font-display text-base font-bold text-white">
                  Go Live On
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Real multi-platform live streaming from your camera via authenticated relay
                </p>
              </div>
              {isGoogleSignedIn && (
                <button
                  type="button"
                  onClick={onRefreshEligibility}
                  disabled={isCheckingEligibility}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-cyan-400/25 bg-white/5 px-2.5 text-[11px] font-semibold text-cyan-200 hover:bg-white/10 disabled:opacity-60 cursor-pointer shrink-0"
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
                className="mt-3 flex items-start gap-2 rounded-xl border border-rose-400/40 bg-rose-500/15 px-3 py-2.5 text-xs text-rose-200"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                <div>
                  <p className="font-bold">Live Relay Not Available on Host</p>
                  <p className="mt-0.5">{eligibility.relay.reason}</p>
                </div>
              </div>
            )}

            <div className="mt-4 divide-y divide-white/10">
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
                    ? 'text-amber-300'
                    : 'text-emerald-300'
                  : 'text-slate-400';

                if (isConnected && platformEligibility) {
                  if (platformEligibility.eligible) {
                    statusLine = `${p.accountHandle} · Live Ready`;
                    statusColorClass = 'text-emerald-300';
                  } else if (id === 'instagram') {
                    statusLine = platformEligibility.message;
                    statusColorClass = 'text-amber-200';
                  } else {
                    statusLine = platformEligibility.message;
                    statusColorClass = 'text-rose-200';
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
                        <p className="text-sm font-semibold text-white">{p.name}</p>
                        <p className={`text-xs font-medium ${statusColorClass}`}>
                          {statusLine}
                        </p>
                        {id === 'instagram' && isIgUnavailable && (
                          <p className="mt-0.5 text-[11px] text-slate-400">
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
                        className="btn-studio-blue h-9 rounded-lg px-3 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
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
              <label htmlFor="live-title" className="block text-xs font-bold text-white">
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
                className="block text-xs font-bold text-white"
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
            <div className="rounded-xl border border-white/10 bg-[#040B1D]/75 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-white">Live Stream Thumbnail</p>
                  <p className="truncate text-[11px] text-slate-400">
                    Applied on YouTube Live &amp; Facebook Live when supported
                  </p>
                </div>
                <label className="btn-studio-blue inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold">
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
                <div className="flex items-center justify-between gap-2.5 rounded-lg bg-[#071330]/90 p-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <img
                      src={config.liveThumbnail.previewObjectUrl}
                      alt="Selected live stream thumbnail preview"
                      className={`rounded-md bg-[#040B1D] object-cover shrink-0 ${
                        isPortrait ? 'h-14 w-9' : 'h-12 w-20'
                      }`}
                    />
                    <div className="min-w-0 text-xs">
                      <p className="truncate font-semibold text-white">
                        {config.liveThumbnail.reference.fileName}
                      </p>
                      <p className="text-[11px] text-slate-400 tabular-nums">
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
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-500/15 hover:text-rose-200 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

              {config.liveThumbnail && config.selectedPlatforms.instagram && !isInstagramLiveBlocked && (
                <p className="text-[11px] text-amber-200">
                  Note: Instagram Live API does not support custom live thumbnail uploads.
                </p>
              )}
            </div>

            {validationError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-400/40 bg-rose-500/15 px-3.5 py-2.5 text-xs font-medium text-rose-200"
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

      {/* Confirmation Modal Before Starting Real Broadcast */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-md sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="start-live-modal-title"
        >
          <div className="studio-glass w-full max-w-md rounded-t-3xl p-6 text-slate-100 shadow-2xl sm:rounded-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="start-live-modal-title"
                  className="font-display text-lg font-bold text-white"
                >
                  Confirm Live Broadcast
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Real broadcasts will be created on selected connected platforms
                </p>
              </div>
              <button
                type="button"
                disabled={isStarting}
                onClick={() => setConfirmOpen(false)}
                aria-label="Cancel broadcast start"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-white/10 hover:text-white disabled:opacity-50 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-2.5 rounded-xl border border-white/10 bg-[#050D22]/80 p-4 text-xs text-slate-300">
              <p>
                <span className="font-semibold text-white">Title:</span>{' '}
                {config.title}
              </p>
              <p>
                <span className="font-semibold text-white">Stream Setup:</span>{' '}
                {config.aspectRatio === '9:16' ? '9:16 Portrait' : '16:9 Landscape'} ·{' '}
                {config.resolution} · {config.quality} ·{' '}
                {config.micEnabled ? 'Mic ON' : 'Mic OFF'} ·{' '}
                {config.cameraEnabled ? 'Camera ON' : 'Camera OFF'}
              </p>
              {config.liveThumbnail && (
                <div className="flex items-center gap-2.5 pt-1">
                  <img
                    src={config.liveThumbnail.previewObjectUrl}
                    alt="Live broadcast thumbnail preview"
                    className="h-10 w-16 rounded-md object-cover bg-[#040B1D] shrink-0"
                  />
                  <div className="min-w-0">
                    <p className="font-semibold text-white">Live Thumbnail Ready</p>
                    <p className="truncate text-[11px] text-slate-400">
                      {config.liveThumbnail.reference.fileName}
                    </p>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="font-semibold text-white">Targets:</span>
                {PLATFORM_IDS.filter(
                  (id) =>
                    config.selectedPlatforms[id] &&
                    platforms[id].status === 'connected' &&
                    !(id === 'instagram' && isInstagramLiveBlocked)
                ).map((id) => (
                  <span key={id} className="inline-flex items-center gap-1 font-medium text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {platforms[id].name}
                  </span>
                ))}
              </div>
            </div>

            {startError && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-rose-400/40 bg-rose-500/15 px-3.5 py-2.5 text-xs font-medium text-rose-200"
              >
                {startError}
              </div>
            )}

            <div className="mt-5 flex items-center gap-3">
              <button
                type="button"
                disabled={isStarting}
                onClick={() => setConfirmOpen(false)}
                className="h-11 flex-1 rounded-xl border border-white/15 bg-white/5 text-sm font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-60 cursor-pointer"
              >
                Review Setup
              </button>
              <button
                type="button"
                disabled={isStarting}
                onClick={() => void handleConfirmGoLive()}
                className="h-11 flex-1 rounded-xl bg-gradient-to-r from-[#E53935] to-[#FF4B47] text-sm font-bold text-white shadow-[0_6px_20px_rgba(229,57,53,0.4)] hover:brightness-110 disabled:opacity-60 cursor-pointer"
              >
                {isStarting ? 'Starting Live...' : 'Confirm & Go Live'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
