import crypto from 'node:crypto';
import express, {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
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
  disconnectFacebookAccount,
  handleFacebookOAuthCallback,
  listUserFacebookPages,
  selectFacebookPage,
  startFacebookOAuthFlow,
  verifyAndRefreshFacebookPermissions,
  type FacebookConnectionStore,
  type FacebookOAuthScopeMode,
} from '../../services/platforms/facebookOAuthService.js';
import {
  disconnectInstagramAccount,
  handleInstagramOAuthCallback,
  startInstagramOAuthFlow,
  type InstagramConnectionStore,
  type OAuthStateStore,
} from '../../services/platforms/instagramOAuthService.js';
import {
  disconnectYouTubeAccount,
  handleYouTubeOAuthCallback,
  startYouTubeOAuthFlow,
  type YouTubeConnectionStore,
} from '../../services/platforms/youtubeOAuthService.js';
import {listUserPlatformConnections} from '../../services/platforms/platformConnectionService.js';
import {AppError} from '../../utils/errors.js';
import {sendSuccess} from '../../utils/response.js';

export interface PlatformsRouterDependencies {
  verifyToken?: FirebaseTokenVerifier;
  stateStore?: OAuthStateStore;
  connectionStore?: InstagramConnectionStore;
  youtubeConnectionStore?: YouTubeConnectionStore;
  facebookConnectionStore?: FacebookConnectionStore;
  fetchFn?: typeof fetch;
}

const oauthStartBodySchema = z
  .object({
    origin: z.string().trim().url().optional(),
  })
  .optional();

const facebookOAuthStartBodySchema = z
  .object({
    origin: z.string().trim().url().optional(),
    scopeMode: z.enum(['config', 'full', 'publishing', 'discovery']).optional(),
  })
  .optional();

const facebookSelectPageBodySchema = z
  .object({
    pageId: z.string().trim().min(1).max(120),
  })
  .strict();

function getQueryStringParam(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0];
  }
  return undefined;
}

function getCallbackParam(req: Request, key: string): string | undefined {
  const fromQuery = getQueryStringParam(req.query[key]);
  if (fromQuery !== undefined) {
    return fromQuery;
  }
  if (req.body && typeof req.body === 'object') {
    return getQueryStringParam((req.body as Record<string, unknown>)[key]);
  }
  return undefined;
}

