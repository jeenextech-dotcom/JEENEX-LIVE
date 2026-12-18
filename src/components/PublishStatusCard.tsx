import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Image as ImageIcon,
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
        classes: 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/35',
      };
    case 'uploading':
      return {
        label: 'Uploading',
        classes: 'bg-[#FF6A00] text-white',
      };
    case 'processing':
      return {
        label: 'Processing',
        classes: 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/35',
      };
    case 'failed':
      return {
        label: 'Failed',
        classes: 'bg-[#E53935] text-white',
      };
    case 'integration_pending':
      return {
        label: 'Attention Needed',
        classes: 'bg-amber-500/20 text-amber-200 border border-amber-400/35',
      };
    case 'scheduled':
      return {
        label: 'Scheduled',
        classes: 'bg-[#FF6A00]/20 text-orange-200 border border-[#FF6A00]/35',
      };
    case 'reminder_pending':
      return {
        label: 'Reminder Scheduled',
        classes: 'bg-cyan-500/15 text-cyan-200 border border-cyan-400/30',
      };
    case 'cancelled':
      return {
        label: 'Cancelled',
        classes: 'bg-white/10 text-slate-300',
      };
    case 'draft':
      return {
        label: 'Draft Saved',
        classes: 'bg-white/10 text-slate-200',
      };
    case 'waiting':
      return {
        label: 'Waiting',
        classes: 'bg-white/10 text-slate-300',
      };
    case 'not_selected':
      return {
        label: 'Not Selected',
        classes: 'bg-white/5 text-slate-400',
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
  return (
    <div className="studio-glass rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-base font-bold text-white">
            Multi-Platform Publishing Status
          </h3>
          <p className="text-xs text-slate-400">
            Independent status per platform · Job {job.jobId.slice(0, 16)}
          </p>
        </div>

        <span className="rounded-lg border border-cyan-400/25 bg-cyan-500/15 px-3 py-1 text-xs font-bold uppercase tracking-wide text-cyan-200">
          {job.overallStatus.replace('_', ' ')}
        </span>
      </div>

      <div className="space-y-3">
        {PLATFORMS.map((platform) => {
          const status = job.platformStatuses[platform];
          const thumbState = job.platformThumbnailStates?.[platform];
          const showInstagramProgress =
            platform === 'instagram' &&
            instagramUploadProgress &&
            (instagramUploadProgress.phase === 'preparing' ||
              instagramUploadProgress.phase === 'uploading' ||
              instagramUploadProgress.phase === 'ready' ||
              instagramUploadProgress.phase === 'publishing');

          const badge = (() => {
            if (platform === 'instagram') {
              if (showInstagramProgress && instagramUploadProgress) {
                return {
                  label: instagramUploadProgress.stageLabel,
                  classes:
                    instagramUploadProgress.phase === 'publishing' ||
                    instagramUploadProgress.phase === 'ready'
                      ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/35'
                      : 'bg-[#FF6A00] text-white',
                };
              }
              if (status === 'published') {
                return {
                  label: 'Published',
                  classes: 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/35',
                };
              }
              if (status === 'failed') {
                return {
                  label: 'Publishing Failed',
                  classes: 'bg-[#E53935] text-white',
                };
              }
            }
            return getStatusBadge(status);
          })();

          const publishedUrl = job.publishedUrls[platform];
          const retryInfo = job.retryInformation[platform];
          const canRetry =
            status === 'failed' || status === 'integration_pending';
          const canRetryThumbnailOnly = Boolean(
            onRetryThumbnailOnly &&
              (platform === 'youtube' || platform === 'facebook') &&
              (status === 'published' || status === 'scheduled') &&
              job.platformPostIds[platform] &&
              thumbState?.status === 'failed'
          );

          const showYouTubeProgress =
            platform === 'youtube' &&
            youtubeUploadProgress &&
            (youtubeUploadProgress.phase === 'initiating' ||
              youtubeUploadProgress.phase === 'uploading' ||
              youtubeUploadProgress.phase === 'thumbnail' ||
              youtubeUploadProgress.phase === 'finalizing');

          const showFacebookProgress =
            platform === 'facebook' &&
            facebookUploadProgress &&
            (facebookUploadProgress.phase === 'initiating' ||
              facebookUploadProgress.phase === 'uploading' ||
              facebookUploadProgress.phase === 'thumbnail' ||
              facebookUploadProgress.phase === 'finalizing');

          const activeProgress = showYouTubeProgress
            ? youtubeUploadProgress
            : showFacebookProgress
              ? facebookUploadProgress
              : showInstagramProgress
                ? instagramUploadProgress
                : null;

          return (
            <div
              key={platform}
              className="rounded-xl border border-white/10 bg-[#050D22]/80 p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <PlatformIcon platform={platform} size="sm" />
                  <div className="min-w-0">
                    <p className="font-display text-sm font-bold capitalize text-white">
                      {platform}
                    </p>
                    {publishedUrl ? (
                      <a
                        href={publishedUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:underline"
                      >
                        {status === 'scheduled'
                          ? platform === 'youtube'
                            ? 'View Scheduled YouTube Video'
                            : platform === 'facebook'
                              ? 'View Scheduled Facebook Post'
                              : 'View Scheduled Post'
                          : 'View Published Post'}
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : retryInfo.lastError ? (
                      <div className="space-y-0.5">
                        <p className="text-xs text-rose-200">
                          {retryInfo.lastError}
                        </p>
                        {platform === 'instagram' &&
                          retryInfo.lastErrorCode === 'INSTAGRAM_STAGED_MEDIA_MISSING' && (
                            <p className="text-[11px] text-cyan-200/90">
                              Tap Retry from the original device to re-stage your saved video from IndexedDB and publish immediately.
                            </p>
                          )}
                      </div>
                    ) : (status === 'scheduled' || status === 'reminder_pending') &&
                      (platform === 'instagram'
                        ? job.scheduledAt
                        : platform === 'youtube'
                          ? job.youtubeContent.publishAt || job.scheduledAt
                          : job.facebookContent.publishAt || job.scheduledAt) ? (
                      <div className="space-y-0.5 text-xs">
                        <p className="font-semibold text-cyan-200">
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
                        {platform === 'instagram' &&
                          status === 'reminder_pending' &&
                          job.instagramReminderNote && (
                            <p className="text-[11px] text-slate-300">
                              {job.instagramReminderNote}
                            </p>
                          )}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-400">
                        {status === 'not_selected'
                          ? 'Excluded from this publish job'
                          : activeProgress
                            ? activeProgress.message
                            : 'Waiting for platform confirmation'}
                      </p>
                    )}

                    {/* Platform Thumbnail Processing Status */}
                    {thumbState && thumbState.status !== 'not_applicable' && (
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                        {thumbState.status === 'applied' ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-emerald-300">
                            <ImageIcon className="h-3 w-3" aria-hidden="true" />
                            Thumbnail Applied
                          </span>
                        ) : thumbState.status === 'unsupported' ? (
                          <span className="inline-flex items-center gap-1 font-medium text-amber-200/90">
                            <ImageIcon className="h-3 w-3" aria-hidden="true" />
                            {thumbState.errorMessage ||
                              'Custom thumbnail unsupported on this format'}
                          </span>
                        ) : thumbState.status === 'failed' ? (
                          <span className="inline-flex items-center gap-1 font-medium text-amber-300">
                            <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                            {thumbState.errorMessage || 'Custom thumbnail upload failed'}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-slate-400">
                            <ImageIcon className="h-3 w-3" aria-hidden="true" />
                            Thumbnail Pending
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <span
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold ${badge.classes}`}
                  >
                    {status === 'published' && <CheckCircle2 className="h-3.5 w-3.5" />}
                    {status === 'failed' && <AlertTriangle className="h-3.5 w-3.5" />}
                    {status === 'integration_pending' && <ShieldAlert className="h-3.5 w-3.5" />}
                    {(status === 'waiting' ||
                      status === 'scheduled' ||
                      status === 'reminder_pending') && <Clock className="h-3.5 w-3.5" />}
                    {badge.label}
                  </span>

                  {canRetryThumbnailOnly && (platform === 'youtube' || platform === 'facebook') && (
                    <button
                      type="button"
                      disabled={retryingThumbnailPlatform === platform}
                      onClick={() => onRetryThumbnailOnly?.(job, platform)}
                      className="upload-studio-cyan-btn inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold disabled:opacity-50 cursor-pointer"
                    >
                      <ImageIcon
                        className={`h-3 w-3 ${
                          retryingThumbnailPlatform === platform ? 'animate-pulse' : ''
                        }`}
                      />
                      Retry Thumbnail Only
                    </button>
                  )}

                  {canRetry && (
                    <button
                      type="button"
                      disabled={retryingPlatform === platform}
                      onClick={() => onRetryPlatform(job, platform)}
                      className="btn-studio-blue inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold disabled:opacity-50 cursor-pointer"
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

              {activeProgress && (
                <div className="mt-3 space-y-1.5 border-t border-white/10 pt-2.5">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 tabular-nums">
                    <span>{activeProgress.message}</span>
                    <span>
                      {activeProgress.percent}% ({formatFileSize(activeProgress.bytesUploaded)} /{' '}
                      {formatFileSize(activeProgress.totalBytes)})
                    </span>
                  </div>
                  <progress
                    value={activeProgress.percent}
                    max={100}
                    aria-label={`${platform} video upload progress`}
                    className="h-2 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-white/10 [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
