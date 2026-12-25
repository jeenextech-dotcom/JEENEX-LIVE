#!/usr/bin/env node
/**
 * JEENEX LIVE – Dual Format 2.0 System Resource & FFmpeg Diagnostics
 *
 * Isolated diagnostic script (zero production imports, zero external dependencies).
 * Does NOT read, print, or expose any Firebase, YouTube, OAuth, or Cloudflare R2 secrets.
 *
 * Usage:
 *   node backend/scripts/dualFormatV2Benchmark/systemDiagnostics.mjs
 *   node backend/scripts/dualFormatV2Benchmark/systemDiagnostics.mjs --json
 */

import {execFile} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

function toMiB(bytes) {
  return bytes === null || !Number.isFinite(bytes) ? null : Number((bytes / (1024 * 1024)).toFixed(1));
}

function toGiB(bytes) {
  return bytes === null || !Number.isFinite(bytes)
    ? null
    : Number((bytes / (1024 * 1024 * 1024)).toFixed(2));
}

async function readTextIfExists(filePath) {
  try {
    return (await fs.readFile(filePath, 'utf8')).trim();
  } catch {
    return null;
  }
}

async function sampleCpuUsagePercent(windowMs = 500) {
  const start = os.cpus().map((c) => c.times);
  await new Promise((resolve) => setTimeout(resolve, windowMs));
  const end = os.cpus().map((c) => c.times);

  let idleDelta = 0;
  let totalDelta = 0;
  for (let i = 0; i < Math.min(start.length, end.length); i += 1) {
    const s = start[i];
    const e = end[i];
    const idle = e.idle - s.idle;
    const total =
      e.user - s.user + (e.nice - s.nice) + (e.sys - s.sys) + idle + (e.irq - s.irq);
    idleDelta += idle;
    totalDelta += total;
  }
  if (totalDelta <= 0) return null;
  return Number((((totalDelta - idleDelta) / totalDelta) * 100).toFixed(1));
}

async function readContainerLimits() {
  // cgroup v2
  const memMaxV2 = await readTextIfExists('/sys/fs/cgroup/memory.max');
  const memCurrV2 = await readTextIfExists('/sys/fs/cgroup/memory.current');
  const cpuMaxV2 = await readTextIfExists('/sys/fs/cgroup/cpu.max');

  // cgroup v1 fallback
  const memMaxV1 = await readTextIfExists('/sys/fs/cgroup/memory/memory.limit_in_bytes');
  const memCurrV1 = await readTextIfExists('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  const cpuQuotaV1 = await readTextIfExists('/sys/fs/cgroup/cpu/cpu.cfs_quota_us');
  const cpuPeriodV1 = await readTextIfExists('/sys/fs/cgroup/cpu/cpu.cfs_period_us');

  let memoryLimitBytes = null;
  let memoryCurrentBytes = null;
  let cgroupVersion = 'none';

  if (memMaxV2 !== null) {
    cgroupVersion = 'v2';
    memoryLimitBytes = memMaxV2 === 'max' ? null : Number.parseInt(memMaxV2, 10) || null;
    memoryCurrentBytes = memCurrV2 ? Number.parseInt(memCurrV2, 10) || null : null;
  } else if (memMaxV1 !== null) {
    cgroupVersion = 'v1';
    const parsedLimit = Number.parseInt(memMaxV1, 10);
    // Ignore sentinel "unlimited" values (~2^63)
    memoryLimitBytes = Number.isFinite(parsedLimit) && parsedLimit < 1e15 ? parsedLimit : null;
    memoryCurrentBytes = memCurrV1 ? Number.parseInt(memCurrV1, 10) || null : null;
  }

  let cpuQuotaCores = null;
  if (cpuMaxV2 !== null) {
    const [quotaStr, periodStr] = cpuMaxV2.split(/\s+/);
    if (quotaStr && quotaStr !== 'max' && periodStr) {
      const q = Number.parseInt(quotaStr, 10);
      const p = Number.parseInt(periodStr, 10);
      if (q > 0 && p > 0) cpuQuotaCores = Number((q / p).toFixed(2));
    }
  } else if (cpuQuotaV1 && cpuPeriodV1) {
    const q = Number.parseInt(cpuQuotaV1, 10);
    const p = Number.parseInt(cpuPeriodV1, 10);
    if (q > 0 && p > 0) cpuQuotaCores = Number((q / p).toFixed(2));
  }

  return {
    cgroupVersion,
    memoryLimitBytes,
    memoryLimitMiB: toMiB(memoryLimitBytes),
    memoryCurrentBytes,
    memoryCurrentMiB: toMiB(memoryCurrentBytes),
    cpuQuotaCores,
  };
}

async function readMemAvailableBytes() {
  const meminfo = await readTextIfExists('/proc/meminfo');
  if (!meminfo) return os.freemem();
  const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo);
  if (!match?.[1]) return os.freemem();
  return Number.parseInt(match[1], 10) * 1024;
}

