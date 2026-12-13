import crypto from 'node:crypto';
import {getEnv} from '../../config/env.js';
import {
  assertFirestoreReadyInProduction,
  getFirebaseAdminDb,
  getFirebaseAdminStatus,
} from '../../config/firebaseAdmin.js';
import {
  decryptToken,
  encryptToken,
  isTokenEncryptionConfigured,
} from '../../security/tokenEncryption.js';
import type {PlatformConnectionSummary} from '../../types/publishing.js';
import {AppError} from '../../utils/errors.js';
import {logger} from '../../utils/logger.js';
import {
  getDefaultOAuthStateStore,
  resolveSafeFrontendReturnOrigin,
  type OAuthStateStore,
} from './instagramOAuthService.js';

export const YOUTUBE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
] as const;

export const YOUTUBE_OAUTH_CALLBACK_PATH =
  '/api/v1/platforms/youtube/oauth/callback';

const GOOGLE_OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_OAUTH_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const YOUTUBE_CHANNELS_API_URL =
  'https://www.googleapis.com/youtube/v3/channels';

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const ACCESS_TOKEN_REFRESH_BUFFER_MS = 60 * 1000;

let ephemeralYtStateHmacSecret: Buffer | null = null;

function getYouTubeStateHmacSecret(): Buffer {
  const configured = getEnv().TOKEN_ENCRYPTION_KEY?.trim();
  if (configured) {
    return crypto
      .createHash('sha256')
      .update(`youtube:${configured}`, 'utf8')
      .digest();
  }
  if (!ephemeralYtStateHmacSecret) {
    ephemeralYtStateHmacSecret = crypto.randomBytes(32);
  }
  return ephemeralYtStateHmacSecret;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function computeYouTubeStateSignature(stateId: string, expiresAtMs: number): string {
  return crypto
    .createHmac('sha256', getYouTubeStateHmacSecret())
    .update(`${stateId}.${expiresAtMs}`, 'utf8')
    .digest('base64url');
}

export function verifySignedYouTubeStateFormat(rawState: string): {
  valid: boolean;
  stateId?: string;
  expiresAtMs?: number;
} {
  const parts = rawState.split('.');
  if (parts.length !== 3) {
    return {valid: false};
  }
  const [stateId, expiresStr, providedSig] = parts;
  if (!stateId || !expiresStr || !providedSig || !/^\d+$/.test(expiresStr)) {
    return {valid: false};
  }
  const expiresAtMs = Number(expiresStr);
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= 0) {
    return {valid: false};
  }
  const expectedSig = computeYouTubeStateSignature(stateId, expiresAtMs);
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  const providedBuf = Buffer.from(providedSig, 'utf8');
  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return {valid: false};
  }
  return {valid: true, stateId, expiresAtMs};
}

export function getYouTubeOAuthCredentials(): {
  clientId: string;
  clientSecret: string;
} | null {
  const env = getEnv();
  const clientId = env.YOUTUBE_CLIENT_ID?.trim();
  const clientSecret = env.YOUTUBE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return null;
  }
  return {clientId, clientSecret};
}

export function isYouTubeOAuthConfigured(): boolean {
  return Boolean(getYouTubeOAuthCredentials());
}

export function resolveYouTubeRedirectUri(fallbackRequestOrigin?: string): string {
  const env = getEnv();

  if (env.YOUTUBE_OAUTH_REDIRECT_URI) {
    const parsed = new URL(env.YOUTUBE_OAUTH_REDIRECT_URI);
    if (env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
      throw new AppError(
        'YOUTUBE_OAUTH_REDIRECT_URI must use HTTPS in production.',
        {
          statusCode: 500,
          code: 'OAUTH_REDIRECT_URI_INSECURE',
          expose: true,
        }
      );
    }
    return parsed.toString().replace(/\/+$/, '');
  }

  const configuredBase = env.BACKEND_URL ?? env.RENDER_EXTERNAL_URL;
  if (configuredBase) {
    const parsedBase = new URL(configuredBase);
    if (env.NODE_ENV === 'production' && parsedBase.protocol !== 'https:') {
      throw new AppError(
        'BACKEND_URL / RENDER_EXTERNAL_URL must use HTTPS in production.',
        {
          statusCode: 500,
          code: 'OAUTH_REDIRECT_URI_INSECURE',
          expose: true,
        }
      );
    }
    return `${parsedBase.origin}${YOUTUBE_OAUTH_CALLBACK_PATH}`;
  }

  if (fallbackRequestOrigin) {
    const parsedFallback = new URL(fallbackRequestOrigin);
    if (env.NODE_ENV === 'production' && parsedFallback.protocol !== 'https:') {
      throw new AppError(
        'Backend public HTTPS URL is required in production (set BACKEND_URL or YOUTUBE_OAUTH_REDIRECT_URI).',
        {
          statusCode: 500,
          code: 'OAUTH_REDIRECT_URI_NOT_CONFIGURED',
          expose: true,
        }
      );
    }
    return `${parsedFallback.origin}${YOUTUBE_OAUTH_CALLBACK_PATH}`;
  }

  if (env.NODE_ENV === 'production') {
    throw new AppError(
      'Backend public HTTPS URL is not configured (set BACKEND_URL or YOUTUBE_OAUTH_REDIRECT_URI).',
      {
        statusCode: 503,
        code: 'OAUTH_REDIRECT_URI_NOT_CONFIGURED',
        expose: true,
      }
    );
  }

  return `http://127.0.0.1:${env.PORT}${YOUTUBE_OAUTH_CALLBACK_PATH}`;
}

