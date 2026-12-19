import crypto from 'node:crypto';
import type {
  FacebookContentPayload,
  InstagramContentPayload,
  PlatformPublishOutcome,
  PlatformPublishStatus,
  PlatformScheduleType,
  PublishingJobRecord,
  PublishingSourceType,
  ThumbnailReference,
  VideoFileReference,
  YouTubeContentPayload,
} from '../../types/publishing.js';
import {AppError, NotFoundError, ValidationError} from '../../utils/errors.js';
import {logger} from '../../utils/logger.js';
import {
  buildEphemeralInstagramDeliveryUrl,
  deleteEphemeralInstagramMediaForJob,
  markScheduledMediaFailedRetained,
  markScheduledMediaPublishedForDelayedCleanup,
  openEphemeralMediaForDelivery,
  POST_PUBLISH_CLEANUP_DELAY_MS,
  resolveStagedEphemeralMediaForJob,
} from '../media/ephemeralMediaRelayService.js';
import {
  checkHttpsMediaUrlAccessibility,
  type MediaUrlAccessibilityOptions,
  type MediaUrlAccessibilityResult,
} from '../media/mediaStorageService.js';
import {
  publishToInstagram,
  type InstagramPublishInput,
  type InstagramPublishOptions,
} from '../platforms/instagramPublishingService.js';
import {validateInstagramPublishing} from './mediaValidationService.js';
import {
  buildContentLibraryRecord,
  classifyInstagramScheduleEligibility,
  createInitialRetryInformation,
  DEFAULT_SCHEDULE_LOCK_TTL_MS,
  defaultPublishingStore,
  generateJobId,
  isScheduleLockActive,
  type PublishingStore,
  type ScheduleEligibilityReason,
} from './publishingJobService.js';
import {computeOverallJobStatus} from './publishingStatusService.js';

export const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Kolkata';
export const MAX_INSTAGRAM_SCHEDULE_RETRIES = 3;
export const INSTAGRAM_SCHEDULE_LOCK_TTL_MS = DEFAULT_SCHEDULE_LOCK_TTL_MS;
const MIN_SCHEDULE_LEAD_MS = 2 * 60 * 1000;
const RETRY_BACKOFF_MINUTES = [2, 5, 15];

const NON_RETRYABLE_INSTAGRAM_ERROR_CODES = new Set([
  'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED',
  'INSTAGRAM_MEDIA_URL_EXPIRED',
  'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
  'INSTAGRAM_STAGED_MEDIA_MISSING',
  'INSTAGRAM_TOKEN_DECRYPT_FAILED',
  'INSTAGRAM_VALIDATION_FAILED',
  'INSTAGRAM_OAUTH_TOKEN_EXPIRED',
  'INSTAGRAM_PERMISSION_OR_APP_REVIEW_REQUIRED',
  'INSTAGRAM_PERMISSION_MISSING',
  'INSTAGRAM_ACCOUNT_NOT_CONNECTED',
  'INSTAGRAM_ACCOUNT_ID_MISSING',
  'META_API_NOT_CONFIGURED',
]);

export type InstagramPublishAdapter = (
  input: InstagramPublishInput,
  options?: InstagramPublishOptions
) => Promise<PlatformPublishOutcome>;

export type MediaUrlAccessibilityChecker = (
  rawUrl: string | null | undefined,
  options?: MediaUrlAccessibilityOptions
) => Promise<MediaUrlAccessibilityResult>;

export interface CreateInstagramScheduledJobInput {
  userId: string;
  idempotencyKey?: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  thumbnailReference: ThumbnailReference | null;
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
  scheduledAt: string;
  scheduleTimezone?: string;
  instagramScheduleFallback?: 'auto' | 'reminder';
}

export interface UpdateScheduledJobInput {
  scheduledAt?: string;
  scheduleTimezone?: string;
  temporaryMediaUrl?: string | null;
  instagramScheduleFallback?: 'auto' | 'reminder';
  instagramContent?: Partial<
    Pick<InstagramContentPayload, 'caption' | 'hashtags' | 'shareToFeed' | 'coverImageName'>
  >;
}

export interface ScheduledWorkerOptions {
  store?: PublishingStore;
  instagramAdapter?: InstagramPublishAdapter;
  verifyMediaUrlAccessibility?: MediaUrlAccessibilityChecker;
  userId?: string;
  nowMs?: number;
  nowIso?: string;
  limit?: number;
  lockTtlMs?: number;
  publicRelayOrigin?: string | null;
  mediaRelayRoutePrefix?: string;
  allowInsecureRelayForTest?: boolean;
  fetchFn?: typeof fetch;
  ephemeralStorageDir?: string;
}

