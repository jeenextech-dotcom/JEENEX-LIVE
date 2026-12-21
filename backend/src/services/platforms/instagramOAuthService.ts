import crypto from 'node:crypto';
import {getEnv, isAllowedAppOrigin} from '../../config/env.js';
import {
  assertFirestoreReadyInProduction,
  getFirebaseAdminDb,
  getFirebaseAdminStatus,
} from '../../config/firebaseAdmin.js';
import {encryptToken, isTokenEncryptionConfigured} from '../../security/tokenEncryption.js';
import type {PlatformConnectionSummary} from '../../types/publishing.js';
import {AppError} from '../../utils/errors.js';
import {logger} from '../../utils/logger.js';

export const INSTAGRAM_LOGIN_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
] as const;

export const INSTAGRAM_OAUTH_CALLBACK_PATH =
  '/api/v1/platforms/instagram/oauth/callback';

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_IN_MEMORY_OAUTH_STATES = 1000;
const META_GRAPH_VERSION = 'v25.0';
const META_DIALOG_OAUTH_URL = `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth`;
const META_GRAPH_BASE_URL = `https://graph.facebook.com/${META_GRAPH_VERSION}`;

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
  configId: string;
} | null {
  const env = getEnv();
  const appId = env.META_APP_ID?.trim();
  const appSecret = env.META_APP_SECRET?.trim();
  const configId = env.META_LOGIN_CONFIG_ID?.trim();
  if (!appId || !appSecret || !configId) {
    return null;
  }
  return {appId, appSecret, configId};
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
    parsed.search = '';
    parsed.hash = '';
    if (parsed.pathname === '/' || parsed.pathname === '') {
      return `${parsed.origin}${INSTAGRAM_OAUTH_CALLBACK_PATH}`;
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
    if (isAllowedAppOrigin(candidate, env)) {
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
  scopeMode?: string | null;
  usingConfigId?: boolean | null;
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
  tokenExpiry: string | null;
  grantedScopes: string[];
  apiHost: 'facebook' | 'instagram';
  oauthProvider: 'instagram_unified_login' | 'instagram_business_login';
  connectedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface InstagramConnectionStore {
  upsertInstagramConnection(record: InstagramConnectionRecord): Promise<void>;
  disconnectInstagramConnection(userId: string, nowIso: string): Promise<boolean>;
  getInstagramConnectionSummary(userId: string): Promise<PlatformConnectionSummary>;
}

function buildConnectionSummaryFromRecord(
  data: Record<string, unknown> | undefined
): PlatformConnectionSummary {
  const configured = isInstagramOAuthConfigured();
  const rawExpiry = typeof data?.tokenExpiry === 'string' ? data.tokenExpiry : null;
  const expiryMs = rawExpiry ? Date.parse(rawExpiry) : Number.NaN;
  const isExpired = !Number.isNaN(expiryMs) && expiryMs <= Date.now();
  const isConnected = Boolean(
    data &&
      data.connectionStatus === 'connected' &&
      data.encryptedAccessToken &&
      !isExpired
  );

  return {
    platform: 'instagram',
    accountId: isConnected && typeof data?.accountId === 'string' ? data.accountId : null,
    accountName:
      isConnected && typeof data?.accountName === 'string' ? data.accountName : null,
    connectionStatus: isConnected
      ? 'connected'
      : isExpired
        ? 'expired'
        : configured
          ? 'disconnected'
          : 'integration_pending',
    apiConfigured: configured,
    requiredScopes: [...INSTAGRAM_LOGIN_SCOPES],
    note: isConnected
      ? `Connected via Instagram Unified Login (${typeof data?.accountName === 'string' ? data.accountName : 'Professional'}).`
      : isExpired
        ? 'Instagram OAuth access token has expired. Reconnect your Instagram Professional account.'
        : configured
          ? 'Instagram API with Unified Login is configured; authorize your Instagram Professional account.'
          : 'Configure META_APP_ID, META_APP_SECRET, and META_LOGIN_CONFIG_ID on the backend to enable Instagram Unified Login.',
  };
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
        apiHost: record.apiHost,
        oauthProvider: record.oauthProvider,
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
      apiHost: 'facebook',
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
    return buildConnectionSummaryFromRecord(doc);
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

    try {
      await db.collection('audit_logs').add({
        userId: record.userId,
        action: 'INSTAGRAM_OAUTH_CONNECTED',
        timestamp: record.updatedAt,
        metadata: {
          accountId: record.accountId,
          accountName: record.accountName,
          accountType: record.accountType,
          apiHost: record.apiHost,
          oauthProvider: record.oauthProvider,
          grantedScopes: record.grantedScopes,
        },
      });
    } catch (auditErr) {
      logger.warn('Failed to write INSTAGRAM_OAUTH_CONNECTED audit log (non-fatal)', {
        userId: record.userId,
        message: auditErr instanceof Error ? auditErr.message : 'Unknown Firestore error',
      });
    }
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
        apiHost: 'facebook',
        disconnectedAt: nowIso,
        createdAt:
          existingData && typeof existingData.createdAt === 'string'
            ? existingData.createdAt
            : nowIso,
        updatedAt: nowIso,
      },
      {merge: true}
    );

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

    try {
      await db.collection('audit_logs').add({
        userId,
        action: 'INSTAGRAM_OAUTH_DISCONNECTED',
        timestamp: nowIso,
        metadata: {hadConnection},
      });
    } catch (auditErr) {
      logger.warn('Failed to write INSTAGRAM_OAUTH_DISCONNECTED audit log (non-fatal)', {
        userId,
        message: auditErr instanceof Error ? auditErr.message : 'Unknown Firestore error',
      });
    }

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
    return buildConnectionSummaryFromRecord(data);
  }
}

