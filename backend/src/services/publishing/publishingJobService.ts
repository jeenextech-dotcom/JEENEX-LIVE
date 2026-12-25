import crypto from 'node:crypto';
import {FieldValue, type Firestore} from 'firebase-admin/firestore';
import {getFirebaseAdminDb} from '../../config/firebaseAdmin.js';
import type {
  ContentLibraryRecord,
  PlatformId,
  PlatformPublishStatus,
  PlatformRetryEntry,
  PublishingJobRecord,
} from '../../types/publishing.js';
import {logger} from '../../utils/logger.js';
import {ALL_PLATFORMS, computeOverallJobStatus} from './publishingStatusService.js';

export const DEFAULT_SCHEDULE_LOCK_TTL_MS = 10 * 60 * 1000;
export const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;

export type ScheduleEligibilityReason =
  | 'eligible'
  | 'cancelled'
  | 'not_instagram_scheduler'
  | 'already_published'
  | 'ineligible_status'
  | 'not_due'
  | 'retry_backoff'
  | 'active_lock';

export function isScheduleLockActive(
  job: Pick<PublishingJobRecord, 'executionLockId' | 'lockedAt'>,
  nowMs: number,
  lockTtlMs: number = DEFAULT_SCHEDULE_LOCK_TTL_MS
): boolean {
  if (!job.executionLockId || !job.lockedAt) {
    return false;
  }
  const lockedAtMs = Date.parse(job.lockedAt);
  if (Number.isNaN(lockedAtMs)) {
    return false;
  }
  const lockAge = nowMs - lockedAtMs;
  // Treat corrupted timestamps far in the future as expired while still honoring
  // genuine active locks under small cross-instance clock skew.
  if (lockAge < -MAX_FUTURE_CLOCK_SKEW_MS) {
    return false;
  }
  return lockAge < lockTtlMs;
}

/**
 * Returns true if a job must be protected from history deletion (active scheduled,
 * pending reminder, queued/in-flight publishing, or currently locked by the scheduler).
 */
export function isJobProtectedFromHistoryDeletion(
  job: Pick<
    PublishingJobRecord,
    'overallStatus' | 'platformStatuses' | 'executionLockId' | 'lockedAt'
  >,
  nowMs: number = Date.now()
): boolean {
  if (isScheduleLockActive(job, nowMs)) {
    return true;
  }
  const activeOverallStatuses = new Set<string>([
    'scheduled',
    'reminder_pending',
    'publishing',
    'waiting',
  ]);
  if (activeOverallStatuses.has(job.overallStatus)) {
    return true;
  }
  const activePlatformStatuses = new Set<PlatformPublishStatus>([
    'scheduled',
    'reminder_pending',
    'uploading',
    'processing',
    'waiting',
  ]);
  return ALL_PLATFORMS.some((platform) =>
    activePlatformStatuses.has(job.platformStatuses[platform])
  );
}

export function isPlatformEnabledInJob(
  job: PublishingJobRecord,
  platform: PlatformId
): boolean {
  if (platform === 'youtube') return Boolean(job.youtubeContent?.enabled);
  if (platform === 'facebook') return Boolean(job.facebookContent?.enabled);
  return Boolean(job.instagramContent?.enabled);
}

export function getDueBackendSchedulerPlatforms(
  job: PublishingJobRecord,
  nowMs: number
): PlatformId[] {
  if (job.cancelledAt || job.overallStatus === 'cancelled') {
    return [];
  }
  if (job.scheduledAt) {
    const scheduledMs = Date.parse(job.scheduledAt);
    if (!Number.isNaN(scheduledMs) && scheduledMs > nowMs) {
      return [];
    }
  }

  const due: PlatformId[] = [];
  for (const platform of ALL_PLATFORMS) {
    if (!isPlatformEnabledInJob(job, platform)) {
      continue;
    }
    if (job.platformScheduleTypes?.[platform] !== 'backend_scheduler') {
      continue;
    }
    if (
      job.platformStatuses[platform] === 'published' ||
      Boolean(job.platformPostIds[platform])
    ) {
      continue;
    }
    if (
      job.platformStatuses[platform] !== 'scheduled' &&
      job.platformStatuses[platform] !== 'uploading'
    ) {
      continue;
    }
    const platformRetryIso =
      job.platformRetryAfterAt?.[platform] ?? job.retryAfterAt ?? null;
    if (platformRetryIso) {
      const retryMs = Date.parse(platformRetryIso);
      if (!Number.isNaN(retryMs) && retryMs > nowMs) {
        continue;
      }
    }
    due.push(platform);
  }
  return due;
}

