import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CloudUpload,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import type {FacebookUploadProgress} from '../services/facebookService';
import type {InstagramUploadProgress} from '../services/instagramService';
import {formatFileSize} from '../services/mediaValidationService';
import type {YouTubeUploadProgress} from '../services/youtubeService';
import type {PlatformId} from '../types/app';
import type {PlatformPublishStatus, PublishingJobRecord} from '../types/publishing';
import {
  DEFAULT_SCHEDULE_TIMEZONE,
  formatScheduledDateTime,
} from '../utils/scheduleTimezone';
import {
  doesProgressMatchJob,
  formatOverallJobStatusLabel,
  isPlatformFailedStatus,
  isTerminalPlatformStatus,
} from '../utils/publishingJobState';
import {PlatformIcon} from './BrandLogo';

interface PublishStatusCardProps {
  job: PublishingJobRecord;
  retryingPlatform?: PlatformId | null;
  retryingThumbnailPlatform?: 'youtube' | 'facebook' | null;
  youtubeUploadProgress?: YouTubeUploadProgress | null;
  facebookUploadProgress?: FacebookUploadProgress | null;
  instagramUploadProgress?: InstagramUploadProgress | null;
  onRetryPlatform: (job: PublishingJobRecord, platform: PlatformId) => void;
  onRetryThumbnailOnly?: (
    job: PublishingJobRecord,
    platform: 'youtube' | 'facebook'
  ) => void;
}

const PLATFORMS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

function getStatusBadge(status: PlatformPublishStatus): {
  label: string;
  classes: string;
} {
  switch (status) {
    case 'published':
      return {
        label: 'Published',
        classes: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
      };
    case 'uploading':
      return {
        label: 'Uploading',
        classes: 'bg-[#FF6A00] text-white',
      };
    case 'processing':
      return {
        label: 'Processing',
        classes: 'bg-amber-50 text-amber-800 border border-amber-200',
      };
    case 'failed':
      return {
        label: 'Failed',
        classes: 'bg-rose-50 text-rose-700 border border-rose-200',
      };
    case 'integration_pending':
      return {
        label: 'Attention Needed',
        classes: 'bg-amber-50 text-amber-800 border border-amber-200',
      };
    case 'scheduled':
      return {
        label: 'Scheduled',
        classes: 'bg-blue-50 text-blue-700 border border-blue-200',
      };
    case 'reminder_pending':
      return {
        label: 'Reminder',
        classes: 'bg-slate-100 text-slate-700 border border-slate-200',
      };
    case 'cancelled':
      return {
        label: 'Cancelled',
        classes: 'bg-slate-100 text-slate-600 border border-slate-200',
      };
    case 'draft':
      return {
        label: 'Draft',
        classes: 'bg-slate-100 text-slate-700 border border-slate-200',
      };
    case 'waiting':
      return {
        label: 'Waiting',
        classes: 'bg-slate-100 text-slate-600 border border-slate-200',
      };
    case 'not_selected':
      return {
        label: 'Skipped',
        classes: 'bg-slate-50 text-slate-400 border border-slate-200',
      };
  }
}

