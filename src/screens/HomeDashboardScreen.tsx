import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clapperboard,
  Clock,
  Edit3,
  Film,
  FolderKanban,
  Link2,
  MoreVertical,
  Play,
  Radio,
  RefreshCw,
  Trash2,
  UploadCloud,
  XCircle,
  Zap,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {DeviceThumbnailImg} from '../components/DeviceThumbnailImg';
import type {
  AppScreen,
  HistorySessionItem,
  PlatformAccount,
  PlatformId,
  ScheduledLiveItem,
  UserProfile,
} from '../types/app';
import type {
  CompletedLiveDraftContext,
  PublishingJobRecord,
} from '../types/publishing';

interface HomeDashboardScreenProps {
  user: UserProfile;
  platforms: Record<PlatformId, PlatformAccount>;
  upcomingCount: number;
  schedules?: ScheduledLiveItem[];
  history: HistorySessionItem[];
  publishingJobs: PublishingJobRecord[];
  latestCompletedLive: CompletedLiveDraftContext | null;
  isRefreshingConnections?: boolean;
  onRefreshConnections?: () => void;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  onOpenConnectAll?: () => void;
  onDisconnectPlatform: (platformId: PlatformId) => void;
  onDeleteSchedule?: (id: string) => void;
  onLaunchScheduledInStudio?: (item: ScheduledLiveItem) => void;
  onNavigate: (screen: AppScreen) => void;
}

const PLATFORM_ORDER: PlatformId[] = ['youtube', 'facebook', 'instagram'];

function isGenuineConnectionErrorNote(note?: string): boolean {
  if (!note) return false;
  if (
    note.startsWith('Connect ') ||
    note.startsWith('Subject to ') ||
    note.startsWith('Meta Graph API is configured') ||
    note.startsWith('YouTube Data API') ||
    note.startsWith('Instagram Graph API')
  ) {
    return false;
  }
  const lower = note.toLowerCase();
  return (
    note.startsWith('[') ||
    lower.includes('expired') ||
    lower.includes('revoked') ||
    lower.includes('failed') ||
    lower.includes('denied') ||
    lower.includes('not found') ||
    lower.includes('error')
  );
}

function getJobDisplayTitle(job: PublishingJobRecord): string {
  return (
    job.youtubeContent.title ||
    job.facebookContent.title ||
    job.facebookContent.caption.slice(0, 48) ||
    job.instagramContent.caption.slice(0, 48) ||
    job.videoFileReference.fileName ||
    'Untitled Video'
  );
}