async function getDiskSpace(targetDir) {
  if (typeof fs.statfs === 'function') {
    const stats = await fs.statfs(targetDir);
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    return {
      path: targetDir,
      totalGiB: toGiB(totalBytes),
      availableGiB: toGiB(freeBytes),
      availableBytes: freeBytes,
    };
  }
  const {stdout} = await execFileAsync('df', ['-B1', targetDir], {timeout: 5000});
  const lines = stdout.trim().split('\n');
  const cols = (lines[1] ?? '').trim().split(/\s+/);
  const totalBytes = Number.parseInt(cols[1] ?? '0', 10) || null;
  const freeBytes = Number.parseInt(cols[3] ?? '0', 10) || null;
  return {
    path: targetDir,
    totalGiB: toGiB(totalBytes),
    availableGiB: toGiB(freeBytes),
    availableBytes: freeBytes,
  };
}

async function measureDiskWriteSpeedMBps(targetDir, sizeMiB = 16) {
  const filePath = path.join(targetDir, `jeenex-v2-disk-probe-${Date.now()}-${process.pid}.bin`);
  const chunkSize = 1024 * 1024;
  const chunk = crypto.randomBytes(chunkSize);
  let handle = null;
  try {
    const startNs = process.hrtime.bigint();
    handle = await fs.open(filePath, 'w');
    for (let i = 0; i < sizeMiB; i += 1) {
      await handle.write(chunk);
    }
    await handle.sync();
    await handle.close();
    handle = null;
    const elapsedSeconds = Number(process.hrtime.bigint() - startNs) / 1e9;
    return {
      testSizeMiB: sizeMiB,
      elapsedMs: Number((elapsedSeconds * 1000).toFixed(1)),
      writeSpeedMiBps: elapsedSeconds > 0 ? Number((sizeMiB / elapsedSeconds).toFixed(1)) : null,
    };
  } finally {
    if (handle) await handle.close().catch(() => undefined);
    await fs.rm(filePath, {force: true}).catch(() => undefined);
  }
}

