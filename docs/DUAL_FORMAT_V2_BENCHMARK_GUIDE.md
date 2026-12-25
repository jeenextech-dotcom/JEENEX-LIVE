# JEENEX LIVE – Dual Format 2.0 Benchmark & Render Capacity Guide

> **Safety Notice:** All scripts under `backend/scripts/dualFormatV2Benchmark/` are 100% isolated, require zero external npm dependencies, never read/print secrets, and never connect to YouTube or publish real broadcasts.

---

## 1. Scripts Included

- `backend/scripts/dualFormatV2Benchmark/systemDiagnostics.mjs` — Inspects CPU cores/quota, RAM & cgroup memory limits, temp disk space & write speed, FFmpeg/ffprobe versions, and all required protocols/muxers/encoders/decoders.
- `backend/scripts/dualFormatV2Benchmark/dualFormatBenchmark.mjs` — Generates a synthetic `1280×720 @ 24fps` 16:9 `lavfi` fixture, runs 1–3 controlled concurrent single-input/dual-output FFmpeg sessions (Output A stream-copy `.mkv` + Output B `720×1280` H.264/AAC `.flv`), monitors CPU/RAM/disk with safety abort thresholds, probes outputs with `ffprobe`, and deletes all temp files on exit.

---

## 2. Run Locally Inside the Docker Container

*(Requires Docker on your machine — builds the exact same image Render runs.)*

```bash
# 1. Build backend image from backend/Dockerfile
docker build -t jeenex-backend-bench ./backend

# 2. Copy/mount benchmark scripts read-only and run system diagnostics
docker run --rm \
  --cpus="1" --memory="1g" \
  -v "$(pwd)/backend/scripts/dualFormatV2Benchmark:/bench:ro" \
  jeenex-backend-bench \
  node /bench/systemDiagnostics.mjs

# 3. Single-session 720p24 dual-output throughput test (measures headroom)
docker run --rm \
  --cpus="1" --memory="1g" \
  -v "$(pwd)/backend/scripts/dualFormatV2Benchmark:/bench:ro" \
  jeenex-backend-bench \
  node /bench/dualFormatBenchmark.mjs --sessions 1 --duration 15 --preset superfast --filter-mode crop_then_scale

# 4. Compare steady-state realtime CPU/RAM using -re pacing
docker run --rm \
  --cpus="1" --memory="1g" \
  -v "$(pwd)/backend/scripts/dualFormatV2Benchmark:/bench:ro" \
  jeenex-backend-bench \
  node /bench/dualFormatBenchmark.mjs --sessions 1 --duration 15 --realtime

# 5. Optional: compare preset ultrafast or scale_then_crop on tight CPU plans
docker run --rm \
  --cpus="0.5" --memory="512m" \
  -v "$(pwd)/backend/scripts/dualFormatV2Benchmark:/bench:ro" \
  jeenex-backend-bench \
  node /bench/dualFormatBenchmark.mjs --sessions 1 --duration 15 --preset ultrafast --filter-mode crop_then_scale
```

---

## 3. Run Safely Inside the Actual Render Container

> **Important:** Run ONLY during an **idle maintenance window** with **no active live broadcasts**. Start with `--sessions 1 --duration 10`. Never run 2 or 3 sessions unless 1 session passed comfortably.

1. Open the Render Dashboard → select your backend Docker service → **Shell**.
2. Confirm the script directory exists inside the deployed container (or paste/upload the two `.mjs` files temporarily to `/tmp/bench/` and remove `/tmp/bench/` afterwards).
3. Run diagnostics first (read-only + 16 MiB temp write probe):
   ```bash
   node /tmp/bench/systemDiagnostics.mjs
   ```
4. Run **1 session** with conservative safety caps:
   ```bash
   node /tmp/bench/dualFormatBenchmark.mjs \
     --sessions 1 \
     --duration 15 \
     --preset superfast \
     --filter-mode crop_then_scale \
     --max-cpu-percent 90 \
     --max-ram-percent 80 \
     --min-free-disk-mb 1024
   ```
5. **Only if 1 session reports `PASS` with speed ≥ 1.8x and peak RAM < 60%**, optionally test 2 sessions (then 3 only if 2 passes similarly):
   ```bash
   node /tmp/bench/dualFormatBenchmark.mjs --sessions 2 --duration 15 --max-ram-percent 80 --min-free-disk-mb 1024
   ```
6. Delete `/tmp/bench/` once you save the report output.

---

## 4. Pass / Warn / Fail Criteria (Realtime 720p24 Dual Output)

| Criterion | PASS | WARN (Marginal) | FAIL (Upgrade Plan / Tune Preset) |
|---|---|---|---|
| **FFmpeg Speed (unthrottled)** | `>= 1.25x` average (recommended `>= 1.5x` headroom) | `1.00x – 1.24x` | `< 1.00x` (cannot keep up realtime) |
| **Dropped Frames** | `0` | — | `> 0` |
| **Output B Geometry** | Exact `720×1280`, `h264`, `yuv420p`, `SAR 1:1`, `aac 44.1kHz stereo` | — | Any mismatch or missing audio/video |
| **Output A Recording** | Valid `.mkv` with original `1280×720` H.264/AAC stream copy | — | Non-zero exit or corrupt output |
| **Peak Container RAM** | `<= 80%` of cgroup limit | `81% – 84%` | `>= 85%` (safety abort triggered) |
| **Temp Free Disk** | Enough for `2 × expected recording size` (e.g., `>= 4–6 GiB` free) | `1.5 – 4 GiB` free | `< 512 MiB` (safety abort triggered) |
| **Warnings / Timestamp Errors** | `0` DTS/PTS/encoding errors | Minor `swscaler` alignment notice only | Non-monotonous DTS, corrupt frame, or I/O stall |

> **Disk Planning Rule of Thumb:** A 720p stream at 2.5 Mbps consumes **~1.1 GiB per hour**. Post-live remuxing temporarily requires **2×** that space (`~2.2 GiB/hr`).
