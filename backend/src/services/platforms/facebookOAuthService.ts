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

export const FACEBOOK_DISCOVERY_SCOPES = ['pages_show_list'] as const;

export const FACEBOOK_PUBLISHING_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
] as const;

export const FACEBOOK_OAUTH_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'publish_video',
] as const;

export type FacebookOAuthScopeMode =
  | 'config'
  | 'full'
  | 'publishing'
  | 'discovery';

export function resolveRequestedFacebookScopes(
  scopeMode?: FacebookOAuthScopeMode
): string[] {
  if (scopeMode === 'config') {
    return [];
  }
  if (scopeMode === 'discovery') {
    return [...FACEBOOK_DISCOVERY_SCOPES];
  }
  if (scopeMode === 'publishing') {
    return [...FACEBOOK_PUBLISHING_SCOPES];
  }
  if (scopeMode === 'full') {
    return [...FACEBOOK_OAUTH_SCOPES];
  }
  const envScopes = getEnv().FACEBOOK_OAUTH_SCOPES;
  if (envScopes && envScopes.length > 0) {
    return [...envScopes];
  }
  return [...FACEBOOK_OAUTH_SCOPES];
}

export const FACEBOOK_OAUTH_CALLBACK_PATH =
  '/api/v1/platforms/facebook/oauth/callback';

const META_GRAPH_VERSION = 'v25.0';
const META_DIALOG_OAUTH_URL = `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth`;
const META_GRAPH_BASE_URL = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

let ephemeralFbStateHmacSecret: Buffer | null = null;

