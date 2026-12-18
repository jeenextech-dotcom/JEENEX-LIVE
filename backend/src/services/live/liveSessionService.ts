import crypto from 'node:crypto';
import {FieldValue, Timestamp, type Firestore} from 'firebase-admin/firestore';
import {getEnv} from '../../config/env.js';
import {getFirebaseAdminDb, getFirebaseAdminStatus} from '../../config/firebaseAdmin.js';
import type {PlatformId} from '../../types/publishing.js';
import {AppError, NotFoundError, ValidationError} from '../../utils/errors.js';
import {logger} from '../../utils/logger.js';
import {
  uploadFacebookThumbnailToVideo,
  type UploadFacebookThumbnailResult,
} from '../platforms/facebookPublishingService.js';
import {
  uploadYouTubeThumbnailToVideo,
  type UploadYouTubeThumbnailResult,
} from '../platforms/youtubePublishingService.js';
import {isFirestoreMissingIndexError} from '../publishing/publishingJobService.js';
import {
  checkFacebookLiveEligibility,
  createFacebookLiveBroadcast,
  endFacebookLiveBroadcast,
  fetchFacebookLiveComments,
  pollFacebookLiveStatus,
  resolveFacebookLiveTargetVideoId,
  sendFacebookLiveComment,
  type FacebookLiveEligibilityResult,
} from './facebookLiveService.js';
import {
  detectFfmpegRelayCapabilities,
  getSharedLiveRelayManager,
  scrubRtmpSecretsFromText,
  type FfmpegRelayCapabilities,
  type LiveRelayMetrics,
  type LiveRelayProcessManager,
  type LiveRelayTarget,
} from './ffmpegRelayService.js';
import {
  checkInstagramLiveEligibility,
  createInstagramLiveBroadcast,
  endInstagramLiveBroadcast,
  fetchInstagramLiveComments,
  INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE,
  pollInstagramLiveStatus,
  type InstagramLiveEligibilityResult,
} from './instagramLiveService.js';
import {
  checkYouTubeLiveEligibility,
  createYouTubeLiveBroadcast,
  endYouTubeLiveBroadcast,
  fetchYouTubeLiveChatMessages,
  pollYouTubeLiveStatus,
  resolveYouTubeLiveChatId,
  sendYouTubeLiveChatMessage,
  type YouTubeLiveEligibilityResult,
} from './youtubeLiveService.js';

export type LiveSessionLifecycleStatus =
  | 'preparing'
  | 'live'
  | 'ended'
  | 'failed';

export type LiveDestinationRuntimeStatus =
  | 'not_selected'
  | 'preparing'
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'ended'
  | 'failed'
  | 'not_available';

export interface LiveDestinationPublicState {
  platform: PlatformId;
  selected: boolean;
  status: LiveDestinationRuntimeStatus;
  externalBroadcastId: string | null;
  watchUrl: string | null;
  concurrentViewers: number;
  platformStatusRaw: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface LiveSessionPublicSummary {
  sessionId: string;
  userId: string;
  title: string;
  description: string;
  resolution: '480p' | '720p' | '1080p';
  aspectRatio: '9:16' | '16:9';
  privacyStatus: 'public' | 'unlisted' | 'private';
  status: LiveSessionLifecycleStatus;
  totalConcurrentViewers: number;
  startedAt: string | null;
  endedAt: string | null;
  durationSeconds: number;
  createdAt: string;
  updatedAt: string;
  relay: {
    active: boolean;
    chunksReceived: number;
    bytesReceived: number;
    lastChunkAt: string | null;
    lastError: string | null;
  };
  destinations: Record<PlatformId, LiveDestinationPublicState>;
}

export interface LiveSessionThumbnailUploadResult {
  youtube?: UploadYouTubeThumbnailResult;
  facebook?: UploadFacebookThumbnailResult;
  instagram?: {
    uploaded: false;
    warningCode: string;
    warningMessage: string;
  };
}

export interface LiveChatCommentItem {
  id: string;
  platform: PlatformId;
  authorName: string;
  authorAvatarUrl?: string | null;
  message: string;
  createdAt: string;
  isHost?: boolean;
}

export interface LiveChatPlatformAvailability {
  available: boolean;
  canReply: boolean;
  reason: string | null;
}

export interface LiveSessionCommentsResponse {
  sessionId: string;
  comments: LiveChatCommentItem[];
  nextYouTubePageToken: string | null;
  availability: Record<PlatformId, LiveChatPlatformAvailability>;
  checkedAt: string;
}

export interface LiveEligibilitySnapshot {
  checkedAt: string;
  relay: FfmpegRelayCapabilities;
  platforms: {
    youtube: YouTubeLiveEligibilityResult;
    facebook: FacebookLiveEligibilityResult;
    instagram: InstagramLiveEligibilityResult;
  };
}

export interface StartLiveSessionInput {
  userId: string;
  title: string;
  description: string;
  resolution?: '480p' | '720p' | '1080p';
  aspectRatio?: '9:16' | '16:9';
  privacyStatus?: 'public' | 'unlisted' | 'private';
  facebookPageId?: string | null;
  platforms: Record<PlatformId, boolean>;
}

export interface StartLiveSessionResult {
  session: LiveSessionPublicSummary;
  wsTicket: string;
  wsPath: string;
  wsTicketExpiresAt: string;
}

export interface LiveSessionHistoryRecord {
  sessionId: string;
  userId: string;
  title: string;
  description: string;
  resolution: '480p' | '720p' | '1080p';
  aspectRatio?: '9:16' | '16:9';
  privacyStatus: 'public' | 'unlisted' | 'private';
  status: LiveSessionLifecycleStatus;
  durationSeconds: number;
  peakViewers: number;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
  updatedAt: string;
  destinations: Record<PlatformId, LiveDestinationPublicState>;
}

export interface LiveSessionStore {
  saveSession(record: LiveSessionHistoryRecord): Promise<void>;
  listSessionsByUser(userId: string, limitCount?: number): Promise<LiveSessionHistoryRecord[]>;
  getSessionById(sessionId: string): Promise<LiveSessionHistoryRecord | null>;
  appendAuditLog(
    userId: string,
    action: string,
    metadata: Record<string, unknown>
  ): Promise<void>;
}

const ALL_PLATFORMS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

function toIsoStringSafe(value: unknown, fallback = new Date().toISOString()): string {
  if (typeof value === 'string') return value;
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as {toDate?: unknown}).toDate === 'function'
  ) {
    return (value as {toDate: () => Date}).toDate().toISOString();
  }
  return fallback;
}

function buildDestinationRecord(
  platform: PlatformId,
  selected: boolean
): LiveDestinationPublicState {
  return {
    platform,
    selected,
    status: selected ? 'preparing' : 'not_selected',
    externalBroadcastId: null,
    watchUrl: null,
    concurrentViewers: 0,
    platformStatusRaw: null,
    errorCode: null,
    errorMessage: null,
  };
}

