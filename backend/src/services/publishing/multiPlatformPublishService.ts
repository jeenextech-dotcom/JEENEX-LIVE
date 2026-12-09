import type {
  FacebookContentPayload,
  InstagramContentPayload,
  PlatformId,
  PlatformPublishOutcome,
  PublishingJobRecord,
  PublishingSourceType,
  ThumbnailReference,
  VideoFileReference,
  YouTubeContentPayload,
} from '../../types/publishing.js';
import {AppError, NotFoundError} from '../../utils/errors.js';
import {publishToFacebook} from '../platforms/facebookPublishingService.js';
import {publishToInstagram} from '../platforms/instagramPublishingService.js';
import {publishToYouTube} from '../platforms/youtubePublishingService.js';
import {
  validateFacebookPublishing,
  validateInstagramPublishing,
  validateYouTubePublishing,
} from './mediaValidationService.js';
import {
  buildContentLibraryRecord,
  createInitialPlatformStatuses,
  createInitialRetryInformation,
  defaultPublishingStore,
  generateJobId,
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
}

async function runSinglePlatform(
  job: PublishingJobRecord,
  platform: PlatformId,
  adapters: PlatformPublishAdapters
): Promise<PlatformPublishOutcome> {
  // Prevent duplicate publishing if platform already succeeded on this job
  if (job.platformStatuses[platform] === 'published' && job.platformPostIds[platform]) {
    return {
      platform,
      status: 'published',
      postId: job.platformPostIds[platform],
      publishedUrl: job.publishedUrls[platform],
      errorCode: null,
      errorMessage: null,
    };
  }

  if (platform === 'youtube') {
    if (!job.youtubeContent.enabled) {
      return {
        platform: 'youtube',
        status: 'not_selected',
        postId: null,
        publishedUrl: null,
        errorCode: null,
        errorMessage: null,
      };
    }
    const validation = validateYouTubePublishing(
      job.sourceType,
      job.videoFileReference,
      job.youtubeContent
    );
    if (!validation.valid) {
      return {
        platform: 'youtube',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: 'YOUTUBE_VALIDATION_FAILED',
        errorMessage: validation.errors.join(' '),
      };
    }
    return adapters.youtube({
      userId: job.userId,
      sourceType: job.sourceType,
      videoFileReference: job.videoFileReference,
      content: job.youtubeContent,
    });
  }

  if (platform === 'facebook') {
    if (!job.facebookContent.enabled) {
      return {
        platform: 'facebook',
        status: 'not_selected',
        postId: null,
        publishedUrl: null,
        errorCode: null,
        errorMessage: null,
      };
    }
    const validation = validateFacebookPublishing(
      job.sourceType,
      job.videoFileReference,
      job.facebookContent
    );
    if (!validation.valid) {
      return {
        platform: 'facebook',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: 'FACEBOOK_VALIDATION_FAILED',
        errorMessage: validation.errors.join(' '),
      };
    }
    return adapters.facebook({
      userId: job.userId,
      sourceType: job.sourceType,
      videoFileReference: job.videoFileReference,
      content: job.facebookContent,
    });
  }

  if (!job.instagramContent.enabled) {
    return {
      platform: 'instagram',
      status: 'not_selected',
      postId: null,
      publishedUrl: null,
      errorCode: null,
      errorMessage: null,
    };
  }
  const validation = validateInstagramPublishing(
    job.sourceType,
    job.videoFileReference,
    job.instagramContent
  );
  if (!validation.valid) {
    return {
      platform: 'instagram',
      status: 'failed',
      postId: null,
      publishedUrl: null,
      errorCode: 'INSTAGRAM_VALIDATION_FAILED',
      errorMessage: validation.errors.join(' '),
    };
  }
  return adapters.instagram({
    userId: job.userId,
    sourceType: job.sourceType,
    videoFileReference: job.videoFileReference,
    content: job.instagramContent,
  });
}

async function executePlatformsConcurrently(
  job: PublishingJobRecord,
  platformsToRun: PlatformId[],
  adapters: PlatformPublishAdapters,
  store: PublishingStore
): Promise<PublishingJobRecord> {
  const now = new Date().toISOString();
  const results = await Promise.allSettled(
    platformsToRun.map((platform) => runSinglePlatform(job, platform, adapters))
  );

  for (let idx = 0; idx < platformsToRun.length; idx++) {
    const platform = platformsToRun[idx];
    const settled = results[idx];
    if (!platform || !settled) {
      continue;
    }
    const prevRetry = job.retryInformation[platform];

    if (settled.status === 'fulfilled') {
      const outcome = settled.value;
      job.platformStatuses[platform] = outcome.status;
      if (outcome.status === 'published') {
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

  return job;
}

export async function createAndExecutePublishingJob(
  input: CreatePublishingJobInput,
  options: {
    store?: PublishingStore;
    adapters?: PlatformPublishAdapters;
  } = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const adapters = options.adapters ?? defaultAdapters;

  if (input.idempotencyKey) {
    const existing = await store.findJobByIdempotencyKey(
      input.userId,
      input.idempotencyKey
    );
    if (existing) {
      return existing;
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

  const job: PublishingJobRecord = {
    jobId: generateJobId(),
    userId: input.userId,
    ...(input.idempotencyKey ? {idempotencyKey: input.idempotencyKey} : {}),
    sourceType: input.sourceType,
    videoFileReference: input.videoFileReference,
    thumbnailReference: input.thumbnailReference,
    youtubeContent: input.youtubeContent,
    facebookContent: input.facebookContent,
    instagramContent: input.instagramContent,
    platformStatuses: initialStatuses,
    platformPostIds: {youtube: null, facebook: null, instagram: null},
    publishedUrls: {youtube: null, facebook: null, instagram: null},
    retryInformation: createInitialRetryInformation(),
    overallStatus: computeOverallJobStatus(initialStatuses),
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
    return job;
  }

  const enabledPlatforms = ALL_PLATFORMS.filter((platform) => enabledMap[platform]);
  return executePlatformsConcurrently(job, enabledPlatforms, adapters, store);
}

export async function retryPublishingJobPlatforms(
  jobId: string,
  userId: string,
  requestedPlatforms?: PlatformId[],
  options: {
    store?: PublishingStore;
    adapters?: PlatformPublishAdapters;
  } = {}
): Promise<PublishingJobRecord> {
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

  // Retry ONLY failed, integration_pending, draft, or waiting platforms that are enabled.
  // Never re-publish platforms already marked 'published'.
  const platformsToRetry = candidates.filter((platform) => {
    const enabled =
      platform === 'youtube'
        ? job.youtubeContent.enabled
        : platform === 'facebook'
          ? job.facebookContent.enabled
          : job.instagramContent.enabled;
    const status = job.platformStatuses[platform];
    return (
      enabled &&
      status !== 'published' &&
      (status === 'failed' ||
        status === 'integration_pending' ||
        status === 'draft' ||
        status === 'waiting')
    );
  });

  if (platformsToRetry.length === 0) {
    return job;
  }

  return executePlatformsConcurrently(job, platformsToRetry, adapters, store);
}
