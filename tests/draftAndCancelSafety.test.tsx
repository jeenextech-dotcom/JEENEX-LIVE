import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DeviceThumbnailImg} from '../src/components/DeviceThumbnailImg';
import {
  buildUploadDraftKey,
  clearUploadDraft,
  hasMeaningfulUploadDraftContent,
  loadUploadDraft,
  saveUploadDraft,
  saveUploadDraftSync,
  type UploadFormDraftRecord,
} from '../src/services/uploadDraftStorage';
import type {PublishingJobRecord} from '../src/types/publishing';
import {pickNewerJob} from '../src/utils/publishingJobState';
import {DEFAULT_MANUAL_PLATFORM_EDITS} from '../src/utils/uploadFormCopyAll';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeDraft(overrides: Partial<UploadFormDraftRecord> = {}): UploadFormDraftRecord {
  const userId = overrides.userId ?? 'user_123';
  const modeType = overrides.modeType ?? 'short';
  return {
    version: 1,
    draftKey: buildUploadDraftKey(userId, modeType),
    userId,
    modeType,
    updatedAtMs: 1000,
    sessionIdempotencyKey: 'short_idem_abc',
    videoReference: {
      fileName: 'reel.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 2048,
      durationSeconds: 30,
      width: 1080,
      height: 1920,
      storageProvider: 'local_device_reference',
      deviceMediaId: 'dev_video_1',
      temporaryMediaUrl: null,
    },
    thumbnailReference: {
      fileName: 'cover.jpg',
      mimeType: 'image/jpeg',
      width: 1080,
      height: 1920,
      deviceMediaId: 'dev_thumb_1',
    },
    commonTitle: 'Morning Workout Reel',
    commonDescription: 'Quick 10 minute routine',
    commonTags: ['fitness', 'reels'],
    pendingTagInput: 'cardio',
    manualEdits: {...DEFAULT_MANUAL_PLATFORM_EDITS},
    youtubeContent: {
      enabled: true,
      channelId: 'yt_1',
      channelName: 'VAJAN.FIT',
      title: 'Morning Workout Reel',
      description: 'Quick 10 minute routine',
      hashtags: [],
      tags: ['fitness', 'reels'],
      privacy: 'public',
      thumbnailName: 'cover.jpg',
    },
    facebookContent: {
      enabled: true,
      pageId: 'fb_1',
      pageName: 'VAJAN.FIT',
      title: 'Morning Workout Reel',
      caption: 'Quick 10 minute routine',
      hashtags: [],
      publishingType: 'reel',
      coverImageName: 'cover.jpg',
    },
    instagramContent: {
      enabled: true,
      accountId: 'ig_1',
      accountHandle: '@vajan.fit',
      caption: 'Morning Workout Reel',
      hashtags: [],
      shareToFeed: true,
      coverImageName: 'cover.jpg',
    },
    scheduleEnabled: true,
    scheduleDate: '2026-12-30',
    scheduleTime: '09:30',
    scheduleTimezone: 'Asia/Kolkata',
    scheduleTargets: {youtube: true, facebook: true, instagram: true},
    ...overrides,
  };
}

function makeJob(overrides: Partial<PublishingJobRecord> = {}): PublishingJobRecord {
  return {
    jobId: 'job_sched_1',
    userId: 'user_123',
    sourceType: 'short',
    videoFileReference: {
      fileName: 'reel.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 2048,
      durationSeconds: 30,
      width: 1080,
      height: 1920,
      storageProvider: 'local_device_reference',
      deviceMediaId: 'dev_video_local_1',
      temporaryMediaUrl: null,
    },
    thumbnailReference: {
      fileName: 'cover.jpg',
      mimeType: 'image/jpeg',
      width: 1080,
      height: 1920,
      deviceMediaId: 'dev_thumb_local_1',
    },
    youtubeContent: {
      enabled: false,
      channelId: null,
      channelName: null,
      title: '',
      description: '',
      hashtags: [],
      tags: [],
      privacy: 'public',
      thumbnailName: null,
    },
    facebookContent: {
      enabled: false,
      pageId: null,
      pageName: null,
      title: '',
      caption: '',
      hashtags: [],
      publishingType: 'reel',
      coverImageName: null,
    },
    instagramContent: {
      enabled: true,
      accountId: 'ig_1',
      accountHandle: '@vajan.fit',
      caption: 'Scheduled Reel Caption',
      hashtags: [],
      shareToFeed: true,
      coverImageName: 'cover.jpg',
    },
    platformStatuses: {
      youtube: 'not_selected',
      facebook: 'not_selected',
      instagram: 'scheduled',
    },
    overallStatus: 'scheduled',
    platformPostIds: {youtube: null, facebook: null, instagram: null},
    publishedUrls: {youtube: null, facebook: null, instagram: null},
    retryInformation: {
      youtube: {attempts: 0, lastErrorCode: null, lastErrorMessage: null, lastAttemptAt: null},
      facebook: {attempts: 0, lastErrorCode: null, lastErrorMessage: null, lastAttemptAt: null},
      instagram: {attempts: 0, lastErrorCode: null, lastErrorMessage: null, lastAttemptAt: null},
    },
    scheduledAt: '2026-12-30T04:00:00.000Z',
    scheduleTimezone: 'Asia/Kolkata',
    createdAt: '2026-12-23T04:00:00.000Z',
    updatedAt: '2026-12-23T04:00:00.000Z',
    completedAt: null,
    ...overrides,
  };
}

