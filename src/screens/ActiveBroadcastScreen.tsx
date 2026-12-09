import {useEffect, useState} from 'react';
import {
  CameraOff,
  Eye,
  Heart,
  MessageSquare,
  Pause,
  Play,
  RefreshCw,
  Square,
  X,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {
  LivePlatformStatus,
  PlatformAccount,
  PlatformId,
  StudioConfig,
} from '../types/app';

interface ActiveBroadcastScreenProps {
  config: StudioConfig;
  platforms: Record<PlatformId, PlatformAccount>;
  onStopConfirmed: (durationSeconds: number, finalStats: {views: number; likes: number; comments: number}) => void;
}

const PLATFORM_IDS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

const STATUS_CYCLE: LivePlatformStatus[] = [
  'Live',
  'Connected',
  'Reconnecting',
  'Disconnected',
  'Not Available',
];

function formatDuration(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

export function ActiveBroadcastScreen({
  config,
  platforms,
  onStopConfirmed,
}: ActiveBroadcastScreenProps) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [stopConfirmOpen, setStopConfirmOpen] = useState(false);

  const [viewerCount, setViewerCount] = useState(124);
  const [likeCount, setLikeCount] = useState(38);
  const [commentCount, setCommentCount] = useState(14);

  const [platformStatuses, setPlatformStatuses] = useState<
    Record<PlatformId, LivePlatformStatus>
  >(() => ({
    youtube:
      config.selectedPlatforms.youtube && platforms.youtube.status === 'connected'
        ? 'Live'
        : platforms.youtube.status === 'connected'
          ? 'Connected'
          : 'Disconnected',
    facebook:
      config.selectedPlatforms.facebook && platforms.facebook.status === 'connected'
        ? 'Live'
        : platforms.facebook.status === 'connected'
          ? 'Connected'
          : 'Disconnected',
    instagram:
      config.selectedPlatforms.instagram && platforms.instagram.status === 'connected'
        ? 'Live'
        : platforms.instagram.status === 'connected'
          ? 'Not Available'
          : 'Disconnected',
  }));

  useEffect(() => {
    if (isPaused) return;
    const timer = window.setInterval(() => {
      setElapsedSeconds((s) => s + 1);
      if (Math.random() > 0.45) {
        setViewerCount((v) => Math.max(10, v + Math.floor(Math.random() * 5) - 1));
      }
      if (Math.random() > 0.65) {
        setLikeCount((l) => l + Math.floor(Math.random() * 3));
      }
      if (Math.random() > 0.82) {
        setCommentCount((c) => c + 1);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isPaused]);

  const cyclePlatformStatus = (id: PlatformId) => {
    setPlatformStatuses((prev) => {
      const current = prev[id];
      const nextIndex = (STATUS_CYCLE.indexOf(current) + 1) % STATUS_CYCLE.length;
      return {...prev, [id]: STATUS_CYCLE[nextIndex]};
    });
  };

  const getStatusStyle = (status: LivePlatformStatus) => {
    switch (status) {
      case 'Live':
        return 'text-[#E53935] font-bold';
      case 'Connected':
        return 'text-emerald-700 font-semibold';
      case 'Reconnecting':
        return 'text-[#FF6A00] font-semibold';
      case 'Disconnected':
        return 'text-slate-500 font-medium';
      case 'Not Available':
        return 'text-amber-700 font-medium';
    }
  };

  return (
    <div className="space-y-5">
      {/* Live Status & Timer Header Card */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-[#0A1E4D] px-5 py-4 text-white shadow-sm">
        <div className="flex items-center gap-3">
          <span
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold tracking-wide ${
              isPaused ? 'bg-[#FF6A00] text-white' : 'bg-[#E53935] text-white'
            }`}
          >
            {isPaused ? 'PAUSED' : 'LIVE'}
          </span>
          <span className="font-mono text-xl font-bold tabular-nums tracking-tight">
            {formatDuration(elapsedSeconds)}
          </span>
        </div>

        <div className="text-right">
          <p className="text-sm font-semibold text-white truncate max-w-[260px]">
            {config.title}
          </p>
          <p className="text-xs text-slate-300">
            Simulated broadcast session · {config.resolution}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Camera Preview & Live Engagement */}
        <div className="space-y-4 lg:col-span-7">
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-950 shadow-sm">
            <div className="relative aspect-video w-full">
              {config.cameraEnabled ? (
                <img
                  src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
                  alt="Active prototype broadcast preview"
                  referrerPolicy="no-referrer"
                  className={`h-full w-full object-cover ${
                    isPaused ? 'opacity-40 grayscale' : ''
                  }`}
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center bg-[#091536] text-white">
                  <CameraOff className="mb-2 h-9 w-9 text-slate-400" aria-hidden="true" />
                  <p className="text-sm font-semibold">Camera Off</p>
                </div>
              )}

              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/25" />

              {isPaused && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <div className="rounded-xl bg-black/80 px-5 py-3 text-center text-white">
                    <p className="font-display text-base font-bold">Broadcast Paused</p>
                    <p className="text-xs text-slate-300">Tap Resume Live to continue</p>
                  </div>
                </div>
              )}

              {/* Simulated Engagement Overlay */}
              <div className="absolute bottom-3 left-4 right-4 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-white">
                <div className="flex items-center gap-4 tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Eye className="h-4 w-4 text-slate-200" aria-hidden="true" />
                    {viewerCount} viewers
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Heart className="h-4 w-4 text-[#E53935]" aria-hidden="true" />
                    {likeCount}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <MessageSquare className="h-4 w-4 text-slate-200" aria-hidden="true" />
                    {commentCount}
                  </span>
                </div>
                <span className="text-[11px] font-normal text-slate-300">
                  Simulated Metrics
                </span>
              </div>
            </div>
          </div>

          {/* Primary Broadcast Transport Controls */}
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setIsPaused((p) => !p)}
              className="flex h-12 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-[#0A1E4D] hover:bg-slate-50 cursor-pointer"
            >
              {isPaused ? (
                <>
                  <Play className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                  Resume Live
                </>
              ) : (
                <>
                  <Pause className="h-4 w-4 text-[#0D47A1]" aria-hidden="true" />
                  Pause Live
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setStopConfirmOpen(true)}
              className="flex h-12 items-center justify-center gap-2 rounded-xl bg-[#E53935] px-4 text-sm font-bold text-white hover:bg-[#C62828] cursor-pointer"
            >
              <Square className="h-4 w-4" aria-hidden="true" />
              Stop Live
            </button>
          </div>
        </div>

        {/* Independent Platform Status Cards */}
        <div className="space-y-4 lg:col-span-5">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-bold text-[#0A1E4D]">
                  Platform Stream Status
                </h2>
                <p className="text-xs text-slate-500">
                  Independent simulated status per platform
                </p>
              </div>
            </div>

            <div className="space-y-3">
              {PLATFORM_IDS.map((id) => {
                const account = platforms[id];
                const status = isPaused && platformStatuses[id] === 'Live'
                  ? 'Connected'
                  : platformStatuses[id];

                return (
                  <div
                    key={id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <PlatformIcon platform={id} size="md" />
                      <div className="min-w-0">
                        <p className="font-display text-sm font-bold text-slate-900">
                          {account.name}
                        </p>
                        <p className={`text-xs ${getStatusStyle(status)}`}>
                          {status}
                          {status === 'Live' ? ` · ${formatDuration(elapsedSeconds)}` : ''}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => cyclePlatformStatus(id)}
                      title="Simulate status change"
                      className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Test Status
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Simulated Live Comments Feed */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <h3 className="font-display text-sm font-bold text-[#0A1E4D]">
              Simulated Audience Activity
            </h3>
            <div className="mt-3 space-y-2.5 text-xs">
              <div className="rounded-lg bg-slate-50 px-3 py-2">
                <span className="font-bold text-[#0A1E4D]">YouTube · Aarav:</span>{' '}
                <span className="text-slate-600">Audio and framing look super clear!</span>
              </div>
              <div className="rounded-lg bg-slate-50 px-3 py-2">
                <span className="font-bold text-[#0D47A1]">Facebook · Priya:</span>{' '}
                <span className="text-slate-600">Watching live from Mumbai.</span>
              </div>
              <div className="rounded-lg bg-slate-50 px-3 py-2">
                <span className="font-bold text-[#FF6A00]">Instagram · Kabir:</span>{' '}
                <span className="text-slate-600">Great Q&amp;A session!</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Stop Live Confirmation Modal */}
      {stopConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#0A1E4D]/65 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="stop-live-modal-title"
        >
          <div className="w-full max-w-md rounded-t-3xl bg-white p-6 shadow-2xl sm:rounded-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="stop-live-modal-title"
                  className="font-display text-lg font-bold text-[#0A1E4D]"
                >
                  End Live Broadcast?
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Stopping will end the simulated stream and log this session to Live History.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStopConfirmOpen(false)}
                aria-label="Cancel ending broadcast"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700 space-y-1">
              <p>
                <span className="font-semibold text-[#0A1E4D]">Duration:</span>{' '}
                <span className="font-mono tabular-nums">{formatDuration(elapsedSeconds)}</span>
              </p>
              <p>
                <span className="font-semibold text-[#0A1E4D]">Simulated Engagement:</span>{' '}
                {viewerCount} peak viewers · {likeCount} likes · {commentCount} comments
              </p>
            </div>

            <div className="mt-5 flex items-center gap-3">
              <button
                type="button"
                onClick={() => setStopConfirmOpen(false)}
                className="h-11 flex-1 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Keep Streaming
              </button>
              <button
                type="button"
                onClick={() => {
                  setStopConfirmOpen(false);
                  onStopConfirmed(elapsedSeconds, {
                    views: viewerCount,
                    likes: likeCount,
                    comments: commentCount,
                  });
                }}
                className="h-11 flex-1 rounded-xl bg-[#E53935] text-sm font-bold text-white hover:bg-[#C62828] cursor-pointer"
              >
                Stop &amp; Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