async function probeFfmpeg() {
  const result = {
    ffmpegAvailable: false,
    ffprobeAvailable: false,
    ffmpegVersion: null,
    ffprobeVersion: null,
    ffmpegVersionMajor: null,
    supportsFpsModeFlag: false,
    protocols: {rtmps: false, rtmp: false, tls: false},
    muxers: {flv: false, tee: false, matroska: false, webm: false, mp4: false},
    encoders: {libx264: false, aac: false, libopus: false, libvpx: false},
    decoders: {h264: false, vp8: false, vp9: false, libopus: false, aac: false},
    requiredCounts: {
      protocols: 0,
      muxers: 0,
      encoders: 0,
      decoders: 0,
    },
    allRequiredDualFormatV2Supported: false,
  };

  try {
    const {stdout: verOut} = await execFileAsync('ffmpeg', ['-hide_banner', '-version'], {
      timeout: 5000,
    });
    const firstLine = verOut.split('\n')[0]?.trim() ?? '';
    const m = /ffmpeg version n?(\d+)\./i.exec(firstLine);
    result.ffmpegAvailable = true;
    result.ffmpegVersion = firstLine;
    result.ffmpegVersionMajor = m?.[1] ? Number.parseInt(m[1], 10) : null;
    result.supportsFpsModeFlag =
      result.ffmpegVersionMajor !== null && result.ffmpegVersionMajor >= 5;

    const [{stdout: protoOut}, {stdout: muxOut}, {stdout: encOut}, {stdout: decOut}] =
      await Promise.all([
        execFileAsync('ffmpeg', ['-hide_banner', '-protocols'], {timeout: 5000}),
        execFileAsync('ffmpeg', ['-hide_banner', '-muxers'], {timeout: 5000}),
        execFileAsync('ffmpeg', ['-hide_banner', '-encoders'], {timeout: 5000}),
        execFileAsync('ffmpeg', ['-hide_banner', '-decoders'], {timeout: 5000}),
      ]);

    const has = (text, token) => new RegExp(`\\b${token}\\b`, 'i').test(text);

    result.protocols.rtmps = has(protoOut, 'rtmps');
    result.protocols.rtmp = has(protoOut, 'rtmp');
    result.protocols.tls = has(protoOut, 'tls');

    result.muxers.flv = has(muxOut, 'flv');
    result.muxers.tee = has(muxOut, 'tee');
    result.muxers.matroska = has(muxOut, 'matroska');
    result.muxers.webm = has(muxOut, 'webm');
    result.muxers.mp4 = has(muxOut, 'mp4');

    result.encoders.libx264 = has(encOut, 'libx264');
    result.encoders.aac = has(encOut, 'aac');
    result.encoders.libopus = has(encOut, 'libopus');
    result.encoders.libvpx = has(encOut, 'libvpx');

    result.decoders.h264 = has(decOut, 'h264');
    result.decoders.vp8 = has(decOut, 'vp8');
    result.decoders.vp9 = has(decOut, 'vp9');
    result.decoders.libopus = has(decOut, 'libopus');
    result.decoders.aac = has(decOut, 'aac');

    const countMuxerLines = (text) =>
      text
        .split('\n')
        .filter((l) => /^\s*[DE.]+\s+\S+/.test(l) && !/File formats:/i.test(l)).length;
    const countCodecLines = (text) =>
      text
        .split('\n')
        .filter((l) => /^\s*[A-Z.]{3,6}\s+\S+/.test(l)).length;
    result.requiredCounts.protocols = protoOut
      .split('\n')
      .filter((l) => l.trim() && !l.includes(':')).length;
    result.requiredCounts.muxers = countMuxerLines(muxOut);
    result.requiredCounts.encoders = countCodecLines(encOut);
    result.requiredCounts.decoders = countCodecLines(decOut);
  } catch {
    // Keep defaults
  }

  try {
    const {stdout: fpVer} = await execFileAsync('ffprobe', ['-hide_banner', '-version'], {
      timeout: 5000,
    });
    result.ffprobeAvailable = true;
    result.ffprobeVersion = fpVer.split('\n')[0]?.trim() ?? '';
  } catch {
    // Keep defaults
  }

  result.allRequiredDualFormatV2Supported = Boolean(
    result.ffmpegAvailable &&
      result.ffprobeAvailable &&
      result.protocols.rtmps &&
      result.protocols.tls &&
      result.muxers.flv &&
      result.muxers.matroska &&
      result.muxers.webm &&
      result.encoders.libx264 &&
      result.encoders.aac &&
      result.decoders.libopus
  );

  return result;
}

