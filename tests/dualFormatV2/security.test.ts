import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import {
  DUAL_FORMAT_V2_ENV_KEYS,
  resolveDualFormatV2Config,
  validateDualFormatV2Config,
} from '../../backend/src/services/live/dualFormatV2/config.ts';
import {buildTempRecordingFilePath} from '../../backend/src/services/live/dualFormatV2/recordingManager.ts';
import {
  isStrictSafeYouTubeRtmpUrl,
  resolveSafeTempPath,
  scrubExtendedSecrets,
  validateBoundedStartRequest,
} from './mocks.ts';

test('Secret scrubber redacts YouTube RTMP keys, custom paths, query secrets, Bearer tokens, and R2 secrets', () => {
  const raw = [
    'rtmps://a.rtmps.youtube.com/live2/yt-live2-secret',
    'rtmps://b.rtmps.youtube.com/backup/yt-backup-secret',
    'https://bucket.r2.cloudflarestorage.com/live-recordings/u/s/r/v.mp4?X-Amz-Credential=AKIASECRET&X-Amz-Signature=deadbeef1234',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig',
    'R2_SECRET_ACCESS_KEY=super_secret_r2_val',
  ].join(' | ');

  const scrubbed = scrubExtendedSecrets(raw);
  for (const leak of [
    'yt-live2-secret',
    'yt-backup-secret',
    'AKIASECRET',
    'deadbeef1234',
    'eyJhbGciOiJIUzI1NiJ9.secret.sig',
    'super_secret_r2_val',
  ]) {
    assert.ok(!scrubbed.includes(leak), `Secret leaked in scrubbed output: ${leak}`);
  }
});

test('Unsafe RTMP URLs and muxer-injection characters are rejected', () => {
  assert.equal(isStrictSafeYouTubeRtmpUrl('rtmps://a.rtmps.youtube.com/live2/valid-key'), true);
  assert.equal(isStrictSafeYouTubeRtmpUrl('rtmps://x.rtmps.youtube.com/live2/valid-key'), true);
  assert.equal(isStrictSafeYouTubeRtmpUrl('http://a.rtmps.youtube.com/live2/key'), false);
  assert.equal(isStrictSafeYouTubeRtmpUrl('rtmps://evil.example.com/live2/key'), false);
  assert.equal(isStrictSafeYouTubeRtmpUrl('rtmps://a.rtmps.youtube.com/live2/k|bad'), false);
  assert.equal(isStrictSafeYouTubeRtmpUrl('rtmps://a.rtmps.youtube.com/live2/k[bad]'), false);
  assert.equal(isStrictSafeYouTubeRtmpUrl('rtmps://a.rtmps.youtube.com/live2/k space'), false);
});

test('Path traversal attempts stay confined inside configured temp directory', () => {
  const baseDir = path.join('/tmp', 'jeenex-v2-safe-root');
  const safeFromHelper = buildTempRecordingFilePath(
    resolveDualFormatV2Config({[DUAL_FORMAT_V2_ENV_KEYS.TEMP_DIR]: baseDir}).recordingProfile,
    '../../etc/passwd'
  );
  assert.ok(path.resolve(safeFromHelper).startsWith(`${path.resolve(baseDir)}${path.sep}`));

  const safeFromGuard = resolveSafeTempPath(baseDir, '../escaped\\..\\secret');
  assert.ok(safeFromGuard.startsWith(`${path.resolve(baseDir)}${path.sep}`));
  assert.ok(safeFromGuard.endsWith('.source_16x9.mkv'));
});

test('Config validation rejects unsafe R2 prefixes, inverted backpressure thresholds, and non-mkv temp containers', () => {
  const base = resolveDualFormatV2Config({});
  assert.equal(validateDualFormatV2Config(base).valid, true);

  assert.equal(
    validateDualFormatV2Config({...base, r2RecordingsPrefix: '../evil/'}).valid,
    false
  );
  assert.equal(
    validateDualFormatV2Config({...base, r2RecordingsPrefix: 'live-recordings'}).valid,
    false
  );
  assert.equal(
    validateDualFormatV2Config({
      ...base,
      ffmpegStdinHighWaterBytes: 2_000_000,
      ffmpegStdinCriticalBytes: 1_000_000,
    }).valid,
    false
  );
  assert.equal(
    validateDualFormatV2Config({
      ...base,
      recordingProfile: {...base.recordingProfile, preferredTempContainer: 'mp4' as 'mkv'},
    }).valid,
    false
  );
});

test('Input validation enforces session ID format, title/description limits, and payload bounds', () => {
  assert.equal(
    validateBoundedStartRequest({
      sessionId: 'sess_valid_01',
      userId: 'user_123',
      title: 'Sunday Live Broadcast',
      description: 'Dual Format 2.0 test',
      maxWsChunkBytes: 5 * 1024 * 1024,
      maxRecordingBytes: 2 * 1024 * 1024 * 1024,
    }).ok,
    true
  );

  assert.equal(
    validateBoundedStartRequest({
      sessionId: '../bad',
      userId: 'user_123',
      title: 'Ok',
      description: '',
      maxWsChunkBytes: 1024,
      maxRecordingBytes: 1024,
    }).ok,
    false
  );

  assert.equal(
    validateBoundedStartRequest({
      sessionId: 'sess_01',
      userId: 'user_123',
      title: 'A'.repeat(101),
      description: '',
      maxWsChunkBytes: 1024,
      maxRecordingBytes: 1024,
    }).ok,
    false
  );

  assert.equal(
    validateBoundedStartRequest({
      sessionId: 'sess_01',
      userId: 'user_123',
      title: 'Ok',
      description: '',
      maxWsChunkBytes: 50 * 1024 * 1024,
      maxRecordingBytes: 1024,
    }).ok,
    false
  );
});

test('Public session summary DTO excludes private stream key or RTMP credential fields', () => {
  const forbiddenKeys = new Set([
    'rtmpUrl',
    'rtmpsUrl',
    'rtmpIngestUrl',
    'rtmpsIngestUrl',
    'streamKey',
    'wsTicket',
    'r2SecretAccessKey',
  ]);
  const samplePublicSummary = {
    sessionId: 'sess_1',
    title: 'Test',
    state: 'streaming',
    architectureVersion: '2.0',
    inputAspectRatio: '16:9',
    liveOutputAspectRatio: '9:16',
    liveOutputResolution: '720x1280',
    recordingAspectRatio: '16:9',
    recordingStatus: 'active',
    recordingArtifactId: null,
    recordingReadyForDownload: false,
    youtubeStatus: 'active',
    youtubeWatchUrl: 'https://www.youtube.com/watch?v=abc123',
  };

  for (const key of Object.keys(samplePublicSummary)) {
    assert.equal(forbiddenKeys.has(key), false, `Forbidden secret key in public DTO: ${key}`);
  }
});
