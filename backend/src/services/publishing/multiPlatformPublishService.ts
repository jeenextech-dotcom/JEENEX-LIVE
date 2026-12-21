import type {
  FacebookContentPayload,
  FacebookUploadSessionPayload,
  InstagramContentPayload,
  InstagramUploadSessionPayload,
  PlatformId,
  PlatformPublishOutcome,
  PlatformPublishStatus,
  PublishingJobRecord,
  PublishingSourceType,
  ThumbnailReference,
  VideoFileReference,
  YouTubeContentPayload,
  YouTubeUploadSessionPayload,
} from '../../types/publishing.js';
import {AppError, NotFoundError} from '../../utils/errors.js';
import {
  EPHEMERAL_MEDIA_TTL_MS,
  INSTAGRAM_MAX_MEDIA_BYTES,
  POST_PUBLISH_CLEANUP_DELAY_MS,
  deleteEphemeralInstagramMediaForJob,
  markScheduledMediaFailedRetained,
  markScheduledMediaPublishedForDelayedCleanup,
  resolveDeliveryUrlForStagedMedia,
  resolvePublicBackendHttpsOrigin,
  resolveStagedEphemeralMediaForJob,
} from '../media/ephemeralMediaRelayService.js';
import {getConfiguredCloudStorageClient} from '../media/persistentMediaStorage.js';
import type {FacebookConnectionStore} from '../platforms/facebookOAuthService.js';
import {
  initiateFacebookUploadSession,
  publishToFacebook,
  verifyAndCompleteFacebookUpload,
} from '../platforms/facebookPublishingService.js';
import {
  publishToInstagram,
  verifyInstagramUploadReadiness,
} from '../platforms/instagramPublishingService.js';
import type {YouTubeConnectionStore} from '../platforms/youtubeOAuthService.js';
import {
  initiateYouTubeResumableUploadSession,
  publishToYouTube,
  publishYouTubeVideoFromStream,
  verifyAndCompleteYouTubeUpload,
  type PlatformConnectionDoc,
} from '../platforms/youtubePublishingService.js';
import {
  validateFacebookPublishing,
  validateInstagramPublishing,
  validateYouTubePublishing,
} from './mediaValidationService.js';
import {
  buildContentLibraryRecord,
  createInitialPlatformStatuses,
  createInitialRetryInformation,
  DEFAULT_SCHEDULE_LOCK_TTL_MS,
  defaultPublishingStore,
  generateJobId,
  isScheduleLockActive,
  type PublishingStore,
} from './publishingJobService.js';
import {ALL_PLATFORMS, computeOverallJobStatus} from './publishingStatusService.js';

export interface PlatformPublishAdapters {
  youtube: typeof publishToYouTube;
  facebook: typeof publishToFacebook;
  instagram: typeof publishToInstagram;
}

const defaultAdapters: PlatformPublishAdapters = {
  youtube: publishToYouTube,
  facebook: publishToFacebook,
  instagram: publishToInstagram,
};

export interface CreatePublishingJobInput {
  userId: string;
  idempotencyKey?: string;
  mode: 'draft' | 'publish';
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  thumbnailReference: ThumbnailReference | null;
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
  deferYouTubeClientUpload?: boolean;
  deferFacebookClientUpload?: boolean;
  deferInstagramClientUpload?: boolean;
  frontendOrigin?: string | null;
}

export interface ExecutionWithYouTubeSessionResult {
  job: PublishingJobRecord;
  youtubeUploadSession: YouTubeUploadSessionPayload | null;
  facebookUploadSession?: FacebookUploadSessionPayload | null;
  instagramUploadSession?: InstagramUploadSessionPayload | null;
}

export interface PublishExecutionOptions {
  store?: PublishingStore;
  adapters?: PlatformPublishAdapters;
  deferYouTubeClientUpload?: boolean;
  deferFacebookClientUpload?: boolean;
  deferInstagramClientUpload?: boolean;
  frontendOrigin?: string | null;
  youtubeConnectionStore?: YouTubeConnectionStore;
  facebookConnectionStore?: FacebookConnectionStore;
  loadInstagramConnection?: (userId: string) => Promise<PlatformConnectionDoc | null>;
  fetchFn?: typeof fetch;
  publicRelayOrigin?: string | null;
  mediaRelayRoutePrefix?: string;
  allowInsecureRelayForTest?: boolean;
  ephemeralStorageDir?: string;
  maxPollAttempts?: number;
  pollIntervalMs?: number;
}

function isPlatformAlreadyCompleted(
  job: PublishingJobRecord,
  platform: PlatformId
): boolean {
  const status = job.platformStatuses[platform];
  return (
    (status === 'published' || status === 'scheduled') &&
    Boolean(job.platformPostIds[platform])
  );
}

function isPlatformNonRetryable(status: PlatformPublishStatus): boolean {
  return (
    status === 'not_selected' ||
    status === 'published' ||
    status === 'scheduled' ||
    status === 'reminder_pending' ||
    status === 'cancelled'
  );
}