function formatDurationBadge(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '00:00';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function getActivePlatformNames(job: PublishingJobRecord): string {
  const names: string[] = [];
  if (job.platformStatuses.youtube !== 'not_selected') names.push('YouTube');
  if (job.platformStatuses.facebook !== 'not_selected') names.push('Facebook');
  if (job.platformStatuses.instagram !== 'not_selected') names.push('Instagram');
  return names.join(', ') || 'Draft';
}

export function HomeDashboardScreen({
  user,
  platforms,
  upcomingCount,
  schedules = [],
  history,
  publishingJobs,
  latestCompletedLive,
  isRefreshingConnections = false,
  onRefreshConnections,
  onOpenConnectFlow,
  onDeleteSchedule,
  onLaunchScheduledInStudio,
  onNavigate,
}: HomeDashboardScreenProps) {
  const firstName = user.name.trim().split(' ')[0] || 'Creator';

  const totalVideosCount = publishingJobs.filter(
    (j) => j.sourceType === 'video' || j.sourceType === 'live_recording'
  ).length;
  const totalShortsCount = publishingJobs.filter(
    (j) => j.sourceType === 'short'
  ).length;
  const scheduledUploadCount = publishingJobs.filter(
    (j) =>
      j.overallStatus === 'scheduled' ||
      j.overallStatus === 'reminder_pending'
  ).length;
  const totalScheduledCount = upcomingCount + scheduledUploadCount;
  const totalLiveStreamsCount = history.length;

  const desktopRecentJobs = publishingJobs.slice(0, 3);
  const mobileRecentJobs = publishingJobs.slice(0, 2);
  const nextSchedule = schedules[0] ?? null;

  const platformIssues = PLATFORM_ORDER.map((id) => platforms[id]).filter(
    (p) =>
      p.status !== 'connected' &&
      (Boolean(p.isExpired) || isGenuineConnectionErrorNote(p.note))
  );

  return (
    <>
      {/* =====================================================================
          MOBILE CREATOR DASHBOARD (STRICT MATCH TO REFERENCE 2 MOBILE MOCKUP)
         ===================================================================== */}
      <div className="space-y-3.5 lg:hidden">
        {/* 1. Compact Mobile Welcome Banner */}
        <section className="relative overflow-hidden rounded-2xl border border-cyan-400/20 bg-[#081533] px-4 py-3 text-white shadow-md">
          <img
            src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute right-0 top-0 h-full w-1/2 object-cover opacity-40"
          />
          <div
            className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#061028] via-[#071433]/90 to-[#081533]/25"
            aria-hidden="true"
          />
          <div className="relative z-10 flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold leading-tight text-white">
                Welcome, {firstName} &#x1F44B;
              </h2>
              <p className="mt-0.5 text-xs font-medium text-slate-300">
                Creator Studio
              </p>
            </div>
            {latestCompletedLive && (
              <button
                type="button"
                onClick={() => onNavigate('live_completed')}
                className="btn-studio-orange rounded-lg px-2.5 py-1.5 text-[11px] font-bold shrink-0 cursor-pointer"
              >
                Publish Live
              </button>
            )}
          </div>
        </section>

        {/* 2. 4 Compact Stat Tiles in Single Row */}
        <section
          aria-label="Creator statistics"
          className="grid grid-cols-4 gap-2"
        >
          <div className="rounded-xl border border-sky-400/35 bg-[#08173A]/90 px-1.5 py-2.5 text-center shadow-xs">
            <Play className="mx-auto h-4 w-4 text-sky-400" aria-hidden="true" />
            <p className="mt-1 font-display text-base font-bold leading-none text-white tabular-nums">
              {totalVideosCount}
            </p>
            <p className="mt-1 text-[10px] font-medium text-slate-300">Videos</p>
          </div>

          <div className="rounded-xl border border-violet-400/35 bg-[#121138]/90 px-1.5 py-2.5 text-center shadow-xs">
            <Clapperboard
              className="mx-auto h-4 w-4 text-violet-400"
              aria-hidden="true"
            />
            <p className="mt-1 font-display text-base font-bold leading-none text-white tabular-nums">
              {totalShortsCount}
            </p>
            <p className="mt-1 text-[10px] font-medium text-slate-300">Reels</p>
          </div>

          <div className="rounded-xl border border-orange-400/35 bg-[#1C1428]/90 px-1.5 py-2.5 text-center shadow-xs">
            <CalendarClock
              className="mx-auto h-4 w-4 text-orange-400"
              aria-hidden="true"
            />
            <p className="mt-1 font-display text-base font-bold leading-none text-white tabular-nums">
              {totalScheduledCount}
            </p>
            <p className="mt-1 text-[10px] font-medium text-slate-300">
              Scheduled
            </p>
          </div>

          <div className="rounded-xl border border-rose-400/35 bg-[#1F0F22]/90 px-1.5 py-2.5 text-center shadow-xs">
            <Radio className="mx-auto h-4 w-4 text-rose-400" aria-hidden="true" />
            <p className="mt-1 font-display text-base font-bold leading-none text-white tabular-nums">
              {totalLiveStreamsCount}
            </p>
            <p className="mt-1 text-[10px] font-medium text-slate-300">Live</p>
          </div>
        </section>

        {/* 3. Mobile Platform Connections (3 Compact Icon Squares + Manage) */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-bold text-white">
              Platform Connections
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('connections')}
              className="text-xs font-semibold text-cyan-300 hover:underline cursor-pointer"
            >
              Manage
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {PLATFORM_ORDER.map((id) => {
              const item = platforms[id];
              const isConnected = item.status === 'connected';
              const isExpired = Boolean(item.isExpired);

              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onOpenConnectFlow(item)}
                  className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-center transition cursor-pointer ${
                    isConnected
                      ? 'border-cyan-400/30 bg-[#081535]/90'
                      : isExpired
                        ? 'border-amber-400/35 bg-amber-950/20'
                        : 'border-white/10 bg-[#07112B]/80'
                  }`}
                >
                  <div className="relative">
                    <PlatformIcon platform={id} size="sm" />
                    {isConnected && (
                      <span
                        aria-label="Connected"
                        className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-white ring-2 ring-[#081535]"
                      >
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      </span>
                    )}
                    {!isConnected && isExpired && (
                      <span
                        aria-label="Session Expired"
                        className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-amber-500 text-slate-950 ring-2 ring-[#081535]"
                      >
                        <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
                      </span>
                    )}
                  </div>
                  <span className="truncate max-w-full text-[11px] font-semibold text-slate-200">
                    {id === 'youtube'
                      ? 'YouTube'
                      : id === 'facebook'
                        ? 'Facebook'
                        : 'Instagram'}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 4. Mobile Quick Actions (2x2 Vibrant Buttons) */}
        <section className="space-y-2">
          <div className="flex items-center gap-1.5">
            <Zap className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
            <h3 className="font-display text-sm font-bold text-white">
              Quick Actions
            </h3>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => onNavigate('upload_video')}
              className="flex h-11 items-center justify-center gap-2 rounded-xl border border-sky-300/30 bg-gradient-to-r from-[#0284C7] to-[#0D6EFD] px-3 text-xs font-bold text-white shadow-md cursor-pointer"
            >
              <UploadCloud className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">Upload Video</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('upload_shorts')}
              className="flex h-11 items-center justify-center gap-2 rounded-xl border border-indigo-300/30 bg-gradient-to-r from-[#4F46E5] to-[#7C3AED] px-3 text-xs font-bold text-white shadow-md cursor-pointer"
            >
              <Clapperboard className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">Shorts / Reels</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('schedule')}
              className="flex h-11 items-center justify-center gap-2 rounded-xl border border-amber-300/30 bg-gradient-to-r from-[#FF6A00] to-[#EA580C] px-3 text-xs font-bold text-white shadow-md cursor-pointer"
            >
              <CalendarClock className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">Schedule</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('studio')}
              className="flex h-11 items-center justify-center gap-2 rounded-xl border border-rose-300/30 bg-gradient-to-r from-[#E53935] to-[#B91C1C] px-3 text-xs font-bold text-white shadow-md cursor-pointer"
            >
              <Radio className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">Go Live</span>
            </button>
          </div>
        </section>

        {/* 5. Mobile Recent Content (Compact 2-Item List) */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Film className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
              <h3 className="font-display text-sm font-bold text-white">
                Recent Content
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('content')}
              className="text-xs font-semibold text-cyan-300 hover:underline cursor-pointer"
            >
              View All
            </button>
          </div>

          {mobileRecentJobs.length === 0 ? (
            <div className="studio-glass rounded-xl p-4 text-center">
              <p className="text-xs font-semibold text-white">
                No recent uploads yet
              </p>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Tap Upload Video or Shorts / Reels above to publish.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {mobileRecentJobs.map((job) => {
                const isPublished = job.overallStatus === 'published';
                const hasFailed =
                  job.overallStatus === 'failed' ||
                  job.overallStatus === 'partial_failed';
                return (
                  <button
                    key={job.jobId}
                    type="button"
                    onClick={() => onNavigate('content')}
                    className="studio-glass flex w-full items-center gap-3 rounded-xl p-2.5 text-left cursor-pointer"
                  >
                    <div className="relative flex h-11 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[#050C22] border border-white/10">
                      <DeviceThumbnailImg
                        mediaId={job.thumbnailReference?.deviceMediaId}
                        userId={job.userId}
                        alt={getJobDisplayTitle(job)}
                        className="h-full w-full object-cover"
                        fallbackIconClassName="h-4 w-4 text-cyan-300"
                      />
                      <span className="absolute bottom-0.5 right-0.5 rounded bg-black/80 px-1 text-[9px] font-bold text-white tabular-nums">
                        {formatDurationBadge(job.videoFileReference.durationSeconds)}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-bold text-white">
                        {getJobDisplayTitle(job)}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-slate-400">
                        {isPublished ? (
                          <CheckCircle2 className="h-3 w-3 text-emerald-400 shrink-0" />
                        ) : hasFailed ? (
                          <AlertTriangle className="h-3 w-3 text-rose-400 shrink-0" />
                        ) : (
                          <Clock className="h-3 w-3 text-cyan-300 shrink-0" />
                        )}
                        <span className="capitalize">
                          {job.overallStatus.replace('_', ' ')}
                        </span>
                        <span>·</span>
                        <span>{formatShortDate(job.createdAt)}</span>
                      </p>
                    </div>

                    <MoreVertical
                      className="h-4 w-4 shrink-0 text-slate-400"
                      aria-hidden="true"
                    />
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* =====================================================================
          DESKTOP CREATOR DASHBOARD (STRICT MATCH TO REFERENCE 2 DESKTOP)
         ===================================================================== */}
      <div className="hidden lg:block space-y-4">
        {/* 1. Hero Banner */}
        <section className="relative overflow-hidden rounded-2xl border border-cyan-400/25 bg-[#071330] px-6 py-5 text-white shadow-[0_14px_38px_rgba(2,8,24,0.65)]">
          <img
            src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
            alt="Creator studio desk backdrop"
            className="pointer-events-none absolute right-0 top-0 h-full w-3/5 object-cover opacity-50"
          />
          <div
            className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#050C20] via-[#071535]/92 to-[#0A183D]/35"
            aria-hidden="true"
          />

          <div className="relative z-10 flex items-center justify-between gap-6">
            <div className="max-w-xl space-y-2.5">
              <div className="flex items-center gap-2">
                <span className="font-display text-2xl font-extrabold tracking-tight text-white">
                  JEENEX
                </span>
                <span className="rounded-md bg-[#E53935] px-2 py-0.5 font-display text-sm font-bold text-white">
                  LIVE
                </span>
                <span className="font-display text-2xl font-bold text-white">
                  Creator <span className="text-[#FF7A18]">Studio</span>
                </span>
              </div>

              <p className="text-sm leading-relaxed text-slate-200">
                Go Live, Upload, and Publish Your Content on YouTube, Facebook &amp; Instagram — from One Place.
              </p>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {PLATFORM_ORDER.map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onOpenConnectFlow(platforms[id])}
                    className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-[#050C22]/85 px-3 py-1.5 text-xs font-semibold text-white transition hover:border-cyan-400/45 hover:bg-white/10 cursor-pointer"
                  >
                    <PlatformIcon platform={id} size="sm" />
                    <span>
                      {id === 'youtube'
                        ? 'YouTube'
                        : id === 'facebook'
                          ? 'Facebook'
                          : 'Instagram'}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col items-end gap-2.5 shrink-0">
              <span className="rounded-md border border-rose-400/50 bg-[#E53935]/90 px-3 py-1 font-display text-xs font-extrabold tracking-wider text-white shadow-[0_0_24px_rgba(229,57,53,0.65)]">
                ON AIR
              </span>
              {latestCompletedLive && (
                <button
                  type="button"
                  onClick={() => onNavigate('live_completed')}
                  className="btn-studio-orange inline-flex h-10 items-center gap-2 rounded-xl px-4 text-xs font-bold whitespace-nowrap cursor-pointer"
                >
                  Publish Last Live ({latestCompletedLive.title.slice(0, 14)})
                </button>
              )}
            </div>
          </div>
        </section>

        {/* 2. 4 KPI Stat Cards Row */}
        <section
          aria-label="Studio KPIs"
          className="grid grid-cols-4 gap-3.5"
        >
          <div className="flex items-center gap-3.5 rounded-2xl border border-sky-400/35 bg-gradient-to-br from-[#0A1A40]/95 to-[#06102B]/95 px-4 py-3.5 shadow-md">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-400/30 bg-sky-500/20 text-sky-300">
              <Play className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-xl font-bold leading-none text-white tabular-nums">
                {totalVideosCount}
              </p>
              <p className="mt-1 text-xs font-medium text-slate-300">
                Total Videos
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3.5 rounded-2xl border border-violet-400/35 bg-gradient-to-br from-[#161340]/95 to-[#0A0B29]/95 px-4 py-3.5 shadow-md">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-violet-400/30 bg-violet-500/20 text-violet-300">
              <Clapperboard className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-xl font-bold leading-none text-white tabular-nums">
                {totalShortsCount}
              </p>
              <p className="mt-1 text-xs font-medium text-slate-300">
                Reels / Shorts
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3.5 rounded-2xl border border-orange-400/35 bg-gradient-to-br from-[#231628]/95 to-[#100D22]/95 px-4 py-3.5 shadow-md">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-orange-400/30 bg-orange-500/20 text-orange-300">
              <CalendarClock className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-xl font-bold leading-none text-white tabular-nums">
                {totalScheduledCount}
              </p>
              <p className="mt-1 text-xs font-medium text-slate-300">
                Scheduled
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3.5 rounded-2xl border border-rose-400/35 bg-gradient-to-br from-[#261124]/95 to-[#120A1E]/95 px-4 py-3.5 shadow-md">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-rose-400/30 bg-rose-500/20 text-rose-300">
              <Radio className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-xl font-bold leading-none text-white tabular-nums">
                {totalLiveStreamsCount}
              </p>
              <p className="mt-1 text-xs font-medium text-slate-300">
                Live Streams
              </p>
            </div>
          </div>
        </section>

        {/* 3. Middle Split: Platform Connections (7 cols) + Quick Actions (5 cols) */}
        <div className="grid grid-cols-12 gap-4">
          <section className="studio-glass col-span-7 rounded-2xl p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Link2 className="h-4 w-4 text-amber-300" aria-hidden="true" />
                <h3 className="font-display text-sm font-bold text-white">
                  Platform Connections
                </h3>
              </div>

              <div className="flex items-center gap-2.5">
                {onRefreshConnections && (
                  <button
                    type="button"
                    onClick={onRefreshConnections}
                    disabled={isRefreshingConnections}
                    aria-label="Refresh connection status"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-cyan-300 hover:bg-white/10 disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${isRefreshingConnections ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('connections')}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:underline cursor-pointer"
                >
                  <span>Manage Connections</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              {PLATFORM_ORDER.map((id) => {
                const item = platforms[id];
                const isConnected = item.status === 'connected';
                const isExpired = Boolean(item.isExpired);

                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onOpenConnectFlow(item)}
                    className={`flex items-center gap-2.5 rounded-xl border px-3 py-3 text-left transition hover:border-cyan-400/45 cursor-pointer ${
                      isConnected
                        ? 'border-emerald-400/25 bg-[#06112C]/90'
                        : isExpired
                          ? 'border-amber-400/35 bg-amber-950/20'
                          : 'border-white/10 bg-[#050D22]/80'
                    }`}
                  >
                    <PlatformIcon platform={id} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-display text-xs font-bold text-white">
                        {id === 'youtube'
                          ? 'YouTube'
                          : id === 'facebook'
                            ? 'Facebook'
                            : 'Instagram'}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] font-semibold">
                        {isConnected ? (
                          <>
                            <CheckCircle2
                              className="h-3 w-3 text-emerald-400 shrink-0"
                              aria-hidden="true"
                            />
                            <span className="truncate text-emerald-300">
                              Connected
                            </span>
                          </>
                        ) : isExpired ? (
                          <>
                            <AlertTriangle
                              className="h-3 w-3 text-amber-400 shrink-0"
                              aria-hidden="true"
                            />
                            <span className="truncate text-amber-300">
                              Expired
                            </span>
                          </>
                        ) : (
                          <>
                            <XCircle
                              className="h-3 w-3 text-slate-500 shrink-0"
                              aria-hidden="true"
                            />
                            <span className="truncate text-slate-400">
                              Connect
                            </span>
                          </>
                        )}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>

            {platformIssues.length > 0 && (
              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                <span className="truncate">
                  {platformIssues[0].name}: {platformIssues[0].note || 'Session needs attention'}
                </span>
                <button
                  type="button"
                  onClick={() => onOpenConnectFlow(platformIssues[0])}
                  className="font-bold text-amber-300 hover:underline shrink-0 cursor-pointer"
                >
                  Fix
                </button>
              </div>
            )}
          </section>

          <section className="studio-glass col-span-5 rounded-2xl p-4">
            <div className="mb-3 flex items-center gap-1.5">
              <Zap className="h-4 w-4 text-amber-400" aria-hidden="true" />
              <h3 className="font-display text-sm font-bold text-white">
                Quick Actions
              </h3>
            </div>

            <div className="grid grid-cols-4 gap-2">
              <button
                type="button"
                onClick={() => onNavigate('upload_video')}
                className="flex h-[74px] flex-col items-center justify-center gap-1.5 rounded-xl border border-sky-300/30 bg-gradient-to-br from-[#0284C7] to-[#0D6EFD] px-1.5 text-center text-white shadow-md transition hover:-translate-y-0.5 cursor-pointer"
              >
                <UploadCloud className="h-5 w-5" aria-hidden="true" />
                <span className="text-[11px] font-bold leading-tight">
                  Upload Video
                </span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('upload_shorts')}
                className="flex h-[74px] flex-col items-center justify-center gap-1.5 rounded-xl border border-indigo-300/30 bg-gradient-to-br from-[#4F46E5] to-[#7C3AED] px-1.5 text-center text-white shadow-md transition hover:-translate-y-0.5 cursor-pointer"
              >
                <Clapperboard className="h-5 w-5" aria-hidden="true" />
                <span className="text-[11px] font-bold leading-tight">
                  Shorts / Reels
                </span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('schedule')}
                className="flex h-[74px] flex-col items-center justify-center gap-1.5 rounded-xl border border-amber-300/30 bg-gradient-to-br from-[#FF6A00] to-[#EA580C] px-1.5 text-center text-white shadow-md transition hover:-translate-y-0.5 cursor-pointer"
              >
                <CalendarClock className="h-5 w-5" aria-hidden="true" />
                <span className="text-[11px] font-bold leading-tight">
                  Schedule
                </span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('studio')}
                className="flex h-[74px] flex-col items-center justify-center gap-1.5 rounded-xl border border-rose-300/30 bg-gradient-to-br from-[#E53935] to-[#B91C1C] px-1.5 text-center text-white shadow-md transition hover:-translate-y-0.5 cursor-pointer"
              >
                <Radio className="h-5 w-5" aria-hidden="true" />
                <span className="text-[11px] font-bold leading-tight">
                  Go Live
                </span>
              </button>
            </div>
          </section>
        </div>

        {/* 4. Lower Split: Recent Content (7 cols) + Next Scheduled (5 cols) */}
        <div className="grid grid-cols-12 gap-4">
          <section className="studio-glass col-span-7 rounded-2xl p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FolderKanban className="h-4 w-4 text-amber-300" aria-hidden="true" />
                <h3 className="font-display text-sm font-bold text-white">
                  Recent Content
                </h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('content')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:underline cursor-pointer"
              >
                <span>View All</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            {desktopRecentJobs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-cyan-400/20 bg-[#050C22]/70 p-6 text-center">
                <p className="text-sm font-semibold text-white">
                  No published content yet
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  Upload a Video or Short / Reel to track publishing status across all destinations.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-white/10">
                {desktopRecentJobs.map((job) => {
                  const isPublished = job.overallStatus === 'published';
                  const hasFailure =
                    job.overallStatus === 'failed' ||
                    job.overallStatus === 'partial_failed';

                  return (
                    <div
                      key={job.jobId}
                      className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="relative flex h-11 w-[72px] shrink-0 items-center justify-center overflow-hidden rounded-lg border border-white/10 bg-[#050C22]">
                          <DeviceThumbnailImg
                            mediaId={job.thumbnailReference?.deviceMediaId}
                            userId={job.userId}
                            alt={getJobDisplayTitle(job)}
                            className="h-full w-full object-cover"
                            fallbackIconClassName="h-4 w-4 text-cyan-300"
                          />
                          <span className="absolute bottom-0.5 right-0.5 rounded bg-black/80 px-1 text-[9px] font-bold text-white tabular-nums">
                            {formatDurationBadge(job.videoFileReference.durationSeconds)}
                          </span>
                        </div>

                        <div className="min-w-0">
                          <p className="truncate font-display text-xs font-bold text-white sm:text-sm">
                            {getJobDisplayTitle(job)}
                          </p>
                          <p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-slate-400">
                            {isPublished ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                            ) : hasFailure ? (
                              <AlertTriangle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                            ) : (
                              <Clock className="h-3.5 w-3.5 text-cyan-300 shrink-0" />
                            )}
                            <span
                              className={`capitalize font-semibold ${
                                isPublished
                                  ? 'text-emerald-300'
                                  : hasFailure
                                    ? 'text-rose-300'
                                    : 'text-cyan-200'
                              }`}
                            >
                              {job.overallStatus.replace('_', ' ')}
                            </span>
                            <span>•</span>
                            <span className="truncate">
                              {getActivePlatformNames(job)}
                            </span>
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        <span className="text-[11px] text-slate-400 tabular-nums">
                          {formatShortDate(job.createdAt)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onNavigate('content')}
                          aria-label="Inspect content item"
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
                        >
                          <MoreVertical className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="studio-glass col-span-5 flex flex-col justify-between rounded-2xl p-4">
            <div>
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CalendarClock
                    className="h-4 w-4 text-amber-300"
                    aria-hidden="true"
                  />
                  <h3 className="font-display text-sm font-bold text-white">
                    Next Scheduled
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('schedule')}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:underline cursor-pointer"
                >
                  <span>View All</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              {!nextSchedule ? (
                <div className="rounded-xl border border-dashed border-cyan-400/20 bg-[#050C22]/70 p-5 text-center">
                  <p className="text-xs font-semibold text-white">
                    No upcoming scheduled live
                  </p>
                  <button
                    type="button"
                    onClick={() => onNavigate('schedule')}
                    className="mt-2.5 inline-flex h-8 items-center gap-1.5 rounded-lg border border-orange-400/35 bg-orange-500/15 px-3 text-xs font-bold text-orange-200 hover:bg-orange-500/25 cursor-pointer"
                  >
                    Schedule a Stream
                  </button>
                </div>
              ) : (
                <div className="rounded-xl border border-white/10 bg-[#050C22]/80 p-3">
                  <div className="flex items-start gap-3">
                    <div className="relative h-16 w-20 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-[#081535]">
                      <img
                        src="/src/assets/images/keynote_live_stage_1796795141968.jpg"
                        alt={nextSchedule.title}
                        className="h-full w-full object-cover opacity-80"
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="truncate font-display text-sm font-bold text-white">
                        {nextSchedule.title}
                      </p>
                      <p className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-300 tabular-nums">
                        <Calendar className="h-3 w-3 text-cyan-300" aria-hidden="true" />
                        <span>{nextSchedule.date}</span>
                        <span className="text-slate-500">|</span>
                        <Clock className="h-3 w-3 text-orange-300" aria-hidden="true" />
                        <span>{nextSchedule.time}</span>
                      </p>
                      <div className="mt-2 flex items-center gap-1.5">
                        {nextSchedule.platforms.map((pid) => (
                          <PlatformIcon key={pid} platform={pid} size="sm" />
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/10 pt-2.5">
                    {onLaunchScheduledInStudio ? (
                      <button
                        type="button"
                        onClick={() => onLaunchScheduledInStudio(nextSchedule)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#FF6A00]/20 border border-orange-400/35 px-2.5 text-[11px] font-bold text-orange-200 hover:bg-[#FF6A00]/30 cursor-pointer"
                      >
                        <Radio className="h-3 w-3" aria-hidden="true" />
                        Load in Studio
                      </button>
                    ) : (
                      <span />
                    )}

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onNavigate('schedule')}
                        aria-label="Edit scheduled stream"
                        className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
                      >
                        <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      {onDeleteSchedule && (
                        <button
                          type="button"
                          onClick={() => onDeleteSchedule(nextSchedule.id)}
                          aria-label="Delete scheduled stream"
                          className="rounded-lg p-1.5 text-slate-300 hover:bg-rose-500/20 hover:text-rose-300 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>

        {/* 5. Bottom Live Studio Call-to-Action Banner */}
        <section className="relative overflow-hidden rounded-2xl border border-[#FF6A00]/55 bg-[#081330] px-5 py-4 shadow-[0_10px_32px_rgba(255,106,0,0.16)]">
          <img
            src="/src/assets/images/cinema_grading_suite_1796795141617.jpg"
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute right-24 top-0 h-full w-64 object-cover opacity-35"
          />
          <div
            className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#1A1024] via-[#091534]/92 to-[#07112B]"
            aria-hidden="true"
          />
          <div className="relative z-10 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-orange-400/40 bg-[#FF6A00]/20 text-[#FF7A18]">
                <Radio className="h-6 w-6" aria-hidden="true" />
              </span>
              <div>
                <h3 className="font-display text-base font-bold text-white">
                  Live Studio
                </h3>
                <p className="text-xs text-slate-300">
                  Start a live broadcast on YouTube, Facebook and Instagram together.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onNavigate('studio')}
              className="btn-studio-orange inline-flex h-11 items-center gap-2 rounded-xl px-6 text-sm font-bold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Radio className="h-4 w-4" aria-hidden="true" />
              <span>Go Live Now</span>
            </button>
          </div>
        </section>
      </div>
    </>
  );
}
