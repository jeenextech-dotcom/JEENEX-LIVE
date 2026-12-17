import express, {Router, type NextFunction, type Request, type Response} from 'express';
import {z} from 'zod';
import {
  createFirebaseAuthMiddleware,
  requireFirebaseAuth,
  type FirebaseTokenVerifier,
} from '../../middleware/firebaseAuth.js';
import {validateRequest} from '../../middleware/validateRequest.js';
import {
  getSharedLiveSessionCoordinator,
  type LiveSessionCoordinator,
} from '../../services/live/liveSessionService.js';
import {sendSuccess} from '../../utils/response.js';

const eligibilityQuerySchema = z
  .object({
    facebookPageId: z.string().trim().max(120).optional(),
    refreshRelay: z
      .enum(['true', 'false'])
      .optional()
      .transform((val) => val === 'true'),
  })
  .strict();

const startLiveSessionSchema = z
  .object({
    title: z.string().trim().min(1).max(100),
    description: z.string().max(5000).default(''),
    resolution: z.enum(['480p', '720p', '1080p']).default('720p'),
    aspectRatio: z.enum(['9:16', '16:9']).default('16:9'),
    privacyStatus: z.enum(['public', 'unlisted', 'private']).default('public'),
    facebookPageId: z.string().trim().max(120).nullable().optional(),
    platforms: z
      .object({
        youtube: z.boolean(),
        facebook: z.boolean(),
        instagram: z.boolean(),
      })
      .strict(),
  })
  .strict();

const sessionParamsSchema = z
  .object({
    sessionId: z.string().trim().min(4).max(160),
  })
  .strict();

export interface LiveRouterDependencies {
  verifyToken?: FirebaseTokenVerifier;
  coordinator?: LiveSessionCoordinator;
}

export function createLiveRouter(deps: LiveRouterDependencies = {}): Router {
  const router = Router();
  const coordinator = deps.coordinator ?? getSharedLiveSessionCoordinator();
  const authMiddleware = deps.verifyToken
    ? createFirebaseAuthMiddleware(deps.verifyToken)
    : requireFirebaseAuth;

  router.get(
    '/eligibility',
    authMiddleware,
    validateRequest({query: eligibilityQuerySchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const query = req.query as unknown as z.infer<typeof eligibilityQuerySchema>;
        const eligibility = await coordinator.getEligibility(req.authUser!.uid, {
          facebookPageId: query.facebookPageId,
          refreshRelay: query.refreshRelay,
        });
        sendSuccess(req, res, eligibility);
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/sessions',
    authMiddleware,
    validateRequest({body: startLiveSessionSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = req.body as z.infer<typeof startLiveSessionSchema>;
        const started = await coordinator.startLiveSession({
          userId: req.authUser!.uid,
          title: body.title,
          description: body.description,
          resolution: body.resolution,
          aspectRatio: body.aspectRatio,
          privacyStatus: body.privacyStatus,
          facebookPageId: body.facebookPageId,
          platforms: body.platforms,
        });
        sendSuccess(req, res, started, 201);
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/sessions/:sessionId/thumbnail',
    authMiddleware,
    validateRequest({params: sessionParamsSchema}),
    express.raw({
      type: ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'],
      limit: '4mb',
    }),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {sessionId} = req.params as z.infer<typeof sessionParamsSchema>;
        const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const contentType = req.header('content-type') ?? '';
        const outcomes = await coordinator.applyLiveSessionThumbnail(
          req.authUser!.uid,
          sessionId,
          rawBody,
          contentType
        );
        sendSuccess(req, res, outcomes);
      } catch (error) {
        next(error);
      }
    }
  );

  router.get(
    '/sessions/:sessionId',
    authMiddleware,
    validateRequest({params: sessionParamsSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {sessionId} = req.params as z.infer<typeof sessionParamsSchema>;
        const session = await coordinator.pollLiveSession(
          req.authUser!.uid,
          sessionId
        );
        sendSuccess(req, res, {session});
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/sessions/:sessionId/stop',
    authMiddleware,
    validateRequest({params: sessionParamsSchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const {sessionId} = req.params as z.infer<typeof sessionParamsSchema>;
        const session = await coordinator.stopLiveSession(
          req.authUser!.uid,
          sessionId
        );
        sendSuccess(req, res, {session});
      } catch (error) {
        next(error);
      }
    }
  );

  router.get(
    '/history',
    authMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const sessions = await coordinator.listUserHistory(req.authUser!.uid, 30);
        sendSuccess(req, res, {sessions});
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}

const liveRouter = createLiveRouter();

export {liveRouter};