async function runSinglePlatform(
  job: PublishingJobRecord,
  platform: PlatformId,
  adapters: PlatformPublishAdapters,
  options: PublishExecutionOptions
): Promise<{
  outcome: PlatformPublishOutcome;
  youtubeUploadSession?: YouTubeUploadSessionPayload | null;
  facebookUploadSession?: FacebookUploadSessionPayload | null;
  instagramUploadSession?: InstagramUploadSessionPayload | null;
  markUploading?: boolean;
}> {
  // Prevent duplicate publishing if platform already succeeded or was natively scheduled on this job
  if (isPlatformAlreadyCompleted(job, platform)) {
    return {
      outcome: {
        platform,
        status: job.platformStatuses[platform] === 'scheduled' ? 'scheduled' : 'published',
        postId: job.platformPostIds[platform],
        publishedUrl: job.publishedUrls[platform],
        errorCode: null,
        errorMessage: null,
      },
    };
  }

  if (platform === 'youtube') {
    if (!job.youtubeContent.enabled) {
      return {
        outcome: {
          platform: 'youtube',
          status: 'not_selected',
          postId: null,
          publishedUrl: null,
          errorCode: null,
          errorMessage: null,
        },
      };
    }
    const validation = validateYouTubePublishing(
      job.sourceType,
      job.videoFileReference,
      job.youtubeContent
    );
    if (!validation.valid) {
      return {
        outcome: {
          platform: 'youtube',
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode: 'YOUTUBE_VALIDATION_FAILED',
          errorMessage: validation.errors.join(' '),
        },
      };
    }

    if (options.deferYouTubeClientUpload) {
      const initResult = await initiateYouTubeResumableUploadSession(
        {
          jobId: job.jobId,
          userId: job.userId,
          sourceType: job.sourceType,
          videoFileReference: job.videoFileReference,
          content: job.youtubeContent,
          frontendOrigin: options.frontendOrigin,
        },
        {
          connectionStore: options.youtubeConnectionStore,
          fetchFn: options.fetchFn,
        }
      );

      if (initResult.ok) {
        return {
          markUploading: true,
          youtubeUploadSession: initResult.session,
          outcome: {
            platform: 'youtube',
            status: 'integration_pending', // overwritten to 'uploading' when markUploading is true
            postId: null,
            publishedUrl: null,
            errorCode: null,
            errorMessage: null,
          },
        };
      }

      return {
        outcome: {
          platform: 'youtube',
          status: initResult.status,
          postId: null,
          publishedUrl: null,
          errorCode: initResult.errorCode,
          errorMessage: initResult.errorMessage,
        },
      };
    }

    const outcome = await adapters.youtube({
      userId: job.userId,
      sourceType: job.sourceType,
      videoFileReference: job.videoFileReference,
      content: job.youtubeContent,
    });
    return {outcome};
  }

  if (platform === 'facebook') {
    if (!job.facebookContent.enabled) {
      return {
        outcome: {
          platform: 'facebook',
          status: 'not_selected',
          postId: null,
          publishedUrl: null,
          errorCode: null,
          errorMessage: null,
        },
      };
    }
    const validation = validateFacebookPublishing(
      job.sourceType,
      job.videoFileReference,
      job.facebookContent
    );
    if (!validation.valid) {
      return {
        outcome: {
          platform: 'facebook',
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode: 'FACEBOOK_VALIDATION_FAILED',
          errorMessage: validation.errors.join(' '),
        },
      };
    }
    if (options.deferFacebookClientUpload) {
      const initResult = await initiateFacebookUploadSession(
        {
          jobId: job.jobId,
          userId: job.userId,
          sourceType: job.sourceType,
          videoFileReference: job.videoFileReference,
          content: job.facebookContent,
        },
        {
          connectionStore: options.facebookConnectionStore,
          fetchFn: options.fetchFn,
        }
      );

      if (initResult.ok) {
        return {
          markUploading: true,
          facebookUploadSession: initResult.session,
          outcome: {
            platform: 'facebook',
            status: 'integration_pending', // overwritten to 'uploading' when markUploading is true
            postId: null,
            publishedUrl: null,
            errorCode: null,
            errorMessage: null,
          },
        };
      }

      return {
        outcome: {
          platform: 'facebook',
          status: initResult.status,
          postId: null,
          publishedUrl: null,
          errorCode: initResult.errorCode,
          errorMessage: initResult.errorMessage,
        },
      };
    }

    const outcome = await adapters.facebook({
      userId: job.userId,
      sourceType: job.sourceType,
      videoFileReference: job.videoFileReference,
      content: job.facebookContent,
    });
    return {outcome};
  }

  if (!job.instagramContent.enabled) {
    return {
      outcome: {
        platform: 'instagram',
        status: 'not_selected',
        postId: null,
        publishedUrl: null,
        errorCode: null,
        errorMessage: null,
      },
    };
  }
  const validation = validateInstagramPublishing(
    job.sourceType,
    job.videoFileReference,
    job.instagramContent
  );
  if (!validation.valid) {
    return {
      outcome: {
        platform: 'instagram',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: 'INSTAGRAM_VALIDATION_FAILED',
        errorMessage: validation.errors.join(' '),
      },
    };
  }

  if (options.deferInstagramClientUpload) {
    try {
      resolvePublicBackendHttpsOrigin({
        explicitOrigin: options.publicRelayOrigin,
        allowHttpForLocalTest: options.allowInsecureRelayForTest,
      });
    } catch (error) {
      const appErr = error instanceof AppError ? error : null;
      return {
        outcome: {
          platform: 'instagram',
          status: 'integration_pending',
          postId: null,
          publishedUrl: null,
          errorCode: appErr?.code ?? 'INSTAGRAM_PUBLIC_BACKEND_URL_REQUIRED',
          errorMessage:
            appErr?.message ??
            'Backend public HTTPS URL is required for automatic Instagram Reels delivery.',
        },
      };
    }

    const readiness = await verifyInstagramUploadReadiness(
      job.userId,
      job.instagramContent,
      {loadConnection: options.loadInstagramConnection}
    );
    if (!readiness.ready) {
      return {outcome: readiness.outcome};
    }

    return {
      markUploading: true,
      instagramUploadSession: {
        jobId: job.jobId,
        accountId: readiness.igUserId,
        accountHandle: readiness.accountHandle,
        maxFileSizeBytes: INSTAGRAM_MAX_MEDIA_BYTES,
        expiresInMinutes: Math.round(EPHEMERAL_MEDIA_TTL_MS / 60_000),
      },
      outcome: {
        platform: 'instagram',
        status: 'integration_pending',
        postId: null,
        publishedUrl: null,
        errorCode: null,
        errorMessage: null,
      },
    };
  }

  const outcome = await adapters.instagram(
    {
      userId: job.userId,
      sourceType: job.sourceType,
      videoFileReference: job.videoFileReference,
      content: job.instagramContent,
    },
    {
      loadConnection: options.loadInstagramConnection,
      fetchFn: options.fetchFn,
    }
  );
  return {outcome};
}

