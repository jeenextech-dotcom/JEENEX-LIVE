import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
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
  Settings,
  Trash2,
  TrendingUp,
  UploadCloud,
  XCircle,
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

  const desktopRecentJobs = publishingJobs.slice(0, 4);
  const nextSchedule = schedules[0] ?? null;

  const platformIssues = PLATFORM_ORDER.map((id) => platforms[id]).filter(
    (p) =>
      p.status !== 'connected' &&
      (Boolean(p.isExpired) || isGenuineConnectionErrorNote(p.note))
  );

  const secondaryShortcuts: Array<{
    id: AppScreen;
    label: string;
    icon: typeof Radio;
  }> = [
    {id: 'upload_shorts', label: 'Shorts / Reels', icon: Clapperboard},
    {id: 'recordings', label: 'Recordings', icon: Film},
    {id: 'analytics', label: 'Analytics', icon: BarChart3},
    {id: 'connections', label: 'Platforms', icon: Link2},
    {id: 'settings', label: 'Settings', icon: Settings},
  ];

  return (
    <>
      {/* =====================================================================
          MOBILE HOME DASHBOARD — Exact Approved Four-Screen Mockup (Screen 2)
         ===================================================================== */}
      <div className="space-y-4 lg:hidden">
        {/* Hero Banner Card with Glowing Camera Studio Backdrop */}
        <section className="studio-hero-banner rounded-[22px] px-5 py-5">
          <img
            src="/assets/aistudio/Studio_Streaming_Setup_with_Curved_Waves_f9114b35.png"
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute right-[-14px] top-0 h-full w-[68%] object-cover opacity-80"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#280D3E]/95 via-[#180E38]/75 to-transparent"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-8 left-1/4 h-24 w-48 rounded-full bg-[#FF6A00]/45 blur-2xl"
          />

          <div className="relative z-10 flex items-end justify-between gap-2">
            <div>
              <h2 className="font-display text-[28px] font-extrabold leading-[1.06] tracking-tight text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.45)]">
                Go Live
                <br />
                Create
                <br />
                Publish
                <br />
                <span className="text-[#FFB020] drop-shadow-[0_0_16px_rgba(255,176,32,0.48)]">
                  Grow
                </span>
              </h2>
            </div>

            {latestCompletedLive && (
              <button
                type="button"
                onClick={() => onNavigate('live_completed')}
                className="btn-studio-orange shrink-0 rounded-xl px-3.5 py-2 text-xs font-extrabold cursor-pointer"
              >
                Publish Live
              </button>
            )}
          </div>
        </section>

        {/* Primary 2×2 Glowing Feature Cards (Mockup Screen 2) */}
        <section
          aria-label="Creator Studio Quick Navigation"
          className="grid grid-cols-2 gap-3.5"
        >
          {/* Live Studio */}
          <button
            type="button"
            onClick={() => onNavigate('studio')}
            className="studio-tile-live group flex min-h-[178px] flex-col items-center justify-between rounded-[22px] px-3 py-4 text-center transition-transform active:scale-[0.98] cursor-pointer"
          >
            <img
              src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 mix-blend-screen"
            />
            <span className="relative z-10 mt-1 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FF8533]/25 to-[#D946EF]/25 ring-1 ring-white/20 shadow-[0_0_24px_rgba(255,120,0,0.45)]">
              <Radio
                className="h-10 w-10 text-[#FFAE33] drop-shadow-[0_0_12px_rgba(255,150,0,0.75)]"
                strokeWidth={2.2}
                aria-hidden="true"
              />
            </span>
            <div className="relative z-10 w-full space-y-2">
              <p className="font-display text-[17px] font-extrabold leading-tight text-white">
                Live Studio
              </p>
              <span className="inline-flex w-full items-center justify-center gap-1 rounded-full bg-gradient-to-r from-[#FF3B30] to-[#FF6A00] px-2.5 py-1.5 text-[10px] font-extrabold tracking-wide text-white shadow-[0_4px_14px_rgba(255,75,30,0.55)]">
                GO LIVE NOW <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
              </span>
            </div>
          </button>

          {/* Upload & Publish */}
          <button
            type="button"
            onClick={() => onNavigate('upload_video')}
            className="studio-tile-upload group flex min-h-[178px] flex-col items-center justify-center gap-3 rounded-[22px] px-3 py-4 text-center transition-transform active:scale-[0.98] cursor-pointer"
          >
            <img
              src="/src/assets/images/cinema_grading_suite_1796795141617.jpg"
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 mix-blend-screen"
            />
            <span className="relative z-10 flex h-16 w-16 items-center justify-center rounded-2xl bg-sky-400/15 ring-1 ring-sky-200/30 shadow-[0_0_24px_rgba(56,189,248,0.45)]">
              <UploadCloud
                className="h-10 w-10 text-white drop-shadow-[0_0_12px_rgba(125,211,252,0.8)]"
                strokeWidth={2}
                aria-hidden="true"
              />
            </span>
            <p className="relative z-10 font-display text-[17px] font-extrabold leading-tight text-white">
              Upload &amp; Publish
            </p>
          </button>

          {/* Scheduled */}
          <button
            type="button"
            onClick={() => onNavigate('schedule')}
            className="studio-tile-scheduled group flex min-h-[164px] flex-col items-center justify-center gap-3 rounded-[22px] px-3 py-4 text-center transition-transform active:scale-[0.98] cursor-pointer"
          >
            <img
              src="/src/assets/images/keynote_live_stage_1796795141968.jpg"
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-18 mix-blend-screen"
            />
            <span className="relative z-10 flex h-16 w-16 items-center justify-center rounded-2xl bg-fuchsia-400/15 ring-1 ring-fuchsia-200/30 shadow-[0_0_24px_rgba(232,121,249,0.45)]">
              <CalendarClock
                className="h-10 w-10 text-white drop-shadow-[0_0_12px_rgba(244,114,182,0.75)]"
                strokeWidth={2}
                aria-hidden="true"
              />
            </span>
            <div className="relative z-10">
              <p className="font-display text-[17px] font-extrabold leading-tight text-white">
                Scheduled
              </p>
              {totalScheduledCount > 0 && (
                <p className="mt-0.5 text-[11px] font-bold text-[#FFD27D] tabular-nums">
                  {totalScheduledCount} Upcoming
                </p>
              )}
            </div>
          </button>

          {/* History */}
          <button
            type="button"
            onClick={() => onNavigate('content')}
            className="studio-tile-history group flex min-h-[164px] flex-col items-center justify-center gap-3 rounded-[22px] px-3 py-4 text-center transition-transform active:scale-[0.98] cursor-pointer"
          >
            <img
              src="/src/assets/images/cinema_grading_suite_1796795141617.jpg"
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-18 mix-blend-screen"
            />
            <span className="relative z-10 flex h-16 w-16 items-center justify-center rounded-2xl bg-cyan-400/15 ring-1 ring-cyan-200/30 shadow-[0_0_24px_rgba(56,189,248,0.45)]">
              <TrendingUp
                className="h-10 w-10 text-white drop-shadow-[0_0_12px_rgba(103,232,249,0.75)]"
                strokeWidth={2.2}
                aria-hidden="true"
              />
            </span>
            <p className="relative z-10 font-display text-[17px] font-extrabold leading-tight text-white">
              History
            </p>
          </button>
        </section>

        {/* Secondary Glowing Quick Tools Strip */}
        <section className="grid grid-cols-5 gap-2">
          {secondaryShortcuts.map(({id, label, icon: Icon}) => (
            <button
              key={id}
              type="button"
              onClick={() => onNavigate(id)}
              className="studio-tile-secondary flex flex-col items-center justify-center gap-1.5 rounded-2xl px-1 py-3 text-center transition hover:border-[#FF8533]/60 active:scale-[0.97] cursor-pointer"
            >
              <Icon className="h-4.5 w-4.5 text-[#FF9529]" aria-hidden="true" />
              <span className="line-clamp-1 text-[10px] font-bold text-slate-100">
                {label.replace(' / Reels', '')}
              </span>
            </button>
          ))}
        </section>

        {/* Compact Official Platform Status Strip */}
        <section className="studio-glass rounded-2xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-xs font-extrabold uppercase tracking-wide text-[#0A162E]">
              Platforms
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('connections')}
              className="text-xs font-bold text-[#FF6A00] hover:underline cursor-pointer"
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
                      ? 'border-emerald-200 bg-emerald-50/75'
                      : isExpired
                        ? 'border-amber-200 bg-amber-50/80'
                        : 'border-slate-200 bg-slate-50 hover:border-[#FF6A00]/50'
                  }`}
                >
                  <div className="relative">
                    <PlatformIcon platform={id} size="sm" />
                    {isConnected && (
                      <span
                        aria-label="Connected"
                        className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-white ring-2 ring-white"
                      >
                        <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
                      </span>
                    )}
                    {!isConnected && isExpired && (
                      <span
                        aria-label="Session Expired"
                        className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-amber-500 text-white ring-2 ring-white"
                      >
                        <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
                      </span>
                    )}
                  </div>
                  <span className="truncate max-w-full text-[11px] font-bold text-[#0A162E]">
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
      </div>

      {/* =====================================================================
          DESKTOP HOME DASHBOARD — Glowing Dark Navy + Feature Tiles + White Cards
         ===================================================================== */}
      <div className="hidden lg:block space-y-5">
        {/* Hero Banner */}
        <section className="studio-hero-banner rounded-3xl px-8 py-7">
          <img
            src="/assets/aistudio/Studio_Streaming_Setup_with_Curved_Waves_f9114b35.png"
            alt="Creator studio camera backdrop"
            className="pointer-events-none absolute right-0 top-0 h-full w-[58%] object-cover opacity-80"
          />
          <div
            className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#240C3B] via-[#0B1636]/90 to-transparent"
            aria-hidden="true"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-12 left-1/3 h-32 w-80 rounded-full bg-[#FF6A00]/40 blur-3xl"
          />

          <div className="relative z-10 flex items-center justify-between gap-6">
            <div className="max-w-xl space-y-3">
              <p className="text-xs font-extrabold uppercase tracking-widest text-[#FFB020]">
                Welcome back, {firstName}
              </p>
              <h2 className="font-display text-4xl font-extrabold leading-tight tracking-tight text-white">
                Go Live. Create. Publish.{' '}
                <span className="text-[#FFB020]">Grow.</span>
              </h2>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => onNavigate('studio')}
                  className="btn-studio-orange inline-flex h-11 items-center gap-2 rounded-xl px-6 text-xs font-extrabold uppercase tracking-wide cursor-pointer"
                >
                  <Radio className="h-4 w-4" aria-hidden="true" />
                  Go Live Now
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('upload_shorts')}
                  className="inline-flex h-11 items-center gap-2 rounded-xl border border-[#FF9529]/50 bg-[#0A1633]/75 px-5 text-xs font-bold text-white backdrop-blur-xs hover:bg-white/15 cursor-pointer"
                >
                  <Clapperboard className="h-4 w-4 text-[#FF9529]" aria-hidden="true" />
                  Shorts / Reels
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('upload_video')}
                  className="inline-flex h-11 items-center gap-2 rounded-xl border border-white/25 bg-white/10 px-5 text-xs font-bold text-white backdrop-blur-xs hover:bg-white/20 cursor-pointer"
                >
                  <UploadCloud className="h-4 w-4" aria-hidden="true" />
                  Upload Video
                </button>
              </div>
            </div>

            <div className="flex flex-col items-end gap-2.5 shrink-0">
              {PLATFORM_ORDER.map((id) => {
                const connected = platforms[id].status === 'connected';
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onOpenConnectFlow(platforms[id])}
                    className="inline-flex w-48 items-center justify-between gap-2 rounded-xl border border-white/20 bg-[#071026]/85 px-3.5 py-2 text-xs font-bold text-white backdrop-blur-xs hover:border-[#FF8533] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <PlatformIcon platform={id} size="sm" />
                      <span>
                        {id === 'youtube'
                          ? 'YouTube'
                          : id === 'facebook'
                            ? 'Facebook'
                            : 'Instagram'}
                      </span>
                    </span>
                    <span
                      className={`h-2.5 w-2.5 rounded-full ${
                        connected
                          ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                          : 'bg-slate-500'
                      }`}
                      aria-label={connected ? 'Connected' : 'Disconnected'}
                    />
                  </button>
                );
              })}

              {latestCompletedLive && (
                <button
                  type="button"
                  onClick={() => onNavigate('live_completed')}
                  className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-xl bg-white px-4 text-xs font-extrabold text-[#0A162E] shadow-lg hover:bg-orange-50 cursor-pointer"
                >
                  Publish Last Live
                </button>
              )}
            </div>
          </div>
        </section>

        {/* 4 Primary Glowing Visual Feature Tiles */}
        <section aria-label="Core Studio Modules" className="grid grid-cols-4 gap-4">
          <button
            type="button"
            onClick={() => onNavigate('studio')}
            className="studio-tile-live group flex min-h-[168px] flex-col items-center justify-between rounded-2xl p-5 text-center transition hover:-translate-y-1 cursor-pointer"
          >
            <img
              src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 mix-blend-screen"
            />
            <span className="relative z-10 flex h-14 w-14 items-center justify-center rounded-2xl bg-white/10 ring-1 ring-white/25 shadow-[0_0_24px_rgba(255,120,0,0.45)]">
              <Radio className="h-8 w-8 text-[#FFAE33]" aria-hidden="true" />
            </span>
            <div className="relative z-10 w-full space-y-2">
              <p className="font-display text-lg font-extrabold text-white">Live Studio</p>
              <span className="inline-flex w-full items-center justify-center gap-1 rounded-full bg-gradient-to-r from-[#FF3B30] to-[#FF6A00] py-1.5 text-[10px] font-extrabold text-white shadow-[0_4px_14px_rgba(255,75,30,0.5)]">
                GO LIVE NOW <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('upload_video')}
            className="studio-tile-upload group flex min-h-[168px] flex-col items-center justify-center gap-3 rounded-2xl p-5 text-center transition hover:-translate-y-1 cursor-pointer"
          >
            <img
              src="/src/assets/images/cinema_grading_suite_1796795141617.jpg"
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 mix-blend-screen"
            />
            <span className="relative z-10 flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-400/15 ring-1 ring-sky-200/30 shadow-[0_0_24px_rgba(56,189,248,0.45)]">
              <UploadCloud className="h-8 w-8 text-white" aria-hidden="true" />
            </span>
            <p className="relative z-10 font-display text-lg font-extrabold text-white">
              Upload &amp; Publish
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('schedule')}
            className="studio-tile-scheduled group flex min-h-[168px] flex-col items-center justify-center gap-3 rounded-2xl p-5 text-center transition hover:-translate-y-1 cursor-pointer"
          >
            <img
              src="/src/assets/images/keynote_live_stage_1796795141968.jpg"
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 mix-blend-screen"
            />
            <span className="relative z-10 flex h-14 w-14 items-center justify-center rounded-2xl bg-fuchsia-400/15 ring-1 ring-fuchsia-200/30 shadow-[0_0_24px_rgba(232,121,249,0.45)]">
              <CalendarClock className="h-8 w-8 text-white" aria-hidden="true" />
            </span>
            <div className="relative z-10">
              <p className="font-display text-lg font-extrabold text-white">Scheduled</p>
              <p className="text-xs font-bold text-[#FFD27D] tabular-nums">
                {totalScheduledCount} Upcoming
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('content')}
            className="studio-tile-history group flex min-h-[168px] flex-col items-center justify-center gap-3 rounded-2xl p-5 text-center transition hover:-translate-y-1 cursor-pointer"
          >
            <img
              src="/src/assets/images/cinema_grading_suite_1796795141617.jpg"
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 mix-blend-screen"
            />
            <span className="relative z-10 flex h-14 w-14 items-center justify-center rounded-2xl bg-cyan-400/15 ring-1 ring-cyan-200/30 shadow-[0_0_24px_rgba(56,189,248,0.45)]">
              <TrendingUp className="h-8 w-8 text-white" aria-hidden="true" />
            </span>
            <p className="relative z-10 font-display text-lg font-extrabold text-white">
              History
            </p>
          </button>
        </section>

        {/* 4 Crisp Floating White KPI Stat Cards */}
        <section aria-label="Studio KPIs" className="grid grid-cols-4 gap-4">
          {[
            {label: 'Total Videos', value: totalVideosCount, icon: Play},
            {label: 'Reels / Shorts', value: totalShortsCount, icon: Clapperboard},
            {label: 'Scheduled', value: totalScheduledCount, icon: CalendarClock},
            {label: 'Live Streams', value: totalLiveStreamsCount, icon: Radio},
          ].map((kpi) => {
            const Icon = kpi.icon;
            return (
              <div
                key={kpi.label}
                className="studio-glass flex items-center gap-4 rounded-2xl px-5 py-4"
              >
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF7B00] to-[#FF5500] text-white shadow-[0_6px_16px_rgba(255,106,0,0.34)]">
                  <Icon className="h-6 w-6" aria-hidden="true" />
                </span>
                <div>
                  <p className="font-display text-2xl font-extrabold leading-none text-[#0A162E] tabular-nums">
                    {kpi.value}
                  </p>
                  <p className="mt-1 text-xs font-bold text-[#475569]">
                    {kpi.label}
                  </p>
                </div>
              </div>
            );
          })}
        </section>

        {/* Lower Split: Platform Connections + Studio Shortcuts */}
        <div className="grid grid-cols-12 gap-5">
          <section className="studio-glass col-span-7 rounded-2xl p-5">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Link2 className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                <h3 className="font-display text-sm font-extrabold text-[#0A162E]">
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
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-[#0A162E] hover:border-[#FF6A00]/60 disabled:opacity-50 cursor-pointer"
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
                  className="inline-flex items-center gap-1 text-xs font-bold text-[#FF6A00] hover:underline cursor-pointer"
                >
                  <span>Manage Connections</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              {PLATFORM_ORDER.map((id) => {
                const item = platforms[id];
                const isConnected = item.status === 'connected';
                const isExpired = Boolean(item.isExpired);

                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onOpenConnectFlow(item)}
                    className={`flex items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition hover:border-[#FF6A00]/70 cursor-pointer ${
                      isConnected
                        ? 'border-emerald-200 bg-emerald-50/70'
                        : isExpired
                          ? 'border-amber-200 bg-amber-50/80'
                          : 'border-slate-200 bg-slate-50'
                    }`}
                  >
                    <PlatformIcon platform={id} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-display text-xs font-extrabold text-[#0A162E]">
                        {id === 'youtube'
                          ? 'YouTube'
                          : id === 'facebook'
                            ? 'Facebook'
                            : 'Instagram'}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] font-semibold">
                        {isConnected ? (
                          <>
                            <CheckCircle2 className="h-3 w-3 text-emerald-600 shrink-0" aria-hidden="true" />
                            <span className="truncate text-emerald-700">Connected</span>
                          </>
                        ) : isExpired ? (
                          <>
                            <AlertTriangle className="h-3 w-3 text-amber-600 shrink-0" aria-hidden="true" />
                            <span className="truncate text-amber-700">Expired</span>
                          </>
                        ) : (
                          <>
                            <XCircle className="h-3 w-3 text-slate-400 shrink-0" aria-hidden="true" />
                            <span className="truncate text-slate-600">Connect</span>
                          </>
                        )}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>

            {platformIssues.length > 0 && (
              <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                <span className="truncate">
                  {platformIssues[0].name}:{' '}
                  {platformIssues[0].note || 'Session needs attention'}
                </span>
                <button
                  type="button"
                  onClick={() => onOpenConnectFlow(platformIssues[0])}
                  className="font-bold text-[#FF6A00] hover:underline shrink-0 cursor-pointer"
                >
                  Fix
                </button>
              </div>
            )}
          </section>

          <section className="studio-navy-surface col-span-5 rounded-2xl p-5">
            <h3 className="mb-3.5 font-display text-sm font-extrabold text-white">
              Quick Studio Tools
            </h3>
            <div className="grid grid-cols-3 gap-2.5">
              {[
                {id: 'studio' as AppScreen, label: 'Live Studio', icon: Radio},
                ...secondaryShortcuts,
              ].map(({id, label, icon: Icon}) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => onNavigate(id)}
                  className="studio-drawer-row flex flex-col items-center justify-center gap-1.5 rounded-xl px-2 py-3 text-center cursor-pointer"
                >
                  <Icon className="h-4.5 w-4.5 text-[#FF9529]" aria-hidden="true" />
                  <span className="text-[11px] font-bold leading-tight text-white">
                    {label}
                  </span>
                </button>
              ))}
            </div>
          </section>
        </div>

        {/* Lower Split: Recent Content + Next Scheduled */}
        <div className="grid grid-cols-12 gap-5">
          <section className="studio-glass col-span-7 rounded-2xl p-5">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FolderKanban className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                <h3 className="font-display text-sm font-extrabold text-[#0A162E]">
                  Recent Content
                </h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('content')}
                className="inline-flex items-center gap-1 text-xs font-bold text-[#FF6A00] hover:underline cursor-pointer"
              >
                <span>View All</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            {desktopRecentJobs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
                <p className="text-sm font-bold text-[#0A162E]">
                  No published content yet
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {desktopRecentJobs.map((job) => {
                  const isPublished = job.overallStatus === 'published';
                  const isScheduled = job.overallStatus === 'scheduled';
                  const hasFailure =
                    job.overallStatus === 'failed' ||
                    job.overallStatus === 'partial_failed';

                  return (
                    <div
                      key={job.jobId}
                      className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="relative flex h-12 w-[76px] shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-[#0A162E]">
                          <DeviceThumbnailImg
                            mediaId={job.thumbnailReference?.deviceMediaId}
                            userId={job.userId}
                            alt={getJobDisplayTitle(job)}
                            className="h-full w-full object-cover"
                            fallbackIconClassName="h-4 w-4 text-orange-300"
                          />
                          <span className="absolute bottom-0.5 right-0.5 rounded bg-black/80 px-1 text-[9px] font-bold text-white tabular-nums">
                            {formatDurationBadge(job.videoFileReference.durationSeconds)}
                          </span>
                        </div>

                        <div className="min-w-0">
                          <p className="truncate font-display text-sm font-bold text-[#0A162E]">
                            {getJobDisplayTitle(job)}
                          </p>
                          <p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-slate-500">
                            <span
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-bold capitalize ${
                                isPublished
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : isScheduled
                                    ? 'bg-blue-50 text-blue-700'
                                    : hasFailure
                                      ? 'bg-rose-50 text-rose-700'
                                      : 'bg-slate-100 text-slate-700'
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
                        <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                          {formatShortDate(job.createdAt)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onNavigate('content')}
                          aria-label="Inspect content item"
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#0A162E] cursor-pointer"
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

          <section className="studio-glass col-span-5 rounded-2xl p-5">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                <h3 className="font-display text-sm font-extrabold text-[#0A162E]">
                  Next Scheduled
                </h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('schedule')}
                className="inline-flex items-center gap-1 text-xs font-bold text-[#FF6A00] hover:underline cursor-pointer"
              >
                <span>View All</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            {!nextSchedule ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
                <p className="text-sm font-bold text-[#0A162E]">
                  No upcoming scheduled live
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('schedule')}
                  className="btn-studio-orange mt-3 inline-flex h-9 items-center gap-1.5 rounded-xl px-4 text-xs font-bold cursor-pointer"
                >
                  Schedule a Stream
                </button>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="flex items-start gap-3">
                  <div className="relative h-16 w-20 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-[#0A162E]">
                    <img
                      src="/src/assets/images/keynote_live_stage_1796795141968.jpg"
                      alt={nextSchedule.title}
                      className="h-full w-full object-cover"
                    />
                  </div>

                  <div className="min-w-0 flex-1">
                    <p className="truncate font-display text-sm font-bold text-[#0A162E]">
                      {nextSchedule.title}
                    </p>
                    <p className="mt-1 flex items-center gap-1.5 text-[11px] font-medium text-slate-600 tabular-nums">
                      <Calendar className="h-3 w-3 text-[#FF6A00]" aria-hidden="true" />
                      <span>{nextSchedule.date}</span>
                      <span className="text-slate-400">|</span>
                      <Clock className="h-3 w-3 text-[#0A162E]" aria-hidden="true" />
                      <span>{nextSchedule.time}</span>
                    </p>
                    <div className="mt-2 flex items-center gap-1.5">
                      {nextSchedule.platforms.map((pid) => (
                        <PlatformIcon key={pid} platform={pid} size="sm" />
                      ))}
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-200 pt-3">
                  {onLaunchScheduledInStudio ? (
                    <button
                      type="button"
                      onClick={() => onLaunchScheduledInStudio(nextSchedule)}
                      className="btn-studio-navy inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[11px] font-bold cursor-pointer"
                    >
                      <Radio className="h-3 w-3" aria-hidden="true" />
                      Load in Studio
                    </button>
                  ) : (
                    <span />
                  )}

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onNavigate('schedule')}
                      aria-label="Edit scheduled stream"
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-white hover:text-[#0A162E] cursor-pointer"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    {onDeleteSchedule && (
                      <button
                        type="button"
                        onClick={() => onDeleteSchedule(nextSchedule.id)}
                        aria-label="Delete scheduled stream"
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
