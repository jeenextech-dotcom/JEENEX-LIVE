import {FormEvent, useEffect, useMemo, useRef, useState} from 'react';
import {
  Camera,
  CameraOff,
  Check,
  ExternalLink,
  Eye,
  Layers,
  MessageSquare,
  Mic,
  MicOff,
  Radio,
  RefreshCw,
  Send,
  Square,
  SwitchCamera,
  Wifi,
  X,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {isCameraInPortraitOrientation} from '../services/dualFormatRecorder';
import type {
  LiveDestinationPublicState,
  LiveSessionPublicSummary,
} from '../services/liveStreamingApiService';
import {
  LiveCaptionLanguage,
  LiveCaptionStylePreset,
  LiveCaptionTextSize,
  LiveChatComment,
  LiveChatPlatformAvailability,
  LivePlatformStatus,
  PlatformAccount,
  PlatformId,
  StudioConfig,
} from '../types/app';

export type WebSocketIngestState = 'connecting' | 'streaming' | 'error' | 'closed';

interface ActiveBroadcastScreenProps {
  config: StudioConfig;
  platforms: Record<PlatformId, PlatformAccount>;
  mediaStream: MediaStream | null;
  liveSession: LiveSessionPublicSummary | null;
  wsState: WebSocketIngestState;
  wsChunksSent: number;
  wsErrorMessage: string | null;
  isFlippingCamera: boolean;
  overlayEnabled: boolean;
  overlayText: string;
  captionEnabled: boolean;
  captionLanguage: LiveCaptionLanguage;
  captionTextSize: LiveCaptionTextSize;
  captionStyle: LiveCaptionStylePreset;
  captionText: string;
  captionStatus: 'idle' | 'listening' | 'transcribing' | 'error';
  captionError: string | null;
  liveComments: LiveChatComment[];
  chatAvailability: Record<PlatformId, LiveChatPlatformAvailability> | null;
  isRefreshingComments: boolean;
  dualRecordingActive?: boolean;
  dualRecordingLabel?: string | null;
  dualRecordingError?: string | null;
  onFlipCamera: () => void;
  onToggleCamera: () => void;
  onToggleMic: () => void;
  onToggleOverlay: () => void;
  onChangeOverlayText: (text: string) => void;
  onToggleCaption: () => void;
  onChangeCaptionLanguage: (lang: LiveCaptionLanguage) => void;
  onChangeCaptionTextSize: (size: LiveCaptionTextSize) => void;
  onChangeCaptionStyle: (style: LiveCaptionStylePreset) => void;
  onRefreshComments: () => void;
  onSendComment: (params: {
    message: string;
    platforms: PlatformId[];
  }) => Promise<{error?: string}>;
  onStopConfirmed: (durationSeconds: number) => Promise<void>;
}

const PLATFORM_IDS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

function formatDuration(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

function formatCommentTime(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
}

function mapDestinationToUiStatus(
  dest: LiveDestinationPublicState | undefined,
  account: PlatformAccount
): LivePlatformStatus {
  if (!dest || !dest.selected) {
    return account.status === 'connected' ? 'Connected' : 'Disconnected';
  }
  switch (dest.status) {
    case 'live':
      return 'Live';
    case 'connecting':
      return 'Connecting';
    case 'preparing':
      return 'Preparing';
    case 'reconnecting':
      return 'Reconnecting';
    case 'ended':
      return 'Ended';
    case 'not_available':
      return 'Not Available';
    case 'failed':
      return 'Failed';
    default:
      return 'Disconnected';
  }
}

export function ActiveBroadcastScreen({
  config,
  platforms,
  mediaStream,
  liveSession,
  wsState,
  wsChunksSent,
  wsErrorMessage,
  isFlippingCamera,
  overlayEnabled,
  overlayText,
  captionEnabled,
  captionLanguage,
  captionTextSize,
  captionStyle,
  captionText,
  captionStatus,
  captionError,
  liveComments,
  chatAvailability,
  isRefreshingComments,
  dualRecordingActive = false,
  dualRecordingLabel = null,
  dualRecordingError = null,
  onFlipCamera,
  onToggleCamera,
  onToggleMic,
  onToggleOverlay,
  onChangeOverlayText,
  onToggleCaption,
  onChangeCaptionLanguage,
  onChangeCaptionTextSize,
  onChangeCaptionStyle,
  onRefreshComments,
  onSendComment,
  onStopConfirmed,
}: ActiveBroadcastScreenProps) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [stopConfirmOpen, setStopConfirmOpen] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(true);
  const [chatFilter, setChatFilter] = useState<'all' | PlatformId>('all');
  const [replyText, setReplyText] = useState('');
  const [replyTarget, setReplyTarget] = useState<'youtube' | 'facebook' | 'both'>('both');
  const [isSendingReply, setIsSendingReply] = useState(false);
  const [replyFeedback, setReplyFeedback] = useState<string | null>(null);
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
  const chatFeedRef = useRef<HTMLDivElement | null>(null);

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
  }, [mediaStream, config.cameraEnabled, config.cameraFacing]);

  useEffect(() => {
    if (!dualRecordingActive || typeof window === 'undefined') return;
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
  }, [dualRecordingActive]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setElapsedSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const el = chatFeedRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [liveComments.length, chatFilter]);

  const totalViewers = liveSession?.totalConcurrentViewers ?? 0;
  const activeDestinations = PLATFORM_IDS.filter(
    (id) =>
      Boolean(liveSession?.destinations[id]?.selected) &&
      liveSession?.destinations[id]?.status !== 'failed' &&
      liveSession?.destinations[id]?.status !== 'not_available'
  );
  const liveCount = activeDestinations.length;
  const anyPlatformLive = PLATFORM_IDS.some(
    (id) => liveSession?.destinations[id]?.status === 'live'
  );

  const commentCounts = useMemo(() => {
    const counts: Record<'all' | PlatformId, number> = {
      all: liveComments.length,
      youtube: 0,
      facebook: 0,
      instagram: 0,
    };
    for (const c of liveComments) {
      counts[c.platform] += 1;
    }
    return counts;
  }, [liveComments]);

  const filteredComments = useMemo(() => {
    if (chatFilter === 'all') return liveComments;
    return liveComments.filter((c) => c.platform === chatFilter);
  }, [liveComments, chatFilter]);

  const canReplyYouTube = Boolean(chatAvailability?.youtube?.canReply);
  const canReplyFacebook = Boolean(chatAvailability?.facebook?.canReply);
  const canReplyAny = canReplyYouTube || canReplyFacebook;

  const captionSizeClass =
    captionTextSize === 'lg'
      ? 'text-base sm:text-xl leading-snug'
      : captionTextSize === 'sm'
        ? 'text-xs sm:text-sm leading-snug'
        : 'text-sm sm:text-base leading-snug';

  const captionContainerStyle =
    captionStyle === 'orange'
      ? 'border-[#FF6A00] bg-gradient-to-r from-[#6B2500]/95 via-[#B84C00]/95 to-[#6B2500]/95 text-white shadow-[0_6px_28px_rgba(255,106,0,0.45)]'
      : captionStyle === 'glass'
        ? 'border-[#FF6A00]/80 bg-[#071330]/90 backdrop-blur-md text-white shadow-[0_6px_24px_rgba(4,11,29,0.75)]'
        : 'border-white/50 bg-black/90 text-white shadow-xl';

  const getStatusStyle = (status: LivePlatformStatus) => {
    switch (status) {
      case 'Live':
        return 'text-[#E53935] font-bold';
      case 'Connecting':
      case 'Preparing':
      case 'Connected':
        return 'text-[#0A162E] font-semibold';
      case 'Reconnecting':
        return 'text-[#FF6A00] font-semibold';
      case 'Failed':
        return 'text-rose-700 font-semibold';
      case 'Not Available':
        return 'text-amber-700 font-medium';
      case 'Ended':
      case 'Disconnected':
      default:
        return 'text-[#64748B] font-medium';
    }
  };

  const handleConfirmStop = async () => {
    if (isStopping) return;
    setIsStopping(true);
    setStopError(null);
    try {
      await onStopConfirmed(elapsedSeconds);
      setStopConfirmOpen(false);
    } catch (error) {
      setStopError(
        error instanceof Error ? error.message : 'Unable to stop live broadcast cleanly.'
      );
    } finally {
      setIsStopping(false);
    }
  };

  const handleSendReply = async (e: FormEvent) => {
    e.preventDefault();
    const clean = replyText.trim();
    if (!clean || isSendingReply) return;

    const targetPlatforms: PlatformId[] = [];
    if (replyTarget === 'youtube' && canReplyYouTube) targetPlatforms.push('youtube');
    if (replyTarget === 'facebook' && canReplyFacebook) targetPlatforms.push('facebook');
    if (replyTarget === 'both') {
      if (canReplyYouTube) targetPlatforms.push('youtube');
      if (canReplyFacebook) targetPlatforms.push('facebook');
    }

    if (targetPlatforms.length === 0) {
      setReplyFeedback('No active chat reply channel (YouTube / Facebook Page) is ready yet.');
      return;
    }

    setIsSendingReply(true);
    setReplyFeedback(null);
    try {
      const outcome = await onSendComment({
        message: clean,
        platforms: targetPlatforms,
      });
      if (outcome.error) {
        setReplyFeedback(outcome.error);
      } else {
        setReplyText('');
      }
    } finally {
      setIsSendingReply(false);
    }
  };

  const isPortrait = (liveSession?.aspectRatio || config.aspectRatio) === '9:16';
  const showPortraitDualWarning =
    dualRecordingActive &&
    isCameraInPortraitOrientation({
      videoWidth: videoDims.width,
      videoHeight: videoDims.height,
      viewportWidth: viewportDims.width,
      viewportHeight: viewportDims.height,
      screenOrientationType: viewportDims.orientationType,
      screenOrientationAngle: viewportDims.orientationAngle,
    });

  return (
    <div className="space-y-4">
      {(wsErrorMessage ||
        liveSession?.relay.lastError ||
        captionError ||
        dualRecordingError ||
        showPortraitDualWarning) && (
        <div className="space-y-2">
          {wsErrorMessage && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700"
            >
              {wsErrorMessage}
            </div>
          )}
          {liveSession?.relay.lastError && (
            <div
              role="alert"
              className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-800"
            >
              Relay warning: {liveSession.relay.lastError}
            </div>
          )}
          {captionError && (
            <div
              role="alert"
              className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-800"
            >
              Auto Caption notice: {captionError}
            </div>
          )}
          {dualRecordingError && (
            <div
              role="alert"
              className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-900"
            >
              Dual Format Recording (16:9): {dualRecordingError}
            </div>
          )}
          {showPortraitDualWarning && (
            <div
              role="alert"
              className="rounded-xl border border-rose-300 bg-[#B71C1C] px-4 py-2.5 text-xs font-bold text-white"
            >
              Please set your camera to Landscape.
            </div>
          )}
        </div>
      )}

      {/* Main Broadcast Stage: Video Monitor + Unified Real Live Chat */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className={chatOpen ? 'lg:col-span-8' : 'lg:col-span-12'}>
          <div className="relative overflow-hidden rounded-2xl border border-[#FF6A00]/45 bg-[#040B1D] shadow-[0_14px_45px_rgba(2,6,23,0.75)]">
            {/* Top Broadcast HUD Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#06112B]/95 px-3 py-2 sm:px-4">
              <div className="flex items-center gap-2 sm:gap-3">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-extrabold tracking-wide ${
                    anyPlatformLive
                      ? 'bg-[#E53935] text-white shadow-[0_0_16px_rgba(229,57,53,0.65)]'
                      : wsState === 'error'
                        ? 'bg-rose-800 text-white'
                        : 'bg-[#FF6A00] text-white'
                  }`}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                  {anyPlatformLive
                    ? 'LIVE'
                    : wsState === 'streaming'
                      ? 'LIVE RELAY'
                      : wsState === 'connecting'
                        ? 'CONNECTING'
                        : 'INGEST'}
                </span>
                <span className="rounded-lg bg-black/50 px-2.5 py-1 font-mono text-xs sm:text-sm font-bold tabular-nums text-white border border-white/10">
                  {formatDuration(elapsedSeconds)}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-black/50 px-2.5 py-1 text-xs font-semibold tabular-nums text-slate-100 border border-white/10">
                  <Eye className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                  {totalViewers.toLocaleString()}
                </span>
                {dualRecordingActive && (
                  <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-500/20 px-2 py-1 text-[11px] font-extrabold text-amber-200 tabular-nums">
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-400 animate-pulse" />
                    {dualRecordingLabel || 'REC 16:9'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600/90 px-2.5 py-1 text-[11px] font-bold text-white shadow">
                  <Wifi className="h-3 w-3" aria-hidden="true" />
                  Live on {liveCount} {liveCount === 1 ? 'Platform' : 'Platforms'}
                </span>
                <div className="flex items-center gap-1.5">
                  {PLATFORM_IDS.map((pid) => {
                    const dest = liveSession?.destinations[pid];
                    const isSelected = Boolean(dest?.selected);
                    const isLiveOk =
                      isSelected &&
                      dest?.status !== 'failed' &&
                      dest?.status !== 'not_available';
                    return (
                      <div key={pid} className="relative">
                        <div className={!isSelected ? 'opacity-35 grayscale' : ''}>
                          <PlatformIcon platform={pid} size="sm" />
                        </div>
                        {isLiveOk && (
                          <span
                            title={`${platforms[pid].name} active`}
                            className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-emerald-500 text-white ring-1 ring-[#040B1D]"
                          >
                            <Check className="h-2.5 w-2.5" strokeWidth={3} />
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Live Video Monitor + Overlay + Bottom Auto Caption */}
            <div className="relative flex w-full items-center justify-center bg-[#040B1D]">
              <div
                className={`relative overflow-hidden bg-[#040B1D] ${
                  isPortrait
                    ? 'aspect-[9/16] h-[min(68dvh,533px)] sm:h-[min(68dvh,604px)] max-w-full'
                    : 'aspect-video w-full'
                }`}
              >
                {config.cameraEnabled && mediaStream ? (
                  <video
                    ref={videoRef}
                    autoPlay
                    muted
                    playsInline
                    className={`h-full w-full object-cover ${
                      config.cameraFacing === 'front' ? '-scale-x-100' : ''
                    }`}
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#040B1D] to-[#0C1E44] text-white">
                    <CameraOff
                      className="mb-2 h-10 w-10 text-slate-400"
                      aria-hidden="true"
                    />
                    <p className="text-sm font-bold">Camera Off</p>
                    <p className="mt-1 text-xs text-slate-300">
                      Broadcast stream & mic continue uninterrupted
                    </p>
                  </div>
                )}

                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/20" />

                {/* Optional On-Stream Text/Logo Overlay */}
                {overlayEnabled && overlayText.trim() && (
                  <div className="pointer-events-none absolute left-3 top-3 max-w-[85%] rounded-xl border border-[#FF6A00]/80 bg-[#071330]/88 px-3 py-1.5 text-xs font-bold text-white shadow-lg backdrop-blur-sm">
                    {overlayText.trim()}
                  </div>
                )}

                {/* Bottom Live Auto Caption Overlay */}
                {captionEnabled && (
                  <div
                    role="region"
                    aria-label="Live Auto Caption Overlay"
                    className="pointer-events-none absolute bottom-3 left-3 right-3 z-10"
                  >
                    <div
                      className={`flex items-center gap-3 rounded-xl border px-3 py-2 sm:px-4 sm:py-2.5 transition-all ${captionContainerStyle}`}
                    >
                      <div className="flex shrink-0 items-center gap-2 border-r border-white/25 pr-3">
                        <span
                          className={`inline-flex items-center justify-center rounded-md px-1.5 py-0.5 text-[11px] font-black ${
                            captionStyle === 'classic'
                              ? 'bg-white text-black'
                              : 'bg-[#FF3B30] text-white'
                          }`}
                        >
                          CC
                        </span>
                        <div className="leading-tight text-left">
                          <p className="text-[11px] font-extrabold uppercase tracking-wider text-white">
                            LIVE
                          </p>
                          <p className="text-[10px] font-semibold text-white/85 whitespace-nowrap">
                            Auto Caption
                          </p>
                        </div>
                      </div>

                      <p
                        className={`flex-1 text-center font-bold tracking-tight ${captionSizeClass}`}
                      >
                        {captionText.trim()
                          ? captionText
                          : !config.micEnabled
                            ? captionLanguage === 'hi'
                              ? 'माइक म्यूट है — कैप्शन के लिए माइक अनम्यूट करें'
                              : 'Mic muted — unmute mic for live captions'
                            : captionLanguage === 'hi'
                              ? 'स्पष्ट आवाज़ सुन रहा है...'
                              : 'Listening for clear speech...'}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Overlay Quick Text Editor when Overlay is Enabled */}
          {overlayEnabled && (
            <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-[#CBD5E1] bg-white px-3 py-2 shadow-sm">
              <span className="text-xs font-bold text-[#0A162E]">Overlay Banner:</span>
              <input
                type="text"
                maxLength={48}
                value={overlayText}
                onChange={(e) => onChangeOverlayText(e.target.value)}
                placeholder="Enter broadcast lower-third label..."
                className="studio-input h-8 flex-1 min-w-[180px] rounded-lg px-2.5 text-xs"
              />
            </div>
          )}

          {/* 7-Button Broadcast Control Strip */}
          <div className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-7">
            <button
              type="button"
              disabled={isFlippingCamera}
              onClick={onFlipCamera}
              aria-label="Flip Camera"
              className="flex flex-col items-center justify-center gap-1 rounded-xl border border-[#E2E8F0] bg-white px-2 py-2.5 text-center text-[#0A162E] shadow-sm transition hover:border-[#0A162E]/40 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
            >
              <SwitchCamera
                className={`h-5 w-5 ${isFlippingCamera ? 'animate-spin text-[#FF6A00]' : 'text-[#0A162E]'}`}
                aria-hidden="true"
              />
              <span className="text-[11px] font-bold leading-tight">Flip Camera</span>
              <span className="text-[9px] text-[#64748B]">
                {config.cameraFacing === 'front' ? 'Front ↔ Back' : 'Back ↔ Front'}
              </span>
            </button>

            <button
              type="button"
              onClick={onToggleCamera}
              aria-pressed={config.cameraEnabled}
              className={`flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center shadow-sm transition cursor-pointer ${
                config.cameraEnabled
                  ? 'border-[#FF6A00] bg-orange-50 text-[#0A162E]'
                  : 'border-rose-300 bg-rose-50 text-rose-700'
              }`}
            >
              {config.cameraEnabled ? (
                <Camera className="h-5 w-5 text-[#FF6A00]" aria-hidden="true" />
              ) : (
                <CameraOff className="h-5 w-5 text-rose-600" aria-hidden="true" />
              )}
              <span className="text-[11px] font-bold leading-tight">Camera</span>
              <span className="text-[9px] text-[#64748B]">
                {config.cameraEnabled ? 'On' : 'Off'}
              </span>
            </button>

            <button
              type="button"
              onClick={onToggleMic}
              aria-pressed={config.micEnabled}
              className={`flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center shadow-sm transition cursor-pointer ${
                config.micEnabled
                  ? 'border-[#E2E8F0] bg-white text-[#0A162E] hover:border-[#0A162E]/40 hover:bg-slate-50'
                  : 'border-rose-300 bg-rose-50 text-rose-700'
              }`}
            >
              {config.micEnabled ? (
                <Mic className="h-5 w-5 text-[#0A162E]" aria-hidden="true" />
              ) : (
                <MicOff className="h-5 w-5 text-rose-600" aria-hidden="true" />
              )}
              <span className="text-[11px] font-bold leading-tight">Mic</span>
              <span className="text-[9px] text-[#64748B]">
                {config.micEnabled ? 'Live' : 'Muted'}
              </span>
            </button>

            <button
              type="button"
              onClick={onToggleCaption}
              aria-pressed={captionEnabled}
              className={`relative flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center shadow-sm transition cursor-pointer ${
                captionEnabled
                  ? 'border-[#FF6A00] bg-[#FF6A00] text-white shadow-md'
                  : 'border-[#E2E8F0] bg-white text-[#0A162E] hover:border-[#0A162E]/40 hover:bg-slate-50'
              }`}
            >
              {captionEnabled && (
                <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-emerald-300 ring-2 ring-[#FF6A00]" />
              )}
              <span
                className={`inline-flex h-5 items-center rounded px-1.5 text-[11px] font-black ${
                  captionEnabled ? 'bg-white text-[#FF6A00]' : 'bg-[#0A162E] text-white'
                }`}
              >
                CC
              </span>
              <span className="text-[11px] font-bold leading-tight">Auto Caption</span>
              <span className={`text-[9px] ${captionEnabled ? 'text-orange-100' : 'text-[#64748B]'}`}>
                {captionEnabled
                  ? captionStatus === 'transcribing'
                    ? 'Active'
                    : 'On'
                  : 'Off'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setChatOpen((prev) => !prev)}
              aria-pressed={chatOpen}
              className={`relative flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center shadow-sm transition cursor-pointer ${
                chatOpen
                  ? 'border-[#0A162E] bg-[#0A162E] text-white'
                  : 'border-[#E2E8F0] bg-white text-[#0A162E] hover:border-[#0A162E]/40 hover:bg-slate-50'
              }`}
            >
              <MessageSquare className={`h-5 w-5 ${chatOpen ? 'text-[#FF8A00]' : 'text-[#0A162E]'}`} aria-hidden="true" />
              <span className="text-[11px] font-bold leading-tight">Chat</span>
              <span className={`text-[9px] tabular-nums ${chatOpen ? 'text-slate-300' : 'text-[#64748B]'}`}>
                ({liveComments.length})
              </span>
            </button>

            <button
              type="button"
              onClick={onToggleOverlay}
              aria-pressed={overlayEnabled}
              className={`flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center shadow-sm transition cursor-pointer ${
                overlayEnabled
                  ? 'border-[#FF6A00] bg-orange-50 text-[#0A162E]'
                  : 'border-[#E2E8F0] bg-white text-[#0A162E] hover:border-[#0A162E]/40 hover:bg-slate-50'
              }`}
            >
              <Layers className={`h-5 w-5 ${overlayEnabled ? 'text-[#FF6A00]' : 'text-[#0A162E]'}`} aria-hidden="true" />
              <span className="text-[11px] font-bold leading-tight">Overlay</span>
              <span className="text-[9px] text-[#64748B]">Text / Logo</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setStopError(null);
                setStopConfirmOpen(true);
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-xl border border-[#E53935] bg-[#E53935] px-2 py-2.5 text-center text-white shadow-sm transition hover:brightness-110 cursor-pointer"
            >
              <Square
                className="h-5 w-5 fill-white text-white"
                aria-hidden="true"
              />
              <span className="text-[11px] font-bold leading-tight">End Live</span>
              <span className="text-[9px] text-rose-100">Stop Stream</span>
            </button>
          </div>
        </div>

        {/* Right / Expandable Unified Real Live Chat Panel */}
        {chatOpen && (
          <div className="lg:col-span-4 flex flex-col rounded-2xl border border-[#E2E8F0] bg-white shadow-sm overflow-hidden max-h-[520px]">
            <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-[#0A162E] px-4 py-3 text-white">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-[#FF8A00]" aria-hidden="true" />
                <h2 className="font-display text-sm font-bold text-white">
                  Live Chat (Comments)
                </h2>
              </div>
              <button
                type="button"
                onClick={onRefreshComments}
                disabled={isRefreshingComments}
                aria-label="Refresh Live Comments"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/15 bg-white/10 text-slate-200 hover:bg-white/20 hover:text-white disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isRefreshingComments ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
            </div>

            {/* Platform Filter Pills */}
            <div className="flex flex-wrap items-center gap-1.5 border-b border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2">
              <button
                type="button"
                onClick={() => setChatFilter('all')}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition cursor-pointer ${
                  chatFilter === 'all'
                    ? 'bg-[#FF6A00] text-white'
                    : 'border border-[#CBD5E1] bg-white text-[#475569] hover:bg-slate-50'
                }`}
              >
                All ({commentCounts.all})
              </button>
              {PLATFORM_IDS.map((pid) => (
                <button
                  key={pid}
                  type="button"
                  onClick={() => setChatFilter(pid)}
                  className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold transition cursor-pointer ${
                    chatFilter === pid
                      ? 'bg-[#FF6A00] text-white'
                      : 'border border-[#CBD5E1] bg-white text-[#475569] hover:bg-slate-50'
                  }`}
                >
                  <span className="inline-flex scale-90">
                    <PlatformIcon platform={pid} size="sm" />
                  </span>
                  <span className="tabular-nums">({commentCounts[pid]})</span>
                </button>
              ))}
            </div>

            {/* Honest API Availability Notes */}
            {chatAvailability && (
              <div className="space-y-1 border-b border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-[11px]">
                {chatFilter !== 'all' && !chatAvailability[chatFilter].available && (
                  <p className="text-amber-700">
                    {chatAvailability[chatFilter].reason ||
                      `${platforms[chatFilter].name} live chat is unavailable.`}
                  </p>
                )}
                {chatFilter === 'all' &&
                  liveSession?.destinations.instagram.selected &&
                  !chatAvailability.instagram.available && (
                    <p className="text-[#64748B]">
                      Instagram: {chatAvailability.instagram.reason}
                    </p>
                  )}
              </div>
            )}

            {/* Real Comments Feed */}
            <div
              ref={chatFeedRef}
              className="flex-1 space-y-2.5 overflow-y-auto bg-white px-3 py-3 min-h-[220px]"
            >
              {filteredComments.length === 0 ? (
                <div className="flex h-full min-h-[180px] flex-col items-center justify-center text-center px-3">
                  <MessageSquare
                    className="mb-2 h-7 w-7 text-[#94A3B8]"
                    aria-hidden="true"
                  />
                  <p className="text-xs font-semibold text-[#0A162E]">
                    No live comments received yet
                  </p>
                  <p className="mt-1 text-[11px] text-[#64748B]">
                    Viewer comments from YouTube & Facebook Page appear here automatically.
                  </p>
                </div>
              ) : (
                filteredComments.map((comment) => (
                  <div
                    key={comment.id}
                    className="flex items-start gap-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2"
                  >
                    <div className="mt-0.5 shrink-0">
                      <PlatformIcon platform={comment.platform} size="sm" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-bold text-[#0A162E]">
                          {comment.authorName}
                          {comment.isHost && (
                            <span className="ml-1.5 rounded bg-[#FF6A00]/15 px-1.5 py-0.5 text-[9px] font-extrabold text-[#C44500]">
                              HOST
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 text-[10px] text-[#64748B]">
                          {formatCommentTime(comment.createdAt)}
                        </span>
                      </div>
                      <p className="mt-0.5 break-words text-xs text-[#334155] leading-relaxed">
                        {comment.message}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Host Reply Box */}
            <form
              onSubmit={(e) => void handleSendReply(e)}
              className="border-t border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2"
            >
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-[#64748B]">Reply to:</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setReplyTarget('both')}
                    className={`rounded-md px-2 py-0.5 font-bold cursor-pointer ${
                      replyTarget === 'both'
                        ? 'bg-[#FF6A00] text-white'
                        : 'border border-[#CBD5E1] bg-white text-[#475569]'
                    }`}
                  >
                    YT + FB
                  </button>
                  <button
                    type="button"
                    disabled={!canReplyYouTube}
                    onClick={() => setReplyTarget('youtube')}
                    className={`rounded-md px-2 py-0.5 font-bold cursor-pointer disabled:opacity-40 ${
                      replyTarget === 'youtube'
                        ? 'bg-red-600 text-white'
                        : 'border border-[#CBD5E1] bg-white text-[#475569]'
                    }`}
                  >
                    YT
                  </button>
                  <button
                    type="button"
                    disabled={!canReplyFacebook}
                    onClick={() => setReplyTarget('facebook')}
                    className={`rounded-md px-2 py-0.5 font-bold cursor-pointer disabled:opacity-40 ${
                      replyTarget === 'facebook'
                        ? 'bg-blue-600 text-white'
                        : 'border border-[#CBD5E1] bg-white text-[#475569]'
                    }`}
                  >
                    FB
                  </button>
                </div>
              </div>

              {replyFeedback && (
                <p className="text-[11px] font-medium text-amber-700">{replyFeedback}</p>
              )}

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  maxLength={500}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  disabled={!canReplyAny || isSendingReply}
                  placeholder={
                    canReplyAny
                      ? 'Comment...'
                      : 'Waiting for active YT / FB Live Chat...'
                  }
                  className="studio-input h-9 flex-1 rounded-xl px-3 text-xs disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={!canReplyAny || isSendingReply || !replyText.trim()}
                  aria-label="Send Live Comment"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FF6A00] text-white shadow disabled:opacity-40 cursor-pointer"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      {/* Bottom Live Auto Caption Settings Bar */}
      <div className="rounded-2xl border border-[#FF6A00] bg-white px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          {/* CC Toggle */}
          <div className="flex items-center gap-3">
            <span className="inline-flex h-8 items-center rounded-lg bg-[#FF6A00] px-2 text-xs font-black text-white">
              CC
            </span>
            <div>
              <p className="text-xs font-bold text-[#0A162E] leading-tight">Auto Caption</p>
              <p className="text-[10px] text-[#64748B]">
                Strict AI voice filter (ignores background noise)
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={captionEnabled}
              onClick={onToggleCaption}
              className={`relative inline-flex h-7 w-14 items-center rounded-full border transition cursor-pointer ${
                captionEnabled
                  ? 'border-emerald-600 bg-emerald-600'
                  : 'border-slate-300 bg-slate-300'
              }`}
            >
              <span
                className={`px-1.5 text-[10px] font-extrabold ${
                  captionEnabled ? 'ml-1.5 text-white' : 'ml-auto mr-1.5 text-[#0A162E]'
                }`}
              >
                {captionEnabled ? 'ON' : 'OFF'}
              </span>
              <span
                className={`absolute h-5 w-5 rounded-full bg-white shadow transition-transform ${
                  captionEnabled ? 'translate-x-8' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Language Switch */}
          <div className="space-y-1">
            <p className="text-[10px] font-semibold text-[#64748B]">Language</p>
            <div className="inline-flex rounded-xl bg-[#0A162E] p-1">
              <button
                type="button"
                onClick={() => onChangeCaptionLanguage('hi')}
                className={`rounded-lg px-3 py-1 text-xs font-bold transition cursor-pointer ${
                  captionLanguage === 'hi'
                    ? 'bg-[#FF6A00] text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                हिंदी
              </button>
              <button
                type="button"
                onClick={() => onChangeCaptionLanguage('en')}
                className={`rounded-lg px-3 py-1 text-xs font-bold transition cursor-pointer ${
                  captionLanguage === 'en'
                    ? 'bg-[#FF6A00] text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                English
              </button>
            </div>
          </div>

          {/* Text Size Switch */}
          <div className="space-y-1">
            <p className="text-[10px] font-semibold text-[#64748B]">Text Size</p>
            <div className="inline-flex rounded-xl bg-[#0A162E] p-1">
              {(
                [
                  {id: 'sm', label: 'A-'},
                  {id: 'md', label: 'A'},
                  {id: 'lg', label: 'A+'},
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onChangeCaptionTextSize(item.id)}
                  className={`rounded-lg px-3 py-1 text-xs font-bold transition cursor-pointer ${
                    captionTextSize === item.id
                      ? 'bg-[#FF6A00] text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Caption Box Style Presets */}
          <div className="space-y-1">
            <p className="text-[10px] font-semibold text-[#64748B]">Style</p>
            <div className="inline-flex gap-1.5">
              <button
                type="button"
                title="Orange Studio Bar"
                onClick={() => onChangeCaptionStyle('orange')}
                className={`rounded-lg border px-3 py-1 text-xs font-extrabold transition cursor-pointer ${
                  captionStyle === 'orange'
                    ? 'border-[#FF6A00] bg-gradient-to-r from-[#8A3400] to-[#C45206] text-white ring-2 ring-[#FF6A00]/40'
                    : 'border-slate-300 bg-[#8A3400]/80 text-white'
                }`}
              >
                Aa
              </button>
              <button
                type="button"
                title="Midnight Glass"
                onClick={() => onChangeCaptionStyle('glass')}
                className={`rounded-lg border px-3 py-1 text-xs font-extrabold transition cursor-pointer ${
                  captionStyle === 'glass'
                    ? 'border-[#FF6A00] bg-[#0A162E] text-white ring-2 ring-[#FF6A00]/40'
                    : 'border-slate-300 bg-[#0A162E]/85 text-slate-200'
                }`}
              >
                Aa
              </button>
              <button
                type="button"
                title="Classic High Contrast"
                onClick={() => onChangeCaptionStyle('classic')}
                className={`rounded-lg border px-3 py-1 text-xs font-extrabold transition cursor-pointer ${
                  captionStyle === 'classic'
                    ? 'border-[#FF6A00] bg-black text-white ring-2 ring-[#FF6A00]/40'
                    : 'border-slate-300 bg-black/85 text-slate-200'
                }`}
              >
                Aa
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Platform Stream Status & Relay Telemetry Summary */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="studio-glass rounded-2xl p-4 lg:col-span-8">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="font-display text-sm font-bold text-[#0A162E]">
              Platform Stream Status
            </h3>
            <span className="text-[11px] font-mono text-[#64748B]">
              {liveSession?.aspectRatio || config.aspectRatio} ·{' '}
              {liveSession?.resolution || config.resolution} ·{' '}
              {liveSession?.relay.chunksReceived ?? wsChunksSent} chunks
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {PLATFORM_IDS.map((id) => {
              const account = platforms[id];
              const dest = liveSession?.destinations[id];
              const status = mapDestinationToUiStatus(dest, account);

              return (
                <div
                  key={id}
                  className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <PlatformIcon platform={id} size="sm" />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-[#0A162E]">
                          {account.name}
                        </p>
                        <p className={`text-[11px] ${getStatusStyle(status)}`}>
                          {status}
                          {status === 'Live' ? ` · ${dest?.concurrentViewers ?? 0}` : ''}
                        </p>
                      </div>
                    </div>

                    {dest?.watchUrl && (
                      <a
                        href={dest.watchUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2 text-[11px] font-semibold text-[#0A162E] hover:bg-slate-50 shrink-0"
                      >
                        Open
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>

                  {dest?.errorMessage && (
                    <p className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] font-medium text-rose-700">
                      {dest.errorMessage}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="studio-glass rounded-2xl p-4 lg:col-span-4">
          <h3 className="font-display text-sm font-bold text-[#0A162E] flex items-center gap-2">
            <Radio className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
            Broadcast Ingest Details
          </h3>
          <dl className="mt-2.5 space-y-1.5 text-xs text-[#475569]">
            <div className="flex justify-between gap-2">
              <dt className="font-semibold text-[#64748B]">Title</dt>
              <dd className="truncate max-w-[190px] font-semibold text-[#0A162E]">
                {liveSession?.title || config.title}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="font-semibold text-[#64748B]">Ingest Transport</dt>
              <dd className="font-mono text-[#0A162E]">
                {wsState === 'streaming' ? 'WebSocket -> RTMPS' : wsState}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="font-semibold text-[#64748B]">Frames Uploaded</dt>
              <dd className="font-mono tabular-nums text-[#0A162E]">
                {liveSession?.relay.chunksReceived ?? wsChunksSent} chunks (
                {Math.round((liveSession?.relay.bytesReceived ?? 0) / 1024)} KB)
              </dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Stop Live Confirmation Modal */}
      {stopConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#020617]/78 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="stop-live-modal-title"
        >
          <div className="studio-glass w-full max-w-md rounded-t-3xl p-6 text-[#0F172A] shadow-2xl sm:rounded-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="stop-live-modal-title"
                  className="font-display text-lg font-bold text-[#0A162E]"
                >
                  End Live Broadcast?
                </h2>
                <p className="mt-1 text-xs text-[#64748B]">
                  Stopping will close the camera stream, end active platform broadcasts, and save session details.
                </p>
              </div>
              <button
                type="button"
                disabled={isStopping}
                onClick={() => setStopConfirmOpen(false)}
                aria-label="Cancel ending broadcast"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-[#64748B] hover:bg-slate-100 hover:text-[#0A162E] disabled:opacity-50 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 text-xs text-[#475569] space-y-1">
              <p>
                <span className="font-semibold text-[#0A162E]">Duration:</span>{' '}
                <span className="font-mono tabular-nums text-[#FF6A00]">
                  {formatDuration(elapsedSeconds)}
                </span>
              </p>
              <p>
                <span className="font-semibold text-[#0A162E]">Reported Viewers:</span>{' '}
                {totalViewers} current viewers
              </p>
            </div>

            {stopError && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
              >
                {stopError}
              </div>
            )}

            <div className="mt-5 flex items-center gap-3">
              <button
                type="button"
                disabled={isStopping}
                onClick={() => setStopConfirmOpen(false)}
                className="h-11 flex-1 rounded-xl border border-[#CBD5E1] bg-white text-sm font-semibold text-[#0A162E] hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
              >
                Keep Streaming
              </button>
              <button
                type="button"
                disabled={isStopping}
                onClick={() => void handleConfirmStop()}
                className="h-11 flex-1 rounded-xl bg-gradient-to-r from-[#E53935] to-[#FF4B47] text-sm font-bold text-white hover:brightness-110 disabled:opacity-60 cursor-pointer"
              >
                {isStopping ? 'Stopping...' : 'Stop & Save'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