export class FirestoreLiveSessionStore implements LiveSessionStore {
  constructor(
    private readonly getDb: () => Firestore = getFirebaseAdminDb,
    private readonly isFirestoreReady: () => boolean = () =>
      getFirebaseAdminStatus().firestoreReady
  ) {}

  async saveSession(record: LiveSessionHistoryRecord): Promise<void> {
    if (!this.isFirestoreReady()) {
      return;
    }
    const db = this.getDb();
    const docRef = db.collection('live_sessions').doc(record.sessionId);

    const payload = {
      sessionId: record.sessionId,
      userId: record.userId,
      title: record.title,
      description: record.description,
      resolution: record.resolution,
      aspectRatio: record.aspectRatio ?? '16:9',
      privacyStatus: record.privacyStatus,
      status: record.status,
      durationSeconds: record.durationSeconds,
      peakViewers: record.peakViewers,
      startedAt: record.startedAt ? Timestamp.fromDate(new Date(record.startedAt)) : null,
      endedAt: record.endedAt ? Timestamp.fromDate(new Date(record.endedAt)) : null,
      createdAt: Timestamp.fromDate(new Date(record.createdAt)),
      updatedAt: record.updatedAt,
      destinations: record.destinations,
    };

    const batch = db.batch();
    batch.set(docRef, payload, {merge: true});

    for (const platform of ALL_PLATFORMS) {
      const dest = record.destinations[platform];
      const destRef = db
        .collection('live_session_destinations')
        .doc(`${record.sessionId}_${platform}`);
      batch.set(
        destRef,
        {
          sessionId: record.sessionId,
          userId: record.userId,
          platform,
          selected: dest.selected,
          status: dest.status,
          externalBroadcastId: dest.externalBroadcastId,
          watchUrl: dest.watchUrl,
          concurrentViewers: dest.concurrentViewers,
          errorCode: dest.errorCode,
          errorMessage: dest.errorMessage,
          updatedAt: record.updatedAt,
        },
        {merge: true}
      );
    }

    await batch.commit();
  }

  private mapSessionDoc(
    docId: string,
    data: Record<string, unknown>,
    fallbackUserId: string
  ): LiveSessionHistoryRecord {
    const rawDest = (data.destinations ?? {}) as Partial<
      Record<PlatformId, LiveDestinationPublicState>
    >;
    return {
      sessionId: typeof data.sessionId === 'string' ? data.sessionId : docId,
      userId: String(data.userId ?? fallbackUserId),
      title: String(data.title ?? 'Live Session'),
      description: typeof data.description === 'string' ? data.description : '',
      resolution:
        data.resolution === '480p' ||
        data.resolution === '720p' ||
        data.resolution === '1080p'
          ? data.resolution
          : '720p',
      aspectRatio: data.aspectRatio === '9:16' ? '9:16' : '16:9',
      privacyStatus:
        data.privacyStatus === 'unlisted' || data.privacyStatus === 'private'
          ? data.privacyStatus
          : 'public',
      status:
        data.status === 'preparing' ||
        data.status === 'live' ||
        data.status === 'ended' ||
        data.status === 'failed'
          ? data.status
          : 'ended',
      durationSeconds:
        typeof data.durationSeconds === 'number' && Number.isFinite(data.durationSeconds)
          ? data.durationSeconds
          : 0,
      peakViewers:
        typeof data.peakViewers === 'number' && Number.isFinite(data.peakViewers)
          ? data.peakViewers
          : 0,
      startedAt: data.startedAt ? toIsoStringSafe(data.startedAt) : null,
      endedAt: data.endedAt ? toIsoStringSafe(data.endedAt) : null,
      createdAt: toIsoStringSafe(data.createdAt),
      updatedAt:
        typeof data.updatedAt === 'string'
          ? data.updatedAt
          : toIsoStringSafe(data.createdAt),
      destinations: {
        youtube: rawDest.youtube ?? buildDestinationRecord('youtube', false),
        facebook: rawDest.facebook ?? buildDestinationRecord('facebook', false),
        instagram: rawDest.instagram ?? buildDestinationRecord('instagram', false),
      },
    };
  }

  async listSessionsByUser(
    userId: string,
    limitCount = 30
  ): Promise<LiveSessionHistoryRecord[]> {
    if (!this.isFirestoreReady()) {
      return [];
    }
    const db = this.getDb();
    try {
      const snap = await db
        .collection('live_sessions')
        .where('userId', '==', userId)
        .orderBy('createdAt', 'desc')
        .limit(limitCount)
        .get();

      return snap.docs.map((doc) =>
        this.mapSessionDoc(doc.id, doc.data() as Record<string, unknown>, userId)
      );
    } catch (error) {
      if (!isFirestoreMissingIndexError(error)) {
        throw error;
      }
      logger.warn(
        'Firestore composite index missing or building for live_sessions (userId ASC, createdAt DESC); using single-field fallback query',
        {
          collection: 'live_sessions',
          requiredIndex: 'userId ASC, createdAt DESC',
        }
      );
      const userSnap = await db
        .collection('live_sessions')
        .where('userId', '==', userId)
        .get();
      return userSnap.docs
        .map((doc) =>
          this.mapSessionDoc(doc.id, doc.data() as Record<string, unknown>, userId)
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limitCount);
    }
  }

  async getSessionById(sessionId: string): Promise<LiveSessionHistoryRecord | null> {
    if (!this.isFirestoreReady()) {
      return null;
    }
    const db = this.getDb();
    const doc = await db.collection('live_sessions').doc(sessionId).get();
    if (!doc.exists) return null;
    const data = doc.data() as Record<string, unknown>;
    return this.mapSessionDoc(doc.id, data, '');
  }

  async appendAuditLog(
    userId: string,
    action: string,
    metadata: Record<string, unknown>
  ): Promise<void> {
    if (!this.isFirestoreReady()) {
      return;
    }
    const db = this.getDb();
    await db.collection('audit_logs').add({
      userId,
      action,
      timestamp: FieldValue.serverTimestamp(),
      metadata,
    });
  }
}

export class InMemoryLiveSessionStore implements LiveSessionStore {
  private sessions = new Map<string, LiveSessionHistoryRecord>();
  public auditLogs: Array<{userId: string; action: string; metadata: Record<string, unknown>}> =
    [];

  async saveSession(record: LiveSessionHistoryRecord): Promise<void> {
    this.sessions.set(record.sessionId, structuredClone(record));
  }

  async listSessionsByUser(userId: string, limitCount = 30): Promise<LiveSessionHistoryRecord[]> {
    return Array.from(this.sessions.values())
      .filter((s) => s.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limitCount)
      .map((s) => structuredClone(s));
  }

  async getSessionById(sessionId: string): Promise<LiveSessionHistoryRecord | null> {
    const found = this.sessions.get(sessionId);
    return found ? structuredClone(found) : null;
  }

  async appendAuditLog(
    userId: string,
    action: string,
    metadata: Record<string, unknown>
  ): Promise<void> {
    this.auditLogs.push({userId, action, metadata});
  }
}

