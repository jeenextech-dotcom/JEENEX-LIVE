# JEENEX LIVE – Dual Format 2.0 Multi-Resolution 9:16 Crop Test Report

> **IMPORTANT DISCLAIMER:**  
> Captured from **synthetic `lavfi` test videos on the local container** (FFmpeg `4.4.2-0ubuntu0.22.04.1+esm17`).  
> These results validate filter math, framing, distortion, codec/SAR/DAR, and audio/no-audio handling — they **do NOT replace real Android camera capture tests or live Render server capacity verification**.

- **Generated:** `2026-12-24T16:40:48.791Z`
- **Script:** `backend/scripts/dualFormatV2Benchmark/multiResolutionCropTest.mjs`
- **Filter Tested:**
  ```text
  crop='trunc(min(iw,ih*9/16)/2)*2':'trunc(min(ih,iw*16/9)/2)*2':'(iw-ow)/2':'(ih-oh)/2',scale=720:1280,setsar=1
  ```
- **Overall Result:** **`15 / 15 PASSED, 0 FAILED -> PASS`**

---

## 1. Per-Case Results

| Input | Expected Crop Rect | FPS | Audio Mode | Output | SAR / DAR | Marker Box (AR) | Black Bars | Edge Crop OK | Time | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| `640×480` (4:3) | `270×480` @ `x=185` | 24 | audio (`sine→AAC`) | `720×1280` | `1:1 / 9:16` | `202×204` (`0.99`) | `false` | `true` | 290 ms | **PASS** |
| `640×480` (4:3) | `270×480` @ `x=185` | 30 | audio (`sine→AAC`) | `720×1280` | `1:1 / 9:16` | `202×204` (`0.99`) | `false` | `true` | 314 ms | **PASS** |
| `640×480` (4:3) | `270×480` @ `x=185` | 24 | no-audio (`anullsrc→AAC`) | `720×1280` | `1:1 / 9:16` | `202×204` (`0.99`) | `false` | `true` | 269 ms | **PASS** |
| `1280×720` (16:9) | `404×720` @ `x=438` | 24 | audio (`sine→AAC`) | `720×1280` | `1:1 / 9:16` | `208×206` (`1.01`) | `false` | `true` | 332 ms | **PASS** |
| `1280×720` (16:9) | `404×720` @ `x=438` | 30 | audio (`sine→AAC`) | `720×1280` | `1:1 / 9:16` | `208×208` (`1.00`) | `false` | `true` | 351 ms | **PASS** |
| `1280×720` (16:9) | `404×720` @ `x=438` | 24 | no-audio (`anullsrc→AAC`) | `720×1280` | `1:1 / 9:16` | `208×206` (`1.01`) | `false` | `true` | 272 ms | **PASS** |
| `1920×1080` (16:9) | `606×1080` @ `x=657` | 24 | audio (`sine→AAC`) | `720×1280` | `1:1 / 9:16` | `204×204` (`1.00`) | `false` | `true` | 375 ms | **PASS** |
| `1920×1080` (16:9) | `606×1080` @ `x=657` | 30 | audio (`sine→AAC`) | `720×1280` | `1:1 / 9:16` | `204×204` (`1.00`) | `false` | `true` | 501 ms | **PASS** |
| `1920×1080` (16:9) | `606×1080` @ `x=657` | 24 | no-audio (`anullsrc→AAC`) | `720×1280` | `1:1 / 9:16` | `204×204` (`1.00`) | `false` | `true` | 479 ms | **PASS** |
| `2560×1080` (21:9) | `606×1080` @ `x=977` | 24 | audio (`sine→AAC`) | `720×1280` | `1:1 / 9:16` | `204×204` (`1.00`) | `false` | `true` | 482 ms | **PASS** |
| `2560×1080` (21:9) | `606×1080` @ `x=977` | 30 | audio (`sine→AAC`) | `720×1280` | `1:1 / 9:16` | `204×204` (`1.00`) | `false` | `true` | 400 ms | **PASS** |
| `2560×1080` (21:9) | `606×1080` @ `x=977` | 24 | no-audio (`anullsrc→AAC`) | `720×1280` | `1:1 / 9:16` | `204×204` (`1.00`) | `false` | `true` | 370 ms | **PASS** |
| `720×1280` (9:16) | `720×1280` @ `x=0` | 24 | audio (`sine→AAC`) | `720×1280` | `1:1 / 9:16` | `116×116` (`1.00`) | `false` | `true` | 281 ms | **PASS** |
| `720×1280` (9:16) | `720×1280` @ `x=0` | 30 | audio (`sine→AAC`) | `720×1280` | `1:1 / 9:16` | `116×116` (`1.00`) | `false` | `true` | 260 ms | **PASS** |
| `720×1280` (9:16) | `720×1280` @ `x=0` | 24 | no-audio (`anullsrc→AAC`) | `720×1280` | `1:1 / 9:16` | `116×116` (`1.00`) | `false` | `true` | 229 ms | **PASS** |

*Note:* All 4 wider-than-9:16 inputs emitted one harmless FFmpeg `swscaler` alignment notice (`data is not aligned!`) due to non-16-byte-aligned intermediate crop widths (`270`, `404`, `606`). The native `720×1280` input emitted zero warnings. Zero DTS/PTS, codec, or geometry errors occurred.

---

## 2. How to Re-Run

```bash
node backend/scripts/dualFormatV2Benchmark/multiResolutionCropTest.mjs
node backend/scripts/dualFormatV2Benchmark/multiResolutionCropTest.mjs --json
```

---

## 3. Remaining Real-World Verification

- **Physical Android phone:** Confirm actual camera sensor orientation metadata, front/back lens switching, and upright 9:16 framing on real YouTube Live playback.
- **Live Render container:** Confirm Debian Bookworm FFmpeg 5.1+ `-fps_mode cfr` behavior, realtime CPU headroom, and memory/disk safety margins.
