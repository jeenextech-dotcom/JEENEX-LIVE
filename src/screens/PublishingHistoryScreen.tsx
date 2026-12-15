import {useEffect, useMemo, useState} from 'react';
import {
  Clapperboard,
  ExternalLink,
  Film,
  HardDrive,
  Radio,
  RefreshCw,
  UploadCloud,
  X,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {PublishStatusCard} from '../components/PublishStatusCard';
import {getDeviceMediaRecord} from '../services/deviceMediaStorage';
import {formatDurationLabel} from '../services/mediaValidationService';
import type {FacebookUploadProgress} from '../services/facebookService';
import type {InstagramUploadProgress} from '../services/instagramService';
import {retryFailedPlatformsOnJob} from '../services/multiPlatformPublishService';
import {cancelPublishingJobViaBackend} from '../services/publishingApiService';
import type {YouTubeUploadProgress} from '../services/youtubeService';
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
  {id: 'video', label: 'Videos'},
  {id: 'short', label: 'Shorts / Reels'},
  {id: 'published', label: 'Published'},
  {id: 'live_recording', label: 'Live Replays'},
  {id: 'draft', label: 'Drafts'},
  {id: 'failed', label: 'Attention'},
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
  const [youtubeProgress, setYoutubeProgress] = useState<YouTubeUploadProgress | null>(null);
  const [facebookProgress, setFacebookProgress] = useState<FacebookUploadProgress | null>(null);
  const [instagramProgress, setInstagramProgress] = useState<InstagramUploadProgress | null>(null);
  const [devicePreviewUrl, setDevicePreviewUrl] = useState<string | null>(null);
  const [deviceMediaState, setDeviceMediaState] = useState<'idle' | 'found' | 'missing'>('idle');

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;

    const mediaId = selectedJob?.videoFileReference.deviceMediaId;
    const ownerId = selectedJob?.userId;

    if (!selectedJob) {
      setDevicePreviewUrl(null);
      setDeviceMediaState('idle');
      return;
    }

    if (!mediaId) {
      setDevicePreviewUrl(null);
      setDeviceMediaState('missing');
      return;
    }

    setDeviceMediaState('idle');
    void getDeviceMediaRecord(mediaId, ownerId).then((record) => {
      if (!active) return;
      if (record) {
        objectUrl = URL.createObjectURL(record.blob);
        setDevicePreviewUrl(objectUrl);
        setDeviceMediaState('found');
      } else {
        setDevicePreviewUrl(null);
        setDeviceMediaState('missing');
      }
    });

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [selectedJob]);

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

  const [cancellingJobId, setCancellingJobId] = useState<string | null>(null);

  const handleRetryPlatform = async (
    job: PublishingJobRecord,
    platform: PlatformId
  ) => {
    setRetryingPlatform(platform);
    if (platform === 'youtube') {
      setYoutubeProgress(null);
    }
    if (platform === 'facebook') {
      setFacebookProgress(null);
    }
    if (platform === 'instagram') {
      setInstagramProgress(null);
    }
    try {
      const updated = await retryFailedPlatformsOnJob(job, [platform], platforms, {
        onYouTubeProgress: setYoutubeProgress,
        onYouTubeThumbnailWarning: onNotify,
        onFacebookProgress: setFacebookProgress,
        onFacebookThumbnailWarning: onNotify,
        onInstagramProgress: setInstagramProgress,
      });
      onJobUpdated(updated);
      setSelectedJob(updated);
      onNotify(`Retried ${platform} publishing`);
    } finally {
      setRetryingPlatform(null);
    }
  };

  const handleCancelJob = async (job: PublishingJobRecord) => {
    if (cancellingJobId) return;
    setCancellingJobId(job.jobId);
    try {
      const cancelled = await cancelPublishingJobViaBackend(job.jobId);
      if (cancelled) {
        onJobUpdated(cancelled);
        if (selectedJob?.jobId === cancelled.jobId) {
          setSelectedJob(cancelled);
        }
        onNotify('Scheduled publishing job cancelled. Publishing history preserved.');
      }
    } catch (error) {
      onNotify(
        error instanceof Error ? error.message : 'Unable to cancel publishing job.'
      );
    } finally {
      setCancellingJobId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Quick Create Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-white">
            My Content &amp; Publishing History
          </h2>
          <p className="text-xs text-slate-400">
            Track published Videos, Shorts/Reels, drafts, live replays, and retry failed platforms
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('upload_video')}
            className="btn-studio-blue inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold whitespace-nowrap cursor-pointer"
          >
            <UploadCloud className="h-3.5 w-3.5" />
            New Video
          </button>
          <button
            type="button"
            onClick={() => onNavigate('upload_shorts')}
            className="btn-studio-orange inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold whitespace-nowrap cursor-pointer"
          >
            <Clapperboard className="h-3.5 w-3.5" />
            New Short / Reel
          </button>
        </div>
      </div>

      {/* Filter Tabs matching mockup */}
      <div className="flex flex-wrap gap-2">
        {FILTER_TABS.map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`h-9 rounded-xl px-3.5 text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                active
                  ? 'bg-gradient-to-r from-[#FF6A00] to-[#FF8533] text-white shadow-[0_4px_14px_rgba(255,106,0,0.35)]'
                  : 'border border-white/15 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Publishing Jobs Grid */}
      {filteredJobs.length === 0 ? (
        <div className="studio-glass rounded-2xl border-dashed p-8 text-center">
          <Film className="mx-auto mb-3 h-10 w-10 text-cyan-300" />
          <p className="font-display text-sm font-bold text-white">
            No items match &ldquo;{FILTER_TABS.find((t) => t.id === filter)?.label}&rdquo;
          </p>
          <p className="mt-1 text-xs text-slate-400">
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

            const displayCaption =
              job.instagramContent.caption.trim() ||
              job.facebookContent.caption.trim() ||
              job.youtubeContent.description.trim();
            const displayDateIso = job.completedAt ?? job.createdAt;
            const hasDeviceStorageRef = Boolean(job.videoFileReference.deviceMediaId);

            return (
              <article
                key={job.jobId}
                className="studio-glass flex flex-col justify-between rounded-2xl p-5 space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md bg-cyan-500/20 px-2 py-0.5 text-[11px] font-bold uppercase text-cyan-200">
                        {job.sourceType.replace('_', ' ')}
                      </span>
                      <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                        {formatDurationLabel(job.videoFileReference.durationSeconds)} ·{' '}
                        {new Date(displayDateIso).toLocaleDateString()}
                      </span>
                    </div>
                    <h3 className="mt-1.5 truncate font-display text-base font-bold text-white">
                      {displayTitle}
                    </h3>
                    {displayCaption && (
                      <p className="mt-0.5 line-clamp-2 text-xs text-slate-300">
                        {displayCaption}
                      </p>
                    )}
                    <p className="mt-0.5 truncate text-[11px] text-slate-400">
                      File: {job.videoFileReference.fileName}
                    </p>
                    {hasDeviceStorageRef && (
                      <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-cyan-300">
                        <HardDrive className="h-3 w-3" aria-hidden="true" />
                        Device browser storage reference
                      </p>
                    )}
                  </div>

                  <span
                    className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold capitalize ${
                      job.overallStatus === 'published'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/35'
                        : job.overallStatus === 'failed' ||
                            job.overallStatus === 'partial_failed'
                          ? 'bg-[#E53935] text-white'
                          : job.overallStatus === 'integration_pending'
                            ? 'bg-amber-500/20 text-amber-200 border border-amber-400/35'
                            : 'bg-white/10 text-slate-200'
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
                        className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#050D22]/80 px-2.5 py-2"
                      >
                        <PlatformIcon platform={pid} size="sm" />
                        <div className="min-w-0">
                          <p className="truncate font-semibold capitalize text-white">
                            {pid}
                          </p>
                          {url ? (
                            <a
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-0.5 font-semibold text-cyan-300 hover:underline"
                            >
                              Live <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          ) : (
                            <p className="truncate text-slate-400 capitalize">
                              {st.replace('_', ' ')}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
                  <button
                    type="button"
                    onClick={() => setSelectedJob(job)}
                    className="h-9 flex-1 rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-bold text-white hover:bg-white/10 cursor-pointer"
                  >
                    Inspect Status
                  </button>

                  {job.overallStatus === 'draft' && (
                    <button
                      type="button"
                      onClick={() => onResumeDraft(job)}
                      className="btn-studio-orange h-9 flex-1 rounded-xl px-3 text-xs font-bold cursor-pointer"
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
                      className="btn-studio-blue inline-flex h-9 flex-1 items-center justify-center gap-1 rounded-xl px-3 text-xs font-bold cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Retry Platforms
                    </button>
                  )}

                  {(job.overallStatus === 'scheduled' ||
                    job.overallStatus === 'reminder_pending' ||
                    job.overallStatus === 'failed') && (
                    <button
                      type="button"
                      disabled={cancellingJobId === job.jobId}
                      onClick={() => handleCancelJob(job)}
                      className="h-9 rounded-xl border border-rose-400/35 bg-rose-500/10 px-3 text-xs font-bold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                    >
                      {cancellingJobId === job.jobId ? 'Cancelling...' : 'Cancel'}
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
            <h3 className="flex items-center gap-2 font-display text-sm font-bold text-white">
              <Radio className="h-4 w-4 text-[#E53935]" aria-hidden="true" />
              Past Live Broadcast Logs
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="text-xs font-semibold text-cyan-300 hover:underline cursor-pointer"
            >
              Open Full Broadcast Logs
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {liveHistory.slice(0, 3).map((item) => (
              <div
                key={item.id}
                className="studio-glass flex items-center gap-3 rounded-2xl p-3.5"
              >
                {item.thumbnailUrl ? (
                  <img
                    src={item.thumbnailUrl}
                    alt={item.title}
                    className="h-14 w-20 rounded-xl object-cover shrink-0 bg-[#040B1D]"
                  />
                ) : (
                  <span className="flex h-14 w-20 items-center justify-center rounded-xl bg-[#040B1D] text-[#FF6A00] shrink-0">
                    <Radio className="h-5 w-5" aria-hidden="true" />
                  </span>
                )}
                <div className="min-w-0 text-xs">
                  <p className="truncate font-bold text-white">{item.title}</p>
                  <p className="text-slate-400 font-mono tabular-nums">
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
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-md sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="job-detail-modal-title"
        >
          <div className="studio-glass max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl p-6 text-slate-100 shadow-2xl sm:rounded-2xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="job-detail-modal-title"
                  className="font-display text-lg font-bold text-white"
                >
                  {selectedJob.youtubeContent.title ||
                    selectedJob.facebookContent.title ||
                    selectedJob.videoFileReference.fileName}
                </h2>
                <p className="text-xs text-slate-400">
                  {selectedJob.sourceType.replace('_', ' ')} ·{' '}
                  {selectedJob.videoFileReference.fileName}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setSelectedJob(null)}
                aria-label="Close publishing detail modal"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {deviceMediaState === 'found' && devicePreviewUrl ? (
              <div className="rounded-2xl border border-white/10 bg-[#050D22]/80 p-3 space-y-2">
                <p className="flex items-center gap-1.5 text-[11px] font-bold text-cyan-300">
                  <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                  Stored on this device (Browser IndexedDB)
                </p>
                <video
                  src={devicePreviewUrl}
                  controls
                  playsInline
                  className="max-h-56 w-full rounded-xl bg-black object-contain"
                />
              </div>
            ) : deviceMediaState === 'missing' ? (
              <p className="rounded-xl border border-white/10 bg-[#050D22]/80 px-3.5 py-2.5 text-[11px] text-slate-400">
                Video binary is stored on device only. Publishing history and post links remain preserved.
              </p>
            ) : null}

            <PublishStatusCard
              job={selectedJob}
              retryingPlatform={retryingPlatform}
              youtubeUploadProgress={youtubeProgress}
              facebookUploadProgress={facebookProgress}
              instagramUploadProgress={instagramProgress}
              onRetryPlatform={handleRetryPlatform}
            />
          </div>
        </div>
      )}
    </div>
  );
}