export interface YouTubeConnectionRecord {
  userId: string;
  platform: 'youtube';
  accountId: string;
  accountName: string;
  accountDisplayName: string | null;
  channelUrl: string;
  profilePictureUrl: string | null;
  subscriberCount: string | null;
  connectionStatus: 'connected' | 'disconnected' | 'expired';
  encryptedAccessToken: string | null;
  encryptedRefreshToken: string | null;
  tokenType: 'bearer';
  tokenExpiry: string | null;
  grantedScopes: string[];
  oauthProvider: 'google_youtube_oauth';
  connectedAt: string | null;
  disconnectedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface YouTubeConnectionStore {
  getYouTubeConnectionRecord(userId: string): Promise<YouTubeConnectionRecord | null>;
  upsertYouTubeConnection(record: YouTubeConnectionRecord): Promise<void>;
  updateYouTubeAccessToken(
    userId: string,
    patch: {
      encryptedAccessToken: string;
      tokenExpiry: string | null;
      connectionStatus: 'connected';
      updatedAt: string;
    }
  ): Promise<void>;
  markYouTubeConnectionExpired(userId: string, nowIso: string): Promise<void>;
  disconnectYouTubeConnection(userId: string, nowIso: string): Promise<{
    hadConnection: boolean;
    encryptedTokenToRevoke: string | null;
  }>;
  getYouTubeConnectionSummary(userId: string): Promise<PlatformConnectionSummary>;
}

export interface YouTubeConnectionSummaryInput {
  accountId?: string | null;
  accountName?: string | null;
  profilePictureUrl?: string | null;
  connectionStatus?: string;
  encryptedAccessToken?: string | null;
  encryptedRefreshToken?: string | null;
  tokenExpiry?: string | null;
  grantedScopes?: string[];
}

export function buildYouTubeConnectionSummary(
  data: Partial<YouTubeConnectionRecord> | YouTubeConnectionSummaryInput | undefined | null
): PlatformConnectionSummary {
  const configured = isYouTubeOAuthConfigured();
  const rawExpiry = typeof data?.tokenExpiry === 'string' ? data.tokenExpiry : null;
  const expiryMs = rawExpiry ? Date.parse(rawExpiry) : Number.NaN;
  const hasRefreshToken = Boolean(data?.encryptedRefreshToken);
  const accessTokenExpired = !Number.isNaN(expiryMs) && expiryMs <= Date.now();
  const isExpiredWithoutRefresh =
    data?.connectionStatus === 'expired' ||
    (accessTokenExpired && !hasRefreshToken);
  const isConnected = Boolean(
    data &&
      data.connectionStatus === 'connected' &&
      (data.encryptedAccessToken || hasRefreshToken) &&
      !isExpiredWithoutRefresh
  );

  const accountName =
    isConnected && typeof data?.accountName === 'string'
      ? data.accountName
      : null;
  const grantedScopes =
    isConnected && Array.isArray(data?.grantedScopes)
      ? data.grantedScopes.filter(
          (s): s is string => typeof s === 'string' && s.trim().length > 0
        )
      : [];

  return {
    platform: 'youtube',
    accountId:
      isConnected && typeof data?.accountId === 'string' ? data.accountId : null,
    accountName,
    profilePictureUrl:
      isConnected && typeof data?.profilePictureUrl === 'string'
        ? data.profilePictureUrl
        : null,
    connectionStatus: isConnected
      ? 'connected'
      : isExpiredWithoutRefresh
        ? 'expired'
        : configured
          ? 'disconnected'
          : 'integration_pending',
    apiConfigured: configured,
    requiredScopes: [...YOUTUBE_OAUTH_SCOPES],
    ...(grantedScopes.length > 0 ? {grantedScopes} : {}),
    note: isConnected
      ? `YouTube channel connected (${accountName ?? 'Channel'}).`
      : isExpiredWithoutRefresh
        ? 'YouTube OAuth session expired. Reconnect your Google / YouTube channel.'
        : configured
          ? 'YouTube Data API v3 is configured; authorize your YouTube channel via Google OAuth.'
          : 'Configure YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET on the backend to enable YouTube channel connection and video uploads.',
  };
}

export class InMemoryYouTubeConnectionStore implements YouTubeConnectionStore {
  public connections = new Map<string, YouTubeConnectionRecord>();
  public audits: Array<{
    userId: string;
    action: string;
    metadata: Record<string, unknown>;
  }> = [];

  async getYouTubeConnectionRecord(
    userId: string
  ): Promise<YouTubeConnectionRecord | null> {
    const rec = this.connections.get(`${userId}_youtube`);
    return rec ? {...rec} : null;
  }

  async upsertYouTubeConnection(record: YouTubeConnectionRecord): Promise<void> {
    const docId = `${record.userId}_youtube`;
    const existing = this.connections.get(docId);
    const createdAt = existing?.createdAt ?? record.createdAt;
    const encryptedRefreshToken =
      record.encryptedRefreshToken ?? existing?.encryptedRefreshToken ?? null;

    this.connections.set(docId, {
      ...record,
      encryptedRefreshToken,
      createdAt,
      disconnectedAt: null,
    });
    this.audits.push({
      userId: record.userId,
      action: 'YOUTUBE_OAUTH_CONNECTED',
      metadata: {
        accountId: record.accountId,
        accountName: record.accountName,
        hasRefreshToken: Boolean(encryptedRefreshToken),
        grantedScopes: record.grantedScopes,
      },
    });
  }

  async updateYouTubeAccessToken(
    userId: string,
    patch: {
      encryptedAccessToken: string;
      tokenExpiry: string | null;
      connectionStatus: 'connected';
      updatedAt: string;
    }
  ): Promise<void> {
    const docId = `${userId}_youtube`;
    const existing = this.connections.get(docId);
    if (!existing) return;
    this.connections.set(docId, {
      ...existing,
      ...patch,
    });
  }

