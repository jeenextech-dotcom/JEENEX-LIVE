import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';

import {resolveDualFormatV2Config} from '../../backend/src/services/live/dualFormatV2/config.ts';
import {buildDualOutputPipelinePlan} from '../../backend/src/services/live/dualFormatV2/dualOutputPipeline.ts';
import {computeCenteredPortraitCropRect} from '../../backend/src/services/live/dualFormatV2/orientation.ts';
import {buildPortraitEncodePlan} from '../../backend/src/services/live/dualFormatV2/portraitEncoder.ts';
import {
  V2_MEDIA_FIXTURES,
  adaptFfmpegArgsForLocalVersion,
  createV2TestTempDir,
  detectLocalFfmpeg,
  generateSynthetic16x9Source,
  probeMediaFile,
} from './fixtures.ts';
import {createMockFfmpegProcessManager} from './mocks.ts';

const execFileAsync = promisify(execFile);

test('Dual-output pipeline plan maps single pipe:0 to Output A (.mkv) and Output B (720x1280 FLV)', () => {
  const config = resolveDualFormatV2Config({});
  const fixtures = [
    V2_MEDIA_FIXTURES.H264_AAC_16X9_720P,
    V2_MEDIA_FIXTURES.H264_OPUS_16X9_720P,
    V2_MEDIA_FIXTURES.VP8_OPUS_WEBM_16X9_720P,
    V2_MEDIA_FIXTURES.H264_NO_AUDIO_16X9_720P,
  ];

  for (const fixture of fixtures) {
    const plan = buildDualOutputPipelinePlan({
      ingestInfo: fixture,
      enableRecording: true,
      recordingTempFilePath: '/tmp/v2-plan-test.source_16x9.mkv',
      recordingProfile: config.recordingProfile,
      enableYouTubeLive: true,
      youtubeRtmpsIngestUrl: 'rtmps://a.rtmps.youtube.com/live2/mock-key',
      portraitProfile: config.portraitProfile,
    });

    assert.equal(plan.ffmpegArgs.filter((a) => a === 'pipe:0').length, 1);
    assert.equal(plan.hasOutputARecording, true);
    assert.equal(plan.hasOutputBYouTube, true);
    assert.equal(plan.portraitTargetResolution, '720x1280');
    assert.ok(plan.ffmpegArgs.includes('matroska'));
    assert.ok(plan.ffmpegArgs.includes('flv'));
  }
});

test('Mock FFmpeg graceful stop follows stdin_end -> wait_for_close -> SIGTERM -> SIGKILL escalation', async () => {
  const config = resolveDualFormatV2Config({});
  const plan = buildDualOutputPipelinePlan({
    ingestInfo: V2_MEDIA_FIXTURES.H264_AAC_16X9_720P,
    enableRecording: true,
    recordingTempFilePath: '/tmp/graceful.source_16x9.mkv',
    recordingProfile: config.recordingProfile,
    enableYouTubeLive: true,
    youtubeRtmpsIngestUrl: 'rtmps://a.rtmps.youtube.com/live2/mock-key',
    portraitProfile: config.portraitProfile,
  });

  const cleanMock = createMockFfmpegProcessManager({simulateForceKillRequired: false});
  let exited = false;
  await cleanMock.manager.spawnPipeline({
    sessionId: 'sess_clean',
    binaryPath: 'ffmpeg',
    plan,
    onExit: () => {
      exited = true;
    },
    onStderrWarning: () => undefined,
  });
  const cleanRes = await cleanMock.manager.stopGracefully('sess_clean');
  assert.equal(exited, true);
  assert.equal(cleanRes?.exitCode, 0);
  assert.deepEqual(cleanMock.getInternals('sess_clean')?.stopSequence, [
    'stdin_end',
    'wait_for_close',
  ]);

  const hungMock = createMockFfmpegProcessManager({simulateForceKillRequired: true});
  await hungMock.manager.spawnPipeline({
    sessionId: 'sess_hung',
    binaryPath: 'ffmpeg',
    plan,
    onExit: () => undefined,
    onStderrWarning: () => undefined,
  });
  const hungRes = await hungMock.manager.stopGracefully('sess_hung');
  assert.equal(hungRes?.exitSignal, 'SIGKILL');
  assert.deepEqual(hungMock.getInternals('sess_hung')?.stopSequence, [
    'stdin_end',
    'wait_for_close',
    'SIGTERM',
    'SIGKILL',
  ]);
});

