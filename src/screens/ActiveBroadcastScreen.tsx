import {useEffect, useRef, useState} from 'react';
import {
  CameraOff,
  ExternalLink,
  Eye,
  Mic,
  MicOff,
  Radio,
  Square,
  X,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import type {
  LiveDestinationPublicState,
  LiveSessionPublicSummary,
} from '../services/liveStreamingApiService';
import {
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
  isMutedLocally: boolean;
  onToggleLocalMute: () => void;
  onStopConfirmed: (durationSeconds: number) => Promise<void>;
}

const PLATFORM_IDS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

function formatDuration(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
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
  isMutedLocally,
  onToggleLocalMute,
  onStopConfirmed,
}: ActiveBroadcastScreenProps) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [stopConfirmOpen, setStopConfirmOpen] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;
    if (videoEl.srcObject !== mediaStream) {
      videoEl.srcObject = mediaStream;
    }
  }, [mediaStream, config.cameraEnabled, isMutedLocally]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setElapsedSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const totalViewers = liveSession?.totalConcurrentViewers ?? 0;
  const anyPlatformLive = PLATFORM_IDS.some(
    (id) => liveSession?.destinations[id]?.status === 'live'
  );

  const getStatusStyle = (status: LivePlatformStatus) => {
    switch (status) {
      case 'Live':
        return 'text-[#FF4B47] font-bold';
      case 'Connecting':
      case 'Preparing':
      case 'Connected':
        return 'text-cyan-300 font-semibold';
      case 'Reconnecting':
        return 'text-[#FF6A00] font-semibold';
      case 'Failed':
        return 'text-rose-300 font-semibold';
      case 'Not Available':
        return 'text-amber-300 font-medium';
      case 'Ended':
      case 'Disconnected':
      default:
        return 'text-slate-400 font-medium';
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

  return (
    <div className="space-y-5">
      {/* Live Status & Timer Header Card */}
      <div className="studio-glass flex flex-wrap items-center justify-between gap-4 rounded-2xl border-[#E53935]/40 px-5 py-4 text-white">
        <div className="flex items-center gap-3">
          <span
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold tracking-wide ${
              anyPlatformLive
                ? 'bg-[#E53935] text-white shadow-[0_0_20px_rgba(229,57,53,0.6)]'
                : wsState === 'error'
                  ? 'bg-rose-800 text-white'
                  : 'bg-[#FF6A00] text-white'
            }`}
          >
            {anyPlatformLive
              ? 'LIVE'
              : wsState === 'streaming'
                ? 'STREAMING TO RELAY'
                : wsState === 'connecting'
                  ? 'CONNECTING'
                  : 'INGEST ISSUE'}
          </span>
          <span className="font-mono text-xl font-bold tabular-nums tracking-tight text-white">
            {formatDuration(elapsedSeconds)}
          </span>
        </div>

        <div className="text-right">
          <p className="text-sm font-semibold text-white truncate max-w-[260px]">
            {liveSession?.title || config.title}
          </p>
          <p className="text-xs text-cyan-300 font-mono tabular-nums">
            RTMPS Relay · {liveSession?.aspectRatio || config.aspectRatio} ·{' '}
            {liveSession?.resolution || config.resolution} · {wsChunksSent} chunks
          </p>
        </div>
      </div>

      {wsErrorMessage && (
        <div
          role="alert"
          className="rounded-xl border border-rose-400/40 bg-rose-500/15 px-4 py-3 text-xs font-medium text-rose-200"
        >
          {wsErrorMessage}
        </div>
      )}

      {liveSession?.relay.lastError && (
        <div
          role="alert"
          className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-3 text-xs font-medium text-amber-200"
        >
          Relay warning: {liveSession.relay.lastError}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Live Local Camera Monitor */}
        <div className="space-y-4 lg:col-span-7">
          <div className="studio-glass overflow-hidden rounded-2xl bg-[#040B1D] flex items-center justify-center">
            <div
              className={`relative bg-[#040B1D] overflow-hidden ${
                (liveSession?.aspectRatio || config.aspectRatio) === '9:16'
                  ? 'aspect-[9/16] w-full max-w-[260px] sm:max-w-[290px]'
                  : 'aspect-video w-full'
              }`}
            >
              {config.cameraEnabled && mediaStream && !isMutedLocally ? (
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
                <div className="flex h-full w-full flex-col items-center justify-center bg-[#060F28] text-white">
                  <CameraOff className="mb-2 h-9 w-9 text-slate-400" aria-hidden="true" />
                  <p className="text-sm font-semibold">
                    {isMutedLocally ? 'Mic & Camera Muted Locally' : 'Camera Off'}
                  </p>
                  <p className="mt-1 text-xs text-slate-300">
                    Stream remains active while muted
                  </p>
                </div>
              )}

              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/25" />

              {/* Real Broadcast Telemetry Overlay */}
              <div className="absolute bottom-3 left-4 right-4 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-white">
                <div className="flex items-center gap-4 tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Eye className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                    {totalViewers} viewers
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-slate-200">
                    <Radio className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                    Relay chunks: {liveSession?.relay.chunksReceived ?? wsChunksSent}
                  </span>
                </div>
                <span className="text-[11px] font-normal text-slate-300">
                  {isMutedLocally ? 'Muted' : config.micEnabled ? 'Mic Live' : 'Mic Off'}
                </span>
              </div>
            </div>
          </div>

          {/* Primary Broadcast Transport Controls */}
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={onToggleLocalMute}
              className="flex h-12 items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 text-sm font-bold text-white hover:bg-white/10 cursor-pointer"
            >
              {isMutedLocally ? (
                <>
                  <Mic className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                  Unmute Feed
                </>
              ) : (
                <>
                  <MicOff className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                  Mute Feed
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setStopError(null);
                setStopConfirmOpen(true);
              }}
              className="flex h-12 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#E53935] to-[#FF4B47] px-4 text-sm font-bold text-white shadow-[0_6px_20px_rgba(229,57,53,0.4)] hover:brightness-110 cursor-pointer"
            >
              <Square className="h-4 w-4" aria-hidden="true" />
              Stop Live
            </button>
          </div>
        </div>

        {/* Real Per-Platform Live Status Cards */}
        <div className="space-y-4 lg:col-span-5">
          <div className="studio-glass rounded-2xl p-5">
            <div className="mb-3">
              <h2 className="font-display text-base font-bold text-white">
                Platform Stream Status
              </h2>
              <p className="text-xs text-slate-400">
                Live status from YouTube, Facebook Page, and Instagram Live APIs
              </p>
            </div>

            <div className="space-y-3">
              {PLATFORM_IDS.map((id) => {
                const account = platforms[id];
                const dest = liveSession?.destinations[id];
                const status = mapDestinationToUiStatus(dest, account);

                return (
                  <div
                    key={id}
                    className="rounded-xl border border-white/10 bg-[#050D22]/80 p-3.5"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <PlatformIcon platform={id} size="md" />
                        <div className="min-w-0">
                          <p className="font-display text-sm font-bold text-white">
                            {account.name}
                          </p>
                          <p className={`text-xs ${getStatusStyle(status)}`}>
                            {status}
                            {status === 'Live'
                              ? ` · ${dest?.concurrentViewers ?? 0} viewers`
                              : ''}
                          </p>
                        </div>
                      </div>

                      {dest?.watchUrl && (
                        <a
                          href={dest.watchUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-9 items-center gap-1 rounded-lg border border-cyan-400/30 bg-cyan-500/10 px-3 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 whitespace-nowrap shrink-0"
                        >
                          Open
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        </a>
                      )}
                    </div>

                    {dest?.errorMessage && (
                      <p className="mt-2 rounded-lg border border-rose-400/30 bg-rose-500/15 px-2.5 py-1.5 text-[11px] font-medium text-rose-200">
                        {dest.errorMessage}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="studio-glass rounded-2xl p-5">
            <h3 className="font-display text-sm font-bold text-white">
              Broadcast Ingest Details
            </h3>
            <dl className="mt-3 space-y-2 text-xs text-slate-300">
              <div className="flex justify-between gap-2">
                <dt className="font-semibold text-slate-400">Session ID</dt>
                <dd className="font-mono truncate max-w-[180px] text-white">
                  {liveSession?.sessionId || '—'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="font-semibold text-slate-400">Ingest Transport</dt>
                <dd className="font-mono text-cyan-300">
                  {wsState === 'streaming'
                    ? 'Active (WebSocket -> FFmpeg RTMPS)'
                    : wsState}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="font-semibold text-slate-400">Frames Uploaded</dt>
                <dd className="font-mono tabular-nums text-white">
                  {liveSession?.relay.chunksReceived ?? wsChunksSent} chunks (
                  {Math.round((liveSession?.relay.bytesReceived ?? 0) / 1024)} KB)
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </div>

      {/* Stop Live Confirmation Modal */}
      {stopConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-md sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="stop-live-modal-title"
        >
          <div className="studio-glass w-full max-w-md rounded-t-3xl p-6 text-slate-100 shadow-2xl sm:rounded-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="stop-live-modal-title"
                  className="font-display text-lg font-bold text-white"
                >
                  End Live Broadcast?
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  Stopping will close the camera stream, end active platform broadcasts, and save session details.
                </p>
              </div>
              <button
                type="button"
                disabled={isStopping}
                onClick={() => setStopConfirmOpen(false)}
                aria-label="Cancel ending broadcast"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-white/10 hover:text-white disabled:opacity-50 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 rounded-xl border border-white/10 bg-[#050D22]/80 p-4 text-xs text-slate-300 space-y-1">
              <p>
                <span className="font-semibold text-white">Duration:</span>{' '}
                <span className="font-mono tabular-nums text-cyan-300">
                  {formatDuration(elapsedSeconds)}
                </span>
              </p>
              <p>
                <span className="font-semibold text-white">Reported Viewers:</span>{' '}
                {totalViewers} current viewers
              </p>
            </div>

            {stopError && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-rose-400/40 bg-rose-500/15 px-3.5 py-2.5 text-xs font-medium text-rose-200"
              >
                {stopError}
              </div>
            )}

            <div className="mt-5 flex items-center gap-3">
              <button
                type="button"
                disabled={isStopping}
                onClick={() => setStopConfirmOpen(false)}
                className="h-11 flex-1 rounded-xl border border-white/15 bg-white/5 text-sm font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-60 cursor-pointer"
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