  async markYouTubeConnectionExpired(userId: string, nowIso: string): Promise<void> {
    const docId = `${userId}_youtube`;
    const existing = this.connections.get(docId);
    if (!existing) return;
    this.connections.set(docId, {
      ...existing,
      connectionStatus: 'expired',
      updatedAt: nowIso,
    });
  }

  async disconnectYouTubeConnection(
    userId: string,
    nowIso: string
  ): Promise<{hadConnection: boolean; encryptedTokenToRevoke: string | null}> {
    const docId = `${userId}_youtube`;
    const existing = this.connections.get(docId);
    const hadConnection = Boolean(existing && existing.connectionStatus === 'connected');
    const encryptedTokenToRevoke =
      existing?.encryptedRefreshToken ?? existing?.encryptedAccessToken ?? null;

    this.connections.set(docId, {
      userId,
      platform: 'youtube',
      accountId: '',
      accountName: '',
      accountDisplayName: null,
      channelUrl: '',
      profilePictureUrl: null,
      subscriberCount: null,
      connectionStatus: 'disconnected',
      encryptedAccessToken: null,
      encryptedRefreshToken: null,
      tokenType: 'bearer',
      tokenExpiry: null,
      grantedScopes: [],
      oauthProvider: 'google_youtube_oauth',
      connectedAt: null,
      disconnectedAt: nowIso,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    });
    this.audits.push({
      userId,
      action: 'YOUTUBE_OAUTH_DISCONNECTED',
      metadata: {hadConnection},
    });
    return {hadConnection, encryptedTokenToRevoke};
  }

  async getYouTubeConnectionSummary(
    userId: string
  ): Promise<PlatformConnectionSummary> {
    const rec = this.connections.get(`${userId}_youtube`);
    return buildYouTubeConnectionSummary(rec);
  }
}

export class FirestoreYouTubeConnectionStore implements YouTubeConnectionStore {
  async getYouTubeConnectionRecord(
    userId: string
  ): Promise<YouTubeConnectionRecord | null> {
    const db = getFirebaseAdminDb();
    const doc = await db
      .collection('platform_connections')
      .doc(`${userId}_youtube`)
      .get();
    if (doc.exists) {
      return (doc.data() as YouTubeConnectionRecord) ?? null;
    }
    try {
      const querySnap = await db
        .collection('platform_connections')
        .where('userId', '==', userId)
        .where('platform', '==', 'youtube')
        .limit(1)
        .get();
      const first = querySnap.docs[0];
      return first ? (first.data() as YouTubeConnectionRecord) : null;
    } catch (legacyErr) {
      logger.warn('Legacy YouTube connection query failed; deterministic doc was absent', {
        userId,
        message: legacyErr instanceof Error ? legacyErr.message : 'Unknown Firestore error',
      });
      return null;
    }
  }

  async upsertYouTubeConnection(record: YouTubeConnectionRecord): Promise<void> {
    const db = getFirebaseAdminDb();
    const docRef = db.collection('platform_connections').doc(`${record.userId}_youtube`);
    const existingSnap = await docRef.get();
    const existingData = existingSnap.exists
      ? (existingSnap.data() as Partial<YouTubeConnectionRecord> | undefined)
      : undefined;
    const createdAt =
      typeof existingData?.createdAt === 'string'
        ? existingData.createdAt
        : record.createdAt;
    const encryptedRefreshToken =
      record.encryptedRefreshToken ?? existingData?.encryptedRefreshToken ?? null;

    await docRef.set(
      {
        ...record,
        encryptedRefreshToken,
        createdAt,
        disconnectedAt: null,
      },
      {merge: true}
    );

    try {
      await db.collection('audit_logs').add({
        userId: record.userId,
        action: 'YOUTUBE_OAUTH_CONNECTED',
        timestamp: record.updatedAt,
        metadata: {
          accountId: record.accountId,
          accountName: record.accountName,
          hasRefreshToken: Boolean(encryptedRefreshToken),
          grantedScopes: record.grantedScopes,
        },
      });
    } catch (auditErr) {
      logger.warn('Failed to write YOUTUBE_OAUTH_CONNECTED audit log (non-fatal)', {
        userId: record.userId,
        message: auditErr instanceof Error ? auditErr.message : 'Unknown Firestore error',
      });
    }
  }

  async updateYouTubeAccessToken(
    userId: string,
    patch: {
      encryptedAccessToken: string;
      tokenExpiry: string | null;
      connectionStatus: 'connected';
      updatedAt: string;
    }
  ): Promise<void> {
    const db = getFirebaseAdminDb();
    await db
      .collection('platform_connections')
      .doc(`${userId}_youtube`)
      .set(patch, {merge: true});
  }

  async markYouTubeConnectionExpired(userId: string, nowIso: string): Promise<void> {
    const db = getFirebaseAdminDb();
    await db
      .collection('platform_connections')
      .doc(`${userId}_youtube`)
      .set(
        {
          connectionStatus: 'expired',
          updatedAt: nowIso,
        },
        {merge: true}
      );
  }

