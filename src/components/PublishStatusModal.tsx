import {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  AlertCircle,
  BarChart3,
  Calendar,
  CheckCircle2,
  Clapperboard,
  Clock,
  ExternalLink,
  Info,
  Loader2,
  Play,
  RefreshCw,
  Video,
  X,
} from 'lucide-react';
import type {FacebookUploadProgress} from '../services/facebookService';
import type {InstagramUploadProgress} from '../services/instagramService';
import {formatDurationLabel} from '../services/mediaValidationService';
import type {YouTubeUploadProgress} from '../services/youtubeService';
import type {PlatformId} from '../types/app';
import type {
  JobOverallStatus,
  PlatformPublishStatus,
  PublishingJobRecord,
} from '../types/publishing';
import {
  DEFAULT_SCHEDULE_TIMEZONE,
  getTimezoneShortLabel,
  isValidIanaTimezone,
} from '../utils/scheduleTimezone';
import {
  doesProgressMatchJob,
  formatOverallJobStatusLabel,
  isPlatformFailedStatus,
  isTerminalPlatformStatus,
  mergePublishingJobLists,
} from '../utils/publishingJobState';
import {PlatformIcon} from './BrandLogo';

export type PublishStatusTab = 'video' | 'reel';

export interface PublishStatusModalProps {
  isOpen: boolean;
  initialTab?: PublishStatusTab;
  onClose: () => void;
  activeJob?: PublishingJobRecord | null;
  secondaryJob?: PublishingJobRecord | null;
  jobs?: PublishingJobRecord[];
  previewThumbnailUrl?: string | null;
  youtubeProgress?: YouTubeUploadProgress | null;
  facebookProgress?: FacebookUploadProgress | null;
  instagramProgress?: InstagramUploadProgress | null;
  retryingPlatform?: PlatformId | null;
  retryingJobId?: string | null;
  onRetryPlatform?: (job: PublishingJobRecord, platform: PlatformId) => void;
  onRefreshStatus?: () => Promise<void> | void;
}

const PLATFORM_ORDER: PlatformId[] = ['youtube', 'facebook', 'instagram'];

const PLATFORM_LABEL: Record<PlatformId, string> = {
  youtube: 'YouTube',
  facebook: 'Facebook',
  instagram: 'Instagram',
};

type DisplayPlatformState =
  | 'Waiting'
  | 'Uploading'
  | 'Processing'
  | 'Publishing'
  | 'Scheduled Successfully'
  | 'Reminder Pending'
  | 'Published Successfully'
  | 'Attention Needed'
  | 'Cancelled'
  | 'Failed';

interface ActiveProgressInfo {
  percent: number;
  message: string;
  phase: string;
}

function getRealProgress(
  platform: PlatformId,
  jobId: string,
  status: PlatformPublishStatus,
  isActiveProgressJob: boolean,
  youtubeProgress?: YouTubeUploadProgress | null,
  facebookProgress?: FacebookUploadProgress | null,
  instagramProgress?: InstagramUploadProgress | null
): ActiveProgressInfo | null {
  // Never let stale upload progress override a terminal or failed platform status.
  if (isTerminalPlatformStatus(status) || isPlatformFailedStatus(status)) {
    return null;
  }

  if (platform === 'youtube' && youtubeProgress) {
    if (!doesProgressMatchJob(youtubeProgress.jobId, jobId, isActiveProgressJob)) {
      return null;
    }
    const activePhases = ['initiating', 'uploading', 'thumbnail', 'finalizing'];
    if (
      activePhases.includes(youtubeProgress.phase) &&
      Number.isFinite(youtubeProgress.percent) &&
      youtubeProgress.percent >= 0 &&
      youtubeProgress.percent <= 100
    ) {
      return {
        percent: Math.round(youtubeProgress.percent),
        message: youtubeProgress.message,
        phase: youtubeProgress.phase,
      };
    }
  }

  if (platform === 'facebook' && facebookProgress) {
    if (!doesProgressMatchJob(facebookProgress.jobId, jobId, isActiveProgressJob)) {
      return null;
    }
    const activePhases = ['initiating', 'uploading', 'thumbnail', 'finalizing'];
    if (
      activePhases.includes(facebookProgress.phase) &&
      Number.isFinite(facebookProgress.percent) &&
      facebookProgress.percent >= 0 &&
      facebookProgress.percent <= 100
    ) {
      return {
        percent: Math.round(facebookProgress.percent),
        message: facebookProgress.message,
        phase: facebookProgress.phase,
      };
    }
  }

  if (platform === 'instagram' && instagramProgress) {
    if (!doesProgressMatchJob(instagramProgress.jobId, jobId, isActiveProgressJob)) {
      return null;
    }
    const activePhases = ['preparing', 'uploading', 'ready', 'publishing'];
    if (
      activePhases.includes(instagramProgress.phase) &&
      Number.isFinite(instagramProgress.percent) &&
      instagramProgress.percent >= 0 &&
      instagramProgress.percent <= 100
    ) {
      return {
        percent: Math.round(instagramProgress.percent),
        message: instagramProgress.message,
        phase: instagramProgress.phase,
      };
    }
  }

  return null;
}

