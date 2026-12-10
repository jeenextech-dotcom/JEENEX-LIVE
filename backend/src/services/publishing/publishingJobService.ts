import crypto from 'node:crypto';
import {FieldValue} from 'firebase-admin/firestore';
import {getFirebaseAdminDb} from '../../config/firebaseAdmin.js';
import type {
  ContentLibraryRecord,
  PlatformId,
  PlatformPublishStatus,
  PlatformRetryEntry,
  PublishingJobRecord,
} from '../../types/publishing.js';
import {ALL_PLATFORMS, computeOverallJobStatus} from './publishingStatusService.js';

export interface PublishingStore {
  getJobById(jobId: string): Promise<PublishingJobRecord | null>;
  findJobByIdempotencyKey(userId: string, idempotencyKey: string): Promise<PublishingJobRecord | null>;
  listJobsByUser(userId: string, limitCount?: number): Promise<PublishingJobRecord[]>;
  listDueScheduledJobs(nowIso: string, limitCount?: number): Promise<PublishingJobRecord[]>;
  acquireScheduleLock(
    jobId: string,
    lockId: string,
    nowIso: string,
    lockTtlMs: number
  ): Promise<PublishingJobRecord | null>;
  saveJob(job: PublishingJobRecord): Promise<void>;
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
  async getJobById(jobId: string): Promise<PublishingJobRecord | null> {
    const db = getFirebaseAdminDb();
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
    const db = getFirebaseAdminDb();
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
  }

  async listJobsByUser(userId: string, limitCount = 50): Promise<PublishingJobRecord[]> {
    const db = getFirebaseAdminDb();
    const snap = await db
      .collection('publishing_jobs')
      .where('userId', '==', userId)
      .orderBy('createdAt', 'desc')
      .limit(limitCount)
      .get();
    return snap.docs.map((doc) => doc.data() as PublishingJobRecord);
  }

  async listDueScheduledJobs(nowIso: string, limitCount = 20): Promise<PublishingJobRecord[]> {
    const db = getFirebaseAdminDb();
    const nowMs = Date.parse(nowIso);
    const staleCutoffIso = new Date(
      (Number.isNaN(nowMs) ? Date.now() : nowMs) - 10 * 60 * 1000
    ).toISOString();

    const [dueSnap, staleSnap] = await Promise.all([
      db
        .collection('publishing_jobs')
        .where('overallStatus', '==', 'scheduled')
        .where('scheduledAt', '<=', nowIso)
        .orderBy('scheduledAt', 'asc')
        .limit(limitCount)
        .get(),
      db
        .collection('publishing_jobs')
        .where('overallStatus', '==', 'publishing')
        .where('scheduledAt', '<=', nowIso)
        .orderBy('scheduledAt', 'asc')
        .limit(limitCount)
        .get(),
    ]);

    const byId = new Map<string, PublishingJobRecord>();
    for (const doc of dueSnap.docs) {
      const job = doc.data() as PublishingJobRecord;
      if (job.retryAfterAt && Date.parse(job.retryAfterAt) > nowMs) {
        continue;
      }
      byId.set(job.jobId, job);
    }
    for (const doc of staleSnap.docs) {
      const job = doc.data() as PublishingJobRecord;
      if (job.lockedAt && job.lockedAt > staleCutoffIso) {
        continue;
      }
      if (job.retryAfterAt && Date.parse(job.retryAfterAt) > nowMs) {
        continue;
      }
      byId.set(job.jobId, job);
    }

    return Array.from(byId.values())
      .sort((a, b) => (a.scheduledAt ?? '').localeCompare(b.scheduledAt ?? ''))
      .slice(0, limitCount);
  }

  async acquireScheduleLock(
    jobId: string,
    lockId: string,
    nowIso: string,
    lockTtlMs: number
  ): Promise<PublishingJobRecord | null> {
    const db = getFirebaseAdminDb();
    const jobRef = db.collection('publishing_jobs').doc(jobId);
    const contentRef = db.collection('content_library').doc(jobId);

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(jobRef);
      if (!snap.exists) {
        return null;
      }
      const job = snap.data() as PublishingJobRecord;
      const nowMs = Date.parse(nowIso);

      if (job.cancelledAt || job.overallStatus === 'cancelled') {
        return null;
      }
      if (
        !job.instagramContent?.enabled ||
        job.platformScheduleTypes?.instagram !== 'backend_scheduler'
      ) {
        return null;
      }
      if (
        job.platformStatuses.instagram === 'published' ||
        Boolean(job.platformPostIds.instagram)
      ) {
        return null;
      }
      if (
        job.platformStatuses.instagram !== 'scheduled' &&
        job.platformStatuses.instagram !== 'uploading'
      ) {
        return null;
      }
      if (job.scheduledAt && Date.parse(job.scheduledAt) > nowMs) {
        return null;
      }
      if (job.retryAfterAt && Date.parse(job.retryAfterAt) > nowMs) {
        return null;
      }
      if (job.executionLockId && job.lockedAt) {
        const lockAge = nowMs - Date.parse(job.lockedAt);
        if (!Number.isNaN(lockAge) && lockAge < lockTtlMs) {
          return null;
        }
      }

      const nextStatuses = {
        ...job.platformStatuses,
        instagram: 'uploading' as const,
      };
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

  async saveJob(job: PublishingJobRecord): Promise<void> {
    const db = getFirebaseAdminDb();
    await db.collection('publishing_jobs').doc(job.jobId).set(job, {merge: true});
  }

  async upsertContentLibrary(item: ContentLibraryRecord): Promise<void> {
    const db = getFirebaseAdminDb();
    await db.collection('content_library').doc(item.contentId).set(item, {merge: true});
  }

  async appendAuditLog(
    userId: string,
    action: string,
    metadata: Record<string, unknown>
  ): Promise<void> {
    const db = getFirebaseAdminDb();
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
