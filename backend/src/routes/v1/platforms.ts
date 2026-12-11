import {Router, type NextFunction, type Request, type Response} from 'express';
import {z} from 'zod';
import {getPlanCapabilities, PLAN_CATALOG} from '../../config/plans.js';
import {
  createFirebaseAuthMiddleware,
  requireFirebaseAuth,
  type FirebaseTokenVerifier,
} from '../../middleware/firebaseAuth.js';
import {validateRequest} from '../../middleware/validateRequest.js';
import {getMediaStorageCapabilities} from '../../services/media/mediaStorageService.js';
import {
  disconnectInstagramAccount,
  handleInstagramOAuthCallback,
  startInstagramOAuthFlow,
  type InstagramConnectionStore,
  type OAuthStateStore,
} from '../../services/platforms/instagramOAuthService.js';
import {listUserPlatformConnections} from '../../services/platforms/platformConnectionService.js';
import {AppError} from '../../utils/errors.js';
import {sendSuccess} from '../../utils/response.js';

export interface PlatformsRouterDependencies {
  verifyToken?: FirebaseTokenVerifier;
  stateStore?: OAuthStateStore;
  connectionStore?: InstagramConnectionStore;
  fetchFn?: typeof fetch;
}

const oauthStartBodySchema = z
  .object({
    origin: z.string().trim().url().optional(),
  })
  .optional();

function getQueryStringParam(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0];
  }
  return undefined;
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
        let connections = await listUserPlatformConnections(req.authUser!.uid);
        if (deps.connectionStore) {
          const igSummary = await deps.connectionStore.getInstagramConnectionSummary(
            req.authUser!.uid
          );
          connections = connections.map((c) =>
            c.platform === 'instagram' ? igSummary : c
          );
        }
        const mediaStorage = getMediaStorageCapabilities();
        sendSuccess(req, res, {
          connections,
          mediaStorage,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/instagram/oauth/start',
    authMiddleware,
    validateRequest({body: oauthStartBodySchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {origin?: string};
        const host = req.get('host');
        const fallbackRequestOrigin = host ? `${req.protocol}://${host}` : undefined;

        const started = await startInstagramOAuthFlow(
          {
            userId: req.authUser!.uid,
            requestedFrontendOrigin: body.origin ?? req.header('origin'),
            fallbackRequestOrigin,
          },
          {
            stateStore: deps.stateStore,
          }
        );

        sendSuccess(req, res, {
          authorizeUrl: started.authorizeUrl,
          redirectUri: started.redirectUri,
          expiresAt: started.expiresAt,
          scopes: started.scopes,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  const callbackHandler = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const result = await handleInstagramOAuthCallback(
        {
          code: getQueryStringParam(req.query.code),
          state: getQueryStringParam(req.query.state),
          error: getQueryStringParam(req.query.error),
          errorReason: getQueryStringParam(req.query.error_reason),
          errorDescription: getQueryStringParam(req.query.error_description),
        },
        {
          stateStore: deps.stateStore,
          connectionStore: deps.connectionStore,
          fetchFn: deps.fetchFn,
        }
      );

      const acceptHeader = (req.header('accept') ?? '').toLowerCase();
      const wantsJson =
        acceptHeader.includes('application/json') &&
        !acceptHeader.includes('text/html');

      if (wantsJson) {
        if (result.ok) {
          sendSuccess(req, res, {
            connected: true,
            connection: result.connection,
          });
          return;
        }
        next(
          new AppError(result.userMessage, {
            statusCode: result.httpStatus,
            code: result.errorCode,
            expose: true,
          })
        );
        return;
      }

      const redirectTarget = new URL('/', result.frontendOrigin);
      if (result.ok) {
        redirectTarget.searchParams.set('instagram_oauth', 'connected');
        redirectTarget.searchParams.set('ig_handle', result.connection.accountName);
      } else {
        redirectTarget.searchParams.set('instagram_oauth', 'error');
        redirectTarget.searchParams.set('oauth_error_code', result.errorCode);
        redirectTarget.searchParams.set('oauth_error', result.userMessage);
      }

      res.redirect(302, redirectTarget.toString());
    } catch (error) {
      next(error);
    }
  };

  router.get('/instagram/oauth/callback', callbackHandler);
  router.get('/instagram/oauth/callback/', callbackHandler);

  const disconnectHandler = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const outcome = await disconnectInstagramAccount(req.authUser!.uid, {
        connectionStore: deps.connectionStore,
      });
      sendSuccess(req, res, outcome);
    } catch (error) {
      next(error);
    }
  };

  router.post('/instagram/disconnect', authMiddleware, disconnectHandler);
  router.delete('/instagram/connection', authMiddleware, disconnectHandler);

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