const fallbackInMemoryStateStore = new InMemoryOAuthStateStore();
const fallbackInMemoryConnectionStore = new InMemoryInstagramConnectionStore();

export function getDefaultOAuthStateStore(): OAuthStateStore {
  if (getFirebaseAdminStatus().firestoreReady) {
    return new FirestoreOAuthStateStore();
  }
  assertFirestoreReadyInProduction();
  return fallbackInMemoryStateStore;
}

export function getDefaultInstagramConnectionStore(): InstagramConnectionStore {
  if (getFirebaseAdminStatus().firestoreReady) {
    return new FirestoreInstagramConnectionStore();
  }
  assertFirestoreReadyInProduction();
  return fallbackInMemoryConnectionStore;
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
  const env = getEnv();
  if (!env.META_APP_ID?.trim() || !env.META_APP_SECRET?.trim()) {
    throw new AppError(
      'Meta OAuth credentials (META_APP_ID and META_APP_SECRET) are not configured on the backend.',
      {
        statusCode: 503,
        code: 'INSTAGRAM_OAUTH_NOT_CONFIGURED',
        expose: true,
      }
    );
  }

  const configId = env.META_LOGIN_CONFIG_ID?.trim();
  if (!configId) {
    throw new AppError(
      'META_LOGIN_CONFIG_ID is not configured on the backend for Instagram API with Unified Login.',
      {
        statusCode: 503,
        code: 'META_LOGIN_CONFIG_ID_MISSING',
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

  // Instagram API with Unified Login uses Facebook Login for Business with config_id.
  // Permissions come exclusively from the saved Meta configuration; do not pass standalone IG scopes here.
  // Explicit response_mode=query + auth_type=rerequest keeps state/code in query params across desktop & mobile handoffs.
  const authorizeUrl = new URL(META_DIALOG_OAUTH_URL);
  authorizeUrl.searchParams.set('client_id', env.META_APP_ID.trim());
  authorizeUrl.searchParams.set('config_id', configId);
  authorizeUrl.searchParams.set('redirect_uri', redirectUri);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('response_mode', 'query');
  authorizeUrl.searchParams.set('override_default_response_type', 'true');
  authorizeUrl.searchParams.set('auth_type', 'rerequest');
  authorizeUrl.searchParams.set('state', state);

  logger.info('Instagram Unified Login OAuth flow started', {
    userId: input.userId,
    redirectUri,
    usingConfigId: true,
  });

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
  errorCode?: string;
  errorMessage?: string;
  cookieNonce?: string;
  deliveryMethod?: 'query' | 'post' | 'fragment';
  fallbackRequestOrigin?: string;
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
        tokenExpiry: string | null;
        apiHost: 'facebook';
      };
    }
  | {
      ok: false;
      httpStatus: 400 | 401 | 502 | 503;
      errorCode: string;
      userMessage: string;
      frontendOrigin: string;
    };

function sanitizeMetaErrorReason(raw: string | undefined): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return 'Instagram authorization was cancelled or rejected.';
  }
  return cleaned.slice(0, 180);
}

