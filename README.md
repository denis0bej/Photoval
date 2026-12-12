<p align="center">
  <img src="frontend/public/icon-512.png" alt="Photoval logo" width="120" />
</p>

<h1 align="center">Photoval</h1>

<p align="center">
  <strong>Your festival, from before to after, told through everyone's photos.</strong>
</p>

Photoval is a mobile-first installable web app (PWA) made for festival crowds. Everyone drops their best moments into one shared festival space, finds every photo they appear in with a quick face scan, and leaves with beat-synced vertical recap videos ready to share.

Built in 24 hours at a hackathon using free, open-source, locally hosted tools.

https://drive.google.com/file/d/1FUjUfUWoVhkdkLAB_tIT36pyzcpdnHIx/view?usp=sharing   ------> Presentation Video

## Features

* **Instant join and multi-device accounts:** Scan a festival QR code with the built-in camera scanner or enter a 6-character code, pick a username and password, tear your ticket pass, and jump between festivals from one account.
* **Shared gallery and quick uploads:** Upload photos (JPEG, PNG, HEIC) and short clips up to 15 seconds, or shoot directly with the in-app camera. Photoval reads EXIF dates to sort moments into Before, During, and After, supports favorites, and displays everything in a Masonry gallery.
* **Find me:** Do a quick 3-angle live face scan with your front camera to surface every gallery photo and video you appear in, refresh with one tap as new shots roll in, or download all your matched originals as a ZIP file.
* **Tap-to-tag friends:** Tap any detected face box on a photo or frame to tag a friend by nickname, and browse every shot others tagged you in from your Tagged-in feed.
* **AI story videos and collages:** Pick your photos or let the AI rank the best shots, choose a festival track (or Auto), remove or reorder picks in the live preview, and generate 9:16 vertical videos cut on the beat (personal Story, fast Hype edit, festival Recap) or a 3x3 Collage.
* **Festival Wrapped:** Get a personal end-of-festival summary with your festival persona, squad co-appearances, best shot, stats, and highlights mapped to the festival schedule.
* **Organizer studio:** Festival organizers get dedicated accounts to customize their festival logo, upload stickers and custom video frames, add licensed music tracks, set the stage schedule, generate live QR codes, and render the official festival recap.

## How We Protect Your Privacy

* **Your selfie never touches server storage:** Live face-scan frames and selfies are processed strictly in memory to compute a temporary math vector and are never saved to disk, the database, or logs.
* **Encrypted face profile on your phone:** For one-tap refreshes without rescanning, your face vectors stay in your browser's `localStorage`. If you sync across devices, the browser encrypts them client-side with AES-GCM so the server only holds unreadable ciphertext.
* **Explicit consent and full opt-out:** Every scan requires your consent, **Forget my face** clears your local scan immediately, and the **Allow face search** toggle lets you hide your face from search (and automatically blocks future matching uploads).
* **Server-checked private uploads:** Any photo or clip you mark private lives in a private S3 bucket and stays hidden from the public gallery, face search, and festival recaps, while still appearing in your own Story. Media downloads are streamed only after checking viewer permissions.

## How It Works Behind the Scenes

* **Stateless API (FastAPI, Python 3.12):** Handles accounts (salted `scrypt` password hashes and multi-device bearer/cookie sessions), multipart uploads, visibility checks, ZIP exports, and HTTP Range media streaming for smooth mobile video playback.
* **Database & vector search (PostgreSQL 16 + `pgvector`):** Stores users, festivals, media metadata, 768-d CLIP embeddings, and 512-d face embeddings indexed with an HNSW cosine index for fast face matching across the whole festival.
* **Async GPU worker (Redis + Dramatiq):** Picks up uploaded media and render jobs without blocking phones:
  * **Faces:** InsightFace `buffalo_l` ONNX models (SCRFD detection + ArcFace embeddings) find and match faces.
  * **Quality & diversity:** OpenCLIP ViT-L-14 + LAION aesthetic scoring, sharpness, exposure, and festival vibe prompts rank shots and drop near-duplicates.
  * **Music & video rendering:** `librosa` detects beats, downbeats, and drops once per track upload, and FFmpeg (with NVIDIA NVENC hardware encoding) cuts 1080x1920 vertical videos with festival stickers, frames, light sweeps, and animated title cards synced to the music.
* **Storage & routing (SeaweedFS + Caddy):** Uploaded originals, thumbnails, proxies, and rendered videos stay in a private S3-compatible SeaweedFS bucket behind Caddy, with an optional Cloudflare Quick Tunnel giving phones instant HTTPS camera access.

## Quickstart

Start the full local stack (PostgreSQL + `pgvector`, Redis, SeaweedFS, Caddy, API, GPU worker, and React PWA):

```powershell
.\start.ps1 -Tunnel
```

On Linux or macOS, run `./start.sh --tunnel`. For the full architecture, data model, API reference, and tuning notes, see [AGENTS.md](AGENTS.md).