function getFacebookStateHmacSecret(): Buffer {
  const configured = getEnv().TOKEN_ENCRYPTION_KEY?.trim();
  if (configured) {
    return crypto
      .createHash('sha256')
      .update(`facebook:${configured}`, 'utf8')
      .digest();
  }
  if (!ephemeralFbStateHmacSecret) {
    ephemeralFbStateHmacSecret = crypto.randomBytes(32);
  }
  return ephemeralFbStateHmacSecret;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function computeFacebookStateSignature(stateId: string, expiresAtMs: number): string {
  return crypto
    .createHmac('sha256', getFacebookStateHmacSecret())
    .update(`${stateId}.${expiresAtMs}`, 'utf8')
    .digest('base64url');
}

export function verifySignedFacebookStateFormat(rawState: string): {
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
  const expectedSig = computeFacebookStateSignature(stateId, expiresAtMs);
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

export interface FacebookLoginConfigState {
  rawConfigId: string | null;
  usableConfigId: string | null;
  conflictWithMetaLoginConfigId: boolean;
}

export function getFacebookLoginConfigState(): FacebookLoginConfigState {
  const env = getEnv();
  const rawConfigId = env.FACEBOOK_LOGIN_CONFIG_ID?.trim() || null;
  const metaLoginConfigId = env.META_LOGIN_CONFIG_ID?.trim() || null;
  const conflictWithMetaLoginConfigId = Boolean(
    rawConfigId && metaLoginConfigId && rawConfigId === metaLoginConfigId
  );
  return {
    rawConfigId,
    usableConfigId: conflictWithMetaLoginConfigId ? null : rawConfigId,
    conflictWithMetaLoginConfigId,
  };
}

export function getFacebookOAuthCredentials(): {
  appId: string;
  appSecret: string;
  configId: string | null;
  rawConfigId: string | null;
  configIdConflict: boolean;
} | null {
  const env = getEnv();
  const appId = env.META_APP_ID?.trim();
  const appSecret = env.META_APP_SECRET?.trim();
  if (!appId || !appSecret) {
    return null;
  }
  const configState = getFacebookLoginConfigState();
  return {
    appId,
    appSecret,
    configId: configState.usableConfigId,
    rawConfigId: configState.rawConfigId,
    configIdConflict: configState.conflictWithMetaLoginConfigId,
  };
}

export function isFacebookOAuthConfigured(): boolean {
  return Boolean(getFacebookOAuthCredentials());
}

export function resolveFacebookRedirectUri(fallbackRequestOrigin?: string): string {
  const env = getEnv();

  if (env.FACEBOOK_OAUTH_REDIRECT_URI) {
    const parsed = new URL(env.FACEBOOK_OAUTH_REDIRECT_URI);
    if (env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
      throw new AppError(
        'FACEBOOK_OAUTH_REDIRECT_URI must use HTTPS in production.',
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
    return `${parsedBase.origin}${FACEBOOK_OAUTH_CALLBACK_PATH}`;
  }

  if (fallbackRequestOrigin) {
    const parsedFallback = new URL(fallbackRequestOrigin);
    if (env.NODE_ENV === 'production' && parsedFallback.protocol !== 'https:') {
      throw new AppError(
        'Backend public HTTPS URL is required in production (set BACKEND_URL or FACEBOOK_OAUTH_REDIRECT_URI).',
        {
          statusCode: 500,
          code: 'OAUTH_REDIRECT_URI_NOT_CONFIGURED',
          expose: true,
        }
      );
    }
    return `${parsedFallback.origin}${FACEBOOK_OAUTH_CALLBACK_PATH}`;
  }

  if (env.NODE_ENV === 'production') {
    throw new AppError(
      'Backend public HTTPS URL is not configured (set BACKEND_URL or FACEBOOK_OAUTH_REDIRECT_URI).',
      {
        statusCode: 503,
        code: 'OAUTH_REDIRECT_URI_NOT_CONFIGURED',
        expose: true,
      }
    );
  }

  return `http://127.0.0.1:${env.PORT}${FACEBOOK_OAUTH_CALLBACK_PATH}`;
}

export interface FacebookDiscoveredPageRecord {
  pageId: string;
  pageName: string;
  pictureUrl: string | null;
  link: string | null;
  tasks: string[];
  encryptedAccessToken: string;
}

export interface FacebookPublicPageItem {
  pageId: string;
  pageName: string;
  pictureUrl: string | null;
  link: string | null;
  tasks: string[];
  isSelected: boolean;
}

export interface FacebookConnectionRecord {
  userId: string;
  platform: 'facebook';
  accountId: string;
  accountName: string;
  accountDisplayName: string | null;
  pageUrl: string | null;
  profilePictureUrl: string | null;
  connectionStatus: 'connected' | 'disconnected' | 'expired';
  encryptedAccessToken: string | null;
  encryptedUserAccessToken: string | null;
  pages: FacebookDiscoveredPageRecord[];
  tokenType: 'bearer';
  tokenExpiry: string | null;
  grantedScopes: string[];
  oauthProvider: 'facebook_page_oauth';
  connectedAt: string | null;
  disconnectedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FacebookConnectionStore {
  getFacebookConnectionRecord(userId: string): Promise<FacebookConnectionRecord | null>;
  upsertFacebookConnection(record: FacebookConnectionRecord): Promise<void>;
  selectActiveFacebookPage(
    userId: string,
    page: {
      pageId: string;
      pageName: string;
      pageUrl: string | null;
      profilePictureUrl: string | null;
      encryptedAccessToken: string;
      updatedAt: string;
    }
  ): Promise<void>;
  markFacebookConnectionExpired(userId: string, nowIso: string): Promise<void>;
  disconnectFacebookConnection(userId: string, nowIso: string): Promise<{
    hadConnection: boolean;
    encryptedUserTokenToRevoke: string | null;
  }>;
  getFacebookConnectionSummary(userId: string): Promise<PlatformConnectionSummary>;
}

export interface FacebookConnectionSummaryInput {
  accountId?: string | null;
  accountName?: string | null;
  profilePictureUrl?: string | null;
  pages?: Array<{pageId?: string}> | null;
  connectionStatus?: string;
  encryptedAccessToken?: string | null;
  tokenExpiry?: string | null;
  grantedScopes?: string[];
}

export function buildFacebookConnectionSummary(
  data: Partial<FacebookConnectionRecord> | FacebookConnectionSummaryInput | undefined | null
): PlatformConnectionSummary {
  const configured = isFacebookOAuthConfigured();
  const rawExpiry = typeof data?.tokenExpiry === 'string' ? data.tokenExpiry : null;
  const expiryMs = rawExpiry ? Date.parse(rawExpiry) : Number.NaN;
  const isExpired =
    data?.connectionStatus === 'expired' ||
    (!Number.isNaN(expiryMs) && expiryMs <= Date.now());
  const isConnected = Boolean(
    data &&
      data.connectionStatus === 'connected' &&
      data.encryptedAccessToken &&
      !isExpired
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
  const hasPublishPosts = isConnected && grantedScopes.includes('pages_manage_posts');
  const hasLiveScope = isConnected && grantedScopes.includes('publish_video');

  let note: string;
  if (isConnected) {
    if (grantedScopes.length === 0) {
      note = `Facebook Page connected (${accountName ?? 'Page'}), but Meta did not confirm any granted permissions (/me/permissions). Reconnect and approve Page permissions before publishing or going live.`;
    } else if (!hasPublishPosts) {
      note = `Facebook Page connected (${accountName ?? 'Page'}) for discovery only (${grantedScopes.join(', ')}) — missing pages_manage_posts. Video & Reels publishing requires Meta App approval or FACEBOOK_LOGIN_CONFIG_ID.`;
    } else if (!hasLiveScope) {
      note = `Facebook Page connected (${accountName ?? 'Page'}) for Video & Reels. Facebook Live requires publish_video approval in Meta App Dashboard.`;
    } else {
      note = `Facebook Page connected (${accountName ?? 'Page'}) with Video, Reels & Live permissions.`;
    }
  } else if (isExpired) {
    note =
      'Facebook Page OAuth session expired or was revoked. Reconnect your Facebook Page.';
  } else if (configured) {
    note = 'Meta Graph API is configured; authorize a Facebook Page via Meta OAuth.';
  } else {
    note =
      'Configure META_APP_ID and META_APP_SECRET on the backend to enable Facebook Page connection and publishing.';
  }

  return {
    platform: 'facebook',
    accountId:
      isConnected && typeof data?.accountId === 'string' ? data.accountId : null,
    accountName,
    profilePictureUrl:
      isConnected && typeof data?.profilePictureUrl === 'string'
        ? data.profilePictureUrl
        : null,
    pageCount: isConnected && Array.isArray(data?.pages) ? data.pages.length : 0,
    connectionStatus: isConnected
      ? 'connected'
      : isExpired
        ? 'expired'
        : configured
          ? 'disconnected'
          : 'integration_pending',
    apiConfigured: configured,
    requiredScopes: resolveRequestedFacebookScopes(),
    ...(isConnected ? {grantedScopes} : {}),
    note,
  };
}

export class InMemoryFacebookConnectionStore implements FacebookConnectionStore {
  public connections = new Map<string, FacebookConnectionRecord>();
  public audits: Array<{
    userId: string;
    action: string;
    metadata: Record<string, unknown>;
  }> = [];

  async getFacebookConnectionRecord(
    userId: string
  ): Promise<FacebookConnectionRecord | null> {
    const rec = this.connections.get(`${userId}_facebook`);
    return rec
      ? {
          ...rec,
          pages: rec.pages.map((p) => ({...p, tasks: [...p.tasks]})),
        }
      : null;
  }

  async upsertFacebookConnection(record: FacebookConnectionRecord): Promise<void> {
    const docId = `${record.userId}_facebook`;
    const existing = this.connections.get(docId);
    const createdAt = existing?.createdAt ?? record.createdAt;
    this.connections.set(docId, {
      ...record,
      pages: record.pages.map((p) => ({...p, tasks: [...p.tasks]})),
      createdAt,
      disconnectedAt: null,
    });
    this.audits.push({
      userId: record.userId,
      action: 'FACEBOOK_OAUTH_CONNECTED',
      metadata: {
        accountId: record.accountId,
        accountName: record.accountName,
        pagesCount: record.pages.length,
        grantedScopes: record.grantedScopes,
      },
    });
  }

  async selectActiveFacebookPage(
    userId: string,
    page: {
      pageId: string;
      pageName: string;
      pageUrl: string | null;
      profilePictureUrl: string | null;
      encryptedAccessToken: string;
      updatedAt: string;
    }
  ): Promise<void> {
    const docId = `${userId}_facebook`;
    const existing = this.connections.get(docId);
    if (!existing) return;
    this.connections.set(docId, {
      ...existing,
      accountId: page.pageId,
      accountName: page.pageName,
      accountDisplayName: page.pageName,
      pageUrl: page.pageUrl,
      profilePictureUrl: page.profilePictureUrl,
      encryptedAccessToken: page.encryptedAccessToken,
      connectionStatus: 'connected',
      updatedAt: page.updatedAt,
    });
    this.audits.push({
      userId,
      action: 'FACEBOOK_PAGE_SELECTED',
      metadata: {
        pageId: page.pageId,
        pageName: page.pageName,
      },
    });
  }

  async markFacebookConnectionExpired(userId: string, nowIso: string): Promise<void> {
    const docId = `${userId}_facebook`;
    const existing = this.connections.get(docId);
    if (!existing) return;
    this.connections.set(docId, {
      ...existing,
      connectionStatus: 'expired',
      updatedAt: nowIso,
    });
  }

  async disconnectFacebookConnection(
    userId: string,
    nowIso: string
  ): Promise<{hadConnection: boolean; encryptedUserTokenToRevoke: string | null}> {
    const docId = `${userId}_facebook`;
    const existing = this.connections.get(docId);
    const hadConnection = Boolean(existing && existing.connectionStatus === 'connected');
    const encryptedUserTokenToRevoke =
      existing?.encryptedUserAccessToken ?? existing?.encryptedAccessToken ?? null;

    this.connections.set(docId, {
      userId,
      platform: 'facebook',
      accountId: '',
      accountName: '',
      accountDisplayName: null,
      pageUrl: null,
      profilePictureUrl: null,
      connectionStatus: 'disconnected',
      encryptedAccessToken: null,
      encryptedUserAccessToken: null,
      pages: [],
      tokenType: 'bearer',
      tokenExpiry: null,
      grantedScopes: [],
      oauthProvider: 'facebook_page_oauth',
      connectedAt: null,
      disconnectedAt: nowIso,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    });
    this.audits.push({
      userId,
      action: 'FACEBOOK_OAUTH_DISCONNECTED',
      metadata: {hadConnection},
    });
    return {hadConnection, encryptedUserTokenToRevoke};
  }

  async getFacebookConnectionSummary(
    userId: string
  ): Promise<PlatformConnectionSummary> {
    const rec = this.connections.get(`${userId}_facebook`);
    return buildFacebookConnectionSummary(rec);
  }
}

export class FirestoreFacebookConnectionStore implements FacebookConnectionStore {
  async getFacebookConnectionRecord(
    userId: string
  ): Promise<FacebookConnectionRecord | null> {
    const db = getFirebaseAdminDb();
    const doc = await db
      .collection('platform_connections')
      .doc(`${userId}_facebook`)
      .get();
    if (doc.exists) {
      return (doc.data() as FacebookConnectionRecord) ?? null;
    }
    try {
      const querySnap = await db
        .collection('platform_connections')
        .where('userId', '==', userId)
        .where('platform', '==', 'facebook')
        .limit(1)
        .get();
      const first = querySnap.docs[0];
      return first ? (first.data() as FacebookConnectionRecord) : null;
    } catch (legacyErr) {
      logger.warn('Legacy Facebook connection query failed; deterministic doc was absent', {
        userId,
        message: legacyErr instanceof Error ? legacyErr.message : 'Unknown Firestore error',
      });
      return null;
    }
  }

  async upsertFacebookConnection(record: FacebookConnectionRecord): Promise<void> {
    const db = getFirebaseAdminDb();
    const docRef = db.collection('platform_connections').doc(`${record.userId}_facebook`);
    const existingSnap = await docRef.get();
    const existingData = existingSnap.exists
      ? (existingSnap.data() as Partial<FacebookConnectionRecord> | undefined)
      : undefined;
    const createdAt =
      typeof existingData?.createdAt === 'string'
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
        action: 'FACEBOOK_OAUTH_CONNECTED',
        timestamp: record.updatedAt,
        metadata: {
          accountId: record.accountId,
          accountName: record.accountName,
          pagesCount: record.pages.length,
          grantedScopes: record.grantedScopes,
        },
      });
    } catch (auditErr) {
      logger.warn('Failed to write FACEBOOK_OAUTH_CONNECTED audit log (non-fatal)', {
        userId: record.userId,
        message: auditErr instanceof Error ? auditErr.message : 'Unknown Firestore error',
      });
    }
  }

  async selectActiveFacebookPage(
    userId: string,
    page: {
      pageId: string;
      pageName: string;
      pageUrl: string | null;
      profilePictureUrl: string | null;
      encryptedAccessToken: string;
      updatedAt: string;
    }
  ): Promise<void> {
    const db = getFirebaseAdminDb();
    await db
      .collection('platform_connections')
      .doc(`${userId}_facebook`)
      .set(
        {
          accountId: page.pageId,
          accountName: page.pageName,
          accountDisplayName: page.pageName,
          pageUrl: page.pageUrl,
          profilePictureUrl: page.profilePictureUrl,
          encryptedAccessToken: page.encryptedAccessToken,
          connectionStatus: 'connected',
          updatedAt: page.updatedAt,
        },
        {merge: true}
      );

    try {
      await db.collection('audit_logs').add({
        userId,
        action: 'FACEBOOK_PAGE_SELECTED',
        timestamp: page.updatedAt,
        metadata: {
          pageId: page.pageId,
          pageName: page.pageName,
        },
      });
    } catch (auditErr) {
      logger.warn('Failed to write FACEBOOK_PAGE_SELECTED audit log (non-fatal)', {
        userId,
        message: auditErr instanceof Error ? auditErr.message : 'Unknown Firestore error',
      });
    }
  }

  async markFacebookConnectionExpired(userId: string, nowIso: string): Promise<void> {
    const db = getFirebaseAdminDb();
    await db
      .collection('platform_connections')
      .doc(`${userId}_facebook`)
      .set(
        {
          connectionStatus: 'expired',
          updatedAt: nowIso,
        },
        {merge: true}
      );
  }

  async disconnectFacebookConnection(
    userId: string,
    nowIso: string
  ): Promise<{hadConnection: boolean; encryptedUserTokenToRevoke: string | null}> {
    const db = getFirebaseAdminDb();
    const deterministicRef = db
      .collection('platform_connections')
      .doc(`${userId}_facebook`);
    const existingSnap = await deterministicRef.get();
    const existingData = existingSnap.exists
      ? (existingSnap.data() as Partial<FacebookConnectionRecord> | undefined)
      : undefined;
    const hadConnection = Boolean(
      existingData && existingData.connectionStatus === 'connected'
    );
    const encryptedUserTokenToRevoke =
      existingData?.encryptedUserAccessToken ??
      existingData?.encryptedAccessToken ??
      null;

    await deterministicRef.set(
      {
        userId,
        platform: 'facebook',
        accountId: null,
        accountName: null,
        accountDisplayName: null,
        pageUrl: null,
        profilePictureUrl: null,
        connectionStatus: 'disconnected',
        encryptedAccessToken: null,
        encryptedUserAccessToken: null,
        pages: [],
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
        action: 'FACEBOOK_OAUTH_DISCONNECTED',
        timestamp: nowIso,
        metadata: {hadConnection},
      });
    } catch (auditErr) {
      logger.warn('Failed to write FACEBOOK_OAUTH_DISCONNECTED audit log (non-fatal)', {
        userId,
        message: auditErr instanceof Error ? auditErr.message : 'Unknown Firestore error',
      });
    }

    return {hadConnection, encryptedUserTokenToRevoke};
  }

  async getFacebookConnectionSummary(
    userId: string
  ): Promise<PlatformConnectionSummary> {
    const rec = await this.getFacebookConnectionRecord(userId);
    return buildFacebookConnectionSummary(rec);
  }
}

const fallbackInMemoryFacebookStore = new InMemoryFacebookConnectionStore();

export function getDefaultFacebookConnectionStore(): FacebookConnectionStore {
  if (getFirebaseAdminStatus().firestoreReady) {
    return new FirestoreFacebookConnectionStore();
  }
  assertFirestoreReadyInProduction();
  return fallbackInMemoryFacebookStore;
}

export interface StartFacebookOAuthInput {
  userId: string;
  requestedFrontendOrigin?: string | null;
  fallbackRequestOrigin?: string;
  scopeMode?: FacebookOAuthScopeMode;
}

export interface StartFacebookOAuthOptions {
  stateStore?: OAuthStateStore;
  nowMs?: number;
}

export interface StartFacebookOAuthResult {
  authorizeUrl: string;
  redirectUri: string;
  expiresAt: string;
  scopes: string[];
  state: string;
  usingConfigId: boolean;
  effectiveMode: FacebookOAuthScopeMode;
}

export async function startFacebookOAuthFlow(
  input: StartFacebookOAuthInput,
  options: StartFacebookOAuthOptions = {}
): Promise<StartFacebookOAuthResult> {
  const creds = getFacebookOAuthCredentials();
  if (!creds) {
    throw new AppError(
      'Meta OAuth credentials (META_APP_ID and META_APP_SECRET) are not configured on the backend.',
      {
        statusCode: 503,
        code: 'FACEBOOK_OAUTH_NOT_CONFIGURED',
        expose: true,
      }
    );
  }

  const wantsBusinessConfig =
    input.scopeMode === 'config' || (!input.scopeMode && Boolean(creds.rawConfigId));

  if (wantsBusinessConfig && creds.configIdConflict) {
    throw new AppError(
      'FACEBOOK_LOGIN_CONFIG_ID is set to the same ID as META_LOGIN_CONFIG_ID (Instagram Unified Login). Create a separate Facebook Login for Business Configuration ID for Facebook Pages in Meta App Dashboard — never reuse the Instagram Configuration ID.',
      {
        statusCode: 400,
        code: 'FACEBOOK_CONFIG_ID_CONFLICT',
        expose: true,
      }
    );
  }

  if (input.scopeMode === 'config' && !creds.configId) {
    throw new AppError(
      'FACEBOOK_LOGIN_CONFIG_ID is not configured on the backend. Create a Facebook Login for Business configuration for Facebook Pages in Meta App Dashboard or connect using Page Discovery / Video & Reels scopes.',
      {
        statusCode: 503,
        code: 'FACEBOOK_LOGIN_CONFIG_NOT_CONFIGURED',
        expose: true,
      }
    );
  }

  if (!isTokenEncryptionConfigured()) {
    throw new AppError(
      'TOKEN_ENCRYPTION_KEY is not configured on the backend, so Facebook Page OAuth tokens cannot be encrypted safely.',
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
  const redirectUri = resolveFacebookRedirectUri(input.fallbackRequestOrigin);
  const frontendOrigin = resolveSafeFrontendReturnOrigin(input.requestedFrontendOrigin);

  const stateId = crypto.randomBytes(24).toString('base64url');
  const signature = computeFacebookStateSignature(stateId, expiresAtMs);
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

  const useConfigId =
    Boolean(creds.configId) &&
    (input.scopeMode === 'config' || !input.scopeMode);
  const effectiveMode: FacebookOAuthScopeMode = useConfigId
    ? 'config'
    : input.scopeMode ?? 'full';
  const requestedScopes = useConfigId
    ? []
    : resolveRequestedFacebookScopes(input.scopeMode);

  const authorizeUrl = new URL(META_DIALOG_OAUTH_URL);
  authorizeUrl.searchParams.set('client_id', creds.appId);
  authorizeUrl.searchParams.set('redirect_uri', redirectUri);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('state', state);

  if (useConfigId && creds.configId) {
    authorizeUrl.searchParams.set('config_id', creds.configId);
  } else {
    authorizeUrl.searchParams.set('scope', requestedScopes.join(','));
    authorizeUrl.searchParams.set('auth_type', 'rerequest');
  }

  return {
    authorizeUrl: authorizeUrl.toString(),
    redirectUri,
    expiresAt: expiresAtIso,
    scopes: requestedScopes,
    state,
    usingConfigId: useConfigId,
    effectiveMode,
  };
}

export interface HandleFacebookCallbackInput {
  code?: string;
  state?: string;
  error?: string;
  errorReason?: string;
  errorDescription?: string;
}

export interface HandleFacebookCallbackOptions {
  stateStore?: OAuthStateStore;
  connectionStore?: FacebookConnectionStore;
  fetchFn?: typeof fetch;
  nowMs?: number;
  timeoutMs?: number;
}

export type HandleFacebookCallbackResult =
  | {
      ok: true;
      httpStatus: 200;
      frontendOrigin: string;
      connection: {
        platform: 'facebook';
        accountId: string;
        accountName: string;
        pageUrl: string | null;
        profilePictureUrl: string | null;
        grantedScopes: string[];
        pages: FacebookPublicPageItem[];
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
    return 'Facebook Page authorization was cancelled or rejected.';
  }
  return cleaned.slice(0, 180);
}

interface MetaGraphErrorJson {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
  };
}

interface MetaPermissionsResponse {
  data?: Array<{permission?: string; status?: string}>;
}

interface MetaAccountsResponse extends MetaGraphErrorJson {
  data?: Array<{
    id?: string;
    name?: string;
    access_token?: string;
    link?: string;
    tasks?: string[];
    picture?: {
      data?: {
        url?: string;
      };
    };
  }>;
}

async function fetchFacebookPermissions(
  fetchFn: typeof fetch,
  accessToken: string,
  timeoutMs: number
): Promise<{ok: boolean; granted: string[]; declined: string[]}> {
  try {
    const res = await fetchFn(`${META_GRAPH_BASE_URL}/me/permissions`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return {ok: false, granted: [], declined: []};
    }
    const json = (await res.json().catch(() => null)) as MetaPermissionsResponse | null;
    if (!Array.isArray(json?.data)) {
      return {ok: false, granted: [], declined: []};
    }
    const granted: string[] = [];
    const declined: string[] = [];
    for (const item of json.data) {
      const perm = item.permission?.trim();
      if (!perm) continue;
      if (item.status === 'granted') granted.push(perm);
      else if (item.status === 'declined') declined.push(perm);
    }
    return {
      ok: true,
      granted: Array.from(new Set(granted)),
      declined: Array.from(new Set(declined)),
    };
  } catch {
    return {ok: false, granted: [], declined: []};
  }
}

async function exchangeForLongLivedUserToken(
  fetchFn: typeof fetch,
  creds: {appId: string; appSecret: string},
  shortLivedToken: string,
  timeoutMs: number
): Promise<string> {
  try {
    const exchangeUrl = new URL(`${META_GRAPH_BASE_URL}/oauth/access_token`);
    exchangeUrl.searchParams.set('grant_type', 'fb_exchange_token');
    exchangeUrl.searchParams.set('client_id', creds.appId);
    exchangeUrl.searchParams.set('client_secret', creds.appSecret);
    exchangeUrl.searchParams.set('fb_exchange_token', shortLivedToken);

    const res = await fetchFn(exchangeUrl.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return shortLivedToken;
    }
    const json = (await res.json().catch(() => null)) as {access_token?: string} | null;
    return json?.access_token?.trim() || shortLivedToken;
  } catch {
    return shortLivedToken;
  }
}

export async function handleFacebookOAuthCallback(
  input: HandleFacebookCallbackInput,
  options: HandleFacebookCallbackOptions = {}
): Promise<HandleFacebookCallbackResult> {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const defaultFrontendOrigin = resolveSafeFrontendReturnOrigin();

  let stateStore: OAuthStateStore;
  let connectionStore: FacebookConnectionStore;
  try {
    stateStore = options.stateStore ?? getDefaultOAuthStateStore();
    connectionStore =
      options.connectionStore ?? getDefaultFacebookConnectionStore();
  } catch (storeInitError) {
    const appErr = storeInitError instanceof AppError ? storeInitError : null;
    logger.error('Facebook OAuth callback storage initialization failed', {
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
        'Backend storage for Facebook OAuth is unavailable. Verify Firebase Admin Firestore credentials.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  const rawState = input.state?.trim() ?? '';

  if (input.error?.trim()) {
    let returnOrigin = defaultFrontendOrigin;
    if (rawState && verifySignedFacebookStateFormat(rawState).valid) {
      try {
        const consumed = await stateStore.consumeState(sha256Hex(rawState), nowMs);
        if (consumed.status === 'valid') {
          returnOrigin = resolveSafeFrontendReturnOrigin(consumed.record.frontendOrigin);
        }
      } catch {
        // Keep default return origin
      }
    }
    const rawErrCode = input.error.trim().toLowerCase();
    const combinedDesc = `${input.errorDescription ?? ''} ${input.errorReason ?? ''} ${input.error}`.toLowerCase();
    const isInvalidScope =
      combinedDesc.includes('invalid scope') || combinedDesc.includes('invalid_scope');
    const isDomainBlocked =
      combinedDesc.includes('domain not included') ||
      combinedDesc.includes("can't load url") ||
      combinedDesc.includes('app domains') ||
      combinedDesc.includes('redirect_uri');
    const errorCode = isInvalidScope
      ? 'FACEBOOK_INVALID_SCOPES'
      : isDomainBlocked
        ? 'FACEBOOK_APP_DOMAIN_OR_REDIRECT_ERROR'
        : rawErrCode === 'access_denied'
          ? 'OAUTH_ACCESS_DENIED'
          : 'OAUTH_AUTHORIZATION_ERROR';
    const userMessage = isInvalidScope
      ? `Meta rejected requested Facebook scopes (${sanitizeMetaErrorReason(
          input.errorDescription ?? input.errorReason ?? input.error
        )}). Try Page Discovery Only (pages_show_list) to verify Page access, or configure a dedicated Facebook Login for Business Configuration ID (FACEBOOK_LOGIN_CONFIG_ID) after enabling Manage everything on your Page in Meta App Dashboard.`
      : isDomainBlocked
        ? `Meta rejected the OAuth domain or redirect URL (${sanitizeMetaErrorReason(
            input.errorDescription ?? input.errorReason ?? input.error
          )}). Add jeenex-live-docker.onrender.com and jeenex-live.onrender.com to Meta App Settings -> Basic -> App Domains.`
        : sanitizeMetaErrorReason(
            input.errorDescription ?? input.errorReason ?? input.error
          );
    logger.warn('Facebook OAuth callback returned provider error', {
      errorCode,
      reason: input.errorReason?.trim() || rawErrCode,
    });
    return {
      ok: false,
      httpStatus: 400,
      errorCode,
      userMessage,
      frontendOrigin: returnOrigin,
    };
  }

  if (!rawState) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'OAUTH_STATE_MISSING',
      userMessage:
        'Missing OAuth state parameter. Restart Facebook Page connection from JEENEX LIVE.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  const verifiedSig = verifySignedFacebookStateFormat(rawState);
  if (!verifiedSig.valid || !verifiedSig.expiresAtMs) {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'INVALID_OAUTH_STATE',
      userMessage:
        'Invalid or tampered Facebook OAuth state. Please try connecting again.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }

  let consumed;
  try {
    consumed = await stateStore.consumeState(sha256Hex(rawState), nowMs);
  } catch (stateErr) {
    const appErr = stateErr instanceof AppError ? stateErr : null;
    logger.error('Facebook OAuth state verification threw error', {
      code: appErr?.code ?? 'OAUTH_STATE_STORE_ERROR',
      message: stateErr instanceof Error ? stateErr.message : 'Unknown error',
    });
    return {
      ok: false,
      httpStatus: 503,
      errorCode: appErr?.code ?? 'OAUTH_STATE_STORE_ERROR',
      userMessage:
        appErr?.message ??
        'Unable to verify Facebook OAuth session state in Firestore. Please try connecting again.',
      frontendOrigin: defaultFrontendOrigin,
    };
  }
  if (consumed.status !== 'valid') {
    return {
      ok: false,
      httpStatus: 401,
      errorCode:
        consumed.status === 'expired' ? 'OAUTH_STATE_EXPIRED' : 'INVALID_OAUTH_STATE',
      userMessage:
        consumed.status === 'expired'
          ? 'Facebook OAuth session expired. Please start the connection again.'
          : 'Facebook OAuth session was not found or already used. Please try again.',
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

  const cleanedCode = (input.code ?? '').trim().replace(/#_$/, '');
  if (!cleanedCode) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'OAUTH_CODE_MISSING',
      userMessage: 'Facebook authorization code is missing from callback.',
      frontendOrigin: returnOrigin,
    };
  }

  const creds = getFacebookOAuthCredentials();
  if (!creds) {
    return {
      ok: false,
      httpStatus: 503,
      errorCode: 'FACEBOOK_OAUTH_NOT_CONFIGURED',
      userMessage:
        'Meta OAuth credentials (META_APP_ID and META_APP_SECRET) are not configured on the backend.',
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

    const shortLivedUserToken = tokenJson?.access_token?.trim();
    if (!tokenRes.ok || !shortLivedUserToken) {
      logger.warn('Facebook OAuth token exchange failed', {
        userId: stateRecord.userId,
        httpStatus: tokenRes.status,
        metaErrorCode: tokenJson?.error?.code ?? null,
      });
      return {
        ok: false,
        httpStatus: 502,
        errorCode: 'FACEBOOK_TOKEN_EXCHANGE_FAILED',
        userMessage:
          sanitizeMetaErrorReason(tokenJson?.error?.message) ||
          'Failed to exchange Facebook authorization code for access token.',
        frontendOrigin: returnOrigin,
      };
    }

    const userAccessToken = await exchangeForLongLivedUserToken(
      fetchFn,
      creds,
      shortLivedUserToken,
      timeoutMs
    );

    const perms = await fetchFacebookPermissions(fetchFn, userAccessToken, timeoutMs);
    if (!perms.ok) {
      logger.warn('Facebook /me/permissions lookup did not succeed; treating granted scopes as unconfirmed', {
        userId: stateRecord.userId,
      });
    }
    const declinedPageDiscovery = perms.declined.includes('pages_show_list');
    const declinedAllPublishing =
      !perms.granted.includes('pages_show_list') &&
      perms.declined.some((p) =>
        ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'].includes(p)
      );
    if (declinedPageDiscovery || declinedAllPublishing) {
      const declinedList = perms.declined.filter((p) =>
        ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'].includes(p)
      );
      return {
        ok: false,
        httpStatus: 400,
        errorCode: 'FACEBOOK_PERMISSIONS_DECLINED',
        userMessage: `Required Facebook Page permissions were declined (${declinedList.join(', ')}). Approve Page access and try connecting again.`,
        frontendOrigin: returnOrigin,
      };
    }

    const fetchManagedPages = async (fields: string) => {
      const url = new URL(`${META_GRAPH_BASE_URL}/me/accounts`);
      url.searchParams.set('fields', fields);
      const res = await fetchFn(url.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${userAccessToken}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = (await res.json().catch(() => null)) as MetaAccountsResponse | null;
      return {res, json};
    };

    let {res: accountsRes, json: accountsJson} = await fetchManagedPages(
      'id,name,access_token,picture{url},link,tasks'
    );
    if (!accountsRes.ok && accountsRes.status === 400) {
      logger.warn('Extended /me/accounts fields failed; retrying with minimal discovery fields', {
        userId: stateRecord.userId,
        metaErrorCode: accountsJson?.error?.code ?? null,
      });
      ({res: accountsRes, json: accountsJson} = await fetchManagedPages(
        'id,name,access_token'
      ));
    }

    if (!accountsRes.ok) {
      logger.warn('Facebook Page discovery failed', {
        userId: stateRecord.userId,
        httpStatus: accountsRes.status,
        metaErrorCode: accountsJson?.error?.code ?? null,
      });
      return {
        ok: false,
        httpStatus: 502,
        errorCode: 'FACEBOOK_PAGE_DISCOVERY_FAILED',
        userMessage:
          sanitizeMetaErrorReason(accountsJson?.error?.message) ||
          'Failed to list managed Facebook Pages from Meta Graph API.',
        frontendOrigin: returnOrigin,
      };
    }

    const rawPages = Array.isArray(accountsJson?.data) ? accountsJson.data : [];
    const discoveredPages: FacebookDiscoveredPageRecord[] = [];
    for (const rawPage of rawPages) {
      const pageId = rawPage.id?.trim();
      const pageToken = rawPage.access_token?.trim();
      if (!pageId || !pageToken) continue;
      const pageName = rawPage.name?.trim() || `Facebook Page ${pageId}`;
      const tasks = Array.isArray(rawPage.tasks)
        ? rawPage.tasks.map((t) => String(t).trim()).filter(Boolean)
        : [];
      discoveredPages.push({
        pageId,
        pageName,
        pictureUrl: rawPage.picture?.data?.url?.trim() || null,
        link: rawPage.link?.trim() || `https://www.facebook.com/${encodeURIComponent(pageId)}`,
        tasks,
        encryptedAccessToken: encryptToken(pageToken, {
          aad: `${stateRecord.userId}:facebook:page:${pageId}`,
        }),
      });
    }

    if (discoveredPages.length === 0) {
      return {
        ok: false,
        httpStatus: 400,
        errorCode: 'FACEBOOK_NO_PAGES_FOUND',
        userMessage:
          rawPages.length > 0
            ? 'Facebook Pages were listed, but Meta did not return a Page access token. Re-open Meta Login, opt into your managed Facebook Page, and ensure your Facebook account has Page task access.'
            : 'No Facebook Page with access was found on this account. Create or select a Facebook Page and grant access in Meta Login, then try again.',
        frontendOrigin: returnOrigin,
      };
    }

    const activePage =
      discoveredPages.find(
        (p) =>
          p.tasks.length === 0 ||
          p.tasks.includes('CREATE_CONTENT') ||
          p.tasks.includes('MANAGE')
      ) ?? discoveredPages[0]!;

    const activeRawPageToken = decryptToken(activePage.encryptedAccessToken, {
      aad: `${stateRecord.userId}:facebook:page:${activePage.pageId}`,
    });
    const encryptedActivePageToken = encryptToken(activeRawPageToken, {
      aad: `${stateRecord.userId}:facebook`,
    });
    const encryptedUserAccessToken = encryptToken(userAccessToken, {
      aad: `${stateRecord.userId}:facebook:user`,
    });

    // Strictly record only permissions confirmed by Meta /me/permissions; never assume unverified scopes.
    const grantedScopes = perms.granted;

    try {
      await connectionStore.upsertFacebookConnection({
        userId: stateRecord.userId,
        platform: 'facebook',
        accountId: activePage.pageId,
        accountName: activePage.pageName,
        accountDisplayName: activePage.pageName,
        pageUrl: activePage.link,
        profilePictureUrl: activePage.pictureUrl,
        connectionStatus: 'connected',
        encryptedAccessToken: encryptedActivePageToken,
        encryptedUserAccessToken,
        pages: discoveredPages,
        tokenType: 'bearer',
        tokenExpiry: null,
        grantedScopes,
        oauthProvider: 'facebook_page_oauth',
        connectedAt: nowIso,
        disconnectedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    } catch (persistError) {
      logger.error('Facebook OAuth failed persisting connection record', {
        userId: stateRecord.userId,
        message:
          persistError instanceof Error ? persistError.message : 'Unknown DB error',
      });
      return {
        ok: false,
        httpStatus: 503,
        errorCode: 'OAUTH_PERSISTENCE_FAILED',
        userMessage:
          'Facebook authorization succeeded, but the backend could not save your Page connection to Firestore. Verify Firebase Admin credentials and Firestore permissions.',
        frontendOrigin: returnOrigin,
      };
    }

    logger.info('Facebook Page OAuth connected', {
      userId: stateRecord.userId,
      pageId: activePage.pageId,
      pageName: activePage.pageName,
      pagesCount: discoveredPages.length,
    });

    const publicPages: FacebookPublicPageItem[] = discoveredPages.map((p) => ({
      pageId: p.pageId,
      pageName: p.pageName,
      pictureUrl: p.pictureUrl,
      link: p.link,
      tasks: p.tasks,
      isSelected: p.pageId === activePage.pageId,
    }));

    return {
      ok: true,
      httpStatus: 200,
      frontendOrigin: returnOrigin,
      connection: {
        platform: 'facebook',
        accountId: activePage.pageId,
        accountName: activePage.pageName,
        pageUrl: activePage.link,
        profilePictureUrl: activePage.pictureUrl,
        grantedScopes,
        pages: publicPages,
      },
    };
  } catch (error) {
    logger.error('Facebook OAuth callback unexpected error', {
      userId: stateRecord.userId,
      message: error instanceof Error ? error.message : 'Unknown error',
    });
    return {
      ok: false,
      httpStatus: 502,
      errorCode: 'FACEBOOK_OAUTH_NETWORK_ERROR',
      userMessage:
        'Network error while completing Facebook Page authorization. Please try again.',
      frontendOrigin: returnOrigin,
    };
  }
}

export async function listUserFacebookPages(
  userId: string,
  options: {connectionStore?: FacebookConnectionStore} = {}
): Promise<{
  connectionStatus: 'connected' | 'disconnected' | 'expired';
  activePageId: string | null;
  pages: FacebookPublicPageItem[];
}> {
  const store = options.connectionStore ?? getDefaultFacebookConnectionStore();
  const record = await store.getFacebookConnectionRecord(userId);
  if (!record || record.connectionStatus !== 'connected') {
    return {
      connectionStatus: record?.connectionStatus ?? 'disconnected',
      activePageId: null,
      pages: [],
    };
  }
  const activePageId = record.accountId?.trim() || null;
  const pages: FacebookPublicPageItem[] = Array.isArray(record.pages)
    ? record.pages.map((p) => ({
        pageId: p.pageId,
        pageName: p.pageName,
        pictureUrl: p.pictureUrl,
        link: p.link,
        tasks: Array.isArray(p.tasks) ? p.tasks : [],
        isSelected: p.pageId === activePageId,
      }))
    : [];

  return {
    connectionStatus: record.connectionStatus,
    activePageId,
    pages,
  };
}

export async function selectFacebookPage(
  userId: string,
  pageId: string,
  options: {connectionStore?: FacebookConnectionStore; nowIso?: string} = {}
): Promise<{
  connection: PlatformConnectionSummary;
  activePageId: string;
  pages: FacebookPublicPageItem[];
}> {
  const store = options.connectionStore ?? getDefaultFacebookConnectionStore();
  const record = await store.getFacebookConnectionRecord(userId);
  if (!record || record.connectionStatus !== 'connected') {
    throw new AppError('Connect your Facebook account via Meta OAuth before selecting a Page.', {
      statusCode: 400,
      code: 'FACEBOOK_PAGE_NOT_CONNECTED',
      expose: true,
    });
  }

  const targetPage = record.pages?.find((p) => p.pageId === pageId.trim());
  if (!targetPage) {
    throw new AppError('Selected Facebook Page was not found on this connected account.', {
      statusCode: 404,
      code: 'FACEBOOK_PAGE_NOT_FOUND',
      expose: true,
    });
  }

  let pageToken: string;
  try {
    pageToken = decryptToken(targetPage.encryptedAccessToken, {
      aad: `${userId}:facebook:page:${targetPage.pageId}`,
    });
  } catch {
    throw new AppError(
      'Stored token for the selected Facebook Page could not be decrypted. Reconnect Facebook.',
      {
        statusCode: 401,
        code: 'FACEBOOK_TOKEN_DECRYPT_FAILED',
        expose: true,
      }
    );
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const reencryptedActive = encryptToken(pageToken, {
    aad: `${userId}:facebook`,
  });

  await store.selectActiveFacebookPage(userId, {
    pageId: targetPage.pageId,
    pageName: targetPage.pageName,
    pageUrl: targetPage.link,
    profilePictureUrl: targetPage.pictureUrl,
    encryptedAccessToken: reencryptedActive,
    updatedAt: nowIso,
  });

  const summary = await store.getFacebookConnectionSummary(userId);
  const pages: FacebookPublicPageItem[] = record.pages.map((p) => ({
    pageId: p.pageId,
    pageName: p.pageName,
    pictureUrl: p.pictureUrl,
    link: p.link,
    tasks: Array.isArray(p.tasks) ? p.tasks : [],
    isSelected: p.pageId === targetPage.pageId,
  }));

  return {
    connection: summary,
    activePageId: targetPage.pageId,
    pages,
  };
}

export interface ValidFacebookPageTokenResult {
  ok: true;
  accessToken: string;
  pageId: string;
  pageName: string;
  grantedScopes: string[];
}

export interface InvalidFacebookPageTokenResult {
  ok: false;
  status: 'integration_pending' | 'failed';
  errorCode: string;
  errorMessage: string;
}

export async function getValidFacebookPageToken(
  userId: string,
  options: {
    requestedPageId?: string | null;
    connectionStore?: FacebookConnectionStore;
  } = {}
): Promise<ValidFacebookPageTokenResult | InvalidFacebookPageTokenResult> {
  if (!isFacebookOAuthConfigured()) {
    return {
      ok: false,
      status: 'integration_pending',
      errorCode: 'META_API_NOT_CONFIGURED',
      errorMessage:
        'Meta Graph API credentials (META_APP_ID and META_APP_SECRET) are not configured on the backend.',
    };
  }

  const store = options.connectionStore ?? getDefaultFacebookConnectionStore();
  const connection = await store.getFacebookConnectionRecord(userId);
  if (
    !connection ||
    connection.connectionStatus === 'disconnected' ||
    !connection.encryptedAccessToken
  ) {
    return {
      ok: false,
      status: 'integration_pending',
      errorCode: 'FACEBOOK_PAGE_NOT_CONNECTED',
      errorMessage:
        'No authorized Facebook Page is connected. Connect your Facebook Page via Meta OAuth first.',
    };
  }

  if (connection.connectionStatus === 'expired') {
    return {
      ok: false,
      status: 'failed',
      errorCode: 'FACEBOOK_OAUTH_TOKEN_EXPIRED',
      errorMessage:
        'Facebook Page OAuth token has expired or been revoked. Reconnect your Facebook Page.',
    };
  }

  const requestedId = options.requestedPageId?.trim();
  const specificPage =
    requestedId && requestedId !== connection.accountId
      ? connection.pages?.find((p) => p.pageId === requestedId)
      : null;

  if (specificPage) {
    try {
      const accessToken = decryptToken(specificPage.encryptedAccessToken, {
        aad: `${userId}:facebook:page:${specificPage.pageId}`,
      });
      if (accessToken) {
        return {
          ok: true,
          accessToken,
          pageId: specificPage.pageId,
          pageName: specificPage.pageName,
          grantedScopes: connection.grantedScopes ?? [],
        };
      }
    } catch {
      return {
        ok: false,
        status: 'failed',
        errorCode: 'FACEBOOK_TOKEN_DECRYPT_FAILED',
        errorMessage:
          'Stored Facebook Page access token could not be decrypted. Reconnect your Facebook Page.',
      };
    }
  }

  const pageId = connection.accountId?.trim();
  if (!pageId) {
    return {
      ok: false,
      status: 'integration_pending',
      errorCode: 'FACEBOOK_PAGE_ID_MISSING',
      errorMessage:
        'Connected Facebook Page ID is missing. Reconnect and select your Facebook Page.',
    };
  }

  try {
    const accessToken = decryptToken(connection.encryptedAccessToken, {
      aad: `${userId}:facebook`,
    });
    if (!accessToken) {
      return {
        ok: false,
        status: 'integration_pending',
        errorCode: 'FACEBOOK_TOKEN_MISSING',
        errorMessage:
          'Facebook Page access token is empty. Reconnect your Facebook Page.',
      };
    }
    return {
      ok: true,
      accessToken,
      pageId,
      pageName: connection.accountName || 'Facebook Page',
      grantedScopes: connection.grantedScopes ?? [],
    };
  } catch {
    return {
      ok: false,
      status: 'failed',
      errorCode: 'FACEBOOK_TOKEN_DECRYPT_FAILED',
      errorMessage:
        'Stored Facebook Page access token could not be decrypted. Reconnect your Facebook Page.',
    };
  }
}

export async function disconnectFacebookAccount(
  userId: string,
  options: {
    connectionStore?: FacebookConnectionStore;
    fetchFn?: typeof fetch;
    nowIso?: string;
  } = {}
): Promise<{
  disconnected: boolean;
  connection: PlatformConnectionSummary;
}> {
  const store = options.connectionStore ?? getDefaultFacebookConnectionStore();
  const nowIso = options.nowIso ?? new Date().toISOString();
  const {hadConnection, encryptedUserTokenToRevoke} =
    await store.disconnectFacebookConnection(userId, nowIso);

  if (encryptedUserTokenToRevoke && isTokenEncryptionConfigured()) {
    const fetchFn = options.fetchFn ?? fetch;
    try {
      const tokenToRevoke = (() => {
        try {
          return decryptToken(encryptedUserTokenToRevoke, {
            aad: `${userId}:facebook:user`,
          });
        } catch {
          return decryptToken(encryptedUserTokenToRevoke, {
            aad: `${userId}:facebook`,
          });
        }
      })();
      if (tokenToRevoke) {
        await fetchFn(`${META_GRAPH_BASE_URL}/me/permissions`, {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${tokenToRevoke}`,
          },
          signal: AbortSignal.timeout(5000),
        }).catch(() => undefined);
      }
    } catch {
      // Best-effort revocation; local connection and tokens are already cleared
    }
  }

  const connection = await store.getFacebookConnectionSummary(userId);
  return {
    disconnected: true,
    connection: {
      ...connection,
      note: hadConnection
        ? 'Facebook Page disconnected and stored OAuth tokens cleared.'
        : connection.note,
    },
  };
}