export interface ScheduledTickJobOutcome {
  jobId: string;
  userId: string;
  action: 'published' | 'integration_pending' | 'retried' | 'failed' | 'skipped_locked';
  status: PlatformPublishStatus;
  postId: string | null;
  publishedUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface ScheduledTickSummary {
  executedAt: string;
  scanned: number;
  processed: number;
  published: number;
  integrationPending: number;
  retried: number;
  failed: number;
  skippedLocked: number;
  outcomes: ScheduledTickJobOutcome[];
}

export interface CompactTickErrorSummaryEntry {
  errorCode: string;
  count: number;
  message: string;
}

export interface CompactScheduledTickResponse {
  executedAt: string;
  scanned: number;
  processed: number;
  published: number;
  integrationPending: number;
  retried: number;
  failed: number;
  skippedLocked: number;
  errorSummary: CompactTickErrorSummaryEntry[];
}

const MAX_ERROR_SUMMARY_ITEMS = 5;
const MAX_COMPACT_ERROR_MESSAGE_LEN = 120;

function sanitizeCompactErrorText(raw: string): string {
  return raw
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(
      /\b([a-z0-9_]*(?:token|secret|password|api_key|apikey|signature))\s*([=:])\s*([^\s&,;"']+)/gi,
      '$1$2[REDACTED]'
    )
    .replace(/\b(postgres(?:ql)?):\/\/([^:\s/]+):([^@\s]+)@/gi, '$1://[REDACTED]:[REDACTED]@');
}

function truncateCompactMessage(raw: string | null | undefined): string {
  const collapsed = sanitizeCompactErrorText(raw ?? 'Scheduled job encountered an error.')
    .replace(/\s+/g, ' ')
    .trim();
  if (collapsed.length <= MAX_COMPACT_ERROR_MESSAGE_LEN) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_COMPACT_ERROR_MESSAGE_LEN - 3)}...`;
}

export function formatCompactTickResponse(
  summary: ScheduledTickSummary
): CompactScheduledTickResponse {
  const errorMap = new Map<string, CompactTickErrorSummaryEntry>();

  for (const outcome of summary.outcomes) {
    if (
      outcome.action !== 'failed' &&
      outcome.action !== 'retried' &&
      outcome.action !== 'integration_pending'
    ) {
      continue;
    }
    const code = outcome.errorCode || 'SCHEDULER_JOB_ERROR';
    const existing = errorMap.get(code);
    if (existing) {
      existing.count += 1;
    } else if (errorMap.size < MAX_ERROR_SUMMARY_ITEMS) {
      errorMap.set(code, {
        errorCode: code,
        count: 1,
        message: truncateCompactMessage(outcome.errorMessage),
      });
    }
  }

  return {
    executedAt: summary.executedAt,
    scanned: summary.scanned,
    processed: summary.processed,
    published: summary.published,
    integrationPending: summary.integrationPending,
    retried: summary.retried,
    failed: summary.failed,
    skippedLocked: summary.skippedLocked,
    errorSummary: Array.from(errorMap.values()),
  };
}

function assertValidTimezone(timeZone: string): string {
  const trimmed = timeZone.trim() || DEFAULT_SCHEDULE_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', {timeZone: trimmed});
    return trimmed;
  } catch {
    throw new ValidationError(`Unsupported IANA time zone: ${timeZone}`);
  }
}

function assertFutureScheduledIso(rawIso: string, nowMs: number): string {
  const parsedMs = Date.parse(rawIso);
  if (Number.isNaN(parsedMs)) {
    throw new ValidationError('scheduledAt must be a valid ISO-8601 UTC date-time string.');
  }
  if (parsedMs <= nowMs) {
    throw new ValidationError('Scheduled date and time must be in the future.');
  }
  if (parsedMs - nowMs < MIN_SCHEDULE_LEAD_MS) {
    throw new ValidationError(
      'Scheduled publish time must be at least 2 minutes in the future.'
    );
  }
  return new Date(parsedMs).toISOString();
}

function validateInstagramReelMetadata(
  sourceType: PublishingSourceType,
  video: VideoFileReference,
  content: InstagramContentPayload,
  requireUrl: boolean
): void {
  const check = validateInstagramPublishing(sourceType, video, content);
  const filteredErrors = requireUrl
    ? check.errors
    : check.errors.filter(
        (err) => !err.includes('Instagram Graph API requires a public HTTPS temporary media URL')
      );

  if (filteredErrors.length > 0) {
    throw new ValidationError(filteredErrors.join(' '), {
      platform: 'instagram',
      errors: filteredErrors,
    });
  }
}

function buildReminderNote(): string {
  return 'Saved as a Scheduled Reminder. To publish automatically on Instagram, leave Auto Publish enabled with your selected video so JEENEX LIVE stages it to server storage.';
}

function defaultScheduleTypes(
  job: Pick<PublishingJobRecord, 'youtubeContent' | 'facebookContent' | 'instagramContent'>,
  instagramType: PlatformScheduleType
): Record<'youtube' | 'facebook' | 'instagram', PlatformScheduleType> {
  return {
    youtube: job.youtubeContent.enabled ? 'none' : 'none',
    facebook: job.facebookContent.enabled ? 'none' : 'none',
    instagram: job.instagramContent.enabled ? instagramType : 'none',
  };
}

export async function createInstagramScheduledJob(
  input: CreateInstagramScheduledJobInput,
  options: ScheduledWorkerOptions = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const verifyMediaUrlAccessibility =
    options.verifyMediaUrlAccessibility ?? checkHttpsMediaUrlAccessibility;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = options.nowIso ?? new Date(nowMs).toISOString();

  if (input.idempotencyKey) {
    const existing = await store.findJobByIdempotencyKey(
      input.userId,
      input.idempotencyKey
    );
    if (existing) {
      return existing;
    }
  }

  if (!input.instagramContent.enabled) {
    throw new ValidationError(
      'Instagram must be enabled for Instagram scheduled publishing.'
    );
  }

  // Keep YouTube and Facebook native scheduling paths separate and untouched.
  if (input.youtubeContent.enabled || input.facebookContent.enabled) {
    throw new AppError(
      'Instagram scheduled worker endpoint schedules Instagram Reels independently and does not modify YouTube or Facebook native scheduling.',
      {
        statusCode: 400,
        code: 'INSTAGRAM_ONLY_SCHEDULER_SCOPE',
        expose: true,
      }
    );
  }

  const normalizedScheduledAt = assertFutureScheduledIso(input.scheduledAt, nowMs);
  const normalizedTimezone = assertValidTimezone(
    input.scheduleTimezone ?? DEFAULT_SCHEDULE_TIMEZONE
  );

  const sanitizedVideoRef: VideoFileReference = {...input.videoFileReference};
  const sanitizedThumbRef: ThumbnailReference | null = input.thumbnailReference
    ? {...input.thumbnailReference}
    : null;

  const fallbackPreference = input.instagramScheduleFallback ?? 'auto';
  const rawMediaUrl = sanitizedVideoRef.temporaryMediaUrl?.trim() ?? '';
  const hasLocalDeviceReference =
    sanitizedVideoRef.storageProvider === 'local_device_reference' &&
    Boolean(sanitizedVideoRef.deviceMediaId?.trim());

  if (!rawMediaUrl) {
    if (fallbackPreference === 'reminder') {
      validateInstagramReelMetadata(
        input.sourceType,
        sanitizedVideoRef,
        input.instagramContent,
        false
      );

      const platformStatuses: PublishingJobRecord['platformStatuses'] = {
        youtube: 'not_selected',
        facebook: 'not_selected',
        instagram: 'reminder_pending',
      };
      const finalReminderVideoRef: VideoFileReference = {
        ...sanitizedVideoRef,
        temporaryMediaUrl: null,
      };

      const reminderJob: PublishingJobRecord = {
        jobId: generateJobId(),
        userId: input.userId,
        ...(input.idempotencyKey ? {idempotencyKey: input.idempotencyKey} : {}),
        sourceType: input.sourceType,
        videoFileReference: finalReminderVideoRef,
        thumbnailReference: sanitizedThumbRef,
        youtubeContent: input.youtubeContent,
        facebookContent: input.facebookContent,
        instagramContent: input.instagramContent,
        platformStatuses,
        platformPostIds: {youtube: null, facebook: null, instagram: null},
        publishedUrls: {youtube: null, facebook: null, instagram: null},
        retryInformation: createInitialRetryInformation(),
        overallStatus: computeOverallJobStatus(platformStatuses),
        scheduleMode: 'scheduled',
        scheduledAt: normalizedScheduledAt,
        scheduleTimezone: normalizedTimezone,
        platformScheduleTypes: defaultScheduleTypes(input, 'manual_reminder'),
        instagramScheduleFallback: 'reminder',
        instagramReminderNote: buildReminderNote(),
        cancelledAt: null,
        executionLockId: null,
        lockedAt: null,
        retryAfterAt: null,
        retryCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
      };

      await store.saveJob(reminderJob);
      await store.upsertContentLibrary(buildContentLibraryRecord(reminderJob));
      await store.appendAuditLog(reminderJob.userId, 'INSTAGRAM_SCHEDULE_REMINDER_CREATED', {
        jobId: reminderJob.jobId,
        scheduledAt: normalizedScheduledAt,
        scheduleTimezone: normalizedTimezone,
      });

      return reminderJob;
    }

    if (!hasLocalDeviceReference) {
      throw new AppError(
        'Automatic Instagram scheduling requires a selected device video or an accessible direct HTTPS video URL. Provide an HTTPS video URL or select Scheduled Reminder mode instead.',
        {
          statusCode: 400,
          code: 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED',
          details: {
            requiresHttpsMediaUrl: true,
            recommendedFallback: 'reminder',
          },
          expose: true,
        }
      );
    }

    validateInstagramReelMetadata(
      input.sourceType,
      sanitizedVideoRef,
      input.instagramContent,
      false
    );

    const platformStatuses: PublishingJobRecord['platformStatuses'] = {
      youtube: 'not_selected',
      facebook: 'not_selected',
      instagram: 'scheduled',
    };
    const localScheduledVideoRef: VideoFileReference = {
      ...sanitizedVideoRef,
      temporaryMediaUrl: null,
    };

    const localScheduledJob: PublishingJobRecord = {
      jobId: generateJobId(),
      userId: input.userId,
      ...(input.idempotencyKey ? {idempotencyKey: input.idempotencyKey} : {}),
      sourceType: input.sourceType,
      videoFileReference: localScheduledVideoRef,
      thumbnailReference: sanitizedThumbRef,
      youtubeContent: input.youtubeContent,
      facebookContent: input.facebookContent,
      instagramContent: input.instagramContent,
      platformStatuses,
      platformPostIds: {youtube: null, facebook: null, instagram: null},
      publishedUrls: {youtube: null, facebook: null, instagram: null},
      retryInformation: createInitialRetryInformation(),
      overallStatus: computeOverallJobStatus(platformStatuses),
      scheduleMode: 'scheduled',
      scheduledAt: normalizedScheduledAt,
      scheduleTimezone: normalizedTimezone,
      platformScheduleTypes: defaultScheduleTypes(input, 'backend_scheduler'),
      instagramScheduleFallback: 'auto',
      instagramReminderNote: null,
      cancelledAt: null,
      executionLockId: null,
      lockedAt: null,
      retryAfterAt: null,
      retryCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
    };

    await store.saveJob(localScheduledJob);
    await store.upsertContentLibrary(buildContentLibraryRecord(localScheduledJob));
    await store.appendAuditLog(localScheduledJob.userId, 'INSTAGRAM_SCHEDULED_JOB_CREATED', {
      jobId: localScheduledJob.jobId,
      scheduledAt: normalizedScheduledAt,
      scheduleTimezone: normalizedTimezone,
      mediaSource: 'ephemeral_relay_device_video',
    });

    return localScheduledJob;
  }

  validateInstagramReelMetadata(
    input.sourceType,
    sanitizedVideoRef,
    input.instagramContent,
    true
  );

  const urlCheck = await verifyMediaUrlAccessibility(rawMediaUrl, {
    scheduledAtIso: normalizedScheduledAt,
    nowMs,
  });

  if (!urlCheck.accessible || !urlCheck.normalizedUrl) {
    throw new AppError(
      `${urlCheck.reason ?? 'HTTPS media URL is not accessible.'} Automatic Instagram scheduling requires a publicly accessible, non-expiring HTTPS video URL (or switch to Scheduled Reminder mode).`,
      {
        statusCode: 400,
        code: urlCheck.errorCode ?? 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
        details: {
          statusCode: urlCheck.statusCode,
          contentType: urlCheck.contentType,
          expiresAtIso: urlCheck.expiresAtIso,
          recommendedFallback: 'reminder',
        },
        expose: true,
      }
    );
  }

  const platformStatuses: PublishingJobRecord['platformStatuses'] = {
    youtube: 'not_selected',
    facebook: 'not_selected',
    instagram: 'scheduled',
  };

  const finalVideoRef: VideoFileReference = {
    ...sanitizedVideoRef,
    storageProvider:
      sanitizedVideoRef.storageProvider === 'local_device_reference'
        ? 'external_url'
        : sanitizedVideoRef.storageProvider,
    temporaryMediaUrl: urlCheck.normalizedUrl,
  };

  const job: PublishingJobRecord = {
    jobId: generateJobId(),
    userId: input.userId,
    ...(input.idempotencyKey ? {idempotencyKey: input.idempotencyKey} : {}),
    sourceType: input.sourceType,
    videoFileReference: finalVideoRef,
    thumbnailReference: sanitizedThumbRef,
    youtubeContent: input.youtubeContent,
    facebookContent: input.facebookContent,
    instagramContent: input.instagramContent,
    platformStatuses,
    platformPostIds: {youtube: null, facebook: null, instagram: null},
    publishedUrls: {youtube: null, facebook: null, instagram: null},
    retryInformation: createInitialRetryInformation(),
    overallStatus: computeOverallJobStatus(platformStatuses),
    scheduleMode: 'scheduled',
    scheduledAt: normalizedScheduledAt,
    scheduleTimezone: normalizedTimezone,
    platformScheduleTypes: defaultScheduleTypes(input, 'backend_scheduler'),
    instagramScheduleFallback: 'auto',
    instagramReminderNote: null,
    cancelledAt: null,
    executionLockId: null,
    lockedAt: null,
    retryAfterAt: null,
    retryCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
    completedAt: null,
  };

  await store.saveJob(job);
  await store.upsertContentLibrary(buildContentLibraryRecord(job));
  await store.appendAuditLog(job.userId, 'INSTAGRAM_SCHEDULED_JOB_CREATED', {
    jobId: job.jobId,
    scheduledAt: normalizedScheduledAt,
    scheduleTimezone: normalizedTimezone,
  });

  return job;
}

export async function updateOrRescheduleScheduledJob(
  jobId: string,
  userId: string,
  patch: UpdateScheduledJobInput,
  options: ScheduledWorkerOptions = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const verifyMediaUrlAccessibility =
    options.verifyMediaUrlAccessibility ?? checkHttpsMediaUrlAccessibility;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = options.nowIso ?? new Date(nowMs).toISOString();

  const existing = await store.getJobById(jobId);
  if (!existing || existing.userId !== userId) {
    throw new NotFoundError('Scheduled publishing job was not found.');
  }

  if (
    existing.overallStatus === 'published' ||
    existing.platformStatuses.instagram === 'published'
  ) {
    throw new AppError('Published jobs cannot be edited or rescheduled.', {
      statusCode: 409,
      code: 'JOB_ALREADY_PUBLISHED',
      expose: true,
    });
  }

  if (existing.overallStatus === 'cancelled' || existing.cancelledAt) {
    throw new AppError('Cancelled jobs cannot be edited or rescheduled.', {
      statusCode: 409,
      code: 'JOB_ALREADY_CANCELLED',
      expose: true,
    });
  }

  const lockTtlMs = options.lockTtlMs ?? INSTAGRAM_SCHEDULE_LOCK_TTL_MS;
  if (isScheduleLockActive(existing, nowMs, lockTtlMs) && existing.overallStatus === 'publishing') {
    throw new AppError('This job is currently publishing on Instagram and cannot be edited right now.', {
      statusCode: 409,
      code: 'JOB_CURRENTLY_PUBLISHING',
      expose: true,
    });
  }

  if (!existing.instagramContent.enabled) {
    throw new AppError(
      'This endpoint only manages Instagram scheduled jobs and preserves YouTube/Facebook native scheduling.',
      {
        statusCode: 400,
        code: 'INSTAGRAM_NOT_ENABLED_ON_JOB',
        expose: true,
      }
    );
  }

  const nextScheduledAt = patch.scheduledAt
    ? assertFutureScheduledIso(patch.scheduledAt, nowMs)
    : existing.scheduledAt
      ? assertFutureScheduledIso(existing.scheduledAt, nowMs)
      : (() => {
          throw new ValidationError('scheduledAt is required when rescheduling a job.');
        })();

  const nextTimezone = assertValidTimezone(
    patch.scheduleTimezone ?? existing.scheduleTimezone ?? DEFAULT_SCHEDULE_TIMEZONE
  );

  const nextInstagramContent: InstagramContentPayload = {
    ...existing.instagramContent,
    ...(patch.instagramContent ?? {}),
  };

  const nextUrlRaw =
    patch.temporaryMediaUrl !== undefined
      ? patch.temporaryMediaUrl?.trim() || null
      : existing.videoFileReference.temporaryMediaUrl?.trim() || null;

  const fallbackMode =
    patch.instagramScheduleFallback ??
    (nextUrlRaw ? 'auto' : existing.instagramScheduleFallback ?? 'auto');

  let nextVideoRef: VideoFileReference = {...existing.videoFileReference};
  let nextIgStatus: PlatformPublishStatus;
  let nextIgScheduleType: PlatformScheduleType;
  let nextReminderNote: string | null = null;
  const hasLocalDeviceRef =
    nextVideoRef.storageProvider === 'local_device_reference' &&
    Boolean(nextVideoRef.deviceMediaId?.trim());

  if (!nextUrlRaw) {
    if (fallbackMode === 'reminder') {
      validateInstagramReelMetadata(
        existing.sourceType,
        nextVideoRef,
        nextInstagramContent,
        false
      );
      nextVideoRef.temporaryMediaUrl = null;
      nextIgStatus = 'reminder_pending';
      nextIgScheduleType = 'manual_reminder';
      nextReminderNote = buildReminderNote();
    } else if (hasLocalDeviceRef) {
      validateInstagramReelMetadata(
        existing.sourceType,
        nextVideoRef,
        nextInstagramContent,
        false
      );
      nextVideoRef.temporaryMediaUrl = null;
      nextIgStatus = 'scheduled';
      nextIgScheduleType = 'backend_scheduler';
    } else {
      throw new AppError(
        'Automatic Instagram scheduling requires an accessible direct HTTPS video URL or a local device video reference. Provide an HTTPS video URL or choose Scheduled Reminder mode.',
        {
          statusCode: 400,
          code: 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED',
          details: {recommendedFallback: 'reminder'},
          expose: true,
        }
      );
    }
  } else {
    nextVideoRef.temporaryMediaUrl = nextUrlRaw;
    validateInstagramReelMetadata(
      existing.sourceType,
      nextVideoRef,
      nextInstagramContent,
      true
    );
    const urlCheck = await verifyMediaUrlAccessibility(nextUrlRaw, {
      scheduledAtIso: nextScheduledAt,
      nowMs,
    });
    if (!urlCheck.accessible || !urlCheck.normalizedUrl) {
      throw new AppError(
        urlCheck.reason ?? 'Provided HTTPS video URL is not accessible.',
        {
          statusCode: 400,
          code: urlCheck.errorCode ?? 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
          details: {
            statusCode: urlCheck.statusCode,
            contentType: urlCheck.contentType,
            expiresAtIso: urlCheck.expiresAtIso,
            recommendedFallback: 'reminder',
          },
          expose: true,
        }
      );
    }
    nextVideoRef.temporaryMediaUrl = urlCheck.normalizedUrl;
    nextIgStatus = 'scheduled';
    nextIgScheduleType = 'backend_scheduler';
  }

  const nextPlatformStatuses = {
    ...existing.platformStatuses,
    instagram: nextIgStatus,
  };

  const updated: PublishingJobRecord = {
    ...existing,
    videoFileReference: nextVideoRef,
    instagramContent: nextInstagramContent,
    platformStatuses: nextPlatformStatuses,
    overallStatus: computeOverallJobStatus(nextPlatformStatuses),
    scheduleMode: 'scheduled',
    scheduledAt: nextScheduledAt,
    scheduleTimezone: nextTimezone,
    platformScheduleTypes: {
      ...(existing.platformScheduleTypes ?? {
        youtube: 'none',
        facebook: 'none',
        instagram: nextIgScheduleType,
      }),
      instagram: nextIgScheduleType,
    },
    instagramScheduleFallback: fallbackMode,
    instagramReminderNote: nextReminderNote,
    retryInformation: {
      ...existing.retryInformation,
      instagram: {
        ...existing.retryInformation.instagram,
        lastError: null,
        lastErrorCode: null,
      },
    },
    executionLockId: null,
    lockedAt: null,
    retryAfterAt: null,
    retryCount: 0,
    updatedAt: nowIso,
  };

  await store.saveJob(updated);
  await store.upsertContentLibrary(buildContentLibraryRecord(updated));
  await store.appendAuditLog(userId, 'INSTAGRAM_SCHEDULE_UPDATED', {
    jobId: updated.jobId,
    scheduledAt: updated.scheduledAt,
    scheduleTimezone: updated.scheduleTimezone,
    overallStatus: updated.overallStatus,
  });

  return updated;
}

export async function cancelScheduledPublishingJob(
  jobId: string,
  userId: string,
  options: ScheduledWorkerOptions = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = options.nowIso ?? new Date(nowMs).toISOString();

  const existing = await store.getJobById(jobId);
  if (!existing || existing.userId !== userId) {
    throw new NotFoundError('Scheduled publishing job was not found.');
  }

  if (existing.overallStatus === 'published') {
    throw new AppError('Already published jobs cannot be cancelled.', {
      statusCode: 409,
      code: 'JOB_ALREADY_PUBLISHED',
      expose: true,
    });
  }

  if (existing.overallStatus === 'cancelled' || existing.cancelledAt) {
    return existing;
  }

  const lockTtlMs = options.lockTtlMs ?? INSTAGRAM_SCHEDULE_LOCK_TTL_MS;
  if (isScheduleLockActive(existing, nowMs, lockTtlMs) && existing.overallStatus === 'publishing') {
    throw new AppError('This job is actively publishing right now and cannot be cancelled mid-upload.', {
      statusCode: 409,
      code: 'JOB_CURRENTLY_PUBLISHING',
      expose: true,
    });
  }

  const nextStatuses = {...existing.platformStatuses};
  for (const platform of ['youtube', 'facebook', 'instagram'] as const) {
    if (
      nextStatuses[platform] !== 'not_selected' &&
      nextStatuses[platform] !== 'published'
    ) {
      nextStatuses[platform] = 'cancelled';
    }
  }

  const cancelled: PublishingJobRecord = {
    ...existing,
    platformStatuses: nextStatuses,
    overallStatus: computeOverallJobStatus(nextStatuses),
    cancelledAt: nowIso,
    executionLockId: null,
    lockedAt: null,
    retryAfterAt: null,
    updatedAt: nowIso,
  };

  await store.saveJob(cancelled);
  await store.upsertContentLibrary(buildContentLibraryRecord(cancelled));
  await deleteEphemeralInstagramMediaForJob(
    userId,
    cancelled.jobId,
    undefined,
    options.ephemeralStorageDir
  );
  await store.appendAuditLog(userId, 'INSTAGRAM_SCHEDULE_CANCELLED', {
    jobId: cancelled.jobId,
    cancelledAt: nowIso,
  });

  return cancelled;
}

async function persistJobTransition(
  store: PublishingStore,
  job: PublishingJobRecord,
  auditAction: string,
  auditMetadata: Record<string, unknown>,
  isPublishedTransition = false
): Promise<boolean> {
  let saved = false;
  const maxAttempts = isPublishedTransition ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await store.saveJob(job);
      saved = true;
      break;
    } catch (error) {
      logger.error('Failed saving Instagram scheduled job state transition', {
        jobId: job.jobId,
        auditAction,
        attempt,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (!saved) {
    return false;
  }

  try {
    await store.upsertContentLibrary(buildContentLibraryRecord(job));
  } catch (error) {
    logger.warn('Failed updating content_library after Instagram scheduled job transition', {
      jobId: job.jobId,
      auditAction,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  try {
    await store.appendAuditLog(job.userId, auditAction, auditMetadata);
  } catch (error) {
    logger.warn('Failed appending audit log after Instagram scheduled job transition', {
      jobId: job.jobId,
      auditAction,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return true;
}

export async function runInstagramScheduledPublishTick(
  options: ScheduledWorkerOptions = {}
): Promise<ScheduledTickSummary> {
  const store = options.store ?? defaultPublishingStore;
  const instagramAdapter = options.instagramAdapter ?? publishToInstagram;
  const verifyMediaUrlAccessibility =
    options.verifyMediaUrlAccessibility ?? checkHttpsMediaUrlAccessibility;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = options.nowIso ?? new Date(nowMs).toISOString();
  const limitCount = options.limit ?? 20;
  const lockTtlMs = options.lockTtlMs ?? INSTAGRAM_SCHEDULE_LOCK_TTL_MS;

  const dueJobs = await store.listDueScheduledJobs(
    nowIso,
    limitCount,
    options.userId ? {userId: options.userId} : undefined
  );
  const outcomes: ScheduledTickJobOutcome[] = [];

  let published = 0;
  let integrationPending = 0;
  let retried = 0;
  let failed = 0;
  let skippedLocked = 0;

  for (const candidate of dueJobs) {
    const lockId = `lock_${crypto.randomUUID()}`;
    const lockedJob = await store.acquireScheduleLock(
      candidate.jobId,
      lockId,
      nowIso,
      lockTtlMs
    );

    if (!lockedJob) {
      skippedLocked += 1;
      let skipReason: ScheduleEligibilityReason | 'missing' | 'unknown' = 'unknown';
      let latestJob: PublishingJobRecord | null = null;
      try {
        latestJob = await store.getJobById(candidate.jobId);
        skipReason = latestJob
          ? classifyInstagramScheduleEligibility(latestJob, nowMs, lockTtlMs)
          : 'missing';
      } catch {
        skipReason = classifyInstagramScheduleEligibility(candidate, nowMs, lockTtlMs);
      }

      const diagnosticJob = latestJob ?? candidate;
      const lockedAtMs = diagnosticJob.lockedAt ? Date.parse(diagnosticJob.lockedAt) : NaN;
      const lockAgeMs = Number.isNaN(lockedAtMs) ? null : nowMs - lockedAtMs;
      const skipMessages: Record<ScheduleEligibilityReason | 'missing' | 'unknown', string> = {
        active_lock: 'Skipped because another worker currently holds an active publish lock.',
        cancelled: 'Skipped because the scheduled job was cancelled.',
        not_instagram_scheduler:
          'Skipped because this job is not managed by the Instagram backend scheduler.',
        already_published: 'Skipped because this Instagram post was already published.',
        ineligible_status: `Skipped because Instagram status is "${diagnosticJob.platformStatuses.instagram}".`,
        not_due: 'Skipped because the scheduled publish time has not been reached yet.',
        retry_backoff: 'Skipped because the job is waiting for its retry backoff window.',
        eligible: 'Skipped due to concurrent lock contention during transaction.',
        missing: 'Skipped because the job document no longer exists.',
        unknown: 'Skipped due to active lock, cancellation, backoff window, or prior publish.',
      };

      logger.info('Instagram scheduled job skipped during lock acquisition', {
        jobId: candidate.jobId,
        skipReason,
        overallStatus: diagnosticJob.overallStatus,
        instagramStatus: diagnosticJob.platformStatuses.instagram,
        platformScheduleType: diagnosticJob.platformScheduleTypes?.instagram ?? null,
        hasExecutionLock: Boolean(diagnosticJob.executionLockId),
        lockAgeMs,
      });

      outcomes.push({
        jobId: candidate.jobId,
        userId: candidate.userId,
        action: 'skipped_locked',
        status: diagnosticJob.platformStatuses.instagram,
        postId: diagnosticJob.platformPostIds.instagram,
        publishedUrl: diagnosticJob.publishedUrls.instagram,
        errorCode: `SKIP_${skipReason.toUpperCase()}`,
        errorMessage: skipMessages[skipReason],
      });
      continue;
    }

    let outcome: PlatformPublishOutcome;
    try {
      const stagedCover = await resolveStagedEphemeralMediaForJob(
        lockedJob.userId,
        lockedJob.jobId,
        nowMs,
        'cover',
        options.ephemeralStorageDir
      );
      let resolvedCoverUrl: string | null = null;
      if (stagedCover) {
        try {
          resolvedCoverUrl = buildEphemeralInstagramDeliveryUrl({
            mediaId: stagedCover.mediaId,
            token: stagedCover.token,
            publicOrigin: options.publicRelayOrigin,
            mediaRoutePrefix: options.mediaRelayRoutePrefix,
            allowHttpForLocalTest: options.allowInsecureRelayForTest,
          });
        } catch {
          resolvedCoverUrl = null;
        }
      }

      const rawScheduledUrl = lockedJob.videoFileReference.temporaryMediaUrl?.trim() ?? '';
      if (rawScheduledUrl) {
        const urlCheck = await verifyMediaUrlAccessibility(rawScheduledUrl, {nowMs});
        if (!urlCheck.accessible || !urlCheck.normalizedUrl) {
          outcome = {
            platform: 'instagram',
            status: 'failed',
            postId: null,
            publishedUrl: null,
            errorCode: urlCheck.errorCode ?? 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
            errorMessage:
              urlCheck.reason ??
              'Scheduled Instagram HTTPS media URL is no longer accessible or has expired.',
          };
        } else {
          outcome = await instagramAdapter(
            {
              userId: lockedJob.userId,
              sourceType: lockedJob.sourceType,
              videoFileReference: {
                ...lockedJob.videoFileReference,
                temporaryMediaUrl: urlCheck.normalizedUrl,
              },
              content: lockedJob.instagramContent,
              coverUrl: resolvedCoverUrl,
            },
            {
              fetchFn: options.fetchFn,
              maxPollAttempts: 45,
              pollIntervalMs: 3000,
              ...(options.allowInsecureRelayForTest
                ? {allowInsecureRelayUrlForTest: true}
                : {}),
            }
          );
        }
      } else {
        const stagedVideo = await resolveStagedEphemeralMediaForJob(
          lockedJob.userId,
          lockedJob.jobId,
          nowMs,
          'video',
          options.ephemeralStorageDir
        );
        if (!stagedVideo) {
          outcome = {
            platform: 'instagram',
            status: 'failed',
            postId: null,
            publishedUrl: null,
            errorCode: 'INSTAGRAM_STAGED_MEDIA_MISSING',
            errorMessage:
              'Scheduled Instagram video could not be found in persistent server/cloud storage. Re-upload the video from the device where you scheduled it to retry automatically.',
          };
        } else {
          const deliveryUrl = buildEphemeralInstagramDeliveryUrl({
            mediaId: stagedVideo.mediaId,
            token: stagedVideo.token,
            publicOrigin: options.publicRelayOrigin,
            mediaRoutePrefix: options.mediaRelayRoutePrefix,
            allowHttpForLocalTest: options.allowInsecureRelayForTest,
          });
          // Verify the generated HTTPS delivery endpoint can actually serve the staged video bytes
          const deliveryCheck = await openEphemeralMediaForDelivery(
            stagedVideo.mediaId,
            stagedVideo.token,
            'bytes=0-0',
            nowMs,
            options.ephemeralStorageDir
          );
          if (deliveryCheck.status !== 'ok') {
            outcome = {
              platform: 'instagram',
              status: 'failed',
              postId: null,
              publishedUrl: null,
              errorCode: 'INSTAGRAM_STAGED_MEDIA_MISSING',
              errorMessage:
                'Scheduled Instagram video could not be verified in server storage. Open JEENEX LIVE on the device where you scheduled it to retry automatically.',
            };
          } else {
            outcome = await instagramAdapter(
              {
                userId: lockedJob.userId,
                sourceType: lockedJob.sourceType,
                videoFileReference: {
                  ...lockedJob.videoFileReference,
                  fileSizeBytes: stagedVideo.fileSizeBytes,
                  mimeType: stagedVideo.mimeType,
                  temporaryMediaUrl: deliveryUrl,
                },
                content: lockedJob.instagramContent,
                coverUrl: resolvedCoverUrl,
              },
              {
                fetchFn: options.fetchFn,
                maxPollAttempts: 45,
                pollIntervalMs: 3000,
                ...(options.allowInsecureRelayForTest
                  ? {allowInsecureRelayUrlForTest: true}
                  : {}),
              }
            );
          }
        }
      }
    } catch (err) {
      outcome = {
        platform: 'instagram',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode:
          err instanceof AppError ? err.code : 'INSTAGRAM_WORKER_UNEXPECTED_ERROR',
        errorMessage:
          err instanceof Error
            ? err.message
            : 'Unexpected error inside Instagram scheduled worker.',
      };
    }

    const finishedAtIso = options.nowIso ?? new Date().toISOString();
    const prevRetry = lockedJob.retryInformation.instagram;

    if (outcome.status === 'published') {
      // Never delete immediately after publish: retain for 24 hours, then auto-clean via background scheduler
      const cleanupMeta = await markScheduledMediaPublishedForDelayedCleanup(
        lockedJob.userId,
        lockedJob.jobId,
        nowMs,
        POST_PUBLISH_CLEANUP_DELAY_MS,
        options.ephemeralStorageDir
      );

      const nextStatuses = {
        ...lockedJob.platformStatuses,
        instagram: 'published' as const,
      };
      const nextOverall = computeOverallJobStatus(nextStatuses);
      const updatedJob: PublishingJobRecord = {
        ...lockedJob,
        platformStatuses: nextStatuses,
        platformPostIds: {
          ...lockedJob.platformPostIds,
          instagram: outcome.postId,
        },
        publishedUrls: {
          ...lockedJob.publishedUrls,
          instagram: outcome.publishedUrl,
        },
        retryInformation: {
          ...lockedJob.retryInformation,
          instagram: {
            attempts: prevRetry.attempts + 1,
            lastError: null,
            lastErrorCode: null,
            lastAttemptAt: finishedAtIso,
          },
        },
        overallStatus: nextOverall,
        executionLockId: null,
        lockedAt: null,
        retryAfterAt: null,
        updatedAt: finishedAtIso,
        completedAt: nextOverall === 'published' ? finishedAtIso : null,
      };

      const saved = await persistJobTransition(
        store,
        updatedJob,
        'INSTAGRAM_SCHEDULED_PUBLISHED',
        {
          jobId: updatedJob.jobId,
          postId: outcome.postId,
          cloudCleanupAfter: cleanupMeta.deleteAfterIso,
        },
        true
      );
      if (!saved) {
        logger.error(
          'CRITICAL: Instagram Reel published on Meta but failed to persist job record; postId logged to prevent duplicate retry',
          {
            jobId: updatedJob.jobId,
            userId: updatedJob.userId,
            postId: outcome.postId,
          }
        );
      }

      published += 1;
      outcomes.push({
        jobId: updatedJob.jobId,
        userId: updatedJob.userId,
        action: 'published',
        status: 'published',
        postId: outcome.postId,
        publishedUrl: outcome.publishedUrl,
        errorCode: null,
        errorMessage: null,
      });
      continue;
    }

    if (outcome.status === 'integration_pending') {
      const nextStatuses = {
        ...lockedJob.platformStatuses,
        instagram: 'integration_pending' as const,
      };
      const updatedJob: PublishingJobRecord = {
        ...lockedJob,
        platformStatuses: nextStatuses,
        retryInformation: {
          ...lockedJob.retryInformation,
          instagram: {
            attempts: prevRetry.attempts + 1,
            lastError: outcome.errorMessage,
            lastErrorCode: outcome.errorCode,
            lastAttemptAt: finishedAtIso,
          },
        },
        overallStatus: computeOverallJobStatus(nextStatuses),
        executionLockId: null,
        lockedAt: null,
        retryAfterAt: null,
        updatedAt: finishedAtIso,
        completedAt: null,
      };

      await persistJobTransition(
        store,
        updatedJob,
        'INSTAGRAM_SCHEDULED_INTEGRATION_PENDING',
        {
          jobId: updatedJob.jobId,
          errorCode: outcome.errorCode,
        }
      );

      integrationPending += 1;
      outcomes.push({
        jobId: updatedJob.jobId,
        userId: updatedJob.userId,
        action: 'integration_pending',
        status: 'integration_pending',
        postId: null,
        publishedUrl: null,
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
      });
      continue;
    }

    // Failed outcome: evaluate retry vs terminal failure
    const nextRetryCount = (lockedJob.retryCount ?? 0) + 1;
    const isNonRetryable = Boolean(
      outcome.errorCode && NON_RETRYABLE_INSTAGRAM_ERROR_CODES.has(outcome.errorCode)
    );
    const shouldRetry = !isNonRetryable && nextRetryCount < MAX_INSTAGRAM_SCHEDULE_RETRIES;

    if (shouldRetry) {
      const backoffMins =
        RETRY_BACKOFF_MINUTES[nextRetryCount - 1] ?? RETRY_BACKOFF_MINUTES[RETRY_BACKOFF_MINUTES.length - 1]!;
      const retryAfterIso = new Date(nowMs + backoffMins * 60 * 1000).toISOString();
      const nextStatuses = {
        ...lockedJob.platformStatuses,
        instagram: 'scheduled' as const,
      };
      const deferredJob: PublishingJobRecord = {
        ...lockedJob,
        platformStatuses: nextStatuses,
        retryInformation: {
          ...lockedJob.retryInformation,
          instagram: {
            attempts: prevRetry.attempts + 1,
            lastError: outcome.errorMessage,
            lastErrorCode: outcome.errorCode,
            lastAttemptAt: finishedAtIso,
          },
        },
        overallStatus: computeOverallJobStatus(nextStatuses),
        executionLockId: null,
        lockedAt: null,
        retryCount: nextRetryCount,
        retryAfterAt: retryAfterIso,
        updatedAt: finishedAtIso,
      };

      await persistJobTransition(
        store,
        deferredJob,
        'INSTAGRAM_SCHEDULED_RETRY_QUEUED',
        {
          jobId: deferredJob.jobId,
          retryCount: nextRetryCount,
          retryAfterAt: retryAfterIso,
          errorCode: outcome.errorCode,
        }
      );

      retried += 1;
      outcomes.push({
        jobId: deferredJob.jobId,
        userId: deferredJob.userId,
        action: 'retried',
        status: 'scheduled',
        postId: null,
        publishedUrl: null,
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
      });
    } else {
      // Retain failed scheduled video for safe retry instead of deleting it prematurely
      if (outcome.errorCode !== 'INSTAGRAM_STAGED_MEDIA_MISSING') {
        await markScheduledMediaFailedRetained(
          lockedJob.userId,
          lockedJob.jobId,
          options.ephemeralStorageDir
        );
      }
      const nextStatuses = {
        ...lockedJob.platformStatuses,
        instagram: 'failed' as const,
      };
      const failedJob: PublishingJobRecord = {
        ...lockedJob,
        platformStatuses: nextStatuses,
        retryInformation: {
          ...lockedJob.retryInformation,
          instagram: {
            attempts: prevRetry.attempts + 1,
            lastError: outcome.errorMessage,
            lastErrorCode: outcome.errorCode,
            lastAttemptAt: finishedAtIso,
          },
        },
        overallStatus: computeOverallJobStatus(nextStatuses),
        executionLockId: null,
        lockedAt: null,
        retryCount: nextRetryCount,
        retryAfterAt: null,
        updatedAt: finishedAtIso,
      };

      await persistJobTransition(
        store,
        failedJob,
        'INSTAGRAM_SCHEDULED_FAILED',
        {
          jobId: failedJob.jobId,
          retryCount: nextRetryCount,
          errorCode: outcome.errorCode,
        }
      );

      logger.error('Instagram scheduled job failed', {
        jobId: failedJob.jobId,
        retryCount: nextRetryCount,
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
      });

      failed += 1;
      outcomes.push({
        jobId: failedJob.jobId,
        userId: failedJob.userId,
        action: 'failed',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
      });
    }
  }

  logger.info('Instagram scheduled publishing tick completed', {
    scanned: dueJobs.length,
    published,
    integrationPending,
    retried,
    failed,
    skippedLocked,
    outcomesSummary: outcomes.map((o) => ({
      jobId: o.jobId,
      action: o.action,
      status: o.status,
      errorCode: o.errorCode,
    })),
  });

  return {
    executedAt: nowIso,
    scanned: dueJobs.length,
    processed: published + integrationPending + retried + failed,
    published,
    integrationPending,
    retried,
    failed,
    skippedLocked,
    outcomes,
  };
}
