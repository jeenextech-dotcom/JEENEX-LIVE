import {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clapperboard,
  ExternalLink,
  Film,
  HardDrive,
  Loader2,
  MoreVertical,
  Radio,
  RefreshCw,
  Send,
  Trash2,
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
  clearPublishingHistoryViaBackend,
  deletePublishingJobViaBackend,
  publishScheduledJobNowViaBackend,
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
import {
  canPublishScheduledJobNow,
  filterRetryablePlatforms,
  formatOverallJobStatusLabel,
  formatShortPlatformStatusLabel,
  getImmediatePublishTargetPlatforms,
  isJobProtectedFromHistoryDeletion,
} from '../utils/publishingJobState';

type ContentFilter =
  | 'all'
  | 'published'
  | 'scheduled'
  | 'video'
  | 'short'
  | 'live_recording'
  | 'draft'
  | 'failed';

interface PublishingHistoryScreenProps {
  jobs: PublishingJobRecord[];
  liveHistory: HistorySessionItem[];
  platforms: Record<PlatformId, PlatformAccount>;
  onJobUpdated: (job: PublishingJobRecord) => void;
  onJobsDeleted?: (deletedJobIds: string[]) => void;
  onRefreshJobs?: () => Promise<void> | void;
  onResumeDraft: (job: PublishingJobRecord) => void;
  onNavigate: (screen: AppScreen) => void;
  onNotify: (msg: string) => void;
}

const FILTER_TABS: Array<{id: ContentFilter; label: string}> = [
  {id: 'all', label: 'All'},
  {id: 'published', label: 'Published'},
  {id: 'scheduled', label: 'Scheduled'},
  {id: 'video', label: 'Videos'},
  {id: 'short', label: 'Shorts / Reels'},
  {id: 'live_recording', label: 'Live Replays'},
  {id: 'draft', label: 'Drafts'},
  {id: 'failed', label: 'Attention'},
];

function matchesFilter(job: PublishingJobRecord, filter: ContentFilter): boolean {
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
}

export function PublishingHistoryScreen({
  jobs,
  liveHistory,
  platforms,
  onJobUpdated,
  onJobsDeleted,
  onRefreshJobs,
  onResumeDraft,
  onNavigate,
  onNotify,
}: PublishingHistoryScreenProps) {
  const [filter, setFilter] = useState<ContentFilter>('all');
  const [selectedJob, setSelectedJob] = useState<PublishingJobRecord | null>(null);
  const [isRefreshingHistory, setIsRefreshingHistory] = useState(false);
  const [retryingPlatform, setRetryingPlatform] = useState<PlatformId | null>(null);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [retryingThumbnailPlatform, setRetryingThumbnailPlatform] = useState<
    'youtube' | 'facebook' | null
  >(null);
  const [youtubeProgress, setYoutubeProgress] = useState<YouTubeUploadProgress | null>(null);
  const [facebookProgress, setFacebookProgress] = useState<FacebookUploadProgress | null>(null);
  const [instagramProgress, setInstagramProgress] = useState<InstagramUploadProgress | null>(null);
  const [devicePreviewUrl, setDevicePreviewUrl] = useState<string | null>(null);
  const [deviceMediaState, setDeviceMediaState] = useState<'idle' | 'found' | 'missing'>('idle');

  // Refresh latest backend job statuses whenever Publishing History opens.
  useEffect(() => {
    if (!onRefreshJobs) return;
    let active = true;
    setIsRefreshingHistory(true);
    void Promise.resolve(onRefreshJobs())
      .catch(() => undefined)
      .finally(() => {
        if (active) setIsRefreshingHistory(false);
      });
    return () => {
      active = false;
    };
  }, [onRefreshJobs]);

  const [publishingNowJobId, setPublishingNowJobId] = useState<string | null>(null);
  const publishNowInFlightRef = useRef<Set<string>>(new Set());
  const [publishNowFeedback, setPublishNowFeedback] = useState<
    Record<
      string,
      {
        tone: 'info' | 'success' | 'warning' | 'error';
        title: string;
        details: string[];
      }
    >
  >({});

  // Keep the open detail modal synced with the freshest record in jobs[].
  useEffect(() => {
    if (!selectedJob) return;
    if (publishingNowJobId === selectedJob.jobId) return;
    const latest = jobs.find((j) => j.jobId === selectedJob.jobId);
    if (latest && latest !== selectedJob) {
      setSelectedJob(latest);
    }
  }, [jobs, selectedJob, publishingNowJobId]);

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

  const filterCounts = useMemo(() => {
    const counts: Record<ContentFilter, number> = {
      all: jobs.length,
      published: 0,
      scheduled: 0,
      video: 0,
      short: 0,
      live_recording: 0,
      draft: 0,
      failed: 0,
    };
    for (const tab of FILTER_TABS) {
      if (tab.id !== 'all') {
        counts[tab.id] = jobs.filter((job) => matchesFilter(job, tab.id)).length;
      }
    }
    return counts;
  }, [jobs]);

  const filteredJobs = useMemo(
    () => jobs.filter((job) => matchesFilter(job, filter)),
    [filter, jobs]
  );

  const [cancellingJobId, setCancellingJobId] = useState<string | null>(null);
  const [cancelDialog, setCancelDialog] = useState<{
    step: 1 | 2;
    job: PublishingJobRecord;
  } | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<PublishingJobRecord | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleTime, setRescheduleTime] = useState('');
  const [rescheduleTimezone, setRescheduleTimezone] = useState(DEFAULT_SCHEDULE_TIMEZONE);
  const [rescheduleMode, setRescheduleMode] = useState<'auto' | 'reminder'>('auto');
  const [rescheduleMediaUrl, setRescheduleMediaUrl] = useState('');
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);
  const [isRescheduling, setIsRescheduling] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState<
    {mode: 'single'; job: PublishingJobRecord} | {mode: 'all'} | null
  >(null);
  const [isDeletingHistory, setIsDeletingHistory] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const deletableJobs = useMemo(
    () => jobs.filter((job) => !isJobProtectedFromHistoryDeletion(job)),
    [jobs]
  );
  const protectedJobCount = jobs.length - deletableJobs.length;

  // Lock background page scroll while any History modal/dialog is open on mobile.
  useEffect(() => {
    const anyOpen = Boolean(
      selectedJob || rescheduleTarget || deleteDialog || cancelDialog
    );
    if (!anyOpen || typeof document === 'undefined') return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [selectedJob, rescheduleTarget, deleteDialog, cancelDialog]);

  // Close topmost modal on Escape (never auto-dismiss or cancel the cancel-confirmation dialog).
  useEffect(() => {
    const anyOpen = Boolean(
      selectedJob || rescheduleTarget || deleteDialog || cancelDialog
    );
    if (!anyOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (cancelDialog) {
        return;
      }
      if (deleteDialog && !isDeletingHistory) {
        setDeleteDialog(null);
        setDeleteError(null);
      } else if (rescheduleTarget && !isRescheduling) {
        setRescheduleTarget(null);
      } else if (selectedJob && publishingNowJobId !== selectedJob.jobId) {
        setSelectedJob(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectedJob,
    rescheduleTarget,
    deleteDialog,
    cancelDialog,
    isDeletingHistory,
    isRescheduling,
    publishingNowJobId,
  ]);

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

  const formatPlatformDisplayName = (platform: PlatformId): string =>
    platform === 'youtube' ? 'YouTube' : platform === 'facebook' ? 'Facebook' : 'Instagram';

  const handlePublishNow = async (job: PublishingJobRecord) => {
    if (
      publishNowInFlightRef.current.has(job.jobId) ||
      publishingNowJobId === job.jobId ||
      !canPublishScheduledJobNow(job)
    ) {
      return;
    }

    const targets = getImmediatePublishTargetPlatforms(job);
    if (targets.length === 0) {
      onNotify('No pending scheduled platforms are available to publish.');
      return;
    }

    publishNowInFlightRef.current.add(job.jobId);
    setPublishingNowJobId(job.jobId);

    const targetNames = targets.map(formatPlatformDisplayName);
    const previousSnapshot = job;
    const optimisticStatuses = {...job.platformStatuses};
    for (const p of targets) {
      optimisticStatuses[p] = 'uploading';
    }
    const optimisticJob: PublishingJobRecord = {
      ...job,
      platformStatuses: optimisticStatuses,
      overallStatus: 'publishing',
    };
    setSelectedJob((prev) => (prev?.jobId === job.jobId ? optimisticJob : prev));
    setPublishNowFeedback((prev) => ({
      ...prev,
      [job.jobId]: {
        tone: 'info',
        title: 'Publishing immediately...',
        details: [
          `Cancelling pending schedule and publishing now to ${targetNames.join(', ')}.`,
        ],
      },
    }));

    try {
      const outcome = await publishScheduledJobNowViaBackend(job.jobId);
      const updated = outcome.job;
      onJobUpdated(updated);
      setSelectedJob((prev) => (prev?.jobId === updated.jobId ? updated : prev));

      const succeeded = outcome.results
        .filter((r) => r.status === 'published')
        .map((r) => formatPlatformDisplayName(r.platform));
      const failedEntries = outcome.results.filter((r) => r.status !== 'published');
      const tz = updated.scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE;

      if (updated.overallStatus === 'published') {
        const publishedLabel = updated.completedAt
          ? formatScheduledDateTime(updated.completedAt, tz)
          : formatScheduledDateTime(updated.updatedAt, tz);
        const platformsLabel =
          succeeded.length > 0 ? succeeded.join(', ') : targetNames.join(', ');
        setPublishNowFeedback((prev) => ({
          ...prev,
          [updated.jobId]: {
            tone: 'success',
            title: 'Published Now',
            details: [
              `Published to ${platformsLabel} at ${publishedLabel}. Pending schedule cancelled.`,
            ],
          },
        }));
        onNotify(`Published immediately to ${platformsLabel}.`);
      } else if (succeeded.length > 0 && failedEntries.length > 0) {
        const details = [
          `Succeeded: ${succeeded.join(', ')}`,
          ...failedEntries.map(
            (r) =>
              `Failed: ${formatPlatformDisplayName(r.platform)}${
                r.errorMessage ? ` — ${r.errorMessage}` : ''
              }`
          ),
        ];
        setPublishNowFeedback((prev) => ({
          ...prev,
          [updated.jobId]: {
            tone: 'warning',
            title: 'Partially Published — Action Needed',
            details,
          },
        }));
        onNotify(
          `Published to ${succeeded.join(', ')}; failed on ${failedEntries
            .map((r) => formatPlatformDisplayName(r.platform))
            .join(', ')}.`
        );
      } else {
        const details =
          failedEntries.length > 0
            ? failedEntries.map(
                (r) =>
                  `${formatPlatformDisplayName(r.platform)}: ${
                    r.errorMessage || 'Publishing failed.'
                  }`
              )
            : ['Publishing failed. Check platform status details below.'];
        setPublishNowFeedback((prev) => ({
          ...prev,
          [updated.jobId]: {
            tone: 'error',
            title: 'Publish Now Failed',
            details,
          },
        }));
        onNotify(
          `Publish Now failed on ${
            failedEntries.map((r) => formatPlatformDisplayName(r.platform)).join(', ') ||
            targetNames.join(', ')
          }.`
        );
      }
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : 'Unable to publish this scheduled Reel right now.';
      setSelectedJob((prev) =>
        prev?.jobId === previousSnapshot.jobId ? previousSnapshot : prev
      );
      setPublishNowFeedback((prev) => ({
        ...prev,
        [job.jobId]: {
          tone: 'error',
          title: 'Could Not Start Immediate Publish',
          details: [msg],
        },
      }));
      onNotify(msg);
      if (onRefreshJobs) {
        void Promise.resolve(onRefreshJobs()).catch(() => undefined);
      }
    } finally {
      publishNowInFlightRef.current.delete(job.jobId);
      setPublishingNowJobId((curr) => (curr === job.jobId ? null : curr));
    }
  };

  const handleRetryPlatform = async (
    job: PublishingJobRecord,
    platform: PlatformId
  ) => {
    const allowed = filterRetryablePlatforms(job, [platform], {
      allowInFlightOrPending: true,
    });
    if (allowed.length === 0) {
      onNotify(`${platform} has already succeeded and will not be republished.`);
      return;
    }

    setRetryingPlatform(platform);
    setRetryingJobId(job.jobId);
    if (platform === 'youtube') setYoutubeProgress(null);
    if (platform === 'facebook') setFacebookProgress(null);
    if (platform === 'instagram') setInstagramProgress(null);
    try {
      const updated = await retryFailedPlatformsOnJob(job, allowed, platforms, {
        onYouTubeProgress: setYoutubeProgress,
        onYouTubeThumbnailWarning: onNotify,
        onFacebookProgress: setFacebookProgress,
        onFacebookThumbnailWarning: () => undefined,
        onInstagramProgress: setInstagramProgress,
        onInstagramThumbnailWarning: onNotify,
      });
      onJobUpdated(updated);
      setSelectedJob((prev) => (prev?.jobId === updated.jobId ? updated : prev));
      onNotify(`Retried ${platform} publishing`);
    } catch (error) {
      onNotify(
        error instanceof Error
          ? error.message
          : `Unable to retry ${platform} publishing.`
      );
    } finally {
      setRetryingPlatform(null);
      setRetryingJobId(null);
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

  const openCancelConfirmation = (job: PublishingJobRecord) => {
    if (cancellingJobId) return;
    setCancelError(null);
    setCancelDialog({step: 1, job});
  };

  const handleConfirmCancelJob = async () => {
    if (!cancelDialog || cancelDialog.step !== 2 || cancellingJobId) return;
    const targetJob = cancelDialog.job;
    setCancelError(null);
    setCancellingJobId(targetJob.jobId);
    try {
      const cancelled = await cancelPublishingJobViaBackend(targetJob.jobId);
      if (!cancelled) {
        throw new Error(
          'Unable to confirm cancellation with the backend. Your scheduled post has not been cancelled.'
        );
      }
      onJobUpdated(cancelled);
      if (selectedJob?.jobId === cancelled.jobId) {
        setSelectedJob(cancelled);
      }
      setCancelDialog(null);
      setCancelError(null);
      onNotify('Scheduled publishing job cancelled. Publishing history preserved.');
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Unable to cancel publishing job.';
      setCancelError(msg);
      onNotify(msg);
    } finally {
      setCancellingJobId(null);
    }
  };

  const handleConfirmDeleteHistory = async () => {
    if (!deleteDialog || isDeletingHistory) return;
    setDeleteError(null);
    setIsDeletingHistory(true);
    try {
      if (deleteDialog.mode === 'single') {
        const targetJob = deleteDialog.job;
        const result = await deletePublishingJobViaBackend(targetJob.jobId);
        if (!result) {
          throw new Error(
            'Sign in and connect to the backend service to delete history and cloud media.'
          );
        }
        onJobsDeleted?.([result.deletedJobId]);
        if (selectedJob?.jobId === result.deletedJobId) {
          setSelectedJob(null);
        }
        setDeleteDialog(null);
        onNotify(
          result.deletedCloudObjects > 0
            ? `Deleted history item and ${result.deletedCloudObjects} cloud media file(s).`
            : 'History item deleted.'
        );
      } else {
        const result = await clearPublishingHistoryViaBackend();
        if (!result) {
          throw new Error(
            'Sign in and connect to the backend service to clear history and cloud media.'
          );
        }
        if (result.deletedJobIds.length > 0) {
          onJobsDeleted?.(result.deletedJobIds);
          if (selectedJob && result.deletedJobIds.includes(selectedJob.jobId)) {
            setSelectedJob(null);
          }
        }
        setDeleteDialog(null);
        const parts: string[] = [
          `Cleared ${result.deletedJobIds.length} history item(s)`,
        ];
        if (result.deletedCloudObjects > 0) {
          parts.push(`removed ${result.deletedCloudObjects} cloud media file(s)`);
        }
        if (result.skippedProtectedCount > 0) {
          parts.push(
            `preserved ${result.skippedProtectedCount} active scheduled job(s)`
          );
        }
        if (result.failedJobIds.length > 0) {
          parts.push(`${result.failedJobIds.length} item(s) could not be deleted`);
        }
        onNotify(`${parts.join(' · ')}.`);
      }
    } catch (error) {
      setDeleteError(
        error instanceof Error
          ? error.message
          : 'Unable to delete publishing history.'
      );
    } finally {
      setIsDeletingHistory(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Glowing Hero Header & Quick Create Actions */}
      <section className="studio-hero-banner-blue rounded-[22px] p-5">
        <img
          src="/src/assets/images/cinema_grading_suite_1796795141617.jpg"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 h-full w-3/5 object-cover opacity-28 mix-blend-screen"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-10 right-8 h-28 w-44 rounded-full bg-[#FF6A00]/38 blur-2xl"
        />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-sky-400/15 text-white ring-1 ring-sky-200/30 shadow-[0_0_20px_rgba(56,189,248,0.42)]">
              <Film className="h-6 w-6" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-display text-xl font-extrabold text-white">
                Publishing <span className="text-[#FFB020]">History</span>
              </h2>
              <p className="text-xs text-slate-200/85">
                Videos, Shorts/Reels, scheduled posts &amp; drafts
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onRefreshJobs && (
              <button
                type="button"
                disabled={isRefreshingHistory}
                onClick={() => {
                  setIsRefreshingHistory(true);
                  void Promise.resolve(onRefreshJobs())
                    .catch(() => undefined)
                    .finally(() => setIsRefreshingHistory(false));
                }}
                aria-label="Refresh publishing history"
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-3 text-xs font-bold text-white backdrop-blur-xs hover:bg-white/20 disabled:opacity-60 whitespace-nowrap cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isRefreshingHistory ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                Refresh
              </button>
            )}
            <button
              type="button"
              disabled={deletableJobs.length === 0 || isDeletingHistory}
              onClick={() => {
                setDeleteError(null);
                setDeleteDialog({mode: 'all'});
              }}
              aria-label="Clear publishing history"
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-rose-300/45 bg-rose-500/20 px-3 text-xs font-bold text-rose-50 backdrop-blur-xs hover:bg-rose-500/35 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Clear History
            </button>
            <button
              type="button"
              onClick={() => onNavigate('upload_video')}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-4 text-xs font-bold text-white backdrop-blur-xs hover:bg-white/20 whitespace-nowrap cursor-pointer"
            >
              <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
              New Video
            </button>
            <button
              type="button"
              onClick={() => onNavigate('upload_shorts')}
              className="btn-studio-orange inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-bold whitespace-nowrap cursor-pointer"
            >
              <Clapperboard className="h-3.5 w-3.5" aria-hidden="true" />
              New Short / Reel
            </button>
          </div>
        </div>
      </section>

      {/* Filter Pills */}
      <div className="flex flex-wrap gap-2">
        {FILTER_TABS.map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`h-9 rounded-full px-3.5 text-xs font-bold transition-all whitespace-nowrap cursor-pointer tabular-nums ${
                active
                  ? 'bg-gradient-to-r from-[#FF7B00] to-[#FF4D00] text-white shadow-[0_6px_16px_rgba(255,106,0,0.4)]'
                  : 'border border-white/20 bg-[#0D1C3D]/85 text-slate-100 hover:border-[#FF8533]/60 hover:text-white'
              }`}
            >
              {tab.label} ({filterCounts[tab.id]})
            </button>
          );
        })}
      </div>

      {/* Publishing Jobs List — Crisp White Mockup Cards */}
      {filteredJobs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#CBD5E1] bg-white p-8 text-center">
          <Film className="mx-auto mb-3 h-10 w-10 text-[#FF6A00]" aria-hidden="true" />
          <p className="font-display text-sm font-bold text-[#0A162E]">
            No items match &ldquo;{FILTER_TABS.find((t) => t.id === filter)?.label}&rdquo;
          </p>
          <p className="mt-1 text-xs text-[#64748B]">
            Upload a video, create a Short/Reel, or finish a Live session to track publishing here.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
          {filteredJobs.map((job) => {
            const displayTitle =
              job.youtubeContent.title ||
              job.facebookContent.title ||
              job.instagramContent.caption.slice(0, 50) ||
              job.videoFileReference.fileName;

            const displayDateIso = job.scheduledAt ?? job.completedAt ?? job.createdAt;
            const hasDeviceStorageRef = Boolean(job.videoFileReference.deviceMediaId);

            const statusBadgeClass =
              job.overallStatus === 'published'
                ? 'bg-[#16A34A] text-white'
                : job.overallStatus === 'scheduled'
                  ? 'bg-[#2563EB] text-white'
                  : job.overallStatus === 'reminder_pending'
                    ? 'bg-[#0284C7] text-white'
                    : job.overallStatus === 'failed' ||
                        job.overallStatus === 'partial_failed'
                      ? 'bg-[#DC2626] text-white'
                      : job.overallStatus === 'integration_pending'
                        ? 'bg-[#D97706] text-white'
                        : 'bg-[#E2E8F0] text-[#0A162E]';

            return (
              <article
                key={job.jobId}
                className="flex flex-col justify-between rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-[0_2px_10px_rgba(10,22,46,0.05)] transition hover:border-[#FF6A00]/45 space-y-3"
              >
                <div className="flex items-start gap-3">
                  {/* Thumbnail + Duration badge */}
                  <button
                    type="button"
                    onClick={() => setSelectedJob(job)}
                    className="relative h-16 w-24 shrink-0 overflow-hidden rounded-xl border border-[#E2E8F0] bg-[#0A162E] cursor-pointer"
                    aria-label={`Inspect ${displayTitle}`}
                  >
                    <DeviceThumbnailImg
                      mediaId={job.thumbnailReference?.deviceMediaId}
                      userId={job.userId}
                      videoMediaId={job.videoFileReference.deviceMediaId}
                      videoFallbackUrl={job.videoFileReference.temporaryMediaUrl}
                      alt={displayTitle}
                      className="h-full w-full object-cover"
                      fallbackIconClassName="h-5 w-5 text-orange-300"
                    />
                    <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[9px] font-bold text-white tabular-nums">
                      {formatDurationLabel(job.videoFileReference.durationSeconds)}
                    </span>
                  </button>

                  {/* Main Details */}
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="truncate font-display text-sm font-bold text-[#0A162E] sm:text-[15px]">
                        {displayTitle}
                      </h3>
                      <button
                        type="button"
                        onClick={() => setSelectedJob(job)}
                        aria-label={`Details for ${displayTitle}`}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0A162E] cursor-pointer"
                      >
                        <MoreVertical className="h-4.5 w-4.5" aria-hidden="true" />
                      </button>
                    </div>

                    {/* Separate Per-Platform Statuses + Overall Status Badge */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(['youtube', 'facebook', 'instagram'] as PlatformId[]).map(
                        (pid) => {
                          const st = job.platformStatuses[pid];
                          if (st === 'not_selected') return null;
                          const url = job.publishedUrls[pid];
                          const toneClass =
                            st === 'published'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : st === 'scheduled' || st === 'reminder_pending'
                                ? 'border-blue-200 bg-blue-50 text-blue-700'
                                : st === 'failed'
                                  ? 'border-rose-200 bg-rose-50 text-rose-700'
                                  : st === 'integration_pending'
                                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                                    : 'border-slate-200 bg-slate-50 text-slate-600';
                          const content = (
                            <>
                              <PlatformIcon platform={pid} size="sm" />
                              <span className="capitalize">{pid === 'youtube' ? 'YT' : pid === 'facebook' ? 'FB' : 'IG'}:</span>
                              <span>{formatShortPlatformStatusLabel(st)}</span>
                            </>
                          );
                          return url ? (
                            <a
                              key={pid}
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                              title={`Open ${pid}`}
                              className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-bold hover:opacity-85 ${toneClass}`}
                            >
                              {content}
                            </a>
                          ) : (
                            <span
                              key={pid}
                              title={`${pid}: ${formatShortPlatformStatusLabel(st)}`}
                              className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${toneClass}`}
                            >
                              {content}
                            </span>
                          );
                        }
                      )}

                      <span
                        className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${statusBadgeClass}`}
                      >
                        {formatOverallJobStatusLabel(job.overallStatus)}
                      </span>
                    </div>

                    <p className="truncate text-[11px] font-medium text-[#64748B] tabular-nums">
                      {job.sourceType.replace('_', ' ')} ·{' '}
                      {new Date(displayDateIso).toLocaleDateString('en-GB', {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                      })}
                      {' · '}
                      {new Date(displayDateIso).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </p>

                    {hasDeviceStorageRef && (
                      <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#475569]">
                        <HardDrive className="h-3 w-3 text-[#FF6A00]" aria-hidden="true" />
                        Saved on device storage
                      </p>
                    )}

                    {job.scheduledAt &&
                      (job.overallStatus === 'scheduled' ||
                        job.overallStatus === 'reminder_pending' ||
                        Object.values(job.platformStatuses).some(
                          (st) => st === 'scheduled' || st === 'reminder_pending'
                        )) && (
                        <p className="inline-flex items-center gap-1 text-[11px] font-bold text-[#2563EB]">
                          <CalendarClock className="h-3 w-3" aria-hidden="true" />
                          {job.overallStatus === 'reminder_pending' ? 'Reminder: ' : 'Scheduled: '}
                          {formatScheduledDateTime(
                            job.scheduledAt,
                            job.scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE
                          )}
                        </p>
                      )}
                  </div>
                </div>

                {/* Live links strip when published */}
                {Object.values(job.publishedUrls).some(Boolean) && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-[#F1F5F9] pt-2.5 text-[11px]">
                    {(['youtube', 'facebook', 'instagram'] as PlatformId[]).map((pid) => {
                      const url = job.publishedUrls[pid];
                      if (!url) return null;
                      return (
                        <a
                          key={pid}
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] px-2 py-0.5 font-bold capitalize text-[#0A162E] hover:border-[#FF6A00]/60"
                        >
                          {pid} <ExternalLink className="h-2.5 w-2.5 text-[#FF6A00]" />
                        </a>
                      );
                    })}
                  </div>
                )}

                {/* Action Row */}
                <div className="flex flex-wrap items-center gap-2 border-t border-[#E2E8F0] pt-3">
                  <button
                    type="button"
                    onClick={() => setSelectedJob(job)}
                    className="h-9 flex-1 rounded-xl border border-[#CBD5E1] bg-white px-3 text-xs font-bold text-[#0A162E] hover:bg-[#F8FAFC] cursor-pointer"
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
                        className="btn-studio-navy inline-flex h-9 items-center justify-center gap-1 rounded-xl px-3 text-xs font-bold cursor-pointer"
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
                      className="btn-studio-orange inline-flex h-9 flex-1 items-center justify-center gap-1 rounded-xl px-3 text-xs font-bold cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Retry Platforms
                    </button>
                  )}

                  {(job.overallStatus === 'scheduled' ||
                    job.overallStatus === 'reminder_pending' ||
                    job.overallStatus === 'failed') && (
                    <button
                      type="button"
                      disabled={cancellingJobId === job.jobId}
                      onClick={() => openCancelConfirmation(job)}
                      className="h-9 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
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

      {/* Past Live Broadcast Logs */}
      {(filter === 'all' || filter === 'live_recording') && liveHistory.length > 0 && (
        <section className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 font-display text-sm font-bold text-[#0A162E]">
              <Radio className="h-4 w-4 text-[#E53935]" aria-hidden="true" />
              Past Live Broadcast Logs
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="text-xs font-bold text-[#FF6A00] hover:underline cursor-pointer"
            >
              Open Full Broadcast Logs
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {liveHistory.slice(0, 3).map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-3 rounded-2xl border border-[#E2E8F0] bg-white p-3.5 shadow-[0_2px_8px_rgba(10,22,46,0.04)]"
              >
                {item.thumbnailDeviceMediaId || item.thumbnailUrl ? (
                  <div className="h-14 w-20 shrink-0 overflow-hidden rounded-xl bg-[#0A162E]">
                    <DeviceThumbnailImg
                      mediaId={item.thumbnailDeviceMediaId}
                      fallbackUrl={item.thumbnailUrl}
                      alt={item.title}
                      className="h-full w-full object-cover"
                      fallbackIconClassName="h-5 w-5 text-[#FF6A00]"
                    />
                  </div>
                ) : (
                  <span className="flex h-14 w-20 items-center justify-center rounded-xl bg-[#0A162E] text-[#FF6A00] shrink-0">
                    <Radio className="h-5 w-5" aria-hidden="true" />
                  </span>
                )}
                <div className="min-w-0 text-xs">
                  <p className="truncate font-bold text-[#0A162E]">{item.title}</p>
                  <p className="text-[#64748B] font-mono tabular-nums">
                    {item.date} · {item.duration}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Inspect / Retry / Delete Job Detail Modal (Portaled above mobile bottom nav) */}
      {selectedJob &&
        (() => {
          const isProtected = isJobProtectedFromHistoryDeletion(selectedJob);
          const detailModal = (
            <div
              className="fixed inset-0 z-[60] flex items-end justify-center overflow-hidden bg-[#020617]/78 px-0 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[calc(68px+env(safe-area-inset-bottom))] backdrop-blur-xs sm:items-center sm:px-4 sm:pt-4 lg:pb-4"
              role="dialog"
              aria-modal="true"
              aria-labelledby="job-detail-modal-title"
              onClick={(event) => {
                if (
                  event.target === event.currentTarget &&
                  publishingNowJobId !== selectedJob.jobId
                ) {
                  setSelectedJob(null);
                }
              }}
            >
              <div className="flex max-h-full min-h-0 w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-white text-[#0F172A] shadow-2xl sm:rounded-2xl">
                <div className="shrink-0 flex items-start justify-between gap-3 border-b border-[#E2E8F0] px-5 py-4 sm:px-6">
                  <div className="min-w-0">
                    <h2
                      id="job-detail-modal-title"
                      className="font-display text-lg font-extrabold text-[#0A162E] break-words"
                    >
                      {selectedJob.youtubeContent.title ||
                        selectedJob.facebookContent.title ||
                        selectedJob.videoFileReference.fileName}
                    </h2>
                    <p className="text-xs text-[#64748B] truncate">
                      {selectedJob.sourceType.replace('_', ' ')} ·{' '}
                      {selectedJob.videoFileReference.fileName}
                    </p>
                    {selectedJob.overallStatus === 'published' &&
                      selectedJob.completedAt && (
                        <p className="mt-0.5 text-[11px] font-semibold text-emerald-700">
                          Published:{' '}
                          {formatScheduledDateTime(
                            selectedJob.completedAt,
                            selectedJob.scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE
                          )}
                        </p>
                      )}
                  </div>

                  <button
                    type="button"
                    disabled={publishingNowJobId === selectedJob.jobId}
                    onClick={() => setSelectedJob(null)}
                    aria-label="Close publishing detail modal"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0A162E] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y px-5 pt-4 pb-6 space-y-4 sm:px-6">
                  {deviceMediaState === 'found' && devicePreviewUrl ? (
                    <div className="rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2">
                      <p className="flex items-center gap-1.5 text-[11px] font-bold text-[#0A162E]">
                        <HardDrive className="h-3.5 w-3.5 text-[#FF6A00]" aria-hidden="true" />
                        Stored on this device (Browser IndexedDB)
                      </p>
                      <video
                        src={devicePreviewUrl}
                        controls
                        playsInline
                        className="max-h-56 w-full rounded-xl bg-black object-contain"
                      />
                    </div>
                  ) : (
                    <div className="flex items-center gap-3 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                      <div className="relative h-16 w-24 shrink-0 overflow-hidden rounded-xl border border-[#E2E8F0] bg-[#0A162E]">
                        <DeviceThumbnailImg
                          mediaId={selectedJob.thumbnailReference?.deviceMediaId}
                          userId={selectedJob.userId}
                          videoMediaId={selectedJob.videoFileReference.deviceMediaId}
                          videoFallbackUrl={selectedJob.videoFileReference.temporaryMediaUrl}
                          alt={
                            selectedJob.youtubeContent.title ||
                            selectedJob.facebookContent.title ||
                            selectedJob.videoFileReference.fileName
                          }
                          className="h-full w-full object-cover"
                          fallbackIconClassName="h-5 w-5 text-orange-300"
                        />
                      </div>
                      <p className="text-[11px] text-[#64748B]">
                        Video binary is stored on device only. Publishing history and post links remain preserved.
                      </p>
                    </div>
                  )}

                  {publishNowFeedback[selectedJob.jobId] &&
                    (() => {
                      const fb = publishNowFeedback[selectedJob.jobId]!;
                      const toneClasses =
                        fb.tone === 'success'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                          : fb.tone === 'warning'
                            ? 'border-amber-200 bg-amber-50 text-amber-900'
                            : fb.tone === 'error'
                              ? 'border-rose-200 bg-rose-50 text-rose-900'
                              : 'border-sky-200 bg-sky-50 text-sky-900';
                      return (
                        <div
                          role={fb.tone === 'error' ? 'alert' : 'status'}
                          className={`rounded-xl border px-3.5 py-2.5 text-xs space-y-1 ${toneClasses}`}
                        >
                          <p className="flex items-center gap-1.5 font-bold">
                            {fb.tone === 'info' && (
                              <Loader2
                                className="h-3.5 w-3.5 animate-spin shrink-0"
                                aria-hidden="true"
                              />
                            )}
                            {fb.tone === 'success' && (
                              <CheckCircle2
                                className="h-3.5 w-3.5 text-emerald-600 shrink-0"
                                aria-hidden="true"
                              />
                            )}
                            {(fb.tone === 'warning' || fb.tone === 'error') && (
                              <AlertTriangle
                                className="h-3.5 w-3.5 shrink-0"
                                aria-hidden="true"
                              />
                            )}
                            <span>{fb.title}</span>
                          </p>
                          <ul className="space-y-0.5 text-[11px] font-medium">
                            {fb.details.map((line, idx) => (
                              <li key={idx}>{line}</li>
                            ))}
                          </ul>
                        </div>
                      );
                    })()}

                  <PublishStatusCard
                    job={selectedJob}
                    retryingPlatform={
                      retryingJobId === selectedJob.jobId ? retryingPlatform : null
                    }
                    retryingThumbnailPlatform={retryingThumbnailPlatform}
                    youtubeUploadProgress={youtubeProgress}
                    facebookUploadProgress={facebookProgress}
                    instagramUploadProgress={instagramProgress}
                    onRetryPlatform={handleRetryPlatform}
                    onRetryThumbnailOnly={handleRetryThumbnailOnly}
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[#E2E8F0] pt-3">
                    {isProtected ? (
                      <p className="text-[11px] font-semibold text-[#475569]">
                        Active scheduled or publishing job — cancel before deleting from history.
                      </p>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteDialog({mode: 'single', job: selectedJob});
                        }}
                        className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                        Delete from History
                      </button>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      {(canPublishScheduledJobNow(selectedJob) ||
                        publishingNowJobId === selectedJob.jobId) && (
                        <button
                          type="button"
                          disabled={publishingNowJobId === selectedJob.jobId}
                          onClick={() => void handlePublishNow(selectedJob)}
                          className="btn-studio-orange inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-bold disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                        >
                          {publishingNowJobId === selectedJob.jobId ? (
                            <>
                              <Loader2
                                className="h-4 w-4 animate-spin"
                                aria-hidden="true"
                              />
                              Publishing Now...
                            </>
                          ) : (
                            <>
                              <Send className="h-4 w-4" aria-hidden="true" />
                              Publish Now
                            </>
                          )}
                        </button>
                      )}

                      {selectedJob.instagramContent.enabled &&
                        (selectedJob.platformStatuses.instagram === 'scheduled' ||
                          selectedJob.platformStatuses.instagram === 'reminder_pending' ||
                          (selectedJob.platformStatuses.instagram === 'failed' &&
                            Boolean(selectedJob.scheduledAt))) && (
                          <button
                            type="button"
                            disabled={publishingNowJobId === selectedJob.jobId}
                            onClick={() => openRescheduleModal(selectedJob)}
                            className="btn-studio-navy inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-bold disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                          >
                            <CalendarClock className="h-4 w-4" aria-hidden="true" />
                            Reschedule Instagram Reel
                          </button>
                        )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
          return typeof document !== 'undefined'
            ? createPortal(detailModal, document.body)
            : detailModal;
        })()}

      {/* Reschedule Instagram Reel Modal (Portaled above mobile bottom nav) */}
      {rescheduleTarget &&
        (() => {
          const rescheduleModal = (
            <div
              className="fixed inset-0 z-[60] flex items-end justify-center overflow-hidden bg-[#020617]/78 px-0 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[calc(68px+env(safe-area-inset-bottom))] backdrop-blur-xs sm:items-center sm:px-4 sm:pt-4 lg:pb-4"
              role="dialog"
              aria-modal="true"
              aria-labelledby="reschedule-ig-modal-title"
              onClick={(event) => {
                if (event.target === event.currentTarget && !isRescheduling) {
                  setRescheduleTarget(null);
                }
              }}
            >
              <div className="flex max-h-full min-h-0 w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-white text-[#0F172A] shadow-2xl sm:rounded-2xl">
                <div className="shrink-0 flex items-start justify-between gap-3 border-b border-[#E2E8F0] px-5 py-4">
                  <div>
                    <h2
                      id="reschedule-ig-modal-title"
                      className="font-display text-base font-extrabold text-[#0A162E]"
                    >
                      {rescheduleTarget.instagramContent.enabled
                        ? 'Reschedule Instagram Reel'
                        : 'Reschedule Scheduled Post'}
                    </h2>
                    <p className="text-xs text-[#64748B]">
                      Update Date, Time (IST default), or HTTPS video URL
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRescheduleTarget(null)}
                    aria-label="Close reschedule modal"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0A162E] cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y px-5 pt-4 pb-5 space-y-4">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div>
                      <label className="block text-[11px] font-bold text-[#0A162E]">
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
                      <label className="block text-[11px] font-bold text-[#0A162E]">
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
                      <label className="block text-[11px] font-bold text-[#0A162E]">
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

                  <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#0A162E] p-1">
                    <button
                      type="button"
                      onClick={() => setRescheduleMode('auto')}
                      className={`h-8 rounded-lg px-2 text-[11px] font-bold cursor-pointer ${
                        rescheduleMode === 'auto'
                          ? 'bg-[#FF6A00] text-white'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      Auto Publish
                    </button>
                    <button
                      type="button"
                      onClick={() => setRescheduleMode('reminder')}
                      className={`h-8 rounded-lg px-2 text-[11px] font-bold cursor-pointer ${
                        rescheduleMode === 'reminder'
                          ? 'bg-white text-[#0A162E]'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      Scheduled Reminder
                    </button>
                  </div>

                  {rescheduleMode === 'auto' && (
                    <div>
                      <label className="block text-[11px] font-bold text-[#0A162E]">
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
                    <p role="alert" className="text-xs font-semibold text-rose-600">
                      {rescheduleError}
                    </p>
                  )}

                  <div className="flex items-center gap-2.5 pt-1">
                    <button
                      type="button"
                      disabled={isRescheduling}
                      onClick={() => setRescheduleTarget(null)}
                      className="h-10 flex-1 rounded-xl border border-[#CBD5E1] bg-white px-3 text-xs font-bold text-[#0A162E] hover:bg-[#F8FAFC] disabled:opacity-60 cursor-pointer"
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
            </div>
          );
          return typeof document !== 'undefined'
            ? createPortal(rescheduleModal, document.body)
            : rescheduleModal;
        })()}

      {/* Delete / Clear History Confirmation Dialog */}
      {deleteDialog &&
        (() => {
          const confirmModal = (
            <div
              className="fixed inset-0 z-[70] flex items-center justify-center overflow-hidden bg-[#020617]/80 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[calc(68px+env(safe-area-inset-bottom)+0.75rem)] backdrop-blur-xs lg:pb-4"
              role="dialog"
              aria-modal="true"
              aria-labelledby="delete-history-modal-title"
              onClick={(event) => {
                if (event.target === event.currentTarget && !isDeletingHistory) {
                  setDeleteDialog(null);
                  setDeleteError(null);
                }
              }}
            >
              <div className="flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-3xl bg-white p-5 text-[#0F172A] shadow-2xl space-y-4">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-600">
                    <AlertTriangle className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h2
                      id="delete-history-modal-title"
                      className="font-display text-base font-extrabold text-[#0A162E]"
                    >
                      {deleteDialog.mode === 'single'
                        ? 'Delete History Item?'
                        : 'Clear Publishing History?'}
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-[#475569]">
                      {deleteDialog.mode === 'single' ? (
                        <>
                          This permanently deletes this history record and its associated media files from Cloudflare R2. Posts already published on YouTube, Facebook, or Instagram will not be removed.
                        </>
                      ) : (
                        <>
                          This permanently deletes{' '}
                          <span className="font-bold text-[#0A162E]">
                            {deletableJobs.length}
                          </span>{' '}
                          completed or inactive history item(s) and their associated media files from Cloudflare R2.
                          {protectedJobCount > 0 && (
                            <>
                              {' '}
                              <span className="font-bold text-[#0A162E]">
                                {protectedJobCount}
                              </span>{' '}
                              active scheduled or publishing job(s) will be kept safe and not deleted.
                            </>
                          )}
                        </>
                      )}
                    </p>
                  </div>
                </div>

                {deleteError && (
                  <p
                    role="alert"
                    className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700"
                  >
                    {deleteError}
                  </p>
                )}

                <div className="flex items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={isDeletingHistory}
                    onClick={() => {
                      setDeleteDialog(null);
                      setDeleteError(null);
                    }}
                    className="h-10 flex-1 rounded-xl border border-[#CBD5E1] bg-white px-3 text-xs font-bold text-[#0A162E] hover:bg-[#F8FAFC] disabled:opacity-60 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isDeletingHistory}
                    onClick={() => void handleConfirmDeleteHistory()}
                    className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-3 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-60 cursor-pointer"
                  >
                    {isDeletingHistory ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        Deleting...
                      </>
                    ) : (
                      <>
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        {deleteDialog.mode === 'single' ? 'Delete Item' : 'Clear History'}
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          );
          return typeof document !== 'undefined'
            ? createPortal(confirmModal, document.body)
            : confirmModal;
        })()}

      {/* Scheduled Post Double-Confirmation Cancel Dialog (no backdrop-click or Escape dismiss) */}
      {cancelDialog &&
        (() => {
          const targetJob = cancelDialog.job;
          const dialogTitle =
            targetJob.youtubeContent.title ||
            targetJob.facebookContent.title ||
            targetJob.instagramContent.caption?.slice(0, 60) ||
            targetJob.videoFileReference.fileName;
          const activePlatforms = (['youtube', 'facebook', 'instagram'] as PlatformId[]).filter(
            (pid) => targetJob.platformStatuses[pid] !== 'not_selected'
          );
          const isCancelling = cancellingJobId === targetJob.jobId;
          const cancelModal = (
            <div
              className="fixed inset-0 z-[75] flex items-center justify-center overflow-hidden bg-[#020617]/82 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[calc(68px+env(safe-area-inset-bottom)+0.75rem)] backdrop-blur-xs lg:pb-4"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="cancel-scheduled-modal-title"
            >
              <div className="flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-3xl bg-white text-[#0F172A] shadow-2xl">
                <div className="shrink-0 flex items-start justify-between gap-3 border-b border-[#E2E8F0] px-5 py-4">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-600">
                      <AlertTriangle className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <h2
                        id="cancel-scheduled-modal-title"
                        className="font-display text-base font-extrabold text-[#0A162E]"
                      >
                        {cancelDialog.step === 1
                          ? 'Cancel Scheduled Post?'
                          : 'Confirm Final Cancellation'}
                      </h2>
                      <p className="text-[11px] font-medium text-[#64748B]">
                        {cancelDialog.step === 1
                          ? 'Step 1 of 2 — Review post details'
                          : 'Step 2 of 2 — Explicit confirmation required'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isCancelling}
                    onClick={() => {
                      setCancelDialog(null);
                      setCancelError(null);
                    }}
                    aria-label="Close cancel confirmation dialog"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0A162E] disabled:opacity-50 cursor-pointer"
                  >
                    <X className="h-4.5 w-4.5" aria-hidden="true" />
                  </button>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4 space-y-4">
                  {/* Post preview card */}
                  <div className="flex items-start gap-3 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                    <div className="relative h-16 w-24 shrink-0 overflow-hidden rounded-xl border border-[#E2E8F0] bg-[#0A162E]">
                      <DeviceThumbnailImg
                        mediaId={targetJob.thumbnailReference?.deviceMediaId}
                        userId={targetJob.userId}
                        videoMediaId={targetJob.videoFileReference.deviceMediaId}
                        videoFallbackUrl={targetJob.videoFileReference.temporaryMediaUrl}
                        alt={dialogTitle}
                        className="h-full w-full object-cover"
                        fallbackIconClassName="h-5 w-5 text-orange-300"
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <p className="line-clamp-2 font-display text-sm font-bold text-[#0A162E]">
                        {dialogTitle}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {activePlatforms.map((pid) => (
                          <span
                            key={pid}
                            className="inline-flex items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-1.5 py-0.5 text-[10px] font-bold text-[#0A162E]"
                          >
                            <PlatformIcon platform={pid} size="sm" />
                            <span>
                              {pid === 'youtube'
                                ? 'YouTube'
                                : pid === 'facebook'
                                  ? 'Facebook'
                                  : 'Instagram'}
                            </span>
                          </span>
                        ))}
                      </div>
                      {targetJob.scheduledAt && (
                        <p className="inline-flex items-center gap-1 text-[11px] font-bold text-[#2563EB]">
                          <CalendarClock className="h-3 w-3 shrink-0" aria-hidden="true" />
                          {formatScheduledDateTime(
                            targetJob.scheduledAt,
                            targetJob.scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE
                          )}
                        </p>
                      )}
                    </div>
                  </div>

                  {cancelDialog.step === 1 ? (
                    <div className="space-y-3">
                      <p className="text-sm font-semibold leading-relaxed text-[#0A162E]">
                        Are you sure you want to cancel this scheduled post?
                      </p>
                      <div className="flex flex-col gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setCancelError(null);
                            setCancelDialog({step: 2, job: targetJob});
                          }}
                          className="h-10 w-full rounded-xl border border-rose-200 bg-rose-50 px-4 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                        >
                          Cancel Scheduled Post
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCancelDialog(null);
                            setCancelError(null);
                            openRescheduleModal(targetJob);
                          }}
                          className="btn-studio-navy inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl px-4 text-xs font-bold cursor-pointer"
                        >
                          <CalendarClock className="h-4 w-4" aria-hidden="true" />
                          Reschedule Post
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCancelDialog(null);
                            setCancelError(null);
                          }}
                          className="h-10 w-full rounded-xl border border-[#CBD5E1] bg-white px-4 text-xs font-bold text-[#0A162E] hover:bg-[#F8FAFC] cursor-pointer"
                        >
                          Close / Back
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <p className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium leading-relaxed text-rose-800">
                        Please confirm a second time to permanently cancel this scheduled post. Your publishing history record will remain preserved as Cancelled.
                      </p>
                      {cancelError && (
                        <p
                          role="alert"
                          className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700"
                        >
                          {cancelError}
                        </p>
                      )}
                      <div className="flex flex-col gap-2">
                        <button
                          type="button"
                          disabled={isCancelling}
                          onClick={() => void handleConfirmCancelJob()}
                          className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-4 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-60 cursor-pointer"
                        >
                          {isCancelling ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                              Cancelling...
                            </>
                          ) : (
                            'Confirm Cancel Post'
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={isCancelling}
                          onClick={() => {
                            setCancelError(null);
                            setCancelDialog({step: 1, job: targetJob});
                          }}
                          className="h-10 w-full rounded-xl border border-[#CBD5E1] bg-white px-4 text-xs font-bold text-[#0A162E] hover:bg-[#F8FAFC] disabled:opacity-60 cursor-pointer"
                        >
                          Back / Keep Scheduled
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
          return typeof document !== 'undefined'
            ? createPortal(cancelModal, document.body)
            : cancelModal;
        })()}
    </div>
  );
}
