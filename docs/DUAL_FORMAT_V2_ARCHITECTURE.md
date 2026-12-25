# JEENEX LIVE – Dual Format 2.0 Architecture Blueprint

> **Status:** Scaffold & Contract Preparation Complete (Feature Flags OFF by Default)  
> **Production Impact:** None today — active streaming continues using the existing pipeline until phased rollout and physical Android verification are complete.

---

## 1. Architecture Diagram

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                   FRONTEND / ANDROID (React + Vite + Capacitor)            │
│                                                                            │
│   [ 16:9 Camera + Mic ]                                                    │
│            │                                                               │
│            ▼                                                               │
│   Single MediaRecorder (NO 9:16 Canvas crop, NO 2nd MediaRecorder)         │
│   + Orientation Reporting + Backpressure Guard (ws.bufferedAmount)         │
└────────────┬───────────────────────────────────────────────────────────────┘
             │
             │  SINGLE WebSocket Ingest Stream (signed single-use ticket)
             │  Endpoint: wss://<backend>/api/v1/live/v2/ws
             ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                BACKEND NODE.JS / DOCKER (Render Web Service)               │
│                                                                            │
│   Ingest Receiver ──► Backpressure Monitor ──► Session & Lifecycle Mgr     │
│                                                       │                    │
│                                                       ▼                    │
│                             ┌───────────────────────────────────────────┐  │
│                             │     ONE MANAGED FFMPEG PROCESS (pipe:0)   │  │
│                             └───────────┬───────────────────┬───────────┘  │
│                                         │                   │              │
│                   OUTPUT A (-map 0:v,a) │                   │ OUTPUT B     │
│                 Stream Copy Preferred   │                   │ (-map 0:v,a) │
│                                         ▼                   ▼              │
│                            ┌──────────────────┐  ┌──────────────────────┐  │
│                            │  Temp .mkv File  │  │ scale+crop 720×1280  │  │
│                            │ (crash-resilient │  │ libx264 (zerolatency)│  │
│                            │  sequential I/O) │  │ + AAC 128k 44.1kHz   │  │
│                            └────────┬─────────┘  │ FLV flush_packets=1  │  │
│                                     │            └──────────┬───────────┘  │
│                         Post-Live Finalize                  │              │
│                       (Codec Matrix Remux)                  │ RTMPS Push   │
│                                     ▼                       ▼              │
│                        ┌────────────────────────┐ ┌──────────────────────┐ │
│                        │  Cloudflare R2 Storage │ │     YouTube Live     │ │
│                        │  (live-recordings/...) │ │   Genuine 9:16 Live  │ │
│                        │  Permanent Storage +   │ │  (ultraLow latency)  │ │
│                        │  Presigned GET URLs    │ │                      │ │
│                        └───────────┬────────────┘ └──────────────────────┘ │
│                                    │ Metadata Only                         │
│                                    ▼ (NO raw video bytes)                  │
│                        ┌────────────────────────┐                          │
│                        │   Firebase / Metadata  │                          │
│                        └────────────────────────┘                          │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Module Map (14 Architectural Modules)

All backend contracts live under `backend/src/services/live/dualFormatV2/` using strict `NodeNext` ESM (`.js` relative imports). Zero existing production files were modified to create these modules.

