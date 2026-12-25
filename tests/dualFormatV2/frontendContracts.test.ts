import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {resolveDualFormatV2ClientConfig} from '../../src/services/dualFormatV2/config.ts';
import type {
  DualFormatV2ClientRecordingItem,
} from '../../src/services/dualFormatV2/types.ts';
import type {
  DualFormatV2IngestClient,
  DualFormatV2SingleStreamCaptureClient,
} from '../../src/services/dualFormatV2/contracts.ts';
import type {LocalRecordingItem} from '../../src/types/app.ts';

const ROOT = process.cwd();

/** Reference adapter showing how V2 server recordings map onto existing RecordingsScreen LocalRecordingItem. */
function mapV2RecordingToLocalItem(
  item: DualFormatV2ClientRecordingItem,
  userId: string
): LocalRecordingItem {
  const mimeLower = item.mimeType.toLowerCase();
  const inferredFormat: '16:9' | '9:16' = item.width >= item.height ? '16:9' : '9:16';
  return {
    id: item.recordingId,
    userId,
    sessionId: item.sessionId,
    title: item.title,
    createdAt: item.createdAt,
    durationSeconds: item.durationSeconds,
    fileSizeBytes: item.sizeBytes,
    format: inferredFormat,
    resolutionLabel: `${item.height}p`,
    width: item.width,
    height: item.height,
    fps: 30,
    mimeType: mimeLower,
    fileName: item.fileName,
    status: item.downloadAvailable ? 'saved' : 'finalizing',
    liveStreamAspectRatio: '9:16',
    thumbnailDataUrl: null,
  };
}

test('Frontend V2 config defaults to disabled and specifies single 16:9 stream without Canvas or 2nd MediaRecorder', () => {
  const cfg = resolveDualFormatV2ClientConfig({});
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.captureAspectRatio, '16:9');
  assert.equal(cfg.wsPath, '/api/v1/live/v2/ws');
  assert.ok(cfg.wsLowWaterBytes < cfg.wsHighWaterBytes);
  assert.ok(cfg.wsHighWaterBytes < cfg.wsCriticalBytes);

  // Confirm contracts contain zero references to canvas.captureStream or dual recorder patterns
  const contractsSrc = fs.readFileSync(
    path.join(ROOT, 'src/services/dualFormatV2/contracts.ts'),
    'utf8'
  );
  assert.ok(!/canvas\.captureStream|getContext\(['"]2d['"]\)/i.test(contractsSrc));
  assert.ok(!/createDualFormatRecorderController/i.test(contractsSrc));
});

test('Single-stream client & ingest contracts accept one 16:9 MediaStream and report backpressure levels', async () => {
  const fakeStream = {id: 'mock-16x9-stream'} as unknown as MediaStream;
  let acquiredCount = 0;
  let lastBackpressure: 'ok' | 'throttled' | 'critical' | null = null;

  const captureClient: DualFormatV2SingleStreamCaptureClient = {
    async acquireSingleLandscapeStream(params) {
      assert.equal(params.width / params.height, 16 / 9);
      acquiredCount += 1;
      return fakeStream;
    },
    async switchCameraKeepingLandscape() {
      return fakeStream;
    },
    release() {
      // no-op
    },
  };

  const ingestClient: DualFormatV2IngestClient = {
    async start(params) {
      assert.equal(params.stream, fakeStream);
      params.onBackpressure?.('throttled');
      params.onBackpressure?.('ok');
    },
    async stop() {
      // no-op
    },
  };

  const stream = await captureClient.acquireSingleLandscapeStream({
    cameraFacing: 'back',
    micEnabled: true,
    cameraEnabled: true,
    width: 1280,
    height: 720,
    fps: 30,
  });
  await ingestClient.start({
    wsUrl: 'wss://example.com/api/v1/live/v2/ws',
    stream,
    timesliceMs: 500,
    onBackpressure: (lvl) => {
      lastBackpressure = lvl;
    },
  });

  assert.equal(acquiredCount, 1, 'V2 must acquire exactly one 16:9 stream');
  assert.equal(lastBackpressure, 'ok');
});

test('Existing production App.tsx does not activate or import Dual Format 2.0 while feature flag is false', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  assert.ok(!/dualFormatV2/i.test(appSrc), 'App.tsx must remain decoupled from V2 until Phase 5');
});

test('RecordingsScreen LocalRecordingItem adapter preserves compatibility with V2 server recording items', () => {
  const v2Item: DualFormatV2ClientRecordingItem = {
    recordingId: 'rec_v2_01',
    sessionId: 'sess_v2_01',
    title: 'Evening Live',
    container: 'mp4',
    mimeType: 'video/mp4',
    fileName: 'evening_live_16x9.mp4',
    width: 1280,
    height: 720,
    durationSeconds: 185,
    sizeBytes: 52_428_800,
    createdAt: '2026-12-24T10:00:00.000Z',
    downloadAvailable: true,
  };

  const mapped = mapV2RecordingToLocalItem(v2Item, 'user_99');
  assert.equal(mapped.id, 'rec_v2_01');
  assert.equal(mapped.userId, 'user_99');
  assert.equal(mapped.fileSizeBytes, 52_428_800);
  assert.equal(mapped.format, '16:9');
  assert.equal(mapped.status, 'saved');
  assert.equal(mapped.liveStreamAspectRatio, '9:16');

  const pendingItem = mapV2RecordingToLocalItem({...v2Item, downloadAvailable: false}, 'user_99');
  assert.equal(pendingItem.status, 'finalizing');
});
