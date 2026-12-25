import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  DUAL_FORMAT_V2_ENV_KEYS,
  DUAL_FORMAT_V2_HARD_LIMITS,
  resolveDualFormatV2Config,
  validateDualFormatV2Config,
} from '../backend/src/services/live/dualFormatV2/config.ts';
import {
  DEFAULT_SERVER_BACKPRESSURE_THRESHOLDS,
  evaluateBackpressure,
} from '../backend/src/services/live/dualFormatV2/backpressure.ts';
import {buildDualOutputPipelinePlan} from '../backend/src/services/live/dualFormatV2/dualOutputPipeline.ts';
import {scrubDualFormatSecrets} from '../backend/src/services/live/dualFormatV2/errors.ts';
import {canTransitionSessionState} from '../backend/src/services/live/dualFormatV2/lifecycle.ts';
import {computeCenteredPortraitCropRect} from '../backend/src/services/live/dualFormatV2/orientation.ts';
import {
  parseFfmpegMajorVersion,
  resolveFpsSyncArgs,
} from '../backend/src/services/live/dualFormatV2/portraitEncoder.ts';
import {
  buildTempRecordingFilePath,
  resolveRecordingCopyPlan,
} from '../backend/src/services/live/dualFormatV2/recordingManager.ts';
import {isValidYouTubeRtmpTargetUrl} from '../backend/src/services/live/dualFormatV2/youtubeRtmpPublisher.ts';
import {resolveDualFormatV2ClientConfig} from '../src/services/dualFormatV2/config.ts';

const ROOT = process.cwd();

const EXPECTED_BACKEND_FILES = [
  'backpressure.ts',
  'config.ts',
  'dualOutputPipeline.ts',
  'errors.ts',
  'ffmpegProcessManager.ts',
  'index.ts',
  'ingestReceiver.ts',
  'lifecycle.ts',
  'monitoring.ts',
  'orientation.ts',
  'portraitEncoder.ts',
  'r2RecordingUploader.ts',
  'recordingManager.ts',
  'sessionManager.ts',
  'types.ts',
  'youtubeRtmpPublisher.ts',
];

const EXPECTED_FRONTEND_FILES = ['config.ts', 'contracts.ts', 'index.ts', 'types.ts'];

