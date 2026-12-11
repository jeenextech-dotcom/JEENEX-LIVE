import {Router, type Request, type Response} from 'express';
import {getEnv} from '../../config/env.js';
import {getFirebaseAdminStatus} from '../../config/firebaseAdmin.js';
import {isTokenEncryptionConfigured} from '../../security/tokenEncryption.js';
import {isInstagramOAuthConfigured} from '../../services/platforms/instagramOAuthService.js';
import {sendSuccess} from '../../utils/response.js';

const statusRouter = Router();

statusRouter.get('/status', (req: Request, res: Response) => {
  const env = getEnv();
  const firebase = getFirebaseAdminStatus();

  sendSuccess(req, res, {
    service: 'jeenex-live-backend',
    brand: 'JEENEX.TECH',
    apiVersion: env.API_VERSION,
    environment: env.NODE_ENV,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    capabilities: {
      databaseConfigured: Boolean(env.DATABASE_URL),
      firebaseAuthConfigured: firebase.authReady,
      firestoreConfigured: firebase.firestoreReady,
      tokenEncryptionConfigured: isTokenEncryptionConfigured(env.TOKEN_ENCRYPTION_KEY),
      oauthEnabled: isInstagramOAuthConfigured(),
    },
  });
});

export {statusRouter};
