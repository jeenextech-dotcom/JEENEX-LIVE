import {
  AlertTriangle,
  BarChart3,
  CalendarClock,
  CheckCircle2,
  Clapperboard,
  ExternalLink,
  Radio,
  UploadCloud,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import type {
  AppScreen,
  HistorySessionItem,
  PlatformAccount,
  PlatformId,
  ScheduledLiveItem,
} from '../types/app';
import type {PublishingJobRecord} from '../types/publishing';

interface AnalyticsScreenProps {
  platforms: Record<PlatformId, PlatformAccount>;
  publishingJobs: PublishingJobRecord[];
  liveHistory: HistorySessionItem[];
  schedules: ScheduledLiveItem[];
  onNavigate: (screen: AppScreen) => void;
}

const PLATFORM_IDS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

export function AnalyticsScreen({
  platforms,
  publishingJobs,
  liveHistory,
  schedules,
  onNavigate,
}: AnalyticsScreenProps) {
  const totalJobs = publishingJobs.length;
  const publishedJobs = publishingJobs.filter(
    (j) => j.overallStatus === 'published'
  ).length;
  const scheduledJobs = publishingJobs.filter(
    (j) => j.overallStatus === 'scheduled' || j.overallStatus === 'reminder_pending'
  ).length;
  const failedJobs = publishingJobs.filter(
    (j) => j.overallStatus === 'failed' || j.overallStatus === 'partial_failed'
  ).length;

  const attempted = publishedJobs + failedJobs;
  const successRate =
    attempted === 0 ? '—' : `${Math.round((publishedJobs / attempted) * 100)}%`;

  const videoCount = publishingJobs.filter((j) => j.sourceType === 'video').length;
  const shortCount = publishingJobs.filter((j) => j.sourceType === 'short').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-white">
            Publishing Activity &amp; Analytics
          </h2>
          <p className="text-xs text-slate-400">
            Live metrics calculated directly from your real publishing jobs, schedules, and broadcasts
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('upload_video')}
            className="btn-studio-blue inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-bold whitespace-nowrap cursor-pointer"
          >
            <UploadCloud className="h-4 w-4" aria-hidden="true" />
            Upload Video
          </button>
          <button
            type="button"
            onClick={() => onNavigate('upload_shorts')}
            className="btn-studio-orange inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-bold whitespace-nowrap cursor-pointer"
          >
            <Clapperboard className="h-4 w-4" aria-hidden="true" />
            New Short / Reel
          </button>
        </div>
      </div>

      {/* Real Computed KPI Strip */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="studio-glass rounded-2xl p-4">
          <p className="text-xs font-medium text-slate-400">Published Successfully</p>
          <p className="mt-1.5 font-mono text-2xl font-bold text-emerald-300 tabular-nums">
            {publishedJobs}
          </p>
          <p className="mt-1 text-[11px] text-slate-400 tabular-nums">
            {videoCount} videos · {shortCount} Shorts/Reels
          </p>
        </div>

        <div className="studio-glass rounded-2xl p-4">
          <p className="text-xs font-medium text-slate-400">Publish Success Rate</p>
          <p className="mt-1.5 font-mono text-2xl font-bold text-cyan-300 tabular-nums">
            {successRate}
          </p>
          <p className="mt-1 text-[11px] text-slate-400 tabular-nums">
            {totalJobs} total records
          </p>
        </div>

        <div className="studio-glass rounded-2xl p-4">
          <p className="text-xs font-medium text-slate-400">Scheduled Queue</p>
          <p className="mt-1.5 font-mono text-2xl font-bold text-[#FF6A00] tabular-nums">
            {scheduledJobs + schedules.length}
          </p>
          <p className="mt-1 text-[11px] text-slate-400 tabular-nums">
            {scheduledJobs} uploads · {schedules.length} live streams
          </p>
        </div>

        <div className="studio-glass rounded-2xl p-4">
          <p className="text-xs font-medium text-slate-400">Live Broadcasts</p>
          <p className="mt-1.5 font-mono text-2xl font-bold text-white tabular-nums">
            {liveHistory.length}
          </p>
          <p className="mt-1 text-[11px] text-slate-400">
            {failedJobs > 0 ? `${failedJobs} jobs need retry` : 'All completed jobs healthy'}
          </p>
        </div>
      </section>

      {/* Per-Platform Real Output */}
      <section className="studio-glass rounded-2xl p-5">
        <div className="mb-4 flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-cyan-300" aria-hidden="true" />
          <h3 className="font-display text-base font-bold text-white">
            Per-Platform Publishing Breakdown
          </h3>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {PLATFORM_IDS.map((pid) => {
            const account = platforms[pid];
            const isConnected = account.status === 'connected';
            const publishedOnPlatform = publishingJobs.filter(
              (j) => j.platformStatuses[pid] === 'published'
            ).length;
            const scheduledOnPlatform = publishingJobs.filter(
              (j) =>
                j.platformStatuses[pid] === 'scheduled' ||
                j.platformStatuses[pid] === 'reminder_pending'
            ).length;
            const failedOnPlatform = publishingJobs.filter(
              (j) => j.platformStatuses[pid] === 'failed'
            ).length;

            return (
              <div
                key={pid}
                className="rounded-2xl border border-white/10 bg-[#050D22]/80 p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <PlatformIcon platform={pid} size="sm" />
                    <div className="min-w-0">
                      <p className="font-display text-sm font-bold text-white">
                        {account.name}
                      </p>
                      <p className="truncate text-[11px] text-slate-400">
                        {isConnected ? account.accountHandle : 'Not Connected'}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                      isConnected
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-white/10 text-slate-400'
                    }`}
                  >
                    {isConnected ? 'Connected' : 'Offline'}
                  </span>
                </div>

                <dl className="grid grid-cols-3 gap-2 border-t border-white/10 pt-3 text-center">
                  <div>
                    <dt className="text-[10px] uppercase tracking-wider text-slate-400">
                      Published
                    </dt>
                    <dd className="mt-0.5 font-mono text-base font-bold text-emerald-300 tabular-nums">
                      {publishedOnPlatform}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10px] uppercase tracking-wider text-slate-400">
                      Scheduled
                    </dt>
                    <dd className="mt-0.5 font-mono text-base font-bold text-[#FF6A00] tabular-nums">
                      {scheduledOnPlatform}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10px] uppercase tracking-wider text-slate-400">
                      Failed
                    </dt>
                    <dd className="mt-0.5 font-mono text-base font-bold text-rose-300 tabular-nums">
                      {failedOnPlatform}
                    </dd>
                  </div>
                </dl>
              </div>
            );
          })}
        </div>
      </section>

      {/* Recent Publishing Ledger */}
      <section className="studio-glass rounded-2xl p-5">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-display text-base font-bold text-white">
            Recent Activity Log
          </h3>
          <button
            type="button"
            onClick={() => onNavigate('content')}
            className="text-xs font-semibold text-cyan-300 hover:underline cursor-pointer"
          >
            Open Content &amp; History
          </button>
        </div>

        {publishingJobs.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-cyan-400/25 bg-[#040B1D]/65 p-8 text-center">
            <Radio className="mx-auto mb-2.5 h-8 w-8 text-cyan-400" aria-hidden="true" />
            <p className="font-display text-sm font-bold text-white">
              No publishing history recorded yet
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Publish a Video, Short/Reel, or Live broadcast to see real analytics and platform post links here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="py-2.5 pr-3">Content</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 pl-3 text-right">Links</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {publishingJobs.slice(0, 10).map((job) => {
                  const title =
                    job.youtubeContent.title ||
                    job.facebookContent.title ||
                    job.instagramContent.caption.slice(0, 40) ||
                    job.videoFileReference.fileName;
                  const firstUrl =
                    job.publishedUrls.youtube ||
                    job.publishedUrls.facebook ||
                    job.publishedUrls.instagram;
                  const isFailed =
                    job.overallStatus === 'failed' ||
                    job.overallStatus === 'partial_failed';

                  return (
                    <tr key={job.jobId} className="hover:bg-white/5">
                      <td className="py-3 pr-3 font-semibold text-white max-w-[220px] truncate">
                        {title}
                      </td>
                      <td className="py-3 px-3 text-slate-300 capitalize">
                        {job.sourceType.replace('_', ' ')}
                      </td>
                      <td className="py-3 px-3 font-mono text-slate-400 tabular-nums whitespace-nowrap">
                        {new Date(job.createdAt).toLocaleDateString()}
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold capitalize ${
                            job.overallStatus === 'published'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : isFailed
                                ? 'bg-[#E53935]/20 text-rose-200'
                                : job.overallStatus === 'scheduled'
                                  ? 'bg-[#FF6A00]/20 text-orange-200'
                                  : 'bg-white/10 text-slate-300'
                          }`}
                        >
                          {job.overallStatus === 'published' ? (
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          ) : isFailed ? (
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <CalendarClock className="h-3 w-3" aria-hidden="true" />
                          )}
                          {job.overallStatus.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3 pl-3 text-right whitespace-nowrap">
                        {firstUrl ? (
                          <a
                            href={firstUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-semibold text-cyan-300 hover:underline"
                          >
                            View Post <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
