#!/usr/bin/env node
/**
 * JEENEX LIVE – Dual Format 2.0 Multi-Resolution 9:16 Center-Crop Compatibility Test
 *
 * Isolated test/benchmark utility (zero production imports, zero external dependencies).
 * Tests the proposed crop-before-scale FFmpeg filter across 4:3, 16:9, 21:9, and 9:16
 * synthetic inputs with visible center (green square) and edge (red border) markers,
 * verifying codec, FPS, SAR, DAR, exact 720x1280 dims, center framing, distortion,
 * black-bar absence, audio-enabled, and no-audio (anullsrc) paths.
 *
 * Usage:
 *   node backend/scripts/dualFormatV2Benchmark/multiResolutionCropTest.mjs
 *   node backend/scripts/dualFormatV2Benchmark/multiResolutionCropTest.mjs --json
 */

import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

const TARGET_W = 720;
const TARGET_H = 1280;
const CROP_BEFORE_SCALE_FILTER =
  `crop='trunc(min(iw,ih*9/16)/2)*2':'trunc(min(ih,iw*16/9)/2)*2':'(iw-ow)/2':'(ih-oh)/2',scale=${TARGET_W}:${TARGET_H},setsar=1`;

const INPUT_PROFILES = [
  {label: '640x480 (4:3)', width: 640, height: 480, expectsHorizontalCrop: true},
  {label: '1280x720 (16:9)', width: 1280, height: 720, expectsHorizontalCrop: true},
  {label: '1920x1080 (16:9)', width: 1920, height: 1080, expectsHorizontalCrop: true},
  {label: '2560x1080 (21:9)', width: 2560, height: 1080, expectsHorizontalCrop: true},
  {label: '720x1280 (9:16)', width: 720, height: 1280, expectsHorizontalCrop: false},
];

function computeExpectedCrop(iw, ih) {
  const cw = Math.trunc(Math.min(iw, (ih * 9) / 16) / 2) * 2;
  const ch = Math.trunc(Math.min(ih, (iw * 16) / 9) / 2) * 2;
  return {
    width: cw,
    height: ch,
    x: Math.floor((iw - cw) / 2),
    y: Math.floor((ih - ch) / 2),
  };
}

async function detectFfmpegVersionMajor() {
  const {stdout} = await execFileAsync('ffmpeg', ['-hide_banner', '-version'], {timeout: 5000});
  const firstLine = stdout.split('\n')[0]?.trim() ?? '';
  const m = /ffmpeg version n?(\d+)\./i.exec(firstLine);
  return {
    raw: firstLine,
    major: m?.[1] ? Number.parseInt(m[1], 10) : null,
  };
}

async function probeMedia(filePath) {
  const {stdout} = await execFileAsync(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    {timeout: 10_000}
  );
  const json = JSON.parse(stdout);
  const v = json.streams?.find((s) => s.codec_type === 'video');
  const a = json.streams?.find((s) => s.codec_type === 'audio');
  const parseFps = (raw) => {
    if (!raw || typeof raw !== 'string') return null;
    const [n, d] = raw.split('/').map((x) => Number.parseFloat(x));
    return d && d > 0 && Number.isFinite(n) ? Number((n / d).toFixed(2)) : null;
  };
  return {
    formatName: json.format?.format_name ?? '',
    sizeBytes: Number.parseInt(json.format?.size ?? '0', 10) || 0,
    video: v
      ? {
          codec: v.codec_name ?? '',
          width: v.width ?? 0,
          height: v.height ?? 0,
          fps: parseFps(v.avg_frame_rate ?? v.r_frame_rate),
          sar: v.sample_aspect_ratio ?? null,
          dar: v.display_aspect_ratio ?? null,
          pixFmt: v.pix_fmt ?? null,
        }
      : null,
    audio: a
      ? {
          codec: a.codec_name ?? '',
          sampleRate: Number.parseInt(a.sample_rate ?? '0', 10) || 0,
          channels: a.channels ?? 0,
        }
      : null,
  };
}

function sampleRgb(buf, width, x, y) {
  const idx = (y * width + x) * 3;
  return {r: buf[idx] ?? 0, g: buf[idx + 1] ?? 0, b: buf[idx + 2] ?? 0};
}

function isGreenPixel(p) {
  return p.g > 150 && p.r < 110 && p.b < 110;
}

function isRedPixel(p) {
  return p.r > 150 && p.g < 110 && p.b < 110;
}

function isBlackBarPixel(p) {
  return p.r < 15 && p.g < 15 && p.b < 15;
}

