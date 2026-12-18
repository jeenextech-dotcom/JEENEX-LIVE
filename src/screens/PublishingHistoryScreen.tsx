import {useEffect, useMemo, useState} from 'react';
import {
  CalendarClock,
  Clapperboard,
  ExternalLink,
  Film,
  HardDrive,
  Loader2,
  Radio,
  RefreshCw,
  UploadCloud,
  X,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {DeviceThumbnailImg} from '../components/DeviceThumbnailImg';
import {PublishStatusCard} from '../components/PublishStatusCard';
import {getDeviceMediaRecord} from '../services/deviceMediaStorage';
import {
  formatDurationLabel,
  validateTemporaryMediaUrlClient,
} from '../services/mediaValidationService';
import type {FacebookUploadProgress} from '../services/facebookService';
import type {InstagramUploadProgress} from '../services/instagramService';
import {retryFailedPlatformsOnJob} from '../services/multiPlatformPublishService';
import {
  cancelPublishingJobViaBackend,
  reschedulePublishingJobViaBackend,
  retryPlatformThumbnailOnly,
} from '../services/publishingApiService';
import type {YouTubeUploadProgress} from '../services/youtubeService';
import type {
  AppScreen,
  HistorySessionItem,
  PlatformAccount,
  PlatformId,
} from '../types/app';
import type {PublishingJobRecord} from '../types/publishing';
import {
  DEFAULT_SCHEDULE_TIMEZONE,
  formatScheduledDateTime,
  getDefaultScheduleInputs,
  localDateTimeToUtcIso,
  SUPPORTED_TIMEZONES,
  utcIsoToLocalInputs,
  validateScheduledPublishTime,
} from '../utils/scheduleTimezone';

type ContentFilter =
  | 'all'
  | 'live_recording'
  | 'video'
  | 'short'
  | 'scheduled'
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
  {id: 'scheduled', label: 'Scheduled'},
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
  const [retryingThumbnailPlatform, setRetryingThumbnailPlatform] = useState<
    'youtube' | 'facebook' | null
  >(null);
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
      if (filter === 'scheduled') {
        return (
          job.overallStatus === 'scheduled' ||
          job.overallStatus === 'reminder_pending' ||
          Object.values(job.platformStatuses).some(
            (st) => st === 'scheduled' || st === 'reminder_pending'
          )
        );
      }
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
  const [rescheduleTarget, setRescheduleTarget] = useState<PublishingJobRecord | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleTime, setRescheduleTime] = useState('');
  const [rescheduleTimezone, setRescheduleTimezone] = useState(DEFAULT_SCHEDULE_TIMEZONE);
  const [rescheduleMode, setRescheduleMode] = useState<'auto' | 'reminder'>('auto');
  const [rescheduleMediaUrl, setRescheduleMediaUrl] = useState('');
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);
  const [isRescheduling, setIsRescheduling] = useState(false);

  const openRescheduleModal = (job: PublishingJobRecord) => {
    const tz = job.scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE;
    let date = '';
    let time = '';
    if (job.scheduledAt) {
      try {
        const parsed = utcIsoToLocalInputs(job.scheduledAt, tz);
        date = parsed.date;
        time = parsed.time;
      } catch {
        // fallback below
      }
    }
    if (!date || !time) {
      const def = getDefaultScheduleInputs(tz, 60);
      date = def.date;
      time = def.time;
    }
    const existingUrl = job.videoFileReference.temporaryMediaUrl ?? '';
    const hasLocalDeviceSource = Boolean(
      job.videoFileReference.storageProvider === 'local_device_reference' &&
        job.videoFileReference.deviceMediaId
    );
    const mode: 'auto' | 'reminder' =
      job.instagramScheduleFallback ??
      (existingUrl || hasLocalDeviceSource ? 'auto' : 'reminder');

    setRescheduleTarget(job);
    setRescheduleDate(date);
    setRescheduleTime(time);
    setRescheduleTimezone(tz);
    setRescheduleMode(mode);
    setRescheduleMediaUrl(existingUrl);
    setRescheduleError(null);
  };

  const handleConfirmReschedule = async () => {
    if (!rescheduleTarget || isRescheduling) return;
    setRescheduleError(null);

    let scheduledAtIso: string;
    try {
      scheduledAtIso = localDateTimeToUtcIso(
        rescheduleDate,
        rescheduleTime,
        rescheduleTimezone
      );
    } catch (err) {
      setRescheduleError(
        err instanceof Error ? err.message : 'Enter a valid date and time.'
      );
      return;
    }

    const timeCheck = validateScheduledPublishTime(scheduledAtIso, {
      hasInstagram: true,
    });
    if (!timeCheck.valid) {
      setRescheduleError(timeCheck.errors[0] ?? 'Select a future scheduled time.');
      return;
    }

    const hasLocalDeviceSource = Boolean(
      rescheduleTarget.videoFileReference.storageProvider === 'local_device_reference' &&
        rescheduleTarget.videoFileReference.deviceMediaId
    );

    if (rescheduleMode === 'auto') {
      if (rescheduleMediaUrl.trim()) {
        const urlCheck = validateTemporaryMediaUrlClient(rescheduleMediaUrl);
        if (!urlCheck.valid) {
          setRescheduleError(
            urlCheck.reason ??
              'Enter a valid public HTTPS video URL or leave blank to use your saved device video.'
          );
          return;
        }
      } else if (!hasLocalDeviceSource) {
        setRescheduleError(
          'Public HTTPS video URL is required for Auto Publish when no device video is stored, or switch to Scheduled Reminder.'
        );
        return;
      }
    }

    setIsRescheduling(true);
    try {
      const updated = await reschedulePublishingJobViaBackend(rescheduleTarget.jobId, {
        scheduledAt: scheduledAtIso,
        scheduleTimezone: rescheduleTimezone,
        instagramScheduleFallback: rescheduleMode,
        temporaryMediaUrl:
          rescheduleMode === 'auto' ? rescheduleMediaUrl.trim() || null : null,
      });
      onJobUpdated(updated);
      if (selectedJob?.jobId === updated.jobId) {
        setSelectedJob(updated);
      }
      setRescheduleTarget(null);
      onNotify(
        `Instagram Reel rescheduled for ${formatScheduledDateTime(
          scheduledAtIso,
          rescheduleTimezone
        )}`
      );
    } catch (error) {
      setRescheduleError(
        error instanceof Error
          ? error.message
          : 'Unable to reschedule Instagram Reel.'
      );
    } finally {
      setIsRescheduling(false);
    }
  };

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
        onInstagramThumbnailWarning: onNotify,
      });
      onJobUpdated(updated);
      setSelectedJob(updated);
      onNotify(`Retried ${platform} publishing`);
    } finally {
      setRetryingPlatform(null);
    }
  };

  const handleRetryThumbnailOnly = async (
    job: PublishingJobRecord,
    platform: 'youtube' | 'facebook'
  ) => {
    setRetryingThumbnailPlatform(platform);
    try {
      const outcome = await retryPlatformThumbnailOnly({
        userId: job.userId,
        job,
        platform,
      });
      onJobUpdated(outcome.job);
      setSelectedJob(outcome.job);
      onNotify(
        outcome.uploaded
          ? `Thumbnail applied to ${platform === 'youtube' ? 'YouTube' : 'Facebook'} without re-uploading video`
          : outcome.warningMessage || `Thumbnail retry failed on ${platform}`
      );
    } catch (error) {
      onNotify(
        error instanceof Error
          ? error.message
          : `Unable to retry ${platform} thumbnail.`
      );
    } finally {
      setRetryingThumbnailPlatform(null);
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
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="relative h-14 w-20 shrink-0 overflow-hidden rounded-xl border border-white/10 bg-[#050C22]">
                      <DeviceThumbnailImg
                        mediaId={job.thumbnailReference?.deviceMediaId}
                        userId={job.userId}
                        alt={displayTitle}
                        className="h-full w-full object-cover"
                        fallbackIconClassName="h-4 w-4 text-cyan-300"
                      />
                    </div>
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
                    {job.scheduledAt &&
                      (job.overallStatus === 'scheduled' ||
                        job.overallStatus === 'reminder_pending' ||
                        job.platformStatuses.instagram === 'scheduled' ||
                        job.platformStatuses.instagram === 'reminder_pending') && (
                        <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-orange-200">
                          <CalendarClock className="h-3 w-3 text-[#FF6A00]" aria-hidden="true" />
                          {job.overallStatus === 'reminder_pending' ? 'Reminder: ' : 'Scheduled: '}
                          {formatScheduledDateTime(
                            job.scheduledAt,
                            job.scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE
                          )}
                        </p>
                      )}
                      </div>
                  </div>

                  <span
                    className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold capitalize ${
                      job.overallStatus === 'published'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/35'
                        : job.overallStatus === 'scheduled'
                          ? 'bg-[#FF6A00]/20 text-orange-200 border border-[#FF6A00]/35'
                          : job.overallStatus === 'reminder_pending'
                            ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/35'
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

                  {job.instagramContent.enabled &&
                    (job.platformStatuses.instagram === 'scheduled' ||
                      job.platformStatuses.instagram === 'reminder_pending' ||
                      (job.platformStatuses.instagram === 'failed' &&
                        Boolean(job.scheduledAt))) && (
                      <button
                        type="button"
                        onClick={() => openRescheduleModal(job)}
                        className="btn-studio-blue inline-flex h-9 items-center justify-center gap-1 rounded-xl px-3 text-xs font-bold cursor-pointer"
                      >
                        <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                        Reschedule
                      </button>
                    )}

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
                {item.thumbnailDeviceMediaId || item.thumbnailUrl ? (
                  <div className="h-14 w-20 shrink-0 overflow-hidden rounded-xl bg-[#040B1D]">
                    <DeviceThumbnailImg
                      mediaId={item.thumbnailDeviceMediaId}
                      fallbackUrl={item.thumbnailUrl}
                      alt={item.title}
                      className="h-full w-full object-cover"
                      fallbackIconClassName="h-5 w-5 text-[#FF6A00]"
                    />
                  </div>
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
              retryingThumbnailPlatform={retryingThumbnailPlatform}
              youtubeUploadProgress={youtubeProgress}
              facebookUploadProgress={facebookProgress}
              instagramUploadProgress={instagramProgress}
              onRetryPlatform={handleRetryPlatform}
              onRetryThumbnailOnly={handleRetryThumbnailOnly}
            />

            {selectedJob.instagramContent.enabled &&
              (selectedJob.platformStatuses.instagram === 'scheduled' ||
                selectedJob.platformStatuses.instagram === 'reminder_pending' ||
                (selectedJob.platformStatuses.instagram === 'failed' &&
                  Boolean(selectedJob.scheduledAt))) && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => openRescheduleModal(selectedJob)}
                    className="btn-studio-blue inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-bold cursor-pointer"
                  >
                    <CalendarClock className="h-4 w-4" aria-hidden="true" />
                    Reschedule Instagram Reel
                  </button>
                </div>
              )}
          </div>
        </div>
      )}

      {/* Reschedule Instagram Reel Modal */}
      {rescheduleTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-md sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reschedule-ig-modal-title"
        >
          <div className="studio-glass max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl p-5 text-slate-100 shadow-2xl sm:rounded-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="reschedule-ig-modal-title"
                  className="font-display text-base font-bold text-white"
                >
                  Reschedule Instagram Reel
                </h2>
                <p className="text-xs text-slate-400">
                  Update Date, Time (IST default), or HTTPS video URL
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRescheduleTarget(null)}
                aria-label="Close reschedule modal"
                className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-300">
                  Date
                </label>
                <input
                  type="date"
                  value={rescheduleDate}
                  onChange={(e) => setRescheduleDate(e.target.value)}
                  className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-300">
                  Time
                </label>
                <input
                  type="time"
                  value={rescheduleTime}
                  onChange={(e) => setRescheduleTime(e.target.value)}
                  className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-300">
                  Time Zone
                </label>
                <select
                  value={rescheduleTimezone}
                  onChange={(e) => setRescheduleTimezone(e.target.value)}
                  className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs cursor-pointer"
                >
                  {SUPPORTED_TIMEZONES.map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#030714] p-1">
              <button
                type="button"
                onClick={() => setRescheduleMode('auto')}
                className={`h-8 rounded-lg px-2 text-[11px] font-bold cursor-pointer ${
                  rescheduleMode === 'auto'
                    ? 'bg-gradient-to-r from-[#FF6A00] to-[#FF8533] text-white'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                Auto Publish
              </button>
              <button
                type="button"
                onClick={() => setRescheduleMode('reminder')}
                className={`h-8 rounded-lg px-2 text-[11px] font-bold cursor-pointer ${
                  rescheduleMode === 'reminder'
                    ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/40'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                Scheduled Reminder
              </button>
            </div>

            {rescheduleMode === 'auto' && (
              <div>
                <label className="block text-[11px] font-semibold text-slate-300">
                  Optional Public HTTPS MP4/MOV Video URL
                </label>
                <input
                  type="url"
                  value={rescheduleMediaUrl}
                  onChange={(e) => setRescheduleMediaUrl(e.target.value)}
                  placeholder="https://cdn.example.com/reels/my_reel.mp4 (leave blank to use saved device video)"
                  className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs"
                />
              </div>
            )}

            {rescheduleError && (
              <p role="alert" className="text-xs font-semibold text-rose-300">
                {rescheduleError}
              </p>
            )}

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={isRescheduling}
                onClick={() => setRescheduleTarget(null)}
                className="h-10 flex-1 rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-bold text-slate-200 hover:bg-white/10 disabled:opacity-60 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isRescheduling}
                onClick={() => void handleConfirmReschedule()}
                className="btn-studio-orange inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold disabled:opacity-60 cursor-pointer"
              >
                {isRescheduling ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Saving...
                  </>
                ) : (
                  'Save Schedule'
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