test('Output B (YouTube RTMPS) failure does not stop Output A (16:9 recording) in fault-isolated model', async () => {
  const config = resolveDualFormatV2Config({});
  const plan = buildDualOutputPipelinePlan({
    ingestInfo: V2_MEDIA_FIXTURES.H264_AAC_16X9_720P,
    enableRecording: true,
    recordingTempFilePath: '/tmp/isolated.source_16x9.mkv',
    recordingProfile: config.recordingProfile,
    enableYouTubeLive: true,
    youtubeRtmpsIngestUrl: 'rtmps://a.rtmps.youtube.com/live2/secret-key-xyz',
    portraitProfile: config.portraitProfile,
  });

  const warnings: string[] = [];
  const mock = createMockFfmpegProcessManager({failOutputBOnWriteCount: 2});
  await mock.manager.spawnPipeline({
    sessionId: 'sess_iso',
    binaryPath: 'ffmpeg',
    plan,
    onExit: () => undefined,
    onStderrWarning: (line) => warnings.push(line),
  });

  for (let i = 0; i < 4; i += 1) {
    const wrote = mock.manager.writeChunk('sess_iso', Buffer.alloc(1024, i));
    assert.equal(wrote.ok, true);
  }

  const internals = mock.getInternals('sess_iso')!;
  assert.equal(internals.outputBAlive, false, 'Output B should reflect failure');
  assert.equal(internals.outputARecordingBytes, 4096, 'Output A must keep receiving all chunks');
  assert.equal(warnings.length, 1);
  assert.ok(!warnings[0]!.includes('secret-key-xyz'), 'Stderr warning must scrub RTMP key');
});

test('Portrait crop geometry produces distortion-free centered 9:16 crop across 16:9 resolutions', () => {
  for (const [w, h] of [
    [1280, 720],
    [1920, 1080],
    [854, 480],
  ] as const) {
    const rect = computeCenteredPortraitCropRect({
      sourceWidth: w,
      sourceHeight: h,
      targetWidth: 720,
      targetHeight: 1280,
    });
    assert.equal(rect.width % 2, 0);
    assert.equal(rect.height % 2, 0);
    assert.equal(rect.x % 2, 0);
    assert.equal(rect.y, 0);
    assert.equal(rect.height, h);
    const ratioError = Math.abs(rect.width / rect.height - 9 / 16);
    assert.ok(ratioError < 0.01, `Aspect ratio drift too large for ${w}x${h}: ${ratioError}`);
  }
});

test('Real FFmpeg dual-output: 16:9 H.264+AAC -> 16:9 copy MKV + genuine 720x1280 portrait FLV', async (t) => {
  const caps = await detectLocalFfmpeg();
  if (!caps.available || !caps.hasLibx264 || !caps.hasAac) {
    t.skip('Local FFmpeg with libx264 and aac is required');
    return;
  }

  const tmp = await createV2TestTempDir('jeenex-v2-h264-aac-');
  try {
    const source = await generateSynthetic16x9Source({dir: tmp.dir, kind: 'h264_aac'});
    const outRecording = path.join(tmp.dir, 'out_16x9.mkv');
    const outPortrait = path.join(tmp.dir, 'out_9x16.flv');
    const config = resolveDualFormatV2Config({});
    const encodePlan = buildPortraitEncodePlan(config.portraitProfile);
    const videoArgs = adaptFfmpegArgsForLocalVersion(encodePlan.videoOutputArgs, caps);

    await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        source,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-c:v',
        'copy',
        '-c:a',
        'copy',
        '-f',
        'matroska',
        outRecording,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-vf',
        encodePlan.filterExpression,
        ...videoArgs,
        ...encodePlan.audioOutputArgs,
        '-f',
        'flv',
        outPortrait,
      ],
      {timeout: 30_000}
    );

    const recInfo = await probeMediaFile(outRecording);
    assert.equal(recInfo.video?.codecName, 'h264');
    assert.equal(recInfo.video?.width, 640);
    assert.equal(recInfo.video?.height, 360);
    assert.equal(recInfo.audio?.codecName, 'aac');

    const portInfo = await probeMediaFile(outPortrait);
    assert.equal(portInfo.video?.codecName, 'h264');
    assert.equal(portInfo.video?.width, 720);
    assert.equal(portInfo.video?.height, 1280);
    assert.equal(portInfo.video?.pixFmt, 'yuv420p');
    assert.ok(
      portInfo.video?.sampleAspectRatio === '1:1' || portInfo.video?.sampleAspectRatio === null
    );
    assert.equal(portInfo.audio?.codecName, 'aac');
    assert.equal(portInfo.audio?.sampleRate, 44100);
    assert.ok(portInfo.durationSeconds > 0.5);
  } finally {
    await tmp.cleanup();
  }
});

