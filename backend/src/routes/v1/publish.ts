import crypto from 'node:crypto';
import {Readable} from 'node:stream';
import express, {Router, type NextFunction, type Request, type Response} from 'express';
import {z} from 'zod';
import {getEnv} from '../../config/env.js';
import {
  createFirebaseAuthMiddleware,
  requireFirebaseAuth,
  type FirebaseTokenVerifier,
} from '../../middleware/firebaseAuth.js';
import {validateRequest} from '../../middleware/validateRequest.js';
import {
  assertPersistentStorageReadyForSchedule,
  buildEphemeralInstagramDeliveryUrl,
  cleanupUnusedOrDueMedia,
  deleteAllMediaForDeletedHistoryJob,
  EPHEMERAL_MEDIA_TTL_MS,
  getCloudStorageUsage,
  openEphemeralMediaForDelivery,
  POST_PUBLISH_CLEANUP_DELAY_MS,
  stageEphemeralInstagramCoverImage,
  stageEphemeralInstagramVideoStream,
} from '../../services/media/ephemeralMediaRelayService.js';
import {
  checkHttpsMediaUrlAccessibility,
  getMediaStorageCapabilities,
} from '../../services/media/mediaStorageService.js';
import type {FacebookConnectionStore} from '../../services/platforms/facebookOAuthService.js';
import {
  streamFacebookReelBinary,
  transferFacebookVideoChunk,
  uploadFacebookThumbnailToVideo,
} from '../../services/platforms/facebookPublishingService.js';
import type {YouTubeConnectionStore} from '../../services/platforms/youtubeOAuthService.js';
import {
  uploadYouTubeThumbnailToVideo,
  type PlatformConnectionDoc,
} from '../../services/platforms/youtubePublishingService.js';
import {validateMultiPlatformPublishing} from '../../services/publishing/mediaValidationService.js';
import {
  createAndExecutePublishingJobWithSession,
  failFacebookClientUpload,
  failInstagramClientUpload,
  failYouTubeClientUpload,
  finalizeFacebookClientUpload,
  finalizeYouTubeClientUpload,
  publishStagedInstagramMedia,
  retryPublishingJobPlatformsWithSession,
  type PlatformPublishAdapters,
} from '../../services/publishing/multiPlatformPublishService.js';
import {
  buildContentLibraryRecord,
  defaultPublishingStore,
  isJobProtectedFromHistoryDeletion,
  type PublishingStore,
} from '../../services/publishing/publishingJobService.js';
import {
  triggerInstagramSchedulerWakeCatchUp,
} from '../../services/publishing/backgroundScheduler.js';
import {
  cancelScheduledPublishingJob,
  createUnifiedScheduledJob,
  DEFAULT_SCHEDULE_TIMEZONE,
  formatCompactTickResponse,
  publishScheduledJobNow,
  runInstagramScheduledPublishTick,
  updateOrRescheduleScheduledJob,
  type FacebookPublishAdapter,
  type InstagramPublishAdapter,
  type MediaUrlAccessibilityChecker,
  type YouTubeStreamPublishAdapter,
} from '../../services/publishing/scheduledPublishingWorker.js';
import {AppError, NotFoundError} from '../../utils/errors.js';
import {logger} from '../../utils/logger.js';
import {sendSuccess} from '../../utils/response.js';

const platformEnum = z.enum(['youtube', 'facebook', 'instagram']);
const sourceTypeEnum = z.enum(['live_recording', 'video', 'short']);

const videoFileReferenceSchema = z
  .object({
    fileName: z.string().trim().min(1).max(300),
    mimeType: z.string().trim().max(100),
    fileSizeBytes: z.number().min(0).max(200_000_000_000),
    durationSeconds: z.number().min(0).max(86400),
    width: z.number().int().min(1).max(16384).nullable().optional(),
    height: z.number().int().min(1).max(16384).nullable().optional(),
    aspectRatio: z.string().trim().max(24).nullable().optional(),
    storageProvider: z
      .enum(['local_device_reference', 'external_url'])
      .default('local_device_reference'),
    deviceMediaId: z.string().trim().max(160).nullable().optional(),
    temporaryMediaUrl: z.string().trim().max(2000).nullable().optional(),
    r2ObjectKey: z.string().trim().max(500).nullable().optional(),
    r2CoverObjectKey: z.string().trim().max(500).nullable().optional(),
    r2BucketName: z.string().trim().max(120).nullable().optional(),
  })
  .strict();

const thumbnailReferenceSchema = z
  .object({
    fileName: z.string().trim().min(1).max(300),
    mimeType: z.string().trim().max(100),
    width: z.number().int().min(1).max(16384).nullable().optional(),
    height: z.number().int().min(1).max(16384).nullable().optional(),
    deviceMediaId: z.string().trim().max(160).nullable().optional(),
  })
  .strict()
  .nullable();

const youtubeContentSchema = z
  .object({
    enabled: z.boolean(),
    channelId: z.string().trim().max(200).nullable().optional(),
    channelName: z.string().trim().max(200).nullable().optional(),
    title: z.string().max(150),
    description: z.string().max(5500),
    hashtags: z.array(z.string().trim().max(80)).max(50),
    tags: z.array(z.string().trim().max(80)).max(60),
    privacy: z.enum(['public', 'private', 'unlisted']),
    thumbnailName: z.string().trim().max(300).nullable().optional(),
    publishAt: z.string().trim().max(64).nullable().optional(),
    scheduleTimezone: z.string().trim().max(80).nullable().optional(),
  })
  .strict();

const facebookContentSchema = z
  .object({
    enabled: z.boolean(),
    pageId: z.string().trim().max(200).nullable().optional(),
    pageName: z.string().trim().max(200).nullable().optional(),
    title: z.string().max(255).optional(),
    caption: z.string().max(65000),
    hashtags: z.array(z.string().trim().max(80)).max(50),
    publishingType: z.enum(['video', 'reel']),
    coverImageName: z.string().trim().max(300).nullable().optional(),
    publishAt: z.string().trim().max(64).nullable().optional(),
    scheduleTimezone: z.string().trim().max(80).nullable().optional(),
  })
  .strict();