async function executePlatformsConcurrently(
  job: PublishingJobRecord,
  platformsToRun: PlatformId[],
  adapters: PlatformPublishAdapters,
  store: PublishingStore,
  options: PublishExecutionOptions = {}
): Promise<ExecutionWithYouTubeSessionResult> {
  const now = new Date().toISOString();
  const results = await Promise.allSettled(
    platformsToRun.map((platform) => runSinglePlatform(job, platform, adapters, options))
  );

  let youtubeUploadSession: YouTubeUploadSessionPayload | null = null;
  let facebookUploadSession: FacebookUploadSessionPayload | null = null;
  let instagramUploadSession: InstagramUploadSessionPayload | null = null;

  for (let idx = 0; idx < platformsToRun.length; idx++) {
    const platform = platformsToRun[idx];
    const settled = results[idx];
    if (!platform || !settled) {
      continue;
    }
    if (
      isPlatformAlreadyCompleted(job, platform) ||
      isPlatformNonRetryable(job.platformStatuses[platform])
    ) {
      continue;
    }
    const prevRetry = job.retryInformation[platform];

    if (settled.status === 'fulfilled') {
      const {
        outcome,
        markUploading,
        youtubeUploadSession: session,
        facebookUploadSession: fbSession,
        instagramUploadSession: igSession,
      } = settled.value;
      if (platform === 'youtube' && markUploading && session) {
        youtubeUploadSession = session;
        job.platformStatuses.youtube = 'uploading';
        job.youtubeContent = {
          ...job.youtubeContent,
          channelId: session.channelId,
          channelName: session.channelName,
        };
        if (session.scheduledPublishAt) {
          job.scheduleMode = job.scheduleMode ?? 'scheduled';
          job.scheduledAt = job.scheduledAt ?? session.scheduledPublishAt;
          job.scheduleTimezone =
            job.scheduleTimezone ?? job.youtubeContent.scheduleTimezone ?? 'Asia/Kolkata';
          job.platformScheduleTypes = {
            ...(job.platformScheduleTypes ?? {
              youtube: 'native',
              facebook: 'none',
              instagram: 'none',
            }),
            youtube: 'native',
          };
        }
        job.retryInformation.youtube = {
          attempts: prevRetry.attempts + 1,
          lastError: null,
          lastErrorCode: null,
          lastAttemptAt: now,
        };
        continue;
      }

      if (platform === 'facebook' && markUploading && fbSession) {
        facebookUploadSession = fbSession;
        job.platformStatuses.facebook = 'uploading';
        job.facebookContent = {
          ...job.facebookContent,
          pageId: fbSession.pageId,
          pageName: fbSession.pageName,
        };
        if (fbSession.scheduledPublishAt) {
          job.scheduleMode = job.scheduleMode ?? 'scheduled';
          job.scheduledAt = job.scheduledAt ?? fbSession.scheduledPublishAt;
          job.scheduleTimezone =
            job.scheduleTimezone ?? job.facebookContent.scheduleTimezone ?? 'Asia/Kolkata';
          job.platformScheduleTypes = {
            ...(job.platformScheduleTypes ?? {
              youtube: 'none',
              facebook: 'native',
              instagram: 'none',
            }),
            facebook: 'native',
          };
        }
        job.retryInformation.facebook = {
          attempts: prevRetry.attempts + 1,
          lastError: null,
          lastErrorCode: null,
          lastAttemptAt: now,
        };
        continue;
      }

      if (platform === 'instagram' && markUploading && igSession) {
        instagramUploadSession = igSession;
        job.platformStatuses.instagram = 'uploading';
        job.instagramContent = {
          ...job.instagramContent,
          accountId: igSession.accountId,
          accountHandle: igSession.accountHandle,
        };
        job.retryInformation.instagram = {
          attempts: prevRetry.attempts + 1,
          lastError: null,
          lastErrorCode: null,
          lastAttemptAt: now,
        };
        continue;
      }

      job.platformStatuses[platform] = outcome.status;
      if (outcome.status === 'published' || outcome.status === 'scheduled') {
        job.platformPostIds[platform] = outcome.postId;
        job.publishedUrls[platform] = outcome.publishedUrl;
        job.retryInformation[platform] = {
          attempts: prevRetry.attempts + 1,
          lastError: null,
          lastErrorCode: null,
          lastAttemptAt: now,
        };
      } else if (outcome.status === 'not_selected') {
        job.platformPostIds[platform] = null;
        job.publishedUrls[platform] = null;
      } else {
        job.retryInformation[platform] = {
          attempts: prevRetry.attempts + 1,
          lastError: outcome.errorMessage ?? 'Publishing could not complete.',
          lastErrorCode: outcome.errorCode ?? 'PUBLISH_ERROR',
          lastAttemptAt: now,
        };
      }
    } else {
      const reason =
        settled.reason instanceof Error
          ? settled.reason.message
          : 'Unexpected platform publishing error.';
      job.platformStatuses[platform] = 'failed';
      job.retryInformation[platform] = {
        attempts: prevRetry.attempts + 1,
        lastError: reason,
        lastErrorCode: 'UNEXPECTED_PLATFORM_ERROR',
        lastAttemptAt: now,
      };
    }
  }

  job.overallStatus = computeOverallJobStatus(job.platformStatuses);
  job.updatedAt = new Date().toISOString();
  job.completedAt = job.overallStatus === 'published' ? job.updatedAt : null;

  await store.saveJob(job);
  await store.upsertContentLibrary(buildContentLibraryRecord(job));
  await store.appendAuditLog(job.userId, 'PUBLISHING_JOB_PROCESSED', {
    jobId: job.jobId,
    overallStatus: job.overallStatus,
    platformStatuses: job.platformStatuses,
  });

  return {
    job,
    youtubeUploadSession,
    facebookUploadSession,
    instagramUploadSession,
  };
}

