import {Router, type Request, type Response} from 'express';
import {getEnv} from '../../config/env.js';
import {getFirebaseAdminStatus} from '../../config/firebaseAdmin.js';
import {isTokenEncryptionConfigured} from '../../security/tokenEncryption.js';
import {detectFfmpegRelayCapabilities} from '../../services/live/ffmpegRelayService.js';
import {getPersistentStorageDiagnostics} from '../../services/media/persistentMediaStorage.js';
import {
  getFacebookLoginConfigState,
  isFacebookOAuthConfigured,
  resolveFacebookRedirectUri,
  resolveRequestedFacebookScopes,
} from '../../services/platforms/facebookOAuthService.js';
import {
  isInstagramOAuthConfigured,
  resolveInstagramRedirectUri,
} from '../../services/platforms/instagramOAuthService.js';
import {
  isYouTubeOAuthConfigured,
  resolveYouTubeRedirectUri,
} from '../../services/platforms/youtubeOAuthService.js';
import {sendSuccess} from '../../utils/response.js';

const statusRouter = Router();

function resolveSafeRedirectPreview(resolver: () => string): string | null {
  try {
    return resolver();
  } catch {
    return null;
  }
}

statusRouter.get('/status', async (req: Request, res: Response) => {
  const env = getEnv();
  const firebase = getFirebaseAdminStatus();
  const relayCaps = await detectFfmpegRelayCapabilities();
  const storageDiagnostics = getPersistentStorageDiagnostics();
  const fbConfigState = getFacebookLoginConfigState();
  const facebookCustomScopesConfigured = Boolean(env.FACEBOOK_OAUTH_SCOPES?.length);
  const facebookAuthMode = fbConfigState.usableConfigId
    ? 'business_config'
    : facebookCustomScopesConfigured
      ? 'custom_scopes'
      : 'scope_fallback';
  const persistenceMode = firebase.firestoreReady
    ? 'firestore'
    : env.NODE_ENV === 'production'
      ? 'unconfigured_in_production'
      : 'in_memory_dev';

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
      persistenceMode,
      tokenEncryptionConfigured: isTokenEncryptionConfigured(env.TOKEN_ENCRYPTION_KEY),
      metaAppConfigured: Boolean(env.META_APP_ID && env.META_APP_SECRET),
      metaGraphVersion: 'v25.0',
      metaLoginConfigIdEnabled: Boolean(env.META_LOGIN_CONFIG_ID),
      oauthEnabled: isInstagramOAuthConfigured(),
      instagramOAuthEnabled: isInstagramOAuthConfigured(),
      instagramRedirectUri: resolveSafeRedirectPreview(() => resolveInstagramRedirectUri()),
      youtubeOAuthEnabled: isYouTubeOAuthConfigured(),
      youtubeRedirectUri: resolveSafeRedirectPreview(() => resolveYouTubeRedirectUri()),
      facebookOAuthEnabled: isFacebookOAuthConfigured(),
      facebookRedirectUri: resolveSafeRedirectPreview(() => resolveFacebookRedirectUri()),
      facebookLoginConfigIdEnabled: Boolean(fbConfigState.usableConfigId),
      facebookConfigIdConflict: fbConfigState.conflictWithMetaLoginConfigId,
      facebookCustomScopesConfigured,
      facebookAuthMode,
      effectiveFacebookScopes: resolveRequestedFacebookScopes(),
      deviceBrowserStorageSupported: true,
      instagramRequiresHttpsUrl: false,
      instagramAutomaticMediaDelivery: true,
      liveRelayConfigured: relayCaps.available,
      liveRelayRtmpsSupported: relayCaps.rtmpsSupported,
      liveRelayReason: relayCaps.reason,
      persistentStorageConfigured: storageDiagnostics.persistentStorageConfigured,
      r2Configured: storageDiagnostics.r2Configured,
      mediaStorageBackend: storageDiagnostics.activeBackend,
    },
  });
});

export {statusRouter};
