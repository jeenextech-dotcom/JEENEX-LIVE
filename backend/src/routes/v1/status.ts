import {Router, type Request, type Response} from 'express';
import {getEnv} from '../../config/env.js';
import {getFirebaseAdminStatus} from '../../config/firebaseAdmin.js';
import {isTokenEncryptionConfigured} from '../../security/tokenEncryption.js';
import {detectFfmpegRelayCapabilities} from '../../services/live/ffmpegRelayService.js';
import {
  isFacebookOAuthConfigured,
  resolveRequestedFacebookScopes,
} from '../../services/platforms/facebookOAuthService.js';
import {isInstagramOAuthConfigured} from '../../services/platforms/instagramOAuthService.js';
import {isYouTubeOAuthConfigured} from '../../services/platforms/youtubeOAuthService.js';
import {sendSuccess} from '../../utils/response.js';

const statusRouter = Router();

statusRouter.get('/status', async (req: Request, res: Response) => {
  const env = getEnv();
  const firebase = getFirebaseAdminStatus();
  const relayCaps = await detectFfmpegRelayCapabilities();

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
      youtubeOAuthEnabled: isYouTubeOAuthConfigured(),
      facebookOAuthEnabled: isFacebookOAuthConfigured(),
      facebookLoginConfigIdEnabled: Boolean(env.FACEBOOK_LOGIN_CONFIG_ID),
      effectiveFacebookScopes: resolveRequestedFacebookScopes(),
      deviceBrowserStorageSupported: true,
      instagramRequiresHttpsUrl: true,
      liveRelayConfigured: relayCaps.available,
      liveRelayRtmpsSupported: relayCaps.rtmpsSupported,
      liveRelayReason: relayCaps.reason,
    },
  });
});

export {statusRouter};
