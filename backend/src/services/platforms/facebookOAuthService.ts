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
import type {
  FacebookCapabilitiesSummary,
  FacebookGranularScopeEntry,
  PlatformConnectionSummary,
} from '../../types/publishing.js';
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
  declinedScopes?: string[];
  debugTokenScopes?: string[];
  granularScopes?: FacebookGranularScopeEntry[];
  activePageTasks?: string[];
  pageTokenScopes?: string[];
  pageTokenValid?: boolean | null;
  permissionsCheckedAt?: string | null;
  oauthAuthMode?: FacebookOAuthScopeMode | null;
  oauthProvider: 'facebook_page_oauth';
  connectedAt: string | null;
  disconnectedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FacebookPermissionMetadataUpdate {
  encryptedAccessToken?: string;
  grantedScopes?: string[];
  declinedScopes?: string[];
  debugTokenScopes?: string[];
  granularScopes?: FacebookGranularScopeEntry[];
  activePageTasks?: string[];
  pageTokenScopes?: string[];
  pageTokenValid?: boolean | null;
  permissionsCheckedAt: string;
  pages?: FacebookDiscoveredPageRecord[];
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
      activePageTasks?: string[];
      pageTokenScopes?: string[];
      pageTokenValid?: boolean | null;
      permissionsCheckedAt?: string | null;
      updatedAt: string;
    }
  ): Promise<void>;
  updateFacebookPermissionMetadata?(
    userId: string,
    update: FacebookPermissionMetadataUpdate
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
  pages?: Array<{pageId?: string; tasks?: string[]}> | null;
  connectionStatus?: string;
  encryptedAccessToken?: string | null;
  tokenExpiry?: string | null;
  grantedScopes?: string[];
  declinedScopes?: string[];
  debugTokenScopes?: string[];
  granularScopes?: FacebookGranularScopeEntry[];
  activePageTasks?: string[];
  pageTokenScopes?: string[];
  pageTokenValid?: boolean | null;
  permissionsCheckedAt?: string | null;
  oauthAuthMode?: FacebookOAuthScopeMode | null;
}

function normalizeStringList(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return Array.from(
    new Set(
      values
        .map((v) => (typeof v === 'string' ? v.trim() : ''))
        .filter((v) => v.length > 0)
    )
  );
}

function normalizeGranularScopes(values: unknown): FacebookGranularScopeEntry[] {
  if (!Array.isArray(values)) return [];
  const normalized: FacebookGranularScopeEntry[] = [];
  for (const item of values) {
    if (!item || typeof item !== 'object') continue;
    const rawScope = (item as {scope?: unknown}).scope;
    const rawTargetIds = (item as {targetIds?: unknown; target_ids?: unknown}).targetIds ??
      (item as {target_ids?: unknown}).target_ids;
    const scope = typeof rawScope === 'string' ? rawScope.trim() : '';
    if (!scope) continue;
    const targetIds = Array.isArray(rawTargetIds)
      ? Array.from(
          new Set(
            rawTargetIds
              .map((id) => String(id ?? '').trim())
              .filter((id) => id.length > 0)
          )
        )
      : [];
    normalized.push({scope, targetIds});
  }
  return normalized;
}

function hasRequiredPublishingPageTask(tasks: string[]): boolean {
  if (tasks.length === 0) return true;
  return tasks.some((task) => {
    const normalized = task.trim().toUpperCase();
    return normalized === 'CREATE_CONTENT' || normalized === 'MANAGE';
  });
}

function checkGranularPageAccess(params: {
  isConnected: boolean;
  activePageId: string | null;
  granularScopes: FacebookGranularScopeEntry[];
}): boolean {
  if (!params.isConnected) return false;
  const pageId = params.activePageId?.trim() || null;
  const managePostsTargetIds = params.granularScopes
    .filter((entry) => entry.scope === 'pages_manage_posts' && entry.targetIds.length > 0)
    .flatMap((entry) => entry.targetIds);
  if (managePostsTargetIds.length > 0) {
    return pageId ? managePostsTargetIds.includes(pageId) : false;
  }
  const pageScopedEntries = params.granularScopes.filter(
    (entry) => isPageGranularScopeName(entry.scope) && entry.targetIds.length > 0
  );
  if (pageScopedEntries.length > 0 && pageId) {
    return pageScopedEntries.some((entry) => entry.targetIds.includes(pageId));
  }
  return true;
}