  async disconnectYouTubeConnection(
    userId: string,
    nowIso: string
  ): Promise<{hadConnection: boolean; encryptedTokenToRevoke: string | null}> {
    const db = getFirebaseAdminDb();
    const deterministicRef = db
      .collection('platform_connections')
      .doc(`${userId}_youtube`);
    const existingSnap = await deterministicRef.get();
    const existingData = existingSnap.exists
      ? (existingSnap.data() as Partial<YouTubeConnectionRecord> | undefined)
      : undefined;
    const hadConnection = Boolean(
      existingData && existingData.connectionStatus === 'connected'
    );
    const encryptedTokenToRevoke =
      existingData?.encryptedRefreshToken ?? existingData?.encryptedAccessToken ?? null;

    await deterministicRef.set(
      {
        userId,
        platform: 'youtube',
        accountId: null,
        accountName: null,
        accountDisplayName: null,
        channelUrl: null,
        profilePictureUrl: null,
        subscriberCount: null,
        connectionStatus: 'disconnected',
        encryptedAccessToken: null,
        encryptedRefreshToken: null,
        tokenExpiry: null,
        grantedScopes: [],
        disconnectedAt: nowIso,
        createdAt:
          typeof existingData?.createdAt === 'string'
            ? existingData.createdAt
            : nowIso,
        updatedAt: nowIso,
      },
      {merge: true}
    );

    try {
      await db.collection('audit_logs').add({
        userId,
        action: 'YOUTUBE_OAUTH_DISCONNECTED',
        timestamp: nowIso,
        metadata: {hadConnection},
      });
    } catch (auditErr) {
      logger.warn('Failed to write YOUTUBE_OAUTH_DISCONNECTED audit log (non-fatal)', {
        userId,
        message: auditErr instanceof Error ? auditErr.message : 'Unknown Firestore error',
      });
    }

    return {hadConnection, encryptedTokenToRevoke};
  }

  async getYouTubeConnectionSummary(
    userId: string
  ): Promise<PlatformConnectionSummary> {
    const rec = await this.getYouTubeConnectionRecord(userId);
    return buildYouTubeConnectionSummary(rec);
  }
}

const fallbackInMemoryYouTubeStore = new InMemoryYouTubeConnectionStore();

export function getDefaultYouTubeConnectionStore(): YouTubeConnectionStore {
  if (getFirebaseAdminStatus().firestoreReady) {
    return new FirestoreYouTubeConnectionStore();
  }
  assertFirestoreReadyInProduction();
  return fallbackInMemoryYouTubeStore;
}

export interface StartYouTubeOAuthInput {
  userId: string;
  requestedFrontendOrigin?: string | null;
  fallbackRequestOrigin?: string;
}

export interface StartYouTubeOAuthOptions {
  stateStore?: OAuthStateStore;
  nowMs?: number;
}

export interface StartYouTubeOAuthResult {
  authorizeUrl: string;
  redirectUri: string;
  expiresAt: string;
  scopes: string[];
  state: string;
}

export async function startYouTubeOAuthFlow(
  input: StartYouTubeOAuthInput,
  options: StartYouTubeOAuthOptions = {}
): Promise<StartYouTubeOAuthResult> {
  const creds = getYouTubeOAuthCredentials();
  if (!creds) {
    throw new AppError(
      'YouTube OAuth credentials (YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET) are not configured on the backend.',
      {
        statusCode: 503,
        code: 'YOUTUBE_OAUTH_NOT_CONFIGURED',
        expose: true,
      }
    );
  }

  if (!isTokenEncryptionConfigured()) {
    throw new AppError(
      'TOKEN_ENCRYPTION_KEY is not configured on the backend, so YouTube OAuth tokens cannot be encrypted safely.',
      {
        statusCode: 503,
        code: 'TOKEN_ENCRYPTION_NOT_CONFIGURED',
        expose: true,
      }
    );
  }

  const nowMs = options.nowMs ?? Date.now();
  const expiresAtMs = nowMs + OAUTH_STATE_TTL_MS;
  const expiresAtIso = new Date(expiresAtMs).toISOString();
  const redirectUri = resolveYouTubeRedirectUri(input.fallbackRequestOrigin);
  const frontendOrigin = resolveSafeFrontendReturnOrigin(input.requestedFrontendOrigin);

  const stateId = crypto.randomBytes(24).toString('base64url');
  const signature = computeYouTubeStateSignature(stateId, expiresAtMs);
  const state = `${stateId}.${expiresAtMs}.${signature}`;
  const stateHash = sha256Hex(state);

  const stateStore = options.stateStore ?? getDefaultOAuthStateStore();
  await stateStore.saveState({
    stateHash,
    userId: input.userId,
    redirectUri,
    frontendOrigin,
    nonceHash: null,
    expiresAtMs,
    createdAt: new Date(nowMs).toISOString(),
  });

  logger.info('YouTube OAuth start issued', {
    userId: input.userId,
    redirectUri,
    frontendOrigin,
  });

  const authorizeUrl = new URL(GOOGLE_OAUTH_AUTH_URL);
  authorizeUrl.searchParams.set('client_id', creds.clientId);
  authorizeUrl.searchParams.set('redirect_uri', redirectUri);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('scope', YOUTUBE_OAUTH_SCOPES.join(' '));
  authorizeUrl.searchParams.set('access_type', 'offline');
  authorizeUrl.searchParams.set('prompt', 'consent');
  authorizeUrl.searchParams.set('include_granted_scopes', 'true');
  authorizeUrl.searchParams.set('state', state);

  return {
    authorizeUrl: authorizeUrl.toString(),
    redirectUri,
    expiresAt: expiresAtIso,
    scopes: [...YOUTUBE_OAUTH_SCOPES],
    state,
  };
}

export interface HandleYouTubeCallbackInput {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}

export interface HandleYouTubeCallbackOptions {
  stateStore?: OAuthStateStore;
  connectionStore?: YouTubeConnectionStore;
  fetchFn?: typeof fetch;
  nowMs?: number;
  timeoutMs?: number;
}

export type HandleYouTubeCallbackResult =
  | {
      ok: true;
      httpStatus: 200;
      frontendOrigin: string;
      connection: {
        platform: 'youtube';
        accountId: string;
        accountName: string;
        accountDisplayName: string | null;
        channelUrl: string;
        grantedScopes: string[];
        tokenExpiry: string | null;
        hasRefreshToken: boolean;
      };
    }
  | {
      ok: false;
      httpStatus: 400 | 401 | 502 | 503;
      errorCode: string;
      userMessage: string;
      frontendOrigin: string;
    };

function sanitizeGoogleErrorReason(raw: string | undefined): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return 'YouTube Google OAuth authorization was cancelled or rejected.';
  }
  return cleaned.slice(0, 180);
}

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

