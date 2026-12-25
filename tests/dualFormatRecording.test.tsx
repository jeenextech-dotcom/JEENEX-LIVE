import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DEFAULT_PLATFORMS, DEFAULT_SETTINGS, DEFAULT_STUDIO_CONFIG} from '../src/data/seedData.ts';
import {ActiveBroadcastScreen} from '../src/screens/ActiveBroadcastScreen.tsx';
import {LiveCompletedScreen} from '../src/screens/LiveCompletedScreen.tsx';
import {LiveStudioScreen} from '../src/screens/LiveStudioScreen.tsx';
import {RecordingsScreen} from '../src/screens/RecordingsScreen.tsx';
import {
  createDualFormatRecorderController,
  detectDualRecordingCapability,
  isCameraInPortraitOrientation,
} from '../src/services/dualFormatRecorder.ts';
import {
  computeCoverCropRect,
  createLiveCompositeController,
  evaluateLiveWsBackpressure,
  isAndroidWebViewRuntime,
  LIVE_WS_BACKPRESSURE_CRITICAL_BYTES,
  LIVE_WS_BACKPRESSURE_HIGH_WATER_BYTES,
  LIVE_WS_BACKPRESSURE_LOW_WATER_BYTES,
  resolveAdaptiveLiveProcessingProfile,
} from '../src/services/liveMediaCapture.ts';
import {
  deleteRecording,
  getRecordingBlob,
  getRecordingsStorageEstimate,
  listUserRecordings,
  renameRecording,
  sanitizeDownloadFileName,
  saveFinalizedRecording,
} from '../src/services/recordingsLibraryStorage.ts';
import type {LocalRecordingItem, StudioConfig} from '../src/types/app.ts';

(globalThis as unknown as {React?: typeof React}).React = React;

function createMockRecordingsIndexedDbFactory(): IDBFactory {
  const databases = new Map<string, Map<string, Map<string, Record<string, unknown>>>>();

  function makeRequest<T>(executor: () => T): IDBRequest<T> {
    const req = {
      result: undefined as unknown as T,
      error: null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    } as unknown as IDBRequest<T>;

    queueMicrotask(() => {
      try {
        (req as unknown as {result: T}).result = executor();
        req.onsuccess?.(new Event('success'));
      } catch (err) {
        (req as unknown as {error: DOMException}).error = err as DOMException;
        req.onerror?.(new Event('error'));
      }
    });
    return req;
  }

  return {
    open(name: string) {
      let dbStores = databases.get(name);
      const isNew = !dbStores;
      if (!dbStores) {
        dbStores = new Map();
        databases.set(name, dbStores);
      }

      const openReq = {
        result: null as unknown as IDBDatabase,
        error: null,
        transaction: null as unknown as IDBTransaction,
        onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
      } as unknown as IDBOpenDBRequest;

      const storeIndexes = new Map<string, Set<string>>();

      function getStoreMap(storeName: string): Map<string, Record<string, unknown>> {
        let map = dbStores!.get(storeName);
        if (!map) {
          map = new Map();
          dbStores!.set(storeName, map);
        }
        return map;
      }

      function createObjectStoreApi(storeName: string): IDBObjectStore {
        const indexSet = storeIndexes.get(storeName) ?? new Set<string>();
        storeIndexes.set(storeName, indexSet);

        return {
          indexNames: {
            contains: (idxName: string) => indexSet.has(idxName),
          } as unknown as DOMStringList,
          createIndex(idxName: string) {
            indexSet.add(idxName);
            return {} as IDBIndex;
          },
          put(value: Record<string, unknown>) {
            return makeRequest(() => {
              const key = String(value.id);
              getStoreMap(storeName).set(key, {...value});
              return key;
            });
          },
          get(key: string) {
            return makeRequest(() => getStoreMap(storeName).get(String(key)));
          },
          delete(key: string) {
            return makeRequest(() => {
              getStoreMap(storeName).delete(String(key));
              return undefined;
            });
          },
          index(idxName: string) {
            return {
              getAll(query: string) {
                return makeRequest(() =>
                  Array.from(getStoreMap(storeName).values()).filter(
                    (row) => row[idxName] === query
                  )
                );
              },
            } as unknown as IDBIndex;
          },
        } as unknown as IDBObjectStore;
      }

      const dbApi = {
        objectStoreNames: {
          contains: (storeName: string) => dbStores!.has(storeName),
        } as unknown as DOMStringList,
        createObjectStore(storeName: string) {
          getStoreMap(storeName);
          return createObjectStoreApi(storeName);
        },
        transaction(storeNames: string | string[]) {
          const defaultStore = Array.isArray(storeNames) ? storeNames[0] : storeNames;
          const tx = {
            error: null,
            oncomplete: null as ((ev: Event) => void) | null,
            onerror: null as ((ev: Event) => void) | null,
            onabort: null as ((ev: Event) => void) | null,
            objectStore: (nameToOpen: string) => createObjectStoreApi(nameToOpen || defaultStore),
          } as unknown as IDBTransaction;

          setTimeout(() => {
            tx.oncomplete?.(new Event('complete'));
          }, 0);
          return tx;
        },
        close() {
          // no-op
        },
      } as unknown as IDBDatabase;

      queueMicrotask(() => {
        (openReq as unknown as {result: IDBDatabase}).result = dbApi;
        if (isNew) {
          openReq.onupgradeneeded?.(new Event('upgradeneeded') as IDBVersionChangeEvent);
        }
        openReq.onsuccess?.(new Event('success'));
      });

      return openReq;
    },
  } as unknown as IDBFactory;
}

