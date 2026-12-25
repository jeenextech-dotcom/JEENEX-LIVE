import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';

import {buildLiveRecordingR2Keys} from '../../backend/src/services/live/dualFormatV2/r2RecordingUploader.ts';
import {resolveRecordingCopyPlan} from '../../backend/src/services/live/dualFormatV2/recordingManager.ts';
import {
  createV2TestTempDir,
  detectLocalFfmpeg,
  generateSynthetic16x9Source,
  probeMediaFile,
} from './fixtures.ts';
import {createMockR2StorageClient} from './mocks.ts';

const execFileAsync = promisify(execFile);

test('Codec-safe post-live finalization: H.264+AAC remuxes to faststart MP4; H.264+Opus transcodes audio only', async (t) => {
  const caps = await detectLocalFfmpeg();
  if (!caps.available || !caps.hasLibx264 || !caps.hasAac || !caps.hasLibopus) {
    t.skip('Local FFmpeg with libx264, aac, and libopus is required');
    return;
  }

  const tmp = await createV2TestTempDir('jeenex-v2-finalize-');
  try {
    // 1. H.264 + AAC -> zero-reencode faststart MP4
    const planAac = resolveRecordingCopyPlan({
      videoCodec: 'h264',
      audioCodec: 'aac',
      preferredFinalContainer: 'mp4',
      preferStreamCopy: true,
    });
    assert.equal(planAac.tempContainer, 'mkv');
    assert.equal(planAac.finalContainer, 'mp4');
    assert.equal(planAac.requiresPostFinalizeVideoTranscode, false);
    assert.equal(planAac.requiresPostFinalizeAudioTranscode, false);

    const srcAac = await generateSynthetic16x9Source({dir: tmp.dir, kind: 'h264_aac'});
    const finalAacMp4 = path.join(tmp.dir, 'final_aac.mp4');
    await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        srcAac,
        '-c:v',
        'copy',
        '-c:a',
        'copy',
        '-movflags',
        '+faststart',
        finalAacMp4,
      ],
      {timeout: 20_000}
    );
    const probedAac = await probeMediaFile(finalAacMp4);
    assert.ok(probedAac.formatName.includes('mp4'));
    assert.equal(probedAac.video?.codecName, 'h264');
    assert.equal(probedAac.audio?.codecName, 'aac');

    // 2. H.264 + Opus -> copy video, transcode audio to AAC inside MP4
    const planOpus = resolveRecordingCopyPlan({
      videoCodec: 'h264',
      audioCodec: 'opus',
      preferredFinalContainer: 'mp4',
      preferStreamCopy: true,
    });
    assert.equal(planOpus.canCopyVideoDirectly, true);
    assert.equal(planOpus.requiresPostFinalizeAudioTranscode, true);

    const srcOpus = await generateSynthetic16x9Source({dir: tmp.dir, kind: 'h264_opus'});
    const finalOpusMp4 = path.join(tmp.dir, 'final_opus.mp4');
    await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        srcOpus,
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        finalOpusMp4,
      ],
      {timeout: 20_000}
    );
    const probedOpus = await probeMediaFile(finalOpusMp4);
    assert.ok(probedOpus.formatName.includes('mp4'));
    assert.equal(probedOpus.video?.codecName, 'h264');
    assert.equal(probedOpus.audio?.codecName, 'aac');
  } finally {
    await tmp.cleanup();
  }
});

test('Small-file upload, duplicate prevention, and temp deletion only after headObject size verification', async () => {
  const tmp = await createV2TestTempDir('jeenex-v2-r2-small-');
  try {
    const filePath = path.join(tmp.dir, 'rec_small.mp4');
    const payload = Buffer.alloc(1024 * 64, 0x42);
    await fs.writeFile(filePath, payload);

    const r2 = createMockR2StorageClient({multipartThresholdBytes: 256 * 1024});
    const uploaded = await r2.uploadTempFileSafely({
      userId: 'user_1',
      sessionId: 'sess_1',
      recordingId: 'rec_1',
      localFilePath: filePath,
      fileName: 'rec_small.mp4',
      contentType: 'video/mp4',
    });

    assert.equal(uploaded.mode, 'single_put');
    assert.equal(uploaded.attempts, 1);
    assert.ok(uploaded.objectKey.startsWith('live-recordings/user_1/sess_1/rec_1/'));
    // Temp file MUST be deleted after verified upload
    await assert.rejects(() => fs.access(filePath));

    // Duplicate retry with identical key & size must not create duplicate object
    const dup = await r2.putObject({
      userId: 'user_1',
      key: uploaded.objectKey,
      data: payload,
      contentType: 'video/mp4',
      skipIfExists: true,
    });
    assert.equal(dup.mode, 'deduplicated');
    assert.equal(r2.getStats().objectCount, 1);
  } finally {
    await tmp.cleanup();
  }
});

