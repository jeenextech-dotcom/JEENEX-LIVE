import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatMediaCaptureError,
  pickSupportedRecorderMimeType,
  resolveCaptureConstraints,
} from '../src/services/liveMediaCapture.ts';
import {
  buildLiveWebSocketUrl,
  mapLiveSessionHistoryToUiItem,
} from '../src/services/liveStreamingApiService.ts';

test('picks first supported MediaRecorder MIME candidate and formats capture constraints cleanly', () => {
  const chosen = pickSupportedRecorderMimeType(
    (mime) => mime === 'video/webm;codecs=h264,opus' || mime === 'video/webm'
  );
  assert.equal(chosen, 'video/webm;codecs=h264,opus');
  assert.equal(pickSupportedRecorderMimeType(() => false), null);

  const hdConstraints = resolveCaptureConstraints({
    resolution: '1080p',
    cameraFacing: 'back',
  });
  assert.deepEqual((hdConstraints.video as MediaTrackConstraints).width, {ideal: 1920});
  assert.deepEqual((hdConstraints.video as MediaTrackConstraints).height, {ideal: 1080});
  assert.equal((hdConstraints.video as MediaTrackConstraints).facingMode, 'environment');

  assert.match(
    formatMediaCaptureError({name: 'NotAllowedError'}),
    /permission was denied/i
  );
  assert.match(
    formatMediaCaptureError({name: 'NotFoundError'}),
    /No camera or microphone/i
  );
});

test('builds wss/ws URLs from backend origin and maps real Firestore live history honestly', () => {
  const wssUrl = buildLiveWebSocketUrl({
    backendBaseUrl: 'https://jeenex-api.onrender.com',
    wsPath: '/api/v1/live/ws',
    sessionId: 'live_abc',
    wsTicket: 'nonce.123.sig',
  });
  assert.equal(
    wssUrl,
    'wss://jeenex-api.onrender.com/api/v1/live/ws?sessionId=live_abc&ticket=nonce.123.sig'
  );

  const wsUrl = buildLiveWebSocketUrl({
    backendBaseUrl: 'http://localhost:4000',
    wsPath: 'api/v1/live/ws',
    sessionId: 'live_local',
    wsTicket: 'n.1.s',
  });
  assert.equal(
    wsUrl,
    'ws://localhost:4000/api/v1/live/ws?sessionId=live_local&ticket=n.1.s'
  );

  const uiItem = mapLiveSessionHistoryToUiItem({
    sessionId: 'live_seminar_1',
    userId: 'user-1',
    title: 'Annual Tech Seminar',
    description: 'Keynote Q&A',
    resolution: '720p',
    privacyStatus: 'public',
    status: 'ended',
    durationSeconds: 3665,
    peakViewers: 84,
    startedAt: '2026-12-12T10:00:00.000Z',
    endedAt: '2026-12-12T11:01:05.000Z',
    createdAt: '2026-12-12T09:59:50.000Z',
    updatedAt: '2026-12-12T11:01:05.000Z',
    destinations: {
      youtube: {
        platform: 'youtube',
        selected: true,
        status: 'ended',
        externalBroadcastId: 'yt1',
        watchUrl: 'https://www.youtube.com/watch?v=yt1',
        concurrentViewers: 50,
        platformStatusRaw: 'complete',
        errorCode: null,
        errorMessage: null,
      },
      facebook: {
        platform: 'facebook',
        selected: true,
        status: 'ended',
        externalBroadcastId: 'fb1',
        watchUrl: 'https://www.facebook.com/fb1',
        concurrentViewers: 34,
        platformStatusRaw: 'LIVE_STOPPED',
        errorCode: null,
        errorMessage: null,
      },
      instagram: {
        platform: 'instagram',
        selected: true,
        status: 'not_available',
        externalBroadcastId: null,
        watchUrl: null,
        concurrentViewers: 0,
        platformStatusRaw: null,
        errorCode: 'INSTAGRAM_LIVE_UNAVAILABLE',
        errorMessage: 'Instagram Live API is currently unavailable for this account.',
      },
    },
  });

  assert.equal(uiItem.isSample, false);
  assert.equal(uiItem.duration, '01:01:05');
  assert.equal(uiItem.sampleStats.views, 84);
  assert.equal(uiItem.watchUrls?.youtube, 'https://www.youtube.com/watch?v=yt1');
  assert.equal(uiItem.platformBreakdown.instagram.statusLabel, 'Not Available');
});
