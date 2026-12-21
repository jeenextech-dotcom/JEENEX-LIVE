import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {PublishStatusModal} from '../src/components/PublishStatusModal.tsx';
import {AnalyticsScreen} from '../src/screens/AnalyticsScreen.tsx';
import {ShortsUploadScreen} from '../src/screens/ShortsUploadScreen.tsx';
import {VideoUploadScreen} from '../src/screens/VideoUploadScreen.tsx';
import type {PlatformAccount, PlatformId} from '../src/types/app.ts';
import type {PublishingJobRecord} from '../src/types/publishing.ts';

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
    jobId: 'job-video-1',
    userId: 'user-1',
    sourceType: 'video',
    videoFileReference: {
      fileName: 'paneer.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 148_000_000,
      durationSeconds: 84,
      storageProvider: 'local_device_reference',
    },
    thumbnailReference: null,
    youtubeContent: {
      enabled: true,
      title: 'Paneer Butter Masala Recipe',
      description: 'Desc',
      hashtags: [],
      tags: ['paneer'],
      privacy: 'public',
      publishAt: '2026-12-22T13:30:00.000Z',
      scheduleTimezone: 'Asia/Kolkata',
    },
    facebookContent: {
      enabled: true,
      title: 'Paneer Butter Masala Recipe',
      caption: 'Desc',
      hashtags: [],
      publishingType: 'video',
      publishAt: '2026-12-22T13:30:00.000Z',
      scheduleTimezone: 'Asia/Kolkata',
    },
    instagramContent: {
      enabled: true,
      caption: 'Paneer Butter Masala Recipe',
      hashtags: [],
      shareToFeed: true,
      publishAt: '2026-12-22T13:30:00.000Z',
      scheduleTimezone: 'Asia/Kolkata',
    },
    platformStatuses: {
      youtube: 'processing',
      facebook: 'uploading',
      instagram: 'waiting',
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
      youtube: {attempts: 1, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      facebook: {attempts: 1, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      instagram: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
    },
    overallStatus: 'publishing',
    scheduleMode: 'scheduled',
    scheduledAt: '2026-12-22T13:30:00.000Z',
    scheduleTimezone: 'Asia/Kolkata',
    createdAt: '2026-12-20T09:00:00.000Z',
    updatedAt: '2026-12-20T09:05:00.000Z',
    completedAt: null,
    ...overrides,
  };
}

test('Yellow STATUS button with Video / Reel Status subtitle renders directly below Publish button on both Video and Shorts screens', () => {
  for (const Screen of [VideoUploadScreen, ShortsUploadScreen]) {
    const html = renderToStaticMarkup(
      <Screen
        userId="user-1"
        platforms={buildPlatforms()}
        onOpenConnectFlow={() => {}}
        onJobSaved={() => {}}
        onNavigate={() => {}}
        onNotify={() => {}}
      />
    );
    const publishIdx = html.indexOf('Publish All');
    const statusIdx = html.indexOf('STATUS');
    assert.ok(publishIdx > -1, 'Expected Publish All button');
    assert.ok(statusIdx > publishIdx, 'Expected STATUS button directly after Publish All');
    assert.match(html, /Video \/ Reel Status/);
  }
});

test('PublishStatusModal renders separate Video/Reel tabs, schedule details, platform states, and real-only progress percentages', () => {
  const job = makeJob();
  const html = renderToStaticMarkup(
    <PublishStatusModal
      isOpen
      initialTab="video"
      onClose={() => {}}
      activeJob={job}
      jobs={[job]}
      facebookProgress={{
        phase: 'uploading',
        percent: 42,
        bytesUploaded: 420,
        totalBytes: 1000,
        message: 'Uploading video chunk...',
      }}
      youtubeProgress={null}
      instagramProgress={null}
    />
  );

  // Header & separate tabs
  assert.match(html, /Publish Status/);
  assert.match(html, /Video Status/);
  assert.match(html, /Reel Status/);
  assert.match(html, /aria-label="Close Publish Status"/);

  // Schedule Date, Time, Time Zone & Status
  assert.match(html, /Scheduled Date: 22 Dec 2026/);
  assert.match(html, /Scheduled Time: 07:00 PM/);
  assert.match(html, /Time Zone: Asia\/Kolkata/);
  assert.match(html, /Status: Publishing/);

  // Real progress % ONLY for Facebook (42%), NOT fabricated for YouTube or Instagram
  assert.match(html, /Uploading \(42%\)/);
  assert.match(html, /<progress[^>]*value="42"/);
  assert.match(html, />Processing</);
  assert.match(html, />Waiting</);
  assert.doesNotMatch(html, /Processing \(\d+%\)/);
  assert.doesNotMatch(html, /Waiting \(\d+%\)/);
});

test('PublishStatusModal displays PUBLISHED SUCCESSFULLY banner and post links when all selected platforms succeed', () => {
  const job = makeJob({
    sourceType: 'short',
    overallStatus: 'published',
    platformStatuses: {
      youtube: 'published',
      facebook: 'published',
      instagram: 'published',
    },
    publishedUrls: {
      youtube: 'https://youtube.com/shorts/abc',
      facebook: 'https://facebook.com/reel/def',
      instagram: 'https://instagram.com/reel/ghi',
    },
    completedAt: '2026-12-22T13:34:00.000Z',
  });

  const html = renderToStaticMarkup(
    <PublishStatusModal
      isOpen
      initialTab="reel"
      onClose={() => {}}
      activeJob={job}
      jobs={[job]}
    />
  );

  assert.match(html, /PUBLISHED SUCCESSFULLY/);
  assert.match(html, /https:\/\/youtube\.com\/shorts\/abc/);
  assert.match(html, /https:\/\/facebook\.com\/reel\/def/);
  assert.match(html, /https:\/\/instagram\.com\/reel\/ghi/);
  assert.doesNotMatch(html, /Retry Failed Platform Only/);
});