export function PublishStatusCard({
  job,
  retryingPlatform = null,
  retryingThumbnailPlatform = null,
  youtubeUploadProgress = null,
  facebookUploadProgress = null,
  instagramUploadProgress = null,
  onRetryPlatform,
  onRetryThumbnailOnly,
}: PublishStatusCardProps) {
  const selectedPlatforms = PLATFORMS.filter(
    (p) => job.platformStatuses[p] !== 'not_selected'
  );

  const getActiveProgressForPlatform = (platform: PlatformId) => {
    const status = job.platformStatuses[platform];
    if (isTerminalPlatformStatus(status) || isPlatformFailedStatus(status)) {
      return null;
    }
    if (
      platform === 'youtube' &&
      youtubeUploadProgress &&
      doesProgressMatchJob(youtubeUploadProgress.jobId, job.jobId, true) &&
      ['initiating', 'uploading', 'thumbnail', 'finalizing'].includes(
        youtubeUploadProgress.phase
      )
    ) {
      return youtubeUploadProgress;
    }
    if (
      platform === 'facebook' &&
      facebookUploadProgress &&
      doesProgressMatchJob(facebookUploadProgress.jobId, job.jobId, true) &&
      ['initiating', 'uploading', 'thumbnail', 'finalizing'].includes(
        facebookUploadProgress.phase
      )
    ) {
      return facebookUploadProgress;
    }
    if (
      platform === 'instagram' &&
      instagramUploadProgress &&
      doesProgressMatchJob(instagramUploadProgress.jobId, job.jobId, true) &&
      ['preparing', 'uploading', 'ready', 'publishing'].includes(
        instagramUploadProgress.phase
      )
    ) {
      return instagramUploadProgress;
    }
    return null;
  };

  // Compute honest overall completion percentage across selected platforms.
  // Never inflate failed, cancelled, or waiting platforms to 100% or fake percentages.
  const overallPercent = (() => {
    if (selectedPlatforms.length === 0) return 0;
    const sum = selectedPlatforms.reduce((acc, platform) => {
      const status = job.platformStatuses[platform];
      const prog = getActiveProgressForPlatform(platform);
      if (
        status === 'published' ||
        status === 'scheduled' ||
        status === 'reminder_pending'
      ) {
        return acc + 100;
      }
      if (prog && Number.isFinite(prog.percent)) {
        return acc + Math.max(0, Math.min(99, Math.round(prog.percent)));
      }
      return acc;
    }, 0);
    return Math.round(sum / selectedPlatforms.length);
  })();

  const hasAnyActiveProgress = selectedPlatforms.some((p) => {
    const s = job.platformStatuses[p];
    return Boolean(
      getActiveProgressForPlatform(p) || s === 'uploading' || s === 'processing'
    );
  });

  const hasAnySucceededPlatform = selectedPlatforms.some((p) => {
    const s = job.platformStatuses[p];
    return s === 'published' || s === 'scheduled' || s === 'reminder_pending';
  });

  const allDone =
    selectedPlatforms.length > 0 &&
    selectedPlatforms.every((p) =>
      [
        'published',
        'scheduled',
        'reminder_pending',
        'failed',
        'integration_pending',
        'cancelled',
        'draft',
      ].includes(job.platformStatuses[p])
    );

  const ringRadius = 46;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - overallPercent / 100);

  const checklistSteps = [
    {
      label: 'Uploading Video',
      done: overallPercent >= 45 || allDone,
      active: !allDone && overallPercent > 0 && overallPercent < 45,
    },
    {
      label: 'Processing Content',
      done: overallPercent >= 70 || allDone,
      active: !allDone && overallPercent >= 45 && overallPercent < 70,
    },
    {
      label: 'Publishing to Platforms',
      done: allDone,
      active: !allDone && overallPercent >= 70,
    },
    {
      label: 'Finalizing',
      done: allDone,
      active: false,
    },
  ];

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-5">
      {/* Header */}
      <div className="text-center space-y-1">
        <h3 className="font-display text-lg font-bold text-[#0A162E]">
          {allDone ? 'Publishing Summary' : 'Publishing to Platforms'}
        </h3>
        <p className="text-xs text-slate-500">
          {allDone
            ? `Job complete · Status: ${formatOverallJobStatusLabel(job.overallStatus)}`
            : 'Uploading and publishing your video...'}
        </p>
        <p className="font-mono text-[10px] text-slate-400 break-all">
          Job ID: {job.jobId}
        </p>
      </div>

      {/* Circular Progress Ring (exact mockup style) */}
      {(hasAnyActiveProgress || hasAnySucceededPlatform) && (
        <div className="flex flex-col items-center justify-center py-1">
          <div className="relative h-28 w-28">
            <svg viewBox="0 0 112 112" className="h-full w-full -rotate-90">
              <circle
                cx="56"
                cy="56"
                r={ringRadius}
                fill="none"
                stroke="#E2E8F0"
                strokeWidth="10"
              />
              <circle
                cx="56"
                cy="56"
                r={ringRadius}
                fill="none"
                stroke={
                  job.overallStatus === 'published' || job.overallStatus === 'scheduled'
                    ? '#10B981'
                    : job.overallStatus === 'partial_failed'
                      ? '#D97706'
                      : job.overallStatus === 'failed'
                        ? '#DC2626'
                        : '#FF6A00'
                }
                strokeWidth="10"
                strokeLinecap="round"
                strokeDasharray={ringCircumference}
                strokeDashoffset={ringOffset}
                className="transition-all duration-300"
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center text-[#0A162E]">
              <CloudUpload
                className="h-4 w-4 text-[#FF6A00] mb-0.5"
                aria-hidden="true"
              />
              <span className="font-display text-xl font-bold tabular-nums leading-none">
                {overallPercent}%
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Platform-wise Progress & Status Cards */}
      <div className="space-y-2.5">
        {PLATFORMS.filter((platform) => job.platformStatuses[platform] !== 'not_selected').map(
          (platform) => {
            const status = job.platformStatuses[platform];
            const thumbState = job.platformThumbnailStates?.[platform];
            const activeProgress = getActiveProgressForPlatform(platform);

            const badge = (() => {
              if (platform === 'instagram' && activeProgress && instagramUploadProgress) {
                return {
                  label: instagramUploadProgress.stageLabel,
                  classes: 'bg-[#FFF3E8] text-[#C2410C] border border-[#FF6A00]/30',
                };
              }
              return getStatusBadge(status);
            })();

            const publishedUrl = job.publishedUrls[platform];
            const retryInfo = job.retryInformation[platform];
            const canRetry =
              status === 'failed' || status === 'integration_pending';

            // Suppress non-blocking Facebook thumbnail unsupported warnings per user requirement
            const showThumbStatus =
              thumbState &&
              thumbState.status !== 'not_applicable' &&
              !(platform === 'facebook' && thumbState.status === 'unsupported') &&
              !(platform === 'facebook' && thumbState.status === 'failed');

            const canRetryThumbnailOnly = Boolean(
              onRetryThumbnailOnly &&
                platform === 'youtube' &&
                (status === 'published' || status === 'scheduled') &&
                job.platformPostIds.youtube &&
                thumbState?.status === 'failed'
            );

            const barPercent = activeProgress
              ? Math.max(0, Math.min(100, Math.round(activeProgress.percent)))
              : status === 'published' ||
                  status === 'scheduled' ||
                  status === 'reminder_pending'
                ? 100
                : 0;

            return (
              <div
                key={platform}
                className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <PlatformIcon platform={platform} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-display text-sm font-bold capitalize text-[#0A162E]">
                          {platform}
                        </p>
                        {activeProgress && (
                          <span className="text-xs font-bold text-[#0A162E] tabular-nums">
                            {activeProgress.percent}%
                          </span>
                        )}
                      </div>

                      {activeProgress && (
                        <div className="mt-1.5 space-y-1">
                          <progress
                            value={barPercent}
                            max={100}
                            aria-label={`${platform} video upload progress`}
                            className="h-2 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
                          />
                          <p className="text-[11px] text-slate-600 tabular-nums">
                            {activeProgress.message} ({formatFileSize(activeProgress.bytesUploaded)} /{' '}
                            {formatFileSize(activeProgress.totalBytes)})
                          </p>
                        </div>
                      )}

                      {!activeProgress && publishedUrl ? (
                        <a
                          href={publishedUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-0.5 inline-flex items-center gap-1 text-xs font-semibold text-[#FF6A00] hover:underline"
                        >
                          {status === 'scheduled'
                            ? `View Scheduled ${platform === 'youtube' ? 'Video' : 'Post'}`
                            : 'View Published Post'}
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      ) : !activeProgress && retryInfo.lastError ? (
                        <div className="mt-0.5 space-y-0.5">
                          <p className="text-xs font-medium text-rose-700">
                            {retryInfo.lastError}
                          </p>
                          {platform === 'instagram' &&
                            retryInfo.lastErrorCode === 'INSTAGRAM_STAGED_MEDIA_MISSING' && (
                              <p className="text-[11px] text-slate-600">
                                Tap Retry from the original device to re-upload your saved video and publish.
                              </p>
                            )}
                        </div>
                      ) : !activeProgress &&
                        (status === 'scheduled' || status === 'reminder_pending') &&
                        (platform === 'instagram'
                          ? job.scheduledAt
                          : platform === 'youtube'
                            ? job.youtubeContent.publishAt || job.scheduledAt
                            : job.facebookContent.publishAt || job.scheduledAt) ? (
                        <p className="mt-0.5 text-xs font-semibold text-blue-700">
                          {status === 'reminder_pending' ? 'Reminder: ' : 'Scheduled: '}
                          {formatScheduledDateTime(
                            (platform === 'youtube'
                              ? job.youtubeContent.publishAt
                              : platform === 'facebook'
                                ? job.facebookContent.publishAt
                                : job.scheduledAt) || job.scheduledAt!,
                            (platform === 'youtube'
                              ? job.youtubeContent.scheduleTimezone
                              : platform === 'facebook'
                                ? job.facebookContent.scheduleTimezone
                                : job.scheduleTimezone) || DEFAULT_SCHEDULE_TIMEZONE
                          )}
                        </p>
                      ) : !activeProgress ? (
                        <p className="mt-0.5 text-xs text-slate-500">
                          {status === 'published'
                            ? 'Successfully published'
                            : 'Waiting for platform confirmation'}
                        </p>
                      ) : null}

                      {/* Genuine Thumbnail Status (YouTube / Instagram only; FB unsupported hidden) */}
                      {showThumbStatus && thumbState && (
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                          {thumbState.status === 'applied' ? (
                            <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                              <ImageIcon className="h-3 w-3" aria-hidden="true" />
                              Thumbnail Applied
                            </span>
                          ) : thumbState.status === 'failed' ? (
                            <span className="inline-flex items-center gap-1 font-medium text-amber-800">
                              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                              {thumbState.errorMessage || 'Custom thumbnail upload failed'}
                            </span>
                          ) : null}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${badge.classes}`}
                    >
                      {status === 'published' && <CheckCircle2 className="h-3 w-3" />}
                      {status === 'failed' && <AlertTriangle className="h-3 w-3" />}
                      {status === 'integration_pending' && <ShieldAlert className="h-3 w-3" />}
                      {(status === 'waiting' ||
                        status === 'scheduled' ||
                        status === 'reminder_pending') && <Clock className="h-3 w-3" />}
                      {badge.label}
                    </span>

                    {canRetryThumbnailOnly && (
                      <button
                        type="button"
                        disabled={retryingThumbnailPlatform === 'youtube'}
                        onClick={() => onRetryThumbnailOnly?.(job, 'youtube')}
                        className="upload-studio-cyan-btn inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold disabled:opacity-50 cursor-pointer"
                      >
                        <ImageIcon className="h-3 w-3 text-[#FF6A00]" />
                        Retry Thumbnail
                      </button>
                    )}

                    {canRetry && (
                      <button
                        type="button"
                        disabled={retryingPlatform === platform}
                        onClick={() => onRetryPlatform(job, platform)}
                        className="btn-studio-navy inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${
                            retryingPlatform === platform ? 'animate-spin' : ''
                          }`}
                        />
                        Retry
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          }
        )}
      </div>

      {/* Vertical 4-Step Checklist (exact mockup frame 4) */}
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
        <ul className="space-y-2 text-xs font-semibold">
          {checklistSteps.map((step) => (
            <li key={step.label} className="flex items-center gap-2.5">
              {step.done ? (
                <CheckCircle2 className="h-4 w-4 text-[#FF6A00] shrink-0" aria-hidden="true" />
              ) : step.active ? (
                <Loader2
                  className="h-4 w-4 text-[#FF6A00] animate-spin shrink-0"
                  aria-hidden="true"
                />
              ) : (
                <span
                  className="h-4 w-4 rounded-full border-2 border-slate-300 shrink-0"
                  aria-hidden="true"
                />
              )}
              <span className={step.done || step.active ? 'text-[#0A162E]' : 'text-slate-500'}>
                {step.label}...
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