test('Dual Format Recording defaults to OFF and preserves all existing defaults untouched', () => {
  assert.equal(DEFAULT_STUDIO_CONFIG.dualFormatRecording?.enabled, false);
  assert.equal(DEFAULT_STUDIO_CONFIG.dualFormatRecording?.format, '16:9');
  assert.equal(DEFAULT_STUDIO_CONFIG.dualFormatRecording?.quality, '1080p');
  assert.equal(DEFAULT_STUDIO_CONFIG.dualFormatRecording?.minFps, 30);

  // Existing App Settings remain completely untouched
  assert.equal(DEFAULT_SETTINGS.resolution, '1080p');
  assert.equal(DEFAULT_SETTINGS.videoQuality, 'High (HD)');
  assert.equal(DEFAULT_SETTINGS.cameraOrientation, 'Portrait (9:16)');
  assert.equal(DEFAULT_SETTINGS.autoRecordLocalCopy, true);
});

test('LiveStudioScreen renders cleanly with toggle OFF and reveals 16:9 Dual Format settings when ON', () => {
  const offConfig: StudioConfig = {
    ...DEFAULT_STUDIO_CONFIG,
    aspectRatio: '9:16',
    dualFormatRecording: {
      enabled: false,
      format: '16:9',
      quality: '1080p',
      minFps: 30,
    },
  };

  const htmlOff = renderToStaticMarkup(
    <LiveStudioScreen
      config={offConfig}
      platforms={DEFAULT_PLATFORMS}
      mediaStream={null}
      cameraError={null}
      isAcquiringCamera={false}
      eligibility={null}
      isCheckingEligibility={false}
      isGoogleSignedIn={true}
      onRetryCamera={() => {}}
      onRefreshEligibility={() => {}}
      onUpdateConfig={() => {}}
      onOpenConnectFlow={() => {}}
      onStartLiveConfirmed={async () => null}
    />
  );

  assert.match(htmlOff, /Dual Format Recording \(16:9\)/);
  assert.match(htmlOff, /aria-checked="false"/);
  assert.doesNotMatch(htmlOff, /Recording Format/);
  assert.doesNotMatch(htmlOff, /Please set your camera to Landscape\./);

  const onConfig: StudioConfig = {
    ...offConfig,
    dualFormatRecording: {
      enabled: true,
      format: '16:9',
      quality: '1080p',
      minFps: 30,
    },
  };

  const htmlOn = renderToStaticMarkup(
    <LiveStudioScreen
      config={onConfig}
      platforms={DEFAULT_PLATFORMS}
      mediaStream={null}
      cameraError={null}
      isAcquiringCamera={false}
      eligibility={null}
      isCheckingEligibility={false}
      isGoogleSignedIn={true}
      onRetryCamera={() => {}}
      onRefreshEligibility={() => {}}
      onUpdateConfig={() => {}}
      onOpenConnectFlow={() => {}}
      onStartLiveConfirmed={async () => null}
    />
  );

  assert.match(htmlOn, /aria-checked="true"/);
  assert.match(htmlOn, /Recording Format/);
  assert.match(htmlOn, /16:9 \(Landscape\)/);
  assert.match(htmlOn, /1080p \(FHD\)/);
  assert.match(htmlOn, /30 FPS \(Min\)/);
  assert.match(htmlOn, /JEENEX LIVE \(App\)/);
  assert.match(htmlOn, /Live will stream in 9:16 \(Portrait\)\./);
  assert.match(htmlOn, /Full video will record in 16:9 \(Landscape\)\./);
  assert.match(htmlOn, /You can download it from Recordings\./);
});

test('isCameraInPortraitOrientation detects portrait sensors, screen orientations, and narrow portrait mobile screens', () => {
  assert.equal(
    isCameraInPortraitOrientation({videoWidth: 1080, videoHeight: 1920}),
    true
  );
  assert.equal(
    isCameraInPortraitOrientation({videoWidth: 1920, videoHeight: 1080}),
    false
  );
  assert.equal(
    isCameraInPortraitOrientation({screenOrientationType: 'portrait-primary'}),
    true
  );
  assert.equal(
    isCameraInPortraitOrientation({screenOrientationType: 'landscape-primary'}),
    false
  );
  assert.equal(
    isCameraInPortraitOrientation({viewportWidth: 390, viewportHeight: 844}),
    true
  );
  assert.equal(
    isCameraInPortraitOrientation({viewportWidth: 844, viewportHeight: 390}),
    false
  );
});

