import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import type {PublishingJobRecord} from '../src/types/publishing.ts';
import {
  canPublishScheduledJobNow,
  getImmediatePublishTargetPlatforms,
  pickNewerJob,
} from '../src/utils/publishingJobState.ts';

function makeScheduledJob(
  overrides: Partial<PublishingJobRecord> = {}
): PublishingJobRecord {
  return {
    jobId: 'job_sched_1',
    userId: 'user_1',
    sourceType: 'short',
    videoFileReference: {
      fileName: 'reel.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 1024,
      durationSeconds: 30,
      storageProvider: 'local_device_reference',
      deviceMediaId: 'dev_1',
    },
    thumbnailReference: null,
    youtubeContent: {
      enabled: true,
      title: 'Test Reel',
      description: 'Desc',
      hashtags: [],
      tags: [],
      privacy: 'public',
      publishAt: '2026-12-25T10:00:00.000Z',
    },
    facebookContent: {
      enabled: true,
      title: 'Test Reel FB',
      caption: 'Cap',
      hashtags: [],
      publishingType: 'reel',
      publishAt: '2026-12-25T10:00:00.000Z',
    },
    instagramContent: {
      enabled: true,
      caption: 'IG Cap',
      hashtags: [],
      shareToFeed: true,
    },
    platformStatuses: {
      youtube: 'scheduled',
      facebook: 'scheduled',
      instagram: 'scheduled',
    },
    platformPostIds: {youtube: null, facebook: null, instagram: null},
    publishedUrls: {youtube: null, facebook: null, instagram: null},
    retryInformation: {
      youtube: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      facebook: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      instagram: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
    },
    overallStatus: 'scheduled',
    scheduleMode: 'scheduled',
    scheduledAt: '2026-12-25T10:00:00.000Z',
    scheduleTimezone: 'Asia/Kolkata',
    platformScheduleTypes: {
      youtube: 'backend_scheduler',
      facebook: 'backend_scheduler',
      instagram: 'backend_scheduler',
    },
    createdAt: '2026-12-24T10:00:00.000Z',
    updatedAt: '2026-12-24T10:00:00.000Z',
    completedAt: null,
    ...overrides,
  };
}

test('canPublishScheduledJobNow allows pending scheduled/reminder jobs and blocks published, cancelled, or in-flight jobs', () => {
  const scheduled = makeScheduledJob();
  assert.equal(canPublishScheduledJobNow(scheduled), true);
  assert.deepEqual(getImmediatePublishTargetPlatforms(scheduled), [
    'youtube',
    'facebook',
    'instagram',
  ]);

  const reminderOnly = makeScheduledJob({
    youtubeContent: {...scheduled.youtubeContent, enabled: false},
    facebookContent: {...scheduled.facebookContent, enabled: false},
    platformStatuses: {
      youtube: 'not_selected',
      facebook: 'not_selected',
      instagram: 'reminder_pending',
    },
    overallStatus: 'reminder_pending',
  });
  assert.equal(canPublishScheduledJobNow(reminderOnly), true);
  assert.deepEqual(getImmediatePublishTargetPlatforms(reminderOnly), ['instagram']);

  const partiallyPublished = makeScheduledJob({
    platformStatuses: {
      youtube: 'published',
      facebook: 'scheduled',
      instagram: 'scheduled',
    },
    platformPostIds: {youtube: 'yt_1', facebook: null, instagram: null},
    overallStatus: 'scheduled',
  });
  assert.equal(canPublishScheduledJobNow(partiallyPublished), true);
  assert.deepEqual(getImmediatePublishTargetPlatforms(partiallyPublished), [
    'facebook',
    'instagram',
  ]);

  assert.equal(
    canPublishScheduledJobNow(
      makeScheduledJob({overallStatus: 'published', platformStatuses: {youtube: 'published', facebook: 'published', instagram: 'published'}})
    ),
    false
  );
  assert.equal(
    canPublishScheduledJobNow(
      makeScheduledJob({overallStatus: 'cancelled', cancelledAt: '2026-12-24T10:05:00.000Z'})
    ),
    false
  );
  assert.equal(
    canPublishScheduledJobNow(makeScheduledJob({overallStatus: 'publishing'})),
    false
  );
});

