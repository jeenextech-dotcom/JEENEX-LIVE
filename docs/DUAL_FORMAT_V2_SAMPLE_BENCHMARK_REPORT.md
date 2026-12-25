# JEENEX LIVE – Dual Format 2.0 Sample Benchmark Report

> **IMPORTANT DISCLAIMER:**  
> This sample report was captured on the **local build/development container** (4 vCPU, 4 GiB RAM, 503 GiB disk, Ubuntu 22.04, FFmpeg 4.4.2).  
> **These numbers do NOT represent actual Render server capacity.** Always re-run both scripts inside the real Render Docker container before enabling Dual Format 2.0 in production.

---

## 1. Local Container System Diagnostics Snapshot

- **Platform / Arch:** `linux / x64` (`Node v22.24.0`)
- **Logical CPU Cores / Quota:** `4` cores (`cgroup v1` quota: `4` cores)
- **Host / Container Memory Limit:** `4096 MiB` (`2347.1 MiB` available before benchmark)
- **Temp Directory:** `/tmp` (`503.82 GiB` available)
- **Disk Write Speed (16 MiB fsync probe):** `481.1 MiB/s` (`33.3 ms`)
- **FFmpeg / ffprobe:** `4.4.2-0ubuntu0.22.04.1+esm17` (`-fps_mode` unsupported on 4.4.x; script auto-uses `-vsync cfr`)
- **Required Capabilities:** `rtmps=true`, `tls=true`, `flv=true`, `tee=true`, `matroska=true`, `webm=true`, `mp4=true`, `libx264=true`, `aac=true`, `libopus` (enc & dec)=`true`, `ffprobe=true` → **PASS**

---

## 2. Sample Single-Session 720p24 Dual Output Benchmark (Local Host Only)

Command executed:
```bash
node backend/scripts/dualFormatV2Benchmark/dualFormatBenchmark.mjs --sessions 1 --duration 5 --preset superfast --filter-mode crop_then_scale
```

| Metric | Observed Value (Local Container ONLY) |
|---|---|
| Config | `1 session | 1280×720@24fps -> 16:9 copy + 720×1280 (superfast, crop_then_scale, 2500 kbps)` |
| Pacing Mode | Unthrottled throughput (measures headroom) |
| FFmpeg Speed (avg / min) | **`4.34x` / `3.26x`** (well above `1.0x` realtime on 4 cores) |
| Host CPU (avg / peak) | `42.2%` / `51.7%` (4 logical cores) |
| Container RAM (avg / peak) | `1814.7 MiB` / `1825.9 MiB` (`44.6%` of `4096 MiB` — baseline includes IDE/server) |
| Peak Temp Disk Used | `5.03 MiB` (min free: `503.81 GiB`) |
| 16:9 Recording Output (`Output A`) | `1.69 MiB` (stream-copied MKV, 5s @ 24fps) |
| 9:16 Portrait Output (`Output B`) | `720×1280 @ 24fps (h264, SAR 1:1)` |
| Dropped Frames | `0` |
| Warnings | `1` — `[swscaler] Warning: data is not aligned! This can lead to a speed loss` (harmless SIMD alignment notice from 404px crop width; zero DTS/PTS or encoding errors) |
| Local Sample Verdict | `WARN` *(triggered only by the harmless swscaler alignment notice; speed & geometry passed easily)* |

---

## 3. What This Means for Render Testing

- Because Render Starter/Standard plans typically have **0.5–2 vCPU** and **512 MiB–4 GiB RAM**, expect much lower `speed=x` and higher RAM % on Render than on this 4-core / 4 GiB local host.
- Always run the exact steps in `docs/DUAL_FORMAT_V2_BENCHMARK_GUIDE.md` inside the live Render container to measure true capacity.
