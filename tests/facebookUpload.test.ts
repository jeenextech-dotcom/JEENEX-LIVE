import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FACEBOOK_SERVICE_SCOPES,
  uploadReelFileToFacebookStream,
  uploadVideoFileToFacebookViaChunks,
  type FacebookUploadProgress,
  type FacebookUploadTransport,
} from '../src/services/facebookService.ts';
import {validatePublishingClient} from '../src/services/mediaValidationService.ts';
import type {PlatformAccount, PlatformId} from '../src/types/app.ts';
import type {VideoFileReference} from '../src/types/publishing.ts';

const CONNECTED_FB_PLATFORMS: Record<PlatformId, PlatformAccount> = {
  youtube: {
    id: 'youtube',
    name: 'YouTube',
    status: 'disconnected',
    accountHandle: '',
  },
  facebook: {
    id: 'facebook',
    name: 'Facebook',
    status: 'connected',
    accountHandle: 'JEENEX Creator Page',
    accountId: '102938475610',
    scopes: [...FACEBOOK_SERVICE_SCOPES],
  },
  instagram: {
    id: 'instagram',
    name: 'Instagram',
    status: 'disconnected',
    accountHandle: '',
  },
};

test('exposes minimal required Facebook Page OAuth permissions', () => {
  assert.deepEqual(
    [...FACEBOOK_SERVICE_SCOPES],
    [
      'pages_show_list',
      'pages_read_engagement',
      'pages_manage_posts',
      'publish_video',
    ]
  );
});

test('uploads Facebook Page video in chunks from browser IndexedDB file with 0-100% progress and 5xx retry recovery', async () => {
  const totalBytes = 600 * 1024; // 600 KB
  const chunkSizeBytes = 256 * 1024; // 256 KB
  const file = new File([new Uint8Array(totalBytes)], 'fb_page_video.mp4', {
    type: 'video/mp4',
  });
  const progressEvents: FacebookUploadProgress[] = [];
  const offsetsSeen: string[] = [];
  let secondChunkAttempts = 0;

  const mockTransport: FacebookUploadTransport = {
    async uploadChunk({endpointUrl, chunk, onChunkProgress}) {
      const startOffset = new URL(endpointUrl).searchParams.get('startOffset') ?? '0';
      offsetsSeen.push(startOffset);

      if (startOffset === String(chunkSizeBytes)) {
        secondChunkAttempts += 1;
        if (secondChunkAttempts === 1) {
          return {
            status: 502,
            errorMessage: 'Temporary Meta gateway timeout',
          };
        }
      }

      onChunkProgress(Math.floor(chunk.size / 2));
      onChunkProgress(chunk.size);

      const next = Number(startOffset) + chunk.size;
      return {
        status: 200,
        startOffset: next,
        endOffset: next,
      };
    },
    async uploadReelStream() {
      throw new Error('Unexpected reel call in chunk test');
    },
  };

  const result = await uploadVideoFileToFacebookViaChunks({
    backendBaseUrl: 'https://jeenex-live-backend.onrender.com',
    jobId: 'job_fb_1',
    pageId: '102938475610',
    uploadSessionId: 'fb_sess_1',
    idToken: 'firebase-id-token',
    file,
    chunkSizeBytes,
    transport: mockTransport,
    retryDelayMs: 1,
    onProgress: (p) => progressEvents.push(p),
  });

  assert.equal(result.totalBytes, totalBytes);
  assert.equal(secondChunkAttempts, 2);
  assert.deepEqual(offsetsSeen, ['0', '262144', '262144', '524288']);
  assert.equal(progressEvents[0]?.percent, 0);
  assert.equal(progressEvents[progressEvents.length - 1]?.percent, 100);
  assert.equal(progressEvents[progressEvents.length - 1]?.bytesUploaded, totalBytes);
  assert.ok(progressEvents.some((p) => p.percent > 0 && p.percent < 100));
});

test('streams Facebook Reel binary with 0-100% progress and fails fast on 403 permission error', async () => {
  const totalBytes = 400 * 1024;
  const file = new File([new Uint8Array(totalBytes)], 'fb_reel.mp4', {
    type: 'video/mp4',
  });
  const progressEvents: FacebookUploadProgress[] = [];

  const okTransport: FacebookUploadTransport = {
    async uploadChunk() {
      throw new Error('Unexpected chunk call');
    },
    async uploadReelStream({file: blob, onProgress}) {
      onProgress(Math.floor(blob.size * 0.4));
      onProgress(blob.size);
      return {status: 200, videoId: '778899665544'};
    },
  };

  const okRes = await uploadReelFileToFacebookStream({
    backendBaseUrl: 'https://jeenex-live-backend.onrender.com',
    jobId: 'job_reel_1',
    pageId: '102938475610',
    videoId: '778899665544',
    idToken: 'firebase-id-token',
    file,
    transport: okTransport,
    retryDelayMs: 1,
    onProgress: (p) => progressEvents.push(p),
  });

  assert.equal(okRes.videoId, '778899665544');
  assert.equal(okRes.totalBytes, totalBytes);
  assert.equal(progressEvents[progressEvents.length - 1]?.percent, 100);

  // Non-retryable 403 fails immediately without multiple attempts
  let permAttempts = 0;
  const errTransport: FacebookUploadTransport = {
    async uploadChunk() {
      throw new Error('Unexpected');
    },
    async uploadReelStream() {
      permAttempts += 1;
      return {
        status: 403,
        errorMessage: 'Meta App Review permission publish_video required.',
      };
    },
  };

  await assert.rejects(
    () =>
      uploadReelFileToFacebookStream({
        backendBaseUrl: 'https://jeenex-live-backend.onrender.com',
        jobId: 'job_reel_1',
        pageId: '102938475610',
        videoId: '778899665544',
        idToken: 'firebase-id-token',
        file,
        transport: errTransport,
        retryDelayMs: 1,
      }),
    /App Review/i
  );
  assert.equal(permAttempts, 1);
});