export async function createAndExecutePublishingJobWithSession(
  input: CreatePublishingJobInput,
  options: PublishExecutionOptions = {}
): Promise<ExecutionWithYouTubeSessionResult> {
  const store = options.store ?? defaultPublishingStore;
  const adapters = options.adapters ?? defaultAdapters;
  const deferYouTubeClientUpload =
    options.deferYouTubeClientUpload ?? input.deferYouTubeClientUpload ?? false;
  const deferFacebookClientUpload =
    options.deferFacebookClientUpload ?? input.deferFacebookClientUpload ?? false;
  const deferInstagramClientUpload =
    options.deferInstagramClientUpload ?? input.deferInstagramClientUpload ?? false;
  const frontendOrigin = options.frontendOrigin ?? input.frontendOrigin ?? null;

  if (input.idempotencyKey) {
    const existing = await store.findJobByIdempotencyKey(
      input.userId,
      input.idempotencyKey
    );
    if (existing) {
      return {
        job: existing,
        youtubeUploadSession: null,
        facebookUploadSession: null,
        instagramUploadSession: null,
      };
    }
  }

  const enabledMap: Record<PlatformId, boolean> = {
    youtube: input.youtubeContent.enabled,
    facebook: input.facebookContent.enabled,
    instagram: input.instagramContent.enabled,
  };

  if (input.mode === 'publish' && !Object.values(enabledMap).some(Boolean)) {
    throw new AppError('Select at least one destination platform before publishing.', {
      statusCode: 400,
      code: 'NO_PLATFORM_SELECTED',
      expose: true,
    });
  }

  const now = new Date().toISOString();
  const initialStatuses = createInitialPlatformStatuses(enabledMap, input.mode);
  const ytScheduledIso =
    input.youtubeContent.enabled && input.youtubeContent.publishAt
      ? input.youtubeContent.publishAt
      : null;
  const fbScheduledIso =
    input.facebookContent.enabled && input.facebookContent.publishAt
      ? input.facebookContent.publishAt
      : null;
  const firstScheduledIso = ytScheduledIso ?? fbScheduledIso;

  const job: PublishingJobRecord = {
    jobId: generateJobId(),
    userId: input.userId,
    ...(input.idempotencyKey ? {idempotencyKey: input.idempotencyKey} : {}),
    sourceType: input.sourceType,
    videoFileReference: {...input.videoFileReference},
    thumbnailReference: input.thumbnailReference ? {...input.thumbnailReference} : null,
    youtubeContent: input.youtubeContent,
    facebookContent: input.facebookContent,
    instagramContent: input.instagramContent,
    platformStatuses: initialStatuses,
    platformPostIds: {youtube: null, facebook: null, instagram: null},
    publishedUrls: {youtube: null, facebook: null, instagram: null},
    retryInformation: createInitialRetryInformation(),
    overallStatus: computeOverallJobStatus(initialStatuses),
    ...(firstScheduledIso
      ? {
          scheduleMode: 'scheduled' as const,
          scheduledAt: firstScheduledIso,
          scheduleTimezone:
            (ytScheduledIso
              ? input.youtubeContent.scheduleTimezone
              : input.facebookContent.scheduleTimezone) ?? 'Asia/Kolkata',
          platformScheduleTypes: {
            youtube: ytScheduledIso ? ('native' as const) : ('none' as const),
            facebook: fbScheduledIso ? ('native' as const) : ('none' as const),
            instagram: 'none' as const,
          },
        }
      : {}),
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };

  await store.saveJob(job);
  await store.upsertContentLibrary(buildContentLibraryRecord(job));

  if (input.mode === 'draft') {
    await store.appendAuditLog(job.userId, 'PUBLISHING_DRAFT_SAVED', {
      jobId: job.jobId,
      sourceType: job.sourceType,
    });
    return {
      job,
      youtubeUploadSession: null,
      facebookUploadSession: null,
      instagramUploadSession: null,
    };
  }

  const enabledPlatforms = ALL_PLATFORMS.filter((platform) => enabledMap[platform]);
  return executePlatformsConcurrently(job, enabledPlatforms, adapters, store, {
    ...options,
    deferYouTubeClientUpload,
    deferFacebookClientUpload,
    deferInstagramClientUpload,
    frontendOrigin,
  });
}

export async function createAndExecutePublishingJob(
  input: CreatePublishingJobInput,
  options: PublishExecutionOptions = {}
): Promise<PublishingJobRecord> {
  const result = await createAndExecutePublishingJobWithSession(input, options);
  return result.job;
}