export function classifyUnifiedScheduleEligibility(
  job: PublishingJobRecord,
  nowMs: number,
  lockTtlMs: number = DEFAULT_SCHEDULE_LOCK_TTL_MS
): ScheduleEligibilityReason {
  if (job.cancelledAt || job.overallStatus === 'cancelled') {
    return 'cancelled';
  }
  const backendScheduledEnabled = ALL_PLATFORMS.filter(
    (p) =>
      isPlatformEnabledInJob(job, p) &&
      job.platformScheduleTypes?.[p] === 'backend_scheduler'
  );
  if (backendScheduledEnabled.length === 0) {
    return 'not_instagram_scheduler';
  }
  const pendingOrUploading = backendScheduledEnabled.filter(
    (p) =>
      job.platformStatuses[p] !== 'published' && !Boolean(job.platformPostIds[p])
  );
  if (pendingOrUploading.length === 0) {
    return 'already_published';
  }
  const eligibleStatus = pendingOrUploading.filter(
    (p) =>
      job.platformStatuses[p] === 'scheduled' ||
      job.platformStatuses[p] === 'uploading'
  );
  if (eligibleStatus.length === 0) {
    return 'ineligible_status';
  }
  if (job.scheduledAt) {
    const scheduledMs = Date.parse(job.scheduledAt);
    if (!Number.isNaN(scheduledMs) && scheduledMs > nowMs) {
      return 'not_due';
    }
  }
  const anyBackoffElapsed = eligibleStatus.some((p) => {
    const retryIso = job.platformRetryAfterAt?.[p] ?? job.retryAfterAt ?? null;
    if (!retryIso) return true;
    const retryMs = Date.parse(retryIso);
    return Number.isNaN(retryMs) || retryMs <= nowMs;
  });
  if (!anyBackoffElapsed) {
    return 'retry_backoff';
  }
  if (isScheduleLockActive(job, nowMs, lockTtlMs)) {
    return 'active_lock';
  }
  return 'eligible';
}

export function classifyInstagramScheduleEligibility(
  job: PublishingJobRecord,
  nowMs: number,
  lockTtlMs: number = DEFAULT_SCHEDULE_LOCK_TTL_MS
): ScheduleEligibilityReason {
  if (job.cancelledAt || job.overallStatus === 'cancelled') {
    return 'cancelled';
  }
  if (
    !job.instagramContent?.enabled ||
    job.platformScheduleTypes?.instagram !== 'backend_scheduler'
  ) {
    return 'not_instagram_scheduler';
  }
  if (
    job.platformStatuses.instagram === 'published' ||
    Boolean(job.platformPostIds.instagram)
  ) {
    return 'already_published';
  }
  if (
    job.platformStatuses.instagram !== 'scheduled' &&
    job.platformStatuses.instagram !== 'uploading'
  ) {
    return 'ineligible_status';
  }
  if (job.scheduledAt) {
    const scheduledMs = Date.parse(job.scheduledAt);
    if (!Number.isNaN(scheduledMs) && scheduledMs > nowMs) {
      return 'not_due';
    }
  }
  const igRetryIso =
    job.platformRetryAfterAt?.instagram ?? job.retryAfterAt ?? null;
  if (igRetryIso) {
    const retryAfterMs = Date.parse(igRetryIso);
    if (!Number.isNaN(retryAfterMs) && retryAfterMs > nowMs) {
      return 'retry_backoff';
    }
  }
  if (isScheduleLockActive(job, nowMs, lockTtlMs)) {
    return 'active_lock';
  }
  return 'eligible';
}