async function main() {
  const jsonMode = process.argv.includes('--json');
  const tmpDir = os.tmpdir();

  const [cpuUsagePercent, container, memAvailableBytes, disk, diskWrite, ffmpeg] =
    await Promise.all([
      sampleCpuUsagePercent(500),
      readContainerLimits(),
      readMemAvailableBytes(),
      getDiskSpace(tmpDir),
      measureDiskWriteSpeedMBps(tmpDir, 16),
      probeFfmpeg(),
    ]);

  const cpus = os.cpus();
  const report = {
    generatedAt: new Date().toISOString(),
    environmentNote:
      'Diagnostic snapshot of the CURRENT execution host only. Do NOT assume these values match Render unless executed inside the live Render container.',
    host: {
      platform: os.platform(),
      arch: os.arch(),
      nodeVersion: process.version,
      cpuModel: cpus[0]?.model ?? 'unknown',
      logicalCpuCores: cpus.length,
      loadAverage1m5m15m: os.loadavg().map((n) => Number(n.toFixed(2))),
      sampledCpuUsagePercent: cpuUsagePercent,
      totalRamMiB: toMiB(os.totalmem()),
      freeRamMiB: toMiB(os.freemem()),
      availableRamMiB: toMiB(memAvailableBytes),
    },
    containerLimits: container,
    tempDisk: {
      ...disk,
      writeProbe: diskWrite,
    },
    ffmpeg,
  };

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log('=== JEENEX LIVE – Dual Format 2.0 System Diagnostics ===');
  console.log(`Generated: ${report.generatedAt}`);
  console.log(`Note: ${report.environmentNote}\n`);

  console.log('CPU & Host:');
  console.log(`  Platform / Arch      : ${report.host.platform} / ${report.host.arch} (Node ${report.host.nodeVersion})`);
  console.log(`  CPU Model            : ${report.host.cpuModel}`);
  console.log(`  Logical CPU Cores    : ${report.host.logicalCpuCores}`);
  console.log(`  Sampled CPU Usage    : ${report.host.sampledCpuUsagePercent ?? 'n/a'}%`);
  console.log(`  Load Avg (1/5/15m)   : ${report.host.loadAverage1m5m15m.join(', ')}`);

  console.log('\nMemory & Container Limits:');
  console.log(`  Host Total RAM       : ${report.host.totalRamMiB} MiB`);
  console.log(`  Host Available RAM   : ${report.host.availableRamMiB} MiB`);
  console.log(`  cgroup Version       : ${container.cgroupVersion}`);
  console.log(`  Container CPU Quota  : ${container.cpuQuotaCores ?? 'unlimited / not set'} cores`);
  console.log(
    `  Container Mem Limit  : ${container.memoryLimitMiB !== null ? `${container.memoryLimitMiB} MiB` : 'unlimited / not set'}`
  );
  console.log(
    `  Container Mem Used   : ${container.memoryCurrentMiB !== null ? `${container.memoryCurrentMiB} MiB` : 'n/a'}`
  );

  console.log('\nTemporary Disk:');
  console.log(`  Temp Dir             : ${disk.path}`);
  console.log(`  Total / Available    : ${disk.totalGiB ?? 'n/a'} GiB / ${disk.availableGiB ?? 'n/a'} GiB`);
  console.log(
    `  Write Speed (16 MiB) : ${diskWrite.writeSpeedMiBps ?? 'n/a'} MiB/s (${diskWrite.elapsedMs} ms)`
  );

  console.log('\nFFmpeg & ffprobe:');
  console.log(`  ffmpeg               : ${ffmpeg.ffmpegVersion ?? 'MISSING'}`);
  console.log(`  ffprobe              : ${ffmpeg.ffprobeVersion ?? 'MISSING'}`);
  console.log(
    `  -fps_mode support    : ${ffmpeg.supportsFpsModeFlag ? 'yes (FFmpeg >= 5.x)' : 'no (use -vsync cfr on FFmpeg 4.x)'}`
  );
  console.log(`  Protocols            : rtmps=${ffmpeg.protocols.rtmps}, tls=${ffmpeg.protocols.tls}, rtmp=${ffmpeg.protocols.rtmp}`);
  console.log(
    `  Muxers               : matroska=${ffmpeg.muxers.matroska}, webm=${ffmpeg.muxers.webm}, flv=${ffmpeg.muxers.flv}, tee=${ffmpeg.muxers.tee}, mp4=${ffmpeg.muxers.mp4}`
  );
  console.log(
    `  Encoders             : libx264=${ffmpeg.encoders.libx264}, aac=${ffmpeg.encoders.aac}, libopus=${ffmpeg.encoders.libopus}, libvpx=${ffmpeg.encoders.libvpx}`
  );
  console.log(
    `  Decoders             : h264=${ffmpeg.decoders.h264}, vp8=${ffmpeg.decoders.vp8}, vp9=${ffmpeg.decoders.vp9}, libopus=${ffmpeg.decoders.libopus}, aac=${ffmpeg.decoders.aac}`
  );
  console.log(
    `  Detected Totals      : protocols=${ffmpeg.requiredCounts.protocols}, muxers=${ffmpeg.requiredCounts.muxers}, encoders=${ffmpeg.requiredCounts.encoders}, decoders=${ffmpeg.requiredCounts.decoders}`
  );
  console.log(
    `\nOverall Dual Format 2.0 FFmpeg Readiness: ${ffmpeg.allRequiredDualFormatV2Supported ? 'PASS' : 'FAIL (missing required capability)'}`
  );
}

main().catch((err) => {
  console.error('Diagnostics failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