test('detectDualRecordingCapability and createDualFormatRecorderController fail gracefully without interrupting live broadcast', async () => {
  const noRecorderCap = detectDualRecordingCapability({
    hasMediaRecorder: false,
    requestedQuality: '1080p',
    requestedMinFps: 30,
  });
  assert.equal(noRecorderCap.supported, false);
  assert.match(noRecorderCap.reason ?? '', /MediaRecorder/i);

  const noCodecCap = detectDualRecordingCapability({
    hasMediaRecorder: true,
    supportedMimeType: null,
  });
  assert.equal(noCodecCap.supported, false);
  assert.match(noCodecCap.reason ?? '', /codec/i);

  const hd1080Cap = detectDualRecordingCapability({
    hasMediaRecorder: true,
    supportedMimeType: 'video/webm;codecs=vp9,opus',
    requestedQuality: '1080p',
    requestedMinFps: 30,
    videoTrack: {
      getSettings: () => ({width: 1920, height: 1080, frameRate: 30}),
    } as unknown as MediaStreamTrack,
  });
  assert.equal(hd1080Cap.supported, true);
  assert.equal(hd1080Cap.targetWidth, 1920);
  assert.equal(hd1080Cap.targetHeight, 1080);
  assert.equal(hd1080Cap.resolutionLabel, '1080p');
  assert.equal(hd1080Cap.targetFps, 30);

  const stepDown720Cap = detectDualRecordingCapability({
    hasMediaRecorder: true,
    supportedMimeType: 'video/webm',
    requestedQuality: '1080p',
    requestedMinFps: 30,
    videoTrack: {
      getSettings: () => ({width: 960, height: 540, frameRate: 30}),
    } as unknown as MediaStreamTrack,
  });
  assert.equal(stepDown720Cap.supported, true);
  assert.equal(stepDown720Cap.resolutionLabel, '720p');
  assert.equal(stepDown720Cap.targetWidth, 1280);
  assert.equal(stepDown720Cap.targetHeight, 720);

  let errorCaptured: string | null = null;
  const fakeStream = {
    getVideoTracks: () => [],
    getAudioTracks: () => [],
  } as unknown as MediaStream;

  const ctrl = createDualFormatRecorderController({
    sourceStream: fakeStream,
    requestedQuality: '1080p',
    minFps: 30,
    initialFacing: 'front',
    initialCameraEnabled: true,
    onError: (msg) => {
      errorCaptured = msg;
    },
  });

  assert.equal(ctrl.isActive(), false);
  assert.ok(errorCaptured);
  const res = await ctrl.stopAndFinalize();
  assert.equal(res.ok, false);
});

test('recordingsLibraryStorage saves finalized 16:9 videos, lists them, preserves original blob, renames, estimates quota, and deletes cleanly', async () => {
  const idb = createMockRecordingsIndexedDbFactory();
  const payloadBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const rawBlob = new Blob([payloadBytes], {type: 'video/webm'});

  assert.equal(
    sanitizeDownloadFileName('Aaj ki Healthy Recipe!', 'video/webm'),
    'Aaj_ki_Healthy_Recipe_16x9.webm'
  );
  assert.equal(
    sanitizeDownloadFileName('Live Master', 'video/mp4'),
    'Live_Master_16x9.mp4'
  );

  // Empty blobs must fail safely instead of producing broken downloads
  const emptyRes = await saveFinalizedRecording(
    {
      meta: {
        id: 'rec_empty',
        userId: 'creator_1',
        sessionId: 'sess_0',
        title: 'Empty',
        createdAt: '2026-12-18T10:00:00.000Z',
        durationSeconds: 10,
        fileSizeBytes: 0,
        format: '16:9',
        resolutionLabel: '1080p',
        width: 1920,
        height: 1080,
        fps: 30,
        mimeType: 'video/webm',
        fileName: 'Empty_16x9.webm',
        status: 'saved',
        liveStreamAspectRatio: '9:16',
        thumbnailDataUrl: null,
        errorMessage: null,
      },
      blob: new Blob([], {type: 'video/webm'}),
    },
    {indexedDbFactory: idb}
  );
  assert.equal(emptyRes.ok, false);

  const meta: LocalRecordingItem = {
    id: 'rec_1',
    userId: 'creator_1',
    sessionId: 'sess_1',
    title: 'Aaj ki Healthy Recipe',
    createdAt: '2026-12-18T10:02:00.000Z',
    durationSeconds: 2538,
    fileSizeBytes: 8,
    format: '16:9',
    resolutionLabel: '1080p',
    width: 1920,
    height: 1080,
    fps: 30,
    mimeType: 'video/webm',
    fileName: 'Aaj_ki_Healthy_Recipe_16x9.webm',
    status: 'saved',
    liveStreamAspectRatio: '9:16',
    thumbnailDataUrl: 'data:image/jpeg;base64,/9j/',
    errorMessage: null,
  };

  const saved = await saveFinalizedRecording(
    {meta, blob: rawBlob},
    {indexedDbFactory: idb, nowIso: '2026-12-18T10:45:00.000Z'}
  );
  assert.equal(saved.ok, true);

  const listed = await listUserRecordings('creator_1', {indexedDbFactory: idb});
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.id, 'rec_1');
  assert.equal(listed[0]?.status, 'saved');
  assert.equal(listed[0]?.format, '16:9');

  // Cross-user isolation check
  assert.equal((await listUserRecordings('other_user', {indexedDbFactory: idb})).length, 0);
  assert.equal(await getRecordingBlob('rec_1', 'other_user', {indexedDbFactory: idb}), null);

  // Original raw blob retrieval
  const fetchedBlob = await getRecordingBlob('rec_1', 'creator_1', {indexedDbFactory: idb});
  assert.ok(fetchedBlob);
  assert.equal(fetchedBlob.size, 8);
  assert.equal(fetchedBlob.type, 'video/webm');

  // Rename updates title & download filename
  const renamed = await renameRecording('rec_1', 'creator_1', 'High Protein Dinner', {
    indexedDbFactory: idb,
  });
  assert.ok(renamed);
  assert.equal(renamed.title, 'High Protein Dinner');
  assert.equal(renamed.fileName, 'High_Protein_Dinner_16x9.webm');

  // Storage usage estimation
  const estimate = await getRecordingsStorageEstimate('creator_1', {indexedDbFactory: idb});
  assert.equal(estimate.supported, true);
  assert.equal(estimate.recordingCount, 1);
  assert.equal(estimate.usedByUserBytes, 8);

  // Delete removes both metadata and blob
  const deleted = await deleteRecording('rec_1', 'creator_1', {indexedDbFactory: idb});
  assert.equal(deleted, true);
  assert.equal((await listUserRecordings('creator_1', {indexedDbFactory: idb})).length, 0);
  assert.equal(await getRecordingBlob('rec_1', 'creator_1', {indexedDbFactory: idb}), null);
});

