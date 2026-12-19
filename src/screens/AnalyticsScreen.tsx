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
    <div className="space-y-5">
      <section className="studio-hero-banner-blue rounded-[22px] p-5">
        <img
          src="/src/assets/images/cinema_grading_suite_1796795141617.jpg"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 h-full w-3/5 object-cover opacity-26 mix-blend-screen"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-10 right-8 h-28 w-44 rounded-full bg-[#FF6A00]/38 blur-2xl"
        />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-cyan-400/20 text-white ring-1 ring-cyan-200/35 shadow-[0_0_22px_rgba(56,189,248,0.45)]">
              <BarChart3 className="h-6 w-6" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-display text-xl font-extrabold text-white">
                Studio <span className="text-[#FFB020]">Analytics</span>
              </h2>
              <p className="text-xs text-slate-200/85">
                Live performance across publishing jobs, schedules &amp; streams
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('upload_video')}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-4 text-xs font-bold text-white backdrop-blur-xs hover:bg-white/20 whitespace-nowrap cursor-pointer"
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
      </section>

      {/* Real Computed KPI Strip */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="studio-glass rounded-2xl p-4">
          <p className="text-xs font-semibold text-[#64748B]">Published Successfully</p>
          <p className="mt-1.5 font-mono text-2xl font-extrabold text-emerald-600 tabular-nums">
            {publishedJobs}
          </p>
          <p className="mt-1 text-[11px] text-[#64748B] tabular-nums">
            {videoCount} videos · {shortCount} Shorts/Reels
          </p>
        </div>

        <div className="studio-glass rounded-2xl p-4">
          <p className="text-xs font-semibold text-[#64748B]">Publish Success Rate</p>
          <p className="mt-1.5 font-mono text-2xl font-extrabold text-[#0A162E] tabular-nums">
            {successRate}
          </p>
          <p className="mt-1 text-[11px] text-[#64748B] tabular-nums">
            {totalJobs} total records
          </p>
        </div>

        <div className="studio-glass rounded-2xl p-4">
          <p className="text-xs font-semibold text-[#64748B]">Scheduled Queue</p>
          <p className="mt-1.5 font-mono text-2xl font-extrabold text-[#FF6A00] tabular-nums">
            {scheduledJobs + schedules.length}
          </p>
          <p className="mt-1 text-[11px] text-[#64748B] tabular-nums">
            {scheduledJobs} uploads · {schedules.length} live streams
          </p>
        </div>

        <div className="studio-glass rounded-2xl p-4">
          <p className="text-xs font-semibold text-[#64748B]">Live Broadcasts</p>
          <p className="mt-1.5 font-mono text-2xl font-extrabold text-[#0A162E] tabular-nums">
            {liveHistory.length}
          </p>
          <p className="mt-1 text-[11px] text-[#64748B]">
            {failedJobs > 0 ? `${failedJobs} jobs need retry` : 'All completed jobs healthy'}
          </p>
        </div>
      </section>

      {/* Per-Platform Real Output */}
      <section className="studio-glass rounded-2xl p-5">
        <div className="mb-4 flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
          <h3 className="font-display text-base font-bold text-[#0A162E]">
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
                className="rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <PlatformIcon platform={pid} size="sm" />
                    <div className="min-w-0">
                      <p className="font-display text-sm font-bold text-[#0A162E]">
                        {account.name}
                      </p>
                      <p className="truncate text-[11px] text-[#64748B]">
                        {isConnected ? account.accountHandle : 'Not Connected'}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                      isConnected
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {isConnected ? 'Connected' : 'Offline'}
                  </span>
                </div>

                <dl className="grid grid-cols-3 gap-2 border-t border-[#E2E8F0] pt-3 text-center">
                  <div>
                    <dt className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                      Published
                    </dt>
                    <dd className="mt-0.5 font-mono text-base font-extrabold text-emerald-600 tabular-nums">
                      {publishedOnPlatform}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                      Scheduled
                    </dt>
                    <dd className="mt-0.5 font-mono text-base font-extrabold text-[#FF6A00] tabular-nums">
                      {scheduledOnPlatform}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                      Failed
                    </dt>
                    <dd className="mt-0.5 font-mono text-base font-extrabold text-rose-600 tabular-nums">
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
          <h3 className="font-display text-base font-bold text-[#0A162E]">
            Recent Activity Log
          </h3>
          <button
            type="button"
            onClick={() => onNavigate('content')}
            className="text-xs font-bold text-[#FF6A00] hover:underline cursor-pointer"
          >
            Open Content &amp; History
          </button>
        </div>

        {publishingJobs.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-8 text-center">
            <Radio className="mx-auto mb-2.5 h-8 w-8 text-[#FF6A00]" aria-hidden="true" />
            <p className="font-display text-sm font-bold text-[#0A162E]">
              No publishing history recorded yet
            </p>
            <p className="mt-1 text-xs text-[#64748B]">
              Publish a Video, Short/Reel, or Live broadcast to see real analytics and platform post links here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-[11px] uppercase tracking-wider text-[#64748B]">
                  <th className="py-2.5 pr-3">Content</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 pl-3 text-right">Links</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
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
                    <tr key={job.jobId} className="hover:bg-[#F8FAFC]">
                      <td className="py-3 pr-3 font-bold text-[#0A162E] max-w-[220px] truncate">
                        {title}
                      </td>
                      <td className="py-3 px-3 text-[#475569] capitalize">
                        {job.sourceType.replace('_', ' ')}
                      </td>
                      <td className="py-3 px-3 font-mono text-[#64748B] tabular-nums whitespace-nowrap">
                        {new Date(job.createdAt).toLocaleDateString()}
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold capitalize ${
                            job.overallStatus === 'published'
                              ? 'bg-emerald-100 text-emerald-700'
                              : isFailed
                                ? 'bg-rose-100 text-rose-700'
                                : job.overallStatus === 'scheduled'
                                  ? 'bg-blue-100 text-blue-700'
                                  : 'bg-slate-100 text-slate-700'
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
                            className="inline-flex items-center gap-1 font-bold text-[#FF6A00] hover:underline"
                          >
                            View Post <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="text-slate-400">—</span>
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