function resolvePlatformDisplayState(
  status: PlatformPublishStatus,
  activeProgress: ActiveProgressInfo | null
): DisplayPlatformState {
  // Authoritative terminal & failure states always win over transient progress snapshots.
  switch (status) {
    case 'published':
      return 'Published Successfully';
    case 'scheduled':
      return 'Scheduled Successfully';
    case 'reminder_pending':
      return 'Reminder Pending';
    case 'cancelled':
      return 'Cancelled';
    case 'failed':
      return 'Failed';
    case 'integration_pending':
      return 'Attention Needed';
    default:
      break;
  }

  if (activeProgress) {
    if (activeProgress.phase === 'publishing' || activeProgress.phase === 'finalizing') {
      return 'Publishing';
    }
    if (activeProgress.phase === 'uploading') {
      return 'Uploading';
    }
    return 'Processing';
  }

  switch (status) {
    case 'uploading':
      return 'Uploading';
    case 'processing':
      return 'Processing';
    case 'waiting':
    case 'draft':
    default:
      return 'Waiting';
  }
}

function resolveJobOverallLabel(status: JobOverallStatus): string {
  return formatOverallJobStatusLabel(status);
}

function formatScheduleBreakdown(
  utcIso: string,
  timeZone?: string | null
): {dateLabel: string; timeLabel: string; tzLabel: string} | null {
  const ts = Date.parse(utcIso);
  if (Number.isNaN(ts)) return null;
  const safeTz =
    timeZone && isValidIanaTimezone(timeZone) ? timeZone : DEFAULT_SCHEDULE_TIMEZONE;

  const dateLabel = new Intl.DateTimeFormat('en-GB', {
    timeZone: safeTz,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(ts));

  const timeLabel = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ts));

  const shortLabel = getTimezoneShortLabel(safeTz);
  const tzLabel =
    shortLabel && shortLabel !== safeTz ? `${safeTz} (${shortLabel})` : safeTz;

  return {dateLabel, timeLabel, tzLabel};
}

function formatUpdatedTimestamp(iso: string | null | undefined, timeZone?: string | null): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const safeTz =
    timeZone && isValidIanaTimezone(timeZone) ? timeZone : DEFAULT_SCHEDULE_TIMEZONE;
  const datePart = new Intl.DateTimeFormat('en-GB', {
    timeZone: safeTz,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(ts));
  const timePart = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ts));
  return `${datePart}, ${timePart}`;
}

function getJobTitle(job: PublishingJobRecord): string {
  return (
    job.youtubeContent.title?.trim() ||
    job.facebookContent.title?.trim() ||
    job.instagramContent.caption?.trim().slice(0, 60) ||
    job.videoFileReference.fileName ||
    'Untitled Media'
  );
}

function getJobScheduleIso(job: PublishingJobRecord): string | null {
  return (
    job.scheduledAt ||
    job.youtubeContent.publishAt ||
    job.facebookContent.publishAt ||
    job.instagramContent.publishAt ||
    null
  );
}

function getJobScheduleTimezone(job: PublishingJobRecord): string {
  return (
    job.scheduleTimezone ||
    job.youtubeContent.scheduleTimezone ||
    job.facebookContent.scheduleTimezone ||
    job.instagramContent.scheduleTimezone ||
    DEFAULT_SCHEDULE_TIMEZONE
  );
}