test('ActiveBroadcastScreen, LiveCompletedScreen, and RecordingsScreen render Dual Format Recording HUD, saved notice, and library controls cleanly', () => {
  const broadcastHtmlOff = renderToStaticMarkup(
    <ActiveBroadcastScreen
      config={DEFAULT_STUDIO_CONFIG}
      platforms={DEFAULT_PLATFORMS}
      mediaStream={null}
      liveSession={null}
      wsState="streaming"
      wsChunksSent={10}
      wsErrorMessage={null}
      isFlippingCamera={false}
      overlayEnabled={false}
      overlayText=""
      captionEnabled={false}
      captionLanguage="hi"
      captionTextSize="md"
      captionStyle="orange"
      captionText=""
      captionStatus="idle"
      captionError={null}
      liveComments={[]}
      chatAvailability={null}
      isRefreshingComments={false}
      onFlipCamera={() => {}}
      onToggleCamera={() => {}}
      onToggleMic={() => {}}
      onToggleOverlay={() => {}}
      onChangeOverlayText={() => {}}
      onToggleCaption={() => {}}
      onChangeCaptionLanguage={() => {}}
      onChangeCaptionTextSize={() => {}}
      onChangeCaptionStyle={() => {}}
      onRefreshComments={() => {}}
      onSendComment={async () => ({})}
      onStopConfirmed={async () => {}}
    />
  );
  assert.doesNotMatch(broadcastHtmlOff, /REC 16:9/);

  const broadcastHtmlOn = renderToStaticMarkup(
    <ActiveBroadcastScreen
      config={{...DEFAULT_STUDIO_CONFIG, aspectRatio: '9:16'}}
      platforms={DEFAULT_PLATFORMS}
      mediaStream={null}
      liveSession={null}
      wsState="streaming"
      wsChunksSent={10}
      wsErrorMessage={null}
      isFlippingCamera={false}
      overlayEnabled={false}
      overlayText=""
      captionEnabled={false}
      captionLanguage="hi"
      captionTextSize="md"
      captionStyle="orange"
      captionText=""
      captionStatus="idle"
      captionError={null}
      liveComments={[]}
      chatAvailability={null}
      isRefreshingComments={false}
      dualRecordingActive={true}
      dualRecordingLabel="REC 16:9 · 1080p · 30 FPS"
      dualRecordingError={null}
      onFlipCamera={() => {}}
      onToggleCamera={() => {}}
      onToggleMic={() => {}}
      onToggleOverlay={() => {}}
      onChangeOverlayText={() => {}}
      onToggleCaption={() => {}}
      onChangeCaptionLanguage={() => {}}
      onChangeCaptionTextSize={() => {}}
      onChangeCaptionStyle={() => {}}
      onRefreshComments={() => {}}
      onSendComment={async () => ({})}
      onStopConfirmed={async () => {}}
    />
  );
  assert.match(broadcastHtmlOn, /REC 16:9 · 1080p · 30 FPS/);

  const savedRec: LocalRecordingItem = {
    id: 'rec_done_1',
    userId: 'user_1',
    sessionId: 'sess_done_1',
    title: 'Aaj ki Healthy Recipe',
    createdAt: '2026-12-18T10:02:00.000Z',
    durationSeconds: 620,
    fileSizeBytes: 5_242_880,
    format: '16:9',
    resolutionLabel: '1080p',
    width: 1920,
    height: 1080,
    fps: 30,
    mimeType: 'video/webm',
    fileName: 'Aaj_ki_Healthy_Recipe_16x9.webm',
    status: 'saved',
    liveStreamAspectRatio: '9:16',
    thumbnailDataUrl: null,
    errorMessage: null,
  };

  const completedHtml = renderToStaticMarkup(
    <LiveCompletedScreen
      userId="user_1"
      context={{
        sessionId: 'sess_done_1',
        title: 'Aaj ki Healthy Recipe',
        description: 'Live stream description',
        durationSeconds: 620,
        selectedPlatforms: {youtube: true, facebook: true, instagram: false},
        sampleStats: {views: 100, likes: 10, comments: 5},
      }}
      platforms={DEFAULT_PLATFORMS}
      savedDualRecording={savedRec}
      onOpenConnectFlow={() => {}}
      onJobSaved={() => {}}
      onSaveForLaterAndExit={() => {}}
      onNavigate={() => {}}
      onNotify={() => {}}
    />
  );
  assert.match(completedHtml, /Full 16:9 Recording Saved:/);
  assert.match(completedHtml, /not auto-published/);
  assert.match(completedHtml, /Open Recordings \(16:9\)/);

  const recordingsHtml = renderToStaticMarkup(
    <RecordingsScreen
      userId="user_1"
      dualFormatEnabled={true}
      liveHistory={[]}
      onNavigate={() => {}}
      onNotify={() => {}}
    />
  );
  assert.match(recordingsHtml, /Recordings/);
  assert.match(recordingsHtml, /All Recordings/);
  assert.match(recordingsHtml, /Live Recordings \(9:16\)/);
  assert.match(recordingsHtml, /Full Videos \(16:9\)/);
  assert.match(recordingsHtml, /Live Streamed: 9:16 \(Portrait\)/);
  assert.match(recordingsHtml, /Full Video Saved: 16:9 \(Landscape\)/);
  // Before a saved video blob is finalized & loaded, Download (16:9) button must NOT appear
  assert.doesNotMatch(recordingsHtml, /Download \(16:9\)/);
});

