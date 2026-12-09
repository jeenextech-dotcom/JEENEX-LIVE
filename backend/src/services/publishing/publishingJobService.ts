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
import {ALL_PLATFORMS} from './publishingStatusService.js';

export interface PublishingStore {
  getJobById(jobId: string): Promise<PublishingJobRecord | null>;
  findJobByIdempotencyKey(userId: string, idempotencyKey: string): Promise<PublishingJobRecord | null>;
  listJobsByUser(userId: string, limitCount?: number): Promise<PublishingJobRecord[]>;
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