export async function retryPublishingJobPlatformsWithSession(
  jobId: string,
  userId: string,
  requestedPlatforms?: PlatformId[],
  options: PublishExecutionOptions = {}
): Promise<ExecutionWithYouTubeSessionResult> {
  const store = options.store ?? defaultPublishingStore;
  const adapters = options.adapters ?? defaultAdapters;

  const job = await store.getJobById(jobId);
  if (!job || job.userId !== userId) {
    throw new NotFoundError('Publishing job was not found.');
  }

  const candidates =
    requestedPlatforms && requestedPlatforms.length > 0
      ? requestedPlatforms
      : ALL_PLATFORMS;

  // Retry ONLY failed, integration_pending, draft, waiting, or interrupted uploading platforms.
  // Never re-publish platforms already marked 'published' or natively 'scheduled' with a postId.
  const platformsToRetry = candidates.filter((platform) => {
    const enabled =
      platform === 'youtube'
        ? job.youtubeContent.enabled
        : platform === 'facebook'
          ? job.facebookContent.enabled
          : job.instagramContent.enabled;
    const status = job.platformStatuses[platform];
    if (
      !enabled ||
      isPlatformNonRetryable(status) ||
      isPlatformAlreadyCompleted(job, platform)
    ) {
      return false;
    }
    return (
      status === 'failed' ||
      status === 'integration_pending' ||
      status === 'draft' ||
      status === 'waiting' ||
      ((platform === 'youtube' || platform === 'facebook' || platform === 'instagram') &&
        status === 'uploading')
    );
  });

  if (platformsToRetry.length === 0) {
    return {
      job,
      youtubeUploadSession: null,
      facebookUploadSession: null,
      instagramUploadSession: null,
    };
  }

  // If this is a scheduled job with retained cloud/R2 media and the client did not defer
  // to browser uploads, retry directly from cloud storage (fresh signed URL for IG/FB,
  // direct stream for YT) without asking the user to re-upload from their phone.
  const anyDeferred =
    Boolean(options.deferYouTubeClientUpload) ||
    Boolean(options.deferFacebookClientUpload) ||
    Boolean(options.deferInstagramClientUpload);

  if (!anyDeferred && (job.scheduleMode === 'scheduled' || job.videoFileReference.r2ObjectKey)) {
    const stagedVideo = await resolveStagedEphemeralMediaForJob(
      userId,
      jobId,
      Date.now(),
      'video',
      options.ephemeralStorageDir
    );
    if (stagedVideo) {
      const stagedCover = platformsToRetry.includes('instagram')
        ? await resolveStagedEphemeralMediaForJob(
            userId,
            jobId,
            Date.now(),
            'cover',
            options.ephemeralStorageDir
          )
        : null;
      const coverUrl = stagedCover
        ? resolveDeliveryUrlForStagedMedia(stagedCover, {
            publicOrigin: options.publicRelayOrigin,
            mediaRoutePrefix: options.mediaRelayRoutePrefix,
            allowHttpForLocalTest: options.allowInsecureRelayForTest,
          })
        : null;

      const nowIso = new Date().toISOString();
      const nextStatuses = {...job.platformStatuses};
      const nextPostIds = {...job.platformPostIds};
      const nextUrls = {...job.publishedUrls};
      const nextRetryInfo = {
        youtube: {...job.retryInformation.youtube},
        facebook: {...job.retryInformation.facebook},
        instagram: {...job.retryInformation.instagram},
      };

      await Promise.all(
        platformsToRetry.map(async (platform) => {
          let outcome: PlatformPublishOutcome;
          try {
            if (platform === 'instagram') {
              const deliveryUrl = resolveDeliveryUrlForStagedMedia(stagedVideo, {
                publicOrigin: options.publicRelayOrigin,
                mediaRoutePrefix: options.mediaRelayRoutePrefix,
                allowHttpForLocalTest: options.allowInsecureRelayForTest,
              });
              outcome = await adapters.instagram(
                {
                  userId,
                  sourceType: job.sourceType,
                  videoFileReference: {
                    ...job.videoFileReference,
                    fileSizeBytes: stagedVideo.fileSizeBytes,
                    mimeType: stagedVideo.mimeType,
                    temporaryMediaUrl: deliveryUrl,
                  },
                  content: job.instagramContent,
                  coverUrl,
                },
                {
                  loadConnection: options.loadInstagramConnection,
                  fetchFn: options.fetchFn,
                  maxPollAttempts: options.maxPollAttempts ?? 45,
                  pollIntervalMs: options.pollIntervalMs ?? 3000,
                  ...(options.allowInsecureRelayForTest
                    ? {allowInsecureRelayUrlForTest: true}
                    : {}),
                }
              );
            } else if (platform === 'facebook') {
              const deliveryUrl = resolveDeliveryUrlForStagedMedia(stagedVideo, {
                publicOrigin: options.publicRelayOrigin,
                mediaRoutePrefix: options.mediaRelayRoutePrefix,
                allowHttpForLocalTest: options.allowInsecureRelayForTest,
              });
              outcome = await adapters.facebook(
                {
                  userId,
                  sourceType: job.sourceType,
                  videoFileReference: {
                    ...job.videoFileReference,
                    fileSizeBytes: stagedVideo.fileSizeBytes,
                    mimeType: stagedVideo.mimeType,
                    temporaryMediaUrl: deliveryUrl,
                  },
                  content: {...job.facebookContent, publishAt: null},
                },
                {
                  connectionStore: options.facebookConnectionStore,
                  fetchFn: options.fetchFn,
                  publishImmediatelyAtDueTime: true,
                }
              );
            } else {
              const cloud = getConfiguredCloudStorageClient();
              const streamObj =
                cloud && stagedVideo.objectKey
                  ? await cloud.getObjectStream(stagedVideo.objectKey)
                  : null;
              if (!streamObj) {
                outcome = {
                  platform: 'youtube',
                  status: 'failed',
                  postId: null,
                  publishedUrl: null,
                  errorCode: 'YOUTUBE_STAGED_MEDIA_MISSING',
                  errorMessage:
                    'Scheduled YouTube video stream could not be opened from cloud storage.',
                };
              } else {
                outcome = await publishYouTubeVideoFromStream(
                  {
                    jobId: job.jobId,
                    userId,
                    sourceType: job.sourceType,
                    videoFileReference: {
                      ...job.videoFileReference,
                      fileSizeBytes:
                        streamObj.contentLength || stagedVideo.fileSizeBytes,
                      mimeType: stagedVideo.mimeType || job.videoFileReference.mimeType,
                    },
                    content: {...job.youtubeContent, publishAt: null},
                    videoStream: streamObj.stream,
                    contentLengthBytes:
                      streamObj.contentLength || stagedVideo.fileSizeBytes,
                    mimeType: stagedVideo.mimeType || job.videoFileReference.mimeType,
                    frontendOrigin: options.frontendOrigin,
                  },
                  {
                    connectionStore: options.youtubeConnectionStore,
                    fetchFn: options.fetchFn,
                    omitPublishAt: true,
                  }
                );
              }
            }
          } catch (err) {
            outcome = {
              platform,
              status: 'failed',
              postId: null,
              publishedUrl: null,
              errorCode: `${platform.toUpperCase()}_RETRY_ERROR`,
              errorMessage:
                err instanceof Error ? err.message : `Failed retrying ${platform}.`,
            };
          }

          const prev = nextRetryInfo[platform];
          nextStatuses[platform] = outcome.status;
          nextPostIds[platform] = outcome.postId ?? nextPostIds[platform];
          nextUrls[platform] = outcome.publishedUrl ?? nextUrls[platform];
          nextRetryInfo[platform] = {
            attempts: prev.attempts + 1,
            lastError: outcome.status === 'published' ? null : outcome.errorMessage,
            lastErrorCode: outcome.status === 'published' ? null : outcome.errorCode,
            lastAttemptAt: nowIso,
          };
        })
      );

      const nextOverall = computeOverallJobStatus(nextStatuses);
      if (nextOverall === 'published') {
        await markScheduledMediaPublishedForDelayedCleanup(
          userId,
          jobId,
          Date.now(),
          POST_PUBLISH_CLEANUP_DELAY_MS,
          options.ephemeralStorageDir
        );
      } else {
        await markScheduledMediaFailedRetained(
          userId,
          jobId,
          options.ephemeralStorageDir
        );
      }

      const updatedJob: PublishingJobRecord = {
        ...job,
        platformStatuses: nextStatuses,
        platformPostIds: nextPostIds,
        publishedUrls: nextUrls,
        retryInformation: nextRetryInfo,
        overallStatus: nextOverall,
        executionLockId: null,
        lockedAt: null,
        updatedAt: nowIso,
        completedAt: nextOverall === 'published' ? nowIso : job.completedAt,
      };
      await store.saveJob(updatedJob);
      await store.upsertContentLibrary(buildContentLibraryRecord(updatedJob));
      await store.appendAuditLog(userId, 'SCHEDULED_PLATFORMS_RETRIED_FROM_CLOUD', {
        jobId: updatedJob.jobId,
        platformsRetried: platformsToRetry,
        overallStatus: nextOverall,
      });

      return {
        job: updatedJob,
        youtubeUploadSession: null,
        facebookUploadSession: null,
        instagramUploadSession: null,
      };
    }
  }

  return executePlatformsConcurrently(job, platformsToRetry, adapters, store, options);
}

export async function retryPublishingJobPlatforms(
  jobId: string,
  userId: string,
  requestedPlatforms?: PlatformId[],
  options: PublishExecutionOptions = {}
): Promise<PublishingJobRecord> {
  const result = await retryPublishingJobPlatformsWithSession(
    jobId,
    userId,
    requestedPlatforms,
    options
  );
  return result.job;
}