test('flipCamera preserves 16:9 capture constraints when Dual Format captureAspectRatio is 16:9 (including fallback)', async () => {
  const originalNavigator = globalThis.navigator;
  const capturedConstraints: MediaStreamConstraints[] = [];
  let callIndex = 0;

  const makeMockTrack = (id: string) =>
    ({
      id,
      kind: 'video',
      enabled: true,
      readyState: 'live',
      getSettings: () => ({deviceId: id, width: 1920, height: 1080}),
      stop: () => undefined,
    }) as unknown as MediaStreamTrack;

  const makeMockStream = (track: MediaStreamTrack) =>
    ({
      tracks: [track],
      getVideoTracks() {
        return this.tracks;
      },
      getAudioTracks: () => [],
      getTracks() {
        return this.tracks;
      },
      removeTrack(t: MediaStreamTrack) {
        this.tracks = this.tracks.filter((item: MediaStreamTrack) => item !== t);
      },
      addTrack(t: MediaStreamTrack) {
        this.tracks.push(t);
      },
    }) as unknown as MediaStream;

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        enumerateDevices: async () => [
          {kind: 'videoinput', deviceId: 'cam_front'},
          {kind: 'videoinput', deviceId: 'cam_back'},
        ],
        getUserMedia: async (constraints: MediaStreamConstraints) => {
          capturedConstraints.push(constraints);
          callIndex += 1;
          // Fail the first exact facingMode call to also verify the fallback branch preserves aspectRatio
          if (callIndex === 1) {
            throw new Error('exact facingMode not supported');
          }
          return makeMockStream(makeMockTrack(`cam_${callIndex}`));
        },
      },
    },
  });

  try {
    const dualSourceStream = makeMockStream(makeMockTrack('cam_front'));
    const dualController = createLiveCompositeController({
      sourceStream: dualSourceStream,
      resolution: '1080p',
      aspectRatio: '9:16',
      captureAspectRatio: '16:9',
      initialState: {
        cameraEnabled: true,
        micEnabled: true,
        facing: 'front',
        overlayEnabled: false,
        overlayText: '',
        captionEnabled: false,
        captionText: '',
        captionLanguage: 'en',
        captionTextSize: 'md',
        captionStyle: 'orange',
      },
    });

    await dualController.flipCamera('back');
    assert.equal(capturedConstraints.length, 2);
    for (const c of capturedConstraints) {
      const video = c.video as MediaTrackConstraints;
      assert.deepEqual(video.width, {ideal: 1920});
      assert.deepEqual(video.height, {ideal: 1080});
      assert.deepEqual(video.aspectRatio, {ideal: 16 / 9});
    }

    // Without captureAspectRatio (Dual Format OFF), existing 9:16 flip behavior is preserved
    capturedConstraints.length = 0;
    const standardStream = makeMockStream(makeMockTrack('cam_front'));
    const standardController = createLiveCompositeController({
      sourceStream: standardStream,
      resolution: '1080p',
      aspectRatio: '9:16',
      initialState: {
        cameraEnabled: true,
        micEnabled: true,
        facing: 'front',
        overlayEnabled: false,
        overlayText: '',
        captionEnabled: false,
        captionText: '',
        captionLanguage: 'en',
        captionTextSize: 'md',
        captionStyle: 'orange',
      },
    });

    await standardController.flipCamera('back');
    const standardVideo = capturedConstraints[0]?.video as MediaTrackConstraints;
    assert.deepEqual(standardVideo.width, {ideal: 1080});
    assert.deepEqual(standardVideo.height, {ideal: 1920});
    assert.deepEqual(standardVideo.aspectRatio, {ideal: 9 / 16});
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: originalNavigator,
    });
  }
});

