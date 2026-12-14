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
import type {PlatformAccount} from '../src/types/app.ts';
import type {VideoFileReference} from '../src/types/publishing.ts';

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