test('Dual Format 2.0 scaffold files and documentation exist', () => {
  for (const file of EXPECTED_BACKEND_FILES) {
    const target = path.join(ROOT, 'backend/src/services/live/dualFormatV2', file);
    assert.equal(fs.existsSync(target), true, `Missing backend scaffold file: ${file}`);
  }

  for (const file of EXPECTED_FRONTEND_FILES) {
    const target = path.join(ROOT, 'src/services/dualFormatV2', file);
    assert.equal(fs.existsSync(target), true, `Missing frontend scaffold file: ${file}`);
  }

  const docPath = path.join(ROOT, 'docs/DUAL_FORMAT_V2_ARCHITECTURE.md');
  assert.equal(fs.existsSync(docPath), true, 'Missing architecture doc');
  const doc = fs.readFileSync(docPath, 'utf8');
  assert.match(doc, /Single-Input|SINGLE WebSocket Ingest Stream/i);
  assert.match(doc, /live-recordings\//);
  assert.match(doc, /720×1280|720x1280/);
  assert.match(doc, /VP8/);
});

test('Backend and frontend Dual Format 2.0 feature flags default to false', () => {
  const backendConfig = resolveDualFormatV2Config({});
  assert.equal(backendConfig.enabled, false);
  assert.equal(validateDualFormatV2Config(backendConfig).valid, true);
  assert.equal(backendConfig.portraitProfile.width, 720);
  assert.equal(backendConfig.portraitProfile.height, 1280);
  assert.equal(backendConfig.recordingProfile.preferredTempContainer, 'mkv');
  assert.equal(backendConfig.recordingProfile.preferStreamCopy, true);

  const enabledBackend = resolveDualFormatV2Config({
    [DUAL_FORMAT_V2_ENV_KEYS.ENABLED]: 'true',
  });
  assert.equal(enabledBackend.enabled, true);

  const frontendConfig = resolveDualFormatV2ClientConfig({});
  assert.equal(frontendConfig.enabled, false);
  assert.equal(frontendConfig.captureAspectRatio, '16:9');
  assert.equal(frontendConfig.wsPath, '/api/v1/live/v2/ws');

  const enabledFrontend = resolveDualFormatV2ClientConfig({
    VITE_DUAL_FORMAT_V2_ENABLED: 'true',
  });
  assert.equal(enabledFrontend.enabled, true);
});

test('resolveRecordingCopyPlan enforces safe container/codec compatibility matrix', () => {
  const h264Aac = resolveRecordingCopyPlan({
    videoCodec: 'h264',
    audioCodec: 'aac',
    preferredFinalContainer: 'mp4',
    preferStreamCopy: true,
  });
  assert.equal(h264Aac.tempContainer, 'mkv');
  assert.equal(h264Aac.finalContainer, 'mp4');
  assert.equal(h264Aac.canCopyVideoDirectly, true);
  assert.equal(h264Aac.canCopyAudioDirectly, true);
  assert.equal(h264Aac.requiresPostFinalizeAudioTranscode, false);
  assert.equal(h264Aac.requiresPostFinalizeVideoTranscode, false);

  const h264Opus = resolveRecordingCopyPlan({
    videoCodec: 'h264',
    audioCodec: 'opus',
    preferredFinalContainer: 'mp4',
    preferStreamCopy: true,
  });
  assert.equal(h264Opus.finalContainer, 'mp4');
  assert.equal(h264Opus.canCopyVideoDirectly, true);
  assert.equal(h264Opus.canCopyAudioDirectly, false);
  assert.equal(h264Opus.requiresPostFinalizeAudioTranscode, true);
  assert.equal(h264Opus.requiresPostFinalizeVideoTranscode, false);

  for (const codec of ['vp8', 'vp9'] as const) {
    const plan = resolveRecordingCopyPlan({
      videoCodec: codec,
      audioCodec: 'opus',
      preferredFinalContainer: 'mp4',
      preferStreamCopy: true,
    });
    assert.equal(plan.tempContainer, 'mkv');
    assert.equal(plan.finalContainer, 'webm');
    assert.notEqual(plan.finalContainer, 'mp4', `${codec}/opus must not be naively copied to MP4`);
    assert.equal(plan.requiresPostFinalizeVideoTranscode, false);
  }
});

test('computeCenteredPortraitCropRect produces even-pixel centered 9:16 crop from 16:9', () => {
  const rect = computeCenteredPortraitCropRect({
    sourceWidth: 1920,
    sourceHeight: 1080,
    targetWidth: 720,
    targetHeight: 1280,
  });

  assert.equal(rect.width % 2, 0);
  assert.equal(rect.height % 2, 0);
  assert.equal(rect.x % 2, 0);
  assert.equal(rect.y, 0);
  assert.equal(rect.height, 1080);
  assert.equal(rect.x, Math.floor((1920 - rect.width) / 4) * 2);
  const ratioDiff = Math.abs(rect.width / rect.height - 9 / 16);
  assert.ok(ratioDiff < 0.005, `Expected ~9:16 aspect ratio, diff=${ratioDiff}`);
});

test('buildDualOutputPipelinePlan builds single-input dual-output FFmpeg args and validates inputs', () => {
  const config = resolveDualFormatV2Config({});
  const plan = buildDualOutputPipelinePlan({
    ingestInfo: {
      container: 'webm',
      videoCodec: 'h264',
      audioCodec: 'opus',
      width: 1280,
      height: 720,
      frameRate: 30,
      rotationDegrees: 0,
    },
    enableRecording: true,
    recordingTempFilePath: '/tmp/test-session.source_16x9.mkv',
    recordingProfile: config.recordingProfile,
    enableYouTubeLive: true,
    youtubeRtmpsIngestUrl: 'rtmps://a.rtmps.youtube.com/live2/test-secret-key',
    portraitProfile: config.portraitProfile,
  });

  assert.equal(plan.hasOutputARecording, true);
  assert.equal(plan.hasOutputBYouTube, true);
  assert.equal(plan.portraitTargetResolution, '720x1280');

  const inputOccurrences = plan.ffmpegArgs.filter((arg) => arg === 'pipe:0').length;
  assert.equal(inputOccurrences, 1, 'Pipeline must read from a single pipe:0 input');
  assert.ok(plan.ffmpegArgs.includes('/tmp/test-session.source_16x9.mkv'));
  assert.ok(plan.ffmpegArgs.includes('matroska'));
  assert.ok(plan.ffmpegArgs.includes('libx264'));
  assert.ok(plan.ffmpegArgs.includes('aac'));
  assert.ok(plan.ffmpegArgs.includes('flv'));
  assert.ok(
    plan.ffmpegArgs.some((arg) => {
      const cropIdx = arg.indexOf('crop=');
      const scaleIdx = arg.indexOf('scale=720:1280');
      return cropIdx !== -1 && scaleIdx !== -1 && cropIdx < scaleIdx && arg.includes('setsar=1');
    }),
    'Portrait filter must crop before scaling to 720:1280 and set SAR 1:1'
  );

  // Rejects non-YouTube RTMP URL
  assert.throws(() =>
    buildDualOutputPipelinePlan({
      ingestInfo: {
        container: 'webm',
        videoCodec: 'h264',
        audioCodec: 'aac',
        width: 1280,
        height: 720,
        frameRate: 30,
        rotationDegrees: 0,
      },
      enableRecording: false,
      recordingTempFilePath: null,
      recordingProfile: config.recordingProfile,
      enableYouTubeLive: true,
      youtubeRtmpsIngestUrl: 'rtmps://evil.example.com/live2/key',
      portraitProfile: config.portraitProfile,
    })
  );

  // Rejects both outputs disabled
  assert.throws(() =>
    buildDualOutputPipelinePlan({
      ingestInfo: {
        container: 'webm',
        videoCodec: 'h264',
        audioCodec: 'aac',
        width: 1280,
        height: 720,
        frameRate: 30,
        rotationDegrees: 0,
      },
      enableRecording: false,
      recordingTempFilePath: null,
      recordingProfile: config.recordingProfile,
      enableYouTubeLive: false,
      youtubeRtmpsIngestUrl: null,
      portraitProfile: config.portraitProfile,
    })
  );
});

test('evaluateBackpressure applies hysteresis without dropping mid-stream binary chunks', () => {
  const {highWaterBytes, lowWaterBytes, criticalBytes} = DEFAULT_SERVER_BACKPRESSURE_THRESHOLDS;

  // Header chunk is always preserved even at critical level
  const headerAtCritical = evaluateBackpressure({
    bufferedBytes: criticalBytes + 100,
    currentlyThrottled: true,
    isContainerHeaderChunk: true,
  });
  assert.equal(headerAtCritical.acceptChunk, true);
  assert.equal(headerAtCritical.action, 'pause_client');
  assert.equal(headerAtCritical.level, 'critical');

  // Header chunk under normal backlog writes immediately
  const headerOk = evaluateBackpressure({
    bufferedBytes: 0,
    currentlyThrottled: false,
    isContainerHeaderChunk: true,
  });
  assert.equal(headerOk.acceptChunk, true);
  assert.equal(headerOk.action, 'write');
  assert.equal(headerOk.level, 'ok');

  // Above highWater: accept in-order chunk and pause client (never drop binary slice)
  const aboveHigh = evaluateBackpressure({
    bufferedBytes: highWaterBytes + 1,
    currentlyThrottled: false,
    isContainerHeaderChunk: false,
  });
  assert.equal(aboveHigh.acceptChunk, true);
  assert.equal(aboveHigh.action, 'pause_client');
  assert.equal(aboveHigh.nextThrottled, true);
  assert.equal(aboveHigh.level, 'throttled');

  // Remains paused in hysteresis band between lowWater and highWater
  const betweenMarks = evaluateBackpressure({
    bufferedBytes: lowWaterBytes + 1024,
    currentlyThrottled: true,
    isContainerHeaderChunk: false,
  });
  assert.equal(betweenMarks.acceptChunk, true);
  assert.equal(betweenMarks.action, 'pause_client');
  assert.equal(betweenMarks.nextThrottled, true);

  // Critical backlog aborts cleanly instead of corrupting the container stream
  const atCritical = evaluateBackpressure({
    bufferedBytes: criticalBytes,
    currentlyThrottled: true,
    isContainerHeaderChunk: false,
  });
  assert.equal(atCritical.acceptChunk, false);
  assert.equal(atCritical.action, 'abort_session');
  assert.equal(atCritical.level, 'critical');

  // Releases throttle once at or below lowWater
  const recovered = evaluateBackpressure({
    bufferedBytes: lowWaterBytes,
    currentlyThrottled: true,
    isContainerHeaderChunk: false,
  });
  assert.equal(recovered.acceptChunk, true);
  assert.equal(recovered.action, 'write');
  assert.equal(recovered.nextThrottled, false);
  assert.equal(recovered.level, 'ok');
});

test('canTransitionSessionState enforces deterministic lifecycle transitions', () => {
  assert.equal(canTransitionSessionState('idle', 'initializing'), true);
  assert.equal(canTransitionSessionState('initializing', 'awaiting_ingest'), true);
  assert.equal(canTransitionSessionState('awaiting_ingest', 'streaming'), true);
  assert.equal(canTransitionSessionState('streaming', 'stopping'), true);
  assert.equal(canTransitionSessionState('stopping', 'finalizing_recording'), true);
  assert.equal(canTransitionSessionState('finalizing_recording', 'uploading_recording'), true);
  assert.equal(canTransitionSessionState('uploading_recording', 'completed'), true);

  assert.equal(canTransitionSessionState('idle', 'streaming'), false);
  assert.equal(canTransitionSessionState('completed', 'streaming'), false);
  assert.equal(canTransitionSessionState('failed', 'initializing'), false);
});

test('scrubDualFormatSecrets redacts YouTube RTMP keys, query tokens, env secrets, and Bearer tokens', () => {
  const sample =
    'FFmpeg failed pushing to rtmps://a.rtmps.youtube.com/live2/abcd-1234-secret and rtmp://relay.example.com/app/other-key?ticket=tok999&X-Amz-Signature=deadbeef with Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig stream_key=my_hidden_key R2_SECRET_ACCESS_KEY=super_r2_secret';
  const scrubbed = scrubDualFormatSecrets(sample);

  assert.ok(!scrubbed.includes('abcd-1234-secret'));
  assert.ok(!scrubbed.includes('other-key'));
  assert.ok(!scrubbed.includes('tok999'));
  assert.ok(!scrubbed.includes('deadbeef'));
  assert.ok(!scrubbed.includes('eyJhbGciOiJIUzI1NiJ9.payload.sig'));
  assert.ok(!scrubbed.includes('my_hidden_key'));
  assert.ok(!scrubbed.includes('super_r2_secret'));
  assert.ok(scrubbed.includes('[REDACTED_KEY]'));
  assert.ok(scrubbed.includes('[REDACTED]'));
  assert.ok(scrubbed.includes('[REDACTED_SECRET]'));
  assert.ok(scrubbed.includes('[REDACTED_TOKEN]'));
});

test('Step 0 hardening: fps sync selection, RTMP URL validation, config caps, and temp path confinement', () => {
  assert.equal(parseFfmpegMajorVersion('ffmpeg version 4.4.2-0ubuntu0.22.04.1'), 4);
  assert.equal(parseFfmpegMajorVersion('ffmpeg version n6.1.1 Copyright'), 6);
  assert.equal(parseFfmpegMajorVersion('unknown'), null);

  assert.deepEqual(resolveFpsSyncArgs(4), ['-vsync', 'cfr']);
  assert.deepEqual(resolveFpsSyncArgs(5), ['-fps_mode', 'cfr']);
  assert.deepEqual(resolveFpsSyncArgs(6), ['-fps_mode', 'cfr']);
  assert.deepEqual(resolveFpsSyncArgs(undefined), ['-fps_mode', 'cfr']);

  assert.equal(
    isValidYouTubeRtmpTargetUrl('rtmps://a.rtmps.youtube.com/live2/valid-key'),
    true
  );
  assert.equal(
    isValidYouTubeRtmpTargetUrl('rtmps://a.rtmps.youtube.com/live2/bad|key'),
    false
  );
  assert.equal(
    isValidYouTubeRtmpTargetUrl('rtmps://a.rtmps.youtube.com/live2/[bad]'),
    false
  );
  assert.equal(
    isValidYouTubeRtmpTargetUrl('rtmps://a.rtmps.youtube.com/live2/bad key'),
    false
  );
  assert.equal(
    isValidYouTubeRtmpTargetUrl('rtmps://user:pass@a.rtmps.youtube.com/live2/key'),
    false
  );
  assert.equal(isValidYouTubeRtmpTargetUrl('rtmps://a.rtmps.youtube.com/'), false);
  assert.equal(isValidYouTubeRtmpTargetUrl('rtmps://evil.example.com/live2/key'), false);

  const clamped = resolveDualFormatV2Config({
    [DUAL_FORMAT_V2_ENV_KEYS.MAX_WS_CHUNK_BYTES]: String(999 * 1024 * 1024),
    [DUAL_FORMAT_V2_ENV_KEYS.FFMPEG_STDIN_HIGH_WATER_BYTES]: String(999 * 1024 * 1024),
    [DUAL_FORMAT_V2_ENV_KEYS.FFMPEG_STDIN_CRITICAL_BYTES]: String(999 * 1024 * 1024),
    [DUAL_FORMAT_V2_ENV_KEYS.MAX_RECORDING_BYTES]: String(999 * 1024 * 1024 * 1024),
    [DUAL_FORMAT_V2_ENV_KEYS.MAX_DURATION_SECONDS]: '999999',
    [DUAL_FORMAT_V2_ENV_KEYS.PORTRAIT_BITRATE_KBPS]: '99999',
    [DUAL_FORMAT_V2_ENV_KEYS.SIGNED_DOWNLOAD_TTL_SECONDS]: '999999',
  });
  assert.equal(clamped.maxWsChunkBytes, DUAL_FORMAT_V2_HARD_LIMITS.MAX_WS_CHUNK_BYTES);
  assert.equal(
    clamped.ffmpegStdinHighWaterBytes,
    DUAL_FORMAT_V2_HARD_LIMITS.MAX_STDIN_HIGH_WATER_BYTES
  );
  assert.equal(
    clamped.ffmpegStdinCriticalBytes,
    DUAL_FORMAT_V2_HARD_LIMITS.MAX_STDIN_CRITICAL_BYTES
  );
  assert.equal(
    clamped.recordingProfile.maxTempFileBytes,
    DUAL_FORMAT_V2_HARD_LIMITS.MAX_RECORDING_BYTES
  );
  assert.equal(
    clamped.recordingProfile.maxDurationSeconds,
    DUAL_FORMAT_V2_HARD_LIMITS.MAX_DURATION_SECONDS
  );
  assert.equal(
    clamped.portraitProfile.videoBitrateKbps,
    DUAL_FORMAT_V2_HARD_LIMITS.MAX_PORTRAIT_BITRATE_KBPS
  );
  assert.equal(clamped.signedDownloadUrlTtlSeconds, 3600);

  const badPrefix = validateDualFormatV2Config({
    ...clamped,
    r2RecordingsPrefix: 'scheduled/',
  });
  assert.equal(badPrefix.valid, false);

  const traversalPrefix = validateDualFormatV2Config({
    ...clamped,
    r2RecordingsPrefix: 'live-recordings/../bad/',
  });
  assert.equal(traversalPrefix.valid, false);

  const badControlDir = validateDualFormatV2Config({
    ...clamped,
    recordingProfile: {
      ...clamped.recordingProfile,
      tempDirectory: '/tmp/bad\x00dir',
    },
  });
  assert.equal(badControlDir.valid, false);

  const safePath = buildTempRecordingFilePath(
    clamped.recordingProfile,
    '../../etc/passwd'
  );
  const resolvedBase = path.resolve(clamped.recordingProfile.tempDirectory);
  assert.ok(safePath.startsWith(`${resolvedBase}${path.sep}`));
});

test('frontend Dual Format 2.0 contracts contain zero secret references and Capacitor config stays intact', () => {
  for (const file of EXPECTED_FRONTEND_FILES) {
    const content = fs.readFileSync(path.join(ROOT, 'src/services/dualFormatV2', file), 'utf8');
    assert.ok(!/R2_SECRET_ACCESS_KEY|R2_ACCESS_KEY_ID|AWS_SECRET|rtmps:\/\/|rtmp:\/\//i.test(content),
      `Potential secret reference found in frontend file ${file}`);
  }

  const capConfigPath = path.join(ROOT, 'android/app/src/main/assets/capacitor.config.json');
  assert.equal(fs.existsSync(capConfigPath), true, 'capacitor.config.json must remain intact');
});