function sendInstagramFragmentRecoveryHtml(res: Response): void {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'`
  );
  res.status(200).type('html').send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="refresh" content="2;url=?_ig_hash_checked=1" />
  <title>Completing Instagram Connection...</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #040B1D; color: #E2E8F0; display: flex; min-height: 100vh; align-items: center; justify-content: center; text-align: center; padding: 24px; }
    .box { max-width: 360px; background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(56, 189, 248, 0.25); border-radius: 16px; padding: 24px; }
    h1 { font-size: 16px; margin: 0 0 8px; color: #fff; }
    p { font-size: 13px; margin: 0; color: #94A3B8; }
  </style>
</head>
<body>
  <div class="box">
    <h1>Completing Instagram Connection</h1>
    <p>Verifying authorization response with JEENEX LIVE...</p>
  </div>
  <script nonce="${nonce}">
    (function () {
      try {
        var rawHash = window.location.hash ? window.location.hash.slice(1) : '';
        var hashParams = new URLSearchParams(rawHash);
        var searchParams = new URLSearchParams(window.location.search);
        var keys = ['code', 'state', 'error', 'error_reason', 'error_description', 'error_code', 'error_message'];
        for (var i = 0; i < keys.length; i++) {
          var key = keys[i];
          var val = hashParams.get(key);
          if (val && !searchParams.has(key)) {
            searchParams.set(key, val);
          }
        }
        searchParams.set('_ig_hash_checked', '1');
        window.location.replace(window.location.pathname + '?' + searchParams.toString());
      } catch (_err) {
        window.location.replace(window.location.pathname + '?_ig_hash_checked=1');
      }
    })();
  </script>
</body>
</html>`);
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
        if (deps.youtubeConnectionStore) {
          const ytSummary = await deps.youtubeConnectionStore.getYouTubeConnectionSummary(
            req.authUser!.uid
          );
          connections = connections.map((c) =>
            c.platform === 'youtube' ? ytSummary : c
          );
        }
        if (deps.facebookConnectionStore) {
          const fbSummary = await deps.facebookConnectionStore.getFacebookConnectionSummary(
            req.authUser!.uid
          );
          connections = connections.map((c) =>
            c.platform === 'facebook' ? fbSummary : c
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
      const acceptHeader = (req.header('accept') ?? '').toLowerCase();
      const wantsJson =
        acceptHeader.includes('application/json') &&
        !acceptHeader.includes('text/html');

      const code = getCallbackParam(req, 'code');
      const state = getCallbackParam(req, 'state');
      const error = getCallbackParam(req, 'error');
      const errorReason = getCallbackParam(req, 'error_reason');
      const errorDescription = getCallbackParam(req, 'error_description');
      const errorCode = getCallbackParam(req, 'error_code');
      const errorMessage = getCallbackParam(req, 'error_message');
      const hashChecked = getQueryStringParam(req.query._ig_hash_checked);

      const hasAnyOAuthParam = Boolean(
        code !== undefined ||
          state !== undefined ||
          error !== undefined ||
          errorReason !== undefined ||
          errorDescription !== undefined ||
          errorCode !== undefined ||
          errorMessage !== undefined ||
          hashChecked !== undefined
      );

      // Mobile / WebView / Meta edge redirects can sometimes deliver #code=...&state=... in URL fragment,
      // which never hits the server unless a lightweight HTML bridge lifts it into query parameters.
      if (req.method === 'GET' && !wantsJson && !hasAnyOAuthParam) {
        sendInstagramFragmentRecoveryHtml(res);
        return;
      }

      const host = req.get('host');
      const fallbackRequestOrigin = host ? `${req.protocol}://${host}` : undefined;

      const result = await handleInstagramOAuthCallback(
        {
          code,
          state,
          error,
          errorReason,
          errorDescription,
          errorCode,
          errorMessage,
          deliveryMethod:
            req.method === 'POST'
              ? 'post'
              : hashChecked === '1'
                ? 'fragment'
                : 'query',
          fallbackRequestOrigin,
        },
        {
          stateStore: deps.stateStore,
          connectionStore: deps.connectionStore,
          fetchFn: deps.fetchFn,
        }
      );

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

  const urlencodedForm = express.urlencoded({extended: false});
  router.get('/instagram/oauth/callback', callbackHandler);
  router.get('/instagram/oauth/callback/', callbackHandler);
  router.post('/instagram/oauth/callback', urlencodedForm, callbackHandler);
  router.post('/instagram/oauth/callback/', urlencodedForm, callbackHandler);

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

  router.post(
    '/youtube/oauth/start',
    authMiddleware,
    validateRequest({body: oauthStartBodySchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {origin?: string};
        const host = req.get('host');
        const fallbackRequestOrigin = host ? `${req.protocol}://${host}` : undefined;

        const started = await startYouTubeOAuthFlow(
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

  const youtubeCallbackHandler = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const result = await handleYouTubeOAuthCallback(
        {
          code: getQueryStringParam(req.query.code),
          state: getQueryStringParam(req.query.state),
          error: getQueryStringParam(req.query.error),
          errorDescription: getQueryStringParam(req.query.error_description),
        },
        {
          stateStore: deps.stateStore,
          connectionStore: deps.youtubeConnectionStore,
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
        redirectTarget.searchParams.set('youtube_oauth', 'connected');
        redirectTarget.searchParams.set('yt_handle', result.connection.accountName);
      } else {
        redirectTarget.searchParams.set('youtube_oauth', 'error');
        redirectTarget.searchParams.set('oauth_error_code', result.errorCode);
        redirectTarget.searchParams.set('oauth_error', result.userMessage);
      }

      res.redirect(302, redirectTarget.toString());
    } catch (error) {
      next(error);
    }
  };

  router.get('/youtube/oauth/callback', youtubeCallbackHandler);
  router.get('/youtube/oauth/callback/', youtubeCallbackHandler);

  const youtubeDisconnectHandler = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const outcome = await disconnectYouTubeAccount(req.authUser!.uid, {
        connectionStore: deps.youtubeConnectionStore,
        fetchFn: deps.fetchFn,
      });
      sendSuccess(req, res, outcome);
    } catch (error) {
      next(error);
    }
  };

  router.post('/youtube/disconnect', authMiddleware, youtubeDisconnectHandler);
  router.delete('/youtube/connection', authMiddleware, youtubeDisconnectHandler);

  router.post(
    '/facebook/oauth/start',
    authMiddleware,
    validateRequest({body: facebookOAuthStartBodySchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          origin?: string;
          scopeMode?: FacebookOAuthScopeMode;
        };
        const host = req.get('host');
        const fallbackRequestOrigin = host ? `${req.protocol}://${host}` : undefined;

        const started = await startFacebookOAuthFlow(
          {
            userId: req.authUser!.uid,
            requestedFrontendOrigin: body.origin ?? req.header('origin'),
            fallbackRequestOrigin,
            scopeMode: body.scopeMode,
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
          usingConfigId: started.usingConfigId,
          effectiveMode: started.effectiveMode,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  const facebookCallbackHandler = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const result = await handleFacebookOAuthCallback(
        {
          code: getQueryStringParam(req.query.code),
          state: getQueryStringParam(req.query.state),
          error: getQueryStringParam(req.query.error),
          errorReason: getQueryStringParam(req.query.error_reason),
          errorDescription: getQueryStringParam(req.query.error_description),
          errorCode: getQueryStringParam(req.query.error_code),
          errorMessage: getQueryStringParam(req.query.error_message),
        },
        {
          stateStore: deps.stateStore,
          connectionStore: deps.facebookConnectionStore,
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
        redirectTarget.searchParams.set('facebook_oauth', 'connected');
        redirectTarget.searchParams.set('fb_page', result.connection.accountName);
        redirectTarget.searchParams.set(
          'fb_pages',
          String(result.connection.pages.length)
        );
      } else {
        redirectTarget.searchParams.set('facebook_oauth', 'error');
        redirectTarget.searchParams.set('oauth_error_code', result.errorCode);
        redirectTarget.searchParams.set('oauth_error', result.userMessage);
      }

      res.redirect(302, redirectTarget.toString());
    } catch (error) {
      next(error);
    }
  };

  router.get('/facebook/oauth/callback', facebookCallbackHandler);
  router.get('/facebook/oauth/callback/', facebookCallbackHandler);

  router.get(
    '/facebook/pages',
    authMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await listUserFacebookPages(req.authUser!.uid, {
          connectionStore: deps.facebookConnectionStore,
        });
        sendSuccess(req, res, result);
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/facebook/pages/select',
    authMiddleware,
    validateRequest({body: facebookSelectPageBodySchema}),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = req.body as z.infer<typeof facebookSelectPageBodySchema>;
        const result = await selectFacebookPage(req.authUser!.uid, body.pageId, {
          connectionStore: deps.facebookConnectionStore,
          fetchFn: deps.fetchFn,
        });
        sendSuccess(req, res, result);
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/facebook/permissions/refresh',
    authMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await verifyAndRefreshFacebookPermissions(req.authUser!.uid, {
          connectionStore: deps.facebookConnectionStore,
          fetchFn: deps.fetchFn,
        });
        sendSuccess(req, res, result);
      } catch (error) {
        next(error);
      }
    }
  );

  const facebookDisconnectHandler = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const outcome = await disconnectFacebookAccount(req.authUser!.uid, {
        connectionStore: deps.facebookConnectionStore,
        fetchFn: deps.fetchFn,
      });
      sendSuccess(req, res, outcome);
    } catch (error) {
      next(error);
    }
  };

  router.post('/facebook/disconnect', authMiddleware, facebookDisconnectHandler);
  router.delete('/facebook/connection', authMiddleware, facebookDisconnectHandler);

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
