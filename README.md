<p align="center">
  <img src="frontend/public/icon-512.png" alt="Photoval logo" width="112" />
</p>

<h1 align="center">Photoval</h1>

<p align="center">
  <strong>Your festival, from before to after, told through everyone's photos.</strong>
</p>

<p align="center">
  <a href="https://drive.google.com/file/d/1FUjUfUWoVhkdkLAB_tIT36pyzcpdnHIx/view?usp=sharing"><img src="https://img.shields.io/badge/Presentation_Video-Watch_Demo-ff7a18?style=flat-square&labelColor=141417" alt="Presentation Video" width="194" /></a> <a href="#quickstart"><img src="https://img.shields.io/badge/Quickstart-Run_Locally-8a2be2?style=flat-square&labelColor=141417" alt="Quickstart" width="140" /></a> <a href="AGENTS.md"><img src="https://img.shields.io/badge/Tech_Spec-AGENTS.md-3178c6?style=flat-square&labelColor=141417" alt="Tech Spec" width="144" /></a>
</p>

<p align="center">
  <img src="https://img.shields.io/github/commit-activity/t/denis0bej/Photoval?style=flat-square&label=Commits&labelColor=141417&color=8a2be2" alt="Commits" width="86" /> <img src="https://img.shields.io/github/last-commit/denis0bej/Photoval?style=flat-square&label=Last%20Commit&labelColor=141417&color=f59e0b" alt="Last Commit" width="128" /> <img src="https://img.shields.io/github/repo-size/denis0bej/Photoval?style=flat-square&label=Repo%20Size&labelColor=141417&color=3178c6" alt="Repo Size" width="118" /> <img src="https://img.shields.io/github/languages/top/denis0bej/Photoval?style=flat-square&labelColor=141417&color=a855f7" alt="Top Language" width="112" /> <img src="https://img.shields.io/github/contributors/denis0bej/Photoval?style=flat-square&label=Contributors&labelColor=141417&color=22c55e" alt="Contributors" width="96" />
</p>

Photoval is a mobile-first installable web app (PWA) made for festival crowds. Everyone drops their best photos and short clips into one shared festival space, finds every moment they appear in with a quick face scan, and leaves with beat-synced vertical recap videos ready to share. Built in 24 hours at a hackathon using free, open-source, locally hosted tools.

---

## Repository Stats & Build Velocity

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/codebase-stats-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/readme/codebase-stats-light.svg" />
    <img src="docs/readme/codebase-stats-dark.svg" alt="Photoval Codebase Overview: lines of code, commits, files, API endpoints, automated tests, languages, and modules" width="100%" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/commit-pulse-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/readme/commit-pulse-light.svg" />
    <img src="docs/readme/commit-pulse-dark.svg" alt="Photoval Sprint Commit Velocity and Architecture Summary" width="100%" />
  </picture>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/React_19-20232a?style=flat-square&logo=react&logoColor=61dafb" alt="React 19" width="77" /> <img src="https://img.shields.io/badge/TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" width="87" /> <img src="https://img.shields.io/badge/Tailwind_CSS-0f172a?style=flat-square&logo=tailwindcss&logoColor=38bdf8" alt="Tailwind CSS" width="99" /> <img src="https://img.shields.io/badge/FastAPI-009688?style=flat-square&logo=fastapi&logoColor=white" alt="FastAPI" width="69" /> <img src="https://img.shields.io/badge/PostgreSQL_+_pgvector-336791?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL + pgvector" width="157" /> <img src="https://img.shields.io/badge/Redis_+_Dramatiq-dc382d?style=flat-square&logo=redis&logoColor=white" alt="Redis + Dramatiq" width="125" /> <img src="https://img.shields.io/badge/InsightFace-f59e0b?style=flat-square" alt="InsightFace" width="73" /> <img src="https://img.shields.io/badge/OpenCLIP-8a2be2?style=flat-square" alt="OpenCLIP" width="65" /> <img src="https://img.shields.io/badge/FFmpeg_NVENC-007808?style=flat-square&logo=ffmpeg&logoColor=white" alt="FFmpeg NVENC" width="115" /> <img src="https://img.shields.io/badge/Remotion_WebGL2-0b84f3?style=flat-square" alt="Remotion WebGL2" width="113" /> <img src="https://img.shields.io/badge/SeaweedFS_S3-141417?style=flat-square" alt="SeaweedFS S3" width="91" /> <img src="https://img.shields.io/badge/Caddy-1f88c0?style=flat-square&logo=caddy&logoColor=white" alt="Caddy" width="63" />
</p>

---

## Features

