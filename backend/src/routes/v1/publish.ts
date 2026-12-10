import {Router, type NextFunction, type Request, type Response} from 'express';
import {z} from 'zod';
import {
  createFirebaseAuthMiddleware,
  requireFirebaseAuth,
  type FirebaseTokenVerifier,
} from '../../middleware/firebaseAuth.js';
import {validateRequest} from '../../middleware/validateRequest.js';
import {getMediaStorageCapabilities} from '../../services/media/mediaStorageService.js';
import {validateMultiPlatformPublishing} from '../../services/publishing/mediaValidationService.js';
import {
  createAndExecutePublishingJob,
  retryPublishingJobPlatforms,
  type PlatformPublishAdapters,
} from '../../services/publishing/multiPlatformPublishService.js';
import {
  defaultPublishingStore,
  type PublishingStore,
} from '../../services/publishing/publishingJobService.js';
import {NotFoundError} from '../../utils/errors.js';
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
      .enum(['local_device_reference', 'external_url', 's3_compatible'])
      .default('local_device_reference'),
    temporaryMediaUrl: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();

const thumbnailReferenceSchema = z
  .object({
    fileName: z.string().trim().min(1).max(300),
    mimeType: z.string().trim().max(100),
    width: z.number().int().min(1).max(16384).nullable().optional(),
    height: z.number().int().min(1).max(16384).nullable().optional(),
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
  })
  .strict();

const facebookContentSchema = z
  .object({
    enabled: z.boolean(),
    pageId: z.string().trim().max(200).nullable().optional(),
    pageName: z.string().trim().max(200).nullable().optional(),
    title: z.string().max(200).optional(),
    caption: z.string().max(65000),
    hashtags: z.array(z.string().trim().max(80)).max(50),
    publishingType: z.enum(['video', 'reel']),
    coverImageName: z.string().trim().max(300).nullable().optional(),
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
  })
  .strict();

const jobParamsSchema = z
  .object({
    jobId: z.string().trim().min(3).max(160),
  })
  .strict();

const retryPayloadSchema = z
  .object({
    platforms: z.array(platformEnum).min(1).max(3).optional(),
  })
  .strict();

export interface PublishRouterDependencies {
  verifyToken?: FirebaseTokenVerifier;
  store?: PublishingStore;
  adapters?: PlatformPublishAdapters;
}

export function createPublishRouter(deps: PublishRouterDependencies = {}): Router {
  const router = Router();
  const store = deps.store ?? defaultPublishingStore;
  const authMiddleware = deps.verifyToken
    ? createFirebaseAuthMiddleware(deps.verifyToken)
    : requireFirebaseAuth;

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
    '/jobs',
    authMiddleware,
    validateRequest({body: createJobPayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = req.body as z.infer<typeof createJobPayloadSchema>;
        const job = await createAndExecutePublishingJob(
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
          },
          {
            store,
            adapters: deps.adapters,
          }
        );

        sendSuccess(req, res, {job}, body.mode === 'draft' ? 201 : 200);
      } catch (error) {
        next(error);
      }
    }
  );

  router.get('/jobs', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const jobs = await store.listJobsByUser(req.authUser!.uid, 50);
      sendSuccess(req, res, {jobs});
    } catch (error) {
      next(error);
    }
  });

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

  router.post(
    '/jobs/:jobId/retry',
    authMiddleware,
    validateRequest({params: jobParamsSchema, body: retryPayloadSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {jobId} = req.params as z.infer<typeof jobParamsSchema>;
        const body = req.body as z.infer<typeof retryPayloadSchema>;
        const job = await retryPublishingJobPlatforms(
          jobId,
          req.authUser!.uid,
          body.platforms,
          {
            store,
            adapters: deps.adapters,
          }
        );
        sendSuccess(req, res, {job});
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}

const publishRouter = createPublishRouter();

export {publishRouter};