test('dualFormatRecorder does not mirror recorded 16:9 canvas frames while UI preview keeps front mirror', () => {
  const recorderSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/services/dualFormatRecorder.ts'),
    'utf8'
  );
  assert.doesNotMatch(recorderSrc, /scale\(-1,\s*1\)/);

  const studioSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/screens/LiveStudioScreen.tsx'),
    'utf8'
  );
  assert.match(studioSrc, /config\.cameraFacing === 'front' \? '-scale-x-100' : ''/);

  const broadcastSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/screens/ActiveBroadcastScreen.tsx'),
    'utf8'
  );
  assert.match(broadcastSrc, /config\.cameraFacing === 'front' \? '-scale-x-100' : ''/);
});

test('computeCoverCropRect fills 9:16 and 16:9 frames without distortion or black bars', () => {
  // 16:9 camera -> 9:16 live output: centered horizontal crop
  const crop16to9 = computeCoverCropRect(1920, 1080, 1080, 1920);
  assert.equal(crop16to9.sy, 0);
  assert.equal(crop16to9.sh, 1080);
  assert.ok(Math.abs(crop16to9.sw - 607.5) < 0.01);
  assert.ok(Math.abs(crop16to9.sx - 656.25) < 0.01);
  assert.ok(Math.abs(crop16to9.sw / crop16to9.sh - 9 / 16) < 0.001);

  // Matching 9:16 camera -> 9:16 live output: zero crop
  assert.deepEqual(computeCoverCropRect(1080, 1920, 1080, 1920), {
    sx: 0,
    sy: 0,
    sw: 1080,
    sh: 1920,
  });

  // 4:3 camera -> 9:16 live output: centered horizontal crop
  const crop43to916 = computeCoverCropRect(1440, 1080, 720, 1280);
  assert.ok(Math.abs(crop43to916.sw / crop43to916.sh - 9 / 16) < 0.001);
  assert.equal(crop43to916.sy, 0);
  assert.equal(crop43to916.sh, 1080);

  // 9:16 camera -> 16:9 output: centered vertical crop
  const crop9to16 = computeCoverCropRect(1080, 1920, 1920, 1080);
  assert.equal(crop9to16.sx, 0);
  assert.equal(crop9to16.sw, 1080);
  assert.ok(Math.abs(crop9to16.sw / crop9to16.sh - 16 / 9) < 0.001);

  // Exact geometric framing overlay and responsive portrait monitor
  const studioSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/screens/LiveStudioScreen.tsx'),
    'utf8'
  );
  assert.match(studioSrc, /h-full aspect-\[9\/16\] max-w-full/);
  const broadcastSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/screens/ActiveBroadcastScreen.tsx'),
    'utf8'
  );
  assert.match(broadcastSrc, /aspect-\[9\/16\] h-\[min\(68dvh,533px\)\]/);
});