test('pickNewerJob preserves partial_failed after Publish Now invalidates schedule instead of reverting to scheduled', () => {
  const prevScheduled = makeScheduledJob({
    updatedAt: '2026-12-24T10:00:00.000Z',
  });

  const nextPartialFailed = makeScheduledJob({
    scheduleMode: 'immediate',
    scheduledAt: null,
    platformScheduleTypes: {
      youtube: 'none',
      facebook: 'none',
      instagram: 'none',
    },
    platformStatuses: {
      youtube: 'published',
      facebook: 'failed',
      instagram: 'published',
    },
    platformPostIds: {
      youtube: 'yt_now',
      facebook: null,
      instagram: 'ig_now',
    },
    overallStatus: 'partial_failed',
    updatedAt: '2026-12-24T10:05:00.000Z',
    completedAt: null,
  });

  const merged = pickNewerJob(prevScheduled, nextPartialFailed);
  assert.equal(merged.overallStatus, 'partial_failed');
  assert.equal(merged.platformStatuses.facebook, 'failed');
  assert.equal(merged.platformStatuses.youtube, 'published');
  assert.equal(merged.platformStatuses.instagram, 'published');
  assert.equal(merged.scheduledAt, null);
  assert.equal(merged.scheduleMode, 'immediate');

  // Existing protection for already-published platforms stays intact
  const prevPublished = makeScheduledJob({
    scheduleMode: 'immediate',
    scheduledAt: null,
    platformStatuses: {
      youtube: 'published',
      facebook: 'failed',
      instagram: 'published',
    },
    platformPostIds: {youtube: 'yt_1', facebook: null, instagram: 'ig_1'},
    overallStatus: 'partial_failed',
    updatedAt: '2026-12-24T10:05:00.000Z',
  });
  const stalePoll = makeScheduledJob({
    scheduleMode: 'immediate',
    scheduledAt: null,
    platformStatuses: {
      youtube: 'waiting',
      facebook: 'failed',
      instagram: 'waiting',
    },
    overallStatus: 'failed',
    updatedAt: '2026-12-24T10:06:00.000Z',
  });
  const protectedMerged = pickNewerJob(prevPublished, stalePoll);
  assert.equal(protectedMerged.platformStatuses.youtube, 'published');
  assert.equal(protectedMerged.platformStatuses.instagram, 'published');
  assert.equal(protectedMerged.overallStatus, 'partial_failed');
});

test('PublishingHistoryScreen places Publish Now button immediately beside Reschedule with duplicate-tap protection', () => {
  const filePath = path.join(process.cwd(), 'src/screens/PublishingHistoryScreen.tsx');
  const source = fs.readFileSync(filePath, 'utf8');

  const rescheduleDetailIdx = source.indexOf('Reschedule Instagram Reel');
  const publishNowIdx =
    rescheduleDetailIdx !== -1
      ? source.lastIndexOf('Publish Now', rescheduleDetailIdx)
      : -1;
  assert.ok(publishNowIdx !== -1, 'Publish Now button must exist');
  assert.ok(rescheduleDetailIdx !== -1, 'Reschedule Instagram Reel button must remain');
  assert.ok(
    publishNowIdx < rescheduleDetailIdx && rescheduleDetailIdx - publishNowIdx < 1600,
    'Publish Now button must appear immediately beside Reschedule Instagram Reel in the detail modal'
  );
  assert.match(source, /publishNowInFlightRef\.current\.has\(job\.jobId\)/);
  assert.match(source, /disabled=\{publishingNowJobId === selectedJob\.jobId\}/);
  assert.match(source, /Partially Published — Action Needed/);
  assert.match(source, /publishScheduledJobNowViaBackend\(job\.jobId\)/);
});