export async function finalizeYouTubeClientUpload(
  jobId: string,
  userId: string,
  videoId: string,
  options: {
    store?: PublishingStore;
    connectionStore?: YouTubeConnectionStore;
    fetchFn?: typeof fetch;
  } = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const job = await store.getJobById(jobId);
  if (!job || job.userId !== userId) {
    throw new NotFoundError('Publishing job was not found.');
  }

  if (!job.youtubeContent.enabled) {
    throw new AppError('YouTube is not enabled on this publishing job.', {
      statusCode: 400,
      code: 'YOUTUBE_NOT_ENABLED_ON_JOB',
      expose: true,
    });
  }

  const trimmedVideoId = videoId.trim();
  if (isPlatformAlreadyCompleted(job, 'youtube')) {
    if (job.platformPostIds.youtube === trimmedVideoId) {
      return job;
    }
    throw new AppError(
      'This publishing job already has a published YouTube video.',
      {
        statusCode: 409,
        code: 'YOUTUBE_ALREADY_PUBLISHED',
        expose: true,
      }
    );
  }

  const verified = await verifyAndCompleteYouTubeUpload(
    {
      userId,
      videoId: trimmedVideoId,
      sourceType: job.sourceType,
      scheduledPublishAt: job.youtubeContent.publishAt ?? null,
    },
    {
      connectionStore: options.connectionStore,
      fetchFn: options.fetchFn,
    }
  );

  if (!verified.ok) {
    throw new AppError(verified.errorMessage, {
      statusCode: verified.httpStatus,
      code: verified.errorCode,
      expose: true,
    });
  }

  const now = new Date().toISOString();
  const nextPlatformStatuses = {
    ...job.platformStatuses,
    youtube: verified.status,
  };
  const nextOverallStatus = computeOverallJobStatus(nextPlatformStatuses);

  const updatedJob: PublishingJobRecord = {
    ...job,
    platformStatuses: nextPlatformStatuses,
    platformPostIds: {
      ...job.platformPostIds,
      youtube: verified.postId,
    },
    publishedUrls: {
      ...job.publishedUrls,
      youtube: verified.publishedUrl,
    },
    retryInformation: {
      ...job.retryInformation,
      youtube: {
        ...job.retryInformation.youtube,
        lastError: null,
        lastErrorCode: null,
        lastAttemptAt: now,
      },
    },
    ...(verified.status === 'scheduled' && verified.scheduledPublishAt
      ? {
          scheduleMode: 'scheduled' as const,
          scheduledAt: job.scheduledAt ?? verified.scheduledPublishAt,
          scheduleTimezone:
            job.scheduleTimezone ?? job.youtubeContent.scheduleTimezone ?? 'Asia/Kolkata',
          platformScheduleTypes: {
            ...(job.platformScheduleTypes ?? {
              youtube: 'native',
              facebook: 'none',
              instagram: 'none',
            }),
            youtube: 'native' as const,
          },
        }
      : {}),
    overallStatus: nextOverallStatus,
    updatedAt: now,
    completedAt: nextOverallStatus === 'published' ? now : job.completedAt,
  };

  await store.saveJob(updatedJob);
  await store.upsertContentLibrary(buildContentLibraryRecord(updatedJob));
  await store.appendAuditLog(
    userId,
    verified.status === 'scheduled'
      ? 'YOUTUBE_VIDEO_SCHEDULED'
      : 'YOUTUBE_VIDEO_PUBLISHED',
    {
      jobId: updatedJob.jobId,
      videoId: verified.postId,
      publishedUrl: verified.publishedUrl,
      scheduledPublishAt: verified.scheduledPublishAt,
    }
  );

  return updatedJob;
}

export async function failYouTubeClientUpload(
  jobId: string,
  userId: string,
  failure: {errorCode?: string; errorMessage: string},
  options: {store?: PublishingStore} = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const job = await store.getJobById(jobId);
  if (!job || job.userId !== userId) {
    throw new NotFoundError('Publishing job was not found.');
  }

  if (isPlatformAlreadyCompleted(job, 'youtube')) {
    return job;
  }

  const now = new Date().toISOString();
  const nextPlatformStatuses = {
    ...job.platformStatuses,
    youtube: 'failed' as const,
  };
  const nextOverallStatus = computeOverallJobStatus(nextPlatformStatuses);

  const updatedJob: PublishingJobRecord = {
    ...job,
    platformStatuses: nextPlatformStatuses,
    retryInformation: {
      ...job.retryInformation,
      youtube: {
        ...job.retryInformation.youtube,
        lastError: failure.errorMessage.slice(0, 300),
        lastErrorCode: failure.errorCode ?? 'YOUTUBE_UPLOAD_FAILED',
        lastAttemptAt: now,
      },
    },
    overallStatus: nextOverallStatus,
    updatedAt: now,
    completedAt: null,
  };

  await store.saveJob(updatedJob);
  await store.upsertContentLibrary(buildContentLibraryRecord(updatedJob));
  await store.appendAuditLog(userId, 'YOUTUBE_VIDEO_UPLOAD_FAILED', {
    jobId: updatedJob.jobId,
    errorCode: failure.errorCode ?? 'YOUTUBE_UPLOAD_FAILED',
  });

  return updatedJob;
}