test('PublishStatusModal shows FAILED error details and Retry button ONLY for failed platforms', () => {
  const job = makeJob({
    overallStatus: 'partial_failed',
    platformStatuses: {
      youtube: 'published',
      facebook: 'published',
      instagram: 'failed',
    },
    publishedUrls: {
      youtube: 'https://youtube.com/watch?v=123',
      facebook: 'https://facebook.com/videos/456',
      instagram: null,
    },
    retryInformation: {
      youtube: {attempts: 1, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      facebook: {attempts: 1, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      instagram: {
        attempts: 2,
        lastError: 'Instagram media container rejected codec',
        lastErrorCode: 'IG_CODEC_ERR',
        lastAttemptAt: '2026-12-22T13:35:00.000Z',
      },
    },
  });

  const html = renderToStaticMarkup(
    <PublishStatusModal
      isOpen
      initialTab="video"
      onClose={() => {}}
      activeJob={job}
      jobs={[job]}
      onRetryPlatform={() => {}}
    />
  );

  assert.match(html, />PARTIALLY FAILED</);
  assert.match(html, /Instagram media container rejected codec/);
  assert.match(html, /Retry Failed Platform Only/);
  assert.match(html, /Already-published platforms will not be republished/);
  // Published platforms keep their link, only 1 per-platform Retry button exists (Instagram)
  const retryBtnMatches = html.match(/>Retry<\/span>/g) ?? [];
  assert.equal(retryBtnMatches.length, 1);
});

test('AnalyticsScreen renders all 6 scheduling statistics and displays scheduled date/time', () => {
  const futureIso = '2027-01-15T14:30:00.000Z';
  const jobs: PublishingJobRecord[] = [
    makeJob({
      jobId: 'vid-sched',
      sourceType: 'video',
      overallStatus: 'scheduled',
      scheduledAt: futureIso,
      platformStatuses: {
        youtube: 'scheduled',
        facebook: 'scheduled',
        instagram: 'not_selected',
      },
    }),
    makeJob({
      jobId: 'reel-sched',
      sourceType: 'short',
      overallStatus: 'scheduled',
      scheduledAt: futureIso,
      youtubeContent: {
        enabled: true,
        title: 'Quick Reel',
        description: '',
        hashtags: [],
        tags: [],
        privacy: 'public',
        publishAt: futureIso,
        scheduleTimezone: 'Asia/Kolkata',
      },
      platformStatuses: {
        youtube: 'scheduled',
        facebook: 'scheduled',
        instagram: 'scheduled',
      },
    }),
    makeJob({
      jobId: 'vid-pub',
      sourceType: 'video',
      overallStatus: 'published',
      scheduleMode: 'immediate',
      scheduledAt: null,
      youtubeContent: {
        enabled: true,
        title: 'Published Video',
        description: '',
        hashtags: [],
        tags: [],
        privacy: 'public',
        publishAt: null,
      },
      facebookContent: {
        enabled: false,
        title: '',
        caption: '',
        hashtags: [],
        publishingType: 'video',
        publishAt: null,
      },
      instagramContent: {
        enabled: false,
        caption: '',
        hashtags: [],
        shareToFeed: true,
        publishAt: null,
      },
      platformStatuses: {
        youtube: 'published',
        facebook: 'not_selected',
        instagram: 'not_selected',
      },
    }),
    makeJob({
      jobId: 'vid-fail',
      sourceType: 'video',
      overallStatus: 'failed',
      scheduleMode: 'immediate',
      scheduledAt: null,
      platformStatuses: {
        youtube: 'failed',
        facebook: 'not_selected',
        instagram: 'not_selected',
      },
      youtubeContent: {
        enabled: true,
        title: 'Failed Video',
        description: '',
        hashtags: [],
        tags: [],
        privacy: 'public',
        publishAt: null,
      },
      facebookContent: {
        enabled: false,
        title: '',
        caption: '',
        hashtags: [],
        publishingType: 'video',
        publishAt: null,
      },
      instagramContent: {
        enabled: false,
        caption: '',
        hashtags: [],
        shareToFeed: true,
        publishAt: null,
      },
    }),
    makeJob({
      jobId: 'reel-proc',
      sourceType: 'short',
      overallStatus: 'publishing',
      scheduleMode: 'immediate',
      scheduledAt: null,
      platformStatuses: {
        youtube: 'processing',
        facebook: 'not_selected',
        instagram: 'not_selected',
      },
      youtubeContent: {
        enabled: true,
        title: 'Processing Reel',
        description: '',
        hashtags: [],
        tags: [],
        privacy: 'public',
        publishAt: null,
      },
      facebookContent: {
        enabled: false,
        title: '',
        caption: '',
        hashtags: [],
        publishingType: 'reel',
        publishAt: null,
      },
      instagramContent: {
        enabled: false,
        caption: '',
        hashtags: [],
        shareToFeed: true,
        publishAt: null,
      },
    }),
  ];

  const html = renderToStaticMarkup(
    <AnalyticsScreen
      platforms={buildPlatforms()}
      publishingJobs={jobs}
      liveHistory={[]}
      schedules={[]}
      onNavigate={() => {}}
    />
  );

  assert.match(html, /Total Scheduled Videos/);
  assert.match(html, /Total Scheduled Reels/);
  assert.match(html, /Upcoming Scheduled Posts/);
  assert.match(html, /Published Successfully/);
  assert.match(html, /Failed Publishing/);
  assert.match(html, /Pending \/ Processing/);
  assert.match(html, /15 Jan 2027, 08:00 PM/);
});