| # | Architectural Module | File Path | Key Exports & Responsibilities |
|---|---|---|---|
| 1 | Video Ingest / WS Receiver | `backend/src/services/live/dualFormatV2/ingestReceiver.ts` | `DUAL_FORMAT_V2_WS_PATH` (`/api/v1/live/v2/ws`), `DualFormatV2IngestReceiver` — single-use ticket auth & single 16:9 stream chunk ingestion. |
| 2 | Live Session Manager | `backend/src/services/live/dualFormatV2/sessionManager.ts` | `DualFormatV2MetadataStore`, `DualFormatV2SessionDependencies`, `DualFormatV2SessionManager` — DI-based session orchestrator. |
| 3 | FFmpeg Process Manager | `backend/src/services/live/dualFormatV2/ffmpegProcessManager.ts` | `FfmpegProcessState`, `FfmpegProcessStatus`, `DualFormatV2FfmpegProcessManager` — spawn, stdin backpressure, graceful stop & force-kill fallback. |
| 4 | Dual Output Pipeline | `backend/src/services/live/dualFormatV2/dualOutputPipeline.ts` | `buildDualOutputPipelinePlan()` — single `pipe:0` input mapped independently to Output A (temp `.mkv`) and Output B (9:16 YouTube RTMPS). |
| 5 | 16:9 Recording Manager | `backend/src/services/live/dualFormatV2/recordingManager.ts` | `resolveRecordingCopyPlan()`, `buildTempRecordingFilePath()`, `DualFormatV2RecordingManager` — codec/container matrix, temp `.mkv`, conditional finalize. |
| 6 | 9:16 Portrait Encoder | `backend/src/services/live/dualFormatV2/portraitEncoder.ts` | `buildPortraitVideoFilter()`, `buildPortraitEncodePlan()`, `DualFormatV2PortraitEncoder` — centered 720×1280 crop, `libx264 superfast zerolatency`, `bf 0`, 2s GOP, AAC 128k. |
| 7 | YouTube RTMP Publisher | `backend/src/services/live/dualFormatV2/youtubeRtmpPublisher.ts` | `isValidYouTubeRtmpTargetUrl()`, `YouTubeRtmpTargetSecret`, `DualFormatV2YouTubePublisher` — wraps `youtubeLiveService.ts`, keeps keys backend-only. |
| 8 | Cloudflare R2 Recording Uploader | `backend/src/services/live/dualFormatV2/r2RecordingUploader.ts` | `DUAL_FORMAT_V2_R2_RECORDINGS_PREFIX` (`live-recordings/`), `buildLiveRecordingR2Keys()`, `DualFormatV2R2RecordingUploader`. |
| 9 | Stream Start / Stop / Cleanup | `backend/src/services/live/dualFormatV2/lifecycle.ts` | `DUAL_FORMAT_V2_START_PHASES`, `DUAL_FORMAT_V2_STOP_PHASES`, `VALID_SESSION_TRANSITIONS`, `canTransitionSessionState()`, `DualFormatV2LifecycleController`. |
| 10 | Error Handling & Recovery | `backend/src/services/live/dualFormatV2/errors.ts` | `DualFormatV2ErrorCode`, `DualFormatV2RecoveryAction`, `scrubDualFormatSecrets()`, `getDefaultRecoveryAction()`, `createErrorDescriptor()`. |
| 11 | Network Backpressure Management | `backend/src/services/live/dualFormatV2/backpressure.ts` | `DEFAULT_SERVER_BACKPRESSURE_THRESHOLDS` (1 MiB / 384 KiB / 4 MiB), `evaluateBackpressure()` (hysteresis + header preservation), `DualFormatV2BackpressureMonitor`. |
| 12 | Orientation Management | `backend/src/services/live/dualFormatV2/orientation.ts` | `isLandscapeSource()`, `computeCenteredPortraitCropRect()` (even-pixel centered crop), `DualFormatV2OrientationValidator`. |
| 13 | Stream Status & Monitoring | `backend/src/services/live/dualFormatV2/monitoring.ts` | `DualFormatV2EventKind`, `DualFormatV2TelemetryEvent`, `DualFormatV2Monitor`. |
| 14 | Configuration & Env Vars | `backend/src/services/live/dualFormatV2/config.ts` | `DUAL_FORMAT_V2_ENV_KEYS`, `resolveDualFormatV2Config()` (`enabled` defaults to `false`), `validateDualFormatV2Config()`, `getPublicDualFormatV2ConfigSnapshot()`. |

Supporting files:
- `backend/src/services/live/dualFormatV2/types.ts` — Shared backend domain types & secret-free public session summary.
- `backend/src/services/live/dualFormatV2/index.ts` — Barrel export.
- `src/services/dualFormatV2/types.ts` — Client-safe mirror types (no secrets).
- `src/services/dualFormatV2/config.ts` — Frontend feature flag (`VITE_DUAL_FORMAT_V2_ENABLED`, defaults to `false`).
- `src/services/dualFormatV2/contracts.ts` — Single-stream capture, ingest, and API client interfaces.
- `src/services/dualFormatV2/index.ts` — Barrel export.

