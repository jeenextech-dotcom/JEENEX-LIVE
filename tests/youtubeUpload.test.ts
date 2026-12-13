import assert from 'node:assert/strict';
import test from 'node:test';
import {validatePublishingClient} from '../src/services/mediaValidationService.ts';
import {
  parseGoogleRangeHeaderNextOffset,
  uploadVideoFileToYouTubeResumableUrl,
  YOUTUBE_SERVICE_SCOPES,
  type ResumableUploadChunkTransport,
  type YouTubeUploadProgress,
} from '../src/services/youtubeService.ts';
import type {PlatformAccount, PlatformId} from '../src/types/app.ts';
import type {VideoFileReference} from '../src/types/publishing.ts';

const CONNECTED_YT_PLATFORMS: Record<PlatformId, PlatformAccount> = {
  youtube: {
    id: 'youtube',
    name: 'YouTube',
    status: 'connected',
    accountHandle: '@jeenexlive',
    accountId: 'UCjeenex123',
    scopes: [...YOUTUBE_SERVICE_SCOPES],
  },
  facebook: {
    id: 'facebook',
    name: 'Facebook',
    status: 'disconnected',
    accountHandle: '',
  },
  instagram: {
    id: 'instagram',
    name: 'Instagram',
    status: 'disconnected',
    accountHandle: '',
  },
};

test('exposes exact required Google YouTube OAuth scopes and parses 308 Range headers', () => {
  assert.deepEqual(
    [...YOUTUBE_SERVICE_SCOPES],
    [
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/youtube.readonly',
      'https://www.googleapis.com/auth/youtube.force-ssl',
    ]
  );

  assert.equal(parseGoogleRangeHeaderNextOffset('bytes=0-262143'), 262144);
  assert.equal(parseGoogleRangeHeaderNextOffset('bytes=0-0'), 1);
  assert.equal(parseGoogleRangeHeaderNextOffset(null), null);
  assert.equal(parseGoogleRangeHeaderNextOffset('invalid'), null);
});

test('uploads video in chunks directly to YouTube resumable URL with real 0-100% progress', async () => {
  const totalBytes = 600 * 1024; // 600 KB
  const chunkSizeBytes = 256 * 1024; // 256 KB
  const file = new File([new Uint8Array(totalBytes)], 'clip.mp4', {type: 'video/mp4'});
  const progressEvents: YouTubeUploadProgress[] = [];
  const uploadedRanges: Array<{startByte: number; endByteExclusive: number}> = [];

  const mockTransport: ResumableUploadChunkTransport = {
    async uploadChunk({startByte, endByteExclusive, onChunkProgress}) {
      uploadedRanges.push({startByte, endByteExclusive});
      const len = endByteExclusive - startByte;
      onChunkProgress(Math.floor(len / 2));
      onChunkProgress(len);

      if (endByteExclusive < totalBytes) {
        return {
          status: 308,
          rangeHeader: `bytes=0-${endByteExclusive - 1}`,
          responseText: '',
        };
      }
      return {
        status: 200,
        rangeHeader: null,
        responseText: JSON.stringify({id: 'yt_direct_abc123'}),
      };
    },
  };

  const result = await uploadVideoFileToYouTubeResumableUrl({
    uploadUrl:
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=test1',
    file,
    chunkSizeBytes,
    transport: mockTransport,
    retryDelayMs: 1,
    onProgress: (ev) => progressEvents.push(ev),
  });

  assert.equal(result.videoId, 'yt_direct_abc123');
  assert.equal(result.totalBytes, totalBytes);
  assert.deepEqual(uploadedRanges, [
    {startByte: 0, endByteExclusive: 262144},
    {startByte: 262144, endByteExclusive: 524288},
    {startByte: 524288, endByteExclusive: 614400},
  ]);

  assert.equal(progressEvents[0]?.percent, 0);
  assert.equal(progressEvents[progressEvents.length - 1]?.percent, 100);
  assert.equal(progressEvents[progressEvents.length - 1]?.bytesUploaded, totalBytes);
  assert.ok(progressEvents.some((p) => p.percent > 0 && p.percent < 100));
});

