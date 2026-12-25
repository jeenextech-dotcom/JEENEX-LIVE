# JEENEX LIVE – Dual Format 2.0 Test Execution Guide

> **Scope:** Isolated automated regression test foundation for Dual Format 2.0.  
> **Production Impact:** None — zero existing production source files were modified, and both feature flags remain `false`.

---

## 1. Test Structure

All new V2 test files live under `tests/dualFormatV2/` and reuse Node's built-in `node:test` + `node:assert/strict` executed via `npx tsx --test` (zero new dependencies).

| File | Purpose | Real External Tooling |
|---|---|---|
| `tests/dualFormatV2/fixtures.ts` | Media metadata fixtures (`DualFormatV2IngestMediaInfo`), local FFmpeg probe, synthetic 16:9 `lavfi` video generator, `ffprobe` helper, temp dir cleanup. | Uses local `ffmpeg` / `ffprobe` when available. |
| `tests/dualFormatV2/mocks.ts` | Mock FFmpeg lifecycle manager, Mock R2 client (single PUT + multipart + `headObject` + prefix/owner checks), Mock WebSocket ticket authority, container-safe ingest guard, unified upgrade router, and audit-recommended security helpers. | None (pure in-memory + temp files). |
| `tests/dualFormatV2/ffmpegDualOutput.test.ts` | Single-input/dual-output plans, graceful stop escalation, Output B failure isolation, center-crop math, **plus real FFmpeg integration tests** for H.264+AAC, H.264+Opus, VP8+Opus, and muted/no-audio (`anullsrc`). | Real `ffmpeg` + `ffprobe` (auto-skips if missing). |
| `tests/dualFormatV2/wsIngest.test.ts` | Signed single-use tickets, replay/expiry/tampering/ownership, WebM EBML header enforcement, monotonic sequence checks, reconnect duplicate-header rejection, container-safe backpressure, unified v1/v2 upgrade routing. | None (mocked WS/ticket authority). |
| `tests/dualFormatV2/recordingAndR2.test.ts` | Codec-safe MP4 finalization (real `ffprobe`-verified H.264+AAC & H.264+Opus), small PUT, multipart upload + abort + retry, `headObject` size gate, temp cleanup only after verified upload, deduplication, owner/prefix/URL TTL/delete auth. | Real `ffmpeg` for remux tests; mocked R2 storage. |
| `tests/dualFormatV2/security.test.ts` | Secret redaction (RTMP keys, custom paths, query secrets, Bearer tokens, R2 secrets), strict RTMP URL & muxer-char rejection, path traversal confinement, config threshold validation, input bounds, public DTO secrecy. | None. |
| `tests/dualFormatV2/frontendContracts.test.ts` | Feature flag default OFF, single 16:9 stream contract (no Canvas crop / no 2nd `MediaRecorder`), backpressure callback, `App.tsx` untouched, `RecordingsScreen` `LocalRecordingItem` compatibility adapter. | None. |

---

## 2. Exact Commands to Run Tomorrow

### Run All Dual Format 2.0 Tests Only
```bash
npx tsx --test tests/dualFormatV2/*.test.ts
```

### Run V2 + Existing Live Regression Tests Together
```bash
npx tsx --test \
  tests/dualFormatV2/*.test.ts \
  tests/dualFormatV2Architecture.test.ts \
  tests/androidBuildSync.test.ts \
  tests/dualFormatRecording.test.tsx \
  tests/liveConfirmationUi.test.tsx \
  tests/liveStreaming.test.ts
```

### Frontend Type-Check & Build Verification
```bash
npm run lint
npm run build
```

### Backend Type-Check (once `backend/node_modules` is installed)
```bash
cd backend && npm ci && npm run lint && npm test
```

---

## 3. Environment Compatibility Note (`-fps_mode` vs `-vsync`)

- **Render Docker container (`node:22-bookworm-slim`):** Ships Debian Bookworm **FFmpeg 5.1+**, which supports `-fps_mode cfr`.
- **Local Ubuntu 22.04 container (`ffmpeg 4.4.2`):** Does **not** have `-fps_mode`; it uses `-vsync cfr`.
- `tests/dualFormatV2/fixtures.ts` exposes `adaptFfmpegArgsForLocalVersion()` strictly for local test execution without touching production `portraitEncoder.ts`. Verify exact FFmpeg version inside the live Render container during deployment checks.

---

## 4. Verification Matrix by Environment

| Category | What Runs Locally | What Needs Real Env / Device |
|---|---|---|
| **FFmpeg Dual Output** | Plan validation, Output B fault isolation (mock), graceful stop sequence (mock), **real FFmpeg 4.4.2** H.264+AAC, H.264+Opus, VP8+Opus, and no-audio `anullsrc` outputs verified with `ffprobe`. | Real RTMPS TLS push to YouTube ingest, `-rw_timeout` dropped-socket behavior, and Render CPU realtime speed factor (`>= 1.0x`). |
| **WebSocket Ingest** | Ticket signing/expiry/replay/ownership, EBML header & sequence validation, container-safe backpressure, reconnect duplicate-header rejection, unified upgrade path dispatch. | Live `wss://` upgrade over Render reverse proxy, Capacitor Android WebView origin (`https://localhost`), and cellular/Wi-Fi handoff drops. |
| **Recording & R2** | Real `.mkv` → faststart `.mp4` remuxes (H.264+AAC & H.264+Opus), small PUT / multipart / abort / retry / `headObject` size gate / temp cleanup / owner & prefix guards (mock R2). | Real Cloudflare R2 bucket credentials, multipart upload of multi-GB recordings, `live-recordings/` prefix policy, and Render ephemeral disk capacity (`df -h`). |
| **Security** | Redaction, URL injection checks, path traversal confinement, config & input bounds, DTO secrecy. | Live proxy log audit (confirm `?ticket=` query strings are masked) and real Firebase Admin ID token verification. |
| **Android / Frontend** | Flag default OFF, single-stream contract, no Canvas / no 2nd `MediaRecorder`, `App.tsx` untouched, `RecordingsScreen` adapter. | Physical Android phone APK test: camera stays 16:9, zero freeze/crash over extended live session, YouTube receives genuine 9:16 portrait video, R2 stores playable 16:9 recording. |
