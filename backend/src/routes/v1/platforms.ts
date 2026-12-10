import {Router, type NextFunction, type Request, type Response} from 'express';
import {getPlanCapabilities, PLAN_CATALOG} from '../../config/plans.js';
import {
  createFirebaseAuthMiddleware,
  requireFirebaseAuth,
  type FirebaseTokenVerifier,
} from '../../middleware/firebaseAuth.js';
import {getMediaStorageCapabilities} from '../../services/media/mediaStorageService.js';
import {listUserPlatformConnections} from '../../services/platforms/platformConnectionService.js';
import {sendSuccess} from '../../utils/response.js';

export interface PlatformsRouterDependencies {
  verifyToken?: FirebaseTokenVerifier;
}

export function createPlatformsRouter(
  deps: PlatformsRouterDependencies = {}
): Router {
  const router = Router();
  const authMiddleware = deps.verifyToken
    ? createFirebaseAuthMiddleware(deps.verifyToken)
    : requireFirebaseAuth;

  router.get(
    '/connections',
    authMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
    try {
      const connections = await listUserPlatformConnections(req.authUser!.uid);
      const mediaStorage = getMediaStorageCapabilities();
      sendSuccess(req, res, {
        connections,
        mediaStorage,
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/plans/current', authMiddleware, (_req: Request, res: Response) => {
    const currentPlan = getPlanCapabilities('free_personal');
    sendSuccess(_req, res, {
      currentPlan,
      availablePlans: Object.values(PLAN_CATALOG),
    });
  });

  return router;
}

const platformsRouter = createPlatformsRouter();

export {platformsRouter};
