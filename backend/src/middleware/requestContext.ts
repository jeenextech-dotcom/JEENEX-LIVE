import crypto from 'node:crypto';
import type {NextFunction, Request, Response} from 'express';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

export function requestContextMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const incomingId = req.header('x-request-id')?.trim();
  const requestId =
    incomingId && /^[a-zA-Z0-9_-]{1,64}$/.test(incomingId)
      ? incomingId
      : crypto.randomUUID();

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}
