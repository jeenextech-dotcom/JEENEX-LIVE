import type {PlatformId} from '../types/app';
import type {
  JobOverallStatus,
  PlatformPublishStatus,
  PublishingJobRecord,
} from '../types/publishing';

export const PUBLISHING_PLATFORM_ORDER: PlatformId[] = [
  'youtube',
  'facebook',
  'instagram',
];

const TERMINAL_SUCCEEDED_STATUSES = new Set<PlatformPublishStatus>([
  'published',
  'scheduled',
  'reminder_pending',
]);

const NON_RETRYABLE_STATUSES = new Set<PlatformPublishStatus>([
  'not_selected',
  'published',
  'scheduled',
  'reminder_pending',
  'cancelled',
]);

const PLATFORM_STATUS_RANK: Record<PlatformPublishStatus, number> = {
  not_selected: 0,
  draft: 1,
  waiting: 2,
  uploading: 3,
  processing: 4,
  integration_pending: 5,
  failed: 6,
  reminder_pending: 7,
  scheduled: 8,
  published: 9,
  cancelled: 10,
};

export function createUniqueIdempotencyKey(prefix: string): string {
  const safePrefix = prefix.trim().replace(/[^a-zA-Z0-9_-]/g, '') || 'job';
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return `${safePrefix}_${crypto.randomUUID()}`;
  }
  return `${safePrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function isTerminalPlatformStatus(status: PlatformPublishStatus): boolean {
  return TERMINAL_SUCCEEDED_STATUSES.has(status) || status === 'cancelled';
}

export function isPlatformCompletedOrScheduled(
  status: PlatformPublishStatus
): boolean {
  return TERMINAL_SUCCEEDED_STATUSES.has(status);
}

export function isPlatformFailedStatus(status: PlatformPublishStatus): boolean {
  return status === 'failed' || status === 'integration_pending';
}

export function filterRetryablePlatforms(
  job: PublishingJobRecord,
  requestedPlatforms: PlatformId[],
  options: {allowInFlightOrPending?: boolean} = {}
): PlatformId[] {
  const seen = new Set<PlatformId>();
  const result: PlatformId[] = [];

  for (const platform of requestedPlatforms) {
    if (seen.has(platform)) continue;
    seen.add(platform);

    const status = job.platformStatuses[platform];
    if (NON_RETRYABLE_STATUSES.has(status)) {
      continue;
    }
    const enabled =
      platform === 'youtube'
        ? job.youtubeContent.enabled
        : platform === 'facebook'
          ? job.facebookContent.enabled
          : job.instagramContent.enabled;
    if (!enabled) {
      continue;
    }
    if (
      status === 'failed' ||
      status === 'integration_pending' ||
      (options.allowInFlightOrPending &&
        (status === 'draft' || status === 'waiting' || status === 'uploading'))
    ) {
      result.push(platform);
    }
  }

  return result;
}

export function doesProgressMatchJob(
  progressJobId: string | undefined | null,
  targetJobId: string,
  isFallbackActiveJob: boolean
): boolean {
  if (progressJobId) {
    return progressJobId === targetJobId;
  }
  return isFallbackActiveJob;
}

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function maxIsoTimestamp(a?: string | null, b?: string | null): string {
  const aMs = parseTimestampMs(a);
  const bMs = parseTimestampMs(b);
  if (bMs > aMs && b) return b;
  if (a) return a;
  if (b) return b;
  return new Date(0).toISOString();
}

export function pickNewerJob(
  prev: PublishingJobRecord,
  candidate: PublishingJobRecord
): PublishingJobRecord {
  const prevMs = Math.max(
    parseTimestampMs(prev.updatedAt),
    parseTimestampMs(prev.completedAt),
    parseTimestampMs(prev.createdAt)
  );
  const candMs = Math.max(
    parseTimestampMs(candidate.updatedAt),
    parseTimestampMs(candidate.completedAt),
    parseTimestampMs(candidate.createdAt)
  );

  // If the incoming snapshot is strictly older, keep the newer snapshot unless
  // candidate holds a finalized platform outcome that prev was still missing.
  let winner = candMs >= prevMs ? candidate : prev;
  const loser = winner === candidate ? prev : candidate;

  // Guard against stale backend/cloud polls regressing an already-published or
  // already-scheduled platform back to waiting/uploading/processing.
  let protectedAnyPlatform = false;
  const mergedStatuses = {...winner.platformStatuses};
  const mergedPostIds = {...winner.platformPostIds};
  const mergedUrls = {...winner.publishedUrls};
  const mergedRetries = {
    youtube: {...winner.retryInformation.youtube},
    facebook: {...winner.retryInformation.facebook},
    instagram: {...winner.retryInformation.instagram},
  };

  const scheduleInvalidatedByImmediatePublish =
    winner.scheduleMode === 'immediate' &&
    loser.scheduleMode === 'scheduled' &&
    !winner.scheduledAt;

  for (const platform of PUBLISHING_PLATFORM_ORDER) {
    const winStatus = winner.platformStatuses[platform];
    const loseStatus = loser.platformStatuses[platform];
    const canProtectLoseStatus =
      loseStatus === 'published' ||
      (!scheduleInvalidatedByImmediatePublish &&
        isPlatformCompletedOrScheduled(loseStatus));
    if (
      canProtectLoseStatus &&
      !isPlatformCompletedOrScheduled(winStatus) &&
      winStatus !== 'cancelled' &&
      PLATFORM_STATUS_RANK[loseStatus] > PLATFORM_STATUS_RANK[winStatus]
    ) {
      mergedStatuses[platform] = loseStatus;
      mergedPostIds[platform] =
        winner.platformPostIds[platform] ?? loser.platformPostIds[platform];
      mergedUrls[platform] =
        winner.publishedUrls[platform] ?? loser.publishedUrls[platform];
      mergedRetries[platform] = loser.retryInformation[platform];
      protectedAnyPlatform = true;
    } else if (
      isPlatformCompletedOrScheduled(winStatus) &&
      !winner.publishedUrls[platform] &&
      loser.publishedUrls[platform]
    ) {
      mergedUrls[platform] = loser.publishedUrls[platform];
      protectedAnyPlatform = true;
    }
  }

  if (protectedAnyPlatform) {
    winner = {
      ...winner,
      platformStatuses: mergedStatuses,
      platformPostIds: mergedPostIds,
      publishedUrls: mergedUrls,
      retryInformation: mergedRetries,
      overallStatus: computeClientOverallStatus(mergedStatuses),
      updatedAt: maxIsoTimestamp(prev.updatedAt, candidate.updatedAt),
    };
  }

  // Preserve local IndexedDB media links and R2 keys if a remote poll omits them.
  const winThumb = winner.thumbnailReference;
  const loseThumb = loser.thumbnailReference;
  const winVideo = winner.videoFileReference;
  const loseVideo = loser.videoFileReference;

  const mergedVideoRef =
    (!winVideo.deviceMediaId && loseVideo.deviceMediaId) ||
    (!winVideo.r2ObjectKey && loseVideo.r2ObjectKey) ||
    (!winVideo.r2CoverObjectKey && loseVideo.r2CoverObjectKey) ||
    (!winVideo.r2BucketName && loseVideo.r2BucketName)
      ? {
          ...winVideo,
          deviceMediaId: winVideo.deviceMediaId ?? loseVideo.deviceMediaId ?? null,
          r2ObjectKey: winVideo.r2ObjectKey ?? loseVideo.r2ObjectKey ?? null,
          r2CoverObjectKey:
            winVideo.r2CoverObjectKey ?? loseVideo.r2CoverObjectKey ?? null,
          r2BucketName: winVideo.r2BucketName ?? loseVideo.r2BucketName ?? null,
        }
      : winVideo;

  let mergedThumbRef = winThumb;
  if (!winThumb && loseThumb) {
    mergedThumbRef = loseThumb;
  } else if (winThumb && loseThumb && !winThumb.deviceMediaId && loseThumb.deviceMediaId) {
    mergedThumbRef = {
      ...winThumb,
      deviceMediaId: loseThumb.deviceMediaId,
    };
  }

  if (mergedVideoRef !== winVideo || mergedThumbRef !== winThumb) {
    winner = {
      ...winner,
      videoFileReference: mergedVideoRef,
      thumbnailReference: mergedThumbRef,
    };
  }

  return winner;
}

export function computeClientOverallStatus(
  statuses: Record<PlatformId, PlatformPublishStatus>
): JobOverallStatus {
  const active = PUBLISHING_PLATFORM_ORDER.map((p) => statuses[p]).filter(
    (s) => s !== 'not_selected'
  );
  if (active.length === 0) return 'draft';
  const nonCancelled = active.filter((s) => s !== 'cancelled');
  if (nonCancelled.length === 0) return 'cancelled';
  if (nonCancelled.every((s) => s === 'draft')) return 'draft';
  if (nonCancelled.some((s) => s === 'uploading' || s === 'processing')) {
    return 'publishing';
  }
  const hasPublished = nonCancelled.some((s) => s === 'published');
  const hasScheduled = nonCancelled.some((s) => s === 'scheduled');
  const hasReminderPending = nonCancelled.some((s) => s === 'reminder_pending');
  const hasFailed = nonCancelled.some((s) => s === 'failed');
  const hasPending = nonCancelled.some((s) => s === 'integration_pending');
  if (
    hasFailed &&
    (hasPublished || hasScheduled || hasReminderPending || hasPending)
  ) {
    return 'partial_failed';
  }
  if (hasFailed) return 'failed';
  if (hasPending && (hasPublished || hasScheduled || hasReminderPending)) {
    return 'partial_failed';
  }
  if (hasPending) return 'integration_pending';
  if (hasScheduled) return 'scheduled';
  if (hasReminderPending) return 'reminder_pending';
  if (nonCancelled.every((s) => s === 'published')) return 'published';
  return 'waiting';
}

export function mergePublishingJobLists(
  ...jobLists: Array<Array<PublishingJobRecord | null | undefined>>
): PublishingJobRecord[] {
  const map = new Map<string, PublishingJobRecord>();
  for (const list of jobLists) {
    for (const job of list) {
      if (!job || !job.jobId) continue;
      const existing = map.get(job.jobId);
      map.set(job.jobId, existing ? pickNewerJob(existing, job) : job);
    }
  }
  return Array.from(map.values()).sort((a, b) => {
    const aMs = Math.max(parseTimestampMs(a.createdAt), parseTimestampMs(a.updatedAt));
    const bMs = Math.max(parseTimestampMs(b.createdAt), parseTimestampMs(b.updatedAt));
    if (bMs !== aMs) return bMs - aMs;
    return b.jobId.localeCompare(a.jobId);
  });
}

export function formatOverallJobStatusLabel(status: JobOverallStatus): string {
  switch (status) {
    case 'published':
      return 'Published Successfully';
    case 'scheduled':
      return 'Scheduled Successfully';
    case 'reminder_pending':
      return 'Reminder Pending';
    case 'publishing':
      return 'Publishing';
    case 'waiting':
      return 'Waiting';
    case 'partial_failed':
      return 'Partially Failed';
    case 'failed':
      return 'Failed';
    case 'integration_pending':
      return 'Attention Needed';
    case 'cancelled':
      return 'Cancelled';
    case 'draft':
    default:
      return 'Draft';
  }
}

export function formatShortPlatformStatusLabel(
  status: PlatformPublishStatus
): string {
  switch (status) {
    case 'published':
      return 'Published';
    case 'scheduled':
      return 'Scheduled';
    case 'reminder_pending':
      return 'Reminder';
    case 'uploading':
      return 'Uploading';
    case 'processing':
      return 'Processing';
    case 'failed':
      return 'Failed';
    case 'integration_pending':
      return 'Attention';
    case 'cancelled':
      return 'Cancelled';
    case 'waiting':
      return 'Waiting';
    case 'draft':
      return 'Draft';
    case 'not_selected':
    default:
      return 'Skipped';
  }
}

export function isJobProtectedFromHistoryDeletion(
  job: Pick<PublishingJobRecord, 'overallStatus' | 'platformStatuses'>
): boolean {
  const activeOverallStatuses = new Set<JobOverallStatus>([
    'scheduled',
    'reminder_pending',
    'publishing',
    'waiting',
  ]);
  if (activeOverallStatuses.has(job.overallStatus)) {
    return true;
  }
  const activePlatformStatuses = new Set<PlatformPublishStatus>([
    'scheduled',
    'reminder_pending',
    'uploading',
    'processing',
    'waiting',
  ]);
  return PUBLISHING_PLATFORM_ORDER.some((platform) =>
    activePlatformStatuses.has(job.platformStatuses[platform])
  );
}

export function getImmediatePublishTargetPlatforms(
  job: Pick<
    PublishingJobRecord,
    | 'youtubeContent'
    | 'facebookContent'
    | 'instagramContent'
    | 'platformStatuses'
    | 'platformPostIds'
  >
): PlatformId[] {
  return PUBLISHING_PLATFORM_ORDER.filter((platform) => {
    const enabled =
      platform === 'youtube'
        ? Boolean(job.youtubeContent?.enabled)
        : platform === 'facebook'
          ? Boolean(job.facebookContent?.enabled)
          : Boolean(job.instagramContent?.enabled);
    if (!enabled) return false;
    const status = job.platformStatuses[platform];
    if (status === 'published' || Boolean(job.platformPostIds[platform])) return false;
    if (status === 'not_selected' || status === 'cancelled') return false;
    return true;
  });
}

export function canPublishScheduledJobNow(
  job: Pick<
    PublishingJobRecord,
    | 'overallStatus'
    | 'cancelledAt'
    | 'youtubeContent'
    | 'facebookContent'
    | 'instagramContent'
    | 'platformStatuses'
    | 'platformPostIds'
  >
): boolean {
  if (
    job.overallStatus === 'published' ||
    job.overallStatus === 'cancelled' ||
    job.overallStatus === 'publishing' ||
    Boolean(job.cancelledAt)
  ) {
    return false;
  }
  const targets = getImmediatePublishTargetPlatforms(job);
  if (targets.length === 0) {
    return false;
  }
  return targets.some((platform) => {
    const status = job.platformStatuses[platform];
    return status === 'scheduled' || status === 'reminder_pending';
  });
}
