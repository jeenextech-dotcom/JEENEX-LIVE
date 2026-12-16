import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getInstagramPreflightStatus,
  INSTAGRAM_SERVICE_SCOPES,
  INSTAGRAM_STAGE_LABELS,
  uploadVideoFileToInstagramRelay,
  type InstagramUploadProgress,
  type InstagramUploadTransport,
} from '../src/services/instagramService.ts';
import {validatePublishingClient} from '../src/services/mediaValidationService.ts';
import type {PlatformAccount} from '../src/types/app.ts';
import type {VideoFileReference} from '../src/types/publishing.ts';
import {
  DEFAULT_SCHEDULE_TIMEZONE,
  localDateTimeToUtcIso,
} from '../src/utils/scheduleTimezone.ts';

const CONNECTED_IG_ACCOUNT: PlatformAccount = {
  id: 'instagram',
  name: 'Instagram',
  status: 'connected',
  accountHandle: '@jeenex_creator',
  accountId: '17841400008888888',
  scopes: [...INSTAGRAM_SERVICE_SCOPES],
};

test('streams local video to automatic Instagram relay with Preparing -> Uploading -> Ready progress and 5xx retry', async () => {
  const totalBytes = 320 * 1024;
  const file = new File([new Uint8Array(totalBytes)], 'vertical_reel.mp4', {
    type: 'video/mp4',
  });
  const progressEvents: InstagramUploadProgress[] = [];
  let attempts = 0;

  const mockTransport: InstagramUploadTransport = {
    async uploadMediaStream({endpointUrl, fileName, mimeType, file: blob, onProgress}) {
      assert.equal(
        endpointUrl,
        'https://jeenex-live-docker.onrender.com/api/v1/publishing/jobs/job_ig_1/instagram/media'
      );
      assert.equal(fileName, 'vertical_reel.mp4');
      assert.equal(mimeType, 'video/mp4');
      attempts += 1;
      if (attempts === 1) {
        return {
          status: 503,
          errorMessage: 'Temporary Render edge busy',
        };
      }
      onProgress(Math.floor(blob.size / 2));
      onProgress(blob.size);
      return {
        status: 201,
        mediaId: 'igm_0123456789abcdef01234567',
        mimeType: 'video/mp4',
        fileSizeBytes: blob.size,
      };
    },
  };

  const result = await uploadVideoFileToInstagramRelay({
    backendBaseUrl: 'https://jeenex-live-docker.onrender.com',
    jobId: 'job_ig_1',
    idToken: 'firebase-id-token',
    file,
    fileName: file.name,
    mimeType: file.type,
    transport: mockTransport,
    retryDelayMs: 1,
    onProgress: (p) => progressEvents.push(p),
  });

  assert.equal(attempts, 2);
  assert.equal(result.mediaId, 'igm_0123456789abcdef01234567');
  assert.equal(result.totalBytes, totalBytes);
  assert.equal(progressEvents[0]?.phase, 'preparing');
  assert.equal(progressEvents[0]?.stageLabel, INSTAGRAM_STAGE_LABELS.preparing);
  assert.ok(
    progressEvents.some(
      (p) =>
        p.phase === 'uploading' &&
        p.stageLabel === INSTAGRAM_STAGE_LABELS.uploading &&
        p.percent === 50
    )
  );
  const lastEvent = progressEvents[progressEvents.length - 1];
  assert.equal(lastEvent?.phase, 'ready');
  assert.equal(lastEvent?.stageLabel, INSTAGRAM_STAGE_LABELS.ready);
  assert.equal(lastEvent?.percent, 100);
});

test('fails fast on non-retryable 400 validation error during automatic Instagram upload', async () => {
  const file = new File([new Uint8Array(64 * 1024)], 'bad_reel.mp4', {
    type: 'video/mp4',
  });
  let attempts = 0;

  const failTransport: InstagramUploadTransport = {
    async uploadMediaStream() {
      attempts += 1;
      return {
        status: 400,
        errorMessage: 'Instagram Reels require an MP4 or MOV video file.',
      };
    },
  };

  await assert.rejects(
    () =>
      uploadVideoFileToInstagramRelay({
        backendBaseUrl: 'https://jeenex-live-docker.onrender.com',
        jobId: 'job_ig_2',
        idToken: 'firebase-id-token',
        file,
        fileName: file.name,
        transport: failTransport,
        retryDelayMs: 1,
      }),
    /Instagram Reels require an MP4 or MOV video file/
  );
  assert.equal(attempts, 1);
});

test('preflight validates vertical MP4 stored locally in IndexedDB without requiring any manual HTTPS URL', () => {
  const localVideo: VideoFileReference = {
    fileName: 'device_reel.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: 5_000_000,
    durationSeconds: 30,
    width: 1080,
    height: 1920,
    aspectRatio: '9:16',
    storageProvider: 'local_device_reference',
    deviceMediaId: 'dev_vid_ig_123',
    temporaryMediaUrl: null,
  };

  const check = getInstagramPreflightStatus({
    sourceType: 'short',
    video: localVideo,
    account: CONNECTED_IG_ACCOUNT,
    content: {
      enabled: true,
      caption: 'Automatic Instagram Reel publish!',
      hashtags: ['#Reels', '#JeenexLive'],
      shareToFeed: true,
    },
  });

  assert.equal(check.valid, true);
  assert.deepEqual(check.errors, []);
});