interface InternalLiveRuntimeSession {
  summary: LiveSessionPublicSummary;
  peakViewers: number;
  facebookPageId: string | null;
  facebookLiveVideoAssetId: string | null;
  youtubeStreamId: string | null;
  youtubeLiveChatId: string | null;
  activeTicketNonce: string | null;
  wsTicketExpiresAtMs: number;
  privateRtmpTargets: LiveRelayTarget[];
}

export interface LiveSessionServiceDeps {
  store?: LiveSessionStore;
  relayManager?: LiveRelayProcessManager;
  detectRelay?: (forceRefresh?: boolean) => Promise<FfmpegRelayCapabilities>;
  checkYouTubeEligibility?: typeof checkYouTubeLiveEligibility;
  createYouTubeBroadcast?: typeof createYouTubeLiveBroadcast;
  pollYouTubeStatus?: typeof pollYouTubeLiveStatus;
  endYouTubeBroadcast?: typeof endYouTubeLiveBroadcast;
  checkFacebookEligibility?: typeof checkFacebookLiveEligibility;
  createFacebookBroadcast?: typeof createFacebookLiveBroadcast;
  pollFacebookStatus?: typeof pollFacebookLiveStatus;
  endFacebookBroadcast?: typeof endFacebookLiveBroadcast;
  checkInstagramEligibility?: typeof checkInstagramLiveEligibility;
  createInstagramBroadcast?: typeof createInstagramLiveBroadcast;
  pollInstagramStatus?: typeof pollInstagramLiveStatus;
  endInstagramBroadcast?: typeof endInstagramLiveBroadcast;
  uploadYouTubeThumbnail?: typeof uploadYouTubeThumbnailToVideo;
  uploadFacebookThumbnail?: typeof uploadFacebookThumbnailToVideo;
  fetchFn?: typeof fetch;
  ticketHmacSecret?: string;
}

const EPHEMERAL_FALLBACK_HMAC_KEY = crypto.randomBytes(32);

function resolveTicketHmacKey(overrideSecret?: string): Buffer {
  const raw = overrideSecret ?? getEnv().TOKEN_ENCRYPTION_KEY;
  if (raw) {
    return crypto.createHash('sha256').update(`jeenex-live-ws:${raw}`).digest();
  }
  return EPHEMERAL_FALLBACK_HMAC_KEY;
}

function mapYouTubeLifecycleToRuntime(
  lifeCycleStatus: string,
  streamStatus: string,
  relayActive: boolean,
  chunksReceived: number
): LiveDestinationRuntimeStatus {
  const lower = lifeCycleStatus.toLowerCase();
  if (lower === 'live') return 'live';
  if (lower === 'complete' || lower === 'revoked') return 'ended';
  if (lower === 'testing' || lower === 'liveStarting') return 'connecting';
  if (streamStatus === 'active' || (relayActive && chunksReceived > 0)) {
    return 'connecting';
  }
  return relayActive ? 'connecting' : 'preparing';
}

function mapFacebookStatusToRuntime(
  fbStatus: string,
  relayActive: boolean,
  chunksReceived: number
): LiveDestinationRuntimeStatus {
  const upper = fbStatus.toUpperCase();
  if (upper === 'LIVE') return 'live';
  if (upper === 'LIVE_STOPPED' || upper === 'VOD' || upper === 'PROCESSING') {
    return 'ended';
  }
  if (upper === 'ERROR') return 'failed';
  return relayActive && chunksReceived > 0 ? 'connecting' : 'preparing';
}

function mapInstagramStatusToRuntime(
  igStatus: string,
  relayActive: boolean,
  chunksReceived: number
): LiveDestinationRuntimeStatus {
  const upper = igStatus.toUpperCase();
  if (upper === 'LIVE' || upper === 'STARTED') return 'live';
  if (upper === 'STOPPED' || upper === 'ENDED') return 'ended';
  return relayActive && chunksReceived > 0 ? 'connecting' : 'preparing';
}

function defaultRelayMetrics(sessionId: string): LiveRelayMetrics {
  return {
    sessionId,
    active: false,
    startedAt: null,
    chunksReceived: 0,
    bytesReceived: 0,
    lastChunkAt: null,
    targetPlatforms: [],
    exitCode: null,
    exitSignal: null,
    lastError: null,
  };
}

export class LiveSessionCoordinator {
  private readonly store: LiveSessionStore;
  private readonly relayManager: LiveRelayProcessManager;
  private readonly detectRelay: (forceRefresh?: boolean) => Promise<FfmpegRelayCapabilities>;
  private readonly checkYouTubeEligibility: typeof checkYouTubeLiveEligibility;
  private readonly createYouTubeBroadcast: typeof createYouTubeLiveBroadcast;
  private readonly pollYouTubeStatus: typeof pollYouTubeLiveStatus;
  private readonly endYouTubeBroadcast: typeof endYouTubeLiveBroadcast;
  private readonly checkFacebookEligibility: typeof checkFacebookLiveEligibility;
  private readonly createFacebookBroadcast: typeof createFacebookLiveBroadcast;
  private readonly pollFacebookStatus: typeof pollFacebookLiveStatus;
  private readonly endFacebookBroadcast: typeof endFacebookLiveBroadcast;
  private readonly checkInstagramEligibility: typeof checkInstagramLiveEligibility;
  private readonly createInstagramBroadcast: typeof createInstagramLiveBroadcast;
  private readonly pollInstagramStatus: typeof pollInstagramLiveStatus;
  private readonly endInstagramBroadcast: typeof endInstagramLiveBroadcast;
  private readonly uploadYouTubeThumbnail: typeof uploadYouTubeThumbnailToVideo;
  private readonly uploadFacebookThumbnail: typeof uploadFacebookThumbnailToVideo;
  private readonly fetchFn?: typeof fetch;
  private readonly ticketHmacSecretOverride?: string;

  private runtimeSessions = new Map<string, InternalLiveRuntimeSession>();

  constructor(deps: LiveSessionServiceDeps = {}) {
    this.store = deps.store ?? new FirestoreLiveSessionStore();
    this.relayManager = deps.relayManager ?? getSharedLiveRelayManager();
    this.detectRelay = deps.detectRelay ?? detectFfmpegRelayCapabilities;
    this.checkYouTubeEligibility =
      deps.checkYouTubeEligibility ?? checkYouTubeLiveEligibility;
    this.createYouTubeBroadcast =
      deps.createYouTubeBroadcast ?? createYouTubeLiveBroadcast;
    this.pollYouTubeStatus = deps.pollYouTubeStatus ?? pollYouTubeLiveStatus;
    this.endYouTubeBroadcast = deps.endYouTubeBroadcast ?? endYouTubeLiveBroadcast;
    this.checkFacebookEligibility =
      deps.checkFacebookEligibility ?? checkFacebookLiveEligibility;
    this.createFacebookBroadcast =
      deps.createFacebookBroadcast ?? createFacebookLiveBroadcast;
    this.pollFacebookStatus = deps.pollFacebookStatus ?? pollFacebookLiveStatus;
    this.endFacebookBroadcast = deps.endFacebookBroadcast ?? endFacebookLiveBroadcast;
    this.checkInstagramEligibility =
      deps.checkInstagramEligibility ?? checkInstagramLiveEligibility;
    this.createInstagramBroadcast =
      deps.createInstagramBroadcast ?? createInstagramLiveBroadcast;
    this.pollInstagramStatus = deps.pollInstagramStatus ?? pollInstagramLiveStatus;
    this.endInstagramBroadcast =
      deps.endInstagramBroadcast ?? endInstagramLiveBroadcast;
    this.uploadYouTubeThumbnail =
      deps.uploadYouTubeThumbnail ?? uploadYouTubeThumbnailToVideo;
    this.uploadFacebookThumbnail =
      deps.uploadFacebookThumbnail ?? uploadFacebookThumbnailToVideo;
    this.fetchFn = deps.fetchFn;
    this.ticketHmacSecretOverride = deps.ticketHmacSecret;
  }