async function inspectOutputFrame(filePath, expectsHorizontalCrop) {
  // Extract exact 720x1280 RGB24 frame from midpoint to verify markers, crop, distortion, and no black bars.
  const {stdout} = await execFileAsync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      filePath,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    {encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, timeout: 10_000}
  );

  const expectedLen = TARGET_W * TARGET_H * 3;
  if (stdout.byteLength < expectedLen) {
    return {
      ok: false,
      reason: `Incomplete frame buffer (${stdout.byteLength} < ${expectedLen})`,
    };
  }

  const center = sampleRgb(stdout, TARGET_W, 360, 640);
  const topBorder = sampleRgb(stdout, TARGET_W, 360, 6);
  const bottomBorder = sampleRgb(stdout, TARGET_W, 360, TARGET_H - 7);
  const leftBorder = sampleRgb(stdout, TARGET_W, 6, 640);
  const rightBorder = sampleRgb(stdout, TARGET_W, TARGET_W - 7, 640);

  // Measure green center square bounding box to confirm zero stretch/distortion and exact centering.
  let minX = TARGET_W;
  let maxX = -1;
  let minY = TARGET_H;
  let maxY = -1;
  for (let y = 0; y < TARGET_H; y += 2) {
    for (let x = 0; x < TARGET_W; x += 2) {
      if (isGreenPixel(sampleRgb(stdout, TARGET_W, x, y))) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const markerW = maxX >= minX ? maxX - minX + 2 : 0;
  const markerH = maxY >= minY ? maxY - minY + 2 : 0;
  const centerX = markerW > 0 ? (minX + maxX) / 2 : -1;
  const centerY = markerH > 0 ? (minY + maxY) / 2 : -1;
  const markerAspectRatio = markerH > 0 ? Number((markerW / markerH).toFixed(3)) : 0;

  const hasBlackBars =
    isBlackBarPixel(topBorder) ||
    isBlackBarPixel(bottomBorder) ||
    isBlackBarPixel(leftBorder) ||
    isBlackBarPixel(rightBorder);

  const centerIsGreen = isGreenPixel(center);
  const topBottomRed = isRedPixel(topBorder) && isRedPixel(bottomBorder);
  const leftRightRed = isRedPixel(leftBorder) && isRedPixel(rightBorder);
  const edgeCropCorrect = expectsHorizontalCrop ? topBottomRed && !leftRightRed : topBottomRed && leftRightRed;
  const centeredOk = Math.abs(centerX - 360) <= 6 && Math.abs(centerY - 640) <= 6;
  const distortionOk = markerW > 20 && markerH > 20 && Math.abs(markerAspectRatio - 1.0) <= 0.08;

  return {
    ok: !hasBlackBars && centerIsGreen && edgeCropCorrect && centeredOk && distortionOk,
    hasBlackBars,
    centerIsGreen,
    topBottomRed,
    leftRightRed,
    edgeCropCorrect,
    centeredOk,
    distortionOk,
    markerWidthPx: markerW,
    markerHeightPx: markerH,
    markerAspectRatio,
    markerCenter: {x: Number(centerX.toFixed(1)), y: Number(centerY.toFixed(1))},
  };
}

async function runCase(params) {
  const {tmpDir, profile, fps, withAudio, versionMajor} = params;
  const fpsFlag = versionMajor !== null && versionMajor >= 5 ? '-fps_mode' : '-vsync';
  const duration = 0.6;
  const tag = `${profile.width}x${profile.height}_${fps}fps_${withAudio ? 'audio' : 'noaudio'}`;
  const srcPath = path.join(tmpDir, `src_${tag}.mkv`);
  const outPath = path.join(tmpDir, `out_${tag}.flv`);

  // Draw distinct blue background (#1E40AF), red edge bars on all 4 sides, and a square green center marker.
  const markerSize = Math.max(40, Math.round(Math.min(profile.width, profile.height) * 0.16 / 2) * 2);
  const border = Math.max(12, Math.round(Math.min(profile.width, profile.height) * 0.03 / 2) * 2);
  const drawFilter = [
    `drawbox=x=0:y=0:w=iw:h=${border}:color=red@1:t=fill`,
    `drawbox=x=0:y=ih-${border}:w=iw:h=${border}:color=red@1:t=fill`,
    `drawbox=x=0:y=0:w=${border}:h=ih:color=red@1:t=fill`,
    `drawbox=x=iw-${border}:y=0:w=${border}:h=ih:color=red@1:t=fill`,
    `drawbox=x=(iw-${markerSize})/2:y=(ih-${markerSize})/2:w=${markerSize}:h=${markerSize}:color=lime@1:t=fill`,
  ].join(',');

  // 1. Generate synthetic source video (with or without audio track)
  const srcArgs = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=0x1e40af:s=${profile.width}x${profile.height}:r=${fps}:d=${duration}`,
    ...(withAudio
      ? ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${duration}`]
      : []),
    '-vf',
    drawFilter,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    String(fps),
    ...(withAudio ? ['-c:a', 'aac', '-b:a', '96k', '-ac', '2'] : ['-an']),
    '-f',
    'matroska',
    srcPath,
  ];
  await execFileAsync('ffmpeg', srcArgs, {timeout: 30_000});

  // 2. Apply exact proposed crop-before-scale pipeline (with anullsrc fallback for no-audio inputs)
  const gop = fps * 2;
  const startMs = Date.now();
  const encArgs = [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-y',
    '-i',
    srcPath,
    ...(!withAudio
      ? ['-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100']
      : []),
    '-map',
    '0:v:0',
    '-map',
    withAudio ? '0:a:0' : '1:a:0',
    ...(!withAudio ? ['-shortest'] : []),
    '-vf',
    CROP_BEFORE_SCALE_FILTER,
    '-c:v',
    'libx264',
    '-preset',
    'superfast',
    '-tune',
    'zerolatency',
    '-pix_fmt',
    'yuv420p',
    '-bf',
    '0',
    fpsFlag,
    'cfr',
    '-r',
    String(fps),
    '-g',
    String(gop),
    '-keyint_min',
    String(gop),
    '-sc_threshold',
    '0',
    '-b:v',
    '2500k',
    '-maxrate',
    '2500k',
    '-bufsize',
    '5000k',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ar',
    '44100',
    '-ac',
    '2',
    '-f',
    'flv',
    outPath,
  ];
  const {stderr} = await execFileAsync('ffmpeg', encArgs, {timeout: 30_000});
  const elapsedMs = Date.now() - startMs;

  const probe = await probeMedia(outPath);
  const frameCheck = await inspectOutputFrame(outPath, profile.expectsHorizontalCrop);
  const warnings = stderr
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const probeOk = Boolean(
    probe.video &&
      probe.video.codec === 'h264' &&
      probe.video.width === TARGET_W &&
      probe.video.height === TARGET_H &&
      probe.video.fps !== null &&
      Math.abs(probe.video.fps - fps) <= 0.1 &&
      probe.video.sar === '1:1' &&
      probe.video.dar === '9:16' &&
      probe.video.pixFmt === 'yuv420p' &&
      probe.audio &&
      probe.audio.codec === 'aac' &&
      probe.audio.sampleRate === 44100 &&
      probe.audio.channels === 2
  );

  const passed = probeOk && frameCheck.ok;
  return {
    inputLabel: profile.label,
    sourceResolution: `${profile.width}x${profile.height}`,
    expectedCrop: computeExpectedCrop(profile.width, profile.height),
    fps,
    audioMode: withAudio ? 'audio (sine->AAC)' : 'no-audio (anullsrc->AAC)',
    elapsedMs,
    probeOk,
    probe,
    frameCheck,
    warnings,
    status: passed ? 'PASS' : 'FAIL',
  };
}