test('Multipart upload handles large files and aborts cleanly on transient part failure before succeeding on retry', async () => {
  const tmp = await createV2TestTempDir('jeenex-v2-r2-mp-');
  try {
    const filePath = path.join(tmp.dir, 'rec_large.mkv');
    const payload = Buffer.alloc(600 * 1024, 0x77);
    await fs.writeFile(filePath, payload);

    const r2 = createMockR2StorageClient({
      multipartThresholdBytes: 128 * 1024,
      failPartNumberOnce: 2,
    });

    const res = await r2.uploadTempFileSafely({
      userId: 'user_mp',
      sessionId: 'sess_mp',
      recordingId: 'rec_mp',
      localFilePath: filePath,
      fileName: 'rec_large.mkv',
      contentType: 'video/x-matroska',
      maxAttempts: 3,
    });

    assert.equal(res.mode, 'multipart');
    assert.equal(res.attempts, 2);
    assert.equal(r2.getStats().abortedMultiparts, 1);
    assert.equal(r2.getStats().objectCount, 1);
    await assert.rejects(() => fs.access(filePath));
  } finally {
    await tmp.cleanup();
  }
});

test('Failed upload and headObject size mismatch keep temporary file intact for safe recovery', async () => {
  const tmp = await createV2TestTempDir('jeenex-v2-r2-fail-');
  try {
    const failPath = path.join(tmp.dir, 'rec_fail.mp4');
    await fs.writeFile(failPath, Buffer.alloc(4096, 1));
    const failingR2 = createMockR2StorageClient({failNextPutCount: 5});
    await assert.rejects(() =>
      failingR2.uploadTempFileSafely({
        userId: 'u1',
        sessionId: 's1',
        recordingId: 'r1',
        localFilePath: failPath,
        fileName: 'rec_fail.mp4',
        contentType: 'video/mp4',
        maxAttempts: 2,
      })
    );
    // Temp file MUST remain on disk when upload fails
    await fs.access(failPath);

    const mismatchPath = path.join(tmp.dir, 'rec_mismatch.mp4');
    await fs.writeFile(mismatchPath, Buffer.alloc(4096, 2));
    const mismatchKeys = buildLiveRecordingR2Keys({
      userId: 'u1',
      sessionId: 's1',
      recordingId: 'r2',
      fileName: 'rec_mismatch.mp4',
    });
    const corruptHeadR2 = createMockR2StorageClient({
      corruptSizeOnHeadForKey: mismatchKeys.objectKey,
    });
    await assert.rejects(
      () =>
        corruptHeadR2.uploadTempFileSafely({
          userId: 'u1',
          sessionId: 's1',
          recordingId: 'r2',
          localFilePath: mismatchPath,
          fileName: 'rec_mismatch.mp4',
          contentType: 'video/mp4',
          maxAttempts: 1,
        }),
      /size verification failed/i
    );
    // Temp file MUST remain on disk when headObject size check fails
    await fs.access(mismatchPath);
  } finally {
    await tmp.cleanup();
  }
});

test('R2 enforces live-recordings/ prefix, owner isolation, signed download URL TTL, and delete authorization', async () => {
  const r2 = createMockR2StorageClient();
  const keysA = buildLiveRecordingR2Keys({
    userId: 'owner_A',
    sessionId: 'sess_A',
    recordingId: 'rec_A',
    fileName: 'video.mp4',
  });

  // Rejects prefix outside live-recordings/
  await assert.rejects(() =>
    r2.putObject({
      userId: 'owner_A',
      key: 'scheduled/owner_A/sess_A/video.mp4',
      data: Buffer.from('abc'),
      contentType: 'video/mp4',
    })
  );

  // Owner upload succeeds
  await r2.putObject({
    userId: 'owner_A',
    key: keysA.objectKey,
    data: Buffer.from('video-bytes'),
    contentType: 'video/mp4',
  });

  // Cross-user download URL rejected
  assert.throws(() =>
    r2.createPresignedGetUrl({
      userId: 'owner_B',
      key: keysA.objectKey,
      fileName: 'video.mp4',
      expiresInSeconds: 600,
    })
  );

  // Owner download URL bounded between 60s and 3600s and sets attachment disposition
  const signed = r2.createPresignedGetUrl({
    userId: 'owner_A',
    key: keysA.objectKey,
    fileName: 'video.mp4',
    expiresInSeconds: 99999,
  });
  assert.ok(signed.url.includes('X-Amz-Expires=3600'));
  assert.ok(signed.url.includes('response-content-disposition=attachment'));

  // Cross-user delete rejected; owner delete succeeds
  await assert.rejects(() => r2.deleteObject('owner_B', keysA.objectKey));
  assert.equal(await r2.deleteObject('owner_A', keysA.objectKey), true);
});