  public getRelayManager(): LiveRelayProcessManager {
    return this.relayManager;
  }

  public async getEligibility(
    userId: string,
    options: {facebookPageId?: string | null; refreshRelay?: boolean} = {}
  ): Promise<LiveEligibilitySnapshot> {
    const [relay, youtube, facebook, instagram] = await Promise.all([
      this.detectRelay(Boolean(options.refreshRelay)),
      this.checkYouTubeEligibility(userId),
      this.checkFacebookEligibility(userId, {pageId: options.facebookPageId}),
      this.checkInstagramEligibility(userId),
    ]);

    return {
      checkedAt: new Date().toISOString(),
      relay,
      platforms: {
        youtube,
        facebook,
        instagram,
      },
    };
  }

  private signWsTicket(params: {
    sessionId: string;
    userId: string;
    nonce: string;
    expiresAtMs: number;
  }): string {
    const payload = `${params.sessionId}.${params.userId}.${params.nonce}.${params.expiresAtMs}`;
    const sig = crypto
      .createHmac('sha256', resolveTicketHmacKey(this.ticketHmacSecretOverride))
      .update(payload)
      .digest('base64url');
    return `${params.nonce}.${params.expiresAtMs}.${sig}`;
  }

  public verifyAndConsumeWsTicket(params: {
    sessionId: string;
    ticket: string;
  }): {ok: true; userId: string} | {ok: false; reason: string} {
    const runtime = this.runtimeSessions.get(params.sessionId);
    if (!runtime) {
      return {ok: false, reason: 'Live session not found or already closed.'};
    }
    if (runtime.summary.status === 'ended' || runtime.summary.status === 'failed') {
      return {ok: false, reason: 'Live session has already ended.'};
    }
    if (!runtime.activeTicketNonce) {
      return {ok: false, reason: 'WebSocket ingest ticket has already been consumed.'};
    }

    const parts = params.ticket.split('.');
    if (parts.length !== 3) {
      return {ok: false, reason: 'Malformed WebSocket ingest ticket.'};
    }
    const [nonce, expStr, providedSig] = parts as [string, string, string];
    const expiresAtMs = Number(expStr);
    if (!nonce || !Number.isFinite(expiresAtMs) || Date.now() > expiresAtMs) {
      return {ok: false, reason: 'WebSocket ingest ticket expired.'};
    }
    if (nonce !== runtime.activeTicketNonce) {
      return {ok: false, reason: 'WebSocket ingest ticket mismatch.'};
    }

    const expectedTicket = this.signWsTicket({
      sessionId: params.sessionId,
      userId: runtime.summary.userId,
      nonce,
      expiresAtMs,
    });
    const expectedSig = expectedTicket.split('.')[2] ?? '';
    const a = Buffer.from(providedSig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return {ok: false, reason: 'Invalid WebSocket ingest ticket signature.'};
    }

    // Single-use consumption
    runtime.activeTicketNonce = null;
    return {ok: true, userId: runtime.summary.userId};
  }

  public markRelayChunkReceived(sessionId: string): void {
    const runtime = this.runtimeSessions.get(sessionId);
    if (!runtime) return;
    if (runtime.summary.status === 'preparing') {
      runtime.summary.status = 'live';
      runtime.summary.startedAt = runtime.summary.startedAt ?? new Date().toISOString();
      runtime.summary.updatedAt = new Date().toISOString();
    }
    const metrics = this.relayManager.getRelayMetrics(sessionId);
    if (metrics) {
      runtime.summary.relay = {
        active: metrics.active,
        chunksReceived: metrics.chunksReceived,
        bytesReceived: metrics.bytesReceived,
        lastChunkAt: metrics.lastChunkAt,
        lastError: metrics.lastError,
      };
    }
  }

  private toHistoryRecord(runtime: InternalLiveRuntimeSession): LiveSessionHistoryRecord {
    return {
      sessionId: runtime.summary.sessionId,
      userId: runtime.summary.userId,
      title: runtime.summary.title,
      description: runtime.summary.description,
      resolution: runtime.summary.resolution,
      aspectRatio: runtime.summary.aspectRatio,
      privacyStatus: runtime.summary.privacyStatus,
      status: runtime.summary.status,
      durationSeconds: runtime.summary.durationSeconds,
      peakViewers: runtime.peakViewers,
      startedAt: runtime.summary.startedAt,
      endedAt: runtime.summary.endedAt,
      createdAt: runtime.summary.createdAt,
      updatedAt: runtime.summary.updatedAt,
      destinations: structuredClone(runtime.summary.destinations),
    };
  }