export function isFirestoreMissingIndexError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const code = (error as {code?: unknown}).code;
  const message =
    error instanceof Error
      ? error.message
      : typeof (error as {message?: unknown}).message === 'string'
        ? String((error as {message?: unknown}).message)
        : '';
  const upperMsg = message.toUpperCase();
  if (
    code === 9 ||
    code === 'failed-precondition' ||
    code === 'FAILED_PRECONDITION'
  ) {
    return (
      upperMsg.includes('INDEX') ||
      upperMsg.includes('FAILED_PRECONDITION') ||
      code === 9
    );
  }
  return (
    upperMsg.includes('FAILED_PRECONDITION') &&
    (upperMsg.includes('INDEX') || upperMsg.includes('REQUIRES AN INDEX'))
  );
}

export type ClaimImmediatePublishResult =
  | {status: 'claimed'; job: PublishingJobRecord; targetPlatforms: PlatformId[]; previousScheduledAt: string | null}
  | {status: 'not_found'}
  | {status: 'already_published'}
  | {status: 'already_cancelled'}
  | {status: 'currently_publishing'}
  | {status: 'no_platforms'};

export function buildImmediatePublishClaim(
  job: PublishingJobRecord,
  userId: string,
  lockId: string,
  nowIso: string,
  lockTtlMs: number = DEFAULT_SCHEDULE_LOCK_TTL_MS
): ClaimImmediatePublishResult {
  if (job.userId !== userId) {
    return {status: 'not_found'};
  }
  if (job.overallStatus === 'published') {
    return {status: 'already_published'};
  }
  if (job.overallStatus === 'cancelled' || Boolean(job.cancelledAt)) {
    return {status: 'already_cancelled'};
  }
  const parsedNowMs = Date.parse(nowIso);
  const nowMs = Number.isNaN(parsedNowMs) ? Date.now() : parsedNowMs;
  if (isScheduleLockActive(job, nowMs, lockTtlMs) && job.overallStatus === 'publishing') {
    return {status: 'currently_publishing'};
  }

  const targetPlatforms = ALL_PLATFORMS.filter((platform) => {
    if (!isPlatformEnabledInJob(job, platform)) return false;
    const status = job.platformStatuses[platform];
    if (status === 'published' || Boolean(job.platformPostIds[platform])) return false;
    if (status === 'not_selected' || status === 'cancelled') return false;
    return true;
  });

  if (targetPlatforms.length === 0) {
    return {status: 'no_platforms'};
  }

  const nextStatuses = {...job.platformStatuses};
  const nextScheduleTypes: Record<PlatformId, PublishingJobRecord['platformScheduleTypes'] extends Record<PlatformId, infer T> | undefined ? T : never> = {
    youtube: job.platformScheduleTypes?.youtube ?? 'none',
    facebook: job.platformScheduleTypes?.facebook ?? 'none',
    instagram: job.platformScheduleTypes?.instagram ?? 'none',
  };
  const nextPlatformRetryAfterAt: Partial<Record<PlatformId, string | null>> = {
    ...(job.platformRetryAfterAt ?? {}),
  };

  for (const platform of targetPlatforms) {
    nextStatuses[platform] = 'uploading';
    nextScheduleTypes[platform] = 'none';
    nextPlatformRetryAfterAt[platform] = null;
  }

  const previousScheduledAt = job.scheduledAt ?? null;
  const updated: PublishingJobRecord = {
    ...job,
    youtubeContent: targetPlatforms.includes('youtube')
      ? {...job.youtubeContent, publishAt: null}
      : job.youtubeContent,
    facebookContent: targetPlatforms.includes('facebook')
      ? {...job.facebookContent, publishAt: null}
      : job.facebookContent,
    platformStatuses: nextStatuses,
    overallStatus: computeOverallJobStatus(nextStatuses),
    scheduleMode: 'immediate',
    scheduledAt: null,
    platformScheduleTypes: nextScheduleTypes,
    instagramReminderNote: targetPlatforms.includes('instagram')
      ? null
      : job.instagramReminderNote ?? null,
    executionLockId: lockId,
    lockedAt: nowIso,
    retryAfterAt: null,
    platformRetryAfterAt: nextPlatformRetryAfterAt,
    updatedAt: nowIso,
  };

  return {
    status: 'claimed',
    job: updated,
    targetPlatforms,
    previousScheduledAt,
  };
}

