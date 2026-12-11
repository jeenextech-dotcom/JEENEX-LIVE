import crypto from 'node:crypto';
import {getEnv} from '../../config/env.js';
import {getFirebaseAdminDb, getFirebaseAdminStatus} from '../../config/firebaseAdmin.js';
import {encryptToken, isTokenEncryptionConfigured} from '../../security/tokenEncryption.js';
import type {PlatformConnectionSummary} from '../../types/publishing.js';
import {AppError} from '../../utils/errors.js';
import {logger} from '../../utils/logger.js';

export const INSTAGRAM_LOGIN_SCOPES = [
  'instagram_business_basic',
  'instagram_business_content_publish',
] as const;

export const INSTAGRAM_OAUTH_CALLBACK_PATH =
  '/api/v1/platforms/instagram/oauth/callback';

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_IN_MEMORY_OAUTH_STATES = 1000;
const META_GRAPH_VERSION = 'v25.0';

const ALLOWED_PROFESSIONAL_ACCOUNT_TYPES = new Set([
  'BUSINESS',
  'MEDIA_CREATOR',
  'CREATOR',
]);

let ephemeralStateHmacSecret: Buffer | null = null;

function getStateHmacSecret(): Buffer {
  const configured = getEnv().TOKEN_ENCRYPTION_KEY?.trim();
  if (configured) {
    return crypto.createHash('sha256').update(configured, 'utf8').digest();
  }
  if (!ephemeralStateHmacSecret) {
    ephemeralStateHmacSecret = crypto.randomBytes(32);
  }
  return ephemeralStateHmacSecret;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function computeStateSignature(stateId: string, expiresAtMs: number): string {
  return crypto
    .createHmac('sha256', getStateHmacSecret())
    .update(`${stateId}.${expiresAtMs}`, 'utf8')
    .digest('base64url');
}

export function verifySignedStateFormat(rawState: string): {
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
  const expectedSig = computeStateSignature(stateId, expiresAtMs);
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

export function getInstagramOAuthCredentials(): {
  appId: string;
  appSecret: string;
} | null {
  const env = getEnv();
  const appId = (env.INSTAGRAM_APP_ID ?? env.META_APP_ID)?.trim();
  const appSecret = (env.INSTAGRAM_APP_SECRET ?? env.META_APP_SECRET)?.trim();
  if (!appId || !appSecret) {
    return null;
  }
  return {appId, appSecret};
}

export function isInstagramOAuthConfigured(): boolean {
  return Boolean(getInstagramOAuthCredentials());
}

export function resolveInstagramRedirectUri(fallbackRequestOrigin?: string): string {
  const env = getEnv();

  if (env.INSTAGRAM_OAUTH_REDIRECT_URI) {
    const parsed = new URL(env.INSTAGRAM_OAUTH_REDIRECT_URI);
    if (env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
      throw new AppError(
        'INSTAGRAM_OAUTH_REDIRECT_URI must use HTTPS in production.',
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
    return `${parsedBase.origin}${INSTAGRAM_OAUTH_CALLBACK_PATH}`;
  }

  if (fallbackRequestOrigin) {
    const parsedFallback = new URL(fallbackRequestOrigin);
    if (env.NODE_ENV === 'production' && parsedFallback.protocol !== 'https:') {
      throw new AppError(
        'Backend public HTTPS URL is required in production (set BACKEND_URL or INSTAGRAM_OAUTH_REDIRECT_URI).',
        {
          statusCode: 500,
          code: 'OAUTH_REDIRECT_URI_NOT_CONFIGURED',
          expose: true,
        }
      );
    }
    return `${parsedFallback.origin}${INSTAGRAM_OAUTH_CALLBACK_PATH}`;
  }

  if (env.NODE_ENV === 'production') {
    throw new AppError(
      'Backend public HTTPS URL is not configured (set BACKEND_URL or INSTAGRAM_OAUTH_REDIRECT_URI).',
      {
        statusCode: 503,
        code: 'OAUTH_REDIRECT_URI_NOT_CONFIGURED',
        expose: true,
      }
    );
  }

  return `http://127.0.0.1:${env.PORT}${INSTAGRAM_OAUTH_CALLBACK_PATH}`;
}

export function resolveSafeFrontendReturnOrigin(requestedOrigin?: string | null): string {
  const env = getEnv();
  const fallbackOrigin = env.FRONTEND_ORIGINS[0] ?? 'http://localhost:3000';
  if (!requestedOrigin?.trim()) {
    return fallbackOrigin;
  }
  try {
    const candidate = new URL(requestedOrigin).origin;
    if (env.FRONTEND_ORIGINS.includes(candidate)) {
      return candidate;
    }
  } catch {
    // Ignore malformed origin and return configured default
  }
  return fallbackOrigin;
}

export interface OAuthStateRecord {
  stateHash: string;
  userId: string;
  redirectUri: string;
  frontendOrigin: string;
  nonceHash: string | null;
  expiresAtMs: number;
  createdAt: string;
}

export type ConsumeOAuthStateResult =
  | {status: 'valid'; record: OAuthStateRecord}
  | {status: 'missing' | 'expired'};

export interface OAuthStateStore {
  saveState(record: OAuthStateRecord): Promise<void>;
  consumeState(stateHash: string, nowMs: number): Promise<ConsumeOAuthStateResult>;
}

export class InMemoryOAuthStateStore implements OAuthStateStore {
  private states = new Map<string, OAuthStateRecord>();

  async saveState(record: OAuthStateRecord): Promise<void> {
    const now = Date.now();
    for (const [key, entry] of this.states.entries()) {
      if (entry.expiresAtMs <= now) {
        this.states.delete(key);
      }
    }
    while (this.states.size >= MAX_IN_MEMORY_OAUTH_STATES) {
      const oldestKey = this.states.keys().next().value;
      if (!oldestKey) break;
      this.states.delete(oldestKey);
    }
    this.states.set(record.stateHash, {...record});
  }

  async consumeState(
    stateHash: string,
    nowMs: number
  ): Promise<ConsumeOAuthStateResult> {
    const entry = this.states.get(stateHash);
    if (!entry) {
      return {status: 'missing'};
    }
    this.states.delete(stateHash);
    if (entry.expiresAtMs <= nowMs) {
      return {status: 'expired'};
    }
    return {status: 'valid', record: {...entry}};
  }
}

export class FirestoreOAuthStateStore implements OAuthStateStore {
  async saveState(record: OAuthStateRecord): Promise<void> {
    const db = getFirebaseAdminDb();
    await db.collection('oauth_states').doc(record.stateHash).set(record);
  }

  async consumeState(
    stateHash: string,
    nowMs: number
  ): Promise<ConsumeOAuthStateResult> {
    const db = getFirebaseAdminDb();
    const docRef = db.collection('oauth_states').doc(stateHash);

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists) {
        return {status: 'missing'} as const;
      }
      const record = snap.data() as OAuthStateRecord;
      tx.delete(docRef);
      if (!record || typeof record.expiresAtMs !== 'number' || record.expiresAtMs <= nowMs) {
        return {status: 'expired'} as const;
      }
      return {status: 'valid', record} as const;
    });
  }
}

export interface InstagramConnectionRecord {
  userId: string;
  platform: 'instagram';
  accountId: string;
  accountName: string;
  accountDisplayName: string | null;
  accountType: string | null;
  profilePictureUrl: string | null;
  connectionStatus: 'connected';
  encryptedAccessToken: string;
  tokenType: 'bearer';
  tokenExpiry: string;
  grantedScopes: string[];
  apiHost: 'instagram';
  oauthProvider: 'instagram_business_login';
  connectedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface InstagramConnectionStore {
  upsertInstagramConnection(record: InstagramConnectionRecord): Promise<void>;
  disconnectInstagramConnection(userId: string, nowIso: string): Promise<boolean>;
  getInstagramConnectionSummary(userId: string): Promise<PlatformConnectionSummary>;
}

export class InMemoryInstagramConnectionStore implements InstagramConnectionStore {
  public connections = new Map<string, Record<string, unknown>>();
  public audits: Array<{userId: string; action: string; metadata: Record<string, unknown>}> = [];

  async upsertInstagramConnection(record: InstagramConnectionRecord): Promise<void> {
    const existing = this.connections.get(`${record.userId}_instagram`);
    const createdAt =
      existing && typeof existing.createdAt === 'string'
        ? existing.createdAt
        : record.createdAt;
    this.connections.set(`${record.userId}_instagram`, {
      ...record,
      createdAt,
    });
    this.audits.push({
      userId: record.userId,
      action: 'INSTAGRAM_OAUTH_CONNECTED',
      metadata: {
        accountId: record.accountId,
        accountName: record.accountName,
        accountType: record.accountType,
        grantedScopes: record.grantedScopes,
      },
    });
  }

  async disconnectInstagramConnection(userId: string, nowIso: string): Promise<boolean> {
    const docId = `${userId}_instagram`;
    const existing = this.connections.get(docId);
    const hadConnection = Boolean(existing && existing.connectionStatus === 'connected');
    this.connections.set(docId, {
      userId,
      platform: 'instagram',
      accountId: null,
      accountName: null,
      accountDisplayName: null,
      accountType: null,
      profilePictureUrl: null,
      connectionStatus: 'disconnected',
      encryptedAccessToken: null,
      tokenExpiry: null,
      grantedScopes: [],
      apiHost: 'instagram',
      disconnectedAt: nowIso,
      createdAt:
        existing && typeof existing.createdAt === 'string'
          ? existing.createdAt
          : nowIso,
      updatedAt: nowIso,
    });
    this.audits.push({
      userId,
      action: 'INSTAGRAM_OAUTH_DISCONNECTED',
      metadata: {hadConnection},
    });
    return hadConnection;
  }

  async getInstagramConnectionSummary(
    userId: string
  ): Promise<PlatformConnectionSummary> {
    const doc = this.connections.get(`${userId}_instagram`);
    const configured = isInstagramOAuthConfigured();
    const isConnected = Boolean(
      doc && doc.connectionStatus === 'connected' && doc.encryptedAccessToken
    );
    return {
      platform: 'instagram',
      accountId: typeof doc?.accountId === 'string' ? doc.accountId : null,
      accountName: typeof doc?.accountName === 'string' ? doc.accountName : null,
      connectionStatus: isConnected
        ? 'connected'
        : configured
          ? 'disconnected'
          : 'integration_pending',
      apiConfigured: configured,
      requiredScopes: [...INSTAGRAM_LOGIN_SCOPES],
      note: isConnected
        ? `Connected via Instagram Business Login (${typeof doc?.accountName === 'string' ? doc.accountName : 'Professional'}).`
        : configured
          ? 'Instagram Business Login is configured; connect your Instagram Professional account.'
          : 'Configure META_APP_ID and META_APP_SECRET (or INSTAGRAM_APP_ID / INSTAGRAM_APP_SECRET) on the backend to enable Instagram OAuth.',
    };
  }
}

export class FirestoreInstagramConnectionStore implements InstagramConnectionStore {
  async upsertInstagramConnection(record: InstagramConnectionRecord): Promise<void> {
    const db = getFirebaseAdminDb();
    const docRef = db.collection('platform_connections').doc(`${record.userId}_instagram`);
    const existingSnap = await docRef.get();
    const existingData = existingSnap.exists
      ? (existingSnap.data() as Record<string, unknown> | undefined)
      : undefined;
    const createdAt =
      existingData && typeof existingData.createdAt === 'string'
        ? existingData.createdAt
        : record.createdAt;

    await docRef.set(
      {
        ...record,
        createdAt,
        disconnectedAt: null,
      },
      {merge: true}
    );

    await db.collection('audit_logs').add({
      userId: record.userId,
      action: 'INSTAGRAM_OAUTH_CONNECTED',
      timestamp: record.updatedAt,
      metadata: {
        accountId: record.accountId,
        accountName: record.accountName,
        accountType: record.accountType,
        grantedScopes: record.grantedScopes,
      },
    });
  }

  async disconnectInstagramConnection(userId: string, nowIso: string): Promise<boolean> {
    const db = getFirebaseAdminDb();
    const deterministicRef = db
      .collection('platform_connections')
      .doc(`${userId}_instagram`);
    const existingSnap = await deterministicRef.get();
    const existingData = existingSnap.exists
      ? (existingSnap.data() as Record<string, unknown> | undefined)
      : undefined;
    let hadConnection = Boolean(
      existingData && existingData.connectionStatus === 'connected'
    );

    await deterministicRef.set(
      {
        userId,
        platform: 'instagram',
        accountId: null,
        accountName: null,
        accountDisplayName: null,
        accountType: null,
        profilePictureUrl: null,
        connectionStatus: 'disconnected',
        encryptedAccessToken: null,
        tokenExpiry: null,
        grantedScopes: [],
        apiHost: 'instagram',
        disconnectedAt: nowIso,
        createdAt:
          existingData && typeof existingData.createdAt === 'string'
            ? existingData.createdAt
            : nowIso,
        updatedAt: nowIso,
      },
      {merge: true}
    );

    // Clean up any legacy non-deterministic Instagram connection documents owned by this user
    const legacySnap = await db
      .collection('platform_connections')
      .where('userId', '==', userId)
      .where('platform', '==', 'instagram')
      .get();
    for (const doc of legacySnap.docs) {
      if (doc.id === `${userId}_instagram`) continue;
      const data = doc.data() as Record<string, unknown>;
      if (data.connectionStatus === 'connected') {
        hadConnection = true;
      }
      await doc.ref.set(
        {
          connectionStatus: 'disconnected',
          encryptedAccessToken: null,
          tokenExpiry: null,
          grantedScopes: [],
          disconnectedAt: nowIso,
          updatedAt: nowIso,
        },
        {merge: true}
      );
    }

    await db.collection('audit_logs').add({
      userId,
      action: 'INSTAGRAM_OAUTH_DISCONNECTED',
      timestamp: nowIso,
      metadata: {hadConnection},
    });

    return hadConnection;
  }

  async getInstagramConnectionSummary(
    userId: string
  ): Promise<PlatformConnectionSummary> {
    const db = getFirebaseAdminDb();
    const doc = await db
      .collection('platform_connections')
      .doc(`${userId}_instagram`)
      .get();
    const data = doc.exists
      ? (doc.data() as Record<string, unknown> | undefined)
      : undefined;
    const configured = isInstagramOAuthConfigured();
    const isConnected = Boolean(
      data && data.connectionStatus === 'connected' && data.encryptedAccessToken
    );

    return {
      platform: 'instagram',
      accountId: typeof data?.accountId === 'string' ? data.accountId : null,
      accountName: typeof data?.accountName === 'string' ? data.accountName : null,
      connectionStatus: isConnected
        ? 'connected'
        : configured
          ? 'disconnected'
          : 'integration_pending',
      apiConfigured: configured,
      requiredScopes: [...INSTAGRAM_LOGIN_SCOPES],
      note: isConnected
        ? `Connected via Instagram Business Login (${typeof data?.accountName === 'string' ? data.accountName : 'Professional'}).`
        : configured
          ? 'Instagram Business Login is configured; connect your Instagram Professional account.'
          : 'Configure META_APP_ID and META_APP_SECRET on the backend to enable Instagram OAuth.',
    };
  }
}

const fallbackInMemoryStateStore = new InMemoryOAuthStateStore();
const fallbackInMemoryConnectionStore = new InMemoryInstagramConnectionStore();

export function getDefaultOAuthStateStore(): OAuthStateStore {
  return getFirebaseAdminStatus().firestoreReady
    ? new FirestoreOAuthStateStore()
    : fallbackInMemoryStateStore;
}

export function getDefaultInstagramConnectionStore(): InstagramConnectionStore {
  return getFirebaseAdminStatus().firestoreReady
    ? new FirestoreInstagramConnectionStore()
    : fallbackInMemoryConnectionStore;
}

export interface StartInstagramOAuthInput {
  userId: string;
  requestedFrontendOrigin?: string | null;
  fallbackRequestOrigin?: string;
}

export interface StartInstagramOAuthOptions {
  stateStore?: OAuthStateStore;
  nowMs?: number;
  nonce?: string;
}

export interface StartInstagramOAuthResult {
  authorizeUrl: string;
  redirectUri: string;
  expiresAt: string;
  scopes: string[];
  state: string;
}

export async function startInstagramOAuthFlow(
  input: StartInstagramOAuthInput,
  options: StartInstagramOAuthOptions = {}
): Promise<StartInstagramOAuthResult> {
  const creds = getInstagramOAuthCredentials();
  if (!creds) {
    throw new AppError(
      'Instagram / Meta OAuth credentials (META_APP_ID and META_APP_SECRET) are not configured on the backend.',
      {
        statusCode: 503,
        code: 'INSTAGRAM_OAUTH_NOT_CONFIGURED',
        expose: true,
      }
    );
  }

  if (!isTokenEncryptionConfigured()) {
    throw new AppError(
      'TOKEN_ENCRYPTION_KEY is not configured on the backend, so OAuth tokens cannot be encrypted safely.',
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
  const redirectUri = resolveInstagramRedirectUri(input.fallbackRequestOrigin);
  const frontendOrigin = resolveSafeFrontendReturnOrigin(input.requestedFrontendOrigin);

  const stateId = crypto.randomBytes(24).toString('base64url');
  const signature = computeStateSignature(stateId, expiresAtMs);
  const state = `${stateId}.${expiresAtMs}.${signature}`;
  const stateHash = sha256Hex(state);

  const stateStore = options.stateStore ?? getDefaultOAuthStateStore();
  await stateStore.saveState({
    stateHash,
    userId: input.userId,
    redirectUri,
    frontendOrigin,
    nonceHash: options.nonce ? sha256Hex(options.nonce) : null,
    expiresAtMs,
    createdAt: new Date(nowMs).toISOString(),
  });

  const authorizeUrl = new URL('https://www.instagram.com/oauth/authorize');
  authorizeUrl.searchParams.set('client_id', creds.appId);
  authorizeUrl.searchParams.set('redirect_uri', redirectUri);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('scope', INSTAGRAM_LOGIN_SCOPES.join(','));
  authorizeUrl.searchParams.set('state', state);

  return {
    authorizeUrl: authorizeUrl.toString(),
    redirectUri,
    expiresAt: expiresAtIso,
    scopes: [...INSTAGRAM_LOGIN_SCOPES],
    state,
  };
}

export interface HandleInstagramCallbackInput {
  code?: string;
  state?: string;
  error?: string;
  errorReason?: string;
  errorDescription?: string;
  cookieNonce?: string;
}

export interface HandleInstagramCallbackOptions {
  stateStore?: OAuthStateStore;
  connectionStore?: InstagramConnectionStore;
  fetchFn?: typeof fetch;
  nowMs?: number;
  timeoutMs?: number;
}

export type HandleInstagramCallbackResult =
  | {
      ok: true;
      httpStatus: 200;
      frontendOrigin: string;
      connection: {
        platform: 'instagram';
        accountId: string;
        accountName: string;
        accountDisplayName: string | null;
        accountType: string | null;
        grantedScopes: string[];
        tokenExpiry: string;
      };
    }
  | {
      ok: false;
      httpStatus: 400 | 401 | 502 | 503;
      errorCode: string;
      userMessage: string;
      frontendOrigin: string;
    };

function normalizePermissions(rawPermissions: unknown): string[] {
  let list: string[] = [];
  if (Array.isArray(rawPermissions)) {
    list = rawPermissions
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
  } else if (typeof rawPermissions === 'string') {
    list = rawPermissions
      .split(/[,\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (list.length === 0) {
    return [...INSTAGRAM_LOGIN_SCOPES];
  }
  return Array.from(new Set(list));
}

function sanitizeMetaErrorReason(raw: string | undefined): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return 'Instagram authorization was cancelled or rejected.';
  }
  return cleaned.slice(0, 180);
}

export async function handleInstagramOAuthCallback(
  input: HandleInstagramCallbackInput,
  options: HandleInstagramCallbackOptions = {}
): Promise<HandleInstagramCallbackResult> {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const stateStore = options.stateStore ?? getDefaultOAuthStateStore();
  const connectionStore =
    options.connectionStore ?? getDefaultInstagramConnectionStore();
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const defaultFrontendOrigin = resolveSafeFrontendReturnOrigin();

  const rawState = input.state?.trim() ?? '';

  // 1. Handle authorization denial / error callback from Meta safely
  if (input.error?.trim()) {
    let returnOrigin = defaultFrontendOrigin;
    if (rawState && verifySignedStateFormat(rawState).valid) {
      const consumed = await stateStore.consumeState(sha256Hex(rawState), nowMs);
      if (consumed.status === 'valid') {
        returnOrigin = consumed.record.frontendOrigin;
      }
    }
    const rawErrCode = input.error.trim().toLowerCase();
    const errorCode =
      rawErrCode === 'access_denied'
        ? 'OAUTH_ACCESS_DENIED'
        : 'OAUTH_AUTHORIZATION_ERROR';
    logger.warn('Instagram OAuth callback returned provider error', {
      errorCode,
      reason: input.errorReason?.trim() || rawErrCode,
    });
    return {
      ok: false,
      httpStatus: 400,
      errorCode,
      userMessage: sanitizeMetaErrorReason(
        input.errorDescription ?? input.errorReason ?? input.error
      ),
      frontendOrigin: returnOrigin,
    };
  }

  // 2. Validate state format, HMAC signature, expiry, single-use & user binding
  if (!rawState) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'OAUTH_STATE_MISSING',
      userMessage: 'Missing OAuth state parameter. Restart Instagram connection from JEENEX LIVE.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  const verifiedSig = verifySignedStateFormat(rawState);
  if (!verifiedSig.valid || !verifiedSig.expiresAtMs) {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'INVALID_OAUTH_STATE',
      userMessage: 'Invalid or tampered Instagram OAuth state. Please try connecting again.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  const consumed = await stateStore.consumeState(sha256Hex(rawState), nowMs);
  if (consumed.status !== 'valid') {
    if (consumed.status === 'expired') {
      return {
        ok: false,
        httpStatus: 401,
        errorCode: 'OAUTH_STATE_EXPIRED',
        userMessage: 'Instagram OAuth session expired. Please start the connection again.',
        frontendOrigin: defaultFrontendOrigin,
      };
    }
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'INVALID_OAUTH_STATE',
      userMessage: 'Instagram OAuth session was not found or has already been used. Please try again.',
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

  // Optional browser-bound nonce verification when cookie was present on start & sent back
  if (stateRecord.nonceHash && input.cookieNonce) {
    const expectedBuf = Buffer.from(stateRecord.nonceHash, 'utf8');
    const actualBuf = Buffer.from(sha256Hex(input.cookieNonce), 'utf8');
    if (
      expectedBuf.length !== actualBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, actualBuf)
    ) {
      return {
        ok: false,
        httpStatus: 401,
        errorCode: 'OAUTH_CSRF_MISMATCH',
        userMessage: 'Browser verification failed for Instagram OAuth callback.',
        frontendOrigin: returnOrigin,
      };
    }
  }

  // 3. Validate authorization code
  const cleanedCode = (input.code ?? '').trim().replace(/#_$/, '');
  if (!cleanedCode) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'OAUTH_CODE_MISSING',
      userMessage: 'Instagram authorization code is missing from callback.',
      frontendOrigin: returnOrigin,
    };
  }

  const creds = getInstagramOAuthCredentials();
  if (!creds) {
    return {
      ok: false,
      httpStatus: 503,
      errorCode: 'INSTAGRAM_OAUTH_NOT_CONFIGURED',
      userMessage: 'Meta / Instagram OAuth credentials are not configured on the backend.',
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

  // 4. Exchange authorization code for short-lived Instagram User Access Token
  try {
    const tokenBody = new URLSearchParams({
      client_id: creds.appId,
      client_secret: creds.appSecret,
      grant_type: 'authorization_code',
      redirect_uri: stateRecord.redirectUri,
      code: cleanedCode,
    });

    const shortRes = await fetchFn('https://api.instagram.com/oauth/access_token', {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: tokenBody.toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const shortJson = (await shortRes.json().catch(() => null)) as
      | {
          access_token?: string;
          user_id?: string | number;
          permissions?: string[] | string;
          data?: Array<{
            access_token?: string;
            user_id?: string | number;
            permissions?: string[] | string;
          }>;
          error_type?: string;
          code?: number;
          error_message?: string;
        }
      | null;

    const tokenEntry = shortJson?.data?.[0] ?? shortJson;
    const shortAccessToken = tokenEntry?.access_token?.trim();
    const tokenUserId =
      tokenEntry?.user_id !== undefined && tokenEntry.user_id !== null
        ? String(tokenEntry.user_id).trim()
        : '';

    if (!shortRes.ok || !shortAccessToken) {
      logger.warn('Instagram OAuth short-lived token exchange failed', {
        userId: stateRecord.userId,
        httpStatus: shortRes.status,
        errorType: shortJson?.error_type ?? null,
        errorCode: shortJson?.code ?? null,
      });
      return {
        ok: false,
        httpStatus: 502,
        errorCode: 'INSTAGRAM_TOKEN_EXCHANGE_FAILED',
        userMessage:
          sanitizeMetaErrorReason(shortJson?.error_message) ||
          'Failed to exchange Instagram authorization code for an access token.',
        frontendOrigin: returnOrigin,
      };
    }

    // 5. Exchange short-lived token for 60-day long-lived Instagram token
    const longLivedUrl = new URL('https://graph.instagram.com/access_token');
    longLivedUrl.searchParams.set('grant_type', 'ig_exchange_token');
    longLivedUrl.searchParams.set('client_secret', creds.appSecret);
    longLivedUrl.searchParams.set('access_token', shortAccessToken);

    const longRes = await fetchFn(longLivedUrl.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });

    const longJson = (await longRes.json().catch(() => null)) as
      | {
          access_token?: string;
          expires_in?: number;
          error?: {message?: string; code?: number; type?: string};
        }
      | null;

    if (!longRes.ok || !longJson?.access_token?.trim()) {
      logger.warn('Instagram OAuth long-lived token exchange failed', {
        userId: stateRecord.userId,
        httpStatus: longRes.status,
        metaErrorCode: longJson?.error?.code ?? null,
      });
      return {
        ok: false,
        httpStatus: 502,
        errorCode: 'INSTAGRAM_LONG_LIVED_TOKEN_FAILED',
        userMessage:
          sanitizeMetaErrorReason(longJson?.error?.message) ||
          'Failed to obtain a long-lived Instagram access token.',
        frontendOrigin: returnOrigin,
      };
    }

    const longAccessToken = longJson.access_token.trim();
    const expiresInSeconds =
      typeof longJson.expires_in === 'number' && longJson.expires_in > 0
        ? longJson.expires_in
        : 60 * 24 * 60 * 60;
    const tokenExpiryIso = new Date(nowMs + expiresInSeconds * 1000).toISOString();

    // 6. Retrieve authorized Instagram Professional account profile
    const meUrl = new URL(`https://graph.instagram.com/${META_GRAPH_VERSION}/me`);
    meUrl.searchParams.set(
      'fields',
      'user_id,username,name,account_type,profile_picture_url'
    );
    meUrl.searchParams.set('access_token', longAccessToken);

    const meRes = await fetchFn(meUrl.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });

    const meJson = (await meRes.json().catch(() => null)) as
      | {
          id?: string;
          user_id?: string;
          username?: string;
          name?: string;
          account_type?: string;
          profile_picture_url?: string;
          error?: {message?: string; code?: number};
        }
      | null;

    if (!meRes.ok || (!meJson?.user_id && !meJson?.id && !tokenUserId)) {
      logger.warn('Instagram OAuth profile fetch failed', {
        userId: stateRecord.userId,
        httpStatus: meRes.status,
        metaErrorCode: meJson?.error?.code ?? null,
      });
      return {
        ok: false,
        httpStatus: 502,
        errorCode: 'INSTAGRAM_PROFILE_FETCH_FAILED',
        userMessage:
          sanitizeMetaErrorReason(meJson?.error?.message) ||
          'Unable to retrieve your Instagram Professional account profile.',
        frontendOrigin: returnOrigin,
      };
    }

    const normalizedAccountType = meJson?.account_type?.trim().toUpperCase() ?? null;
    if (
      normalizedAccountType &&
      !ALLOWED_PROFESSIONAL_ACCOUNT_TYPES.has(normalizedAccountType)
    ) {
      return {
        ok: false,
        httpStatus: 400,
        errorCode: 'INSTAGRAM_PROFESSIONAL_ACCOUNT_REQUIRED',
        userMessage:
          'Only Instagram Business or Creator (Professional) accounts support Reels publishing. Switch your account to Professional and try again.',
        frontendOrigin: returnOrigin,
      };
    }

    const resolvedAccountId =
      meJson?.user_id?.trim() || meJson?.id?.trim() || tokenUserId;
    const rawUsername = meJson?.username?.trim().replace(/^@+/, '');
    const displayName = meJson?.name?.trim() || null;
    const formattedAccountName = rawUsername
      ? `@${rawUsername}`
      : displayName || resolvedAccountId;
    const grantedScopes = normalizePermissions(tokenEntry?.permissions);

    // 7. Encrypt token with AES-256-GCM bound via AAD to userId:instagram
    const encryptedAccessToken = encryptToken(longAccessToken, {
      aad: `${stateRecord.userId}:instagram`,
    });

    await connectionStore.upsertInstagramConnection({
      userId: stateRecord.userId,
      platform: 'instagram',
      accountId: resolvedAccountId,
      accountName: formattedAccountName,
      accountDisplayName: displayName,
      accountType: normalizedAccountType,
      profilePictureUrl: meJson?.profile_picture_url?.trim() || null,
      connectionStatus: 'connected',
      encryptedAccessToken,
      tokenType: 'bearer',
      tokenExpiry: tokenExpiryIso,
      grantedScopes,
      apiHost: 'instagram',
      oauthProvider: 'instagram_business_login',
      connectedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    logger.info('Instagram Business Login OAuth connected', {
      userId: stateRecord.userId,
      accountId: resolvedAccountId,
      accountName: formattedAccountName,
      accountType: normalizedAccountType,
    });

    return {
      ok: true,
      httpStatus: 200,
      frontendOrigin: returnOrigin,
      connection: {
        platform: 'instagram',
        accountId: resolvedAccountId,
        accountName: formattedAccountName,
        accountDisplayName: displayName,
        accountType: normalizedAccountType,
        grantedScopes,
        tokenExpiry: tokenExpiryIso,
      },
    };
  } catch (error) {
    logger.error('Instagram OAuth callback unexpected error', {
      userId: stateRecord.userId,
      message: error instanceof Error ? error.message : 'Unknown error',
    });
    return {
      ok: false,
      httpStatus: 502,
      errorCode: 'INSTAGRAM_OAUTH_NETWORK_ERROR',
      userMessage: 'Network error while completing Instagram authorization. Please try again.',
      frontendOrigin: returnOrigin,
    };
  }
}

export async function disconnectInstagramAccount(
  userId: string,
  options: {
    connectionStore?: InstagramConnectionStore;
    nowIso?: string;
  } = {}
): Promise<{
  disconnected: boolean;
  connection: PlatformConnectionSummary;
}> {
  const store = options.connectionStore ?? getDefaultInstagramConnectionStore();
  const nowIso = options.nowIso ?? new Date().toISOString();
  const hadConnection = await store.disconnectInstagramConnection(userId, nowIso);
  const connection = await store.getInstagramConnectionSummary(userId);
  return {
    disconnected: true,
    connection: {
      ...connection,
      note: hadConnection
        ? 'Instagram account disconnected and stored OAuth token cleared.'
        : connection.note,
    },
  };
}