test('validatePublishingClient validates scheduled Instagram publishAt (IST), auto HTTPS URL vs reminder fallback', () => {
  const localVideo: VideoFileReference = {
    fileName: 'scheduled_reel.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: 4_200_000,
    durationSeconds: 25,
    width: 1080,
    height: 1920,
    aspectRatio: '9:16',
    storageProvider: 'local_device_reference',
    deviceMediaId: 'dev_vid_ig_sched_1',
    temporaryMediaUrl: null,
  };

  const futureDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
  const yyyy = futureDate.getUTCFullYear();
  const mm = String(futureDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(futureDate.getUTCDate()).padStart(2, '0');
  const futureIstIso = localDateTimeToUtcIso(
    `${yyyy}-${mm}-${dd}`,
    '19:30',
    DEFAULT_SCHEDULE_TIMEZONE
  );

  const platforms = {
    youtube: {
      id: 'youtube' as const,
      name: 'YouTube',
      status: 'disconnected' as const,
      accountHandle: 'Not Connected',
      accountId: null,
    },
    facebook: {
      id: 'facebook' as const,
      name: 'Facebook',
      status: 'disconnected' as const,
      accountHandle: 'Not Connected',
      accountId: null,
    },
    instagram: CONNECTED_IG_ACCOUNT,
  };

  const baseYt = {
    enabled: false,
    title: '',
    description: '',
    tags: [],
    categoryId: '22',
    privacy: 'public' as const,
    madeForKids: false,
    isShort: true,
    thumbnailMode: 'auto' as const,
    thumbnailFileName: null,
  };

  const baseFb = {
    enabled: false,
    title: '',
    description: '',
    hashtags: [],
    publishingType: 'reel' as const,
    thumbnailMode: 'auto' as const,
    thumbnailFileName: null,
  };

  // 1. Auto mode rejects missing HTTPS URL
  const autoMissingUrl = validatePublishingClient({
    sourceType: 'short',
    video: localVideo,
    platforms,
    youtubeContent: baseYt,
    facebookContent: baseFb,
    instagramContent: {
      enabled: true,
      caption: 'Scheduled IG Reel',
      hashtags: ['#JeenexLive'],
      shareToFeed: true,
      publishAt: futureIstIso,
      scheduleTimezone: DEFAULT_SCHEDULE_TIMEZONE,
      scheduleFallback: 'auto',
      temporaryMediaUrl: '',
    },
  });
  assert.equal(autoMissingUrl.valid, false);
  assert.ok(
    autoMissingUrl.checks.instagram.errors.some((err) => /HTTPS/i.test(err))
  );

  // 2. Auto mode rejects local/private HTTPS URL
  const autoPrivateUrl = validatePublishingClient({
    sourceType: 'short',
    video: localVideo,
    platforms,
    youtubeContent: baseYt,
    facebookContent: baseFb,
    instagramContent: {
      enabled: true,
      caption: 'Scheduled IG Reel',
      hashtags: ['#JeenexLive'],
      shareToFeed: true,
      publishAt: futureIstIso,
      scheduleTimezone: DEFAULT_SCHEDULE_TIMEZONE,
      scheduleFallback: 'auto',
      temporaryMediaUrl: 'https://127.0.0.1/reel.mp4',
    },
  });
  assert.equal(autoPrivateUrl.valid, false);
  assert.ok(
    autoPrivateUrl.checks.instagram.errors.some((err) => /Private or local/i.test(err))
  );

  // 3. Auto mode passes with public HTTPS URL and future IST timestamp
  const autoValid = validatePublishingClient({
    sourceType: 'short',
    video: localVideo,
    platforms,
    youtubeContent: baseYt,
    facebookContent: baseFb,
    instagramContent: {
      enabled: true,
      caption: 'Scheduled IG Reel',
      hashtags: ['#JeenexLive'],
      shareToFeed: true,
      publishAt: futureIstIso,
      scheduleTimezone: DEFAULT_SCHEDULE_TIMEZONE,
      scheduleFallback: 'auto',
      temporaryMediaUrl: 'https://cdn.jeenex.tech/reels/demo.mp4',
    },
  });
  assert.equal(autoValid.valid, true);
  assert.deepEqual(autoValid.checks.instagram.errors, []);

  // 4. Reminder mode passes with local device file and no HTTPS URL
  const reminderValid = validatePublishingClient({
    sourceType: 'short',
    video: localVideo,
    platforms,
    youtubeContent: baseYt,
    facebookContent: baseFb,
    instagramContent: {
      enabled: true,
      caption: 'Scheduled IG Reel Reminder',
      hashtags: ['#JeenexLive'],
      shareToFeed: true,
      publishAt: futureIstIso,
      scheduleTimezone: DEFAULT_SCHEDULE_TIMEZONE,
      scheduleFallback: 'reminder',
      temporaryMediaUrl: null,
    },
  });
  assert.equal(reminderValid.valid, true);
  assert.deepEqual(reminderValid.checks.instagram.errors, []);
});