test('isCameraInPortraitOrientation never shows false warning when device viewport or screen orientation is landscape', () => {
  // Portrait camera buffer while browser viewport is physically landscape -> MUST be false
  assert.equal(
    isCameraInPortraitOrientation({
      videoWidth: 1080,
      videoHeight: 1920,
      viewportWidth: 844,
      viewportHeight: 390,
      screenOrientationType: 'landscape-primary',
    }),
    false
  );
  // Stale portrait orientationType while viewport is already landscape -> MUST be false
  assert.equal(
    isCameraInPortraitOrientation({
      videoWidth: 720,
      videoHeight: 1280,
      viewportWidth: 915,
      viewportHeight: 412,
      screenOrientationType: 'portrait-primary',
    }),
    false
  );
  // Landscape orientationType with portrait camera buffer -> MUST be false
  assert.equal(
    isCameraInPortraitOrientation({
      videoWidth: 720,
      videoHeight: 1280,
      screenOrientationType: 'landscape-secondary',
    }),
    false
  );
  // True portrait viewport and portrait orientation -> MUST be true
  assert.equal(
    isCameraInPortraitOrientation({
      videoWidth: 1920,
      videoHeight: 1080,
      viewportWidth: 390,
      viewportHeight: 844,
      screenOrientationType: 'portrait-primary',
    }),
    true
  );

  // Confirm orientation listeners include screen.orientation and visualViewport
  for (const relPath of [
    'src/screens/LiveStudioScreen.tsx',
    'src/screens/ActiveBroadcastScreen.tsx',
  ]) {
    const src = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
    assert.match(src, /screenOrient\?\.addEventListener\?\.\('change'/);
    assert.match(src, /window\.visualViewport\?\.addEventListener\('resize'/);
  }
});

test('backend Dockerfile verifies FFmpeg RTMPS, TLS, FLV, tee, libx264, and AAC support at build time', () => {
  const dockerfile = fs.readFileSync(
    path.join(process.cwd(), 'backend/Dockerfile'),
    'utf8'
  );
  assert.match(dockerfile, /apt-get install -y --no-install-recommends ffmpeg ca-certificates/);
  assert.match(dockerfile, /update-ca-certificates/);
  assert.match(dockerfile, /ffmpeg -hide_banner -protocols \| grep -qw rtmps/);
  assert.match(dockerfile, /ffmpeg -hide_banner -protocols \| grep -qw tls/);
  assert.match(dockerfile, /ffmpeg -hide_banner -muxers \| grep -qw flv/);
  assert.match(dockerfile, /ffmpeg -hide_banner -muxers \| grep -qw tee/);
  assert.match(dockerfile, /ffmpeg -hide_banner -encoders \| grep -qw libx264/);
  assert.match(dockerfile, /ffmpeg -hide_banner -encoders \| grep -qw aac/);
});

test('AndroidManifest unlocks orientation and orientation detection honors landscape rotation angles', () => {
  const manifest = fs.readFileSync(
    path.join(process.cwd(), 'android/app/src/main/AndroidManifest.xml'),
    'utf8'
  );
  assert.doesNotMatch(manifest, /android:screenOrientation="portrait"/);
  assert.match(manifest, /android:screenOrientation="unspecified"/);

  for (const angle of [90, -90, 270]) {
    assert.equal(
      isCameraInPortraitOrientation({
        videoWidth: 720,
        videoHeight: 1280,
        viewportWidth: 400,
        viewportHeight: 800,
        screenOrientationType: 'portrait-primary',
        screenOrientationAngle: angle,
      }),
      false
    );
  }

  for (const relPath of [
    'src/screens/LiveStudioScreen.tsx',
    'src/screens/ActiveBroadcastScreen.tsx',
  ]) {
    const src = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
    assert.match(src, /screenOrientationAngle:\s*viewportDims\.orientationAngle/);
    assert.match(src, /landscapeMedia\?\.addEventListener\?\.\('change'/);
  }
});

test('Live pipeline configures ultra-low latency across YouTube API, FFmpeg relay, and MediaRecorder', () => {
  const ytSrc = fs.readFileSync(
    path.join(process.cwd(), 'backend/src/services/live/youtubeLiveService.ts'),
    'utf8'
  );
  assert.match(ytSrc, /latencyPreference:\s*'ultraLow'/);

  const ffmpegSrc = fs.readFileSync(
    path.join(process.cwd(), 'backend/src/services/live/ffmpegRelayService.ts'),
    'utf8'
  );
  assert.match(ffmpegSrc, /'\+genpts'/);
  assert.doesNotMatch(ffmpegSrc, /\+genpts\+nobuffer/);
  assert.match(ffmpegSrc, /const bufSize = clampedBitrate;/);
  assert.match(ffmpegSrc, /'-probesize',\s*'512k'/);
  assert.match(ffmpegSrc, /'-analyzeduration',\s*'1000000'/);
  assert.match(ffmpegSrc, /'-max_delay',\s*'0'/);
  assert.match(ffmpegSrc, /'-preset',\s*'superfast'/);
  assert.match(ffmpegSrc, /'-bf',\s*'0'/);
  assert.match(ffmpegSrc, /'-fps_mode',\s*'cfr'/);
  assert.match(ffmpegSrc, /'-flush_packets',\s*'1'/);
  assert.match(ffmpegSrc, /backlogBytes > 1_048_576/);

  const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.match(appSrc, /stream:\s*outgoingBroadcastStream/);
  assert.match(appSrc, /timesliceMs:\s*liveProfile\.timesliceMs/);
});

test('Dual Format enables 9:16 composite broadcast output and keeps hidden video element mounted on Android WebView', () => {
  const studioSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/screens/LiveStudioScreen.tsx'),
    'utf8'
  );
  assert.match(studioSrc, /aspectRatio:\s*nextEnabled \? '9:16' : config\.aspectRatio/);

  const captureSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/services/liveMediaCapture.ts'),
    'utf8'
  );
  assert.match(captureSrc, /document\.body\.appendChild\(videoElement\)/);
  assert.match(captureSrc, /videoElement\.addEventListener\('loadeddata',\s*handleVideoFrameReady\)/);
  assert.match(captureSrc, /videoElement\.addEventListener\('playing',\s*handleVideoFrameReady\)/);
  assert.match(captureSrc, /videoElement\.remove\(\)/);
});

test('Android WebView uses adaptive 720p/24fps/500ms profile while desktop stays 1080p/30fps/250ms and Dual Format stays 720p/24fps on Android', () => {
  assert.equal(
    isAndroidWebViewRuntime(
      'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36'
    ),
    true
  );
  assert.equal(
    isAndroidWebViewRuntime(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    ),
    false
  );

  const android916 = resolveAdaptiveLiveProcessingProfile({
    resolution: '1080p',
    aspectRatio: '9:16',
    isAndroidWebView: true,
  });
  assert.equal(android916.effectiveResolution, '720p');
  assert.equal(android916.width, 720);
  assert.equal(android916.height, 1280);
  assert.equal(android916.videoBitsPerSecond, 2_200_000);
  assert.equal(android916.targetFps, 24);
  assert.equal(android916.timesliceMs, 500);
  assert.equal(android916.isAndroidAdaptive, true);

  const android480 = resolveAdaptiveLiveProcessingProfile({
    resolution: '480p',
    aspectRatio: '9:16',
    isAndroidWebView: true,
  });
  assert.equal(android480.effectiveResolution, '480p');
  assert.equal(android480.width, 480);
  assert.equal(android480.height, 854);

  const desktop916 = resolveAdaptiveLiveProcessingProfile({
    resolution: '1080p',
    aspectRatio: '9:16',
    isAndroidWebView: false,
  });
  assert.equal(desktop916.effectiveResolution, '1080p');
  assert.equal(desktop916.width, 1080);
  assert.equal(desktop916.height, 1920);
  assert.equal(desktop916.videoBitsPerSecond, 3_500_000);
  assert.equal(desktop916.targetFps, 30);
  assert.equal(desktop916.timesliceMs, 250);
  assert.equal(desktop916.isAndroidAdaptive, false);

  const androidDual = detectDualRecordingCapability({
    hasMediaRecorder: true,
    supportedMimeType: 'video/webm;codecs=vp8,opus',
    requestedQuality: '1080p',
    requestedMinFps: 30,
    isAndroidWebView: true,
    videoTrack: {
      getSettings: () => ({width: 1920, height: 1080, frameRate: 30}),
    } as unknown as MediaStreamTrack,
  });
  assert.equal(androidDual.resolutionLabel, '720p');
  assert.equal(androidDual.targetWidth, 1280);
  assert.equal(androidDual.targetHeight, 720);
  assert.equal(androidDual.targetFps, 24);
  assert.equal(androidDual.videoBitsPerSecond, 2_500_000);
});

test('WebSocket backpressure bounds queued chunks with hysteresis and always preserves WebM header chunk', () => {
  // Header chunk is always sent
  assert.equal(
    evaluateLiveWsBackpressure({
      bufferedAmount: LIVE_WS_BACKPRESSURE_CRITICAL_BYTES + 1000,
      isThrottled: true,
      isHeaderChunk: true,
    }).shouldSend,
    true
  );

  // Normal state
  assert.deepEqual(
    evaluateLiveWsBackpressure({bufferedAmount: 100_000, isThrottled: false}),
    {shouldSend: true, nextThrottled: false, level: 'ok'}
  );

  // High-water triggers throttling
  assert.deepEqual(
    evaluateLiveWsBackpressure({
      bufferedAmount: LIVE_WS_BACKPRESSURE_HIGH_WATER_BYTES,
      isThrottled: false,
    }),
    {shouldSend: false, nextThrottled: true, level: 'throttled'}
  );

  // Hysteresis keeps throttling until drained to low-water
  assert.deepEqual(
    evaluateLiveWsBackpressure({
      bufferedAmount: LIVE_WS_BACKPRESSURE_LOW_WATER_BYTES + 1,
      isThrottled: true,
    }),
    {shouldSend: false, nextThrottled: true, level: 'throttled'}
  );
  assert.deepEqual(
    evaluateLiveWsBackpressure({
      bufferedAmount: LIVE_WS_BACKPRESSURE_LOW_WATER_BYTES,
      isThrottled: true,
    }),
    {shouldSend: true, nextThrottled: false, level: 'ok'}
  );

  // Critical threshold
  assert.deepEqual(
    evaluateLiveWsBackpressure({
      bufferedAmount: LIVE_WS_BACKPRESSURE_CRITICAL_BYTES,
      isThrottled: false,
    }),
    {shouldSend: false, nextThrottled: true, level: 'critical'}
  );
});

test('Android stability safeguards: rAF loops, throttled chunk UI updates, shared video element, temp IDB spill, and MainActivity renderer recovery', () => {
  const captureSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/services/liveMediaCapture.ts'),
    'utf8'
  );
  assert.doesNotMatch(captureSrc, /setInterval\(renderFrame/);
  assert.match(captureSrc, /window\.requestAnimationFrame/);
  assert.match(captureSrc, /getSourceVideoElement:\s*\(\)\s*=>\s*videoElement/);
  assert.match(captureSrc, /LIVE_RECORDER_ANDROID_MIME_CANDIDATES/);

  const dualSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/services/dualFormatRecorder.ts'),
    'utf8'
  );
  assert.doesNotMatch(dualSrc, /setInterval\(drawFullLandscapeFrame/);
  assert.match(dualSrc, /window\.requestAnimationFrame/);
  assert.match(dualSrc, /jeenex_live_temp_chunks_v1/);
  assert.match(dualSrc, /sharedVideoElement/);
  assert.match(dualSrc, /if \(!usesSharedVideoElement\)/);

  const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.match(appSrc, /evaluateLiveWsBackpressure/);
  assert.match(appSrc, /liveWsChunksSentRef/);
  assert.match(appSrc, />= 2000/);
  assert.match(appSrc, /sharedVideoElement:\s*compositeController\.getSourceVideoElement\?\.\(\)\s*\?\?\s*null/);

  const mainActivity = fs.readFileSync(
    path.join(process.cwd(), 'android/app/src/main/java/tech/jeenex/live/MainActivity.java'),
    'utf8'
  );
  assert.match(mainActivity, /bridge\.addWebViewListener/);
  assert.match(mainActivity, /onRenderProcessGone/);
  assert.match(mainActivity, /return true;/);
  assert.match(mainActivity, /Reload Studio/);
});