export interface PublishingStore {
  getJobById(jobId: string): Promise<PublishingJobRecord | null>;
  findJobByIdempotencyKey(userId: string, idempotencyKey: string): Promise<PublishingJobRecord | null>;
  listJobsByUser(userId: string, limitCount?: number): Promise<PublishingJobRecord[]>;
  listDueScheduledJobs(
    nowIso: string,
    limitCount?: number,
    options?: {userId?: string}
  ): Promise<PublishingJobRecord[]>;
  acquireScheduleLock(
    jobId: string,
    lockId: string,
    nowIso: string,
    lockTtlMs: number
  ): Promise<PublishingJobRecord | null>;
  claimJobForImmediatePublish?(
    jobId: string,
    userId: string,
    lockId: string,
    nowIso: string,
    lockTtlMs: number
  ): Promise<ClaimImmediatePublishResult>;
  saveJob(job: PublishingJobRecord): Promise<void>;
  deleteJob?(jobId: string, userId: string): Promise<boolean>;
  upsertContentLibrary(item: ContentLibraryRecord): Promise<void>;
  appendAuditLog(userId: string, action: string, metadata: Record<string, unknown>): Promise<void>;
}

function buildContentTitle(job: PublishingJobRecord): string {
  return (
    job.youtubeContent.title.trim() ||
    job.facebookContent.title?.trim() ||
    job.facebookContent.caption.trim().slice(0, 80) ||
    job.instagramContent.caption.trim().slice(0, 80) ||
    job.videoFileReference.fileName ||
    'Untitled Broadcast Content'
  );
}