export async function finalizeFacebookClientUpload(
  jobId: string,
  userId: string,
  payload: {
    videoId: string;
    uploadSessionId?: string | null;
  },
  options: {
    store?: PublishingStore;
    connectionStore?: FacebookConnectionStore;
    fetchFn?: typeof fetch;
  } = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const job = await store.getJobById(jobId);
  if (!job || job.userId !== userId) {
    throw new NotFoundError('Publishing job was not found.');
  }

  if (!job.facebookContent.enabled) {
    throw new AppError('Facebook is not enabled on this publishing job.', {
      statusCode: 400,
      code: 'FACEBOOK_NOT_ENABLED_ON_JOB',
      expose: true,
    });
  }

  const trimmedVideoId = payload.videoId.trim();
  if (isPlatformAlreadyCompleted(job, 'facebook')) {
    if (job.platformPostIds.facebook === trimmedVideoId) {
      return job;
    }
    throw new AppError(
      'This publishing job already has a published Facebook video or Reel.',
      {
        statusCode: 409,
        code: 'FACEBOOK_ALREADY_PUBLISHED',
        expose: true,
      }
    );
  }

  const verified = await verifyAndCompleteFacebookUpload(
    {
      userId,
      videoId: trimmedVideoId,
      uploadSessionId: payload.uploadSessionId ?? null,
      sourceType: job.sourceType,
      content: job.facebookContent,
    },
    {
      connectionStore: options.connectionStore,
      fetchFn: options.fetchFn,
    }
  );

  if (!verified.ok) {
    throw new AppError(verified.errorMessage, {
      statusCode: verified.httpStatus,
      code: verified.errorCode,
      expose: true,
    });
  }

  const now = new Date().toISOString();
  const nextPlatformStatuses = {
    ...job.platformStatuses,
    facebook: verified.status,
  };
  const nextOverallStatus = computeOverallJobStatus(nextPlatformStatuses);

  const updatedJob: PublishingJobRecord = {
    ...job,
    facebookContent: {
      ...job.facebookContent,
      pageId: verified.pageId,
      pageName: verified.pageName,
    },
    platformStatuses: nextPlatformStatuses,
    platformPostIds: {
      ...job.platformPostIds,
      facebook: verified.postId,
    },
    publishedUrls: {
      ...job.publishedUrls,
      facebook: verified.publishedUrl,
    },
    retryInformation: {
      ...job.retryInformation,
      facebook: {
        ...job.retryInformation.facebook,
        lastError: null,
        lastErrorCode: null,
        lastAttemptAt: now,
      },
    },
    ...(verified.status === 'scheduled' && verified.scheduledPublishAt
      ? {
          scheduleMode: 'scheduled' as const,
          scheduledAt: job.scheduledAt ?? verified.scheduledPublishAt,
          scheduleTimezone:
            job.scheduleTimezone ?? job.facebookContent.scheduleTimezone ?? 'Asia/Kolkata',
          platformScheduleTypes: {
            ...(job.platformScheduleTypes ?? {
              youtube: 'none',
              facebook: 'native',
              instagram: 'none',
            }),
            facebook: 'native' as const,
          },
        }
      : {}),
    overallStatus: nextOverallStatus,
    updatedAt: now,
    completedAt: nextOverallStatus === 'published' ? now : job.completedAt,
  };

  await store.saveJob(updatedJob);
  await store.upsertContentLibrary(buildContentLibraryRecord(updatedJob));
  await store.appendAuditLog(
    userId,
    verified.status === 'scheduled'
      ? 'FACEBOOK_VIDEO_SCHEDULED'
      : 'FACEBOOK_VIDEO_PUBLISHED',
    {
      jobId: updatedJob.jobId,
      videoId: verified.postId,
      pageId: verified.pageId,
      publishedUrl: verified.publishedUrl,
      scheduledPublishAt: verified.scheduledPublishAt,
    }
  );

  return updatedJob;
}

export async function failFacebookClientUpload(
  jobId: string,
  userId: string,
  failure: {errorCode?: string; errorMessage: string},
  options: {store?: PublishingStore} = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const job = await store.getJobById(jobId);
  if (!job || job.userId !== userId) {
    throw new NotFoundError('Publishing job was not found.');
  }

  if (isPlatformAlreadyCompleted(job, 'facebook')) {
    return job;
  }

  const now = new Date().toISOString();
  const nextPlatformStatuses = {
    ...job.platformStatuses,
    facebook: 'failed' as const,
  };
  const nextOverallStatus = computeOverallJobStatus(nextPlatformStatuses);

  const updatedJob: PublishingJobRecord = {
    ...job,
    platformStatuses: nextPlatformStatuses,
    retryInformation: {
      ...job.retryInformation,
      facebook: {
        ...job.retryInformation.facebook,
        lastError: failure.errorMessage.slice(0, 300),
        lastErrorCode: failure.errorCode ?? 'FACEBOOK_UPLOAD_FAILED',
        lastAttemptAt: now,
      },
    },
    overallStatus: nextOverallStatus,
    updatedAt: now,
    completedAt: null,
  };

  await store.saveJob(updatedJob);
  await store.upsertContentLibrary(buildContentLibraryRecord(updatedJob));
  await store.appendAuditLog(userId, 'FACEBOOK_VIDEO_UPLOAD_FAILED', {
    jobId: updatedJob.jobId,
    errorCode: failure.errorCode ?? 'FACEBOOK_UPLOAD_FAILED',
  });

  return updatedJob;
}

const inFlightInstagramPublishes = new Set<string>();