test('recovers from transient 503 chunk error by querying committed Range offset before retrying', async () => {
  const totalBytes = 512 * 1024;
  const chunkSizeBytes = 256 * 1024;
  const file = new File([new Uint8Array(totalBytes)], 'resume_test.mp4', {
    type: 'video/mp4',
  });

  let attemptsOnSecondChunk = 0;
  let offsetQueries = 0;

  const mockTransport: ResumableUploadChunkTransport = {
    async uploadChunk({startByte, endByteExclusive}) {
      if (startByte === 0) {
        return {
          status: 308,
          rangeHeader: `bytes=0-${endByteExclusive - 1}`,
          responseText: '',
        };
      }

      attemptsOnSecondChunk += 1;
      if (attemptsOnSecondChunk === 1) {
        return {
          status: 503,
          rangeHeader: null,
          responseText: JSON.stringify({error: {message: 'Backend Error'}}),
        };
      }

      return {
        status: 201,
        rangeHeader: null,
        responseText: JSON.stringify({id: 'yt_resumed_9988'}),
      };
    },
    async queryUploadedOffset() {
      offsetQueries += 1;
      return {committedNextByte: 256 * 1024};
    },
  };

  const result = await uploadVideoFileToYouTubeResumableUrl({
    uploadUrl:
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=resume1',
    file,
    chunkSizeBytes,
    transport: mockTransport,
    retryDelayMs: 1,
  });

  assert.equal(result.videoId, 'yt_resumed_9988');
  assert.equal(attemptsOnSecondChunk, 2);
  assert.equal(offsetQueries, 1);
});

test('rejects empty video files and surfaces Google API error messages cleanly', async () => {
  const emptyFile = new File([], 'empty.mp4', {type: 'video/mp4'});
  await assert.rejects(
    () =>
      uploadVideoFileToYouTubeResumableUrl({
        uploadUrl: 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable',
        file: emptyFile,
      }),
    /empty \(0 bytes\)/i
  );

  const nonEmpty = new File([new Uint8Array(1024)], 'bad.mp4', {type: 'video/mp4'});
  const failingTransport: ResumableUploadChunkTransport = {
    async uploadChunk() {
      return {
        status: 403,
        rangeHeader: null,
        responseText: JSON.stringify({
          error: {message: 'The user has exceeded the number of videos they may upload.'},
        }),
      };
    },
  };

  await assert.rejects(
    () =>
      uploadVideoFileToYouTubeResumableUrl({
        uploadUrl: 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable',
        file: nonEmpty,
        transport: failingTransport,
        retryDelayMs: 1,
      }),
    /exceeded the number of videos/i
  );
});

test('validates YouTube Shorts duration, IndexedDB storage compatibility, and native publishAt scheduling window', () => {
  const shortVideoRef: VideoFileReference = {
    fileName: 'yt_short.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: 15_000_000,
    durationSeconds: 48,
    width: 1080,
    height: 1920,
    aspectRatio: '9:16',
    storageProvider: 'local_device_reference',
    deviceMediaId: 'dev_video_yt_1',
    temporaryMediaUrl: null,
  };

  const validFutureIso = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const validShort = validatePublishingClient({
    sourceType: 'short',
    video: shortVideoRef,
    platforms: CONNECTED_YT_PLATFORMS,
    youtubeContent: {
      enabled: true,
      title: 'Scheduled Short',
      description: 'Vertical tip',
      hashtags: ['#Shorts'],
      tags: ['tips'],
      privacy: 'private',
      publishAt: validFutureIso,
      scheduleTimezone: 'Asia/Kolkata',
    },
    facebookContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      publishingType: 'reel',
    },
    instagramContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      shareToFeed: true,
    },
  });
  assert.equal(validShort.valid, true);
  assert.equal(validShort.checks.youtube.valid, true);

  // Near-past / < 2 min publishAt fails YouTube schedule validation
  const tooSoonIso = new Date(Date.now() + 10_000).toISOString();
  const badSchedule = validatePublishingClient({
    sourceType: 'short',
    video: shortVideoRef,
    platforms: CONNECTED_YT_PLATFORMS,
    youtubeContent: {
      enabled: true,
      title: 'Too soon Short',
      description: 'Vertical tip',
      hashtags: ['#Shorts'],
      tags: ['tips'],
      privacy: 'private',
      publishAt: tooSoonIso,
      scheduleTimezone: 'Asia/Kolkata',
    },
    facebookContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      publishingType: 'reel',
    },
    instagramContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      shareToFeed: true,
    },
  });
  assert.equal(badSchedule.valid, false);
  assert.equal(badSchedule.checks.youtube.valid, false);

  // Over 180s Short fails YouTube Shorts check
  const tooLongShort = validatePublishingClient({
    sourceType: 'short',
    video: {...shortVideoRef, durationSeconds: 220},
    platforms: CONNECTED_YT_PLATFORMS,
    youtubeContent: {
      enabled: true,
      title: 'Too long Short',
      description: 'Over 3 min',
      hashtags: [],
      tags: [],
      privacy: 'public',
    },
    facebookContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      publishingType: 'reel',
    },
    instagramContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      shareToFeed: true,
    },
  });
  assert.equal(tooLongShort.valid, false);
  assert.equal(tooLongShort.checks.youtube.valid, false);
});