interface DiscoveredInstagramAccount {
  id: string;
  username: string | null;
  name: string | null;
  profilePictureUrl: string | null;
  source: 'assigned_instagram_accounts' | 'page_instagram_business_account';
}

interface MetaGraphErrorJson {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
  };
}

async function fetchGrantedPermissions(
  fetchFn: typeof fetch,
  accessToken: string,
  timeoutMs: number
): Promise<string[]> {
  try {
    const res = await fetchFn(`${META_GRAPH_BASE_URL}/me/permissions`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return [];
    }
    const json = (await res.json().catch(() => null)) as {
      data?: Array<{permission?: string; status?: string}>;
    } | null;
    if (!Array.isArray(json?.data)) {
      return [];
    }
    return Array.from(
      new Set(
        json.data
          .filter((item) => item?.status === 'granted' && typeof item.permission === 'string')
          .map((item) => item.permission!.trim())
          .filter(Boolean)
      )
    );
  } catch {
    return [];
  }
}

async function discoverAssignedInstagramAccount(
  fetchFn: typeof fetch,
  accessToken: string,
  grantedScopes: string[],
  timeoutMs: number
): Promise<
  | {ok: true; account: DiscoveredInstagramAccount}
  | {
      ok: false;
      httpStatus: 400 | 502;
      errorCode: string;
      userMessage: string;
    }