function isJobActiveForPolling(job: PublishingJobRecord): boolean {
  if (
    job.overallStatus === 'waiting' ||
    job.overallStatus === 'publishing' ||
    job.overallStatus === 'scheduled'
  ) {
    return true;
  }
  return PLATFORM_ORDER.some((p) => {
    const st = job.platformStatuses[p];
    return st === 'waiting' || st === 'uploading' || st === 'processing';
  });
}

function dedupeAndSortJobs(
  activeJob?: PublishingJobRecord | null,
  secondaryJob?: PublishingJobRecord | null,
  jobs: PublishingJobRecord[] = []
): PublishingJobRecord[] {
  return mergePublishingJobLists(jobs, [secondaryJob, activeJob]);
}

export function PublishStatusModal({
  isOpen,
  initialTab = 'video',
  onClose,
  activeJob = null,
  secondaryJob = null,
  jobs = [],
  previewThumbnailUrl = null,
  youtubeProgress = null,
  facebookProgress = null,
  instagramProgress = null,
  retryingPlatform = null,
  retryingJobId = null,
  onRetryPlatform,
  onRefreshStatus,
}: PublishStatusModalProps) {
  const [activeTab, setActiveTab] = useState<PublishStatusTab>(initialTab);
  const [selectedJobIdByTab, setSelectedJobIdByTab] = useState<
    Record<PublishStatusTab, string | null>
  >({
    video: null,
    reel: null,
  });
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshFnRef = useRef(onRefreshStatus);
  refreshFnRef.current = onRefreshStatus;
  const lastActiveJobIdRef = useRef<string | null>(activeJob?.jobId ?? null);

  // Reset to current screen's tab whenever modal opens
  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  // Whenever a brand-new activeJob is created, focus that exact job in the popup
  // so stale previously selected jobs are never shown instead.
  useEffect(() => {
    const nextActiveId = activeJob?.jobId ?? null;
    if (nextActiveId && nextActiveId !== lastActiveJobIdRef.current) {
      const targetTab: PublishStatusTab =
        activeJob?.sourceType === 'short' ? 'reel' : 'video';
      setSelectedJobIdByTab((prev) => ({
        ...prev,
        [targetTab]: nextActiveId,
      }));
    }
    lastActiveJobIdRef.current = nextActiveId;
  }, [activeJob?.jobId, activeJob?.sourceType]);

  // Escape key closes modal & lock background scroll while open on mobile
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    const previousOverflow =
      typeof document !== 'undefined' ? document.body.style.overflow : '';
    if (typeof document !== 'undefined') {
      document.body.style.overflow = 'hidden';
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (typeof document !== 'undefined') {
        document.body.style.overflow = previousOverflow;
      }
    };
  }, [isOpen, onClose]);

  const allJobs = useMemo(
    () => dedupeAndSortJobs(activeJob, secondaryJob, jobs),
    [activeJob, secondaryJob, jobs]
  );

  const videoJobs = useMemo(
    () => allJobs.filter((j) => j.sourceType === 'video' || j.sourceType === 'live_recording'),
    [allJobs]
  );

  const reelJobs = useMemo(
    () => allJobs.filter((j) => j.sourceType === 'short'),
    [allJobs]
  );

  const tabJobs = activeTab === 'video' ? videoJobs : reelJobs;

  const selectedJob = useMemo(() => {
    if (tabJobs.length === 0) return null;
    const chosenId = selectedJobIdByTab[activeTab];
    if (chosenId) {
      const found = tabJobs.find((j) => j.jobId === chosenId);
      if (found) return found;
    }
    if (activeJob && tabJobs.some((j) => j.jobId === activeJob.jobId)) {
      return tabJobs.find((j) => j.jobId === activeJob.jobId) ?? tabJobs[0];
    }
    return tabJobs[0];
  }, [tabJobs, selectedJobIdByTab, activeTab, activeJob]);

  const hasActiveJobs = useMemo(
    () => allJobs.some(isJobActiveForPolling),
    [allJobs]
  );

  // Automatic real backend polling while modal is open and any job is active
  useEffect(() => {
    if (!isOpen || !onRefreshStatus) return;

    let cancelled = false;
    const runRefresh = async () => {
      if (cancelled || !refreshFnRef.current) return;
      try {
        await refreshFnRef.current();
      } catch {
        // Keep last confirmed backend state visible on transient network error
      }
    };

    // Immediate refresh on open to show freshest confirmed backend state
    void runRefresh();

    if (!hasActiveJobs) return;
    const timer = window.setInterval(() => {
      void runRefresh();
    }, 5000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isOpen, hasActiveJobs, onRefreshStatus]);

  const handleManualRefresh = async () => {
    if (!onRefreshStatus || isRefreshing) return;
    setIsRefreshing(true);
    try {
      await onRefreshStatus();
    } finally {
      setIsRefreshing(false);
    }
  };

  if (!isOpen) return null;

  const selectedPlatforms = selectedJob
    ? PLATFORM_ORDER.filter((p) => selectedJob.platformStatuses[p] !== 'not_selected')
    : [];

  const isSelectedJobActiveUpload = Boolean(
    selectedJob && activeJob && selectedJob.jobId === activeJob.jobId
  );

  const failedPlatforms = selectedJob
    ? selectedPlatforms.filter((p) => {
        const st = selectedJob.platformStatuses[p];
        return st === 'failed' || st === 'integration_pending';
      })
    : [];

  const allSelectedPublished =
    selectedJob !== null &&
    selectedPlatforms.length > 0 &&
    selectedPlatforms.every((p) => selectedJob.platformStatuses[p] === 'published');

  const allSelectedScheduled =
    selectedJob !== null &&
    selectedPlatforms.length > 0 &&
    selectedPlatforms.every(
      (p) =>
        selectedJob.platformStatuses[p] === 'scheduled' ||
        selectedJob.platformStatuses[p] === 'reminder_pending'
    );

  const anyActiveInProgress =
    selectedJob !== null &&
    selectedPlatforms.some((p) => {
      const st = selectedJob.platformStatuses[p];
      return st === 'uploading' || st === 'processing' || st === 'waiting';
    });

  const scheduleIso = selectedJob ? getJobScheduleIso(selectedJob) : null;
  const scheduleTz = selectedJob ? getJobScheduleTimezone(selectedJob) : DEFAULT_SCHEDULE_TIMEZONE;
  const scheduleInfo = scheduleIso ? formatScheduleBreakdown(scheduleIso, scheduleTz) : null;

  const isReelTab = activeTab === 'reel';
  const emptyLabel = isReelTab ? 'Reel' : 'Video';

  const handleRetryFailedOnly = () => {
    if (!selectedJob || !onRetryPlatform || failedPlatforms.length === 0) return;
    // Retry only the first failed platform at a time (or caller queues);
    // per-platform Retry buttons allow targeting any specific failed platform.
    const nextFailed = failedPlatforms[0];
    if (nextFailed) {
      onRetryPlatform(selectedJob, nextFailed);
    }
  };

  const modalMarkup = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Publish Status"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[60] flex items-center justify-center overflow-hidden bg-[#060E23]/75 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[calc(68px+env(safe-area-inset-bottom)+0.75rem)] backdrop-blur-xs sm:px-4 sm:pt-4 lg:pb-4"
    >
      <div className="flex max-h-full min-h-0 w-full max-w-md flex-col overflow-hidden rounded-3xl bg-white text-[#0F172A] shadow-[0_24px_60px_rgba(0,0,0,0.6)]">
        {/* Dark Navy/Blue Header */}
        <header className="shrink-0 bg-gradient-to-r from-[#0A162E] via-[#0B2E6E] to-[#083B8A] px-4 py-3.5 text-white sm:px-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-white">
                <BarChart3 className="h-4.5 w-4.5" aria-hidden="true" />
              </span>
              <h2 className="font-display text-lg font-extrabold tracking-tight text-white truncate">
                Publish Status
              </h2>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {onRefreshStatus && (
                <button
                  type="button"
                  onClick={() => void handleManualRefresh()}
                  disabled={isRefreshing}
                  aria-label="Refresh status"
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20 disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw
                    className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Publish Status"
                className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20 cursor-pointer"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Separate Video Status / Reel Status Tabs */}
          <div
            role="tablist"
            aria-label="Status category"
            className="mt-3 grid grid-cols-2 gap-1.5 rounded-xl bg-white/10 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'video'}
              onClick={() => setActiveTab('video')}
              className={`inline-flex h-8.5 items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'video'
                  ? 'bg-white text-[#0A162E] shadow-sm'
                  : 'text-white/85 hover:bg-white/10'
              }`}
            >
              <Video className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Video Status</span>
              {videoJobs.length > 0 && (
                <span
                  className={`rounded-full px-1.5 text-[10px] tabular-nums ${
                    activeTab === 'video'
                      ? 'bg-[#0B2E6E]/10 text-[#0B2E6E]'
                      : 'bg-white/15 text-white'
                  }`}
                >
                  {videoJobs.length}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'reel'}
              onClick={() => setActiveTab('reel')}
              className={`inline-flex h-8.5 items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'reel'
                  ? 'bg-white text-[#0A162E] shadow-sm'
                  : 'text-white/85 hover:bg-white/10'
              }`}
            >
              <Clapperboard className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Reel Status</span>
              {reelJobs.length > 0 && (
                <span
                  className={`rounded-full px-1.5 text-[10px] tabular-nums ${
                    activeTab === 'reel'
                      ? 'bg-[#0B2E6E]/10 text-[#0B2E6E]'
                      : 'bg-white/15 text-white'
                  }`}
                >
                  {reelJobs.length}
                </span>
              )}
            </button>
          </div>
        </header>

        {/* Scrollable White Content Area */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y bg-white px-4 pt-4 pb-5 space-y-3.5 sm:px-5">
          {!selectedJob ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center space-y-2">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[#0B2E6E]/10 text-[#0B2E6E]">
                {isReelTab ? (
                  <Clapperboard className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <Video className="h-5 w-5" aria-hidden="true" />
                )}
              </div>
              <p className="font-display text-sm font-bold text-[#0A162E]">
                No {emptyLabel} Status Yet
              </p>
              <p className="text-xs text-slate-500">
                Publish or schedule a {emptyLabel.toLowerCase()} to track live platform progress and results here.
              </p>
            </div>
          ) : (
            <>
              {/* Recent Job Switcher when multiple jobs exist in this tab */}
              {tabJobs.length > 1 && (
                <div className="space-y-1">
                  <label
                    htmlFor="publish-status-job-picker"
                    className="block text-[11px] font-bold uppercase tracking-wider text-slate-500"
                  >
                    Select {emptyLabel}
                  </label>
                  <select
                    id="publish-status-job-picker"
                    value={selectedJob.jobId}
                    onChange={(e) =>
                      setSelectedJobIdByTab((prev) => ({
                        ...prev,
                        [activeTab]: e.target.value,
                      }))
                    }
                    className="h-9 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs font-semibold text-[#0A162E] focus:border-[#0B2E6E] focus:outline-none cursor-pointer"
                  >
                    {tabJobs.slice(0, 12).map((job) => (
                      <option key={job.jobId} value={job.jobId}>
                        {getJobTitle(job)} — {resolveJobOverallLabel(job.overallStatus)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Media Summary & Scheduled Date / Time / Timezone */}
              <div className="flex items-start gap-3">
                <div className="relative h-20 w-24 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-[#0A162E]">
                  {previewThumbnailUrl && isSelectedJobActiveUpload ? (
                    <img
                      src={previewThumbnailUrl}
                      alt={getJobTitle(selectedJob)}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#0A162E] to-[#1E3A8A] text-white/80">
                      <Play className="h-6 w-6 fill-current" aria-hidden="true" />
                    </div>
                  )}
                  {selectedJob.videoFileReference.durationSeconds > 0 && (
                    <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                      {formatDurationLabel(selectedJob.videoFileReference.durationSeconds)}
                    </span>
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-2">
                  <h3 className="font-display text-sm font-extrabold leading-snug text-[#0A162E] line-clamp-2">
                    {getJobTitle(selectedJob)}
                  </h3>

                  <div className="rounded-xl border border-amber-200/80 bg-[#FFF7E6] px-2.5 py-2 space-y-1">
                    {scheduleInfo ? (
                      <>
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-900">
                          <Calendar className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                          <span>Scheduled Date: {scheduleInfo.dateLabel}</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-900">
                          <Clock className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                          <span>Scheduled Time: {scheduleInfo.timeLabel}</span>
                        </div>
                        <p className="text-[10px] font-medium text-amber-800/90 break-words">
                          Time Zone: {scheduleInfo.tzLabel}
                        </p>
                      </>
                    ) : (
                      <p className="text-[11px] font-semibold text-amber-900">
                        Immediate Publish (No future schedule)
                      </p>
                    )}
                    <p className="border-t border-amber-200/70 pt-1 text-[10px] font-bold text-[#0A162E]">
                      Status: {resolveJobOverallLabel(selectedJob.overallStatus)}
                    </p>
                  </div>
                </div>
              </div>

              {/* Platform-wise Publishing Progress */}
              <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white overflow-hidden">
                {selectedPlatforms.length === 0 ? (
                  <p className="px-4 py-4 text-center text-xs text-slate-500">
                    No platforms selected for this job.
                  </p>
                ) : (
                  selectedPlatforms.map((platform) => {
                    const status = selectedJob.platformStatuses[platform];
                    const activeProgress = getRealProgress(
                      platform,
                      selectedJob.jobId,
                      status,
                      isSelectedJobActiveUpload,
                      youtubeProgress,
                      facebookProgress,
                      instagramProgress
                    );
                    const displayState = resolvePlatformDisplayState(status, activeProgress);
                    const publishedUrl = selectedJob.publishedUrls[platform];
                    const retryInfo = selectedJob.retryInformation[platform];
                    const isFailed =
                      status === 'failed' ||
                      status === 'integration_pending';
                    const isRetryingThis =
                      retryingPlatform === platform &&
                      (!retryingJobId || retryingJobId === selectedJob.jobId);
                    const updatedLabel = formatUpdatedTimestamp(
                      retryInfo?.lastAttemptAt || selectedJob.completedAt || selectedJob.updatedAt,
                      scheduleTz
                    );

                    const statusColorClass =
                      displayState === 'Published Successfully'
                        ? 'text-emerald-700'
                        : displayState === 'Failed'
                          ? 'text-rose-700'
                          : displayState === 'Attention Needed'
                            ? 'text-amber-800'
                            : displayState === 'Cancelled'
                              ? 'text-slate-600'
                              : 'text-[#0B4DA2]';

                    return (
                      <div key={platform} className="px-3.5 py-3 space-y-1.5">
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="flex items-start gap-2.5 min-w-0 flex-1">
                            <div className="mt-0.5 shrink-0">
                              <PlatformIcon platform={platform} size="sm" />
                            </div>
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <p className="font-display text-sm font-bold text-[#0A162E]">
                                {PLATFORM_LABEL[platform]}
                              </p>

                              <div className={`flex flex-wrap items-center gap-1.5 text-xs font-bold ${statusColorClass}`}>
                                {displayState === 'Published Successfully' ? (
                                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                                ) : displayState === 'Failed' || displayState === 'Attention Needed' ? (
                                  <AlertCircle
                                    className={`h-4 w-4 shrink-0 ${
                                      displayState === 'Attention Needed'
                                        ? 'text-amber-600'
                                        : 'text-rose-600'
                                    }`}
                                    aria-hidden="true"
                                  />
                                ) : displayState === 'Scheduled Successfully' || displayState === 'Reminder Pending' ? (
                                  <Calendar className="h-3.5 w-3.5 shrink-0 text-[#0B4DA2]" aria-hidden="true" />
                                ) : displayState === 'Waiting' || displayState === 'Cancelled' ? (
                                  <Clock className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                                ) : (
                                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#1D4ED8]" aria-hidden="true" />
                                )}
                                <span>
                                  {displayState}
                                  {activeProgress ? ` (${activeProgress.percent}%)` : ''}
                                </span>
                              </div>

                              {/* Real progress bar ONLY when active upload provides reliable progress */}
                              {activeProgress && (
                                <div className="pt-1 space-y-1">
                                  <progress
                                    value={activeProgress.percent}
                                    max={100}
                                    aria-label={`${PLATFORM_LABEL[platform]} upload progress`}
                                    className="block h-2 w-full overflow-hidden rounded-full bg-slate-200 [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-[#2563EB] [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-[#2563EB]"
                                  />
                                  {activeProgress.message && (
                                    <p className="text-[11px] text-slate-600">
                                      {activeProgress.message}
                                    </p>
                                  )}
                                </div>
                              )}

                              {displayState === 'Published Successfully' && updatedLabel && (
                                <p className="text-[11px] text-slate-500 tabular-nums">
                                  {updatedLabel}
                                </p>
                              )}

                              {displayState === 'Scheduled Successfully' && scheduleInfo && (
                                <p className="text-[11px] text-slate-500 tabular-nums">
                                  Scheduled for {scheduleInfo.dateLabel}, {scheduleInfo.timeLabel}
                                </p>
                              )}

                              {isFailed && retryInfo?.lastError && (
                                <p className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-800 break-words">
                                  {retryInfo.lastError}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5 pt-1">
                            {displayState === 'Published Successfully' && publishedUrl && (
                              <a
                                href={publishedUrl}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={`Open ${PLATFORM_LABEL[platform]} post`}
                                className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-[#0A162E] hover:bg-slate-100"
                              >
                                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                              </a>
                            )}

                            {isFailed && onRetryPlatform && (
                              <button
                                type="button"
                                disabled={isRetryingThis || retryingPlatform !== null}
                                onClick={() => onRetryPlatform(selectedJob, platform)}
                                className="inline-flex h-8 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-[11px] font-bold text-white hover:bg-rose-700 disabled:opacity-60 cursor-pointer"
                              >
                                <RefreshCw
                                  className={`h-3 w-3 ${isRetryingThis ? 'animate-spin' : ''}`}
                                  aria-hidden="true"
                                />
                                <span>{isRetryingThis ? 'Retrying...' : 'Retry'}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Final Status Banner */}
              {allSelectedPublished ? (
                <div className="flex items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-emerald-900">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
                    <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <p className="font-display text-sm font-extrabold uppercase tracking-wide text-emerald-800">
                      PUBLISHED SUCCESSFULLY
                    </p>
                    <p className="text-xs text-emerald-800/90">
                      {emptyLabel} has been published on all selected platforms.
                    </p>
                  </div>
                </div>
              ) : failedPlatforms.length > 0 ? (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-rose-900 space-y-2.5">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="h-5 w-5 shrink-0 text-rose-600 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="font-display text-sm font-extrabold uppercase tracking-wide text-rose-800">
                        {selectedJob.overallStatus === 'partial_failed'
                          ? 'PARTIALLY FAILED'
                          : 'FAILED'}
                      </p>
                      <p className="text-xs text-rose-800/90">
                        {failedPlatforms.map((p) => PLATFORM_LABEL[p]).join(', ')} failed.
                        Already-published platforms will not be republished.
                      </p>
                    </div>
                  </div>
                  {onRetryPlatform && (
                    <button
                      type="button"
                      disabled={retryingPlatform !== null}
                      onClick={handleRetryFailedOnly}
                      className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-3 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${retryingPlatform !== null ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>
                        {retryingPlatform
                          ? `Retrying ${PLATFORM_LABEL[retryingPlatform]}...`
                          : 'Retry Failed Platform Only'}
                      </span>
                    </button>
                  )}
                </div>
              ) : allSelectedScheduled ? (
                <div className="flex items-start gap-2.5 rounded-2xl border border-blue-200 bg-blue-50 px-3.5 py-3 text-[#0B3B8C]">
                  <Calendar className="h-4.5 w-4.5 shrink-0 mt-0.5 text-[#1D4ED8]" aria-hidden="true" />
                  <p className="text-xs font-medium">
                    Your {emptyLabel.toLowerCase()} is scheduled for publishing on all selected platforms.
                  </p>
                </div>
              ) : anyActiveInProgress ? (
                <div className="flex items-start gap-2.5 rounded-2xl border border-blue-200 bg-blue-50 px-3.5 py-3 text-[#0B3B8C]">
                  <Info className="h-4.5 w-4.5 shrink-0 mt-0.5 text-[#1D4ED8]" aria-hidden="true" />
                  <p className="text-xs font-medium">
                    Your {emptyLabel.toLowerCase()} is being processed on selected platforms. This status updates automatically.
                  </p>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(modalMarkup, document.body)
    : modalMarkup;
}
