import cors from 'cors';
import express, {type Express, type Router} from 'express';
import helmet from 'helmet';
import {getEnv} from './config/env.js';
import {errorHandler, notFoundHandler} from './middleware/errorHandler.js';
import {requestContextMiddleware} from './middleware/requestContext.js';
import {requestLoggerMiddleware} from './middleware/requestLogger.js';
import {v1Router} from './routes/v1/index.js';
import {CorsForbiddenError} from './utils/errors.js';

export function createApp(extraV1Router?: Router): Express {
  const env = getEnv();
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(helmet());
  app.use(requestContextMiddleware);
  app.use(requestLoggerMiddleware);

  const allowedOrigins = new Set(env.FRONTEND_ORIGINS);
  app.use(
    cors({
      origin: (
        origin: string | undefined,
        callback: (err: Error | null, allow?: boolean) => void
      ) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        try {
          const normalized = new URL(origin).origin;
          if (allowedOrigins.has(normalized)) {
            callback(null, true);
            return;
          }
        } catch {
          // Fall through to CORS rejection
        }
        callback(new CorsForbiddenError(origin));
      },
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Request-Id',
        'X-Scheduler-Secret',
        'X-File-Name',
      ],
      credentials: true,
      maxAge: 600,
    })
  );

  app.use(express.json({limit: '100kb'}));

  app.use('/api/v1', v1Router);
  if (extraV1Router) {
    app.use('/api/v1', extraV1Router);
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