> {
  // 1. Primary Unified Login endpoint for Business Integration System User tokens
  const assignedUrl = new URL(`${META_GRAPH_BASE_URL}/me/assigned_instagram_accounts`);
  assignedUrl.searchParams.set('fields', 'id,username,name,profile_picture_url');

  const assignedRes = await fetchFn(assignedUrl.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  const assignedJson = (await assignedRes.json().catch(() => null)) as
    | ({
        data?: Array<{
          id?: string;
          username?: string;
          name?: string;
          profile_picture_url?: string;
        }>;
      } & MetaGraphErrorJson)
    | null;

  if (assignedRes.ok && Array.isArray(assignedJson?.data)) {
    const validAccount = assignedJson.data.find(
      (entry) => typeof entry?.id === 'string' && entry.id.trim().length > 0
    );
    if (validAccount?.id) {
      return {
        ok: true,
        account: {
          id: validAccount.id.trim(),
          username: validAccount.username?.trim() || null,
          name: validAccount.name?.trim() || null,
          profilePictureUrl: validAccount.profile_picture_url?.trim() || null,
          source: 'assigned_instagram_accounts',
        },
      };
    }
  }

  // 2. Fallback ONLY when pages_show_list permission was granted in the Meta configuration
  if (grantedScopes.includes('pages_show_list')) {
    const pagesUrl = new URL(`${META_GRAPH_BASE_URL}/me/accounts`);
    pagesUrl.searchParams.set(
      'fields',
      'id,name,instagram_business_account{id,username,name,profile_picture_url}'
    );

    const pagesRes = await fetchFn(pagesUrl.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    const pagesJson = (await pagesRes.json().catch(() => null)) as
      | ({
          data?: Array<{
            id?: string;
            name?: string;
            instagram_business_account?: {
              id?: string;
              username?: string;
              name?: string;
              profile_picture_url?: string;
            };
          }>;
        } & MetaGraphErrorJson)
      | null;

    if (pagesRes.ok && Array.isArray(pagesJson?.data)) {
      const pageWithIg = pagesJson.data.find(
        (page) =>
          typeof page?.instagram_business_account?.id === 'string' &&
          page.instagram_business_account.id.trim().length > 0
      );
      if (pageWithIg?.instagram_business_account?.id) {
        const ig = pageWithIg.instagram_business_account;
        return {
          ok: true,
          account: {
            id: ig.id!.trim(),
            username: ig.username?.trim() || null,
            name: ig.name?.trim() || null,
            profilePictureUrl: ig.profile_picture_url?.trim() || null,
            source: 'page_instagram_business_account',
          },
        };
      }
    }

    if (!assignedRes.ok && !pagesRes.ok) {
      return {
        ok: false,
        httpStatus: 502,
        errorCode: 'INSTAGRAM_ACCOUNT_DISCOVERY_FAILED',
        userMessage:
          sanitizeMetaErrorReason(
            assignedJson?.error?.message ?? pagesJson?.error?.message
          ) || 'Failed to discover authorized Instagram Business account.',
      };
    }

    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INSTAGRAM_NO_ACCOUNT_ASSIGNED',
      userMessage:
        'No Instagram Professional (Business/Creator) account was shared during Meta authorization. Select your Instagram account and grant access in the Meta dialog, then try again.',
    };
  }

  if (!assignedRes.ok) {
    return {
      ok: false,
      httpStatus: 502,
      errorCode: 'INSTAGRAM_ACCOUNT_DISCOVERY_FAILED',
      userMessage:
        sanitizeMetaErrorReason(assignedJson?.error?.message) ||
        'Failed to retrieve assigned Instagram accounts from Meta Graph API.',
    };
  }

  return {
    ok: false,
    httpStatus: 400,
    errorCode: 'INSTAGRAM_NO_ACCOUNT_ASSIGNED',
    userMessage:
      'No Instagram Professional (Business/Creator) account was shared during Meta authorization. Select your Instagram account and grant asset access in the Meta dialog, then try again.',
  };
}

export async function handleInstagramOAuthCallback(
  input: HandleInstagramCallbackInput,
  options: HandleInstagramCallbackOptions = {}
): Promise<HandleInstagramCallbackResult> {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const defaultFrontendOrigin = resolveSafeFrontendReturnOrigin();

  let stateStore: OAuthStateStore;
  let connectionStore: InstagramConnectionStore;
  try {
    stateStore = options.stateStore ?? getDefaultOAuthStateStore();
    connectionStore =
      options.connectionStore ?? getDefaultInstagramConnectionStore();
  } catch (storeInitError) {
    const appErr = storeInitError instanceof AppError ? storeInitError : null;
    logger.error('Instagram OAuth callback storage initialization failed', {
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
        'Backend storage for Instagram OAuth is unavailable. Verify Firebase Admin Firestore credentials.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  const rawState = input.state?.trim() ?? '';

  // 1. Handle authorization denial / error callback from Meta safely
  if (input.error?.trim() || input.errorCode?.trim() || input.errorMessage?.trim()) {
    let returnOrigin = defaultFrontendOrigin;
    if (rawState && verifySignedStateFormat(rawState).valid) {
      try {
        const consumed = await stateStore.consumeState(sha256Hex(rawState), nowMs);
        if (consumed.status === 'valid') {
          returnOrigin = resolveSafeFrontendReturnOrigin(consumed.record.frontendOrigin);
        }
      } catch {
        // Keep default return origin
      }
    }
    let activeRedirectUri = INSTAGRAM_OAUTH_CALLBACK_PATH;
    try {
      activeRedirectUri = resolveInstagramRedirectUri(input.fallbackRequestOrigin);
    } catch {
      // Keep callback path fallback if public origin is not statically configured
    }
    const rawErrCode = (input.error ?? input.errorCode ?? '').trim().toLowerCase();
    const combinedDesc =
      `${input.errorDescription ?? ''} ${input.errorMessage ?? ''} ${input.errorReason ?? ''} ${input.error ?? ''} ${input.errorCode ?? ''}`.toLowerCase();
    const isAppNotActive =
      combinedDesc.includes('app not active') ||
      combinedDesc.includes('app_not_active') ||
      combinedDesc.includes('app is not active') ||
      combinedDesc.includes('not accessible right now') ||
      combinedDesc.includes('not currently accessible') ||
      rawErrCode === '1349048';
    const isUrlBlocked =
      combinedDesc.includes('url blocked') ||
      combinedDesc.includes('not whitelisted') ||
      combinedDesc.includes('valid oauth redirect uris') ||
      combinedDesc.includes('redirect_uri_not_whitelisted') ||
      rawErrCode === '1349168';
    const errorCode = isAppNotActive
      ? 'META_APP_NOT_ACTIVE'
      : rawErrCode === 'access_denied'
        ? 'OAUTH_ACCESS_DENIED'
        : 'OAUTH_AUTHORIZATION_ERROR';
    const userMessage = isAppNotActive
      ? 'Meta returned "App Not Active" for this Meta App. Switch the Meta App to Live Mode (or add this account under App Roles -> Testers/Developers) and check Pending Actions / Data Use Checkup in Meta App Dashboard.'
      : isUrlBlocked
        ? `URL Blocked: Meta rejected Instagram redirect_uri (${activeRedirectUri}). Add this exact URL to Meta App Dashboard -> Facebook Login for Business -> Settings -> Valid OAuth Redirect URIs, enable Client & Web OAuth Login, and add its domain to App Domains.`
        : sanitizeMetaErrorReason(
            input.errorDescription ?? input.errorMessage ?? input.errorReason ?? input.error
          );
    logger.warn('Instagram OAuth callback returned provider error', {
      errorCode,
      metaErrorCode: input.errorCode?.trim() || null,
      reason: input.errorReason?.trim() || rawErrCode,
      isUrlBlocked,
      redirectUri: activeRedirectUri,
    });
    return {
      ok: false,
      httpStatus: 400,
      errorCode,
      userMessage,
      frontendOrigin: returnOrigin,
    };
  }

  // 2. Validate state format, HMAC signature, expiry, single-use & user binding
  if (!rawState) {
    logger.warn('Instagram OAuth callback missing state parameter', {
      hasCode: Boolean(input.code?.trim()),
      hasProviderError: Boolean(
        input.error?.trim() || input.errorCode?.trim() || input.errorMessage?.trim()
      ),
      deliveryMethod: input.deliveryMethod ?? 'query',
    });
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'OAUTH_STATE_MISSING',
      userMessage:
        'Missing OAuth state parameter. Restart Instagram connection from JEENEX LIVE and finish sign-in in the same browser.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  const verifiedSig = verifySignedStateFormat(rawState);
  if (!verifiedSig.valid || !verifiedSig.expiresAtMs) {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'INVALID_OAUTH_STATE',
      userMessage:
        'Invalid or tampered Instagram OAuth state. Please try connecting again.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  let consumed;
  try {
    consumed = await stateStore.consumeState(sha256Hex(rawState), nowMs);
  } catch (stateErr) {
    const appErr = stateErr instanceof AppError ? stateErr : null;
    logger.error('Instagram OAuth state verification threw error', {
      code: appErr?.code ?? 'OAUTH_STATE_STORE_ERROR',
      message: stateErr instanceof Error ? stateErr.message : 'Unknown error',
    });
    return {
      ok: false,
      httpStatus: 503,
      errorCode: appErr?.code ?? 'OAUTH_STATE_STORE_ERROR',
      userMessage:
        appErr?.message ??
        'Unable to verify Instagram OAuth session state in Firestore. Please try connecting again.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }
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
      userMessage:
        'Instagram OAuth session was not found or has already been used. Please try again.',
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
      userMessage:
        'Meta OAuth credentials (META_APP_ID, META_APP_SECRET, META_LOGIN_CONFIG_ID) are not configured on the backend.',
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

  // 4. Exchange authorization code for Business Integration System User Access Token
  try {
    const tokenUrl = new URL(`${META_GRAPH_BASE_URL}/oauth/access_token`);
    tokenUrl.searchParams.set('client_id', creds.appId);
    tokenUrl.searchParams.set('client_secret', creds.appSecret);
    tokenUrl.searchParams.set('redirect_uri', stateRecord.redirectUri);
    tokenUrl.searchParams.set('code', cleanedCode);

    const tokenRes = await fetchFn(tokenUrl.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });

    const tokenJson = (await tokenRes.json().catch(() => null)) as
      | ({
          access_token?: string;
          token_type?: string;
          expires_in?: number;
        } & MetaGraphErrorJson)
      | null;

    const accessToken = tokenJson?.access_token?.trim();
    if (!tokenRes.ok || !accessToken) {
      logger.warn('Meta Unified Login token exchange failed', {
        userId: stateRecord.userId,
        httpStatus: tokenRes.status,
        metaErrorType: tokenJson?.error?.type ?? null,
        metaErrorCode: tokenJson?.error?.code ?? null,
      });
      return {
        ok: false,
        httpStatus: 502,
        errorCode: 'INSTAGRAM_TOKEN_EXCHANGE_FAILED',
        userMessage:
          sanitizeMetaErrorReason(tokenJson?.error?.message) ||
          'Failed to exchange authorization code for Meta access token.',
        frontendOrigin: returnOrigin,
      };
    }

    const tokenExpiryIso =
      typeof tokenJson?.expires_in === 'number' &&
      Number.isFinite(tokenJson.expires_in) &&
      tokenJson.expires_in > 0
        ? new Date(nowMs + tokenJson.expires_in * 1000).toISOString()
        : null;

    // 5. Discover granted permissions & assigned Instagram Business Account
    const grantedScopes = await fetchGrantedPermissions(fetchFn, accessToken, timeoutMs);
    const discovery = await discoverAssignedInstagramAccount(
      fetchFn,
      accessToken,
      grantedScopes,
      timeoutMs
    );

    if (!discovery.ok) {
      logger.warn('Instagram Unified Login account discovery did not return an account', {
        userId: stateRecord.userId,
        errorCode: discovery.errorCode,
        grantedScopesCount: grantedScopes.length,
      });
      return {
        ok: false,
        httpStatus: discovery.httpStatus,
        errorCode: discovery.errorCode,
        userMessage: discovery.userMessage,
        frontendOrigin: returnOrigin,
      };
    }

    let discovered = discovery.account;

    // Best-effort profile enrichment if username was omitted
    if (!discovered.username) {
      try {
        const profileUrl = new URL(
          `${META_GRAPH_BASE_URL}/${encodeURIComponent(discovered.id)}`
        );
        profileUrl.searchParams.set('fields', 'id,username,name,profile_picture_url');
        const profileRes = await fetchFn(profileUrl.toString(), {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (profileRes.ok) {
          const profileJson = (await profileRes.json().catch(() => null)) as {
            username?: string;
            name?: string;
            profile_picture_url?: string;
          } | null;
          if (profileJson) {
            discovered = {
              ...discovered,
              username: profileJson.username?.trim() || discovered.username,
              name: profileJson.name?.trim() || discovered.name,
              profilePictureUrl:
                profileJson.profile_picture_url?.trim() || discovered.profilePictureUrl,
            };
          }
        }
      } catch {
        // Non-fatal: discovered account ID is already available
      }
    }

    const rawUsername = discovered.username?.replace(/^@+/, '');
    const displayName = discovered.name || null;
    const formattedAccountName = rawUsername
      ? `@${rawUsername}`
      : displayName || discovered.id;

    // 6. Encrypt access token with AES-256-GCM bound via AAD to userId:instagram
    const encryptedAccessToken = encryptToken(accessToken, {
      aad: `${stateRecord.userId}:instagram`,
    });

    await connectionStore.upsertInstagramConnection({
      userId: stateRecord.userId,
      platform: 'instagram',
      accountId: discovered.id,
      accountName: formattedAccountName,
      accountDisplayName: displayName,
      accountType: 'BUSINESS',
      profilePictureUrl: discovered.profilePictureUrl,
      connectionStatus: 'connected',
      encryptedAccessToken,
      tokenType: 'bearer',
      tokenExpiry: tokenExpiryIso,
      grantedScopes,
      apiHost: 'facebook',
      oauthProvider: 'instagram_unified_login',
      connectedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    logger.info('Instagram Unified Login OAuth connected', {
      userId: stateRecord.userId,
      accountId: discovered.id,
      accountName: formattedAccountName,
      discoverySource: discovered.source,
      grantedScopesCount: grantedScopes.length,
    });

    return {
      ok: true,
      httpStatus: 200,
      frontendOrigin: returnOrigin,
      connection: {
        platform: 'instagram',
        accountId: discovered.id,
        accountName: formattedAccountName,
        accountDisplayName: displayName,
        accountType: 'BUSINESS',
        grantedScopes,
        tokenExpiry: tokenExpiryIso,
        apiHost: 'facebook',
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
      userMessage:
        'Network error while completing Instagram authorization. Please try again.',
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