test('Real FFmpeg dual-output: 16:9 H.264+Opus -> MKV copy + 720x1280 AAC FLV', async (t) => {
  const caps = await detectLocalFfmpeg();
  if (!caps.available || !caps.hasLibx264 || !caps.hasLibopus || !caps.hasAac) {
    t.skip('Local FFmpeg with libx264, libopus, and aac is required');
    return;
  }

  const tmp = await createV2TestTempDir('jeenex-v2-h264-opus-');
  try {
    const source = await generateSynthetic16x9Source({dir: tmp.dir, kind: 'h264_opus'});
    const outRecording = path.join(tmp.dir, 'out_16x9.mkv');
    const outPortrait = path.join(tmp.dir, 'out_9x16.flv');
    const encodePlan = buildPortraitEncodePlan(resolveDualFormatV2Config({}).portraitProfile);
    const videoArgs = adaptFfmpegArgsForLocalVersion(encodePlan.videoOutputArgs, caps);

    await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        source,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-c:v',
        'copy',
        '-c:a',
        'copy',
        '-f',
        'matroska',
        outRecording,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-vf',
        encodePlan.filterExpression,
        ...videoArgs,
        ...encodePlan.audioOutputArgs,
        '-f',
        'flv',
        outPortrait,
      ],
      {timeout: 30_000}
    );

    const recInfo = await probeMediaFile(outRecording);
    assert.equal(recInfo.video?.codecName, 'h264');
    assert.equal(recInfo.audio?.codecName, 'opus');

    const portInfo = await probeMediaFile(outPortrait);
    assert.equal(portInfo.video?.width, 720);
    assert.equal(portInfo.video?.height, 1280);
    assert.equal(portInfo.audio?.codecName, 'aac');
  } finally {
    await tmp.cleanup();
  }
});

test('Real FFmpeg dual-output: VP8+Opus WebM -> lossless MKV copy + 720x1280 H.264/AAC FLV', async (t) => {
  const caps = await detectLocalFfmpeg();
  if (!caps.available || !caps.hasLibvpx || !caps.hasLibopus || !caps.hasLibx264 || !caps.hasAac) {
    t.skip('Local FFmpeg with libvpx, libopus, libx264, and aac is required');
    return;
  }

  const tmp = await createV2TestTempDir('jeenex-v2-vp8-opus-');
  try {
    const source = await generateSynthetic16x9Source({dir: tmp.dir, kind: 'vp8_opus'});
    const outRecording = path.join(tmp.dir, 'out_16x9.mkv');
    const outPortrait = path.join(tmp.dir, 'out_9x16.flv');
    const encodePlan = buildPortraitEncodePlan(resolveDualFormatV2Config({}).portraitProfile);
    const videoArgs = adaptFfmpegArgsForLocalVersion(encodePlan.videoOutputArgs, caps);

    await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        source,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-c:v',
        'copy',
        '-c:a',
        'copy',
        '-f',
        'matroska',
        outRecording,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-vf',
        encodePlan.filterExpression,
        ...videoArgs,
        ...encodePlan.audioOutputArgs,
        '-f',
        'flv',
        outPortrait,
      ],
      {timeout: 30_000}
    );

    const recInfo = await probeMediaFile(outRecording);
    assert.equal(recInfo.video?.codecName, 'vp8');
    assert.equal(recInfo.audio?.codecName, 'opus');
    assert.equal(recInfo.video?.width, 640);
    assert.equal(recInfo.video?.height, 360);

    const portInfo = await probeMediaFile(outPortrait);
    assert.equal(portInfo.video?.codecName, 'h264');
    assert.equal(portInfo.video?.width, 720);
    assert.equal(portInfo.video?.height, 1280);
    assert.equal(portInfo.audio?.codecName, 'aac');
  } finally {
    await tmp.cleanup();
  }
});

test('Real FFmpeg no-audio input produces valid 720x1280 FLV when paired with silent anullsrc audio', async (t) => {
  const caps = await detectLocalFfmpeg();
  if (!caps.available || !caps.hasLibx264 || !caps.hasAac) {
    t.skip('Local FFmpeg with libx264 and aac is required');
    return;
  }

  const tmp = await createV2TestTempDir('jeenex-v2-no-audio-');
  try {
    const source = await generateSynthetic16x9Source({dir: tmp.dir, kind: 'h264_no_audio'});
    const outRecording = path.join(tmp.dir, 'out_no_audio.mkv');
    const outPortrait = path.join(tmp.dir, 'out_with_silence.flv');
    const encodePlan = buildPortraitEncodePlan(resolveDualFormatV2Config({}).portraitProfile);
    const videoArgs = adaptFfmpegArgsForLocalVersion(encodePlan.videoOutputArgs, caps);

    await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        source,
        '-f',
        'lavfi',
        '-i',
        'anullsrc=channel_layout=stereo:sample_rate=44100',
        '-map',
        '0:v:0',
        '-c:v',
        'copy',
        '-f',
        'matroska',
        outRecording,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-shortest',
        '-vf',
        encodePlan.filterExpression,
        ...videoArgs,
        ...encodePlan.audioOutputArgs,
        '-f',
        'flv',
        outPortrait,
      ],
      {timeout: 30_000}
    );

    const recStat = await fs.stat(outRecording);
    assert.ok(recStat.size > 0);
    const portInfo = await probeMediaFile(outPortrait);
    assert.equal(portInfo.video?.width, 720);
    assert.equal(portInfo.video?.height, 1280);
    assert.equal(portInfo.audio?.codecName, 'aac');
    assert.equal(portInfo.audio?.channels, 2);
  } finally {
    await tmp.cleanup();
  }
});
