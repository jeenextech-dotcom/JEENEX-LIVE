import type {NextFunction, Request, Response} from 'express';
import {ZodError} from 'zod';
import {AppError, NotFoundError} from '../utils/errors.js';
import {logger} from '../utils/logger.js';
import {sendError} from '../utils/response.js';

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new NotFoundError(`Route ${req.method} ${req.path} does not exist`));
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logger.error('Application error', {
        requestId: req.requestId,
        code: err.code,
        message: err.message,
      });
    }
    sendError(
      req,
      res,
      err.statusCode,
      err.code,
      err.expose ? err.message : 'An unexpected internal error occurred',
      err.expose ? err.details : undefined
    );
    return;
  }

  if (err instanceof ZodError) {
    sendError(
      req,
      res,
      400,
      'VALIDATION_ERROR',
      'Request validation failed',
      err.issues.map((issue) => ({
        path: issue.path.join('.') || 'root',
        message: issue.message,
      }))
    );
    return;
  }

  if (err instanceof SyntaxError && 'body' in err) {
    sendError(req, res, 400, 'INVALID_JSON', 'Malformed JSON request payload');
    return;
  }

  logger.error('Unhandled error', {
    requestId: req.requestId,
    error: err instanceof Error ? err.message : 'Unknown error',
  });

  sendError(req, res, 500, 'INTERNAL_SERVER_ERROR', 'An unexpected internal error occurred');
}
