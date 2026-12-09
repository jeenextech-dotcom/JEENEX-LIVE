import {useMemo, useState} from 'react';
import {
  Clapperboard,
  ExternalLink,
  Film,
  Radio,
  RefreshCw,
  UploadCloud,
  X,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {PublishStatusCard} from '../components/PublishStatusCard';
import {formatDurationLabel} from '../services/mediaValidationService';
import {retryFailedPlatformsOnJob} from '../services/multiPlatformPublishService';
import type {
  AppScreen,
  HistorySessionItem,
  PlatformAccount,
  PlatformId,
} from '../types/app';
import type {PublishingJobRecord} from '../types/publishing';

type ContentFilter =
  | 'all'
  | 'live_recording'
  | 'video'
  | 'short'
  | 'draft'
  | 'published'
  | 'failed';

interface PublishingHistoryScreenProps {
  jobs: PublishingJobRecord[];
  liveHistory: HistorySessionItem[];
  platforms: Record<PlatformId, PlatformAccount>;
  onJobUpdated: (job: PublishingJobRecord) => void;
  onResumeDraft: (job: PublishingJobRecord) => void;
  onNavigate: (screen: AppScreen) => void;
  onNotify: (msg: string) => void;
}

const FILTER_TABS: Array<{id: ContentFilter; label: string}> = [
  {id: 'all', label: 'All'},
  {id: 'live_recording', label: 'Live Recordings'},
  {id: 'video', label: 'Videos'},
  {id: 'short', label: 'Shorts / Reels'},
  {id: 'draft', label: 'Drafts'},
  {id: 'published', label: 'Published'},
  {id: 'failed', label: 'Failed / Attention'},
];

export function PublishingHistoryScreen({
  jobs,
  liveHistory,
  platforms,
  onJobUpdated,
  onResumeDraft,
  onNavigate,
  onNotify,
}: PublishingHistoryScreenProps) {
  const [filter, setFilter] = useState<ContentFilter>('all');
  const [selectedJob, setSelectedJob] = useState<PublishingJobRecord | null>(null);
  const [retryingPlatform, setRetryingPlatform] = useState<PlatformId | null>(null);

  const filteredJobs = useMemo(() => {
    return jobs.filter((job) => {
      if (filter === 'all') return true;
      if (filter === 'live_recording' || filter === 'video' || filter === 'short') {
        return job.sourceType === filter;
      }
      if (filter === 'draft') return job.overallStatus === 'draft';
      if (filter === 'published') return job.overallStatus === 'published';
      if (filter === 'failed') {
        return (
          job.overallStatus === 'failed' ||
          job.overallStatus === 'partial_failed' ||
          job.overallStatus === 'integration_pending'
        );
      }
      return true;
    });
  }, [filter, jobs]);

  const handleRetryPlatform = async (
    job: PublishingJobRecord,
    platform: PlatformId
  ) => {
    setRetryingPlatform(platform);
    try {
      const updated = await retryFailedPlatformsOnJob(job, [platform], platforms);
      onJobUpdated(updated);
      setSelectedJob(updated);
      onNotify(`Retried ${platform} publishing`);
    } finally {
      setRetryingPlatform(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Quick Create Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-[#0A1E4D]">
            My Content &amp; Publishing History
          </h2>
          <p className="text-xs text-slate-500">
            Track drafts, live recordings, long videos, Shorts/Reels, and retry failed platforms
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('upload_video')}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#0D47A1] px-3.5 text-xs font-bold text-white hover:bg-[#0A1E4D] cursor-pointer"
          >
            <UploadCloud className="h-3.5 w-3.5" />
            New Video
          </button>
          <button
            type="button"
            onClick={() => onNavigate('upload_shorts')}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#FF6A00] px-3.5 text-xs font-bold text-white hover:bg-[#E65F00] cursor-pointer"
          >
            <Clapperboard className="h-3.5 w-3.5" />
            New Short / Reel
          </button>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap gap-2">
        {FILTER_TABS.map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`h-9 rounded-xl px-3.5 text-xs font-bold transition-colors cursor-pointer ${
                active
                  ? 'bg-[#0A1E4D] text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Publishing Jobs Grid */}
      {filteredJobs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <Film className="mx-auto mb-3 h-10 w-10 text-slate-400" />
          <p className="font-display text-sm font-bold text-[#0A1E4D]">
            No items match &ldquo;{FILTER_TABS.find((t) => t.id === filter)?.label}&rdquo;
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Upload a video, create a Short/Reel, or finish a Live session to manage multi-platform publishing here.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {filteredJobs.map((job) => {
            const displayTitle =
              job.youtubeContent.title ||
              job.facebookContent.title ||
              job.instagramContent.caption.slice(0, 50) ||
              job.videoFileReference.fileName;

            return (
              <article
                key={job.jobId}
                className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md bg-[#0D47A1]/10 px-2 py-0.5 text-[11px] font-bold uppercase text-[#0D47A1]">
                        {job.sourceType.replace('_', ' ')}
                      </span>
                      <span className="text-[11px] text-slate-500 tabular-nums">
                        {formatDurationLabel(job.videoFileReference.durationSeconds)} ·{' '}
                        {new Date(job.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                    <h3 className="mt-1.5 truncate font-display text-base font-bold text-[#0A1E4D]">
                      {displayTitle}
                    </h3>
                    <p className="truncate text-xs text-slate-500">
                      File: {job.videoFileReference.fileName}
                    </p>
                  </div>

                  <span
                    className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold uppercase ${
                      job.overallStatus === 'published'
                        ? 'bg-[#0D47A1] text-white'
                        : job.overallStatus === 'failed' ||
                            job.overallStatus === 'partial_failed'
                          ? 'bg-[#E53935] text-white'
                          : job.overallStatus === 'integration_pending'
                            ? 'bg-[#FF6A00]/15 text-[#B44500]'
                            : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {job.overallStatus.replace('_', ' ')}
                  </span>
                </div>

                {/* Per-platform quick badges */}
                <div className="grid grid-cols-3 gap-2 text-[11px]">
                  {(['youtube', 'facebook', 'instagram'] as PlatformId[]).map((pid) => {
                    const st = job.platformStatuses[pid];
                    const url = job.publishedUrls[pid];
                    return (
                      <div
                        key={pid}
                        className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2"
                      >
                        <PlatformIcon platform={pid} size="sm" />
                        <div className="min-w-0">
                          <p className="truncate font-semibold capitalize text-slate-800">
                            {pid}
                          </p>
                          {url ? (
                            <a
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-0.5 font-semibold text-[#0D47A1] hover:underline"
                            >
                              Live <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          ) : (
                            <p className="truncate text-slate-500 capitalize">
                              {st.replace('_', ' ')}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                  <button
                    type="button"
                    onClick={() => setSelectedJob(job)}
                    className="h-9 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-[#0A1E4D] hover:bg-slate-50 cursor-pointer"
                  >
                    Inspect Status
                  </button>

                  {job.overallStatus === 'draft' && (
                    <button
                      type="button"
                      onClick={() => onResumeDraft(job)}
                      className="h-9 flex-1 rounded-xl bg-[#FF6A00] px-3 text-xs font-bold text-white hover:bg-[#E65F00] cursor-pointer"
                    >
                      Resume Draft
                    </button>
                  )}

                  {(job.overallStatus === 'failed' ||
                    job.overallStatus === 'partial_failed' ||
                    job.overallStatus === 'integration_pending') && (
                    <button
                      type="button"
                      onClick={() => setSelectedJob(job)}
                      className="inline-flex h-9 flex-1 items-center justify-center gap-1 rounded-xl bg-[#0D47A1] px-3 text-xs font-bold text-white hover:bg-[#0A1E4D] cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Retry Platforms
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Existing Live Stream Logs section */}
      {(filter === 'all' || filter === 'live_recording') && liveHistory.length > 0 && (
        <section className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 font-display text-sm font-bold text-[#0A1E4D]">
              <Radio className="h-4 w-4 text-[#E53935]" aria-hidden="true" />
              Past Live Broadcast Logs
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="text-xs font-semibold text-[#0D47A1] hover:underline cursor-pointer"
            >
              Open Full Broadcast Logs
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {liveHistory.slice(0, 3).map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs"
              >
                <img
                  src={item.thumbnailUrl}
                  alt={item.title}
                  className="h-14 w-20 rounded-xl object-cover shrink-0 bg-slate-200"
                />
                <div className="min-w-0 text-xs">
                  <p className="truncate font-bold text-[#0A1E4D]">{item.title}</p>
                  <p className="text-slate-500 tabular-nums">
                    {item.date} · {item.duration}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Inspect / Retry Job Detail Modal */}
      {selectedJob && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#0A1E4D]/65 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="job-detail-modal-title"
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl bg-white p-6 shadow-2xl sm:rounded-2xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="job-detail-modal-title"
                  className="font-display text-lg font-bold text-[#0A1E4D]"
                >
                  {selectedJob.youtubeContent.title ||
                    selectedJob.facebookContent.title ||
                    selectedJob.videoFileReference.fileName}
                </h2>
                <p className="text-xs text-slate-500">
                  {selectedJob.sourceType.replace('_', ' ')} ·{' '}
                  {selectedJob.videoFileReference.fileName}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setSelectedJob(null)}
                aria-label="Close publishing detail modal"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <PublishStatusCard
              job={selectedJob}
              retryingPlatform={retryingPlatform}
              onRetryPlatform={handleRetryPlatform}
            />
          </div>
        </div>
      )}
    </div>
  );
}