  public async startLiveSession(
    input: StartLiveSessionInput
  ): Promise<StartLiveSessionResult> {
    const cleanTitle = input.title.trim();
    if (!cleanTitle) {
      throw new ValidationError('A broadcast title is required to go live.');
    }

    const selectedPlatforms = ALL_PLATFORMS.filter((p) => Boolean(input.platforms[p]));
    if (selectedPlatforms.length === 0) {
      throw new ValidationError(
        'Select at least one platform (YouTube, Facebook Page, or Instagram) before going live.'
      );
    }

    // Fail-fast before creating orphaned remote broadcasts if the host lacks FFmpeg + RTMPS
    const relayCaps = await this.detectRelay();
    if (!relayCaps.available) {
      throw new AppError(
        relayCaps.reason ??
          'Real-time camera-to-RTMP relay requires FFmpeg with RTMPS TLS support on the backend host.',
        {
          statusCode: 503,
          code: 'LIVE_RELAY_UNAVAILABLE',
          expose: true,
        }
      );
    }
    if (selectedPlatforms.length > 1 && !relayCaps.teeSupported) {
      throw new AppError(
        'FFmpeg on this backend does not support the tee muxer needed for simultaneous multi-platform streaming.',
        {
          statusCode: 503,
          code: 'LIVE_RELAY_MULTI_TARGET_UNAVAILABLE',
          expose: true,
        }
      );
    }

    const sessionId = `live_${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const resolution = input.resolution ?? '720p';
    const aspectRatio = input.aspectRatio === '9:16' ? '9:16' : '16:9';
    const privacyStatus = input.privacyStatus ?? 'public';

    const destinations: Record<PlatformId, LiveDestinationPublicState> = {
      youtube: buildDestinationRecord('youtube', Boolean(input.platforms.youtube)),
      facebook: buildDestinationRecord('facebook', Boolean(input.platforms.facebook)),
      instagram: buildDestinationRecord('instagram', Boolean(input.platforms.instagram)),
    };

    const rtmpTargets: LiveRelayTarget[] = [];
    let youtubeStreamId: string | null = null;
    let youtubeLiveChatId: string | null = null;
    let facebookPageId: string | null = input.facebookPageId ?? null;
    let facebookLiveVideoAssetId: string | null = null;

    await Promise.all(
      selectedPlatforms.map(async (platform) => {
        if (platform === 'youtube') {
          const yt = await this.createYouTubeBroadcast({
            userId: input.userId,
            title: cleanTitle,
            description: input.description.trim(),
            privacyStatus,
            resolution,
          });
          if (yt.ok) {
            youtubeStreamId = yt.streamId;
            youtubeLiveChatId = yt.liveChatId ?? null;
            destinations.youtube = {
              platform: 'youtube',
              selected: true,
              status: 'connecting',
              externalBroadcastId: yt.broadcastId,
              watchUrl: yt.watchUrl,
              concurrentViewers: 0,
              platformStatusRaw: yt.lifeCycleStatus,
              errorCode: null,
              errorMessage: null,
            };
            rtmpTargets.push({platform: 'youtube', rtmpUrl: yt.rtmpIngestUrl});
          } else {
            destinations.youtube = {
              platform: 'youtube',
              selected: true,
              status: 'failed',
              externalBroadcastId: null,
              watchUrl: null,
              concurrentViewers: 0,
              platformStatusRaw: null,
              errorCode: yt.errorCode,
              errorMessage: yt.errorMessage,
            };
          }
          return;
        }

        if (platform === 'facebook') {
          const fb = await this.createFacebookBroadcast({
            userId: input.userId,
            pageId: input.facebookPageId,
            title: cleanTitle,
            description: input.description.trim(),
          });
          if (fb.ok) {
            facebookPageId = fb.pageId;
            facebookLiveVideoAssetId = fb.liveVideoVideoId ?? null;
            destinations.facebook = {
              platform: 'facebook',
              selected: true,
              status: 'connecting',
              externalBroadcastId: fb.liveVideoId,
              watchUrl: fb.watchUrl,
              concurrentViewers: 0,
              platformStatusRaw: fb.liveStatus,
              errorCode: null,
              errorMessage: null,
            };
            rtmpTargets.push({platform: 'facebook', rtmpUrl: fb.rtmpIngestUrl});
          } else {
            destinations.facebook = {
              platform: 'facebook',
              selected: true,
              status: 'failed',
              externalBroadcastId: null,
              watchUrl: null,
              concurrentViewers: 0,
              platformStatusRaw: null,
              errorCode: fb.errorCode,
              errorMessage: fb.errorMessage,
            };
          }
          return;
        }

        const ig = await this.createInstagramBroadcast({
          userId: input.userId,
          title: cleanTitle,
        });
        if (ig.ok) {
          destinations.instagram = {
            platform: 'instagram',
            selected: true,
            status: 'connecting',
            externalBroadcastId: ig.liveMediaId,
            watchUrl: ig.watchUrl,
            concurrentViewers: 0,
            platformStatusRaw: ig.liveStatus,
            errorCode: null,
            errorMessage: null,
          };
          rtmpTargets.push({platform: 'instagram', rtmpUrl: ig.rtmpIngestUrl});
        } else {
          destinations.instagram = {
            platform: 'instagram',
            selected: true,
            status: 'not_available',
            externalBroadcastId: null,
            watchUrl: null,
            concurrentViewers: 0,
            platformStatusRaw: null,
            errorCode: ig.errorCode,
            errorMessage: INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE,
          };
        }
      })
    );

    if (rtmpTargets.length === 0) {
      const reasons = selectedPlatforms
        .map(
          (p) =>
            `${p.toUpperCase()}: ${destinations[p].errorMessage ?? 'Rejected by platform API'}`
        )
        .join(' | ');
      throw new AppError(
        `No selected platform accepted the live broadcast. ${reasons}`,
        {
          statusCode: 502,
          code: 'ALL_LIVE_DESTINATIONS_FAILED',
          details: {destinations},
          expose: true,
        }
      );
    }

    const relayMetrics = await this.relayManager.startRelay({
      sessionId,
      targets: rtmpTargets,
      resolution,
      aspectRatio,
      onExit: ({error}) => {
        const activeRuntime = this.runtimeSessions.get(sessionId);
        if (!activeRuntime) return;
        if (error && activeRuntime.summary.status !== 'ended') {
          activeRuntime.summary.relay.active = false;
          activeRuntime.summary.relay.lastError = scrubRtmpSecretsFromText(error);
          activeRuntime.summary.updatedAt = new Date().toISOString();
        }
      },
    });

    const ticketNonce = crypto.randomBytes(16).toString('hex');
    const wsTicketExpiresAtMs = Date.now() + 2 * 60 * 1000;
    const wsTicket = this.signWsTicket({
      sessionId,
      userId: input.userId,
      nonce: ticketNonce,
      expiresAtMs: wsTicketExpiresAtMs,
    });

    const summary: LiveSessionPublicSummary = {
      sessionId,
      userId: input.userId,
      title: cleanTitle,
      description: input.description.trim(),
      resolution,
      aspectRatio,
      privacyStatus,
      status: 'preparing',
      totalConcurrentViewers: 0,
      startedAt: nowIso,
      endedAt: null,
      durationSeconds: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      relay: {
        active: relayMetrics.active,
        chunksReceived: relayMetrics.chunksReceived,
        bytesReceived: relayMetrics.bytesReceived,
        lastChunkAt: relayMetrics.lastChunkAt,
        lastError: relayMetrics.lastError,
      },
      destinations,
    };

    const runtime: InternalLiveRuntimeSession = {
      summary,
      peakViewers: 0,
      facebookPageId,
      facebookLiveVideoAssetId,
      youtubeStreamId,
      youtubeLiveChatId,
      activeTicketNonce: ticketNonce,
      wsTicketExpiresAtMs,
      privateRtmpTargets: rtmpTargets,
    };

    this.runtimeSessions.set(sessionId, runtime);

    await this.store
      .saveSession(this.toHistoryRecord(runtime))
      .catch((err) => {
        logger.warn('Failed to persist initial live session metadata', {
          sessionId,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
      });

    await this.store
      .appendAuditLog(input.userId, 'LIVE_SESSION_STARTED', {
        sessionId,
        resolution,
        aspectRatio,
        targets: rtmpTargets.map((t) => t.platform),
      })
      .catch(() => undefined);

    return {
      session: structuredClone(summary),
      wsTicket,
      wsPath: '/api/v1/live/ws',
      wsTicketExpiresAt: new Date(wsTicketExpiresAtMs).toISOString(),
    };
  }

  public async applyLiveSessionThumbnail(
    userId: string,
    sessionId: string,
    imageBuffer: Buffer,
    mimeType: string
  ): Promise<LiveSessionThumbnailUploadResult> {
    if (imageBuffer.length === 0) {
      throw new ValidationError('Thumbnail image payload is empty.');
    }
    const normalizedMime = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
    if (
      normalizedMime !== 'image/jpeg' &&
      normalizedMime !== 'image/jpg' &&
      normalizedMime !== 'image/png' &&
      normalizedMime !== 'image/webp'
    ) {
      throw new ValidationError(
        'Live stream thumbnails must be JPEG, PNG, or WebP images.'
      );
    }

    const runtime = this.runtimeSessions.get(sessionId);
    const stored = runtime ? null : await this.store.getSessionById(sessionId);
    const sessionOwner = runtime?.summary.userId ?? stored?.userId;
    const destinations = runtime?.summary.destinations ?? stored?.destinations;

    if (!destinations || sessionOwner !== userId) {
      throw new NotFoundError('Live session was not found.');
    }

    const result: LiveSessionThumbnailUploadResult = {};
    const tasks: Promise<void>[] = [];

    if (destinations.youtube.selected && destinations.youtube.externalBroadcastId) {
      const broadcastId = destinations.youtube.externalBroadcastId;
      tasks.push(
        this.uploadYouTubeThumbnail(
          {
            userId,
            videoId: broadcastId,
            imageBuffer,
            mimeType: normalizedMime,
          },
          {fetchFn: this.fetchFn}
        ).then((res) => {
          result.youtube = res;
        })
      );
    }

    if (destinations.facebook.selected && destinations.facebook.externalBroadcastId) {
      const liveVideoId = destinations.facebook.externalBroadcastId;
      const pageId = runtime?.facebookPageId ?? null;
      tasks.push(
        (async () => {
          const targetVideoId =
            runtime?.facebookLiveVideoAssetId ||
            (await resolveFacebookLiveTargetVideoId(userId, pageId, liveVideoId, {
              fetchFn: this.fetchFn,
            }));
          if (!targetVideoId) {
            result.facebook = {
              uploaded: false,
              warningCode: 'FACEBOOK_LIVE_THUMBNAIL_TARGET_MISSING',
              warningMessage:
                'Facebook did not expose an underlying video ID for this live stream yet, so the thumbnail could not be attached.',
            };
            return;
          }
          if (runtime) {
            runtime.facebookLiveVideoAssetId = targetVideoId;
          }
          result.facebook = await this.uploadFacebookThumbnail(
            {
              userId,
              pageId,
              videoId: targetVideoId,
              imageBuffer,
              mimeType: normalizedMime,
            },
            {fetchFn: this.fetchFn}
          );
        })()
      );
    }

    if (destinations.instagram.selected) {
      result.instagram = {
        uploaded: false,
        warningCode: 'INSTAGRAM_LIVE_THUMBNAIL_UNSUPPORTED',
        warningMessage:
          'Instagram Live does not support pre-stream custom thumbnails via Meta Graph API.',
      };
    }

    await Promise.all(tasks);
    return result;
  }

  public async pollLiveSession(
    userId: string,
    sessionId: string
  ): Promise<LiveSessionPublicSummary> {
    const runtime = this.runtimeSessions.get(sessionId);
    if (!runtime) {
      const stored = await this.store.getSessionById(sessionId);
      if (!stored || stored.userId !== userId) {
        throw new NotFoundError('Live session was not found.');
      }
      const metrics = this.relayManager.getRelayMetrics(sessionId) ?? defaultRelayMetrics(sessionId);
      return {
        ...stored,
        aspectRatio: stored.aspectRatio ?? '16:9',
        totalConcurrentViewers: stored.peakViewers,
        relay: {
          active: metrics.active,
          chunksReceived: metrics.chunksReceived,
          bytesReceived: metrics.bytesReceived,
          lastChunkAt: metrics.lastChunkAt,
          lastError: metrics.lastError,
        },
      };
    }

    if (runtime.summary.userId !== userId) {
      throw new NotFoundError('Live session was not found.');
    }

    const metrics = this.relayManager.getRelayMetrics(sessionId) ?? defaultRelayMetrics(sessionId);
    runtime.summary.relay = {
      active: metrics.active,
      chunksReceived: metrics.chunksReceived,
      bytesReceived: metrics.bytesReceived,
      lastChunkAt: metrics.lastChunkAt,
      lastError: metrics.lastError,
    };

    const dest = runtime.summary.destinations;
    const pollTasks: Promise<void>[] = [];

    if (
      dest.youtube.selected &&
      dest.youtube.externalBroadcastId &&
      runtime.youtubeStreamId &&
      dest.youtube.status !== 'failed' &&
      dest.youtube.status !== 'ended'
    ) {
      const broadcastId = dest.youtube.externalBroadcastId;
      const streamId = runtime.youtubeStreamId;
      pollTasks.push(
        this.pollYouTubeStatus({userId, broadcastId, streamId}).then((res) => {
          if (!res.ok) {
            dest.youtube.errorMessage = res.errorMessage;
            return;
          }
          dest.youtube.platformStatusRaw = res.lifeCycleStatus;
          dest.youtube.concurrentViewers = res.concurrentViewers;
          dest.youtube.status = mapYouTubeLifecycleToRuntime(
            res.lifeCycleStatus,
            res.streamStatus,
            metrics.active,
            metrics.chunksReceived
          );
        })
      );
    }

    if (
      dest.facebook.selected &&
      dest.facebook.externalBroadcastId &&
      dest.facebook.status !== 'failed' &&
      dest.facebook.status !== 'ended'
    ) {
      const liveVideoId = dest.facebook.externalBroadcastId;
      pollTasks.push(
        this.pollFacebookStatus({
          userId,
          pageId: runtime.facebookPageId,
          liveVideoId,
        }).then((res) => {
          if (!res.ok) {
            dest.facebook.errorMessage = res.errorMessage;
            return;
          }
          dest.facebook.platformStatusRaw = res.liveStatus;
          dest.facebook.concurrentViewers = res.concurrentViewers;
          if (res.watchUrl) dest.facebook.watchUrl = res.watchUrl;
          dest.facebook.status = mapFacebookStatusToRuntime(
            res.liveStatus,
            metrics.active,
            metrics.chunksReceived
          );
        })
      );
    }

    if (
      dest.instagram.selected &&
      dest.instagram.externalBroadcastId &&
      dest.instagram.status !== 'not_available' &&
      dest.instagram.status !== 'failed' &&
      dest.instagram.status !== 'ended'
    ) {
      const liveMediaId = dest.instagram.externalBroadcastId;
      pollTasks.push(
        this.pollInstagramStatus({
          userId,
          liveMediaId,
          autoStartIfReady: true,
        }).then((res) => {
          if (!res.ok) {
            dest.instagram.errorMessage = res.errorMessage;
            return;
          }
          dest.instagram.platformStatusRaw = res.liveStatus;
          dest.instagram.status = mapInstagramStatusToRuntime(
            res.liveStatus,
            metrics.active,
            metrics.chunksReceived
          );
        })
      );
    }

    await Promise.all(pollTasks);

    const anyLive = ALL_PLATFORMS.some((p) => dest[p].status === 'live');
    if (anyLive || (metrics.active && metrics.chunksReceived > 0)) {
      runtime.summary.status = 'live';
    }

    const totalViewers = ALL_PLATFORMS.reduce(
      (sum, p) => sum + (dest[p].selected ? dest[p].concurrentViewers : 0),
      0
    );
    runtime.summary.totalConcurrentViewers = totalViewers;
    if (totalViewers > runtime.peakViewers) {
      runtime.peakViewers = totalViewers;
    }

    if (runtime.summary.startedAt && runtime.summary.status !== 'ended') {
      runtime.summary.durationSeconds = Math.max(
        0,
        Math.floor((Date.now() - Date.parse(runtime.summary.startedAt)) / 1000)
      );
    }
    runtime.summary.updatedAt = new Date().toISOString();

    return structuredClone(runtime.summary);
  }

  public async stopLiveSession(
    userId: string,
    sessionId: string
  ): Promise<LiveSessionPublicSummary> {
    const runtime = this.runtimeSessions.get(sessionId);
    if (!runtime) {
      const stored = await this.store.getSessionById(sessionId);
      if (!stored || stored.userId !== userId) {
        throw new NotFoundError('Live session was not found.');
      }
      await this.relayManager.stopRelay(sessionId);
      return {
        ...stored,
        aspectRatio: stored.aspectRatio ?? '16:9',
        totalConcurrentViewers: stored.peakViewers,
        relay: {
          active: false,
          chunksReceived: 0,
          bytesReceived: 0,
          lastChunkAt: null,
          lastError: null,
        },
      };
    }

    if (runtime.summary.userId !== userId) {
      throw new NotFoundError('Live session was not found.');
    }

    runtime.activeTicketNonce = null;
    const finalMetrics = await this.relayManager.stopRelay(sessionId);
    const endedAtIso = new Date().toISOString();
    const dest = runtime.summary.destinations;

    const endTasks: Promise<void>[] = [];

    if (dest.youtube.selected && dest.youtube.externalBroadcastId) {
      const broadcastId = dest.youtube.externalBroadcastId;
      endTasks.push(
        this.endYouTubeBroadcast({userId, broadcastId}).then((res) => {
          dest.youtube.status = 'ended';
          dest.youtube.platformStatusRaw = res.lifeCycleStatus;
          if (!res.ok && res.errorMessage) {
            dest.youtube.errorMessage = res.errorMessage;
          }
        })
      );
    }

    if (dest.facebook.selected && dest.facebook.externalBroadcastId) {
      const liveVideoId = dest.facebook.externalBroadcastId;
      endTasks.push(
        this.endFacebookBroadcast({
          userId,
          pageId: runtime.facebookPageId,
          liveVideoId,
        }).then((res) => {
          dest.facebook.status = 'ended';
          dest.facebook.platformStatusRaw = res.liveStatus;
          if (!res.ok && res.errorMessage) {
            dest.facebook.errorMessage = res.errorMessage;
          }
        })
      );
    }

    if (
      dest.instagram.selected &&
      dest.instagram.externalBroadcastId &&
      dest.instagram.status !== 'not_available'
    ) {
      const liveMediaId = dest.instagram.externalBroadcastId;
      endTasks.push(
        this.endInstagramBroadcast({userId, liveMediaId}).then((res) => {
          dest.instagram.status = 'ended';
          dest.instagram.platformStatusRaw = res.liveStatus;
          if (!res.ok && res.errorMessage) {
            dest.instagram.errorMessage = res.errorMessage;
          }
        })
      );
    }

    await Promise.all(endTasks);

    const startedMs = runtime.summary.startedAt
      ? Date.parse(runtime.summary.startedAt)
      : Date.parse(runtime.summary.createdAt);
    const durationSeconds = Number.isNaN(startedMs)
      ? 0
      : Math.max(0, Math.floor((Date.parse(endedAtIso) - startedMs) / 1000));

    runtime.summary.status = 'ended';
    runtime.summary.endedAt = endedAtIso;
    runtime.summary.updatedAt = endedAtIso;
    runtime.summary.durationSeconds = durationSeconds;
    runtime.summary.relay = {
      active: false,
      chunksReceived: finalMetrics?.chunksReceived ?? runtime.summary.relay.chunksReceived,
      bytesReceived: finalMetrics?.bytesReceived ?? runtime.summary.relay.bytesReceived,
      lastChunkAt: finalMetrics?.lastChunkAt ?? runtime.summary.relay.lastChunkAt,
      lastError: finalMetrics?.lastError ?? runtime.summary.relay.lastError,
    };

    const snapshot = structuredClone(runtime.summary);
    await this.store.saveSession(this.toHistoryRecord(runtime)).catch((err) => {
      logger.warn('Failed to persist ended live session metadata', {
        sessionId,
        error: err instanceof Error ? err.message : 'Unknown error',
      });
    });

    await this.store
      .appendAuditLog(userId, 'LIVE_SESSION_ENDED', {
        sessionId,
        durationSeconds,
        peakViewers: runtime.peakViewers,
      })
      .catch(() => undefined);

    this.runtimeSessions.delete(sessionId);
    return snapshot;
  }

  public async stopAllActiveRelaysOnShutdown(): Promise<void> {
    const activeIds = Array.from(this.runtimeSessions.keys());
    await Promise.all(
      activeIds.map((id) => this.relayManager.stopRelay(id).catch(() => null))
    );
  }

  public async listUserHistory(
    userId: string,
    limitCount = 30
  ): Promise<LiveSessionHistoryRecord[]> {
    return this.store.listSessionsByUser(userId, limitCount);
  }

  public async getLiveComments(
    userId: string,
    sessionId: string,
    options: {ytPageToken?: string | null} = {}
  ): Promise<LiveSessionCommentsResponse> {
    const runtime = this.runtimeSessions.get(sessionId);
    const stored = runtime ? null : await this.store.getSessionById(sessionId);
    const owner = runtime?.summary.userId ?? stored?.userId;
    const destinations = runtime?.summary.destinations ?? stored?.destinations;

    if (!destinations || owner !== userId) {
      throw new NotFoundError('Live session was not found.');
    }

    const availability: Record<PlatformId, LiveChatPlatformAvailability> = {
      youtube: {available: false, canReply: false, reason: 'YouTube is not active in this live session.'},
      facebook: {available: false, canReply: false, reason: 'Facebook Page is not active in this live session.'},
      instagram: {available: false, canReply: false, reason: 'Instagram is not active in this live session.'},
    };
    const comments: LiveChatCommentItem[] = [];
    let nextYouTubePageToken: string | null = null;
    const tasks: Promise<void>[] = [];

    if (destinations.youtube.selected && destinations.youtube.externalBroadcastId) {
      const broadcastId = destinations.youtube.externalBroadcastId;
      tasks.push(
        (async () => {
          let chatId = runtime?.youtubeLiveChatId ?? null;
          if (!chatId) {
            chatId = await resolveYouTubeLiveChatId(userId, broadcastId, {
              fetchFn: this.fetchFn,
            });
            if (runtime && chatId) {
              runtime.youtubeLiveChatId = chatId;
            }
          }
          if (!chatId) {
            availability.youtube = {
              available: false,
              canReply: false,
              reason: 'YouTube live chat ID is not ready yet or chat is disabled on this broadcast.',
            };
            return;
          }
          const ytRes = await fetchYouTubeLiveChatMessages(
            {
              userId,
              liveChatId: chatId,
              pageToken: options.ytPageToken,
            },
            {fetchFn: this.fetchFn}
          );
          availability.youtube = {
            available: ytRes.available,
            canReply: ytRes.available,
            reason: ytRes.reason,
          };
          nextYouTubePageToken = ytRes.nextPageToken;
          for (const msg of ytRes.messages) {
            comments.push({
              id: `yt_${msg.id}`,
              platform: 'youtube',
              authorName: msg.authorName,
              authorAvatarUrl: msg.authorAvatarUrl,
              message: msg.message,
              createdAt: msg.publishedAt,
              isHost: msg.isChatOwner,
            });
          }
        })()
      );
    }

    if (destinations.facebook.selected && destinations.facebook.externalBroadcastId) {
      const liveVideoId = destinations.facebook.externalBroadcastId;
      const pageId = runtime?.facebookPageId ?? null;
      tasks.push(
        (async () => {
          const fbRes = await fetchFacebookLiveComments(
            {userId, pageId, liveVideoId},
            {fetchFn: this.fetchFn}
          );
          availability.facebook = {
            available: fbRes.available,
            canReply: fbRes.canReply,
            reason: fbRes.reason,
          };
          for (const c of fbRes.comments) {
            comments.push({
              id: `fb_${c.id}`,
              platform: 'facebook',
              authorName: c.authorName,
              message: c.message,
              createdAt: c.createdTime,
              isHost: c.isPageOwner,
            });
          }
        })()
      );
    }

    if (
      destinations.instagram.selected &&
      destinations.instagram.externalBroadcastId &&
      destinations.instagram.status !== 'not_available'
    ) {
      const liveMediaId = destinations.instagram.externalBroadcastId;
      tasks.push(
        (async () => {
          const igRes = await fetchInstagramLiveComments(
            {userId, liveMediaId},
            {fetchFn: this.fetchFn}
          );
          availability.instagram = {
            available: igRes.available,
            canReply: igRes.canReply,
            reason: igRes.reason,
          };
          for (const c of igRes.comments) {
            comments.push({
              id: `ig_${c.id}`,
              platform: 'instagram',
              authorName: c.authorName,
              message: c.message,
              createdAt: c.timestamp,
            });
          }
        })()
      );
    } else if (destinations.instagram.selected) {
      availability.instagram = {
        available: false,
        canReply: false,
        reason: destinations.instagram.errorMessage || INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE,
      };
    }

    await Promise.all(tasks);

    comments.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

    return {
      sessionId,
      comments,
      nextYouTubePageToken,
      availability,
      checkedAt: new Date().toISOString(),
    };
  }

  public async postLiveComment(
    userId: string,
    sessionId: string,
    input: {
      message: string;
      platforms?: PlatformId[];
    }
  ): Promise<{
    sent: Partial<Record<PlatformId, {ok: boolean; errorMessage: string | null}>>;
    commentsAdded: LiveChatCommentItem[];
  }> {
    const cleanMessage = input.message.trim();
    if (!cleanMessage) {
      throw new ValidationError('Comment message cannot be empty.');
    }

    const runtime = this.runtimeSessions.get(sessionId);
    const stored = runtime ? null : await this.store.getSessionById(sessionId);
    const owner = runtime?.summary.userId ?? stored?.userId;
    const destinations = runtime?.summary.destinations ?? stored?.destinations;

    if (!destinations || owner !== userId) {
      throw new NotFoundError('Live session was not found.');
    }

    const targetPlatforms =
      input.platforms && input.platforms.length > 0
        ? input.platforms
        : ALL_PLATFORMS.filter((p) => destinations[p].selected && Boolean(destinations[p].externalBroadcastId));

    const sent: Partial<Record<PlatformId, {ok: boolean; errorMessage: string | null}>> = {};
    const commentsAdded: LiveChatCommentItem[] = [];
    const tasks: Promise<void>[] = [];

    if (targetPlatforms.includes('youtube') && destinations.youtube.externalBroadcastId) {
      const broadcastId = destinations.youtube.externalBroadcastId;
      tasks.push(
        (async () => {
          let chatId = runtime?.youtubeLiveChatId ?? null;
          if (!chatId) {
            chatId = await resolveYouTubeLiveChatId(userId, broadcastId, {
              fetchFn: this.fetchFn,
            });
            if (runtime && chatId) runtime.youtubeLiveChatId = chatId;
          }
          if (!chatId) {
            sent.youtube = {ok: false, errorMessage: 'YouTube liveChatId is unavailable.'};
            return;
          }
          const res = await sendYouTubeLiveChatMessage(
            {userId, liveChatId: chatId, messageText: cleanMessage},
            {fetchFn: this.fetchFn}
          );
          sent.youtube = {ok: res.ok, errorMessage: res.errorMessage};
          if (res.ok && res.message) {
            commentsAdded.push({
              id: `yt_${res.message.id}`,
              platform: 'youtube',
              authorName: res.message.authorName,
              authorAvatarUrl: res.message.authorAvatarUrl,
              message: res.message.message,
              createdAt: res.message.publishedAt,
              isHost: true,
            });
          }
        })()
      );
    }

    if (targetPlatforms.includes('facebook') && destinations.facebook.externalBroadcastId) {
      const liveVideoId = destinations.facebook.externalBroadcastId;
      const pageId = runtime?.facebookPageId ?? null;
      tasks.push(
        (async () => {
          const res = await sendFacebookLiveComment(
            {userId, pageId, liveVideoId, messageText: cleanMessage},
            {fetchFn: this.fetchFn}
          );
          sent.facebook = {ok: res.ok, errorMessage: res.errorMessage};
          if (res.ok && res.comment) {
            commentsAdded.push({
              id: `fb_${res.comment.id}`,
              platform: 'facebook',
              authorName: res.comment.authorName,
              message: res.comment.message,
              createdAt: res.comment.createdTime,
              isHost: true,
            });
          }
        })()
      );
    }

    if (targetPlatforms.includes('instagram')) {
      sent.instagram = {
        ok: false,
        errorMessage: 'Meta Graph API does not allow host replies onto Instagram Live comments.',
      };
    }

    await Promise.all(tasks);
    return {sent, commentsAdded};
  }
}

const defaultCoordinator = new LiveSessionCoordinator();

export function getSharedLiveSessionCoordinator(): LiveSessionCoordinator {
  return defaultCoordinator;
}