---

## 3. Output A Codec & Container Compatibility Matrix

> **Critical Rule:** Never assume `-c copy` from arbitrary WebM (`VP8`/`VP9`/`Opus`) produces a valid MP4 file.

Temporary recording **always** writes to Matroska (`.mkv`) because sequential writes stay recoverable even if a process dies abruptly (unlike unfinalized MP4 `moov` atoms).

| Incoming Video | Incoming Audio | Preferred Final | Temp Capture | Final Container | Post-Finalize Action |
|---|---|---|---|---|---|
| `h264` | `aac` | `mp4` | `.mkv` (`-c:v copy -c:a copy`) | `mp4` | Faststart remux only (zero re-encode) |
| `h264` | `opus` | `mp4` | `.mkv` (`-c:v copy -c:a copy`) | `mp4` | Copy video + transcode Opus → AAC |
| `vp8` / `vp9` | `opus` | `mp4` | `.mkv` (`-c:v copy -c:a copy`) | `webm` | Remux to WebM (no broken MP4, no live re-encode) |
| `av1` / unknown | any | `mp4` | `.mkv` (`-c:v copy -c:a copy`) | `mkv` | Retain MKV lossless copy |
| any | any | `mkv` | `.mkv` (`-c:v copy -c:a copy`) | `mkv` | Direct keep (no remux needed) |
| `vp8` / `vp9` / `av1` | `opus` | `webm` | `.mkv` (`-c:v copy -c:a copy`) | `webm` | Remux to WebM |
| `h264` / `aac` | any | `webm` | `.mkv` (`-c:v copy -c:a copy`) | `mkv` | Retain MKV (incompatible with WebM) |
| any (`preferStreamCopy: false`) | any | requested | `.mkv` (`libx264` + `aac`) | requested | Explicit re-encode mode |

---

## 4. Security & Storage Invariants

1. **YouTube stream keys & RTMPS URLs stay backend-only.** `YouTubeRtmpTargetSecret` is never serialized into public responses, client types, or logs (`scrubDualFormatSecrets()` scrubs RTMP keys and Bearer tokens).
2. **Short-lived access credentials only.**
   - WebSocket ingest uses single-use signed tickets (2-minute TTL default, reusing existing `liveWebSocketServer.ts` pattern).
   - Recording downloads use presigned Cloudflare R2 HTTPS GET URLs (60–3600s TTL, default 1800s).
3. **No raw video binaries in Firebase / Firestore.** Firestore holds metadata artifacts (`DualFormatV2RecordingArtifact`) only.
4. **Cloudflare R2 is permanent recording storage only — never an RTMP relay.**
5. **Dual feature flags default to `false`:**
   - Backend: `DUAL_FORMAT_V2_ENABLED`
   - Frontend: `VITE_DUAL_FORMAT_V2_ENABLED`

---

## 5. Existing Files Identified for Tomorrow's Changes

### Backend
- `backend/src/config/env.ts` — Wire `resolveDualFormatV2Config()` when ready.
- `backend/src/services/media/persistentMediaStorage.ts` — Add `'live-recordings/'` to `ALLOWED_R2_PREFIXES` (do not alter existing prefixes).
- `backend/src/routes/v1/live.ts` — Add V2 session start/stop/status and R2 recording list/download/delete routes behind `DUAL_FORMAT_V2_ENABLED`.
- `backend/src/services/live/liveWebSocketServer.ts` — Add `/api/v1/live/v2/ws` ingest handler reusing existing single-use ticket & Capacitor origin validation (`https://localhost`).
- `backend/src/services/live/youtubeLiveService.ts` — Wrap existing OAuth/broadcast/poll/end functions inside a `DualFormatV2YouTubePublisher` adapter (no duplicated OAuth logic).