test('uploadDraftStorage saves, restores, preserves idempotencyKey, and clears drafts', async () => {
  const storage = createMemoryStorage();
  const options = {localStorageRef: storage, indexedDbFactory: null};

  const draft = makeDraft({updatedAtMs: 5000});
  const saved = await saveUploadDraft(draft, options);
  assert.equal(saved, true);

  const restored = await loadUploadDraft('user_123', 'short', options);
  assert.ok(restored);
  assert.equal(restored.commonTitle, 'Morning Workout Reel');
  assert.equal(restored.pendingTagInput, 'cardio');
  assert.equal(restored.videoReference?.deviceMediaId, 'dev_video_1');
  assert.equal(restored.thumbnailReference?.deviceMediaId, 'dev_thumb_1');
  assert.equal(restored.sessionIdempotencyKey, 'short_idem_abc');
  assert.equal(restored.scheduleDate, '2026-12-30');
  assert.equal(restored.scheduleTime, '09:30');

  await clearUploadDraft('user_123', 'short', options);
  const afterClear = await loadUploadDraft('user_123', 'short', options);
  assert.equal(afterClear, null);
});

test('uploadDraftStorage never overwrites a newer draft with an older snapshot', async () => {
  const storage = createMemoryStorage();
  const options = {localStorageRef: storage, indexedDbFactory: null};

  await saveUploadDraft(makeDraft({updatedAtMs: 2000, commonTitle: 'Newer Title'}), options);
  const staleWritten = saveUploadDraftSync(
    makeDraft({updatedAtMs: 1000, commonTitle: 'Older Title'}),
    options
  );
  assert.equal(staleWritten, false);

  const loaded = await loadUploadDraft('user_123', 'short', options);
  assert.equal(loaded?.commonTitle, 'Newer Title');
  assert.equal(loaded?.updatedAtMs, 2000);
});

test('hasMeaningfulUploadDraftContent returns false for blank defaults and true for edits', () => {
  const blank = makeDraft({
    videoReference: null,
    thumbnailReference: null,
    commonTitle: '  ',
    commonDescription: '',
    pendingTagInput: '',
    scheduleEnabled: false,
    youtubeContent: {
      enabled: true,
      channelId: null,
      channelName: null,
      title: '',
      description: '',
      hashtags: [],
      tags: ['jeenex'],
      privacy: 'public',
      thumbnailName: null,
    },
    facebookContent: {
      enabled: true,
      pageId: null,
      pageName: null,
      title: '',
      caption: '',
      hashtags: [],
      publishingType: 'video',
      coverImageName: null,
    },
    instagramContent: {
      enabled: false,
      accountId: null,
      accountHandle: null,
      caption: '',
      hashtags: [],
      shareToFeed: true,
      coverImageName: null,
    },
  });
  assert.equal(hasMeaningfulUploadDraftContent(blank), false);
  assert.equal(
    hasMeaningfulUploadDraftContent({...blank, commonTitle: 'Draft in progress'}),
    true
  );
});

test('pickNewerJob preserves local deviceMediaId and R2 keys when newer remote snapshot omits them', () => {
  const localJob = makeJob({
    updatedAt: '2026-12-23T04:00:00.000Z',
    videoFileReference: {
      ...makeJob().videoFileReference,
      deviceMediaId: 'dev_video_keep',
      r2ObjectKey: 'staged/user_123/job_sched_1/video.mp4',
      r2CoverObjectKey: 'staged/user_123/job_sched_1/cover.jpg',
      r2BucketName: 'jeenex-bucket',
    },
    thumbnailReference: {
      ...makeJob().thumbnailReference!,
      deviceMediaId: 'dev_thumb_keep',
    },
  });

  const remoteJob = makeJob({
    updatedAt: '2026-12-23T05:00:00.000Z',
    videoFileReference: {
      ...makeJob().videoFileReference,
      deviceMediaId: null,
      r2ObjectKey: null,
      r2CoverObjectKey: null,
      r2BucketName: null,
    },
    thumbnailReference: {
      ...makeJob().thumbnailReference!,
      deviceMediaId: null,
    },
  });

  const merged = pickNewerJob(localJob, remoteJob);
  assert.equal(merged.updatedAt, '2026-12-23T05:00:00.000Z');
  assert.equal(merged.videoFileReference.deviceMediaId, 'dev_video_keep');
  assert.equal(merged.videoFileReference.r2ObjectKey, 'staged/user_123/job_sched_1/video.mp4');
  assert.equal(
    merged.videoFileReference.r2CoverObjectKey,
    'staged/user_123/job_sched_1/cover.jpg'
  );
  assert.equal(merged.thumbnailReference?.deviceMediaId, 'dev_thumb_keep');
});

test('DeviceThumbnailImg prefers custom thumbnail image and falls back to genuine video frame preview', () => {
  const thumbHtml = renderToStaticMarkup(
    <DeviceThumbnailImg
      fallbackUrl="https://cdn.example.com/custom-cover.jpg"
      videoFallbackUrl="https://cdn.example.com/reel.mp4"
      alt="Scheduled Reel"
    />
  );
  assert.match(thumbHtml, /<img[^>]+src="https:\/\/cdn\.example\.com\/custom-cover\.jpg"/);

  const videoFallbackHtml = renderToStaticMarkup(
    <DeviceThumbnailImg
      videoFallbackUrl="https://cdn.example.com/reel.mp4"
      alt="Scheduled Reel Without Cover"
    />
  );
  assert.match(videoFallbackHtml, /<video[^>]+src="https:\/\/cdn\.example\.com\/reel\.mp4#t=0\.1"/);
  assert.match(videoFallbackHtml, /preload="metadata"/);
});