export function evaluateFacebookPageCapabilities(
  data: Partial<FacebookConnectionRecord> | FacebookConnectionSummaryInput | undefined | null,
  options: {isConnected?: boolean} = {}
): FacebookCapabilitiesSummary {
  const env = getEnv();
  const configState = getFacebookLoginConfigState();
  const businessConfigIdEnabled = Boolean(configState.usableConfigId);
  const configuredMode: FacebookCapabilitiesSummary['configuredMode'] = businessConfigIdEnabled
    ? 'business_config'
    : env.FACEBOOK_OAUTH_SCOPES && env.FACEBOOK_OAUTH_SCOPES.length > 0
      ? 'custom_scopes'
      : 'scope_fallback';

  const isConnected =
    typeof options.isConnected === 'boolean'
      ? options.isConnected
      : Boolean(data && data.connectionStatus === 'connected' && data.encryptedAccessToken);

  const grantedScopes = isConnected ? normalizeStringList(data?.grantedScopes) : [];
  const granularScopes = isConnected ? normalizeGranularScopes(data?.granularScopes) : [];
  const pageTokenScopes = isConnected ? normalizeStringList(data?.pageTokenScopes) : [];
  const activePageId =
    isConnected && typeof data?.accountId === 'string' && data.accountId.trim()
      ? data.accountId.trim()
      : null;

  const matchedPage =
    activePageId && Array.isArray(data?.pages)
      ? data.pages.find((p) => p?.pageId === activePageId)
      : undefined;
  const activePageTasks = isConnected
    ? normalizeStringList(
        Array.isArray(data?.activePageTasks) && data.activePageTasks.length > 0
          ? data.activePageTasks
          : matchedPage?.tasks
      )
    : [];

  const pageTokenValid =
    isConnected && typeof data?.pageTokenValid === 'boolean' ? data.pageTokenValid : null;
  const permissionsCheckedAt =
    isConnected && typeof data?.permissionsCheckedAt === 'string'
      ? data.permissionsCheckedAt
      : null;

  const canDiscoverPages = isConnected && grantedScopes.includes('pages_show_list');
  const canReadEngagement = isConnected && grantedScopes.includes('pages_read_engagement');
  const hasPagesManagePosts = isConnected && grantedScopes.includes('pages_manage_posts');
  const hasPublishVideo = isConnected && grantedScopes.includes('publish_video');
  const hasGranularPageAccess = checkGranularPageAccess({
    isConnected,
    activePageId,
    granularScopes,
  });
  const hasRequiredPageTask = isConnected && hasRequiredPublishingPageTask(activePageTasks);
  const tokenUsable = pageTokenValid !== false;

  const canPublishVideos =
    isConnected &&
    hasPagesManagePosts &&
    hasGranularPageAccess &&
    hasRequiredPageTask &&
    tokenUsable;
  const canPublishReels = canPublishVideos;
  const canStreamLive =
    isConnected &&
    hasPublishVideo &&
    hasGranularPageAccess &&
    hasRequiredPageTask &&
    tokenUsable;

  const missingPublishingScopes = isConnected
    ? FACEBOOK_OAUTH_SCOPES.filter((scope) => !grantedScopes.includes(scope))
    : [];

  return {
    configuredMode,
    businessConfigIdEnabled,
    canDiscoverPages,
    canReadEngagement,
    canPublishVideos,
    canPublishReels,
    canStreamLive,
    hasPagesManagePosts,
    hasPublishVideo,
    hasGranularPageAccess,
    hasRequiredPageTask,
    activePageTasks,
    pageTokenValid,
    pageTokenScopes,
    granularScopes,
    missingPublishingScopes,
    permissionsCheckedAt,
  };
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
  const grantedScopes = isConnected ? normalizeStringList(data?.grantedScopes) : [];
  const facebookCapabilities = evaluateFacebookPageCapabilities(data, {isConnected});

  let note: string;
  if (isConnected) {
    if (grantedScopes.length === 0) {
      note = `Facebook Page connected (${accountName ?? 'Page'}), but Meta did not confirm any granted permissions (/me/permissions). Reconnect and approve Page permissions before publishing or going live.`;
    } else if (!facebookCapabilities.hasPagesManagePosts) {
      note = facebookCapabilities.businessConfigIdEnabled
        ? `Facebook Page connected (${accountName ?? 'Page'}) for discovery only (${grantedScopes.join(', ')}) — missing pages_manage_posts. Add pages_manage_posts inside your existing Facebook Login for Business configuration (FACEBOOK_LOGIN_CONFIG_ID), ensure Advanced Access / App Review approval if in Live Mode, and reconnect.`
        : `Facebook Page connected (${accountName ?? 'Page'}) for discovery only (${grantedScopes.join(', ')}) — missing pages_manage_posts. Video & Reels publishing requires Meta App approval or FACEBOOK_LOGIN_CONFIG_ID.`;
    } else if (!facebookCapabilities.hasGranularPageAccess) {
      note = `Facebook Page connected (${accountName ?? 'Page'}), but Meta granular_scopes did not authorize this Page for pages_manage_posts. Reconnect and select this Page during Meta Login.`;
    } else if (!facebookCapabilities.hasRequiredPageTask) {
      note = `Facebook Page connected (${accountName ?? 'Page'}), but your Page tasks [${facebookCapabilities.activePageTasks.join(', ')}] do not include CREATE_CONTENT or MANAGE. Grant Content Creation / Full Control access on the Page before publishing.`;
    } else if (facebookCapabilities.pageTokenValid === false) {
      note = `Facebook Page connected (${accountName ?? 'Page'}), but Meta reported the active Page access token is invalid. Verify Meta Permissions or reconnect your Facebook Page.`;
    } else if (!facebookCapabilities.canStreamLive) {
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
    facebookCapabilities,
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
      activePageTasks?: string[];
      pageTokenScopes?: string[];
      pageTokenValid?: boolean | null;
      permissionsCheckedAt?: string | null;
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
      ...(Array.isArray(page.activePageTasks)
        ? {activePageTasks: [...page.activePageTasks]}
        : {}),
      ...(Array.isArray(page.pageTokenScopes)
        ? {pageTokenScopes: [...page.pageTokenScopes]}
        : {}),
      ...(page.pageTokenValid !== undefined
        ? {pageTokenValid: page.pageTokenValid}
        : {}),
      ...(page.permissionsCheckedAt !== undefined
        ? {permissionsCheckedAt: page.permissionsCheckedAt}
        : {}),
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

  async updateFacebookPermissionMetadata(
    userId: string,
    update: FacebookPermissionMetadataUpdate
  ): Promise<void> {
    const docId = `${userId}_facebook`;
    const existing = this.connections.get(docId);
    if (!existing) return;
    this.connections.set(docId, {
      ...existing,
      ...(typeof update.encryptedAccessToken === 'string' && update.encryptedAccessToken
        ? {encryptedAccessToken: update.encryptedAccessToken}
        : {}),
      ...(Array.isArray(update.grantedScopes)
        ? {grantedScopes: [...update.grantedScopes]}
        : {}),
      ...(Array.isArray(update.declinedScopes)
        ? {declinedScopes: [...update.declinedScopes]}
        : {}),
      ...(Array.isArray(update.debugTokenScopes)
        ? {debugTokenScopes: [...update.debugTokenScopes]}
        : {}),
      ...(Array.isArray(update.granularScopes)
        ? {
            granularScopes: update.granularScopes.map((g) => ({
              scope: g.scope,
              targetIds: [...g.targetIds],
            })),
          }
        : {}),
      ...(Array.isArray(update.activePageTasks)
        ? {activePageTasks: [...update.activePageTasks]}
        : {}),
      ...(Array.isArray(update.pageTokenScopes)
        ? {pageTokenScopes: [...update.pageTokenScopes]}
        : {}),
      ...(update.pageTokenValid !== undefined
        ? {pageTokenValid: update.pageTokenValid}
        : {}),
      permissionsCheckedAt: update.permissionsCheckedAt,
      ...(Array.isArray(update.pages)
        ? {pages: update.pages.map((p) => ({...p, tasks: [...p.tasks]}))}
        : {}),
      updatedAt: update.updatedAt,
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
      declinedScopes: [],
      debugTokenScopes: [],
      granularScopes: [],
      activePageTasks: [],
      pageTokenScopes: [],
      pageTokenValid: null,
      permissionsCheckedAt: null,
      oauthAuthMode: null,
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
      activePageTasks?: string[];
      pageTokenScopes?: string[];
      pageTokenValid?: boolean | null;
      permissionsCheckedAt?: string | null;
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
          ...(Array.isArray(page.activePageTasks)
            ? {activePageTasks: page.activePageTasks}
            : {}),
          ...(Array.isArray(page.pageTokenScopes)
            ? {pageTokenScopes: page.pageTokenScopes}
            : {}),
          ...(page.pageTokenValid !== undefined
            ? {pageTokenValid: page.pageTokenValid}
            : {}),
          ...(page.permissionsCheckedAt !== undefined
            ? {permissionsCheckedAt: page.permissionsCheckedAt}
            : {}),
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

  async updateFacebookPermissionMetadata(
    userId: string,
    update: FacebookPermissionMetadataUpdate
  ): Promise<void> {
    const db = getFirebaseAdminDb();
    await db
      .collection('platform_connections')
      .doc(`${userId}_facebook`)
      .set(
        {
          ...(typeof update.encryptedAccessToken === 'string' && update.encryptedAccessToken
            ? {encryptedAccessToken: update.encryptedAccessToken}
            : {}),
          ...(Array.isArray(update.grantedScopes)
            ? {grantedScopes: update.grantedScopes}
            : {}),
          ...(Array.isArray(update.declinedScopes)
            ? {declinedScopes: update.declinedScopes}
            : {}),
          ...(Array.isArray(update.debugTokenScopes)
            ? {debugTokenScopes: update.debugTokenScopes}
            : {}),
          ...(Array.isArray(update.granularScopes)
            ? {granularScopes: update.granularScopes}
            : {}),
          ...(Array.isArray(update.activePageTasks)
            ? {activePageTasks: update.activePageTasks}
            : {}),
          ...(Array.isArray(update.pageTokenScopes)
            ? {pageTokenScopes: update.pageTokenScopes}
            : {}),
          ...(update.pageTokenValid !== undefined
            ? {pageTokenValid: update.pageTokenValid}
            : {}),
          permissionsCheckedAt: update.permissionsCheckedAt,
          ...(Array.isArray(update.pages) ? {pages: update.pages} : {}),
          updatedAt: update.updatedAt,
        },
        {merge: true}
      );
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
        declinedScopes: [],
        debugTokenScopes: [],
        granularScopes: [],
        activePageTasks: [],
        pageTokenScopes: [],
        pageTokenValid: null,
        permissionsCheckedAt: null,
        oauthAuthMode: null,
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

  const useConfigId =
    Boolean(creds.configId) &&
    (input.scopeMode === 'config' || !input.scopeMode);
  const effectiveMode: FacebookOAuthScopeMode = useConfigId
    ? 'config'
    : input.scopeMode ?? 'full';
  const requestedScopes = useConfigId
    ? []
    : resolveRequestedFacebookScopes(input.scopeMode);

  const stateStore = options.stateStore ?? getDefaultOAuthStateStore();
  await stateStore.saveState({
    stateHash,
    userId: input.userId,
    redirectUri,
    frontendOrigin,
    nonceHash: null,
    expiresAtMs,
    createdAt: new Date(nowMs).toISOString(),
    scopeMode: effectiveMode,
    usingConfigId: useConfigId,
  });

  const authorizeUrl = new URL(META_DIALOG_OAUTH_URL);
  authorizeUrl.searchParams.set('client_id', creds.appId);
  authorizeUrl.searchParams.set('redirect_uri', redirectUri);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('state', state);

  if (useConfigId && creds.configId) {
    authorizeUrl.searchParams.set('config_id', creds.configId);
    authorizeUrl.searchParams.set('override_default_response_type', 'true');
    authorizeUrl.searchParams.set('auth_type', 'rerequest');
  } else {
    authorizeUrl.searchParams.set('scope', requestedScopes.join(','));
    authorizeUrl.searchParams.set('auth_type', 'rerequest');
  }

  logger.info('Facebook OAuth flow started', {
    userId: input.userId,
    effectiveMode,
    usingConfigId: useConfigId,
    requestedScopes,
    hasConfigIdConfigured: Boolean(creds.configId),
  });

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
  errorCode?: string;
  errorMessage?: string;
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

interface MetaPermissionsResponse extends MetaGraphErrorJson {
  data?: Array<{permission?: string; status?: string}>;
}

interface MetaRawPageEntry {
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
}

interface MetaAccountsResponse extends MetaGraphErrorJson {
  data?: MetaRawPageEntry[];
  paging?: {
    cursors?: {
      before?: string;
      after?: string;
    };
    next?: string;
  };
}

interface MetaDebugTokenResponse extends MetaGraphErrorJson {
  data?: {
    app_id?: string;
    type?: string;
    application?: string;
    is_valid?: boolean;
    scopes?: string[];
    granular_scopes?: Array<{
      scope?: string;
      target_ids?: string[];
    }>;
  };
}

interface FacebookPermissionsInspection {
  ok: boolean;
  httpStatus: number;
  metaErrorCode: number | null;
  metaErrorSubcode: number | null;
  granted: string[];
  declined: string[];
  otherStatuses: Array<{permission: string; status: string}>;
}

interface FacebookTokenInspection {
  ok: boolean;
  httpStatus: number;
  metaErrorCode: number | null;
  metaErrorSubcode: number | null;
  isValid: boolean | null;
  kind: string | null;
  scopes: string[];
  granularScopes: Array<{scope: string; targetIds: string[]}>;
  granularPageTargetIds: string[];
  granularBusinessTargetIds: string[];
}

function isPageGranularScopeName(scopeName: string): boolean {
  return scopeName.startsWith('pages_') || scopeName === 'publish_video';
}

async function fetchFacebookPermissions(
  fetchFn: typeof fetch,
  accessToken: string,
  timeoutMs: number
): Promise<FacebookPermissionsInspection> {
  try {
    const res = await fetchFn(`${META_GRAPH_BASE_URL}/me/permissions`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json().catch(() => null)) as MetaPermissionsResponse | null;
    if (!res.ok || !Array.isArray(json?.data)) {
      return {
        ok: false,
        httpStatus: res.status,
        metaErrorCode: json?.error?.code ?? null,
        metaErrorSubcode: json?.error?.error_subcode ?? null,
        granted: [],
        declined: [],
        otherStatuses: [],
      };
    }
    const granted: string[] = [];
    const declined: string[] = [];
    const otherStatuses: Array<{permission: string; status: string}> = [];
    for (const item of json.data) {
      const perm = item.permission?.trim();
      if (!perm) continue;
      if (item.status === 'granted') granted.push(perm);
      else if (item.status === 'declined') declined.push(perm);
      else if (typeof item.status === 'string' && item.status.trim()) {
        otherStatuses.push({permission: perm, status: item.status.trim()});
      }
    }
    return {
      ok: true,
      httpStatus: res.status,
      metaErrorCode: null,
      metaErrorSubcode: null,
      granted: Array.from(new Set(granted)),
      declined: Array.from(new Set(declined)),
      otherStatuses,
    };
  } catch {
    return {
      ok: false,
      httpStatus: 0,
      metaErrorCode: null,
      metaErrorSubcode: null,
      granted: [],
      declined: [],
      otherStatuses: [],
    };
  }
}

async function inspectFacebookAccessToken(
  fetchFn: typeof fetch,
  creds: {appId: string; appSecret: string},
  userAccessToken: string,
  timeoutMs: number
): Promise<FacebookTokenInspection> {
  try {
    const debugUrl = new URL(`${META_GRAPH_BASE_URL}/debug_token`);
    debugUrl.searchParams.set('input_token', userAccessToken);
    debugUrl.searchParams.set('access_token', `${creds.appId}|${creds.appSecret}`);

    const res = await fetchFn(debugUrl.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json().catch(() => null)) as MetaDebugTokenResponse | null;
    if (!res.ok || !json?.data) {
      return {
        ok: false,
        httpStatus: res.status,
        metaErrorCode: json?.error?.code ?? null,
        metaErrorSubcode: json?.error?.error_subcode ?? null,
        isValid: null,
        kind: null,
        scopes: [],
        granularScopes: [],
        granularPageTargetIds: [],
        granularBusinessTargetIds: [],
      };
    }

    const scopes = Array.isArray(json.data.scopes)
      ? Array.from(
          new Set(
            json.data.scopes
              .map((s) => (typeof s === 'string' ? s.trim() : ''))
              .filter(Boolean)
          )
        )
      : [];

    const granularScopes: Array<{scope: string; targetIds: string[]}> = [];
    const targetIdSet = new Set<string>();
    const businessTargetIdSet = new Set<string>();
    if (Array.isArray(json.data.granular_scopes)) {
      for (const entry of json.data.granular_scopes) {
        const scopeName = typeof entry?.scope === 'string' ? entry.scope.trim() : '';
        if (!scopeName) continue;
        const targetIds = Array.isArray(entry.target_ids)
          ? Array.from(
              new Set(
                entry.target_ids
                  .map((id) => String(id ?? '').trim())
                  .filter(Boolean)
              )
            )
          : [];
        granularScopes.push({scope: scopeName, targetIds});
        if (isPageGranularScopeName(scopeName)) {
          for (const id of targetIds) {
            targetIdSet.add(id);
          }
        }
        if (scopeName === 'business_management') {
          for (const id of targetIds) {
            businessTargetIdSet.add(id);
          }
        }
      }
    }

    return {
      ok: true,
      httpStatus: res.status,
      metaErrorCode: null,
      metaErrorSubcode: null,
      isValid: typeof json.data.is_valid === 'boolean' ? json.data.is_valid : null,
      kind: typeof json.data.type === 'string' ? json.data.type.trim() || null : null,
      scopes,
      granularScopes,
      granularPageTargetIds: Array.from(targetIdSet),
      granularBusinessTargetIds: Array.from(businessTargetIdSet),
    };
  } catch {
    return {
      ok: false,
      httpStatus: 0,
      metaErrorCode: null,
      metaErrorSubcode: null,
      isValid: null,
      kind: null,
      scopes: [],
      granularScopes: [],
      granularPageTargetIds: [],
      granularBusinessTargetIds: [],
    };
  }
}

async function exchangeForLongLivedUserToken(
  fetchFn: typeof fetch,
  creds: {appId: string; appSecret: string},
  shortLivedToken: string,
  timeoutMs: number
): Promise<{
  accessToken: string;
  upgraded: boolean;
  httpStatus: number;
  metaErrorCode: number | null;
}> {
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
    const json = (await res.json().catch(() => null)) as
      | ({access_token?: string} & MetaGraphErrorJson)
      | null;
    if (!res.ok) {
      return {
        accessToken: shortLivedToken,
        upgraded: false,
        httpStatus: res.status,
        metaErrorCode: json?.error?.code ?? null,
      };
    }
    const longLived = json?.access_token?.trim();
    if (!longLived) {
      return {
        accessToken: shortLivedToken,
        upgraded: false,
        httpStatus: res.status,
        metaErrorCode: json?.error?.code ?? null,
      };
    }
    return {
      accessToken: longLived,
      upgraded: true,
      httpStatus: res.status,
      metaErrorCode: null,
    };
  } catch {
    return {
      accessToken: shortLivedToken,
      upgraded: false,
      httpStatus: 0,
      metaErrorCode: null,
    };
  }
}

function buildSanitizedGraphNextUrl(rawNextUrl: string): string | null {
  try {
    const parsed = new URL(rawNextUrl);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'graph.facebook.com') {
      return null;
    }
    // Strip any embedded query access_token so tokens stay exclusively in Authorization header
    parsed.searchParams.delete('access_token');
    return parsed.toString();
  } catch {
    return null;
  }
}

interface PaginatedMetaPageFetchResult {
  ok: boolean;
  httpStatus: number;
  metaErrorCode: number | null;
  metaErrorSubcode: number | null;
  metaErrorMessage: string | undefined;
  batchesFetched: number;
  responseKeys: string[];
  hasPagingNext: boolean;
  rows: MetaRawPageEntry[];
}

async function fetchPaginatedMetaPages(
  fetchFn: typeof fetch,
  endpointPath: string,
  fields: string,
  accessToken: string,
  timeoutMs: number,
  maxBatches = 10
): Promise<PaginatedMetaPageFetchResult> {
  const firstUrl = new URL(`${META_GRAPH_BASE_URL}${endpointPath}`);
  firstUrl.searchParams.set('fields', fields);
  firstUrl.searchParams.set('limit', '100');

  let nextUrl: string | null = firstUrl.toString();
  let batchesFetched = 0;
  let lastStatus = 0;
  let lastErrorCode: number | null = null;
  let lastErrorSubcode: number | null = null;
  let lastErrorMessage: string | undefined;
  let firstResponseKeys: string[] = [];
  let sawPagingNext = false;
  const rows: MetaRawPageEntry[] = [];

  while (nextUrl && batchesFetched < maxBatches) {
    batchesFetched += 1;
    const res = await fetchFn(nextUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    lastStatus = res.status;
    const json = (await res.json().catch(() => null)) as MetaAccountsResponse | null;
    if (batchesFetched === 1 && json && typeof json === 'object') {
      firstResponseKeys = Object.keys(json);
    }

    if (!res.ok) {
      lastErrorCode = json?.error?.code ?? null;
      lastErrorSubcode = json?.error?.error_subcode ?? null;
      lastErrorMessage = json?.error?.message;
      return {
        ok: false,
        httpStatus: lastStatus,
        metaErrorCode: lastErrorCode,
        metaErrorSubcode: lastErrorSubcode,
        metaErrorMessage: lastErrorMessage,
        batchesFetched,
        responseKeys: firstResponseKeys,
        hasPagingNext: sawPagingNext,
        rows,
      };
    }

    if (Array.isArray(json?.data)) {
      rows.push(...json.data);
    }

    const rawNext = typeof json?.paging?.next === 'string' ? json.paging.next.trim() : '';
    if (rawNext) {
      sawPagingNext = true;
      nextUrl = buildSanitizedGraphNextUrl(rawNext);
    } else {
      nextUrl = null;
    }
  }

  return {
    ok: true,
    httpStatus: lastStatus,
    metaErrorCode: lastErrorCode,
    metaErrorSubcode: lastErrorSubcode,
    metaErrorMessage: lastErrorMessage,
    batchesFetched,
    responseKeys: firstResponseKeys,
    hasPagingNext: sawPagingNext,
    rows,
  };
}

function collectDiscoveredPagesFromRawRows(
  rawRows: MetaRawPageEntry[],
  userId: string,
  existingById: Map<string, FacebookDiscoveredPageRecord>,
  missingCredentialPageIds: Set<string>
): void {
  for (const rawPage of rawRows) {
    const pageId = rawPage.id?.trim();
    if (!pageId) continue;
    const pageToken = rawPage.access_token?.trim();
    if (!pageToken) {
      if (!existingById.has(pageId)) {
        missingCredentialPageIds.add(pageId);
      }
      continue;
    }
    missingCredentialPageIds.delete(pageId);
    if (existingById.has(pageId)) continue;
    const pageName = rawPage.name?.trim() || `Facebook Page ${pageId}`;
    const tasks = Array.isArray(rawPage.tasks)
      ? rawPage.tasks.map((t) => String(t).trim()).filter(Boolean)
      : [];
    existingById.set(pageId, {
      pageId,
      pageName,
      pictureUrl: rawPage.picture?.data?.url?.trim() || null,
      link:
        rawPage.link?.trim() ||
        `https://www.facebook.com/${encodeURIComponent(pageId)}`,
      tasks,
      encryptedAccessToken: encryptToken(pageToken, {
        aad: `${userId}:facebook:page:${pageId}`,
      }),
    });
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

  if (input.error?.trim() || input.errorCode?.trim() || input.errorMessage?.trim()) {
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
    const isInvalidScope =
      combinedDesc.includes('invalid scope') || combinedDesc.includes('invalid_scope');
    const isDomainBlocked =
      combinedDesc.includes('domain not included') ||
      combinedDesc.includes("can't load url") ||
      combinedDesc.includes('app domains') ||
      combinedDesc.includes('redirect_uri');
    const errorCode = isAppNotActive
      ? 'META_APP_NOT_ACTIVE'
      : isInvalidScope
        ? 'FACEBOOK_INVALID_SCOPES'
        : isDomainBlocked
          ? 'FACEBOOK_APP_DOMAIN_OR_REDIRECT_ERROR'
          : rawErrCode === 'access_denied'
            ? 'OAUTH_ACCESS_DENIED'
            : 'OAUTH_AUTHORIZATION_ERROR';
    const userMessage = isAppNotActive
      ? 'Meta returned "App Not Active" for this Meta App. Switch the Meta App to Live Mode (or add this account under App Roles -> Testers/Developers) and check Pending Actions / Data Use Checkup in Meta App Dashboard.'
      : isInvalidScope
        ? `Meta rejected requested Facebook scopes (${sanitizeMetaErrorReason(
            input.errorDescription ?? input.errorMessage ?? input.errorReason ?? input.error
          )}). Try Page Discovery Only (pages_show_list) to verify Page access, or configure a dedicated Facebook Login for Business Configuration ID (FACEBOOK_LOGIN_CONFIG_ID) after enabling Manage everything on your Page in Meta App Dashboard.`
        : isDomainBlocked
          ? `Meta rejected the OAuth domain or redirect URL (${sanitizeMetaErrorReason(
              input.errorDescription ?? input.errorMessage ?? input.errorReason ?? input.error
            )}). Add jeenex-live-docker.onrender.com and jeenex-live.onrender.com to Meta App Settings -> Basic -> App Domains.`
          : sanitizeMetaErrorReason(
              input.errorDescription ?? input.errorMessage ?? input.errorReason ?? input.error
            );
    logger.warn('Facebook OAuth callback returned provider error', {
      errorCode,
      metaErrorCode: input.errorCode?.trim() || null,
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

    const longLivedResult = await exchangeForLongLivedUserToken(
      fetchFn,
      creds,
      shortLivedUserToken,
      timeoutMs
    );
    const userAccessToken = longLivedResult.accessToken;
    if (!longLivedResult.upgraded) {
      logger.warn('Facebook long-lived user credential exchange did not upgrade; continuing with short-lived credential', {
        userId: stateRecord.userId,
        httpStatus: longLivedResult.httpStatus,
        metaErrorCode: longLivedResult.metaErrorCode,
      });
    }

    const [perms, debugInfo] = await Promise.all([
      fetchFacebookPermissions(fetchFn, userAccessToken, timeoutMs),
      inspectFacebookAccessToken(fetchFn, creds, userAccessToken, timeoutMs),
    ]);

    const granularSummary = debugInfo.granularScopes.map((g) => ({
      scope: g.scope,
      targetIdsCount: g.targetIds.length,
    }));

    logger.info('Facebook OAuth permissions and debug metadata inspected', {
      userId: stateRecord.userId,
      scopeMode: stateRecord.scopeMode ?? null,
      usingConfigId: stateRecord.usingConfigId ?? null,
      permsOk: perms.ok,
      permsHttpStatus: perms.httpStatus,
      permsMetaErrorCode: perms.metaErrorCode,
      grantedScopes: perms.granted,
      declinedScopes: perms.declined,
      otherPermissionStatuses: perms.otherStatuses,
      debugCheckOk: debugInfo.ok,
      debugCheckHttpStatus: debugInfo.httpStatus,
      debugCheckMetaErrorCode: debugInfo.metaErrorCode,
      debugCheckIsValid: debugInfo.isValid,
      debugKind: debugInfo.kind,
      debugScopes: debugInfo.scopes,
      granularScopesSummary: granularSummary,
      granularPageTargetCount: debugInfo.granularPageTargetIds.length,
    });

    if (!perms.ok) {
      logger.warn('Facebook /me/permissions lookup did not succeed; treating granted scopes as unconfirmed', {
        userId: stateRecord.userId,
        httpStatus: perms.httpStatus,
        metaErrorCode: perms.metaErrorCode,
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

    // Detect when Meta logged in the Facebook user profile (e.g. public_profile only)
    // WITHOUT granting pages_show_list or any granular Page target IDs.
    // Otherwise Meta returns HTTP 200 { data: [] } on /me/accounts and misleads users.
    const confirmedHasPageListScope =
      perms.granted.includes('pages_show_list') ||
      debugInfo.scopes.includes('pages_show_list');
    if (
      perms.ok &&
      !confirmedHasPageListScope &&
      debugInfo.granularPageTargetIds.length === 0
    ) {
      const confirmedScopesText =
        perms.granted.length > 0 ? perms.granted.join(', ') : 'none';
      const usedNonConfigWithBusinessConfigAvailable =
        Boolean(creds.configId) && stateRecord.scopeMode !== 'config';
      logger.warn('Facebook OAuth succeeded for user profile but Meta did not grant pages_show_list', {
        userId: stateRecord.userId,
        scopeMode: stateRecord.scopeMode ?? null,
        usingConfigId: stateRecord.usingConfigId ?? null,
        grantedScopes: perms.granted,
        debugScopes: debugInfo.scopes,
        configAvailable: Boolean(creds.configId),
      });
      return {
        ok: false,
        httpStatus: 400,
        errorCode: 'FACEBOOK_PAGES_PERMISSION_MISSING',
        userMessage: usedNonConfigWithBusinessConfigAvailable
          ? `Meta connected your Facebook profile (granted: ${confirmedScopesText}), but did not grant pages_show_list. Your app uses Facebook Login for Business — select "Business Login Config (FACEBOOK_LOGIN_CONFIG_ID)" instead of Page Discovery Only, and ensure your Meta Business Login configuration includes pages_show_list with Page assets enabled.`
          : `Meta connected your Facebook profile (granted: ${confirmedScopesText}), but did not grant pages_show_list. In Meta App Dashboard -> Facebook Login for Business -> Configurations, enable pages_show_list and Page asset selection, then reconnect.`,
        frontendOrigin: returnOrigin,
      };
    }

    // Stage 1: Paginated GET /me/accounts (with minimal-fields retry on 400 or 403)
    let accountsFetch = await fetchPaginatedMetaPages(
      fetchFn,
      '/me/accounts',
      'id,name,access_token,picture{url},link,tasks',
      userAccessToken,
      timeoutMs
    );
    if (
      !accountsFetch.ok &&
      (accountsFetch.httpStatus === 400 || accountsFetch.httpStatus === 403)
    ) {
      logger.warn('Extended /me/accounts fields failed; retrying with minimal discovery fields', {
        userId: stateRecord.userId,
        httpStatus: accountsFetch.httpStatus,
        metaErrorCode: accountsFetch.metaErrorCode,
        metaErrorSubcode: accountsFetch.metaErrorSubcode,
      });
      accountsFetch = await fetchPaginatedMetaPages(
        fetchFn,
        '/me/accounts',
        'id,name,access_token',
        userAccessToken,
        timeoutMs
      );
    }

    if (!accountsFetch.ok) {
      logger.warn('Facebook Page discovery failed', {
        userId: stateRecord.userId,
        httpStatus: accountsFetch.httpStatus,
        metaErrorCode: accountsFetch.metaErrorCode,
        metaErrorSubcode: accountsFetch.metaErrorSubcode,
      });
      return {
        ok: false,
        httpStatus: 502,
        errorCode: 'FACEBOOK_PAGE_DISCOVERY_FAILED',
        userMessage:
          sanitizeMetaErrorReason(accountsFetch.metaErrorMessage) ||
          'Failed to list managed Facebook Pages from Meta Graph API.',
        frontendOrigin: returnOrigin,
      };
    }

    const discoveredPagesById = new Map<string, FacebookDiscoveredPageRecord>();
    const missingCredentialPageIds = new Set<string>();
    collectDiscoveredPagesFromRawRows(
      accountsFetch.rows,
      stateRecord.userId,
      discoveredPagesById,
      missingCredentialPageIds
    );

    logger.info('Facebook /me/accounts response inspected', {
      userId: stateRecord.userId,
      httpStatus: accountsFetch.httpStatus,
      batchesFetched: accountsFetch.batchesFetched,
      hasPagingNext: accountsFetch.hasPagingNext,
      responseKeys: accountsFetch.responseKeys,
      rawRowsCount: accountsFetch.rows.length,
      usablePagesCount: discoveredPagesById.size,
      missingCredentialCount: missingCredentialPageIds.size,
    });

    // Stage 2: Direct Page node lookup for any granular_scopes target_ids OR /me/accounts rows missing Page credentials
    const directCandidateIds = Array.from(
      new Set([...missingCredentialPageIds, ...debugInfo.granularPageTargetIds])
    )
      .filter((id) => !discoveredPagesById.has(id))
      .slice(0, 25);

    let directLookupAttempted = 0;
    let directLookupLastStatus = 0;
    let directLookupLastErrorCode: number | null = null;
    let directLookupSawPageWithoutToken = false;
    if (discoveredPagesById.size === 0 && directCandidateIds.length > 0) {
      for (const candidatePageId of directCandidateIds) {
        directLookupAttempted += 1;
        try {
          const buildDirectPageUrl = (fields: string) => {
            const url = new URL(
              `${META_GRAPH_BASE_URL}/${encodeURIComponent(candidatePageId)}`
            );
            url.searchParams.set('fields', fields);
            return url.toString();
          };
          let pageRes = await fetchFn(
            buildDirectPageUrl('id,name,access_token,picture{url},link,tasks'),
            {
              method: 'GET',
              headers: {Authorization: `Bearer ${userAccessToken}`},
              signal: AbortSignal.timeout(timeoutMs),
            }
          );
          let pageJson = (await pageRes.json().catch(() => null)) as
            | (MetaRawPageEntry & MetaGraphErrorJson)
            | null;
          if (!pageRes.ok && (pageRes.status === 400 || pageRes.status === 403)) {
            pageRes = await fetchFn(
              buildDirectPageUrl('id,name,access_token'),
              {
                method: 'GET',
                headers: {Authorization: `Bearer ${userAccessToken}`},
                signal: AbortSignal.timeout(timeoutMs),
              }
            );
            pageJson = (await pageRes.json().catch(() => null)) as
              | (MetaRawPageEntry & MetaGraphErrorJson)
              | null;
          }
          directLookupLastStatus = pageRes.status;
          if (!pageRes.ok) {
            directLookupLastErrorCode = pageJson?.error?.code ?? null;
            continue;
          }
          if (pageJson) {
            const beforeMissing = missingCredentialPageIds.size;
            collectDiscoveredPagesFromRawRows(
              [pageJson],
              stateRecord.userId,
              discoveredPagesById,
              missingCredentialPageIds
            );
            if (
              pageJson.id &&
              !pageJson.access_token?.trim() &&
              missingCredentialPageIds.size >= beforeMissing
            ) {
              directLookupSawPageWithoutToken = true;
            }
          }
        } catch {
          // Non-fatal fallback diagnostic
        }
      }
    }

    // Stage 3: Business Portfolio fallback when business_management is granted (or granular business IDs exist) and /me/accounts was empty
    const hasBusinessManagement =
      perms.granted.includes('business_management') ||
      debugInfo.scopes.includes('business_management') ||
      debugInfo.granularBusinessTargetIds.length > 0;
    let businessFallbackAttempted = false;
    let businessesCount = 0;
    let ownedPagesRawCount = 0;
    let clientPagesRawCount = 0;

    if (discoveredPagesById.size === 0 && hasBusinessManagement) {
      businessFallbackAttempted = true;
      try {
        const discoveredBusinessIds = new Set<string>(
          debugInfo.granularBusinessTargetIds
        );
        const bizUrl = new URL(`${META_GRAPH_BASE_URL}/me/businesses`);
        bizUrl.searchParams.set('fields', 'id,name');
        bizUrl.searchParams.set('limit', '50');
        const bizRes = await fetchFn(bizUrl.toString(), {
          method: 'GET',
          headers: {Authorization: `Bearer ${userAccessToken}`},
          signal: AbortSignal.timeout(timeoutMs),
        });
        const bizJson = (await bizRes.json().catch(() => null)) as
          | ({data?: Array<{id?: string; name?: string}>} & MetaGraphErrorJson)
          | null;
        if (bizRes.ok && Array.isArray(bizJson?.data)) {
          for (const biz of bizJson.data) {
            const id = biz.id?.trim();
            if (id) discoveredBusinessIds.add(id);
          }
        }

        const businesses = Array.from(discoveredBusinessIds).slice(0, 10);
        businessesCount = businesses.length;
        for (const bizId of businesses) {
          for (const edge of ['owned_pages', 'client_pages'] as const) {
            let edgeRes = await fetchPaginatedMetaPages(
              fetchFn,
              `/${encodeURIComponent(bizId)}/${edge}`,
              'id,name,access_token,picture{url},link,tasks',
              userAccessToken,
              timeoutMs,
              3
            ).catch(() => null);
            if (
              edgeRes &&
              !edgeRes.ok &&
              (edgeRes.httpStatus === 400 || edgeRes.httpStatus === 403)
            ) {
              edgeRes = await fetchPaginatedMetaPages(
                fetchFn,
                `/${encodeURIComponent(bizId)}/${edge}`,
                'id,name,access_token',
                userAccessToken,
                timeoutMs,
                3
              ).catch(() => null);
            }
            if (edgeRes?.ok) {
              if (edge === 'owned_pages') {
                ownedPagesRawCount += edgeRes.rows.length;
              } else {
                clientPagesRawCount += edgeRes.rows.length;
              }
              collectDiscoveredPagesFromRawRows(
                edgeRes.rows,
                stateRecord.userId,
                discoveredPagesById,
                missingCredentialPageIds
              );
            }
          }
        }
      } catch {
        // Non-fatal fallback
      }
    }

    // Stage 4: Assigned Pages fallback for Business-assigned / NPE Pages when still empty
    let assignedPagesAttempted = false;
    let assignedPagesStatus = 0;
    let assignedPagesErrorCode: number | null = null;
    let assignedPagesRawCount = 0;
    if (
      discoveredPagesById.size === 0 &&
      (confirmedHasPageListScope || hasBusinessManagement)
    ) {
      assignedPagesAttempted = true;
      try {
        let assignedFetch = await fetchPaginatedMetaPages(
          fetchFn,
          '/me/assigned_pages',
          'id,name,access_token,picture{url},link,tasks',
          userAccessToken,
          timeoutMs,
          3
        );
        if (
          !assignedFetch.ok &&
          (assignedFetch.httpStatus === 400 || assignedFetch.httpStatus === 403)
        ) {
          assignedFetch = await fetchPaginatedMetaPages(
            fetchFn,
            '/me/assigned_pages',
            'id,name,access_token',
            userAccessToken,
            timeoutMs,
            3
          );
        }
        assignedPagesStatus = assignedFetch.httpStatus;
        assignedPagesErrorCode = assignedFetch.metaErrorCode;
        if (assignedFetch.ok) {
          assignedPagesRawCount = assignedFetch.rows.length;
          collectDiscoveredPagesFromRawRows(
            assignedFetch.rows,
            stateRecord.userId,
            discoveredPagesById,
            missingCredentialPageIds
          );
        }
      } catch {
        // Non-fatal fallback
      }
    }

    const discoveredPages = Array.from(discoveredPagesById.values());

    if (discoveredPages.length === 0) {
      logger.warn('Facebook OAuth Page discovery returned zero usable Pages', {
        userId: stateRecord.userId,
        scopeMode: stateRecord.scopeMode ?? null,
        usingConfigId: stateRecord.usingConfigId ?? null,
        grantedScopes: perms.granted,
        declinedScopes: perms.declined,
        debugCheckOk: debugInfo.ok,
        debugCheckIsValid: debugInfo.isValid,
        debugKind: debugInfo.kind,
        debugScopes: debugInfo.scopes,
        granularScopesSummary: granularSummary,
        granularBusinessTargetCount: debugInfo.granularBusinessTargetIds.length,
        accountsHttpStatus: accountsFetch.httpStatus,
        accountsBatchesFetched: accountsFetch.batchesFetched,
        accountsResponseKeys: accountsFetch.responseKeys,
        accountsRawCount: accountsFetch.rows.length,
        missingCredentialCount: missingCredentialPageIds.size,
        directLookupAttempted,
        directLookupLastStatus,
        directLookupLastErrorCode,
        directLookupSawPageWithoutToken,
        businessFallbackAttempted,
        businessesCount,
        ownedPagesRawCount,
        clientPagesRawCount,
        assignedPagesAttempted,
        assignedPagesStatus,
        assignedPagesErrorCode,
        assignedPagesRawCount,
      });

      const hadListedPageWithoutToken =
        accountsFetch.rows.length > 0 ||
        ownedPagesRawCount > 0 ||
        clientPagesRawCount > 0 ||
        assignedPagesRawCount > 0 ||
        missingCredentialPageIds.size > 0 ||
        directLookupSawPageWithoutToken;
      const hadGranularSelectedPageIds = debugInfo.granularPageTargetIds.length > 0;
      const hadGranularOptInZeroTargets =
        debugInfo.ok &&
        debugInfo.granularScopes.some(
          (g) => isPageGranularScopeName(g.scope) && g.targetIds.length === 0
        );
      const usedNonConfigWithBusinessConfig =
        Boolean(creds.configId) && stateRecord.scopeMode !== 'config';

      let errorCode: string;
      let userMessage: string;
      if (hadListedPageWithoutToken) {
        errorCode = 'FACEBOOK_PAGE_TOKEN_MISSING';
        userMessage = !hasBusinessManagement
          ? 'Meta listed your Facebook Page, but did not return a Page access token. Confirm your Facebook account has Full Control / Page task access, and if your Page belongs to a Meta Business Portfolio enable business_management and pages_read_engagement in your Facebook Login for Business configuration.'
          : 'Meta listed your Facebook Page, but did not return a Page access token. Ensure your Facebook account has Full Control / task access on the Page and re-approve Page permissions in Meta Login.';
      } else if (hadGranularSelectedPageIds) {
        errorCode = 'FACEBOOK_SELECTED_PAGE_INACCESSIBLE';
        userMessage = !hasBusinessManagement
          ? `Meta confirmed ${debugInfo.granularPageTargetIds.length} selected Facebook Page(s) in granular_scopes, but filtered them out of /me/accounts (direct Page lookup status ${directLookupLastStatus}${directLookupLastErrorCode ? `, Meta code ${directLookupLastErrorCode}` : ''}). This happens when a Page belongs to a Meta Business Portfolio — add business_management (alongside pages_show_list, pages_read_engagement, and pages_manage_posts) to your Facebook Login for Business configuration.`
          : `Meta confirmed ${debugInfo.granularPageTargetIds.length} selected Facebook Page(s) in granular_scopes, but Page lookup returned no usable Page access token (status ${directLookupLastStatus}${directLookupLastErrorCode ? `, Meta code ${directLookupLastErrorCode}` : ''}). Verify Full Control / Page task assignment in Meta Business Suite.`;
      } else if (usedNonConfigWithBusinessConfig) {
        errorCode = 'FACEBOOK_NO_PAGES_FOUND';
        userMessage =
          'Meta returned 0 Facebook Pages via Page Discovery Only (pages_show_list). Because your Meta App uses Facebook Login for Business, select "Business Login Config (FACEBOOK_LOGIN_CONFIG_ID)", explicitly check/select your Page during Meta Login, and verify business_management / Page asset permissions in Meta App Dashboard.';
      } else if (hadGranularOptInZeroTargets) {
        errorCode = 'FACEBOOK_NO_PAGE_SELECTED';
        userMessage = !hasBusinessManagement
          ? 'Meta authenticated your Facebook profile, but 0 Page assets were bound to this login (granular_scopes target_ids is empty). Reconnect and check your Facebook Page in Meta Login, and if your Page is inside a Meta Business Portfolio / New Pages Experience add business_management to your Meta Business Login configuration.'
          : 'Meta authenticated your Facebook profile, but 0 Page assets were bound to this login (granular_scopes target_ids is empty). Reconnect and select your Facebook Page(s) in the Meta permission prompt.';
      } else if (!hasBusinessManagement) {
        errorCode = 'FACEBOOK_NO_PAGES_FOUND';
        userMessage =
          'No Facebook Page with access was found on this account. During Meta Login, select your Facebook Page(s) when prompted; if your Page is inside a Meta Business Portfolio, add business_management to your Meta Facebook Login for Business configuration and ensure your account is an App Admin/Developer/Tester (if the app is in Development mode).';
      } else {
        errorCode = 'FACEBOOK_NO_PAGES_FOUND';
        userMessage =
          'No Facebook Page with access was found on this account or its Business Portfolios. Verify that your Facebook Page is selected during Meta Login and that your Meta account holds Full Control / task access on that Page.';
      }

      return {
        ok: false,
        httpStatus: 400,
        errorCode,
        userMessage,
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

    // Best-effort Page token debug inspection (never alters confirmed user grantedScopes)
    const pageDebugInfo = await inspectFacebookAccessToken(
      fetchFn,
      creds,
      activeRawPageToken,
      timeoutMs
    );

    // Strictly record only permissions confirmed by Meta /me/permissions; never assume unverified scopes.
    const grantedScopes = perms.granted;
    const resolvedOAuthMode =
      (stateRecord.scopeMode as FacebookOAuthScopeMode | undefined) ??
      (stateRecord.usingConfigId ? 'config' : 'full');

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
        declinedScopes: perms.declined,
        debugTokenScopes: debugInfo.scopes,
        granularScopes: debugInfo.granularScopes,
        activePageTasks: activePage.tasks,
        pageTokenScopes: pageDebugInfo.ok ? pageDebugInfo.scopes : [],
        pageTokenValid: pageDebugInfo.ok ? pageDebugInfo.isValid : null,
        permissionsCheckedAt: nowIso,
        oauthAuthMode: resolvedOAuthMode,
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
      pageTokenDebugOk: pageDebugInfo.ok,
      pageTokenValid: pageDebugInfo.isValid,
      hasPagesManagePosts: grantedScopes.includes('pages_manage_posts'),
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
  options: {
    connectionStore?: FacebookConnectionStore;
    fetchFn?: typeof fetch;
    nowIso?: string;
    timeoutMs?: number;
  } = {}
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

  let pageDebugInfo: FacebookTokenInspection | null = null;
  const creds = getFacebookOAuthCredentials();
  if (options.fetchFn && creds) {
    pageDebugInfo = await inspectFacebookAccessToken(
      options.fetchFn,
      creds,
      pageToken,
      options.timeoutMs ?? 15_000
    );
  }

  await store.selectActiveFacebookPage(userId, {
    pageId: targetPage.pageId,
    pageName: targetPage.pageName,
    pageUrl: targetPage.link,
    profilePictureUrl: targetPage.pictureUrl,
    encryptedAccessToken: reencryptedActive,
    activePageTasks: Array.isArray(targetPage.tasks) ? targetPage.tasks : [],
    ...(pageDebugInfo?.ok
      ? {
          pageTokenScopes: pageDebugInfo.scopes,
          pageTokenValid: pageDebugInfo.isValid,
          permissionsCheckedAt: nowIso,
        }
      : {
          pageTokenValid: null,
        }),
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

export interface VerifyFacebookPermissionsResult {
  connection: PlatformConnectionSummary;
  refreshed: boolean;
  tokenExpired: boolean;
  diagnostics: {
    userPermissionsChecked: boolean;
    userDebugChecked: boolean;
    pageDebugChecked: boolean;
    pageTasksChecked: boolean;
    grantedScopes: string[];
    declinedScopes: string[];
    granularScopes: FacebookGranularScopeEntry[];
    activePageId: string | null;
    activePageName: string | null;
    activePageTasks: string[];
    pageTokenValid: boolean | null;
    pageTokenScopes: string[];
    checkedAt: string;
  };
  pages: FacebookPublicPageItem[];
}

export async function verifyAndRefreshFacebookPermissions(
  userId: string,
  options: {
    connectionStore?: FacebookConnectionStore;
    fetchFn?: typeof fetch;
    nowIso?: string;
    timeoutMs?: number;
  } = {}
): Promise<VerifyFacebookPermissionsResult> {
  const store = options.connectionStore ?? getDefaultFacebookConnectionStore();
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const nowIso = options.nowIso ?? new Date().toISOString();

  const record = await store.getFacebookConnectionRecord(userId);
  if (!record || record.connectionStatus === 'disconnected') {
    throw new AppError(
      'Connect your Facebook Page via Meta OAuth before verifying Meta permissions.',
      {
        statusCode: 400,
        code: 'FACEBOOK_PAGE_NOT_CONNECTED',
        expose: true,
      }
    );
  }

  const creds = getFacebookOAuthCredentials();
  if (!creds || !isTokenEncryptionConfigured() || record.connectionStatus === 'expired') {
    const summary = await store.getFacebookConnectionSummary(userId);
    const pages: FacebookPublicPageItem[] = (record.pages ?? []).map((p) => ({
      pageId: p.pageId,
      pageName: p.pageName,
      pictureUrl: p.pictureUrl,
      link: p.link,
      tasks: Array.isArray(p.tasks) ? p.tasks : [],
      isSelected: p.pageId === record.accountId,
    }));
    return {
      connection: summary,
      refreshed: false,
      tokenExpired: record.connectionStatus === 'expired',
      diagnostics: {
        userPermissionsChecked: false,
        userDebugChecked: false,
        pageDebugChecked: false,
        pageTasksChecked: false,
        grantedScopes: record.grantedScopes ?? [],
        declinedScopes: record.declinedScopes ?? [],
        granularScopes: record.granularScopes ?? [],
        activePageId: record.accountId || null,
        activePageName: record.accountName || null,
        activePageTasks: record.activePageTasks ?? [],
        pageTokenValid: record.pageTokenValid ?? null,
        pageTokenScopes: record.pageTokenScopes ?? [],
        checkedAt: nowIso,
      },
      pages,
    };
  }

  let rawUserToken: string | null = null;
  if (record.encryptedUserAccessToken) {
    try {
      rawUserToken = decryptToken(record.encryptedUserAccessToken, {
        aad: `${userId}:facebook:user`,
      });
    } catch {
      rawUserToken = null;
    }
  }

  let rawPageToken: string | null = null;
  if (record.encryptedAccessToken) {
    try {
      rawPageToken = decryptToken(record.encryptedAccessToken, {
        aad: `${userId}:facebook`,
      });
    } catch {
      rawPageToken = null;
    }
  }

  const [perms, userDebug, pageDebug] = await Promise.all([
    rawUserToken
      ? fetchFacebookPermissions(fetchFn, rawUserToken, timeoutMs)
      : Promise.resolve<FacebookPermissionsInspection | null>(null),
    rawUserToken
      ? inspectFacebookAccessToken(fetchFn, creds, rawUserToken, timeoutMs)
      : Promise.resolve<FacebookTokenInspection | null>(null),
    rawPageToken
      ? inspectFacebookAccessToken(fetchFn, creds, rawPageToken, timeoutMs)
      : Promise.resolve<FacebookTokenInspection | null>(null),
  ]);

  const tokenExpired = Boolean(
    (perms && (perms.httpStatus === 401 || perms.metaErrorCode === 190)) ||
      (userDebug?.ok && userDebug.isValid === false) ||
      (pageDebug?.ok && pageDebug.isValid === false)
  );

  // Also refresh Page tokens & tasks non-destructively via /me/accounts (plus Business Portfolio fallbacks)
  // when userAccessToken is available, so updated config_id / App Review permissions immediately issue a fresh Page token.
  const discoveredOnRefresh = new Map<string, FacebookDiscoveredPageRecord>();
  const refreshMissingCreds = new Set<string>();
  if (rawUserToken && !tokenExpired) {
    try {
      let accFetch = await fetchPaginatedMetaPages(
        fetchFn,
        '/me/accounts',
        'id,name,access_token,picture{url},link,tasks',
        rawUserToken,
        timeoutMs,
        3
      );
      if (!accFetch.ok && (accFetch.httpStatus === 400 || accFetch.httpStatus === 403)) {
        accFetch = await fetchPaginatedMetaPages(
          fetchFn,
          '/me/accounts',
          'id,name,access_token',
          rawUserToken,
          timeoutMs,
          3
        );
      }
      if (accFetch.ok) {
        collectDiscoveredPagesFromRawRows(
          accFetch.rows,
          userId,
          discoveredOnRefresh,
          refreshMissingCreds
        );
      }

      const effectivePerms = perms?.ok ? perms.granted : (record.grantedScopes ?? []);
      const effectiveDebugScopes = userDebug?.ok
        ? userDebug.scopes
        : (record.debugTokenScopes ?? []);
      const refreshHasBusinessMgmt =
        effectivePerms.includes('business_management') ||
        effectiveDebugScopes.includes('business_management') ||
        (userDebug?.granularBusinessTargetIds?.length ?? 0) > 0;

      if (discoveredOnRefresh.size === 0 && refreshHasBusinessMgmt) {
        const bizIds = new Set<string>(userDebug?.granularBusinessTargetIds ?? []);
        const bizUrl = new URL(`${META_GRAPH_BASE_URL}/me/businesses`);
        bizUrl.searchParams.set('fields', 'id,name');
        bizUrl.searchParams.set('limit', '25');
        const bizRes = await fetchFn(bizUrl.toString(), {
          method: 'GET',
          headers: {Authorization: `Bearer ${rawUserToken}`},
          signal: AbortSignal.timeout(timeoutMs),
        }).catch(() => null);
        if (bizRes?.ok) {
          const bizJson = (await bizRes.json().catch(() => null)) as
            | {data?: Array<{id?: string}>}
            | null;
          for (const biz of bizJson?.data ?? []) {
            const id = biz.id?.trim();
            if (id) bizIds.add(id);
          }
        }
        for (const bizId of Array.from(bizIds).slice(0, 5)) {
          for (const edge of ['owned_pages', 'client_pages'] as const) {
            const edgeRes = await fetchPaginatedMetaPages(
              fetchFn,
              `/${encodeURIComponent(bizId)}/${edge}`,
              'id,name,access_token,picture{url},link,tasks',
              rawUserToken,
              timeoutMs,
              2
            ).catch(() => null);
            if (edgeRes?.ok) {
              collectDiscoveredPagesFromRawRows(
                edgeRes.rows,
                userId,
                discoveredOnRefresh,
                refreshMissingCreds
              );
            }
          }
        }
      }

      if (discoveredOnRefresh.size === 0) {
        const assignedRes = await fetchPaginatedMetaPages(
          fetchFn,
          '/me/assigned_pages',
          'id,name,access_token,picture{url},link,tasks',
          rawUserToken,
          timeoutMs,
          2
        ).catch(() => null);
        if (assignedRes?.ok) {
          collectDiscoveredPagesFromRawRows(
            assignedRes.rows,
            userId,
            discoveredOnRefresh,
            refreshMissingCreds
          );
        }
      }
    } catch {
      // Non-fatal: preserve existing stored Page tokens & tasks
    }
  }

  let refreshedActiveEncryptedPageToken: string | undefined;
  let refreshedPageDebug: FacebookTokenInspection | null = null;
  const refreshedActivePageRecord = record.accountId
    ? discoveredOnRefresh.get(record.accountId)
    : undefined;
  if (refreshedActivePageRecord) {
    try {
      const freshRawPageToken = decryptToken(
        refreshedActivePageRecord.encryptedAccessToken,
        {aad: `${userId}:facebook:page:${refreshedActivePageRecord.pageId}`}
      );
      if (freshRawPageToken) {
        refreshedActiveEncryptedPageToken = encryptToken(freshRawPageToken, {
          aad: `${userId}:facebook`,
        });
        refreshedPageDebug = await inspectFacebookAccessToken(
          fetchFn,
          creds,
          freshRawPageToken,
          timeoutMs
        );
      }
    } catch {
      // Non-fatal: fall back to existing active Page token inspection
    }
  }

  // Also refresh active Page tasks non-destructively using the User or Page token
  let refreshedPageTasks: string[] | null =
    refreshedActivePageRecord && refreshedActivePageRecord.tasks.length > 0
      ? refreshedActivePageRecord.tasks
      : null;
  const pageInspectionToken = rawUserToken ?? rawPageToken;
  if (refreshedPageTasks === null && pageInspectionToken && record.accountId) {
    try {
      const nodeUrl = new URL(
        `${META_GRAPH_BASE_URL}/${encodeURIComponent(record.accountId)}`
      );
      nodeUrl.searchParams.set('fields', 'id,name,tasks');
      const nodeRes = await fetchFn(nodeUrl.toString(), {
        method: 'GET',
        headers: {Authorization: `Bearer ${pageInspectionToken}`},
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (nodeRes.ok) {
        const nodeJson = (await nodeRes.json().catch(() => null)) as
          | {id?: string; tasks?: unknown}
          | null;
        if (nodeJson && Array.isArray(nodeJson.tasks)) {
          refreshedPageTasks = nodeJson.tasks
            .map((t) => String(t).trim())
            .filter(Boolean);
        }
      }
    } catch {
      // Non-fatal: preserve existing tasks
    }
  }

  if (tokenExpired) {
    await store.markFacebookConnectionExpired(userId, nowIso);
    const summary = await store.getFacebookConnectionSummary(userId);
    const pages: FacebookPublicPageItem[] = (record.pages ?? []).map((p) => ({
      pageId: p.pageId,
      pageName: p.pageName,
      pictureUrl: p.pictureUrl,
      link: p.link,
      tasks: Array.isArray(p.tasks) ? p.tasks : [],
      isSelected: p.pageId === record.accountId,
    }));
    return {
      connection: summary,
      refreshed: true,
      tokenExpired: true,
      diagnostics: {
        userPermissionsChecked: Boolean(perms?.ok),
        userDebugChecked: Boolean(userDebug?.ok),
        pageDebugChecked: Boolean(pageDebug?.ok),
        pageTasksChecked: refreshedPageTasks !== null,
        grantedScopes: record.grantedScopes ?? [],
        declinedScopes: record.declinedScopes ?? [],
        granularScopes: record.granularScopes ?? [],
        activePageId: record.accountId || null,
        activePageName: record.accountName || null,
        activePageTasks: refreshedPageTasks ?? record.activePageTasks ?? [],
        pageTokenValid: pageDebug?.ok ? pageDebug.isValid : false,
        pageTokenScopes: pageDebug?.ok ? pageDebug.scopes : (record.pageTokenScopes ?? []),
        checkedAt: nowIso,
      },
      pages,
    };
  }

  const effectivePageDebug = refreshedPageDebug?.ok ? refreshedPageDebug : pageDebug;
  const nextGrantedScopes = perms?.ok ? perms.granted : record.grantedScopes ?? [];
  const nextDeclinedScopes = perms?.ok
    ? perms.declined
    : (record.declinedScopes ?? []);
  const nextDebugScopes = userDebug?.ok
    ? userDebug.scopes
    : (record.debugTokenScopes ?? []);
  const nextGranularScopes = userDebug?.ok
    ? userDebug.granularScopes
    : (record.granularScopes ?? []);
  const nextPageTokenScopes = effectivePageDebug?.ok
    ? effectivePageDebug.scopes
    : (record.pageTokenScopes ?? []);
  const nextPageTokenValid = effectivePageDebug?.ok
    ? effectivePageDebug.isValid
    : (record.pageTokenValid ?? null);

  let nextPages: FacebookDiscoveredPageRecord[] =
    discoveredOnRefresh.size > 0
      ? [
          ...(record.pages ?? []).map((existingPage) => {
            const refreshed = discoveredOnRefresh.get(existingPage.pageId);
            return refreshed
              ? {
                  ...refreshed,
                  tasks:
                    refreshed.tasks.length > 0
                      ? refreshed.tasks
                      : existingPage.tasks,
                }
              : existingPage;
          }),
          ...Array.from(discoveredOnRefresh.values()).filter(
            (fresh) => !(record.pages ?? []).some((p) => p.pageId === fresh.pageId)
          ),
        ]
      : (record.pages ?? []);

  const nextActiveTasks =
    refreshedPageTasks ??
    record.activePageTasks ??
    nextPages.find((p) => p.pageId === record.accountId)?.tasks ??
    [];

  if (refreshedPageTasks && record.accountId) {
    nextPages = nextPages.map((p) =>
      p.pageId === record.accountId ? {...p, tasks: refreshedPageTasks} : p
    );
  }

  if (store.updateFacebookPermissionMetadata) {
    await store.updateFacebookPermissionMetadata(userId, {
      ...(refreshedActiveEncryptedPageToken
        ? {encryptedAccessToken: refreshedActiveEncryptedPageToken}
        : {}),
      grantedScopes: nextGrantedScopes,
      declinedScopes: nextDeclinedScopes,
      debugTokenScopes: nextDebugScopes,
      granularScopes: nextGranularScopes,
      activePageTasks: nextActiveTasks,
      pageTokenScopes: nextPageTokenScopes,
      pageTokenValid: nextPageTokenValid,
      permissionsCheckedAt: nowIso,
      pages: nextPages,
      updatedAt: nowIso,
    });
  }

  logger.info('Facebook permissions refreshed non-destructively', {
    userId,
    activePageId: record.accountId,
    permsOk: Boolean(perms?.ok),
    userDebugOk: Boolean(userDebug?.ok),
    pageDebugOk: Boolean(effectivePageDebug?.ok),
    pageTokenRefreshed: Boolean(refreshedActiveEncryptedPageToken),
    grantedScopes: nextGrantedScopes,
    granularScopesCount: nextGranularScopes.length,
    activePageTasks: nextActiveTasks,
    pageTokenValid: nextPageTokenValid,
  });

  const summary = await store.getFacebookConnectionSummary(userId);
  const publicPages: FacebookPublicPageItem[] = nextPages.map((p) => ({
    pageId: p.pageId,
    pageName: p.pageName,
    pictureUrl: p.pictureUrl,
    link: p.link,
    tasks: Array.isArray(p.tasks) ? p.tasks : [],
    isSelected: p.pageId === record.accountId,
  }));

  return {
    connection: summary,
    refreshed: true,
    tokenExpired: false,
    diagnostics: {
      userPermissionsChecked: Boolean(perms?.ok),
      userDebugChecked: Boolean(userDebug?.ok),
      pageDebugChecked: Boolean(effectivePageDebug?.ok),
      pageTasksChecked: refreshedPageTasks !== null,
      grantedScopes: nextGrantedScopes,
      declinedScopes: nextDeclinedScopes,
      granularScopes: nextGranularScopes,
      activePageId: record.accountId || null,
      activePageName: record.accountName || null,
      activePageTasks: nextActiveTasks,
      pageTokenValid: nextPageTokenValid,
      pageTokenScopes: nextPageTokenScopes,
      checkedAt: nowIso,
    },
    pages: publicPages,
  };
}

export interface ValidFacebookPageTokenResult {
  ok: true;
  accessToken: string;
  pageId: string;
  pageName: string;
  grantedScopes: string[];
  pageTasks: string[];
  hasPagesManagePosts: boolean;
  hasPublishVideo: boolean;
  hasGranularPageAccess: boolean;
  hasRequiredPageTask: boolean;
  pageTokenValid: boolean | null;
  canPublishPosts: boolean;
  canStreamLive: boolean;
  publishBlockCode: string | null;
  publishBlockReason: string | null;
}

export interface InvalidFacebookPageTokenResult {
  ok: false;
  status: 'integration_pending' | 'failed';
  errorCode: string;
  errorMessage: string;
}

function resolveFacebookPublishCapabilityForTarget(params: {
  connection: FacebookConnectionRecord;
  pageId: string;
  pageName: string;
  pageTasks: string[];
}): Omit<
  ValidFacebookPageTokenResult,
  'ok' | 'accessToken' | 'pageId' | 'pageName' | 'grantedScopes'
> {
  const caps = evaluateFacebookPageCapabilities(
    {
      ...params.connection,
      accountId: params.pageId,
      accountName: params.pageName,
      activePageTasks: params.pageTasks,
    },
    {isConnected: true}
  );

  let publishBlockCode: string | null = null;
  let publishBlockReason: string | null = null;

  if (!caps.hasPagesManagePosts) {
    publishBlockCode = 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED';
    if (caps.canDiscoverPages === false && (params.connection.grantedScopes?.length ?? 0) === 0) {
      publishBlockReason =
        'Meta has not confirmed pages_manage_posts permission for this Facebook Page connection. Verify Meta permissions or reconnect and approve Page publishing permissions.';
    } else if (caps.businessConfigIdEnabled) {
      publishBlockReason = `Connected Facebook Page (${params.pageName}) only has [${(params.connection.grantedScopes ?? []).join(', ') || 'none'}] — missing pages_manage_posts. Add pages_manage_posts inside your existing Facebook Login for Business configuration (FACEBOOK_LOGIN_CONFIG_ID), complete App Review / Advanced Access if in Live Mode, and reconnect.`;
    } else {
      publishBlockReason = `Connected Facebook Page (${params.pageName}) only has [${(params.connection.grantedScopes ?? []).join(', ') || 'none'}] (missing pages_manage_posts). Video & Reels publishing requires pages_manage_posts approval in Meta App Dashboard.`;
    }
  } else if (!caps.hasGranularPageAccess) {
    publishBlockCode = 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED';
    publishBlockReason = `Meta granted pages_manage_posts only for other Page asset IDs — selected Page "${params.pageName}" (${params.pageId}) is excluded in granular_scopes. Reconnect and authorize "${params.pageName}" in Meta Login.`;
  } else if (!caps.hasRequiredPageTask) {
    publishBlockCode = 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED';
    publishBlockReason = `Connected Facebook Page "${params.pageName}" has tasks [${caps.activePageTasks.join(', ')}], which lack CREATE_CONTENT or MANAGE required to publish Videos & Reels.`;
  } else if (caps.pageTokenValid === false) {
    publishBlockCode = 'FACEBOOK_OAUTH_TOKEN_EXPIRED';
    publishBlockReason = `Meta reported the Page access token for "${params.pageName}" is invalid or expired. Verify Meta Permissions or reconnect your Facebook Page.`;
  }

  return {
    pageTasks: caps.activePageTasks,
    hasPagesManagePosts: caps.hasPagesManagePosts,
    hasPublishVideo: caps.hasPublishVideo,
    hasGranularPageAccess: caps.hasGranularPageAccess,
    hasRequiredPageTask: caps.hasRequiredPageTask,
    pageTokenValid: caps.pageTokenValid,
    canPublishPosts: caps.canPublishVideos,
    canStreamLive: caps.canStreamLive,
    publishBlockCode,
    publishBlockReason,
  };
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
        const capDetails = resolveFacebookPublishCapabilityForTarget({
          connection,
          pageId: specificPage.pageId,
          pageName: specificPage.pageName,
          pageTasks: Array.isArray(specificPage.tasks) ? specificPage.tasks : [],
        });
        return {
          ok: true,
          accessToken,
          pageId: specificPage.pageId,
          pageName: specificPage.pageName,
          grantedScopes: connection.grantedScopes ?? [],
          ...capDetails,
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
    const activeMatchedPage = connection.pages?.find((p) => p.pageId === pageId);
    const activeTasks =
      Array.isArray(connection.activePageTasks) && connection.activePageTasks.length > 0
        ? connection.activePageTasks
        : Array.isArray(activeMatchedPage?.tasks)
          ? activeMatchedPage.tasks
          : [];
    const capDetails = resolveFacebookPublishCapabilityForTarget({
      connection,
      pageId,
      pageName: connection.accountName || 'Facebook Page',
      pageTasks: activeTasks,
    });
    return {
      ok: true,
      accessToken,
      pageId,
      pageName: connection.accountName || 'Facebook Page',
      grantedScopes: connection.grantedScopes ?? [],
      ...capDetails,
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
