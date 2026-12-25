#!/usr/bin/env node
/**
 * JEENEX LIVE – Dual Format 2.0 Synthetic Single-Input / Dual-Output FFmpeg Benchmark
 *
 * Isolated benchmark script (zero production imports, zero external dependencies).
 * Uses lavfi synthetic 16:9 video/audio input ONLY — NEVER uses a real YouTube stream
 * key or publishes a live broadcast.
 *
 * Safety guardrails:
 *   - Conservative defaults: 1 session, 10s duration, 1280x720 @ 24fps.
 *   - Hard caps: max 3 concurrent sessions, max 120s duration.
 *   - Aborts safely if CPU, RAM, or free temp disk crosses safety thresholds.
 *   - Deletes all temporary .mkv/.flv benchmark artifacts automatically on exit.
 *
 * Usage:
 *   node backend/scripts/dualFormatV2Benchmark/dualFormatBenchmark.mjs
 *   node backend/scripts/dualFormatV2Benchmark/dualFormatBenchmark.mjs --sessions 2 --duration 15
 *   node backend/scripts/dualFormatV2Benchmark/dualFormatBenchmark.mjs --sessions 1 --preset superfast --filter-mode crop_then_scale --json
 */

import {execFile, spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

function parseArgs(argv) {
  const getVal = (flag, fallback) => {
    const idx = argv.indexOf(flag);
    if (idx === -1 || idx + 1 >= argv.length) return fallback;
    return argv[idx + 1];
  };
  const clampInt = (raw, fallback, min, max) => {
    const n = Number.parseInt(String(raw), 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(Math.max(n, min), max);
  };

  const presetRaw = getVal('--preset', 'superfast');
  const preset =
    presetRaw === 'ultrafast' || presetRaw === 'superfast' || presetRaw === 'veryfast'
      ? presetRaw
      : 'superfast';

  const filterRaw = getVal('--filter-mode', 'crop_then_scale');
  const filterMode = filterRaw === 'scale_then_crop' ? 'scale_then_crop' : 'crop_then_scale';

  return {
    sessions: clampInt(getVal('--sessions', '1'), 1, 1, 3),
    durationSeconds: clampInt(getVal('--duration', '10'), 10, 3, 120),
    width: clampInt(getVal('--width', '1280'), 1280, 640, 1920),
    height: clampInt(getVal('--height', '720'), 720, 360, 1080),
    fps: clampInt(getVal('--fps', '24'), 24, 15, 30),
    bitrateKbps: clampInt(getVal('--bitrate-kbps', '2500'), 2500, 800, 6000),
    preset,
    filterMode,
    realtime: argv.includes('--realtime'),
    maxCpuPercent: clampInt(getVal('--max-cpu-percent', '92'), 92, 50, 100),
    maxRamPercent: clampInt(getVal('--max-ram-percent', '85'), 85, 40, 98),
    minFreeDiskMb: clampInt(getVal('--min-free-disk-mb', '512'), 512, 64, 102400),
    json: argv.includes('--json'),
    outPath: getVal('--out', null),
  };
}

function buildPortraitFilter(filterMode, targetW = 720, targetH = 1280) {
  if (filterMode === 'scale_then_crop') {
    return `scale=w=${targetW}:h=${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH},setsar=1`;
  }
  return `crop='trunc(min(iw,ih*9/16)/2)*2':'trunc(min(ih,iw*16/9)/2)*2':'(iw-ow)/2':'(ih-oh)/2',scale=${targetW}:${targetH},setsar=1`;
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

async function getFreeDiskBytes(dir) {
  if (typeof fs.statfs === 'function') {
    const s = await fs.statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  }
  const {stdout} = await execFileAsync('df', ['-B1', dir], {timeout: 5000});
  const cols = (stdout.trim().split('\n')[1] ?? '').trim().split(/\s+/);
  return Number.parseInt(cols[3] ?? '0', 10) || 0;
}

async function getEffectiveMemoryStats() {
  const hostTotal = os.totalmem();
  let hostAvail = os.freemem();
  try {
    const meminfo = await fs.readFile('/proc/meminfo', 'utf8');
    const m = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo);
    if (m?.[1]) hostAvail = Number.parseInt(m[1], 10) * 1024;
  } catch {
    // fallback to os.freemem()
  }

  let limitBytes = hostTotal;
  let usedBytes = hostTotal - hostAvail;

  try {
    const maxV2 = (await fs.readFile('/sys/fs/cgroup/memory.max', 'utf8')).trim();
    const curV2 = (await fs.readFile('/sys/fs/cgroup/memory.current', 'utf8')).trim();
    if (maxV2 !== 'max') {
      const parsedMax = Number.parseInt(maxV2, 10);
      if (Number.isFinite(parsedMax) && parsedMax > 0 && parsedMax < hostTotal) {
        limitBytes = parsedMax;
        const parsedCur = Number.parseInt(curV2, 10);
        if (Number.isFinite(parsedCur)) usedBytes = parsedCur;
      }
    }
  } catch {
    // host stats used
  }

  return {
    limitMiB: Number((limitBytes / (1024 * 1024)).toFixed(1)),
    usedMiB: Number((usedBytes / (1024 * 1024)).toFixed(1)),
    usedPercent: Number(((usedBytes / Math.max(1, limitBytes)) * 100).toFixed(1)),
  };
}

function readCpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    idle += c.times.idle;
    total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
  }
  return {idle, total};
}