const instagramContentSchema = z
  .object({
    enabled: z.boolean(),
    accountId: z.string().trim().max(200).nullable().optional(),
    accountHandle: z.string().trim().max(200).nullable().optional(),
    caption: z.string().max(2500),
    hashtags: z.array(z.string().trim().max(80)).max(50),
    shareToFeed: z.boolean(),
    coverImageName: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const validatePayloadSchema = z
  .object({
    sourceType: sourceTypeEnum,
    videoFileReference: videoFileReferenceSchema,
    youtubeContent: youtubeContentSchema,
    facebookContent: facebookContentSchema,
    instagramContent: instagramContentSchema,
  })
  .strict();

const validateMediaUrlPayloadSchema = z
  .object({
    temporaryMediaUrl: z.string().trim().max(2000),
    scheduledAt: z.string().trim().max(64).optional(),
  })
  .strict();

const createJobPayloadSchema = z
  .object({
    idempotencyKey: z.string().trim().min(4).max(120).optional(),
    mode: z.enum(['draft', 'publish']).default('publish'),
    sourceType: sourceTypeEnum,
    videoFileReference: videoFileReferenceSchema,
    thumbnailReference: thumbnailReferenceSchema.default(null),
    youtubeContent: youtubeContentSchema,
    facebookContent: facebookContentSchema,
    instagramContent: instagramContentSchema,
    deferYouTubeClientUpload: z.boolean().optional(),
    deferFacebookClientUpload: z.boolean().optional(),
    deferInstagramClientUpload: z.boolean().optional(),
  })
  .strict();

const scheduleJobPayloadSchema = z
  .object({
    idempotencyKey: z.string().trim().min(4).max(120).optional(),
    sourceType: sourceTypeEnum,
    videoFileReference: videoFileReferenceSchema,
    thumbnailReference: thumbnailReferenceSchema.default(null),
    youtubeContent: youtubeContentSchema,
    facebookContent: facebookContentSchema,
    instagramContent: instagramContentSchema,
    scheduledAt: z.string().trim().min(10).max(64),
    scheduleTimezone: z.string().trim().min(2).max(80).default(DEFAULT_SCHEDULE_TIMEZONE),
    instagramScheduleFallback: z.enum(['auto', 'reminder']).default('auto'),
  })
  .strict();

const updateSchedulePayloadSchema = z
  .object({
    scheduledAt: z.string().trim().min(10).max(64).optional(),
    scheduleTimezone: z.string().trim().min(2).max(80).optional(),
    temporaryMediaUrl: z.string().trim().max(2000).nullable().optional(),
    instagramScheduleFallback: z.enum(['auto', 'reminder']).optional(),
    instagramContent: z
      .object({
        caption: z.string().max(2500).optional(),
        hashtags: z.array(z.string().trim().max(80)).max(50).optional(),
        shareToFeed: z.boolean().optional(),
        coverImageName: z.string().trim().max(300).nullable().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((val) => Object.keys(val).length > 0, {
    message: 'Provide at least one field to update on the scheduled job.',
  });

const reschedulePayloadSchema = z
  .object({
    scheduledAt: z.string().trim().min(10).max(64),
    scheduleTimezone: z.string().trim().min(2).max(80).optional(),
    temporaryMediaUrl: z.string().trim().max(2000).nullable().optional(),
    instagramScheduleFallback: z.enum(['auto', 'reminder']).optional(),
  })
  .strict();

const schedulerTickPayloadSchema = z
  .object({
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict()
  .optional()
  .default({});

const jobParamsSchema = z
  .object({
    jobId: z.string().trim().min(3).max(160),
  })
  .strict();

const retryPayloadSchema = z
  .object({
    platforms: z.array(platformEnum).min(1).max(3).optional(),
    deferYouTubeClientUpload: z.boolean().optional(),
    deferFacebookClientUpload: z.boolean().optional(),
    deferInstagramClientUpload: z.boolean().optional(),
  })
  .strict();

const youtubeCompletePayloadSchema = z
  .object({
    videoId: z.string().trim().regex(/^[A-Za-z0-9_-]{6,32}$/),
  })
  .strict();

const youtubeFailPayloadSchema = z
  .object({
    errorCode: z.string().trim().max(80).optional(),
    errorMessage: z.string().trim().min(1).max(400),
  })
  .strict();

const youtubeThumbnailQuerySchema = z
  .object({
    videoId: z.string().trim().regex(/^[A-Za-z0-9_-]{6,32}$/).optional(),
  })
  .strict();

const facebookChunkQuerySchema = z
  .object({
    uploadSessionId: z.string().trim().min(3).max(200),
    startOffset: z.coerce.number().int().min(0),
    pageId: z.string().trim().max(120).optional(),
  })
  .strict();

const facebookReelUploadQuerySchema = z
  .object({
    videoId: z.string().trim().regex(/^\d{5,40}$/),
    pageId: z.string().trim().max(120).optional(),
  })
  .strict();

const facebookThumbnailQuerySchema = z
  .object({
    videoId: z.string().trim().regex(/^\d{5,40}$/).optional(),
    pageId: z.string().trim().max(120).optional(),
  })
  .strict();

const facebookCompletePayloadSchema = z
  .object({
    videoId: z.string().trim().regex(/^\d{5,40}$/),
    uploadSessionId: z.string().trim().max(200).nullable().optional(),
  })
  .strict();

export interface PublishRouterDependencies {
  verifyToken?: FirebaseTokenVerifier;
  store?: PublishingStore;
  adapters?: PlatformPublishAdapters;
  instagramAdapter?: InstagramPublishAdapter;
  facebookAdapter?: FacebookPublishAdapter;
  youtubeStreamAdapter?: YouTubeStreamPublishAdapter;
  verifyMediaUrlAccessibility?: MediaUrlAccessibilityChecker;
  youtubeConnectionStore?: YouTubeConnectionStore;
  facebookConnectionStore?: FacebookConnectionStore;
  loadInstagramConnection?: (userId: string) => Promise<PlatformConnectionDoc | null>;
  fetchFn?: typeof fetch;
  schedulerSecret?: string;
  ephemeralStorageDir?: string;
  publicRelayOrigin?: string | null;
  mediaRelayRoutePrefix?: string;
  allowInsecureRelayForTest?: boolean;
  instagramMaxPollAttempts?: number;
  instagramPollIntervalMs?: number;
}

const mediaIdParamsSchema = z
  .object({
    mediaId: z.string().trim().min(6).max(120),
  })
  .strict();

function decodeHeaderFileName(raw: string | undefined, fallback: string): string {
  const candidate = raw?.trim();
  if (!candidate) return fallback;
  try {
    return decodeURIComponent(candidate).slice(0, 300) || fallback;
  } catch {
    return candidate.slice(0, 300) || fallback;
  }
}

function constantTimeSecretMatches(provided: string, expected: string): boolean {
  const providedDigest = crypto.createHash('sha256').update(provided).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

function createSchedulerSecretMiddleware(getConfiguredSecret: () => string | undefined) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const expectedSecret = getConfiguredSecret()?.trim();
    if (!expectedSecret) {
      next(
        new AppError(
          'SCHEDULER_CRON_SECRET is not configured on the backend service.',
          {
            statusCode: 503,
            code: 'SCHEDULER_SECRET_NOT_CONFIGURED',
            expose: true,
          }
        )
      );
      return;
    }

    const bearerHeader = req.header('authorization')?.trim() ?? '';
    const bearerSecret = bearerHeader.toLowerCase().startsWith('bearer ')
      ? bearerHeader.slice(7).trim()
      : '';
    const providedSecret = req.header('x-scheduler-secret')?.trim() || bearerSecret;
    if (!providedSecret || !constantTimeSecretMatches(providedSecret, expectedSecret)) {
      next(
        new AppError('Invalid or missing X-Scheduler-Secret header.', {
          statusCode: 401,
          code: 'UNAUTHORIZED_SCHEDULER_TICK',
          expose: true,
        })
      );
      return;
    }

    next();
  };
}

export function createPublishRouter(deps: PublishRouterDependencies = {}): Router {
  const router = Router();
  const store = deps.store ?? defaultPublishingStore;
  const verifyMediaUrlAccessibility =
    deps.verifyMediaUrlAccessibility ?? checkHttpsMediaUrlAccessibility;
  const instagramAdapter = deps.instagramAdapter ?? deps.adapters?.instagram;
  const authMiddleware = deps.verifyToken
    ? createFirebaseAuthMiddleware(deps.verifyToken)
    : requireFirebaseAuth;
  const schedulerAuthMiddleware = createSchedulerSecretMiddleware(
    () => deps.schedulerSecret ?? getEnv().SCHEDULER_CRON_SECRET
  );

  router.get(
    '/media/capabilities',
    authMiddleware,
    (req: Request, res: Response) => {
      sendSuccess(req, res, getMediaStorageCapabilities());
    }
  );

  router.get(
    '/storage/usage',
    authMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        await cleanupUnusedOrDueMedia({storageDir: deps.ephemeralStorageDir}).catch(() => 0);
        const usage = await getCloudStorageUsage({
          userId: req.authUser!.uid,
          storageDir: deps.ephemeralStorageDir,
        });
        sendSuccess(req, res, usage);
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/validate',
    authMiddleware,
    validateRequest({body: validatePayloadSchema}),
    (req: Request, res: Response) => {
      const body = req.body as z.infer<typeof validatePayloadSchema>;
      const validation = validateMultiPlatformPublishing(body);
      sendSuccess(req, res, {
        ...validation,
        mediaStorage: getMediaStorageCapabilities(),
      });
    }
  );

  router.post(
    '/validate-media-url',
    authMiddleware,
    validateRequest({body: validateMediaUrlPayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = req.body as z.infer<typeof validateMediaUrlPayloadSchema>;
        const result = await verifyMediaUrlAccessibility(body.temporaryMediaUrl, {
          scheduledAtIso: body.scheduledAt,
        });
        sendSuccess(req, res, result);
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/jobs',
    authMiddleware,
    validateRequest({body: createJobPayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = req.body as z.infer<typeof createJobPayloadSchema>;
        const result = await createAndExecutePublishingJobWithSession(
          {
            userId: req.authUser!.uid,
            idempotencyKey: body.idempotencyKey,
            mode: body.mode,
            sourceType: body.sourceType,
            videoFileReference: body.videoFileReference,
            thumbnailReference: body.thumbnailReference ?? null,
            youtubeContent: body.youtubeContent,
            facebookContent: body.facebookContent,
            instagramContent: body.instagramContent,
            deferYouTubeClientUpload: body.deferYouTubeClientUpload,
            deferFacebookClientUpload: body.deferFacebookClientUpload,
            deferInstagramClientUpload: body.deferInstagramClientUpload,
            frontendOrigin: req.header('origin') ?? null,
          },
          {
            store,
            adapters: deps.adapters,
            deferYouTubeClientUpload: body.deferYouTubeClientUpload,
            deferFacebookClientUpload: body.deferFacebookClientUpload,
            deferInstagramClientUpload: body.deferInstagramClientUpload,
            frontendOrigin: req.header('origin') ?? null,
            youtubeConnectionStore: deps.youtubeConnectionStore,
            facebookConnectionStore: deps.facebookConnectionStore,
            loadInstagramConnection: deps.loadInstagramConnection,
            fetchFn: deps.fetchFn,
            publicRelayOrigin: deps.publicRelayOrigin,
            mediaRelayRoutePrefix: deps.mediaRelayRoutePrefix,
            allowInsecureRelayForTest: deps.allowInsecureRelayForTest,
          }
        );

        sendSuccess(
          req,
          res,
          {
            job: result.job,
            ...(result.youtubeUploadSession
              ? {youtubeUploadSession: result.youtubeUploadSession}
              : {}),
            ...(result.facebookUploadSession
              ? {facebookUploadSession: result.facebookUploadSession}
              : {}),
            ...(result.instagramUploadSession
              ? {instagramUploadSession: result.instagramUploadSession}
              : {}),
          },
          body.mode === 'draft' ? 201 : 200
        );
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/jobs/schedule',
    authMiddleware,
    validateRequest({body: scheduleJobPayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = req.body as z.infer<typeof scheduleJobPayloadSchema>;
        const needsPersistentUpload =
          body.instagramScheduleFallback !== 'reminder' &&
          !body.videoFileReference.temporaryMediaUrl?.trim() &&
          body.videoFileReference.storageProvider === 'local_device_reference';
        if (needsPersistentUpload) {
          assertPersistentStorageReadyForSchedule({
            storageDir: deps.ephemeralStorageDir,
          });
        }
        const job = await createUnifiedScheduledJob(
          {
            userId: req.authUser!.uid,
            idempotencyKey: body.idempotencyKey,
            sourceType: body.sourceType,
            videoFileReference: body.videoFileReference,
            thumbnailReference: body.thumbnailReference ?? null,
            youtubeContent: body.youtubeContent,
            facebookContent: body.facebookContent,
            instagramContent: body.instagramContent,
            scheduledAt: body.scheduledAt,
            scheduleTimezone: body.scheduleTimezone,
            instagramScheduleFallback: body.instagramScheduleFallback,
          },
          {
            store,
            verifyMediaUrlAccessibility,
            ephemeralStorageDir: deps.ephemeralStorageDir,
            publicRelayOrigin: deps.publicRelayOrigin,
            mediaRelayRoutePrefix: deps.mediaRelayRoutePrefix,
            allowInsecureRelayForTest: deps.allowInsecureRelayForTest,
          }
        );
        sendSuccess(req, res, {job}, 201);
      } catch (error) {
        next(error);
      }
    }
  );

  router.get('/jobs', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
    try {
      triggerInstagramSchedulerWakeCatchUp('jobs_list');
      const jobs = await store.listJobsByUser(req.authUser!.uid, 50);
      sendSuccess(req, res, {jobs});
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/jobs/catch-up',
    authMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.authUser!.uid;
        const summary = await runInstagramScheduledPublishTick({
          store,
          instagramAdapter,
          verifyMediaUrlAccessibility,
          userId,
          limit: 10,
          publicRelayOrigin: deps.publicRelayOrigin,
          mediaRelayRoutePrefix: deps.mediaRelayRoutePrefix,
          allowInsecureRelayForTest: deps.allowInsecureRelayForTest,
          fetchFn: deps.fetchFn,
          ephemeralStorageDir: deps.ephemeralStorageDir,
        });
        const jobs = await store.listJobsByUser(userId, 50);
        sendSuccess(req, res, {
          summary: formatCompactTickResponse(summary),
          jobs,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.get(
    '/jobs/:jobId',
    authMiddleware,
    validateRequest({params: jobParamsSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const job = await store.getJobById(jobId);
        if (!job || job.userId !== req.authUser!.uid) {
          throw new NotFoundError('Publishing job was not found.');
        }
        sendSuccess(req, res, {job});
      } catch (error) {
        next(error);
      }
    }
  );

  router.patch(
    '/jobs/:jobId',
    authMiddleware,
    validateRequest({params: jobParamsSchema, body: updateSchedulePayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const body = req.body as z.infer<typeof updateSchedulePayloadSchema>;
        const job = await updateOrRescheduleScheduledJob(
          jobId,
          req.authUser!.uid,
          body,
          {
            store,
            verifyMediaUrlAccessibility,
            ephemeralStorageDir: deps.ephemeralStorageDir,
            publicRelayOrigin: deps.publicRelayOrigin,
            mediaRelayRoutePrefix: deps.mediaRelayRoutePrefix,
            allowInsecureRelayForTest: deps.allowInsecureRelayForTest,
          }
        );
        sendSuccess(req, res, {job});
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/jobs/:jobId/reschedule',
    authMiddleware,
    validateRequest({params: jobParamsSchema, body: reschedulePayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const body = req.body as z.infer<typeof reschedulePayloadSchema>;
        const job = await updateOrRescheduleScheduledJob(
          jobId,
          req.authUser!.uid,
          body,
          {
            store,
            verifyMediaUrlAccessibility,
            ephemeralStorageDir: deps.ephemeralStorageDir,
            publicRelayOrigin: deps.publicRelayOrigin,
            mediaRelayRoutePrefix: deps.mediaRelayRoutePrefix,
            allowInsecureRelayForTest: deps.allowInsecureRelayForTest,
          }
        );
        sendSuccess(req, res, {job});
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/jobs/:jobId/cancel',
    authMiddleware,
    validateRequest({params: jobParamsSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const job = await cancelScheduledPublishingJob(jobId, req.authUser!.uid, {
          store,
          ephemeralStorageDir: deps.ephemeralStorageDir,
        });
        sendSuccess(req, res, {job});
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/jobs/:jobId/publish-now',
    authMiddleware,
    validateRequest({params: jobParamsSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const result = await publishScheduledJobNow(jobId, req.authUser!.uid, {
          store,
          instagramAdapter,
          facebookAdapter: deps.facebookAdapter ?? deps.adapters?.facebook,
          youtubeStreamAdapter: deps.youtubeStreamAdapter,
          verifyMediaUrlAccessibility,
          publicRelayOrigin: deps.publicRelayOrigin,
          mediaRelayRoutePrefix: deps.mediaRelayRoutePrefix,
          allowInsecureRelayForTest: deps.allowInsecureRelayForTest,
          fetchFn: deps.fetchFn,
          ephemeralStorageDir: deps.ephemeralStorageDir,
        });
        sendSuccess(req, res, result);
      } catch (error) {
        next(error);
      }
    }
  );

  router.delete(
    '/jobs',
    authMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.authUser!.uid;
        if (typeof store.deleteJob !== 'function') {
          throw new AppError('History deletion is not supported by the current store.', {
            statusCode: 503,
            code: 'HISTORY_DELETE_UNAVAILABLE',
            expose: true,
          });
        }

        const nowMs = Date.now();
        const deletedJobIds: string[] = [];
        const failedJobIds: string[] = [];
        const seenProtectedIds = new Set<string>();
        let deletedCloudObjects = 0;
        let deletedLocalFiles = 0;

        const jobs = await store.listJobsByUser(userId, 200);
        for (const job of jobs) {
          if (job.userId !== userId) continue;
          if (isJobProtectedFromHistoryDeletion(job, nowMs)) {
            seenProtectedIds.add(job.jobId);
            continue;
          }

          try {
            const mediaResult = await deleteAllMediaForDeletedHistoryJob(userId, job.jobId, {
              explicitKeys: [
                job.videoFileReference?.r2ObjectKey,
                job.videoFileReference?.r2CoverObjectKey,
              ],
              storageDir: deps.ephemeralStorageDir,
            });
            deletedCloudObjects += mediaResult.deletedCloudObjects;
            deletedLocalFiles += mediaResult.deletedLocalFiles;

            const deleted = await store.deleteJob(job.jobId, userId);
            if (deleted) {
              deletedJobIds.push(job.jobId);
            }
          } catch (error) {
            failedJobIds.push(job.jobId);
            logger.warn('Failed clearing publishing history job', {
              jobId: job.jobId,
              error: error instanceof Error ? error.message : 'Unknown error',
            });
          }
        }

        await store
          .appendAuditLog(userId, 'publishing_history_cleared', {
            deletedCount: deletedJobIds.length,
            skippedProtectedCount: seenProtectedIds.size,
            failedCount: failedJobIds.length,
            deletedCloudObjects,
            deletedLocalFiles,
          })
          .catch(() => undefined);

        sendSuccess(req, res, {
          deletedJobIds,
          skippedProtectedCount: seenProtectedIds.size,
          failedJobIds,
          deletedCloudObjects,
          deletedLocalFiles,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.delete(
    '/jobs/:jobId',
    authMiddleware,
    validateRequest({params: jobParamsSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.authUser!.uid;
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        if (typeof store.deleteJob !== 'function') {
          throw new AppError('History deletion is not supported by the current store.', {
            statusCode: 503,
            code: 'HISTORY_DELETE_UNAVAILABLE',
            expose: true,
          });
        }

        const job = await store.getJobById(jobId);
        if (!job || job.userId !== userId) {
          throw new NotFoundError('Publishing job was not found.');
        }

        if (isJobProtectedFromHistoryDeletion(job, Date.now())) {
          throw new AppError(
            'Active or scheduled publishing jobs cannot be deleted from history. Cancel the schedule first or wait until publishing completes.',
            {
              statusCode: 409,
              code: 'JOB_ACTIVE_OR_SCHEDULED',
              expose: true,
            }
          );
        }

        const mediaResult = await deleteAllMediaForDeletedHistoryJob(userId, job.jobId, {
          explicitKeys: [
            job.videoFileReference?.r2ObjectKey,
            job.videoFileReference?.r2CoverObjectKey,
          ],
          storageDir: deps.ephemeralStorageDir,
        });

        const deleted = await store.deleteJob(job.jobId, userId);
        if (!deleted) {
          throw new NotFoundError('Publishing job was not found.');
        }

        await store
          .appendAuditLog(userId, 'publishing_job_deleted', {
            jobId: job.jobId,
            deletedCloudObjects: mediaResult.deletedCloudObjects,
            deletedLocalFiles: mediaResult.deletedLocalFiles,
          })
          .catch(() => undefined);

        sendSuccess(req, res, {
          deletedJobId: job.jobId,
          deletedCloudObjects: mediaResult.deletedCloudObjects,
          deletedLocalFiles: mediaResult.deletedLocalFiles,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/jobs/:jobId/retry',
    authMiddleware,
    validateRequest({params: jobParamsSchema, body: retryPayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const body = req.body as z.infer<typeof retryPayloadSchema>;
        const result = await retryPublishingJobPlatformsWithSession(
          jobId,
          req.authUser!.uid,
          body.platforms,
          {
            store,
            adapters: deps.adapters,
            deferYouTubeClientUpload: body.deferYouTubeClientUpload,
            deferFacebookClientUpload: body.deferFacebookClientUpload,
            deferInstagramClientUpload: body.deferInstagramClientUpload,
            frontendOrigin: req.header('origin') ?? null,
            youtubeConnectionStore: deps.youtubeConnectionStore,
            facebookConnectionStore: deps.facebookConnectionStore,
            loadInstagramConnection: deps.loadInstagramConnection,
            fetchFn: deps.fetchFn,
            publicRelayOrigin: deps.publicRelayOrigin,
            mediaRelayRoutePrefix: deps.mediaRelayRoutePrefix,
            allowInsecureRelayForTest: deps.allowInsecureRelayForTest,
            ephemeralStorageDir: deps.ephemeralStorageDir,
          }
        );
        sendSuccess(req, res, {
          job: result.job,
          ...(result.youtubeUploadSession
            ? {youtubeUploadSession: result.youtubeUploadSession}
            : {}),
          ...(result.facebookUploadSession
            ? {facebookUploadSession: result.facebookUploadSession}
            : {}),
          ...(result.instagramUploadSession
            ? {instagramUploadSession: result.instagramUploadSession}
            : {}),
        });
      } catch (error) {
        next(error);
      }
    }
  );

  const handleYouTubeThumbnailUpload = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
      const query = (req.query ?? {}) as z.infer<typeof youtubeThumbnailQuerySchema>;

      const job = await store.getJobById(jobId);
      if (!job || job.userId !== req.authUser!.uid) {
        throw new NotFoundError('Publishing job was not found.');
      }

      const resolvedVideoId =
        query.videoId?.trim() || job.platformPostIds.youtube?.trim() || '';
      if (!resolvedVideoId) {
        throw new AppError(
          'YouTube video ID is required to upload or retry the custom thumbnail.',
          {
            statusCode: 400,
            code: 'INVALID_YOUTUBE_VIDEO_ID',
            expose: true,
          }
        );
      }

      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const contentType = req.header('content-type') ?? '';
      if (rawBody.length === 0) {
        throw new AppError(
          'Upload a JPEG, PNG, or WebP thumbnail image (<= 2 MB).',
          {
            statusCode: 400,
            code: 'YOUTUBE_THUMBNAIL_EMPTY',
            expose: true,
          }
        );
      }

      const outcome = await uploadYouTubeThumbnailToVideo(
        {
          userId: req.authUser!.uid,
          videoId: resolvedVideoId,
          imageBuffer: rawBody,
          mimeType: contentType,
        },
        {
          connectionStore: deps.youtubeConnectionStore,
          fetchFn: deps.fetchFn,
        }
      );

      const nowIso = new Date().toISOString();
      const updatedJob = {
        ...job,
        platformThumbnailStates: {
          ...(job.platformThumbnailStates ?? {}),
          youtube: {
            status: outcome.uploaded ? ('applied' as const) : ('failed' as const),
            thumbnailUrl: outcome.thumbnailUrl ?? null,
            errorCode: outcome.warningCode ?? null,
            errorMessage: outcome.warningMessage ?? null,
            updatedAt: nowIso,
          },
        },
        updatedAt: nowIso,
      };
      await store.saveJob(updatedJob);
      await store.upsertContentLibrary(
        (await import('../../services/publishing/publishingJobService.js')).buildContentLibraryRecord(updatedJob)
      );

      sendSuccess(req, res, {...outcome, job: updatedJob});
    } catch (error) {
      next(error);
    }
  };

  router.post(
    '/jobs/:jobId/youtube/thumbnail',
    authMiddleware,
    validateRequest({params: jobParamsSchema, query: youtubeThumbnailQuerySchema}),
    express.raw({
      type: ['image/jpeg', 'image/png', 'image/webp'],
      limit: '2mb',
    }),
    handleYouTubeThumbnailUpload
  );

  router.post(
    '/jobs/:jobId/youtube/thumbnail/retry',
    authMiddleware,
    validateRequest({params: jobParamsSchema, query: youtubeThumbnailQuerySchema}),
    express.raw({
      type: ['image/jpeg', 'image/png', 'image/webp'],
      limit: '2mb',
    }),
    handleYouTubeThumbnailUpload
  );

  router.post(
    '/jobs/:jobId/youtube/complete',
    authMiddleware,
    validateRequest({params: jobParamsSchema, body: youtubeCompletePayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const body = req.body as z.infer<typeof youtubeCompletePayloadSchema>;
        const job = await finalizeYouTubeClientUpload(
          jobId,
          req.authUser!.uid,
          body.videoId,
          {
            store,
            connectionStore: deps.youtubeConnectionStore,
            fetchFn: deps.fetchFn,
          }
        );
        sendSuccess(req, res, {job});
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/jobs/:jobId/youtube/fail',
    authMiddleware,
    validateRequest({params: jobParamsSchema, body: youtubeFailPayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const body = req.body as z.infer<typeof youtubeFailPayloadSchema>;
        const job = await failYouTubeClientUpload(
          jobId,
          req.authUser!.uid,
          body,
          {store}
        );
        sendSuccess(req, res, {job});
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/jobs/:jobId/facebook/chunk',
    authMiddleware,
    validateRequest({params: jobParamsSchema, query: facebookChunkQuerySchema}),
    express.raw({
      type: 'application/octet-stream',
      limit: '6mb',
    }),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const {uploadSessionId, startOffset, pageId} =
          req.query as unknown as z.infer<typeof facebookChunkQuerySchema>;

        const job = await store.getJobById(jobId);
        if (!job || job.userId !== req.authUser!.uid) {
          throw new NotFoundError('Publishing job was not found.');
        }
        if (!job.facebookContent.enabled) {
          throw new AppError('Facebook is not enabled on this publishing job.', {
            statusCode: 400,
            code: 'FACEBOOK_NOT_ENABLED_ON_JOB',
            expose: true,
          });
        }
        if (
          (job.platformStatuses.facebook === 'published' ||
            job.platformStatuses.facebook === 'scheduled') &&
          job.platformPostIds.facebook
        ) {
          throw new AppError(
            'This publishing job already has a completed Facebook upload.',
            {
              statusCode: 409,
              code: 'FACEBOOK_ALREADY_PUBLISHED',
              expose: true,
            }
          );
        }

        const chunkBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const transferred = await transferFacebookVideoChunk(
          {
            userId: req.authUser!.uid,
            pageId: pageId ?? job.facebookContent.pageId,
            uploadSessionId,
            startOffset: Number(startOffset),
            chunkBuffer,
          },
          {
            connectionStore: deps.facebookConnectionStore,
            fetchFn: deps.fetchFn,
          }
        );

        if (!transferred.ok) {
          next(
            new AppError(transferred.errorMessage, {
              statusCode: transferred.httpStatus,
              code: transferred.errorCode,
              expose: true,
            })
          );
          return;
        }

        sendSuccess(req, res, {
          startOffset: transferred.startOffset,
          endOffset: transferred.endOffset,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/jobs/:jobId/facebook/reel-upload',
    authMiddleware,
    validateRequest({params: jobParamsSchema, query: facebookReelUploadQuerySchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const {videoId, pageId} = req.query as z.infer<
          typeof facebookReelUploadQuerySchema
        >;

        const job = await store.getJobById(jobId);
        if (!job || job.userId !== req.authUser!.uid) {
          throw new NotFoundError('Publishing job was not found.');
        }
        if (!job.facebookContent.enabled) {
          throw new AppError('Facebook is not enabled on this publishing job.', {
            statusCode: 400,
            code: 'FACEBOOK_NOT_ENABLED_ON_JOB',
            expose: true,
          });
        }
        if (
          (job.platformStatuses.facebook === 'published' ||
            job.platformStatuses.facebook === 'scheduled') &&
          job.platformPostIds.facebook
        ) {
          throw new AppError(
            'This publishing job already has a completed Facebook upload.',
            {
              statusCode: 409,
              code: 'FACEBOOK_ALREADY_PUBLISHED',
              expose: true,
            }
          );
        }

        const rawBuf = Buffer.isBuffer(req.body) ? req.body : null;
        const headerLength = Number(req.header('content-length') ?? 0);
        const fileSizeBytes =
          rawBuf && rawBuf.length > 0
            ? rawBuf.length
            : Number.isFinite(headerLength) && headerLength > 0
              ? Math.floor(headerLength)
              : Math.floor(job.videoFileReference.fileSizeBytes ?? 0);

        if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0) {
          throw new AppError(
            'A valid positive Content-Length is required for Facebook Reel streaming upload.',
            {
              statusCode: 400,
              code: 'FACEBOOK_INVALID_FILE_SIZE',
              expose: true,
            }
          );
        }

        const streamed = await streamFacebookReelBinary(
          {
            userId: req.authUser!.uid,
            pageId: pageId ?? job.facebookContent.pageId,
            videoId,
            fileSizeBytes,
            bodyStream: rawBuf
              ? new Uint8Array(rawBuf)
              : (Readable.toWeb(req) as unknown as BodyInit),
            isReadableStream: !rawBuf,
          },
          {
            connectionStore: deps.facebookConnectionStore,
            fetchFn: deps.fetchFn,
          }
        );

        if (!streamed.ok) {
          next(
            new AppError(streamed.errorMessage, {
              statusCode: streamed.httpStatus,
              code: streamed.errorCode,
              expose: true,
            })
          );
          return;
        }

        sendSuccess(req, res, {videoId: streamed.videoId});
      } catch (error) {
        next(error);
      }
    }
  );

  const handleFacebookThumbnailUpload = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
      const {videoId, pageId} = (req.query ?? {}) as z.infer<
        typeof facebookThumbnailQuerySchema
      >;

      const job = await store.getJobById(jobId);
      if (!job || job.userId !== req.authUser!.uid) {
        throw new NotFoundError('Publishing job was not found.');
      }

      if (job.sourceType === 'short' || job.facebookContent.publishingType === 'reel') {
        const nowIso = new Date().toISOString();
        const unsupportedOutcome = {
          uploaded: false,
          verified: false,
          warningCode: 'FACEBOOK_REEL_CUSTOM_THUMBNAIL_UNSUPPORTED',
          warningMessage:
            'Facebook Reels API does not support custom thumbnail uploads; Meta selects a cover frame from the Reel video instead.',
        };
        const updatedJob = {
          ...job,
          platformThumbnailStates: {
            ...(job.platformThumbnailStates ?? {}),
            facebook: {
              status: 'unsupported' as const,
              thumbnailUrl: null,
              errorCode: unsupportedOutcome.warningCode,
              errorMessage: unsupportedOutcome.warningMessage,
              updatedAt: nowIso,
            },
          },
          updatedAt: nowIso,
        };
        await store.saveJob(updatedJob);
        await store.upsertContentLibrary(
          (await import('../../services/publishing/publishingJobService.js')).buildContentLibraryRecord(updatedJob)
        );
        sendSuccess(req, res, {...unsupportedOutcome, job: updatedJob});
        return;
      }

      const resolvedVideoId =
        videoId?.trim() || job.platformPostIds.facebook?.trim() || '';
      if (!resolvedVideoId) {
        throw new AppError(
          'Facebook video ID is required to upload or retry the custom thumbnail.',
          {
            statusCode: 400,
            code: 'FACEBOOK_INVALID_VIDEO_ID',
            expose: true,
          }
        );
      }

      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const contentType = req.header('content-type') ?? '';
      if (rawBody.length === 0) {
        throw new AppError(
          'Upload a JPEG, PNG, or WebP thumbnail image (<= 4 MB).',
          {
            statusCode: 400,
            code: 'FACEBOOK_THUMBNAIL_EMPTY',
            expose: true,
          }
        );
      }

      const outcome = await uploadFacebookThumbnailToVideo(
        {
          userId: req.authUser!.uid,
          pageId: pageId ?? job.facebookContent.pageId,
          videoId: resolvedVideoId,
          imageBuffer: rawBody,
          mimeType: contentType,
        },
        {
          connectionStore: deps.facebookConnectionStore,
          fetchFn: deps.fetchFn,
        }
      );

      const nowIso = new Date().toISOString();
      const updatedJob = {
        ...job,
        platformThumbnailStates: {
          ...(job.platformThumbnailStates ?? {}),
          facebook: {
            status: outcome.uploaded ? ('applied' as const) : ('failed' as const),
            thumbnailUrl: outcome.thumbnailUrl ?? null,
            errorCode: outcome.warningCode ?? null,
            errorMessage: outcome.warningMessage ?? null,
            updatedAt: nowIso,
          },
        },
        updatedAt: nowIso,
      };
      await store.saveJob(updatedJob);
      await store.upsertContentLibrary(
        (await import('../../services/publishing/publishingJobService.js')).buildContentLibraryRecord(updatedJob)
      );

      sendSuccess(req, res, {...outcome, job: updatedJob});
    } catch (error) {
      next(error);
    }
  };

  router.post(
    '/jobs/:jobId/facebook/thumbnail',
    authMiddleware,
    validateRequest({params: jobParamsSchema, query: facebookThumbnailQuerySchema}),
    express.raw({
      type: ['image/jpeg', 'image/png', 'image/webp'],
      limit: '4mb',
    }),
    handleFacebookThumbnailUpload
  );

  router.post(
    '/jobs/:jobId/facebook/thumbnail/retry',
    authMiddleware,
    validateRequest({params: jobParamsSchema, query: facebookThumbnailQuerySchema}),
    express.raw({
      type: ['image/jpeg', 'image/png', 'image/webp'],
      limit: '4mb',
    }),
    handleFacebookThumbnailUpload
  );

  router.post(
    '/jobs/:jobId/facebook/complete',
    authMiddleware,
    validateRequest({params: jobParamsSchema, body: facebookCompletePayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const body = req.body as z.infer<typeof facebookCompletePayloadSchema>;
        const job = await finalizeFacebookClientUpload(
          jobId,
          req.authUser!.uid,
          {
            videoId: body.videoId,
            uploadSessionId: body.uploadSessionId ?? null,
          },
          {
            store,
            connectionStore: deps.facebookConnectionStore,
            fetchFn: deps.fetchFn,
          }
        );
        sendSuccess(req, res, {job});
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/jobs/:jobId/facebook/fail',
    authMiddleware,
    validateRequest({params: jobParamsSchema, body: youtubeFailPayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const body = req.body as z.infer<typeof youtubeFailPayloadSchema>;
        const job = await failFacebookClientUpload(
          jobId,
          req.authUser!.uid,
          body,
          {store}
        );
        sendSuccess(req, res, {job});
      } catch (error) {
        next(error);
      }
    }
  );

  const handleStageJobVideo = async (
    req: Request,
    res: Response,
    next: NextFunction,
    requireInstagramEnabled: boolean
  ) => {
    try {
      const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
      const job = await store.getJobById(jobId);
      if (!job || job.userId !== req.authUser!.uid) {
        throw new NotFoundError('Publishing job was not found.');
      }
      if (requireInstagramEnabled && !job.instagramContent.enabled) {
        throw new AppError('Instagram is not enabled on this publishing job.', {
          statusCode: 400,
          code: 'INSTAGRAM_NOT_ENABLED_ON_JOB',
          expose: true,
        });
      }
      if (
        requireInstagramEnabled &&
        (job.platformStatuses.instagram === 'published' ||
          job.platformStatuses.instagram === 'scheduled') &&
        job.platformPostIds.instagram
      ) {
        throw new AppError(
          'This publishing job already has a published Instagram Reel.',
          {
            statusCode: 409,
            code: 'INSTAGRAM_ALREADY_PUBLISHED',
            expose: true,
          }
        );
      }

      const fileName = decodeHeaderFileName(
        req.header('x-file-name'),
        job.videoFileReference.fileName
      );
      const mimeType =
        req.header('content-type') || job.videoFileReference.mimeType;

      const purposeParam =
        typeof req.query.purpose === 'string' ? req.query.purpose : undefined;
      const isScheduleStaging =
        purposeParam === 'schedule' ||
        (job.scheduleMode === 'scheduled' && Boolean(job.scheduledAt));
      const scheduledMs = job.scheduledAt ? Date.parse(job.scheduledAt) : NaN;
      const maxScheduleTtlMs = 30 * 24 * 60 * 60 * 1000;
      const ttlMs = isScheduleStaging
        ? Number.isFinite(scheduledMs)
          ? Math.min(
              maxScheduleTtlMs,
              Math.max(
                EPHEMERAL_MEDIA_TTL_MS,
                scheduledMs - Date.now() + POST_PUBLISH_CLEANUP_DELAY_MS
              )
            )
          : maxScheduleTtlMs
        : undefined;

      const staged = await stageEphemeralInstagramVideoStream(
        {
          userId: req.authUser!.uid,
          jobId,
          fileName,
          mimeType,
          sourceStream: Buffer.isBuffer(req.body) ? req.body : req,
        },
        {
          storageDir: deps.ephemeralStorageDir,
          purpose: isScheduleStaging ? 'schedule' : 'immediate',
          ttlMs,
        }
      );

      // Persist R2 object key metadata only (never video binaries) in Firestore
      if (staged.objectKey || staged.bucketName) {
        const updatedJob = {
          ...job,
          videoFileReference: {
            ...job.videoFileReference,
            fileSizeBytes: staged.fileSizeBytes || job.videoFileReference.fileSizeBytes,
            mimeType: staged.mimeType || job.videoFileReference.mimeType,
            ...(staged.objectKey ? {r2ObjectKey: staged.objectKey} : {}),
            ...(staged.bucketName ? {r2BucketName: staged.bucketName} : {}),
          },
          updatedAt: new Date().toISOString(),
        };
        await store.saveJob(updatedJob).catch(() => undefined);
        await store
          .upsertContentLibrary(buildContentLibraryRecord(updatedJob))
          .catch(() => undefined);
      }

      let deliveryReady = Boolean(
        staged.objectKey &&
          (staged.storageBackend === 's3' ||
            staged.storageBackend === 'firebase_storage')
      );
      let deliveryWarning: string | null = null;
      if (!deliveryReady) {
        try {
          buildEphemeralInstagramDeliveryUrl({
            mediaId: staged.mediaId,
            token: 'verify_origin_only',
            publicOrigin: deps.publicRelayOrigin,
            mediaRoutePrefix: deps.mediaRelayRoutePrefix,
            allowHttpForLocalTest: deps.allowInsecureRelayForTest,
          });
          deliveryReady = true;
        } catch (originErr) {
          deliveryWarning =
            originErr instanceof Error
              ? originErr.message
              : 'Public HTTPS backend origin is not configured yet.';
        }
      }

      const storageUsage = await getCloudStorageUsage({
        userId: req.authUser!.uid,
        storageDir: deps.ephemeralStorageDir,
      }).catch(() => null);

      sendSuccess(
        req,
        res,
        {
          ...staged,
          deliveryReady,
          ...(deliveryWarning ? {deliveryWarning} : {}),
          postPublishCleanupDelayHours: 24,
          ...(storageUsage ? {storageUsage} : {}),
        },
        201
      );
    } catch (error) {
      next(error);
    }
  };

  router.post(
    '/jobs/:jobId/media',
    authMiddleware,
    validateRequest({params: jobParamsSchema}),
    (req: Request, res: Response, next: NextFunction) => {
      void handleStageJobVideo(req, res, next, false);
    }
  );

  router.post(
    '/jobs/:jobId/instagram/media',
    authMiddleware,
    validateRequest({params: jobParamsSchema}),
    (req: Request, res: Response, next: NextFunction) => {
      void handleStageJobVideo(req, res, next, true);
    }
  );

  router.post(
    '/jobs/:jobId/instagram/thumbnail',
    authMiddleware,
    validateRequest({params: jobParamsSchema}),
    express.raw({
      type: ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'],
      limit: '8mb',
    }),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const job = await store.getJobById(jobId);
        if (!job || job.userId !== req.authUser!.uid) {
          throw new NotFoundError('Publishing job was not found.');
        }
        if (!job.instagramContent.enabled) {
          throw new AppError('Instagram is not enabled on this publishing job.', {
            statusCode: 400,
            code: 'INSTAGRAM_NOT_ENABLED_ON_JOB',
            expose: true,
          });
        }
        if (
          (job.platformStatuses.instagram === 'published' ||
            job.platformStatuses.instagram === 'scheduled') &&
          job.platformPostIds.instagram
        ) {
          throw new AppError(
            'This publishing job already has a published Instagram Reel.',
            {
              statusCode: 409,
              code: 'INSTAGRAM_ALREADY_PUBLISHED',
              expose: true,
            }
          );
        }

        const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const contentType = req.header('content-type') ?? '';
        const fileName = decodeHeaderFileName(req.header('x-file-name'), 'cover.jpg');

        const purposeParam =
          typeof req.query.purpose === 'string' ? req.query.purpose : undefined;
        const isScheduleStaging =
          purposeParam === 'schedule' ||
          (job.scheduleMode === 'scheduled' && Boolean(job.scheduledAt));
        const scheduledMs = job.scheduledAt ? Date.parse(job.scheduledAt) : NaN;
        const maxScheduleTtlMs = 30 * 24 * 60 * 60 * 1000;
        const ttlMs = isScheduleStaging
          ? Number.isFinite(scheduledMs)
            ? Math.min(
                maxScheduleTtlMs,
                Math.max(
                  EPHEMERAL_MEDIA_TTL_MS,
                  scheduledMs - Date.now() + POST_PUBLISH_CLEANUP_DELAY_MS
                )
              )
            : maxScheduleTtlMs
          : undefined;

        const staged = await stageEphemeralInstagramCoverImage(
          {
            userId: req.authUser!.uid,
            jobId,
            fileName,
            mimeType: contentType,
            imageBuffer: rawBody,
          },
          {
            storageDir: deps.ephemeralStorageDir,
            purpose: isScheduleStaging ? 'schedule' : 'immediate',
            ttlMs,
          }
        );

        if (staged.objectKey || staged.bucketName) {
          const updatedJob = {
            ...job,
            videoFileReference: {
              ...job.videoFileReference,
              ...(staged.objectKey ? {r2CoverObjectKey: staged.objectKey} : {}),
              ...(staged.bucketName ? {r2BucketName: staged.bucketName} : {}),
            },
            updatedAt: new Date().toISOString(),
          };
          await store.saveJob(updatedJob).catch(() => undefined);
        }

        sendSuccess(req, res, staged, 201);
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/jobs/:jobId/instagram/publish',
    authMiddleware,
    validateRequest({params: jobParamsSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const job = await publishStagedInstagramMedia(jobId, req.authUser!.uid, {
          store,
          adapters: deps.adapters,
          loadInstagramConnection: deps.loadInstagramConnection,
          fetchFn: deps.fetchFn,
          publicRelayOrigin: deps.publicRelayOrigin,
          mediaRelayRoutePrefix: deps.mediaRelayRoutePrefix,
          allowInsecureRelayForTest: deps.allowInsecureRelayForTest,
          ephemeralStorageDir: deps.ephemeralStorageDir,
          maxPollAttempts: deps.instagramMaxPollAttempts,
          pollIntervalMs: deps.instagramPollIntervalMs,
        });
        sendSuccess(req, res, {job});
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/jobs/:jobId/instagram/fail',
    authMiddleware,
    validateRequest({params: jobParamsSchema, body: youtubeFailPayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const body = req.body as z.infer<typeof youtubeFailPayloadSchema>;
        const job = await failInstagramClientUpload(
          jobId,
          req.authUser!.uid,
          body,
          {store, ephemeralStorageDir: deps.ephemeralStorageDir}
        );
        sendSuccess(req, res, {job});
      } catch (error) {
        next(error);
      }
    }
  );

  const handleEphemeralMediaDelivery =
    (isHeadOnly: boolean) =>
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {mediaId} = req.params as z.infer<typeof mediaIdParamsSchema>;
        const rawToken =
          typeof req.query.token === 'string' ? req.query.token : undefined;
        const opened = await openEphemeralMediaForDelivery(
          mediaId,
          rawToken,
          req.header('range'),
          Date.now(),
          deps.ephemeralStorageDir
        );

        if (opened.status === 'not_found') {
          res.status(404).end();
          return;
        }
        if (opened.status === 'unauthorized') {
          res.status(403).end();
          return;
        }
        if (opened.status === 'expired') {
          res.status(410).end();
          return;
        }
        if (opened.status === 'range_not_satisfiable') {
          res.setHeader('Content-Range', `bytes */${opened.totalBytes}`);
          res.setHeader('Accept-Ranges', 'bytes');
          res.status(416).end();
          return;
        }

        res.setHeader('Content-Type', opened.mimeType);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'no-store, private');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('X-Robots-Tag', 'noindex');
        res.setHeader('Content-Length', String(opened.contentLength));
        if (opened.isPartial) {
          res.setHeader(
            'Content-Range',
            `bytes ${opened.start}-${opened.end}/${opened.totalBytes}`
          );
        }

        res.status(opened.isPartial ? 206 : 200);
        if (isHeadOnly) {
          res.end();
          return;
        }

        const stream = await opened.createStream();
        const cleanup = () => {
          stream.destroy();
        };
        res.on('close', cleanup);
        stream.on('error', (err) => {
          res.off('close', cleanup);
          if (!res.headersSent) {
            next(err);
          } else {
            res.destroy(err);
          }
        });
        stream.pipe(res);
      } catch (error) {
        next(error);
      }
    };

  router.head(
    '/media/ig/:mediaId',
    validateRequest({params: mediaIdParamsSchema}),
    handleEphemeralMediaDelivery(true)
  );

  router.get(
    '/media/ig/:mediaId',
    validateRequest({params: mediaIdParamsSchema}),
    handleEphemeralMediaDelivery(false)
  );

  router.post(
    '/scheduler/tick',
    schedulerAuthMiddleware,
    validateRequest({body: schedulerTickPayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = req.body as z.infer<typeof schedulerTickPayloadSchema>;
        const summary = await runInstagramScheduledPublishTick({
          store,
          instagramAdapter,
          verifyMediaUrlAccessibility,
          limit: body?.limit,
          publicRelayOrigin: deps.publicRelayOrigin,
          mediaRelayRoutePrefix: deps.mediaRelayRoutePrefix,
          allowInsecureRelayForTest: deps.allowInsecureRelayForTest,
          fetchFn: deps.fetchFn,
          ephemeralStorageDir: deps.ephemeralStorageDir,
        });
        sendSuccess(req, res, formatCompactTickResponse(summary));
      } catch (error) {
        const statusCode = error instanceof AppError ? error.statusCode : 500;
        const errorCode =
          error instanceof AppError ? error.code : 'SCHEDULER_TICK_FAILED';
        const rawMessage =
          error instanceof Error ? error.message : 'Scheduler tick execution failed.';

        logger.error('Instagram scheduler tick HTTP execution failed', {
          requestId: req.requestId,
          statusCode,
          code: errorCode,
          message: rawMessage,
          stack: error instanceof Error ? error.stack : undefined,
        });

        next(
          new AppError(
            statusCode >= 500
              ? 'Scheduler execution failed; inspect backend server logs for details.'
              : rawMessage.slice(0, 160),
            {
              statusCode,
              code: errorCode,
              expose: true,
            }
          )
        );
      }
    }
  );

  return router;
}

const publishRouter = createPublishRouter();

export {publishRouter};