| Feature | What It Does |
|---|---|
| **Instant Join & Accounts** | Scan a festival QR code with the built-in camera scanner or enter a 6-character code, pick a username and password, tear your ticket pass, sync across devices, and switch between festivals without signing out. |
| **Shared Gallery, Likes & Verified Photographers** | Browse the Masonry gallery sorted by public likes and recency, organized by Before, During, and After EXIF timestamps. Save favorites, spot Official Photographer verified badges on trusted festival shots, and keep shooting with bad signal thanks to an IndexedDB offline upload queue that auto-syncs on reconnect. |
| **Find Me (Live Face Search)** | Complete a quick 3-angle live front-camera scan to surface every photo and video you appear in, refresh in one tap as new shots arrive, or download all your matched originals in one ZIP archive. |
| **Dual-Engine AI Video Studio** | Let computer vision rank the best shots or curate your own sequence, pick a festival track (or Auto) with a 10-second preview, remove or reorder clips live, and render 9:16 beat-synced videos using either the classic Python + FFmpeg NVENC engine (Story, Hype, Recap, 3x3 Collage with festival frames, stickers, light sweeps, and title cards) or optional Remotion WebGL2 templates (`Cinema Recap` and `Kinetic Hype`), tracked live with an animated `LatticeLoader` status indicator. |
| **Festival Wrapped** | Get a personal end-of-festival summary with your festival persona, top squad co-appearances, best shot, stats, and highlights mapped to the stage schedule. |
| **Organizer Studio** | Dedicated organizer accounts configure festival branding, upload custom stickers, frames, and licensed tracks, set stage schedules, grant Official Photographer badges, display live QR codes, and render the official festival recap. |

---

## How We Protect Your Privacy

| Safeguard | Implementation |
|---|---|
| **Selfies never hit server storage** | Live face-scan frames and selfies stay strictly in memory while computing temporary embeddings and are never saved to disk, the database, or logs. |
| **Client-side encrypted face vault** | Your 3-angle signature lives locally in `localStorage` for one-tap refreshes. Cross-device sync encrypts the profile in the browser with AES-GCM before upload, so the server only stores unreadable ciphertext. |
| **Explicit consent & Hide Me opt-out** | Every scan requires explicit consent. **Forget my face** wipes local data immediately, and toggling off **Allow face search** blocks existing matches and auto-blocks future matching uploads on ingest. |
| **Private S3 bucket & checked streaming** | Photos and clips marked private stay hidden from the public gallery, face search, and recaps while remaining available in your own Story. Every media stream checks viewer permissions first and supports HTTP Range requests. |

---

## How It Works Behind the Scenes

| Layer | Technology & Responsibility |
|---|---|
| **Frontend PWA** | React 19, TypeScript, Vite, Tailwind CSS, Workbox PWA caching, IndexedDB offline upload queue, client-side AES-GCM vault, and live `LatticeLoader` render status. |
| **API Server** | Stateless FastAPI (Python 3.12) across 63 endpoints handling salted `scrypt` authentication, multi-device sessions, visibility checks, ZIP exports, and HTTP Range media streaming. |
| **Database & Vector Search** | PostgreSQL 16 + `pgvector` across 14 tables storing 768-d CLIP embeddings and 512-d face embeddings indexed with HNSW cosine similarity for fast festival-wide face search. |
| **Async GPU Worker** | Redis + Dramatiq background jobs running InsightFace `buffalo_l` ONNX (SCRFD + ArcFace), OpenCLIP ViT-L-14 + LAION aesthetic quality scoring, near-duplicate removal, and `librosa` beat/downbeat/drop detection. |
| **Video Rendering** | Classic Python frame pipeline piped directly into hardware-accelerated FFmpeg `h264_nvenc`, paired with headless Chromium Remotion WebGL2 compositions (`renderer/`). |
| **Storage & Edge** | Private S3-compatible SeaweedFS bucket routed behind Caddy reverse proxy, with an optional Cloudflare Quick Tunnel giving phones instant HTTPS camera access. |

<details>
<summary>AI Selection Formula & Repository Layout</summary>

### AI Photo Scoring (`backend/worker/vision/scoring.py`)

```text
score = 0.30 * aesthetic   (LAION aesthetic predictor on CLIP ViT-L-14)
      + 0.20 * sharpness   (OpenCV Laplacian variance, normalized)
      + 0.10 * exposure    (histogram clipping check)
      + 0.20 * people      (detected face size & centrality + requester bonus)
      + 0.20 * vibe        (CLIP zero-shot festival & crowd prompts)
```

Near-duplicates above `0.92` CLIP cosine similarity are dropped, and Maximal Marginal Relevance (MMR) diversifies the final chronological cut.

### Repository Layout

```text
backend/
  app/          FastAPI routes, auth, visibility checks, DB models
  worker/       Dramatiq GPU ingest, InsightFace, OpenCLIP, beats, NVENC renderer
  alembic/      PostgreSQL + pgvector migrations
  scripts/      Seeding, organizer assignment, face quality diagnostics
  tests/        Automated API, privacy, likes, official badge, and render test suite
frontend/       React + Vite + Tailwind installable PWA
renderer/       Remotion WebGL2 templates (CinemaRecap, KineticHype)
scripts/        README codebase analytics SVG generator
docs/readme/    Dark and light theme SVG charts for README
```

</details>

---

## Quickstart

Start the full local stack (PostgreSQL + `pgvector`, Redis, SeaweedFS, Caddy, FastAPI, Dramatiq GPU worker, and React PWA):

```powershell
.\start.ps1 -Tunnel
```

On Linux or macOS:

```bash
./start.sh --tunnel
```

To refresh the codebase metrics and commit charts locally after making changes:

```bash
python scripts/generate_readme_stats.py
```

For the complete architecture spec, database schema, API routes, and tuning thresholds, see [AGENTS.md](AGENTS.md).