async function main() {
  const jsonMode = process.argv.includes('--json');
  const versionInfo = await detectFfmpegVersionMajor();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jeenex-v2-multires-'));
  const results = [];

  try {
    for (const profile of INPUT_PROFILES) {
      for (const fps of [24, 30]) {
        results.push(
          await runCase({
            tmpDir,
            profile,
            fps,
            withAudio: true,
            versionMajor: versionInfo.major,
          })
        );
      }
      // Also test no-audio input using silent stereo anullsrc fallback at 24 FPS for every resolution
      results.push(
        await runCase({
          tmpDir,
          profile,
          fps: 24,
          withAudio: false,
          versionMajor: versionInfo.major,
        })
      );
    }

    const passedCount = results.filter((r) => r.status === 'PASS').length;
    const failedCount = results.length - passedCount;
    const report = {
      generatedAt: new Date().toISOString(),
      disclaimer:
        'Synthetic lavfi FFmpeg test run on the LOCAL container ONLY. Does NOT replace real Android camera capture or live Render server verification.',
      ffmpegVersion: versionInfo.raw,
      filterExpression: CROP_BEFORE_SCALE_FILTER,
      totalCases: results.length,
      passedCount,
      failedCount,
      overallStatus: failedCount === 0 ? 'PASS' : 'FAIL',
      results,
    };

    if (jsonMode) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log('=== JEENEX LIVE – Dual Format 2.0 Multi-Resolution 9:16 Crop Test ===');
      console.log(`Generated : ${report.generatedAt}`);
      console.log(`FFmpeg    : ${report.ffmpegVersion}`);
      console.log(`Filter    : ${report.filterExpression}`);
      console.log(`Notice    : ${report.disclaimer}\n`);
      for (const r of results) {
        console.log(
          `[${r.status}] ${r.inputLabel.padEnd(18)} | ${String(r.fps).padEnd(2)}fps | ${r.audioMode.padEnd(24)} | out=${r.probe.video?.width}x${r.probe.video?.height} SAR=${r.probe.video?.sar} DAR=${r.probe.video?.dar} | marker=${r.frameCheck.markerWidthPx}x${r.frameCheck.markerHeightPx} (AR ${r.frameCheck.markerAspectRatio}) | blackBars=${r.frameCheck.hasBlackBars} | edgeOk=${r.frameCheck.edgeCropCorrect} | ${r.elapsedMs}ms`
        );
        if (r.warnings.length > 0) {
          console.log(`       warning: ${r.warnings[0]}`);
        }
      }
      console.log(`\nSUMMARY: ${passedCount}/${results.length} PASSED, ${failedCount} FAILED -> ${report.overallStatus}`);
    }

    if (failedCount > 0) process.exitCode = 1;
  } finally {
    await fs.rm(tmpDir, {recursive: true, force: true}).catch(() => undefined);
  }
}

main().catch((err) => {
  console.error('Multi-resolution crop test failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