async function generateFixture(tmpDir, cfg) {
  const fixturePath = path.join(tmpDir, 'synthetic_source_16x9.mkv');
  const gop = cfg.fps * 2;
  await execFileAsync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${cfg.width}x${cfg.height}:rate=${cfg.fps}:duration=${cfg.durationSeconds}`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:sample_rate=44100:duration=${cfg.durationSeconds}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-g',
      String(gop),
      '-b:v',
      `${cfg.bitrateKbps}k`,
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ac',
      '2',
      '-f',
      'matroska',
      fixturePath,
    ],
    {timeout: 120_000}
  );
  const stat = await fs.stat(fixturePath);
  return {fixturePath, sizeBytes: stat.size};
}

async function probeFile(filePath) {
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
    durationSeconds: Number((Number.parseFloat(json.format?.duration ?? '0') || 0).toFixed(2)),
    sizeBytes: Number.parseInt(json.format?.size ?? '0', 10) || 0,
    video: v
      ? {
          codec: v.codec_name ?? '',
          width: v.width ?? 0,
          height: v.height ?? 0,
          fps: parseFps(v.avg_frame_rate ?? v.r_frame_rate),
          sar: v.sample_aspect_ratio ?? null,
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

async function runSingleSession(params) {
  const {index, fixturePath, tmpDir, cfg, versionMajor, abortSignal} = params;
  const outRec = path.join(tmpDir, `session_${index}_16x9.mkv`);
  const outPort = path.join(tmpDir, `session_${index}_9x16.flv`);
  const fpsFlag = versionMajor !== null && versionMajor >= 5 ? '-fps_mode' : '-vsync';
  const gop = cfg.fps * 2;
  const filter = buildPortraitFilter(cfg.filterMode, 720, 1280);

  const args = [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-progress',
    'pipe:1',
    '-nostats',
    '-y',
    ...(cfg.realtime ? ['-re'] : []),
    '-i',
    fixturePath,
    // Output A: 16:9 stream-copy recording in crash-resilient MKV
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
    outRec,
    // Output B: Genuine 720x1280 9:16 H.264/AAC FLV (local file sink, no live publish)
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-vf',
    filter,
    '-c:v',
    'libx264',
    '-preset',
    cfg.preset,
    '-tune',
    'zerolatency',
    '-pix_fmt',
    'yuv420p',
    '-bf',
    '0',
    fpsFlag,
    'cfr',
    '-r',
    String(cfg.fps),
    '-g',
    String(gop),
    '-keyint_min',
    String(gop),
    '-sc_threshold',
    '0',
    '-b:v',
    `${cfg.bitrateKbps}k`,
    '-maxrate',
    `${cfg.bitrateKbps}k`,
    '-bufsize',
    `${cfg.bitrateKbps * 2}k`,
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ar',
    '44100',
    '-ac',
    '2',
    '-flush_packets',
    '1',
    '-f',
    'flv',
    outPort,
  ];

  const startMs = Date.now();
  const child = spawn('ffmpeg', args, {stdio: ['ignore', 'pipe', 'pipe'], shell: false});

  const onAbort = () => {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 2000).unref();
  };
  abortSignal.addEventListener('abort', onAbort, {once: true});

  const speedSamples = [];
  let dropFrames = 0;
  let lastFrames = 0;
  const stderrWarnings = [];

  const rl = readline.createInterface({input: child.stdout});
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('speed=')) {
      const val = Number.parseFloat(trimmed.slice(6).replace(/x$/i, ''));
      if (Number.isFinite(val) && val > 0) speedSamples.push(val);
    } else if (trimmed.startsWith('drop_frames=')) {
      const d = Number.parseInt(trimmed.slice(12), 10);
      if (Number.isFinite(d)) dropFrames = Math.max(dropFrames, d);
    } else if (trimmed.startsWith('frame=')) {
      const f = Number.parseInt(trimmed.slice(6), 10);
      if (Number.isFinite(f)) lastFrames = Math.max(lastFrames, f);
    }
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      const cleaned = line.trim();
      if (cleaned && stderrWarnings.length < 25) {
        stderrWarnings.push(cleaned.slice(0, 240));
      }
    }
  });

  const exit = await new Promise((resolve) => {
    child.on('close', (code, signal) => resolve({code, signal}));
    child.on('error', (err) => resolve({code: -1, signal: null, error: err.message}));
  });

  abortSignal.removeEventListener('abort', onAbort);
  rl.close();

  const elapsedSeconds = Number(((Date.now() - startMs) / 1000).toFixed(2));
  const avgSpeed =
    speedSamples.length > 0
      ? Number((speedSamples.reduce((a, b) => a + b, 0) / speedSamples.length).toFixed(2))
      : Number((cfg.durationSeconds / Math.max(0.01, elapsedSeconds)).toFixed(2));
  const minSpeed =
    speedSamples.length > 0 ? Number(Math.min(...speedSamples).toFixed(2)) : avgSpeed;

  let recordingProbe = null;
  let portraitProbe = null;
  if (exit.code === 0) {
    [recordingProbe, portraitProbe] = await Promise.all([
      probeFile(outRec).catch(() => null),
      probeFile(outPort).catch(() => null),
    ]);
  }

  return {
    sessionIndex: index,
    exitCode: exit.code,
    exitSignal: exit.signal,
    elapsedSeconds,
    avgSpeedX: avgSpeed,
    minSpeedX: minSpeed,
    framesEncoded: lastFrames,
    droppedFrames: dropFrames,
    warningsCount: stderrWarnings.length,
    warningsSample: stderrWarnings,
    recordingOutput: recordingProbe,
    portraitOutput: portraitProbe,
  };
}

function evaluateVerdict(results, peakRamPercent, abortedBySafety) {
  if (abortedBySafety) return 'FAIL';
  if (results.some((r) => r.exitCode !== 0)) return 'FAIL';
  if (results.some((r) => r.droppedFrames > 0)) return 'FAIL';
  if (
    results.some(
      (r) =>
        !r.portraitOutput?.video ||
        r.portraitOutput.video.width !== 720 ||
        r.portraitOutput.video.height !== 1280
    )
  ) {
    return 'FAIL';
  }
  const minAvgSpeed = Math.min(...results.map((r) => r.avgSpeedX));
  if (minAvgSpeed < 1.0) return 'FAIL';
  if (minAvgSpeed < 1.25 || peakRamPercent > 80 || results.some((r) => r.warningsCount > 0)) {
    return 'WARN';
  }
  return 'PASS';
}

async function main() {
  const cfg = parseArgs(process.argv.slice(2));
  const versionInfo = await detectFfmpegVersionMajor();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jeenex-v2-bench-'));
  const abortController = new AbortController();
  let abortedReason = null;

  const cpuSamples = [];
  const ramSamplesMiB = [];
  const ramPercentSamples = [];
  let minFreeDiskGiB = null;
  let peakTempBytes = 0;

  try {
    const fixture = await generateFixture(tmpDir, cfg);
    const initialMem = await getEffectiveMemoryStats();
    let prevCpu = readCpuTimes();
    let consecutiveHighCpu = 0;

    const sampler = setInterval(async () => {
      try {
        const currCpu = readCpuTimes();
        const totalD = currCpu.total - prevCpu.total;
        const idleD = currCpu.idle - prevCpu.idle;
        prevCpu = currCpu;
        const cpuPct = totalD > 0 ? Number((((totalD - idleD) / totalD) * 100).toFixed(1)) : 0;
        cpuSamples.push(cpuPct);

        const mem = await getEffectiveMemoryStats();
        ramSamplesMiB.push(mem.usedMiB);
        ramPercentSamples.push(mem.usedPercent);

        const freeBytes = await getFreeDiskBytes(tmpDir);
        const freeGiB = Number((freeBytes / (1024 * 1024 * 1024)).toFixed(2));
        minFreeDiskGiB = minFreeDiskGiB === null ? freeGiB : Math.min(minFreeDiskGiB, freeGiB);

        const files = await fs.readdir(tmpDir);
        let totalTemp = 0;
        for (const f of files) {
          const st = await fs.stat(path.join(tmpDir, f)).catch(() => null);
          if (st) totalTemp += st.size;
        }
        peakTempBytes = Math.max(peakTempBytes, totalTemp);

        if (mem.usedPercent >= cfg.maxRamPercent) {
          abortedReason = `RAM safety threshold reached (${mem.usedPercent}% >= ${cfg.maxRamPercent}%)`;
          abortController.abort();
        } else if (freeBytes / (1024 * 1024) < cfg.minFreeDiskMb) {
          abortedReason = `Free temp disk below safety floor (${(freeBytes / (1024 * 1024)).toFixed(0)} MiB < ${cfg.minFreeDiskMb} MiB)`;
          abortController.abort();
        } else if (cpuPct >= cfg.maxCpuPercent) {
          consecutiveHighCpu += 1;
          if (consecutiveHighCpu >= 8) {
            abortedReason = `CPU safety threshold sustained (${cpuPct}% >= ${cfg.maxCpuPercent}%)`;
            abortController.abort();
          }
        } else {
          consecutiveHighCpu = 0;
        }
      } catch {
        // ignore transient sampling error
      }
    }, 300);

    const sessionResults = await Promise.all(
      Array.from({length: cfg.sessions}, (_, idx) =>
        runSingleSession({
          index: idx + 1,
          fixturePath: fixture.fixturePath,
          tmpDir,
          cfg,
          versionMajor: versionInfo.major,
          abortSignal: abortController.signal,
        })
      )
    );
    clearInterval(sampler);

    const avg = (arr) =>
      arr.length > 0 ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1)) : null;
    const peak = (arr) => (arr.length > 0 ? Number(Math.max(...arr).toFixed(1)) : null);

    const peakRamPct = peak(ramPercentSamples) ?? initialMem.usedPercent;
    const verdict = evaluateVerdict(sessionResults, peakRamPct, Boolean(abortedReason));

    const report = {
      generatedAt: new Date().toISOString(),
      environmentWarning:
        'Results reflect ONLY the host where this script ran. Do NOT treat local results as Render server capacity.',
      ffmpegVersion: versionInfo.raw,
      config: {
        sessions: cfg.sessions,
        durationSeconds: cfg.durationSeconds,
        sourceResolution: `${cfg.width}x${cfg.height}`,
        sourceFps: cfg.fps,
        portraitResolution: '720x1280',
        bitrateKbps: cfg.bitrateKbps,
        preset: cfg.preset,
        filterMode: cfg.filterMode,
        pacingMode: cfg.realtime ? 'realtime (-re)' : 'unthrottled throughput (measures headroom)',
      },
      fixtureSizeMiB: Number((fixture.sizeBytes / (1024 * 1024)).toFixed(2)),
      resources: {
        logicalCpuCores: os.cpus().length,
        avgCpuPercent: avg(cpuSamples),
        peakCpuPercent: peak(cpuSamples),
        memoryLimitMiB: initialMem.limitMiB,
        avgRamUsedMiB: avg(ramSamplesMiB),
        peakRamUsedMiB: peak(ramSamplesMiB),
        peakRamPercent: peakRamPct,
        peakTempDiskMiB: Number((peakTempBytes / (1024 * 1024)).toFixed(2)),
        minFreeDiskGiB,
      },
      abortedBySafety: Boolean(abortedReason),
      abortReason: abortedReason,
      verdict,
      sessions: sessionResults,
    };

    const outputText = cfg.json
      ? JSON.stringify(report, null, 2)
      : formatHumanReport(report);

    if (cfg.outPath) {
      await fs.writeFile(cfg.outPath, `${outputText}\n`, 'utf8');
    }
    console.log(outputText);
  } finally {
    await fs.rm(tmpDir, {recursive: true, force: true}).catch(() => undefined);
  }
}

function formatHumanReport(report) {
  const lines = [
    '=== JEENEX LIVE – Dual Format 2.0 FFmpeg Benchmark Report ===',
    `Generated   : ${report.generatedAt}`,
    `Warning     : ${report.environmentWarning}`,
    `FFmpeg      : ${report.ffmpegVersion}`,
    `Config      : ${report.config.sessions} session(s) | ${report.config.sourceResolution}@${report.config.sourceFps}fps -> 16:9 copy + ${report.config.portraitResolution} (${report.config.preset}, ${report.config.filterMode}, ${report.config.bitrateKbps} kbps)`,
    `Pacing Mode : ${report.config.pacingMode}`,
    '',
    'Resource Usage:',
    `  CPU (avg / peak)     : ${report.resources.avgCpuPercent ?? 'n/a'}% / ${report.resources.peakCpuPercent ?? 'n/a'}% (${report.resources.logicalCpuCores} logical cores)`,
    `  RAM (avg / peak)     : ${report.resources.avgRamUsedMiB ?? 'n/a'} MiB / ${report.resources.peakRamUsedMiB ?? 'n/a'} MiB (${report.resources.peakRamPercent ?? 'n/a'}% of ${report.resources.memoryLimitMiB} MiB)`,
    `  Peak Temp Disk Used  : ${report.resources.peakTempDiskMiB} MiB (min free: ${report.resources.minFreeDiskGiB ?? 'n/a'} GiB)`,
    '',
    'Per-Session Results:',
  ];

  for (const s of report.sessions) {
    const recSizeMiB = s.recordingOutput
      ? (s.recordingOutput.sizeBytes / (1024 * 1024)).toFixed(2)
      : 'n/a';
    const portInfo = s.portraitOutput?.video
      ? `${s.portraitOutput.video.width}x${s.portraitOutput.video.height} @ ${s.portraitOutput.video.fps ?? 'n/a'}fps (${s.portraitOutput.video.codec}, SAR ${s.portraitOutput.video.sar ?? '1:1'})`
      : 'n/a';
    lines.push(
      `  Session #${s.sessionIndex}: exit=${s.exitCode} | speed avg=${s.avgSpeedX}x min=${s.minSpeedX}x | dropped=${s.droppedFrames} | warnings=${s.warningsCount} | rec16x9=${recSizeMiB} MiB | portrait=${portInfo}`
    );
    if (s.warningsSample.length > 0) {
      lines.push(`    Sample warning: ${s.warningsSample[0]}`);
    }
  }

  if (report.abortedBySafety) {
    lines.push('', `SAFETY ABORT: ${report.abortReason}`);
  }
  lines.push('', `VERDICT: ${report.verdict}`);
  return lines.join('\n');
}

main().catch((err) => {
  console.error('Benchmark failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