### Frontend
- `src/services/liveStreamingApiService.ts` — Implement `DualFormatV2ApiClient` behind `VITE_DUAL_FORMAT_V2_ENABLED`.
- `src/App.tsx` — Branch Dual Format live sessions to the V2 single-stream client when `VITE_DUAL_FORMAT_V2_ENABLED === 'true'`; keep existing flow untouched when `false`.
- `src/screens/LiveStudioScreen.tsx` & `src/screens/ActiveBroadcastScreen.tsx` — Display V2 server-side output health / backpressure warnings while preserving existing UI and Portrait/Landscape fixes.
- `src/screens/RecordingsScreen.tsx` — Merge server-stored R2 recordings (list, short-lived download URL, delete) with existing local recording records.

### Legacy Client Code to Retire **Only After** V2 Is Verified on Physical Android
*(NOT deleted today — keep active and intact during migration)*
- Client-side 9:16 `canvas.captureStream` crop pipeline inside `src/services/liveMediaCapture.ts`.
- Second client-side `MediaRecorder` and temporary IndexedDB chunk spill inside `src/services/dualFormatRecorder.ts` (retain as desktop fallback until V2 passes end-to-end verification).

---

## 6. Phased Implementation Plan (Starting Tomorrow)

1. **Phase 1 — R2 Prefix & Metadata Store:** Add `live-recordings/` to `ALLOWED_R2_PREFIXES` in `backend/src/services/media/persistentMediaStorage.ts`, implement `DualFormatV2R2RecordingUploader` and `DualFormatV2MetadataStore`.
2. **Phase 2 — FFmpeg Process Manager & Pipeline Tests:** Implement `DualFormatV2FfmpegProcessManager`, `DualFormatV2RecordingManager`, and `DualFormatV2PortraitEncoder`; test with real short `.webm`/`.mkv` fixtures covering H.264+AAC, H.264+Opus, and VP8+Opus inputs.
3. **Phase 3 — V2 Ingest WS & Routes (Flag OFF):** Wire `/api/v1/live/v2/ws` and `/api/v1/live/v2/*` REST routes behind `DUAL_FORMAT_V2_ENABLED=false`.
4. **Phase 4 — YouTube Publisher Adapter:** Adapt `youtubeLiveService.ts` to `DualFormatV2YouTubePublisher` with secret scrubbing and health polling.
5. **Phase 5 — Frontend Single-Stream Client (Flag OFF):** Implement `DualFormatV2SingleStreamCaptureClient` + `DualFormatV2IngestClient` + `DualFormatV2ApiClient` behind `VITE_DUAL_FORMAT_V2_ENABLED=false`.
6. **Phase 6 — Recordings Screen Integration:** Support listing, downloading via presigned R2 GET URL, and deleting finalized 16:9 recordings.
7. **Phase 7 — Physical Android Verification:** Build signed/debug APK, verify camera stays 16:9, verify zero crash over extended broadcast, confirm YouTube receives genuine 9:16 Portrait video, confirm R2 stores playable 16:9 recording, and measure Render CPU & temp disk usage.
8. **Phase 8 — Controlled Rollout & Cleanup:** Enable flags gradually in production, then retire legacy client-side 9:16 Canvas crop and dual `MediaRecorder` code.

---

## 7. Open Technical Dependencies to Resolve

1. **`backend/node_modules` missing locally:** Run `npm install` in `backend/` to enable local `backend` TypeScript type-checking (`npm run lint`) and backend unit tests.
2. **Render backend URL alignment:** Confirm which backend URL the deployed frontend (`https://jeenex-live.onrender.com`) calls via `VITE_BACKEND_API_URL` (previously flagged mismatch vs healthy `https://jeenex-live-backend.onrender.com`).
3. **Render ephemeral disk limits:** Temporary `.mkv` files live on Render ephemeral disk — enforce `maxTempFileBytes` monitoring and immediate cleanup after R2 upload.
4. **Render CPU budget:** Benchmark single-process `libx264 superfast` 720×1280 realtime encode speed factor on the active Render instance tier (0.5–1 vCPU may throttle).
5. **Android WebView codec negotiation:** Confirm actual negotiated MIME/codec (`h264`/`opus` vs `vp8`/`opus`) on target Android devices so Output A finalization picks the fastest valid container.
