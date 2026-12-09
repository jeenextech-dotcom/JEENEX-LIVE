import type {NextFunction, Request, Response} from 'express';
import {logger} from '../utils/logger.js';

export function requestLoggerMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const startedAt = performance.now();

  res.on('finish', () => {
    const durationMs = Math.round((performance.now() - startedAt) * 100) / 100;
    const statusCode = res.statusCode;

    const meta = {
      requestId: req.requestId ?? 'unknown',
      method: req.method,
      path: req.path,
      statusCode,
      durationMs,
      ip: req.ip,
      userAgent: req.header('user-agent') ?? null,
    };

    if (statusCode >= 500) {
      logger.error('HTTP request failed', meta);
    } else if (statusCode >= 400) {
      logger.warn('HTTP request rejected', meta);
    } else {
      logger.info('HTTP request completed', meta);
    }
  });

  next();
}
