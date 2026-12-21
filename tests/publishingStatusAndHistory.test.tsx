import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {PublishStatusCard} from '../src/components/PublishStatusCard.tsx';
import {PublishStatusModal} from '../src/components/PublishStatusModal.tsx';
import {PublishingHistoryScreen} from '../src/screens/PublishingHistoryScreen.tsx';
import type {PlatformAccount, PlatformId} from '../src/types/app.ts';
import type {PublishingJobRecord} from '../src/types/publishing.ts';
import {
  createUniqueIdempotencyKey,
  filterRetryablePlatforms,
  isJobProtectedFromHistoryDeletion,
  mergePublishingJobLists,
  pickNewerJob,
} from '../src/utils/publishingJobState.ts';

(globalThis as unknown as {React?: typeof React}).React = React;

function buildPlatforms(): Record<PlatformId, PlatformAccount> {
  return {
    youtube: {
      id: 'youtube',
      name: 'YouTube',
      accountId: 'yt-1',
      accountHandle: '@JeenexLive',
      status: 'connected',
      scopes: ['https://www.googleapis.com/auth/youtube.upload'],
    },
    facebook: {
      id: 'facebook',
      name: 'Facebook Page',
      accountId: 'fb-1',
      accountHandle: 'JEENEX TECH',
      status: 'connected',
      scopes: ['pages_manage_posts'],
    },
    instagram: {
      id: 'instagram',
      name: 'Instagram',
      accountId: 'ig-1',
      accountHandle: '@jeenex.live',
      status: 'connected',
      scopes: ['instagram_business_content_publish'],
    },
  };
}

