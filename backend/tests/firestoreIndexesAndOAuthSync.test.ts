import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';
import type {Firestore} from 'firebase-admin/firestore';
import {resetEnvCacheForTests} from '../src/config/env.js';
import {FirestoreLiveSessionStore} from '../src/services/live/liveSessionService.js';
import {
  FACEBOOK_OAUTH_CALLBACK_PATH,
  resolveFacebookRedirectUri,
} from '../src/services/platforms/facebookOAuthService.js';
import {
  resolveYouTubeRedirectUri,
  YOUTUBE_OAUTH_CALLBACK_PATH,
} from '../src/services/platforms/youtubeOAuthService.js';
import {
  FirestorePublishingStore,
  isFirestoreMissingIndexError,
} from '../src/services/publishing/publishingJobService.js';
import type {PublishingJobRecord} from '../src/types/publishing.js';

interface IndexField {
  fieldPath: string;
  order: 'ASCENDING' | 'DESCENDING';
}

interface IndexEntry {
  collectionGroup: string;
  queryScope: string;
  fields: IndexField[];
}

function makeMockJob(overrides: Partial<PublishingJobRecord>): PublishingJobRecord {
  const base: PublishingJobRecord = {
    jobId: 'job_default',
    userId: 'user_1',
    sourceType: 'video',
    idempotencyKey: 'idem_default',
    videoFileReference: {
      fileName: 'video.mp4',
      mimeType: 'video/mp4',
      sizeBytes: 1024,
      durationSeconds: 30,
      aspectRatio: '16:9',
      storageLocation: 'device_indexeddb',
    },
    youtubeContent: {
      enabled: true,
      title: 'Test Video',
      description: 'Desc',
      privacyStatus: 'public',
      tags: [],
      isShort: false,
    },
    facebookContent: {
      enabled: false,
      caption: '',
      postType: 'video',
    },
    instagramContent: {
      enabled: false,
      caption: '',
      shareToFeed: true,
    },
    platformStatuses: {
      youtube: 'waiting',
      facebook: 'not_selected',
      instagram: 'not_selected',
    },
    platformPostIds: {
      youtube: null,
      facebook: null,
      instagram: null,
    },
    publishedUrls: {
      youtube: null,
      facebook: null,
      instagram: null,
    },
    retryInformation: {
      youtube: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      facebook: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      instagram: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
    },
    overallStatus: 'publishing',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  return {...base, ...overrides};
}

function createIndexError(): Error & {code: number} {
  const err = new Error(
    '9 FAILED_PRECONDITION: The query requires an index. You can create it here: https://console.firebase.google.com'
  ) as Error & {code: number};
  err.code = 9;
  return err;
}

describe('Firestore indexes, missing-index fallback queries, and OAuth callbacks', () => {
  it('declares all required composite indexes in firestore.indexes.json and hardened oauth_states rule in firestore.rules', () => {
    const repoRoot = path.resolve(process.cwd(), '..');
    const indexesPath = path.join(repoRoot, 'firestore.indexes.json');
    const rulesPath = path.join(repoRoot, 'firestore.rules');

    const parsed = JSON.parse(fs.readFileSync(indexesPath, 'utf8')) as {
      indexes: IndexEntry[];
    };
    assert.ok(Array.isArray(parsed.indexes));

    const hasIndex = (collectionGroup: string, fields: IndexField[]) =>
      parsed.indexes.some(
        (entry) =>
          entry.collectionGroup === collectionGroup &&
          entry.fields.length === fields.length &&
          entry.fields.every(
            (f, idx) =>
              f.fieldPath === fields[idx]?.fieldPath &&
              f.order === fields[idx]?.order
          )
      );

    assert.ok(
      hasIndex('platform_connections', [
        {fieldPath: 'userId', order: 'ASCENDING'},
        {fieldPath: 'platform', order: 'ASCENDING'},
      ])
    );
    assert.ok(
      hasIndex('live_sessions', [
        {fieldPath: 'userId', order: 'ASCENDING'},
        {fieldPath: 'createdAt', order: 'DESCENDING'},
      ])
    );
    assert.ok(
      hasIndex('scheduled_lives', [
        {fieldPath: 'userId', order: 'ASCENDING'},
        {fieldPath: 'scheduledAt', order: 'ASCENDING'},
      ])
    );
    assert.ok(
      hasIndex('publishing_jobs', [
        {fieldPath: 'userId', order: 'ASCENDING'},
        {fieldPath: 'createdAt', order: 'DESCENDING'},
      ])
    );
    assert.ok(
      hasIndex('publishing_jobs', [
        {fieldPath: 'userId', order: 'ASCENDING'},
        {fieldPath: 'idempotencyKey', order: 'ASCENDING'},
      ])
    );
    assert.ok(
      hasIndex('publishing_jobs', [
        {fieldPath: 'userId', order: 'ASCENDING'},
        {fieldPath: 'overallStatus', order: 'ASCENDING'},
        {fieldPath: 'createdAt', order: 'DESCENDING'},
      ])
    );
    assert.ok(
      hasIndex('publishing_jobs', [
        {fieldPath: 'overallStatus', order: 'ASCENDING'},
        {fieldPath: 'scheduledAt', order: 'ASCENDING'},
      ])
    );
    assert.ok(
      hasIndex('content_library', [
        {fieldPath: 'userId', order: 'ASCENDING'},
        {fieldPath: 'createdAt', order: 'DESCENDING'},
      ])
    );
    assert.ok(
      hasIndex('audit_logs', [
        {fieldPath: 'userId', order: 'ASCENDING'},
        {fieldPath: 'timestamp', order: 'DESCENDING'},
      ])
    );

    const rulesText = fs.readFileSync(rulesPath, 'utf8');
    assert.ok(rulesText.includes('match /oauth_states/{stateHash}'));
    assert.ok(rulesText.includes('match /platform_connections/{connectionId}'));
  });

  it('detects Firestore FAILED_PRECONDITION missing-index errors accurately', () => {
    assert.equal(isFirestoreMissingIndexError(createIndexError()), true);
    assert.equal(
      isFirestoreMissingIndexError({
        code: 'failed-precondition',
        message: 'The query requires an index.',
      }),
      true
    );
    assert.equal(
      isFirestoreMissingIndexError({
        code: 'permission-denied',
        message: 'Missing or insufficient permissions.',
      }),
      false
    );
    assert.equal(isFirestoreMissingIndexError(null), false);
  });

  it('FirestorePublishingStore falls back cleanly without HTTP 500 when composite indexes are missing or building', async () => {
    const storedJobs: PublishingJobRecord[] = [
      makeMockJob({
        jobId: 'job_older',
        userId: 'user_1',
        idempotencyKey: 'idem_a',
        overallStatus: 'scheduled',
        scheduledAt: '2026-01-02T12:00:00.000Z',
        createdAt: '2026-01-01T10:00:00.000Z',
        instagramContent: {enabled: true, caption: 'IG older', hashtags: [], shareToFeed: true},
        platformStatuses: {youtube: 'not_selected', facebook: 'not_selected', instagram: 'scheduled'},
        platformScheduleTypes: {youtube: 'none', facebook: 'none', instagram: 'backend_scheduler'},
      }),
      makeMockJob({
        jobId: 'job_newer',
        userId: 'user_1',
        idempotencyKey: 'idem_b',
        overallStatus: 'scheduled',
        scheduledAt: '2026-01-02T09:00:00.000Z',
        createdAt: '2026-01-02T10:00:00.000Z',
        instagramContent: {enabled: true, caption: 'IG newer', hashtags: [], shareToFeed: true},
        platformStatuses: {youtube: 'not_selected', facebook: 'not_selected', instagram: 'scheduled'},
        platformScheduleTypes: {youtube: 'none', facebook: 'none', instagram: 'backend_scheduler'},
      }),
      makeMockJob({
        jobId: 'job_yt_native_scheduled',
        userId: 'user_1',
        idempotencyKey: 'idem_yt_native',
        overallStatus: 'scheduled',
        scheduledAt: '2026-01-02T08:00:00.000Z',
        createdAt: '2026-01-01T08:00:00.000Z',
        platformStatuses: {youtube: 'scheduled', facebook: 'not_selected', instagram: 'not_selected'},
        platformScheduleTypes: {youtube: 'native', facebook: 'none', instagram: 'none'},
      }),
      makeMockJob({
        jobId: 'job_other_user',
        userId: 'user_2',
        idempotencyKey: 'idem_c',
        overallStatus: 'published',
        createdAt: '2026-01-03T10:00:00.000Z',
      }),
    ];

    const buildQuery = (filters: Array<{field: string; value: unknown}>, isComposite = false) => ({
      where(field: string, _op: string, value: unknown) {
        return buildQuery([...filters, {field, value}], filters.length >= 1);
      },
      orderBy() {
        return buildQuery(filters, true);
      },
      limit() {
        return buildQuery(filters, isComposite);
      },
      async get() {
        if (isComposite) {
          throw createIndexError();
        }
        const docs = storedJobs
          .filter((item) =>
            filters.every((f) => (item as unknown as Record<string, unknown>)[f.field] === f.value)
          )
          .map((item) => ({data: () => item}));
        return {docs};
      },
    });

    const mockDb = {
      collection(name: string) {
        assert.equal(name, 'publishing_jobs');
        return buildQuery([], false);
      },
    } as unknown as Firestore;

    const store = new FirestorePublishingStore(() => mockDb);

    const listed = await store.listJobsByUser('user_1', 10);
    assert.equal(listed.length, 3);
    assert.deepEqual(
      listed.map((j) => j.jobId),
      ['job_newer', 'job_older', 'job_yt_native_scheduled']
    );

    const limited = await store.listJobsByUser('user_1', 1);
    assert.deepEqual(
      limited.map((j) => j.jobId),
      ['job_newer']
    );

    const foundByIdem = await store.findJobByIdempotencyKey('user_1', 'idem_a');
    assert.equal(foundByIdem?.jobId, 'job_older');

    const due = await store.listDueScheduledJobs('2026-01-02T15:00:00.000Z', 10);
    assert.deepEqual(
      due.map((j) => j.jobId),
      ['job_newer', 'job_older']
    );
  });

  it('FirestoreLiveSessionStore.listSessionsByUser falls back cleanly when live_sessions composite index is missing or building', async () => {
    const sessions = [
      {
        sessionId: 'live_old',
        userId: 'user_live',
        title: 'Old Seminar',
        description: '',
        resolution: '720p',
        privacyStatus: 'public',
        status: 'ended',
        durationSeconds: 120,
        peakViewers: 4,
        startedAt: '2026-01-01T10:00:00.000Z',
        endedAt: '2026-01-01T10:02:00.000Z',
        createdAt: '2026-01-01T10:00:00.000Z',
        updatedAt: '2026-01-01T10:02:00.000Z',
        destinations: {},
      },
      {
        sessionId: 'live_new',
        userId: 'user_live',
        title: 'New Seminar',
        description: '',
        resolution: '720p',
        privacyStatus: 'public',
        status: 'ended',
        durationSeconds: 300,
        peakViewers: 12,
        startedAt: '2026-01-05T10:00:00.000Z',
        endedAt: '2026-01-05T10:05:00.000Z',
        createdAt: '2026-01-05T10:00:00.000Z',
        updatedAt: '2026-01-05T10:05:00.000Z',
        destinations: {},
      },
    ];

    const buildQuery = (userFilter: string | null, isComposite = false) => ({
      where(field: string, _op: string, value: unknown) {
        return buildQuery(field === 'userId' ? String(value) : userFilter, false);
      },
      orderBy() {
        return buildQuery(userFilter, true);
      },
      limit() {
        return buildQuery(userFilter, isComposite);
      },
      async get() {
        if (isComposite) {
          throw createIndexError();
        }
        return {
          docs: sessions
            .filter((s) => !userFilter || s.userId === userFilter)
            .map((s) => ({id: s.sessionId, data: () => s})),
        };
      },
    });

    const mockDb = {
      collection(name: string) {
        assert.equal(name, 'live_sessions');
        return buildQuery(null, false);
      },
    } as unknown as Firestore;

    const store = new FirestoreLiveSessionStore(
      () => mockDb,
      () => true
    );

    const history = await store.listSessionsByUser('user_live', 10);
    assert.deepEqual(
      history.map((s) => s.sessionId),
      ['live_new', 'live_old']
    );
  });

  it('resolves exact Render Docker HTTPS callback URLs for YouTube and Facebook OAuth', () => {
    const prevBackendUrl = process.env.BACKEND_URL;
    const prevYtRedirect = process.env.YOUTUBE_OAUTH_REDIRECT_URI;
    const prevFbRedirect = process.env.FACEBOOK_OAUTH_REDIRECT_URI;
    try {
      process.env.BACKEND_URL = 'https://jeenex-live-docker.onrender.com';
      delete process.env.YOUTUBE_OAUTH_REDIRECT_URI;
      delete process.env.FACEBOOK_OAUTH_REDIRECT_URI;
      resetEnvCacheForTests();

      assert.equal(
        resolveYouTubeRedirectUri(),
        `https://jeenex-live-docker.onrender.com${YOUTUBE_OAUTH_CALLBACK_PATH}`
      );
      assert.equal(
        resolveFacebookRedirectUri(),
        `https://jeenex-live-docker.onrender.com${FACEBOOK_OAUTH_CALLBACK_PATH}`
      );
    } finally {
      if (prevBackendUrl === undefined) delete process.env.BACKEND_URL;
      else process.env.BACKEND_URL = prevBackendUrl;
      if (prevYtRedirect === undefined) delete process.env.YOUTUBE_OAUTH_REDIRECT_URI;
      else process.env.YOUTUBE_OAUTH_REDIRECT_URI = prevYtRedirect;
      if (prevFbRedirect === undefined) delete process.env.FACEBOOK_OAUTH_REDIRECT_URI;
      else process.env.FACEBOOK_OAUTH_REDIRECT_URI = prevFbRedirect;
      resetEnvCacheForTests();
    }
  });
});