interface YouTubeChannelsListResponse {
  items?: Array<{
    id?: string;
    snippet?: {
      title?: string;
      customUrl?: string;
      thumbnails?: {
        default?: {url?: string};
        medium?: {url?: string};
      };
    };
    statistics?: {
      subscriberCount?: string;
    };
  }>;
  error?: {
    code?: number;
    message?: string;
  };
}

export async function handleYouTubeOAuthCallback(
  input: HandleYouTubeCallbackInput,
  options: HandleYouTubeCallbackOptions = {}
): Promise<HandleYouTubeCallbackResult> {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const defaultFrontendOrigin = resolveSafeFrontendReturnOrigin();

  const rawState = input.state?.trim() ?? '';
  logger.info('YouTube OAuth callback received', {
    hasCode: Boolean(input.code?.trim()),
    hasState: Boolean(rawState),
    hasProviderError: Boolean(input.error?.trim()),
  });

  let stateStore: OAuthStateStore;
  let connectionStore: YouTubeConnectionStore;
  try {
    stateStore = options.stateStore ?? getDefaultOAuthStateStore();
    connectionStore =
      options.connectionStore ?? getDefaultYouTubeConnectionStore();
  } catch (storeInitError) {
    const appErr = storeInitError instanceof AppError ? storeInitError : null;
    logger.error('YouTube OAuth callback storage initialization failed', {
      code: appErr?.code ?? 'OAUTH_PERSISTENCE_FAILED',
      message:
        storeInitError instanceof Error ? storeInitError.message : 'Unknown error',
    });
    return {
      ok: false,
      httpStatus: 503,
      errorCode: appErr?.code ?? 'OAUTH_PERSISTENCE_FAILED',
      userMessage:
        appErr?.message ??
        'Backend storage for YouTube OAuth is unavailable. Verify Firebase Admin Firestore credentials.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  if (input.error?.trim()) {
    let returnOrigin = defaultFrontendOrigin;
    if (rawState && verifySignedYouTubeStateFormat(rawState).valid) {
      try {
        const consumed = await stateStore.consumeState(sha256Hex(rawState), nowMs);
        if (consumed.status === 'valid') {
          returnOrigin = resolveSafeFrontendReturnOrigin(consumed.record.frontendOrigin);
        }
      } catch {
        // Keep default return origin
      }
    }
    const rawErr = input.error.trim().toLowerCase();
    const errorCode =
      rawErr === 'access_denied' ? 'OAUTH_ACCESS_DENIED' : 'OAUTH_AUTHORIZATION_ERROR';
    logger.warn('YouTube OAuth callback returned provider error', {
      errorCode,
      reason: rawErr,
    });
    return {
      ok: false,
      httpStatus: 400,
      errorCode,
      userMessage: sanitizeGoogleErrorReason(input.errorDescription ?? input.error),
      frontendOrigin: returnOrigin,
    };
  }

  if (!rawState) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'OAUTH_STATE_MISSING',
      userMessage:
        'Missing OAuth state parameter. Restart YouTube connection from JEENEX LIVE.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  const verifiedSig = verifySignedYouTubeStateFormat(rawState);
  if (!verifiedSig.valid || !verifiedSig.expiresAtMs) {
    logger.warn('YouTube OAuth callback failed HMAC state signature verification');
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'INVALID_OAUTH_STATE',
      userMessage:
        'Invalid or tampered YouTube OAuth state. Please try connecting again.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  let consumed;
  try {
    consumed = await stateStore.consumeState(sha256Hex(rawState), nowMs);
  } catch (stateErr) {
    const appErr = stateErr instanceof AppError ? stateErr : null;
    logger.error('YouTube OAuth state verification threw error', {
      code: appErr?.code ?? 'OAUTH_STATE_STORE_ERROR',
      message: stateErr instanceof Error ? stateErr.message : 'Unknown error',
    });
    return {
      ok: false,
      httpStatus: 503,
      errorCode: appErr?.code ?? 'OAUTH_STATE_STORE_ERROR',
      userMessage:
        appErr?.message ??
        'Unable to verify YouTube OAuth session state in Firestore. Please try connecting again.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  if (consumed.status !== 'valid') {
    logger.warn('YouTube OAuth state consumption rejected', {
      status: consumed.status,
    });
    return {
      ok: false,
      httpStatus: 401,
      errorCode:
        consumed.status === 'expired' ? 'OAUTH_STATE_EXPIRED' : 'INVALID_OAUTH_STATE',
      userMessage:
        consumed.status === 'expired'
          ? 'YouTube OAuth session expired. Please start the connection again.'
          : 'YouTube OAuth session was not found or already used. Please try again.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  const stateRecord = consumed.record;
  const returnOrigin = resolveSafeFrontendReturnOrigin(stateRecord.frontendOrigin);

  if (!stateRecord.userId) {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'OAUTH_USER_BINDING_MISSING',
      userMessage: 'OAuth session is not bound to an authenticated JEENEX LIVE user.',
      frontendOrigin: returnOrigin,
    };
  }

  const cleanedCode = (input.code ?? '').trim();
  if (!cleanedCode) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'OAUTH_CODE_MISSING',
      userMessage: 'Google authorization code is missing from YouTube OAuth callback.',
      frontendOrigin: returnOrigin,
    };
  }

  const creds = getYouTubeOAuthCredentials();
  if (!creds) {
    return {
      ok: false,
      httpStatus: 503,
      errorCode: 'YOUTUBE_OAUTH_NOT_CONFIGURED',
      userMessage:
        'YouTube OAuth credentials (YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET) are not configured on the backend.',
      frontendOrigin: returnOrigin,
    };
  }

  if (!isTokenEncryptionConfigured()) {
    return {
      ok: false,
      httpStatus: 503,
      errorCode: 'TOKEN_ENCRYPTION_NOT_CONFIGURED',
      userMessage: 'Backend token encryption key is not configured.',
      frontendOrigin: returnOrigin,
    };
  }

  try {
    const tokenBody = new URLSearchParams({
      code: cleanedCode,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      redirect_uri: stateRecord.redirectUri,
      grant_type: 'authorization_code',
    });

    const tokenRes = await fetchFn(GOOGLE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: tokenBody.toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const tokenJson = (await tokenRes
      .json()
      .catch(() => null)) as GoogleTokenResponse | null;
    const accessToken = tokenJson?.access_token?.trim();

    if (!tokenRes.ok || !accessToken) {
      logger.warn('YouTube OAuth token exchange failed', {
        userId: stateRecord.userId,
        httpStatus: tokenRes.status,
        googleError: tokenJson?.error ?? null,
      });
      return {
        ok: false,
        httpStatus: 502,
        errorCode: 'YOUTUBE_TOKEN_EXCHANGE_FAILED',
        userMessage:
          sanitizeGoogleErrorReason(tokenJson?.error_description ?? tokenJson?.error) ||
          'Failed to exchange Google authorization code for YouTube tokens.',
        frontendOrigin: returnOrigin,
      };
    }

    const grantedScopes = (tokenJson?.scope ?? '')
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (
      grantedScopes.length > 0 &&
      !grantedScopes.includes('https://www.googleapis.com/auth/youtube.upload')
    ) {
      return {
        ok: false,
        httpStatus: 400,
        errorCode: 'YOUTUBE_UPLOAD_SCOPE_DENIED',
        userMessage:
          'YouTube upload permission (youtube.upload) was not granted. Approve all requested YouTube permissions in Google sign-in and try again.',
        frontendOrigin: returnOrigin,
      };
    }

    const channelsUrl = new URL(YOUTUBE_CHANNELS_API_URL);
    channelsUrl.searchParams.set('part', 'snippet,statistics');
    channelsUrl.searchParams.set('mine', 'true');

    const channelRes = await fetchFn(channelsUrl.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    const channelJson = (await channelRes
      .json()
      .catch(() => null)) as YouTubeChannelsListResponse | null;

    if (!channelRes.ok) {
      logger.warn('YouTube channel discovery failed', {
        userId: stateRecord.userId,
        httpStatus: channelRes.status,
        errorCode: channelJson?.error?.code ?? null,
      });
      return {
        ok: false,
        httpStatus: 502,
        errorCode: 'YOUTUBE_CHANNEL_DISCOVERY_FAILED',
        userMessage:
          sanitizeGoogleErrorReason(channelJson?.error?.message) ||
          'Failed to retrieve your YouTube channel details from YouTube Data API v3.',
        frontendOrigin: returnOrigin,
      };
    }

    const channel = channelJson?.items?.find(
      (item) => typeof item?.id === 'string' && item.id.trim().length > 0
    );

    if (!channel?.id) {
      return {
        ok: false,
        httpStatus: 400,
        errorCode: 'YOUTUBE_NO_CHANNEL_FOUND',
        userMessage:
          'No YouTube channel was found on this Google account. Create a channel in YouTube Studio first, then connect again.',
        frontendOrigin: returnOrigin,
      };
    }

    const channelId = channel.id.trim();
    const channelTitle = channel.snippet?.title?.trim() || 'YouTube Channel';
    const customUrlRaw = channel.snippet?.customUrl?.trim();
    const formattedHandle = customUrlRaw
      ? customUrlRaw.startsWith('@')
        ? customUrlRaw
        : `@${customUrlRaw}`
      : channelTitle;
    const channelUrl = customUrlRaw
      ? `https://www.youtube.com/${customUrlRaw.startsWith('@') ? customUrlRaw : `@${customUrlRaw}`}`
      : `https://www.youtube.com/channel/${channelId}`;
    const thumbnailUrl =
      channel.snippet?.thumbnails?.medium?.url ??
      channel.snippet?.thumbnails?.default?.url ??
      null;
    const subscriberCount = channel.statistics?.subscriberCount ?? null;

    const tokenExpiryIso =
      typeof tokenJson?.expires_in === 'number' &&
      Number.isFinite(tokenJson.expires_in) &&
      tokenJson.expires_in > 0
        ? new Date(nowMs + tokenJson.expires_in * 1000).toISOString()
        : null;

    const encryptedAccessToken = encryptToken(accessToken, {
      aad: `${stateRecord.userId}:youtube`,
    });
    const rawRefreshToken = tokenJson?.refresh_token?.trim();
    const encryptedRefreshToken = rawRefreshToken
      ? encryptToken(rawRefreshToken, {
          aad: `${stateRecord.userId}:youtube:refresh`,
        })
      : null;

    let hasRefreshToken = Boolean(encryptedRefreshToken);
    try {
      await connectionStore.upsertYouTubeConnection({
        userId: stateRecord.userId,
        platform: 'youtube',
        accountId: channelId,
        accountName: formattedHandle,
        accountDisplayName: channelTitle,
        channelUrl,
        profilePictureUrl: thumbnailUrl,
        subscriberCount,
        connectionStatus: 'connected',
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenType: 'bearer',
        tokenExpiry: tokenExpiryIso,
        grantedScopes:
          grantedScopes.length > 0 ? grantedScopes : [...YOUTUBE_OAUTH_SCOPES],
        oauthProvider: 'google_youtube_oauth',
        connectedAt: nowIso,
        disconnectedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      const storedRecord = await connectionStore.getYouTubeConnectionRecord(
        stateRecord.userId
      );
      if (
        !storedRecord ||
        storedRecord.connectionStatus !== 'connected' ||
        (!storedRecord.encryptedAccessToken && !storedRecord.encryptedRefreshToken)
      ) {
        logger.error('YouTube OAuth read-after-write verification failed', {
          userId: stateRecord.userId,
          foundRecord: Boolean(storedRecord),
          storedStatus: storedRecord?.connectionStatus ?? null,
        });
        return {
          ok: false,
          httpStatus: 503,
          errorCode: 'OAUTH_PERSISTENCE_FAILED',
          userMessage:
            'Google authorization succeeded, but the saved YouTube connection could not be verified in Firestore.',
          frontendOrigin: returnOrigin,
        };
      }
      hasRefreshToken = Boolean(
        storedRecord.encryptedRefreshToken ?? encryptedRefreshToken
      );
    } catch (persistError) {
      logger.error('YouTube OAuth failed persisting connection record', {
        userId: stateRecord.userId,
        message:
          persistError instanceof Error ? persistError.message : 'Unknown DB error',
      });
      return {
        ok: false,
        httpStatus: 503,
        errorCode: 'OAUTH_PERSISTENCE_FAILED',
        userMessage:
          'Google authorization succeeded, but the backend could not save your YouTube channel to Firestore. Verify Firebase Admin credentials and Firestore permissions.',
        frontendOrigin: returnOrigin,
      };
    }

    logger.info('YouTube OAuth channel connected', {
      userId: stateRecord.userId,
      channelId,
      accountName: formattedHandle,
      hasRefreshToken,
      grantedScopesCount: grantedScopes.length,
    });

    return {
      ok: true,
      httpStatus: 200,
      frontendOrigin: returnOrigin,
      connection: {
        platform: 'youtube',
        accountId: channelId,
        accountName: formattedHandle,
        accountDisplayName: channelTitle,
        channelUrl,
        grantedScopes:
          grantedScopes.length > 0 ? grantedScopes : [...YOUTUBE_OAUTH_SCOPES],
        tokenExpiry: tokenExpiryIso,
        hasRefreshToken,
      },
    };
  } catch (error) {
    logger.error('YouTube OAuth callback unexpected error', {
      userId: stateRecord.userId,
      message: error instanceof Error ? error.message : 'Unknown error',
    });
    return {
      ok: false,
      httpStatus: 502,
      errorCode: 'YOUTUBE_OAUTH_NETWORK_ERROR',
      userMessage:
        'Network error while completing YouTube Google authorization. Please try again.',
      frontendOrigin: returnOrigin,
    };
  }
}

export interface ValidYouTubeAccessTokenResult {
  ok: true;
  accessToken: string;
  channelId: string;
  channelName: string;
  grantedScopes: string[];
  refreshed: boolean;
}

export interface InvalidYouTubeAccessTokenResult {
  ok: false;
  status: 'integration_pending' | 'failed';
  errorCode: string;
  errorMessage: string;
}

export async function getValidYouTubeAccessToken(
  userId: string,
  options: {
    connectionStore?: YouTubeConnectionStore;
    fetchFn?: typeof fetch;
    forceRefresh?: boolean;
    nowMs?: number;
    timeoutMs?: number;
  } = {}
): Promise<ValidYouTubeAccessTokenResult | InvalidYouTubeAccessTokenResult> {
  const creds = getYouTubeOAuthCredentials();
  if (!creds) {
    return {
      ok: false,
      status: 'integration_pending',
      errorCode: 'YOUTUBE_API_NOT_CONFIGURED',
      errorMessage:
        'YouTube Data API v3 OAuth credentials (YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET) are not configured on the backend.',
    };
  }

  const connectionStore =
    options.connectionStore ?? getDefaultYouTubeConnectionStore();
  const connection = await connectionStore.getYouTubeConnectionRecord(userId);
  if (
    !connection ||
    connection.connectionStatus === 'disconnected' ||
    (!connection.encryptedAccessToken && !connection.encryptedRefreshToken)
  ) {
    return {
      ok: false,
      status: 'integration_pending',
      errorCode: 'YOUTUBE_CHANNEL_NOT_CONNECTED',
      errorMessage:
        'No authorized YouTube channel is connected. Connect your YouTube channel via Google OAuth first.',
    };
  }

  if (connection.connectionStatus === 'expired' && !connection.encryptedRefreshToken) {
    return {
      ok: false,
      status: 'failed',
      errorCode: 'YOUTUBE_OAUTH_TOKEN_EXPIRED',
      errorMessage:
        'YouTube OAuth session has expired. Reconnect your YouTube channel via Google OAuth.',
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiryMs = connection.tokenExpiry ? Date.parse(connection.tokenExpiry) : Number.NaN;
  const needsRefresh =
    Boolean(options.forceRefresh) ||
    !connection.encryptedAccessToken ||
    (!Number.isNaN(expiryMs) && expiryMs <= nowMs + ACCESS_TOKEN_REFRESH_BUFFER_MS);

  if (!needsRefresh && connection.encryptedAccessToken) {
    try {
      const accessToken = decryptToken(connection.encryptedAccessToken, {
        aad: `${userId}:youtube`,
      });
      if (accessToken) {
        return {
          ok: true,
          accessToken,
          channelId: connection.accountId,
          channelName: connection.accountName,
          grantedScopes: connection.grantedScopes ?? [],
          refreshed: false,
        };
      }
    } catch {
      return {
        ok: false,
        status: 'failed',
        errorCode: 'YOUTUBE_TOKEN_DECRYPT_FAILED',
        errorMessage:
          'Stored YouTube access token could not be decrypted. Reconnect your YouTube channel.',
      };
    }
  }

  if (!connection.encryptedRefreshToken) {
    await connectionStore.markYouTubeConnectionExpired(userId, nowIso);
    return {
      ok: false,
      status: 'failed',
      errorCode: 'YOUTUBE_OAUTH_TOKEN_EXPIRED',
      errorMessage:
        'YouTube access token expired and no offline refresh token is stored. Reconnect your YouTube channel.',
    };
  }

  let refreshToken: string;
  try {
    refreshToken = decryptToken(connection.encryptedRefreshToken, {
      aad: `${userId}:youtube:refresh`,
    });
  } catch {
    return {
      ok: false,
      status: 'failed',
      errorCode: 'YOUTUBE_TOKEN_DECRYPT_FAILED',
      errorMessage:
        'Stored YouTube refresh token could not be decrypted. Reconnect your YouTube channel.',
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;

  try {
    const body = new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });

    const refreshRes = await fetchFn(GOOGLE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: body.toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const refreshJson = (await refreshRes
      .json()
      .catch(() => null)) as GoogleTokenResponse | null;
    const newAccessToken = refreshJson?.access_token?.trim();

    if (!refreshRes.ok || !newAccessToken) {
      if (
        refreshRes.status === 400 ||
        refreshRes.status === 401 ||
        refreshJson?.error === 'invalid_grant'
      ) {
        await connectionStore.markYouTubeConnectionExpired(userId, nowIso);
        return {
          ok: false,
          status: 'failed',
          errorCode: 'YOUTUBE_OAUTH_TOKEN_EXPIRED',
          errorMessage:
            'YouTube offline refresh token was revoked or expired. Reconnect your YouTube channel via Google OAuth.',
        };
      }
      return {
        ok: false,
        status: 'failed',
        errorCode: 'YOUTUBE_TOKEN_REFRESH_FAILED',
        errorMessage:
          sanitizeGoogleErrorReason(
            refreshJson?.error_description ?? refreshJson?.error
          ) || 'Failed to refresh YouTube OAuth access token.',
      };
    }

    const nextExpiryIso =
      typeof refreshJson?.expires_in === 'number' &&
      Number.isFinite(refreshJson.expires_in) &&
      refreshJson.expires_in > 0
        ? new Date(nowMs + refreshJson.expires_in * 1000).toISOString()
        : null;

    const encryptedAccessToken = encryptToken(newAccessToken, {
      aad: `${userId}:youtube`,
    });

    await connectionStore.updateYouTubeAccessToken(userId, {
      encryptedAccessToken,
      tokenExpiry: nextExpiryIso,
      connectionStatus: 'connected',
      updatedAt: nowIso,
    });

    return {
      ok: true,
      accessToken: newAccessToken,
      channelId: connection.accountId,
      channelName: connection.accountName,
      grantedScopes: connection.grantedScopes ?? [],
      refreshed: true,
    };
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      errorCode: 'YOUTUBE_TOKEN_REFRESH_NETWORK_ERROR',
      errorMessage:
        error instanceof Error
          ? error.message
          : 'Network error refreshing YouTube access token.',
    };
  }
}

export async function disconnectYouTubeAccount(
  userId: string,
  options: {
    connectionStore?: YouTubeConnectionStore;
    fetchFn?: typeof fetch;
    nowIso?: string;
  } = {}
): Promise<{
  disconnected: boolean;
  connection: PlatformConnectionSummary;
}> {
  const store = options.connectionStore ?? getDefaultYouTubeConnectionStore();
  const nowIso = options.nowIso ?? new Date().toISOString();
  const {hadConnection, encryptedTokenToRevoke} =
    await store.disconnectYouTubeConnection(userId, nowIso);

  if (encryptedTokenToRevoke && isTokenEncryptionConfigured()) {
    const fetchFn = options.fetchFn ?? fetch;
    try {
      const tokenToRevoke = (() => {
        try {
          return decryptToken(encryptedTokenToRevoke, {
            aad: `${userId}:youtube:refresh`,
          });
        } catch {
          return decryptToken(encryptedTokenToRevoke, {
            aad: `${userId}:youtube`,
          });
        }
      })();
      if (tokenToRevoke) {
        const revokeBody = new URLSearchParams({token: tokenToRevoke});
        await fetchFn(GOOGLE_OAUTH_REVOKE_URL, {
          method: 'POST',
          headers: {'Content-Type': 'application/x-www-form-urlencoded'},
          body: revokeBody.toString(),
          signal: AbortSignal.timeout(5000),
        }).catch(() => undefined);
      }
    } catch {
      // Best-effort revocation; local connection and tokens are already cleared
    }
  }

  const connection = await store.getYouTubeConnectionSummary(userId);
  return {
    disconnected: true,
    connection: {
      ...connection,
      note: hadConnection
        ? 'YouTube channel disconnected and stored OAuth tokens cleared.'
        : connection.note,
    },
  };
}