export async function publishStagedInstagramMedia(
  jobId: string,
  userId: string,
  options: {
    store?: PublishingStore;
    adapters?: PlatformPublishAdapters;
    loadInstagramConnection?: (userId: string) => Promise<PlatformConnectionDoc | null>;
    fetchFn?: typeof fetch;
    publicRelayOrigin?: string | null;
    mediaRelayRoutePrefix?: string;
    allowInsecureRelayForTest?: boolean;
    ephemeralStorageDir?: string;
    maxPollAttempts?: number;
    pollIntervalMs?: number;
  } = {}
): Promise<PublishingJobRecord> {
  const publishLockKey = `${userId}:${jobId}`;
  if (inFlightInstagramPublishes.has(publishLockKey)) {
    throw new AppError(
      'An Instagram Reel publish for this job is already in progress.',
      {
        statusCode: 409,
        code: 'INSTAGRAM_PUBLISH_IN_PROGRESS',
        expose: true,
      }
    );
  }

  inFlightInstagramPublishes.add(publishLockKey);
  try {
    const store = options.store ?? defaultPublishingStore;
    const job = await store.getJobById(jobId);
    if (!job || job.userId !== userId) {
      throw new NotFoundError('Publishing job was not found.');
    }

    if (!job.instagramContent.enabled) {
      throw new AppError('Instagram is not enabled on this publishing job.', {
        statusCode: 400,
        code: 'INSTAGRAM_NOT_ENABLED_ON_JOB',
        expose: true,
      });
    }

    if (isPlatformAlreadyCompleted(job, 'instagram')) {
      await deleteEphemeralInstagramMediaForJob(
        userId,
        jobId,
        undefined,
        options.ephemeralStorageDir
      );
      return job;
    }

    if (isScheduleLockActive(job, Date.now(), DEFAULT_SCHEDULE_LOCK_TTL_MS)) {
      throw new AppError(
        'The background scheduler is currently publishing this Instagram Reel.',
        {
          statusCode: 409,
          code: 'INSTAGRAM_PUBLISH_IN_PROGRESS',
          expose: true,
        }
      );
    }

    const staged = await resolveStagedEphemeralMediaForJob(
      userId,
      jobId,
      Date.now(),
      'video',
      options.ephemeralStorageDir
    );
    if (!staged) {
      throw new AppError(
        'Uploaded Instagram video was not found or expired before publishing. Please retry publishing.',
        {
          statusCode: 410,
          code: 'INSTAGRAM_STAGED_MEDIA_MISSING',
          expose: true,
        }
      );
    }

    const internalDeliveryUrl = resolveDeliveryUrlForStagedMedia(staged, {
      publicOrigin: options.publicRelayOrigin,
      mediaRoutePrefix: options.mediaRelayRoutePrefix,
      allowHttpForLocalTest: options.allowInsecureRelayForTest,
    });

    const stagedCover = await resolveStagedEphemeralMediaForJob(
      userId,
      jobId,
      Date.now(),
      'cover',
      options.ephemeralStorageDir
    );
    const coverUrl = stagedCover
      ? resolveDeliveryUrlForStagedMedia(stagedCover, {
          publicOrigin: options.publicRelayOrigin,
          mediaRoutePrefix: options.mediaRelayRoutePrefix,
          allowHttpForLocalTest: options.allowInsecureRelayForTest,
        })
      : null;

    const adapter = options.adapters?.instagram ?? publishToInstagram;
    let outcome: PlatformPublishOutcome;

    try {
      outcome = await adapter(
        {
          userId,
          sourceType: job.sourceType,
          videoFileReference: {
            ...job.videoFileReference,
            fileSizeBytes: staged.fileSizeBytes,
            mimeType: staged.mimeType,
            temporaryMediaUrl: internalDeliveryUrl,
          },
          content: job.instagramContent,
          coverUrl,
        },
        {
          loadConnection: options.loadInstagramConnection,
          fetchFn: options.fetchFn,
          maxPollAttempts: options.maxPollAttempts ?? 45,
          pollIntervalMs: options.pollIntervalMs ?? 3000,
          ...(options.allowInsecureRelayForTest
            ? {allowInsecureRelayUrlForTest: true}
            : {}),
        }
      );
      if (job.scheduleMode === 'scheduled') {
        if (outcome.status === 'published') {
          await markScheduledMediaPublishedForDelayedCleanup(
            userId,
            jobId,
            Date.now(),
            POST_PUBLISH_CLEANUP_DELAY_MS,
            options.ephemeralStorageDir
          );
        } else {
          await markScheduledMediaFailedRetained(
            userId,
            jobId,
            options.ephemeralStorageDir
          );
        }
      } else {
        await deleteEphemeralInstagramMediaForJob(
          userId,
          jobId,
          undefined,
          options.ephemeralStorageDir
        );
      }
    } catch (adapterErr) {
      if (job.scheduleMode === 'scheduled') {
        await markScheduledMediaFailedRetained(
          userId,
          jobId,
          options.ephemeralStorageDir
        );
      } else {
        await deleteEphemeralInstagramMediaForJob(
          userId,
          jobId,
          undefined,
          options.ephemeralStorageDir
        );
      }
      throw adapterErr;
    }

    const now = new Date().toISOString();
    const nextPlatformStatuses = {
      ...job.platformStatuses,
      instagram: outcome.status,
    };
    const nextOverallStatus = computeOverallJobStatus(nextPlatformStatuses);

    const updatedJob: PublishingJobRecord = {
      ...job,
      platformStatuses: nextPlatformStatuses,
      platformPostIds: {
        ...job.platformPostIds,
        instagram:
          outcome.status === 'published' || outcome.status === 'scheduled'
            ? outcome.postId
            : job.platformPostIds.instagram,
      },
      publishedUrls: {
        ...job.publishedUrls,
        instagram:
          outcome.status === 'published' || outcome.status === 'scheduled'
            ? outcome.publishedUrl
            : job.publishedUrls.instagram,
      },
      retryInformation: {
        ...job.retryInformation,
        instagram:
          outcome.status === 'published' || outcome.status === 'scheduled'
            ? {
                ...job.retryInformation.instagram,
                lastError: null,
                lastErrorCode: null,
                lastAttemptAt: now,
              }
            : {
                ...job.retryInformation.instagram,
                lastError: (outcome.errorMessage ?? 'Instagram Reels publishing failed.').slice(
                  0,
                  300
                ),
                lastErrorCode: outcome.errorCode ?? 'INSTAGRAM_PUBLISH_FAILED',
                lastAttemptAt: now,
              },
      },
      overallStatus: nextOverallStatus,
      updatedAt: now,
      completedAt: nextOverallStatus === 'published' ? now : job.completedAt,
    };

    await store.saveJob(updatedJob);
    await store.upsertContentLibrary(buildContentLibraryRecord(updatedJob));
    await store.appendAuditLog(
      userId,
      outcome.status === 'published'
        ? 'INSTAGRAM_REEL_PUBLISHED'
        : 'INSTAGRAM_REEL_PUBLISH_FAILED',
      {
        jobId: updatedJob.jobId,
        postId: outcome.postId,
        errorCode: outcome.errorCode,
      }
    );

    return updatedJob;
  } finally {
    inFlightInstagramPublishes.delete(publishLockKey);
  }
}

export async function failInstagramClientUpload(
  jobId: string,
  userId: string,
  failure: {errorCode?: string; errorMessage: string},
  options: {store?: PublishingStore; ephemeralStorageDir?: string} = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const job = await store.getJobById(jobId);
  if (!job || job.userId !== userId) {
    throw new NotFoundError('Publishing job was not found.');
  }

  if (job.scheduleMode === 'scheduled') {
    await markScheduledMediaFailedRetained(
      userId,
      jobId,
      options.ephemeralStorageDir
    );
  } else {
    await deleteEphemeralInstagramMediaForJob(
      userId,
      jobId,
      undefined,
      options.ephemeralStorageDir
    );
  }

  if (isPlatformAlreadyCompleted(job, 'instagram')) {
    return job;
  }

  const now = new Date().toISOString();
  const nextPlatformStatuses = {
    ...job.platformStatuses,
    instagram: 'failed' as const,
  };
  const nextOverallStatus = computeOverallJobStatus(nextPlatformStatuses);

  const updatedJob: PublishingJobRecord = {
    ...job,
    platformStatuses: nextPlatformStatuses,
    retryInformation: {
      ...job.retryInformation,
      instagram: {
        ...job.retryInformation.instagram,
        lastError: failure.errorMessage.slice(0, 300),
        lastErrorCode: failure.errorCode ?? 'INSTAGRAM_UPLOAD_FAILED',
        lastAttemptAt: now,
      },
    },
    overallStatus: nextOverallStatus,
    updatedAt: now,
    completedAt: null,
  };

  await store.saveJob(updatedJob);
  await store.upsertContentLibrary(buildContentLibraryRecord(updatedJob));
  await store.appendAuditLog(userId, 'INSTAGRAM_REEL_UPLOAD_FAILED', {
    jobId: updatedJob.jobId,
    errorCode: failure.errorCode ?? 'INSTAGRAM_UPLOAD_FAILED',
  });

  return updatedJob;
}