test('enforces Meta 10-minute to 29-day scheduling window and Reel format constraints', () => {
  const fbVideoRef: VideoFileReference = {
    fileName: 'fb_clip.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: 8_000_000,
    durationSeconds: 45,
    width: 1080,
    height: 1920,
    aspectRatio: '9:16',
    storageProvider: 'local_device_reference',
    deviceMediaId: 'dev_fb_clip',
    temporaryMediaUrl: null,
  };

  const validIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const validCheck = validatePublishingClient({
    sourceType: 'short',
    video: fbVideoRef,
    platforms: CONNECTED_FB_PLATFORMS,
    youtubeContent: {
      enabled: false,
      title: '',
      description: '',
      hashtags: [],
      tags: [],
      privacy: 'public',
    },
    facebookContent: {
      enabled: true,
      pageId: '102938475610',
      pageName: 'JEENEX Creator Page',
      caption: 'Valid scheduled Reel',
      hashtags: ['#Reels'],
      publishingType: 'reel',
      publishAt: validIso,
      scheduleTimezone: 'Asia/Kolkata',
    },
    instagramContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      shareToFeed: true,
    },
  });
  assert.equal(validCheck.valid, true);
  assert.equal(validCheck.checks.facebook.valid, true);

  // Too soon (< 10 minutes) fails Meta validation
  const tooSoonIso = new Date(Date.now() + 4 * 60 * 1000).toISOString();
  const tooSoonCheck = validatePublishingClient({
    sourceType: 'short',
    video: fbVideoRef,
    platforms: CONNECTED_FB_PLATFORMS,
    youtubeContent: {
      enabled: false,
      title: '',
      description: '',
      hashtags: [],
      tags: [],
      privacy: 'public',
    },
    facebookContent: {
      enabled: true,
      pageId: '102938475610',
      caption: 'Too soon Reel',
      hashtags: [],
      publishingType: 'reel',
      publishAt: tooSoonIso,
    },
    instagramContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      shareToFeed: true,
    },
  });
  assert.equal(tooSoonCheck.valid, false);
  assert.equal(tooSoonCheck.checks.facebook.valid, false);

  // Too far (> 29 days) fails Meta validation
  const tooFarIso = new Date(Date.now() + 35 * 24 * 60 * 60 * 1000).toISOString();
  const tooFarCheck = validatePublishingClient({
    sourceType: 'short',
    video: fbVideoRef,
    platforms: CONNECTED_FB_PLATFORMS,
    youtubeContent: {
      enabled: false,
      title: '',
      description: '',
      hashtags: [],
      tags: [],
      privacy: 'public',
    },
    facebookContent: {
      enabled: true,
      pageId: '102938475610',
      caption: 'Too far Reel',
      hashtags: [],
      publishingType: 'reel',
      publishAt: tooFarIso,
    },
    instagramContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      shareToFeed: true,
    },
  });
  assert.equal(tooFarCheck.valid, false);
  assert.equal(tooFarCheck.checks.facebook.valid, false);
});

test('validatePublishingClient rejects discovery-only Facebook connections with FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED', () => {
  const fbVideoRef: VideoFileReference = {
    fileName: 'vajan_reel.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: 8_000_000,
    durationSeconds: 30,
    width: 1080,
    height: 1920,
    aspectRatio: '9:16',
    storageProvider: 'local_device_reference',
    deviceMediaId: 'dev_vajan_reel',
    temporaryMediaUrl: null,
  };

  const discoveryOnlyPlatforms: Record<PlatformId, PlatformAccount> = {
    ...CONNECTED_FB_PLATFORMS,
    facebook: {
      ...CONNECTED_FB_PLATFORMS.facebook,
      accountHandle: 'vajan.fit',
      accountId: '607080901010',
      scopes: ['pages_show_list', 'business_management'],
    },
  };

  const check = validatePublishingClient({
    sourceType: 'short',
    video: fbVideoRef,
    platforms: discoveryOnlyPlatforms,
    youtubeContent: {
      enabled: false,
      title: '',
      description: '',
      hashtags: [],
      tags: [],
      privacy: 'public',
    },
    facebookContent: {
      enabled: true,
      pageId: '607080901010',
      pageName: 'vajan.fit',
      caption: 'Blocked Reel',
      hashtags: ['#VajanFit'],
      publishingType: 'reel',
    },
    instagramContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      shareToFeed: true,
    },
  });

  assert.equal(check.valid, false);
  assert.equal(check.checks.facebook.valid, false);
  assert.ok(
    check.checks.facebook.errors.some((err) =>
      err.includes('[FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED]')
    )
  );
});

