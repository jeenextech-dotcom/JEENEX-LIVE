import type {NextFunction, Request, Response} from 'express';
import {getFirebaseAdminAuth} from '../config/firebaseAdmin.js';
import {AppError} from '../utils/errors.js';

export interface AuthenticatedFirebaseUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedFirebaseUser;
    }
  }
}

export type FirebaseTokenVerifier = (
  idToken: string
) => Promise<AuthenticatedFirebaseUser>;

async function defaultVerifyIdToken(
  idToken: string
): Promise<AuthenticatedFirebaseUser> {
  const auth = getFirebaseAdminAuth();
  const decoded = await auth.verifyIdToken(idToken);
  return {
    uid: decoded.uid,
    email: typeof decoded.email === 'string' ? decoded.email : null,
    emailVerified: Boolean(decoded.email_verified),
    name: typeof decoded.name === 'string' ? decoded.name : null,
    picture: typeof decoded.picture === 'string' ? decoded.picture : null,
  };
}

function mapTokenVerificationError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }

  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as {code?: unknown}).code ?? '')
      : '';

  if (code === 'auth/id-token-expired') {
    return new AppError('Firebase ID token has expired.', {
      statusCode: 401,
      code: 'TOKEN_EXPIRED',
      expose: true,
    });
  }

  if (code === 'auth/id-token-revoked') {
    return new AppError('Firebase ID token has been revoked.', {
      statusCode: 401,
      code: 'TOKEN_REVOKED',
      expose: true,
    });
  }

  return new AppError('Invalid or malformed Firebase ID token.', {
    statusCode: 401,
    code: 'INVALID_TOKEN',
    expose: true,
  });
}

export function createFirebaseAuthMiddleware(
  verifyToken: FirebaseTokenVerifier = defaultVerifyIdToken
) {
  return async (
    req: Request,
    _res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const authHeader = req.header('authorization');
      if (!authHeader) {
        throw new AppError('Missing Authorization header.', {
          statusCode: 401,
          code: 'AUTH_TOKEN_MISSING',
          expose: true,
        });
      }

      const [scheme, token] = authHeader.split(/\s+/, 2);
      if (!scheme || scheme.toLowerCase() !== 'bearer' || !token?.trim()) {
        throw new AppError('Authorization header must use Bearer <token>.', {
          statusCode: 401,
          code: 'INVALID_AUTH_HEADER',
          expose: true,
        });
      }

      const verifiedUser = await verifyToken(token.trim());
      if (!verifiedUser.uid) {
        throw new AppError('Verified token is missing a Firebase UID.', {
          statusCode: 401,
          code: 'INVALID_TOKEN',
          expose: true,
        });
      }

      req.authUser = verifiedUser;
      next();
    } catch (error) {
      next(mapTokenVerificationError(error));
    }
  };
}

export const requireFirebaseAuth = createFirebaseAuthMiddleware();