function makeJob(overrides: Partial<PublishingJobRecord> = {}): PublishingJobRecord {
  return {
    jobId: 'job-alpha-1',
    userId: 'user-1',
    sourceType: 'short',
    videoFileReference: {
      fileName: 'reel.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 25_000_000,
      durationSeconds: 30,
      storageProvider: 'local_device_reference',
    },
    thumbnailReference: null,
    youtubeContent: {
      enabled: true,
      title: 'Unique Reel Title',
      description: 'Desc',
      hashtags: [],
      tags: ['reel'],
      privacy: 'public',
      publishAt: null,
    },
    facebookContent: {
      enabled: true,
      title: 'Unique Reel Title',
      caption: 'Desc',
      hashtags: [],
      publishingType: 'reel',
      publishAt: null,
    },
    instagramContent: {
      enabled: true,
      caption: 'Unique Reel Title',
      hashtags: [],
      shareToFeed: true,
      publishAt: null,
    },
    platformStatuses: {
      youtube: 'published',
      facebook: 'scheduled',
      instagram: 'failed',
    },
    platformPostIds: {
      youtube: 'yt-post-1',
      facebook: 'fb-post-1',
      instagram: null,
    },
    publishedUrls: {
      youtube: 'https://youtube.com/shorts/yt-post-1',
      facebook: 'https://facebook.com/reel/fb-post-1',
      instagram: null,
    },
    retryInformation: {
      youtube: {attempts: 1, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      facebook: {attempts: 1, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      instagram: {
        attempts: 1,
        lastError: 'Instagram container processing failed',
        lastErrorCode: 'IG_CONTAINER_FAILED',
        lastAttemptAt: '2026-12-21T08:10:00.000Z',
      },
    },
    overallStatus: 'partial_failed',
    createdAt: '2026-12-21T08:00:00.000Z',
    updatedAt: '2026-12-21T08:10:00.000Z',
    completedAt: null,
    ...overrides,
  };
}

test('createUniqueIdempotencyKey generates distinct keys on every call', () => {
  const keys = new Set(Array.from({length: 25}, () => createUniqueIdempotencyKey('short')));
  assert.equal(keys.size, 25);
  for (const key of keys) {
    assert.match(key, /^short_/);
  }
});

test('mergePublishingJobLists and pickNewerJob never revert newer or published platform state to stale snapshots', () => {
  const newerLocal = makeJob({
    jobId: 'job-1',
    updatedAt: '2026-12-21T09:00:00.000Z',
    overallStatus: 'published',
    platformStatuses: {
      youtube: 'published',
      facebook: 'published',
      instagram: 'published',
    },
    publishedUrls: {
      youtube: 'https://youtube.com/shorts/1',
      facebook: 'https://facebook.com/reel/1',
      instagram: 'https://instagram.com/reel/1',
    },
  });

  const staleCloud = makeJob({
    jobId: 'job-1',
    updatedAt: '2026-12-21T08:30:00.000Z',
    overallStatus: 'publishing',
    platformStatuses: {
      youtube: 'uploading',
      facebook: 'waiting',
      instagram: 'uploading',
    },
    publishedUrls: {youtube: null, facebook: null, instagram: null},
  });

  const merged = mergePublishingJobLists([newerLocal], [staleCloud]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.overallStatus, 'published');
  assert.equal(merged[0]?.platformStatuses.youtube, 'published');
  assert.equal(merged[0]?.platformStatuses.instagram, 'published');
  assert.equal(merged[0]?.publishedUrls.instagram, 'https://instagram.com/reel/1');

  // Even if a later snapshot has a newer timestamp but regressed a published platform
  // back to uploading, pickNewerJob preserves the published outcome.
  const regressedNewerTimestamp = makeJob({
    jobId: 'job-1',
    updatedAt: '2026-12-21T09:05:00.000Z',
    overallStatus: 'publishing',
    platformStatuses: {
      youtube: 'published',
      facebook: 'uploading',
      instagram: 'published',
    },
    publishedUrls: {
      youtube: 'https://youtube.com/shorts/1',
      facebook: null,
      instagram: 'https://instagram.com/reel/1',
    },
  });
  const protectedJob = pickNewerJob(newerLocal, regressedNewerTimestamp);
  assert.equal(protectedJob.platformStatuses.facebook, 'published');
  assert.equal(protectedJob.overallStatus, 'published');
});

test('PublishStatusModal prevents stale 0% progress or other-job progress from contradicting Published Successfully', () => {
  const job = makeJob({
    jobId: 'job-current',
    overallStatus: 'published',
    platformStatuses: {
      youtube: 'published',
      facebook: 'published',
      instagram: 'published',
    },
    publishedUrls: {
      youtube: 'https://youtube.com/shorts/a',
      facebook: 'https://facebook.com/reel/b',
      instagram: 'https://instagram.com/reel/c',
    },
  });

  const html = renderToStaticMarkup(
    <PublishStatusModal
      isOpen
      initialTab="reel"
      onClose={() => {}}
      activeJob={job}
      jobs={[job]}
      youtubeProgress={{
        jobId: 'job-current',
        phase: 'initiating',
        percent: 0,
        bytesUploaded: 0,
        totalBytes: 1000,
        message: 'Stale initiating event',
      }}
      instagramProgress={{
        jobId: 'job-other',
        phase: 'uploading',
        stageLabel: 'Uploading Video',
        percent: 17,
        bytesUploaded: 170,
        totalBytes: 1000,
        message: 'Other job upload',
      }}
    />
  );

  assert.doesNotMatch(html, /Job ID:/);
  assert.doesNotMatch(html, /job-current/);
  assert.match(html, /PUBLISHED SUCCESSFULLY/);
  assert.doesNotMatch(html, /Stale initiating event/);
  assert.doesNotMatch(html, /Other job upload/);
  assert.doesNotMatch(html, /\(0%\)/);
  assert.doesNotMatch(html, /\(17%\)/);
});

test('PublishStatusModal and PublishingHistoryScreen display separate YT/FB/IG statuses and PARTIALLY FAILED accurately', () => {
  const partialJob = makeJob({jobId: 'job-partial-42'});

  const modalHtml = renderToStaticMarkup(
    <PublishStatusModal
      isOpen
      initialTab="reel"
      onClose={() => {}}
      activeJob={partialJob}
      jobs={[partialJob]}
      onRetryPlatform={() => {}}
    />
  );

  assert.match(modalHtml, /Status: Partially Failed/);
  assert.match(modalHtml, /PARTIALLY FAILED/);
  assert.match(modalHtml, /Published Successfully/);
  assert.match(modalHtml, /Scheduled Successfully/);
  assert.match(modalHtml, /Instagram container processing failed/);
  assert.equal((modalHtml.match(/>Retry<\/span>/g) ?? []).length, 1);

  const historyHtml = renderToStaticMarkup(
    <PublishingHistoryScreen
      jobs={[partialJob]}
      liveHistory={[]}
      platforms={buildPlatforms()}
      onJobUpdated={() => {}}
      onRefreshJobs={() => {}}
      onResumeDraft={() => {}}
      onNavigate={() => {}}
      onNotify={() => {}}
    />
  );

  assert.match(historyHtml, /YT:.*Published/s);
  assert.match(historyHtml, /FB:.*Scheduled/s);
  assert.match(historyHtml, /IG:.*Failed/s);
  assert.match(historyHtml, /Partially Failed/);
  assert.match(historyHtml, /Refresh/);
});

test('PublishStatusCard does not fabricate 100% for failed jobs or bleed progress from another jobId', () => {
  const failedJob = makeJob({
    jobId: 'job-failed-9',
    overallStatus: 'failed',
    platformStatuses: {
      youtube: 'failed',
      facebook: 'failed',
      instagram: 'not_selected',
    },
    publishedUrls: {youtube: null, facebook: null, instagram: null},
    retryInformation: {
      youtube: {attempts: 1, lastError: 'YT error', lastErrorCode: 'YT_ERR', lastAttemptAt: null},
      facebook: {attempts: 1, lastError: 'FB error', lastErrorCode: 'FB_ERR', lastAttemptAt: null},
      instagram: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
    },
  });

  const html = renderToStaticMarkup(
    <PublishStatusCard
      job={failedJob}
      youtubeUploadProgress={{
        jobId: 'different-job-id',
        phase: 'uploading',
        percent: 55,
        bytesUploaded: 550,
        totalBytes: 1000,
        message: 'Leaked progress from another job',
      }}
      onRetryPlatform={() => {}}
    />
  );

  assert.match(html, /Job ID: job-failed-9/);
  assert.doesNotMatch(html, /100%/);
  assert.doesNotMatch(html, /55%/);
  assert.doesNotMatch(html, /Leaked progress from another job/);

  // Partial job with 1 published + 1 failed should show 50% honest progress, not 100%.
  const halfJob = makeJob({
    jobId: 'job-half-1',
    overallStatus: 'partial_failed',
    platformStatuses: {
      youtube: 'published',
      facebook: 'failed',
      instagram: 'not_selected',
    },
    publishedUrls: {youtube: 'https://youtube.com/shorts/ok', facebook: null, instagram: null},
  });
  const halfHtml = renderToStaticMarkup(
    <PublishStatusCard job={halfJob} onRetryPlatform={() => {}} />
  );
  assert.match(halfHtml, />50%</);
  assert.match(halfHtml, /Status: Partially Failed/);
  assert.doesNotMatch(halfHtml, />100%</);
});

test('filterRetryablePlatforms never includes published, scheduled, reminder_pending, cancelled, or not_selected platforms', () => {
  const mixed = makeJob({
    platformStatuses: {
      youtube: 'published',
      facebook: 'scheduled',
      instagram: 'failed',
    },
  });
  assert.deepEqual(
    filterRetryablePlatforms(mixed, ['youtube', 'facebook', 'instagram']),
    ['instagram']
  );

  const completedWithoutPostId = makeJob({
    platformStatuses: {
      youtube: 'published',
      facebook: 'reminder_pending',
      instagram: 'cancelled',
    },
    platformPostIds: {
      youtube: null,
      facebook: null,
      instagram: null,
    },
  });
  assert.deepEqual(
    filterRetryablePlatforms(completedWithoutPostId, ['youtube', 'facebook', 'instagram']),
    []
  );
});

test('isJobProtectedFromHistoryDeletion protects active scheduled/in-flight jobs and Clear History button reflects deletable items', () => {
  const scheduledJob = makeJob({
    jobId: 'job-sched-protect',
    overallStatus: 'scheduled',
    platformStatuses: {
      youtube: 'not_selected',
      facebook: 'not_selected',
      instagram: 'scheduled',
    },
  });
  const publishingJob = makeJob({
    jobId: 'job-pub-active',
    overallStatus: 'publishing',
    platformStatuses: {
      youtube: 'uploading',
      facebook: 'not_selected',
      instagram: 'not_selected',
    },
  });
  const completedJob = makeJob({
    jobId: 'job-done-del',
    overallStatus: 'published',
    platformStatuses: {
      youtube: 'published',
      facebook: 'not_selected',
      instagram: 'not_selected',
    },
  });
  const failedJob = makeJob({
    jobId: 'job-failed-del',
    overallStatus: 'failed',
    platformStatuses: {
      youtube: 'failed',
      facebook: 'not_selected',
      instagram: 'not_selected',
    },
  });

  assert.equal(isJobProtectedFromHistoryDeletion(scheduledJob), true);
  assert.equal(isJobProtectedFromHistoryDeletion(publishingJob), true);
  assert.equal(isJobProtectedFromHistoryDeletion(completedJob), false);
  assert.equal(isJobProtectedFromHistoryDeletion(failedJob), false);

  const mixedHtml = renderToStaticMarkup(
    <PublishingHistoryScreen
      jobs={[scheduledJob, completedJob]}
      liveHistory={[]}
      platforms={buildPlatforms()}
      onJobUpdated={() => {}}
      onJobsDeleted={() => {}}
      onResumeDraft={() => {}}
      onNavigate={() => {}}
      onNotify={() => {}}
    />
  );
  assert.match(mixedHtml, /Clear History/);
  assert.match(mixedHtml, /aria-label="Details for /);
  assert.doesNotMatch(mixedHtml, /disabled=""[^>]*aria-label="Clear publishing history"/);

  const onlyActiveHtml = renderToStaticMarkup(
    <PublishingHistoryScreen
      jobs={[scheduledJob]}
      liveHistory={[]}
      platforms={buildPlatforms()}
      onJobUpdated={() => {}}
      onJobsDeleted={() => {}}
      onResumeDraft={() => {}}
      onNavigate={() => {}}
      onNotify={() => {}}
    />
  );
  assert.match(onlyActiveHtml, /disabled=""[^>]*aria-label="Clear publishing history"/);
});