export function buildContentLibraryRecord(job: PublishingJobRecord): ContentLibraryRecord {
  return {
    contentId: job.jobId,
    userId: job.userId,
    jobId: job.jobId,
    sourceType: job.sourceType,
    title: buildContentTitle(job),
    thumbnailName: job.thumbnailReference?.fileName ?? null,
    durationSeconds: job.videoFileReference.durationSeconds,
    aspectRatio: job.videoFileReference.aspectRatio ?? null,
    overallStatus: job.overallStatus,
    platformStatuses: {...job.platformStatuses},
    publishedUrls: {...job.publishedUrls},
    ...(job.platformThumbnailStates
      ? {platformThumbnailStates: structuredClone(job.platformThumbnailStates)}
      : {}),
    ...(job.scheduleMode ? {scheduleMode: job.scheduleMode} : {}),
    ...(job.scheduledAt !== undefined ? {scheduledAt: job.scheduledAt} : {}),
    ...(job.scheduleTimezone !== undefined
      ? {scheduleTimezone: job.scheduleTimezone}
      : {}),
    ...(job.platformScheduleTypes
      ? {platformScheduleTypes: {...job.platformScheduleTypes}}
      : {}),
    ...(job.instagramScheduleFallback
      ? {instagramScheduleFallback: job.instagramScheduleFallback}
      : {}),
    ...(job.instagramReminderNote !== undefined
      ? {instagramReminderNote: job.instagramReminderNote}
      : {}),
    ...(job.cancelledAt !== undefined ? {cancelledAt: job.cancelledAt} : {}),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

export class FirestorePublishingStore implements PublishingStore {
  constructor(private readonly getDb: () => Firestore = getFirebaseAdminDb) {}

  async getJobById(jobId: string): Promise<PublishingJobRecord | null> {
    const db = this.getDb();
    const doc = await db.collection('publishing_jobs').doc(jobId).get();
    if (!doc.exists) {
      return null;
    }
    return (doc.data() as PublishingJobRecord) ?? null;
  }

  async findJobByIdempotencyKey(
    userId: string,
    idempotencyKey: string
  ): Promise<PublishingJobRecord | null> {
    const db = this.getDb();
    try {
      const snap = await db
        .collection('publishing_jobs')
        .where('userId', '==', userId)
        .where('idempotencyKey', '==', idempotencyKey)
        .limit(1)
        .get();
      const firstDoc = snap.docs[0];
      if (!firstDoc) {
        return null;
      }
      return (firstDoc.data() as PublishingJobRecord) ?? null;
    } catch (error) {
      if (!isFirestoreMissingIndexError(error)) {
        throw error;
      }
      logger.warn(
        'Firestore composite index missing or building for publishing_jobs (userId ASC, idempotencyKey ASC); using single-field fallback query',
        {
          collection: 'publishing_jobs',
          requiredIndex: 'userId ASC, idempotencyKey ASC',
        }
      );
      const userSnap = await db
        .collection('publishing_jobs')
        .where('userId', '==', userId)
        .get();
      const matched = userSnap.docs
        .map((doc) => doc.data() as PublishingJobRecord)
        .find((job) => job.idempotencyKey === idempotencyKey);
      return matched ?? null;
    }
  }

  async listJobsByUser(userId: string, limitCount = 50): Promise<PublishingJobRecord[]> {
    const db = this.getDb();
    try {
      const snap = await db
        .collection('publishing_jobs')
        .where('userId', '==', userId)
        .orderBy('createdAt', 'desc')
        .limit(limitCount)
        .get();
      return snap.docs.map((doc) => doc.data() as PublishingJobRecord);
    } catch (error) {
      if (!isFirestoreMissingIndexError(error)) {
        throw error;
      }
      logger.warn(
        'Firestore composite index missing or building for publishing_jobs (userId ASC, createdAt DESC); using single-field fallback query',
        {
          collection: 'publishing_jobs',
          requiredIndex: 'userId ASC, createdAt DESC',
        }
      );
      const userSnap = await db
        .collection('publishing_jobs')
        .where('userId', '==', userId)
        .get();
      return userSnap.docs
        .map((doc) => doc.data() as PublishingJobRecord)
        .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
        .slice(0, limitCount);
    }
  }

  async listDueScheduledJobs(
    nowIso: string,
    limitCount = 20,
    options?: {userId?: string}
  ): Promise<PublishingJobRecord[]> {
    const db = this.getDb();
    const parsedNowMs = Date.parse(nowIso);
    const nowMs = Number.isNaN(parsedNowMs) ? Date.now() : parsedNowMs;
    const normalizedNowIso = new Date(nowMs).toISOString();
    // Fetch a wider bounded window so older YouTube/Facebook native scheduled jobs
    // cannot starve eligible Instagram backend-scheduler jobs.
    const fetchLimit = Math.min(Math.max(limitCount * 5, 100), 250);

    let dueDocs: PublishingJobRecord[] = [];
    let staleDocs: PublishingJobRecord[] = [];

    if (options?.userId) {
      const userSnap = await db
        .collection('publishing_jobs')
        .where('userId', '==', options.userId)
        .get();
      const userJobs = userSnap.docs.map((doc) => doc.data() as PublishingJobRecord);
      dueDocs = userJobs.filter(
        (job) =>
          job.overallStatus === 'scheduled' ||
          job.overallStatus === 'partial_failed'
      );
      staleDocs = userJobs.filter((job) => job.overallStatus === 'publishing');
    } else {
      try {
        const [dueSnap, partialSnap, staleSnap] = await Promise.all([
          db
            .collection('publishing_jobs')
            .where('overallStatus', '==', 'scheduled')
            .where('scheduledAt', '<=', normalizedNowIso)
            .orderBy('scheduledAt', 'asc')
            .limit(fetchLimit)
            .get(),
          db
            .collection('publishing_jobs')
            .where('overallStatus', '==', 'partial_failed')
            .where('scheduledAt', '<=', normalizedNowIso)
            .orderBy('scheduledAt', 'asc')
            .limit(fetchLimit)
            .get(),
          db
            .collection('publishing_jobs')
            .where('overallStatus', '==', 'publishing')
            .where('scheduledAt', '<=', normalizedNowIso)
            .orderBy('scheduledAt', 'asc')
            .limit(fetchLimit)
            .get(),
        ]);
        dueDocs = [
          ...dueSnap.docs.map((doc) => doc.data() as PublishingJobRecord),
          ...partialSnap.docs.map((doc) => doc.data() as PublishingJobRecord),
        ];
        staleDocs = staleSnap.docs.map((doc) => doc.data() as PublishingJobRecord);
      } catch (error) {
        if (!isFirestoreMissingIndexError(error)) {
          throw error;
        }
        logger.warn(
          'Firestore composite index missing or building for publishing_jobs (overallStatus ASC, scheduledAt ASC); using single-field fallback query',
          {
            collection: 'publishing_jobs',
            requiredIndex: 'overallStatus ASC, scheduledAt ASC',
          }
        );
        const [dueFallbackSnap, partialFallbackSnap, staleFallbackSnap] =
          await Promise.all([
            db
              .collection('publishing_jobs')
              .where('overallStatus', '==', 'scheduled')
              .get(),
            db
              .collection('publishing_jobs')
              .where('overallStatus', '==', 'partial_failed')
              .get(),
            db
              .collection('publishing_jobs')
              .where('overallStatus', '==', 'publishing')
              .get(),
          ]);
        dueDocs = [
          ...dueFallbackSnap.docs.map((doc) => doc.data() as PublishingJobRecord),
          ...partialFallbackSnap.docs.map((doc) => doc.data() as PublishingJobRecord),
        ];
        staleDocs = staleFallbackSnap.docs.map((doc) => doc.data() as PublishingJobRecord);
      }
    }

    const byId = new Map<string, PublishingJobRecord>();
    const filteredCounts: Partial<Record<ScheduleEligibilityReason, number>> = {};

    for (const job of [...dueDocs, ...staleDocs]) {
      if (!job.scheduledAt) {
        continue;
      }
      const reason = classifyUnifiedScheduleEligibility(
        job,
        nowMs,
        DEFAULT_SCHEDULE_LOCK_TTL_MS
      );
      if (reason !== 'eligible') {
        filteredCounts[reason] = (filteredCounts[reason] ?? 0) + 1;
        continue;
      }
      byId.set(job.jobId, job);
    }

    if (Object.keys(filteredCounts).length > 0) {
      logger.debug('Filtered ineligible jobs from unified scheduler scan', {
        candidateCount: dueDocs.length + staleDocs.length,
        eligibleCount: byId.size,
        filteredCounts,
      });
    }

    return Array.from(byId.values())
      .sort((a, b) => {
        const aMs = a.scheduledAt ? Date.parse(a.scheduledAt) : 0;
        const bMs = b.scheduledAt ? Date.parse(b.scheduledAt) : 0;
        if (!Number.isNaN(aMs) && !Number.isNaN(bMs) && aMs !== bMs) {
          return aMs - bMs;
        }
        return (a.scheduledAt ?? '').localeCompare(b.scheduledAt ?? '');
      })
      .slice(0, limitCount);
  }

  async acquireScheduleLock(
    jobId: string,
    lockId: string,
    nowIso: string,
    lockTtlMs: number
  ): Promise<PublishingJobRecord | null> {
    const db = this.getDb();
    const jobRef = db.collection('publishing_jobs').doc(jobId);
    const contentRef = db.collection('content_library').doc(jobId);

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(jobRef);
      if (!snap.exists) {
        return null;
      }
      const job = snap.data() as PublishingJobRecord;
      const parsedNowMs = Date.parse(nowIso);
      const nowMs = Number.isNaN(parsedNowMs) ? Date.now() : parsedNowMs;

      const reason = classifyUnifiedScheduleEligibility(job, nowMs, lockTtlMs);
      if (reason !== 'eligible') {
        return null;
      }

      const duePlatforms = getDueBackendSchedulerPlatforms(job, nowMs);
      if (duePlatforms.length === 0) {
        return null;
      }

      const nextStatuses = {...job.platformStatuses};
      for (const platform of duePlatforms) {
        nextStatuses[platform] = 'uploading';
      }
      const updated: PublishingJobRecord = {
        ...job,
        executionLockId: lockId,
        lockedAt: nowIso,
        platformStatuses: nextStatuses,
        overallStatus: computeOverallJobStatus(nextStatuses),
        updatedAt: nowIso,
      };

      tx.set(jobRef, updated, {merge: true});
      tx.set(contentRef, buildContentLibraryRecord(updated), {merge: true});
      return updated;
    });
  }

  async claimJobForImmediatePublish(
    jobId: string,
    userId: string,
    lockId: string,
    nowIso: string,
    lockTtlMs: number
  ): Promise<ClaimImmediatePublishResult> {
    const db = this.getDb();
    const jobRef = db.collection('publishing_jobs').doc(jobId);
    const contentRef = db.collection('content_library').doc(jobId);

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(jobRef);
      if (!snap.exists) {
        return {status: 'not_found'};
      }
      const existing = snap.data() as PublishingJobRecord;
      const claim = buildImmediatePublishClaim(
        existing,
        userId,
        lockId,
        nowIso,
        lockTtlMs
      );
      if (claim.status !== 'claimed') {
        return claim;
      }

      tx.set(jobRef, claim.job, {merge: true});
      tx.set(contentRef, buildContentLibraryRecord(claim.job), {merge: true});
      return claim;
    });
  }

  async saveJob(job: PublishingJobRecord): Promise<void> {
    const db = this.getDb();
    await db.collection('publishing_jobs').doc(job.jobId).set(job, {merge: true});
  }

  async deleteJob(jobId: string, userId: string): Promise<boolean> {
    const db = this.getDb();
    const jobRef = db.collection('publishing_jobs').doc(jobId);
    const contentRef = db.collection('content_library').doc(jobId);

    return db.runTransaction(async (tx) => {
      const jobSnap = await tx.get(jobRef);
      if (!jobSnap.exists) {
        return false;
      }
      const existing = jobSnap.data() as PublishingJobRecord;
      if (existing.userId !== userId) {
        return false;
      }
      tx.delete(jobRef);
      tx.delete(contentRef);
      return true;
    });
  }

  async upsertContentLibrary(item: ContentLibraryRecord): Promise<void> {
    const db = this.getDb();
    await db.collection('content_library').doc(item.contentId).set(item, {merge: true});
  }

  async appendAuditLog(
    userId: string,
    action: string,
    metadata: Record<string, unknown>
  ): Promise<void> {
    const db = this.getDb();
    await db.collection('audit_logs').add({
      userId,
      action,
      timestamp: FieldValue.serverTimestamp(),
      metadata,
    });
  }
}

export const defaultPublishingStore: PublishingStore = new FirestorePublishingStore();

export function createInitialRetryInformation(): Record<PlatformId, PlatformRetryEntry> {
  return {
    youtube: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
    facebook: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
    instagram: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
  };
}

export function createInitialPlatformStatuses(
  enabledMap: Record<PlatformId, boolean>,
  mode: 'draft' | 'publish'
): Record<PlatformId, PlatformPublishStatus> {
  const result = {} as Record<PlatformId, PlatformPublishStatus>;
  for (const platform of ALL_PLATFORMS) {
    result[platform] = enabledMap[platform]
      ? mode === 'draft'
        ? 'draft'
        : 'waiting'
      : 'not_selected';
  }
  return result;
}

export function generateJobId(): string {
  return `job_${crypto.randomUUID()}`;
}
