import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clapperboard,
  FolderKanban,
  Radio,
  RefreshCw,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {getFacebookPermissionSummary} from '../services/platformConnectionSync';
import type {
  AppScreen,
  HistorySessionItem,
  PlatformAccount,
  PlatformId,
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
  history: HistorySessionItem[];
  publishingJobs: PublishingJobRecord[];
  latestCompletedLive: CompletedLiveDraftContext | null;
  isRefreshingConnections?: boolean;
  onRefreshConnections?: () => void;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  onDisconnectPlatform: (platformId: PlatformId) => void;
  onNavigate: (screen: AppScreen) => void;
}

const PLATFORM_ORDER: PlatformId[] = ['youtube', 'facebook', 'instagram'];

export function HomeDashboardScreen({
  user,
  platforms,
  upcomingCount,
  history,
  publishingJobs,
  latestCompletedLive,
  isRefreshingConnections = false,
  onRefreshConnections,
  onOpenConnectFlow,
  onDisconnectPlatform,
  onNavigate,
}: HomeDashboardScreenProps) {
  const connectedCount = PLATFORM_ORDER.filter(
    (id) => platforms[id].status === 'connected'
  ).length;

  const attentionJobs = publishingJobs.filter(
    (job) =>
      job.overallStatus === 'failed' ||
      job.overallStatus === 'partial_failed' ||
      job.overallStatus === 'integration_pending'
  );

  const recentJobs = publishingJobs.slice(0, 3);

  return (
    <div className="space-y-6">
      {/* Navy Creator Hero Card matching approved UI reference */}
      <section className="relative overflow-hidden rounded-3xl bg-[#0A1E4D] p-6 text-white shadow-md sm:p-7">
        <img
          src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
          alt="Creator studio desk backdrop"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0A1E4D] via-[#0A1E4D]/90 to-[#0D47A1]/65" />

        <div className="relative z-10 flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#FF6A00]">
              JEENEX LIVE · Creator Studio
            </p>
            <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
              One App — Live, Upload &amp; Publish Everywhere
            </h2>
            <p className="text-sm text-slate-200">
              Welcome back, <span className="font-semibold text-white">{user.name}</span> ·{' '}
              <span className="tabular-nums text-white/90">
                {connectedCount} of 3 platforms linked
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {latestCompletedLive ? (
              <button
                type="button"
                onClick={() => onNavigate('live_completed')}
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#FF6A00] px-4 text-xs font-bold text-white shadow-sm hover:bg-[#E65F00] cursor-pointer"
              >
                Publish Last Live ({latestCompletedLive.title.slice(0, 18)})
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate('studio')}
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#E53935] px-4 text-xs font-bold text-white shadow-sm hover:bg-[#C62828] cursor-pointer"
              >
                <Radio className="h-4 w-4" aria-hidden="true" />
                Live Status: Standby
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="inline-flex h-11 items-center rounded-xl border border-white/25 bg-white/10 px-4 text-xs font-semibold text-white hover:bg-white/20 cursor-pointer"
            >
              Profile &amp; Plans
            </button>
          </div>
        </div>
      </section>

      {/* 4 Main Creator Studio Shortcuts (Red, Royal Blue, Deep Navy, Orange — zero green) */}
      <section aria-labelledby="main-shortcuts-heading">
        <div className="mb-3 flex items-center justify-between">
          <h3
            id="main-shortcuts-heading"
            className="font-display text-base font-bold text-[#0A1E4D]"
          >
            Creator Studio Shortcuts
          </h3>
          <span className="text-xs font-medium text-slate-500">
            Stream, upload &amp; publish in one place
          </span>
        </div>

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <button
            type="button"
            onClick={() => onNavigate('studio')}
            className="group flex min-h-[132px] flex-col justify-between rounded-2xl bg-[#E53935] p-5 text-left text-white shadow-sm transition-transform hover:-translate-y-0.5 cursor-pointer"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/20">
              <Radio className="h-6 w-6" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-base font-bold">GO LIVE</p>
              <p className="mt-0.5 text-xs text-white/90">Multi-platform live studio</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('upload_video')}
            className="group flex min-h-[132px] flex-col justify-between rounded-2xl bg-[#0D47A1] p-5 text-left text-white shadow-sm transition-transform hover:-translate-y-0.5 cursor-pointer"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/20">
              <UploadCloud className="h-6 w-6" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-base font-bold">UPLOAD VIDEO</p>
              <p className="mt-0.5 text-xs text-white/90">Long-form multi-platform</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('upload_shorts')}
            className="group flex min-h-[132px] flex-col justify-between rounded-2xl bg-[#0A1E4D] p-5 text-left text-white shadow-sm transition-transform hover:-translate-y-0.5 cursor-pointer"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/15">
              <Clapperboard className="h-6 w-6 text-[#FF6A00]" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-base font-bold">UPLOAD SHORTS / REELS</p>
              <p className="mt-0.5 text-xs text-slate-200">Vertical 9:16 clips</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('content')}
            className="group flex min-h-[132px] flex-col justify-between rounded-2xl bg-[#FF6A00] p-5 text-left text-white shadow-sm transition-transform hover:-translate-y-0.5 cursor-pointer"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/20">
              <FolderKanban className="h-6 w-6" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-base font-bold">MY CONTENT &amp; HISTORY</p>
              <p className="mt-0.5 text-xs text-white/90 tabular-nums">
                {publishingJobs.length + history.length} total items
              </p>
            </div>
          </button>
        </div>
      </section>

      {/* Failed / Integration Pending Jobs Requiring Attention */}
      {attentionJobs.length > 0 && (
        <section className="rounded-2xl border border-[#E53935]/30 bg-[#E53935]/5 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 text-[#E53935] shrink-0" aria-hidden="true" />
              <div>
                <h3 className="font-display text-sm font-bold text-[#0A1E4D]">
                  Publishing Attention Needed ({attentionJobs.length})
                </h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  Some platform uploads failed or await OAuth/API setup. Retry individual platforms without re-uploading completed ones.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('content')}
              className="inline-flex h-10 items-center rounded-xl bg-[#E53935] px-4 text-xs font-bold text-white hover:bg-[#C62828] cursor-pointer"
            >
              Review &amp; Retry
            </button>
          </div>
        </section>
      )}

      {/* Connected Platforms (YouTube, Facebook Page, Instagram Professional) */}
      <section aria-labelledby="platforms-heading">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3
            id="platforms-heading"
            className="font-display text-base font-bold text-[#0A1E4D]"
          >
            Connected Platforms
          </h3>
          <div className="flex items-center gap-3">
            <span className="hidden text-xs font-medium text-slate-500 sm:inline">
              YouTube · Facebook Page · Instagram Pro
            </span>
            {onRefreshConnections && (
              <button
                type="button"
                onClick={onRefreshConnections}
                disabled={isRefreshingConnections}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-semibold text-[#0D47A1] shadow-2xs hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isRefreshingConnections ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                {isRefreshingConnections ? 'Syncing...' : 'Refresh Status'}
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {PLATFORM_ORDER.map((id) => {
            const item = platforms[id];
            const isConnected = item.status === 'connected';
            const fbPerm =
              id === 'facebook' && isConnected
                ? getFacebookPermissionSummary(item)
                : null;
            const fbPublishBlocked = Boolean(fbPerm && !fbPerm.canPublishVideos);
            const lowerNote = item.note?.toLowerCase() ?? '';
            const showCardNote =
              Boolean(item.note) &&
              !item.note?.startsWith('Connect via official') &&
              (!isConnected ||
                fbPublishBlocked ||
                lowerNote.includes('missing') ||
                lowerNote.includes('without') ||
                lowerNote.includes('requires') ||
                lowerNote.includes('discovery only') ||
                lowerNote.includes('did not confirm') ||
                lowerNote.includes('granular_scopes') ||
                lowerNote.includes('create_content') ||
                lowerNote.includes('invalid'));
            return (
              <div
                key={item.id}
                className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
              >
                <div>
                  <div className="flex items-center gap-3">
                    {item.profilePictureUrl && isConnected ? (
                      <img
                        src={item.profilePictureUrl}
                        alt={item.accountHandle}
                        className="h-10 w-10 rounded-full object-cover border border-slate-200 shrink-0 bg-slate-100"
                      />
                    ) : (
                      <PlatformIcon platform={item.id} size="md" />
                    )}
                    <div className="min-w-0">
                      <h4 className="font-display text-base font-bold text-slate-900">
                        {item.name}
                      </h4>
                      <p className="truncate text-xs text-slate-500">
                        {isConnected ? item.accountHandle : 'Not linked'}
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center gap-2 text-xs font-semibold">
                    {isConnected ? (
                      fbPublishBlocked ? (
                        <>
                          <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" aria-hidden="true" />
                          <span className="text-amber-800">
                            Page Linked · Publishing Blocked
                          </span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="h-4 w-4 text-[#0D47A1] shrink-0" aria-hidden="true" />
                          <span className="text-[#0D47A1]">Profile Linked</span>
                        </>
                      )
                    ) : (
                      <>
                        <XCircle className="h-4 w-4 text-[#E53935] shrink-0" aria-hidden="true" />
                        <span className="text-[#E53935]">Connect Platform</span>
                      </>
                    )}
                  </div>

                  {showCardNote && (
                    <p
                      className={`mt-2 rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug ${
                        isConnected
                          ? 'border-amber-200 bg-amber-50 text-amber-900'
                          : 'border-rose-200 bg-rose-50 text-rose-800'
                      }`}
                    >
                      {item.note}
                    </p>
                  )}
                </div>

                <div className="mt-4 border-t border-slate-100 pt-3">
                  {isConnected ? (
                    <div className="flex items-center gap-2">
                      {item.id === 'facebook' && (
                        <button
                          type="button"
                          onClick={() => onOpenConnectFlow(item)}
                          className="h-10 flex-1 rounded-xl border border-[#0D47A1]/25 bg-[#0D47A1]/5 px-3 text-xs font-semibold text-[#0D47A1] transition-colors hover:bg-[#0D47A1]/10 cursor-pointer"
                        >
                          Switch Page
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDisconnectPlatform(item.id)}
                        className="h-10 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-700 transition-colors hover:border-[#E53935]/40 hover:bg-[#E53935]/5 hover:text-[#E53935] cursor-pointer"
                      >
                        Disconnect
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenConnectFlow(item)}
                      className="h-10 w-full rounded-xl bg-[#0D47A1] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#0A1E4D] cursor-pointer"
                    >
                      + Connect {item.name}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Recent Publishing Activity & Schedule Summary */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-8">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-display text-base font-bold text-[#0A1E4D]">
              Recent Publishing Activity
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('content')}
              className="text-xs font-semibold text-[#0D47A1] hover:underline cursor-pointer"
            >
              View All
            </button>
          </div>

          {recentJobs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-5 text-center text-xs text-slate-500">
              No video or Shorts publishing jobs created yet. Use{' '}
              <span className="font-semibold text-[#0A1E4D]">Upload Video</span> or{' '}
              <span className="font-semibold text-[#0A1E4D]">Upload Shorts / Reels</span>{' '}
              to publish across YouTube, Facebook, and Instagram.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {recentJobs.map((job) => (
                <div
                  key={job.jobId}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-[#0A1E4D]">
                      {job.youtubeContent.title ||
                        job.facebookContent.title ||
                        job.videoFileReference.fileName}
                    </p>
                    <p className="text-slate-500 capitalize">
                      {job.sourceType.replace('_', ' ')} ·{' '}
                      {new Date(job.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                  <span className="rounded-lg bg-[#0A1E4D]/10 px-2.5 py-1 text-[11px] font-bold uppercase text-[#0A1E4D]">
                    {job.overallStatus.replace('_', ' ')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#0D47A1]/10 text-[#0D47A1]">
                <CalendarClock className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <h3 className="font-display text-base font-bold text-[#0A1E4D]">
                  Live Schedule
                </h3>
                <p className="text-xs text-slate-500 tabular-nums">
                  {upcomingCount} upcoming broadcasts
                </p>
              </div>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-slate-600">
              Plan multi-platform broadcasts ahead of time and launch them directly into Live Studio.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('schedule')}
            className="mt-4 h-10 w-full rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-[#0A1E4D] hover:bg-slate-100 cursor-pointer"
          >
            Manage Live Schedule
          </button>
        </section>
      </div>
    </div>
  );
}
