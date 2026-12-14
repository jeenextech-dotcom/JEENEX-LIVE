import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import type {FacebookUploadProgress} from '../services/facebookService';
import type {InstagramUploadProgress} from '../services/instagramService';
import {formatFileSize} from '../services/mediaValidationService';
import type {YouTubeUploadProgress} from '../services/youtubeService';
import type {PlatformId} from '../types/app';
import type {PlatformPublishStatus, PublishingJobRecord} from '../types/publishing';
import {PlatformIcon} from './BrandLogo';

interface PublishStatusCardProps {
  job: PublishingJobRecord;
  retryingPlatform?: PlatformId | null;
  youtubeUploadProgress?: YouTubeUploadProgress | null;
  facebookUploadProgress?: FacebookUploadProgress | null;
  instagramUploadProgress?: InstagramUploadProgress | null;
  onRetryPlatform: (job: PublishingJobRecord, platform: PlatformId) => void;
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
        classes: 'bg-[#0D47A1] text-white',
      };
    case 'uploading':
      return {
        label: 'Uploading',
        classes: 'bg-[#FF6A00] text-white',
      };
    case 'processing':
      return {
        label: 'Processing',
        classes: 'bg-[#0A1E4D] text-white',
      };
    case 'failed':
      return {
        label: 'Failed',
        classes: 'bg-[#E53935] text-white',
      };
    case 'integration_pending':
      return {
        label: 'Integration Pending',
        classes: 'bg-[#FF6A00]/15 text-[#B44500] border border-[#FF6A00]/30',
      };
    case 'scheduled':
      return {
        label: 'Scheduled',
        classes: 'bg-[#FF6A00]/15 text-[#B44500] border border-[#FF6A00]/30',
      };
    case 'reminder_pending':
      return {
        label: 'Reminder Scheduled',
        classes: 'bg-[#0D47A1]/10 text-[#0D47A1] border border-[#0D47A1]/25',
      };
    case 'cancelled':
      return {
        label: 'Cancelled',
        classes: 'bg-slate-200 text-slate-600',
      };
    case 'draft':
      return {
        label: 'Draft Saved',
        classes: 'bg-slate-200 text-slate-700',
      };
    case 'waiting':
      return {
        label: 'Waiting',
        classes: 'bg-slate-200 text-slate-700',
      };
    case 'not_selected':
      return {
        label: 'Not Selected',
        classes: 'bg-slate-100 text-slate-400',
      };
  }
}

export function PublishStatusCard({
  job,
  retryingPlatform = null,
  youtubeUploadProgress = null,
  facebookUploadProgress = null,
  instagramUploadProgress = null,
  onRetryPlatform,
}: PublishStatusCardProps) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-base font-bold text-[#0A1E4D]">
            Multi-Platform Publishing Status
          </h3>
          <p className="text-xs text-slate-500">
            Independent status per platform · Job {job.jobId.slice(0, 16)}
          </p>
        </div>

        <span className="rounded-lg bg-[#0A1E4D]/10 px-3 py-1 text-xs font-bold uppercase tracking-wide text-[#0A1E4D]">
          {job.overallStatus.replace('_', ' ')}
        </span>
      </div>

      <div className="space-y-3">
        {PLATFORMS.map((platform) => {
          const status = job.platformStatuses[platform];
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
                      ? 'bg-[#0A1E4D] text-white'
                      : 'bg-[#FF6A00] text-white',
                };
              }
              if (status === 'published') {
                return {
                  label: 'Published Successfully',
                  classes: 'bg-[#0D47A1] text-white',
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
              className="rounded-xl border border-slate-200 bg-slate-50 p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <PlatformIcon platform={platform} size="sm" />
                  <div className="min-w-0">
                    <p className="font-display text-sm font-bold capitalize text-slate-900">
                      {platform}
                    </p>
                    {publishedUrl ? (
                      <a
                        href={publishedUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#0D47A1] hover:underline"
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
                      <p className="text-xs text-slate-600">
                        {retryInfo.lastError}
                      </p>
                    ) : (
                      <p className="text-xs text-slate-500">
                        {status === 'not_selected'
                          ? 'Excluded from this publish job'
                          : activeProgress
                            ? activeProgress.message
                            : 'Waiting for platform confirmation'}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold ${badge.classes}`}
                  >
                    {status === 'published' && <CheckCircle2 className="h-3.5 w-3.5" />}
                    {status === 'failed' && <AlertTriangle className="h-3.5 w-3.5" />}
                    {status === 'integration_pending' && <ShieldAlert className="h-3.5 w-3.5" />}
                    {status === 'waiting' && <Clock className="h-3.5 w-3.5" />}
                    {badge.label}
                  </span>

                  {canRetry && (
                    <button
                      type="button"
                      disabled={retryingPlatform === platform}
                      onClick={() => onRetryPlatform(job, platform)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#0D47A1] px-2.5 text-xs font-semibold text-white hover:bg-[#0A1E4D] disabled:opacity-50 cursor-pointer"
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
                <div className="mt-3 space-y-1.5 border-t border-slate-200 pt-2.5">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-slate-700 tabular-nums">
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
                    className="h-2 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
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
