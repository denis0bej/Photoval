# AGENTS.md: Photoval

> **This is the single source of truth for this project.** Every coding agent (Claude Code, Codex, Cursor, …) and every human teammate reads this file before working. Hackathon staff can review it to see what we planned, why, and how we work.
> **If a decision changes, update this file in the same PR.**

---

## 1. What we're building

**Photoval** is a mobile-first web app (installable PWA) for festival attendees. It does four things:

1. **Upload**: anyone at the festival uploads photos and short clips from *before*, *during*, and *after* the festival.
2. **AI story videos**: the system picks the best shots with computer vision and auto-generates vertical videos and collages set to the festival's music, telling the whole story of the experience.
3. **Find me**: a user scans their face, and Photoval finds every photo in the gallery they appear in.
4. **Tag people**: tap a detected face and tag a friend.

Context: a 24h hackathon with a team of 3.

Hard constraints:
- **Everything is free.**
- **Host locally wherever possible.**
- **Easy to scale.**
- **As easy as possible to use on a phone.**

---

## 2. Decisions (validated with the team)

| Topic | Decision |
|---|---|
| Stack | React + Vite + TypeScript + Tailwind (PWA) · FastAPI (Python 3.12) · Python worker (Dramatiq on Redis) · PostgreSQL 16 + pgvector · **SeaweedFS** (S3-compatible; MinIO images are no longer published) · FFmpeg |
| Hardware | Windows laptop with an NVIDIA GPU (RTX 4050, 6 GB). **Hybrid setup**: Postgres / Redis / SeaweedFS / Caddy run in Docker; the API and the GPU worker run **natively** in a Python venv |
| Auth | **Unique username + password** (`users` table, salted `scrypt`, case-insensitive unique username) + multi-device bearer tokens (`device_sessions`, mirrored in httpOnly `pv_token` cookie). Enter 6-char festival code or scan QR (in-app camera scanner) → Create account (unique username + password → tear ticket pass) or Sign in (resumes photos, favorites, Wrapped, festivals & client-side AES-GCM encrypted `face_vault` across devices) |
| Organizer accounts | Organizers **sign up with email + password** (hashed with stdlib scrypt; 30-day server-side session in an httpOnly `pv_org` cookie, `SameSite=Strict`). A festival can be changed **only by the account that owns it**; there is no shared admin key. No email verification or self-service password reset (no email service): `scripts/assign_organizer.py` resets passwords and gives ownerless festivals (seeded or older ones) to an account |
| Visibility | Media is **public within the festival** by default. The uploader can mark an item **private**: hidden from the gallery, face search and recap, but still used in the uploader's own story |
| Phases (pre/during/post) | **EXIF date only**: compare `DateTimeOriginal` (video: ffprobe `creation_time`) to the festival's start/end in the festival's timezone. If there's no EXIF, use the **upload time** |
| Music | The festival admin uploads **licensed / royalty-free** tracks per festival. No copyrighted lineup tracks. When creating a video the **user picks one of them** (with a 10 s preview) or **Auto** (a track long enough for the video) |
| Video photos | The user narrows the photos with two filters: **Photos I'm in** (their "Photos of me") and **Photos I uploaded**. None = uploads + Photos of me; both = their uploads they're in. Then a **preview** shows exactly the photos the video will use; they can remove (✕) and reorder (long-press + drag) them before rendering |
| Festival look | Every video gets the festival's look (`render/decor.py`), always on: an **always-present border** (woven wristband bands with the festival name, or the organizer's uploaded frame), **stickers baked into the photos** (they move with the photo and change from photo to photo, never covering a face: logo, hashtag, "DAY 2" stamp from the photo's time, mini ticket, wristband, sparkles, plus organizer PNGs), **lower thirds** ("FEST · DAY 2 · 23:40") on some photos, and muted **light sweeps** in the theme colour every few bars. Colours come from the festival logo (softened). No confetti bursts on photos |
| Photo motion | Photos **hold still** in videos (no Ken Burns slide); `PHOTO_MOTION=0.10` brings the slow pan/zoom back. Beat effects, transitions and title cards still move |
| Generated outputs | Personal **Story** (~45–60s, chapters pre → during → post) · personal **Hype edit** (~15–20s, festival phase only, cut length follows the music: 4 beats in quiet bars, 2 in normal ones, every beat for 2 bars after the drop; effects on the beats in between) · festival-wide **Recap** (Story preset, best photos of everyone) · **Collage** image (3×3). All **9:16, 1080×1920** |
| Face privacy | **Explicit consent.** Selfie images and embeddings are **never stored on the server** (no DB, no disk, no logs). For one-tap refresh without re-scanning, the 3-angle face signature can be saved **strictly on the user's phone** (`localStorage`, wiped on "Forget my face" or leaving the festival). Only face vectors from gallery photos are stored in Postgres. There's a "Hide me" opt-out |
| Tagging | **Manual tap-to-tag**: tap a detected face box → pick a festival member's nickname. No automatic propagation |
| Uploads | Photos (JPEG / PNG / HEIC) **and short videos (≤ 15s)**. Includes a PWA **IndexedDB offline upload queue** (`lib/offlineQueue.ts` + `hooks/useOfflineSync.ts`) that saves items locally when offline or if the connection drops mid-upload, displays a pending count badge, and auto-syncs once online |
| AI photo selection | Weighted quality score (§6) + CLIP near-duplicate removal + MMR diversity |
| Demo data | A seed script bulk-imports a folder (CC-licensed Unsplash/Pexels festival photos + our own hackathon selfies/group shots) |
| Brand / language | **Photoval**, English UI |
| Face models | InsightFace **buffalo_l** ONNX files (SCRFD + ArcFace) run through our own small onnxruntime wrapper (`worker/vision/faces.py`), because the `insightface` pip package needs a C++ compiler on Windows. These models are licensed for non-commercial/research use: fine for the demo, swap them before any commercial launch. They run on **CPU** (`ONNX_DEVICE=cpu`, ~50–100 ms per photo) because onnxruntime-gpu 1.32 needs CUDA 13 DLLs while torch ships CUDA 12. CLIP and FFmpeg NVENC use the GPU |
| Renderer | Classic **Story**, **Hype edit**, **Recap**, and **Collage** generate frames in Python (subpixel `warpAffine` punch-zoom, optional Ken Burns, flashes, fades) and pipe them into **one** FFmpeg NVENC process together with the music. Alongside that, **My Story** offers two optional **Remotion** WebGL2 templates (`cinema_recap` 12 shots, `kinetic_hype` 10 shots) rendered via `worker/render/remotion_bridge.py` + `renderer/` |

---

## 3. Architecture

```
 Phone (PWA)
     │ HTTPS (required for camera access)
     ▼
 Cloudflare quick tunnel (free, no account)  ──►  Caddy :8080 (Docker)
                                                 ├─ /api     → FastAPI :8000 (native, venv)
                                                 └─ /        → frontend (Vite :5173, `npm run dev` or `npm run preview`)

 FastAPI ──► PostgreSQL + pgvector (Docker :5432)
    │
    └─ enqueue ─► Redis (Docker :6379) ─► Dramatiq worker (native, CUDA GPU)
                                            ├─ InsightFace / OpenCLIP / OpenCV / librosa
                                            ├─ FFmpeg (h264_nvenc)
                                            └─ reads/writes SeaweedFS S3 (Docker :8333, private bucket "photoval")
```

- **Uploads** go through the API, which streams them into object storage. **All downloads** (thumbnails, large previews, video proxies, originals, renders) are streamed by the API with HTTP Range support (iOS needs it for video) **after a visibility check**. The bucket is private, so privacy is enforced in exactly one place. Scaling path: swap to CDN-signed URLs.
- **Why the hybrid setup:** GPU inside Docker on Windows needs WSL2 + the NVIDIA Container Toolkit, which can eat hours at a hackathon. Dockerfiles for the API and worker still exist for the scaling story.
- **Scaling story:**
  - The API is stateless → N replicas behind a load balancer.
  - Workers scale horizontally on GPU nodes (queue-based).
  - SeaweedFS → S3 / Cloudflare R2 with only an env change (`S3_*`).
  - Postgres → any managed Postgres with pgvector.
  - Caddy → any CDN or ingress.

### Windows gotchas (read before setting up the worker)
- **RQ and Celery don't work well on Windows** (they rely on fork). We use **Dramatiq**: `dramatiq worker.tasks --processes 1 --threads 2`.
- Install **torch with CUDA first**, then `onnxruntime-gpu`. `import torch` **before** `onnxruntime` so the CUDA/cuDNN DLLs are loaded.
- Everything must fall back to CPU (`CUDAExecutionProvider` → `CPUExecutionProvider`) if the GPU setup fails.
- FFmpeg must be on `PATH`. Check it with `ffmpeg -encoders | findstr nvenc`.

---

## 4. Repo layout

```
AGENTS.md  CLAUDE.md  README.md
docker-compose.yml        postgres (pgvector/pgvector:pg16), redis, seaweedfs, caddy
Caddyfile                 :8080 → /api → host:8000, / → host:5173
infra/seaweedfs/s3.json   S3 credentials for SeaweedFS
.env.example              copy to .env, never commit .env
backend/
  pyproject.toml
  app/                    FastAPI app
    main.py config.py db.py models.py schemas.py storage.py auth.py access.py queue.py streaming.py
    routers/  festivals.py media.py search.py tags.py renders.py organizers.py admin.py
  worker/                 Dramatiq worker (GPU)
    tasks.py (actors) check_gpu.py ffmpeg_tools.py
    ingest/   pipeline.py images.py phase.py
    vision/   runtime.py faces.py (SCRFD+ArcFace ONNX)  clip.py (OpenCLIP ViT-L-14 + LAION aesthetic)  quality.py  scoring.py
    render/   beats.py (librosa)  select.py  timeline.py  compose.py (frame pipe → ffmpeg)  fx.py (transitions + beat effects)  titles.py (animated title cards)  decor.py (festival stickers, border, light sweeps)  collage.py  edit_config.py  remotion_bridge.py  job.py
  alembic/                DB migrations
  scripts/seed.py         bulk import a folder into a festival
  scripts/assign_organizer.py  give a festival to an organizer account, reset a password
  scripts/seed_demo.py    create the demo organizer account and its seed festivals
  scripts/face_report.py  face-match quality report (per-person matches, threshold gap, identities.jpg)
  scripts/reanalyze_tracks.py  re-run beat analysis for tracks uploaded before a beats.py change
  tests/
frontend/
  src/
    pages/ (Join Gallery Upload Viewer FindMe Story Me Landing OrganizerAuth Admin)  components/  api/ (client.ts + types.ts)  hooks/  lib/ (offlineQueue.ts)
  vite.config.ts          (vite-plugin-pwa)
renderer/                 Remotion WebGL2 templates (CinemaRecap, KineticHype)
  render.mjs              Headless Remotion CLI invoked by remotion_bridge.py
  scripts/build-bundle.mjs
  src/
    Root.tsx              shaders/WebGLPhotoStage.tsx  templates/ (CinemaRecap, KineticHype)  types/editConfig.ts
```

---

## 5. Data model (PostgreSQL + pgvector)

| Table | Columns |
|---|---|
| `festivals` | id, name, code (short, unique), start_at, end_at, timezone, cover_key, organizer_id (nullable = no owner yet) |
| `organizers` | id, name, email (unique, lowercase), password_hash, created_at |
| `organizer_sessions` | token_hash, organizer_id, expires_at |
| `users` | id, username, username_lower (unique), password_hash (scrypt), face_vault (client-side AES-GCM encrypted face signature backup; unreadable by server), created_at |
| `members` | id, festival_id, user_id (nullable FK → users), nickname, token_hash, discoverable, is_official, created_at |
| `device_sessions` | id, member_id, token_hash (unique), created_at (multi-device tokens) |
| `media` | id, festival_id, uploader_id, kind (`photo`\|`video`), key, content_type, thumb_key, large_key, proxy_key, client_taken_at, w, h, duration, taken_at, taken_at_source (`exif`\|`upload`), phase (`pre`\|`during`\|`post`), is_private, status (`pending`\|`processing`\|`ready`\|`failed`), scores jsonb, score float, clip_emb vector(768), best_segment jsonb (videos) |
| `faces` | id, media_id, frame_ts (videos), bbox jsonb, det_score, emb vector(512), search_blocked bool, tagged_member_id (nullable) **plus an HNSW index on `emb` with cosine ops** |
| `appearances` | member_id, media_id, source (`search`\|`tag`). This stores "photos of me" as **plain links, not biometrics** |
| `favorites` | member_id, media_id, created_at. Powers both public photo/clip **likes** (aggregated into `MediaOut.like_count` and used to rank the gallery feed) and each member's saved Favorites list (including others' public uploads) |
| `tracks` | id, festival_id, title, key, bpm, beats jsonb, downbeats jsonb, beat_strengths jsonb (0..1 per beat) |
| `festival_events` | id, festival_id, title, stage (nullable), start_at, end_at, created_at. Organizer schedule slots used by Festival Wrapped |
| `renders` | id, festival_id, member_id (nullable for recap), kind (`story`\|`hype`\|`recap`\|`collage`), status, progress, output_key, params jsonb, error |

---

## 6. Processing pipeline (worker)

1. **Ingest** (one job per uploaded item):
   - Decode the file (HEIC via `pillow-heif`) and fix EXIF orientation.
   - Write webp thumbnails at 400px and 1080px.
   - Read the capture time and compute the phase (§2).
2. **Video**:
   - Transcode a 720p H.264 proxy (`h264_nvenc`).
   - Sample 1 fps and run faces + CLIP + quality on each frame.
   - `best_segment` = the 2–4s window with the highest average score. The poster frame becomes the thumbnail.
3. **Faces**:
   - InsightFace `buffalo_l` (SCRFD detector + ArcFace 512-d) produces boxes + embeddings → stored in `faces`.
4. **CLIP + quality score**:

   ```
   score = 0.30 * aesthetic   (LAION aesthetic predictor on CLIP ViT-L-14 embedding)
         + 0.20 * sharpness   (OpenCV Laplacian variance, normalized)
         + 0.10 * exposure    (histogram not clipped)
         + 0.20 * people      (faces, bigger/central faces; +bonus if the requesting member appears; the bonus is applied at selection time)
         + 0.20 * vibe        (CLIP zero-shot: "concert stage lights", "crowd at festival", "friends hugging", ...)
   ```

5. **Selection** (`render/select.py`):
   - Build the candidate set.
     - Story/Hype: own uploads + `appearances`.
     - Recap: all public items.
   - Pick in score order and **drop items with CLIP cosine > 0.92** to an already-picked item.
   - Use **MMR** to keep the picks diverse.
   - Take the top-N per phase, sorted chronologically.
6. **Beats**:
   - Run librosa beat/downbeat tracking **once, when a track is uploaded**, and store the results on `tracks`.
   - Each beat also gets a **strength** (0..1: onset peak near the beat + loudness), so drops and big hits score high. Tracks uploaded before this have none; run `python scripts/reanalyze_tracks.py`, otherwise the renderer falls back to "downbeats are strong".
7. **Render** (`render/compose.py`, frames piped into FFmpeg NVENC, 1080×1920 @ 30fps):
   - Each photo becomes a segment (held still by default; `PHOTO_MOTION` > 0 adds Ken Burns). Wide photos are first **face-aware cropped** (to 0.7 when there are faces, widened until every face fits; to 0.85 without faces), then placed on a blurred-background fill. Near-9:16 photos fill the frame, with the crop **shifted towards the faces** (falling back to the blurred layout if the faces can't all fit).
   - Each clip becomes a segment trimmed to `best_segment`.
   - Segments are cut to the **beat grid**, then muxed with the track (fade in/out).
   - **Beat hierarchy** (issue #21, `render/fx.py`): cuts fall on **strong beats** (beat 1 or 3 of the bar; Hype also cuts on every beat right after the drop, decided 2026-12-12) and carry a **transition centered on the beat** (whip-pan, zoom-through, flash, glitch, crossfade), so its visual hit lands exactly on the beat and the frame count is unchanged. The **weak beats** inside a photo get short **effects** (zoom pulse, exposure pulse, shake, RGB split, vignette) whose intensity follows the beat strength. The biggest energy jump in the used part of the track is the **drop** and gets a full-strength zoom-through; if it falls on a title card it moves to the next real cut. **Flash, glitch and RGB split are reserved for the loudest 10% of beats.**
   - If `PHOTO_MOTION` > 0, Ken Burns moves **towards the faces** (push in / pull back from the size-weighted face center); without faces it alternates push-in, pan and pull-back. Photo segments and title-card freeze frames use the same value, so card hand-overs stay seamless.
   - The selection (or the user's own ordered `media_ids`) and the beat fitting live in `job.make_plan()`, used by both the preview endpoint and the render, so **the preview is exactly what gets rendered**.
   - Tracks are picked among those long enough for the video (else the longest).
   - **Festival look** (`render/decor.py`): `load_festival_theme()` builds a palette from the logo (k-means, softened) and loads the organizer's `festival_assets`. Stickers + lower thirds are baked into each still once (`decorate_still`, placed on the visible photo, away from faces); the border and light sweeps are a per-frame `finish` hook in `compose.render` (cheap edge-strip blends). Sweep times come from the timeline (`Timeline.sweeps`, on downbeats, not over title cards).
   - **Title cards** (`render/titles.py`): each card has its own animated, beat-aware style and covers only part of the screen, over a dimmed freeze-frame of the photo that follows it:
     - intro **slab** (angled colour bands with the festival name and dates),
     - **Before** = **ticket** that drops in tilted and flies off,
     - **The Festival** = **neon** letters typed on the beat with a glitch exit,
     - **After** = **polaroid** of the chapter's first photo,
     - outro = **burst** (logo, rotating rays, confetti) over the last photo.

     The card's background is exactly that photo's first frame, so when the card leaves, the photo continues without a cut. The cut *into* a card uses a matching transition (whip into the ticket, glitch into neon, zoom-through into the polaroid).
   - **Story**:
     - Intro card, a card per chapter, and the outro card.
     - Each photo gets 2 or 4 beats to hit ~50s. The 4-beat holds go to the **best photos, but only in quieter bars** (a small dynamic programme over the playback order; never in the loudest quarter). Whip / zoom-through on loud downbeats, crossfades otherwise; light effects only on strong inner beats.
   - **Hype**:
     - Festival phase only.
     - Cut length follows the music: **4 beats in quiet bars, 2 in normal ones, every beat for the 2 bars after the drop** (flat energy, e.g. tracks without beat strengths, keeps 2). Loud downbeat cuts get flash / glitch, other downbeat cuts whip / zoom-through, beat-3 and post-drop cuts are hard cuts with a punch-zoom; the beats in between get an effect.
   - **Collage**: Pillow 3×3 grid of the top 9 with festival branding (1080×1920 PNG).
   - Progress is written to `renders.progress`, and the frontend polls it.

Tunable thresholds (put them in `config.py`, not inline): face match cosine similarity **0.40**, dedupe **0.92**.
The face threshold was validated on the 152-item seed set (397 faces): true matches scored 0.43–0.98 and the closest non-matches 0.16–0.37, so 0.40 sits in the gap. Re-check with `python scripts/face_report.py --festival <CODE>` after adding photos, before changing it.

---

## 7. API (FastAPI, prefix `/api`)

Auth: member token in `Authorization: Bearer <token>`. Admin endpoints need a logged-in organizer (`pv_org` cookie) and only act on that organizer's festivals; anyone else's answers 404.

| Method & path | Purpose |
|---|---|
| `POST /festivals/{code}/join` `{nickname, password, mode}` · `POST /auth/login` `{username, password}` | Create unique account (409 if taken) or sign in across devices → `{token, member, festival, face_vault}` |
| `GET /me/festivals` · `POST /me/festivals/switch` `{festival_id?\|code?}` · `PUT /me/face-vault` | List joined festivals / switch or join another festival without signing out / sync client-encrypted face vault |
| `GET /festivals/{code}` | Public festival info |
| `POST /media` (multipart, multiple files, `is_private`, optional `taken_at`) | Upload → enqueue ingest |
| `GET /media?phase=&cursor=` | Gallery feed (public + own private), sorted by `like_count` descending then capture/upload time descending; includes `like_count` on each `MediaOut` |
| `GET /media/{id}` | Detail, including faces (bbox) + tags |
| `PATCH /media/{id}` | Toggle private (owner only) |
| `DELETE /media/{id}` | Delete (owner only) |
| `POST /media/{id}/favorite` · `DELETE /media/{id}/favorite` · `GET /me/favorites` | Like / unlike a visible festival photo or clip (increments/decrements public `like_count` and saves/unsaves to Favorites) / list saved favorites |
| `GET /media/{id}/{thumb\|large\|video\|original}` | Stream a file (Range support) after a visibility check |
| `GET /me` | Validate the token and re-sync the auth cookie |
| `POST /search/face` (1–5 selfies + `consent=true`, optional `return_profile=true`) | Ranked matches across all pose frames (max similarity per photo). Excludes others' private items and `search_blocked` faces. **Never persisted server-side**; when `return_profile=true`, returns the vectors to the phone for on-device `localStorage` |
| `POST /search/face/probe` (live frame + `target` + `consent=true`) | Live Revolut-style verification probe: fast SCRFD landmark framing & head-turn yaw check (`center` → `side_any` → opposite side); embeds via ArcFace only when the pose passes. Frames & vectors live strictly in memory |
| `POST /search/face/vectors` (`{vectors, consent: true}`) | One-tap refresh using on-device face vectors (1–5 × 512-d). Never persisted or logged server-side |
| `POST /search/face/discoverable` (`{discoverable, vectors?, consent}`) · `POST /search/face/hide-me` (selfie) | Toggle face-search discoverability ON/OFF (`members.discoverable` + sets `search_blocked` on matching & tagged faces; vectors live strictly in memory). New uploads matching already-blocked gallery faces are auto-blocked on ingest |
| `POST /appearances` `{media_ids}` · `GET /me/photos` · `GET /me/photos/download` | "Add to my photos" / list them / download all visible originals as a `.zip` (`ZIP_STORED`, enforces `visible_media`) |
| `GET /members?q=` | Prefix nickname autocomplete (returns `[]` when `q` is empty; never dumps all members) |
| `POST /faces/{id}/tag` `{member_id}` · `DELETE /faces/{id}/tag` · `GET /me/tagged` | Tag / untag (also creates an `appearances` row) / list photos where others tagged you |
| `GET /me/wrapped` | Personal Festival Wrapped: persona, stats, top co-appearing squad members (who you appeared with most), best shot, and what you were doing during each organizer `festival_event` (or automatic time-of-day chapters if no schedule is configured) |
| `GET/POST /admin/festivals/{id}/events` · `POST /admin/festivals/{id}/events/sample` · `DELETE /admin/festivals/{id}/events/{event_id}` | Organizer festival schedule slots (title, optional stage, start/end) powering Festival Wrapped event recaps |
| `POST /renders` `{kind, template?, track_id?, with_me?, by_me?, media_ids?}` · `GET /renders/{id}` · `GET /renders/{id}/file` · `GET /me/renders` | Generate a story (`template`: null = Python Story, `cinema_recap` | `kinetic_hype` = Remotion) / hype / collage, then poll status. `track_id` null = Auto; `media_ids` = the user's ordered selection from the preview or exact gallery picker (re-filtered server-side so others' private items are excluded). `/me/renders` also includes finished festival recaps |
| `POST /renders/plan` (same body) | Preview: the media the video will use, in order (with chapters for a story), the track and the length. Send it again with `media_ids` after edits |
| `GET /renders/candidates?with_me=&by_me=` | How many photos each filter gives (for the live counts) |
| `GET/POST /admin/festivals/{id}/assets` (`file`, `kind`=sticker\|frame) · `DELETE /admin/festivals/{id}/assets/{asset_id}` · `GET /festivals/{code}/assets/{id}` | Organizer stickers (RGBA PNG, ≤600 px) and one full-screen border frame (transparent centre required) for the videos; served publicly like the logo |
| `GET /tracks` · `GET /tracks/{id}/audio` | The festival's tracks for the picker (with `preview_start`) and their audio (Range support) |
| `DELETE /appearances/{media_id}` | Remove from "photos of me" |
| `POST /organizers/signup` `{name, email, password}` · `POST /organizers/login` `{email, password}` · `POST /organizers/logout` · `GET /organizers/me` | Organizer account and session cookie. Password ≥ 8 chars; 5 failed logins for an email → 429 for 5 minutes |
| `POST /admin/festivals` | Create a festival (multipart: required logo photo, optional 6-char `[A-Z0-9]{6}` code, auto-generated if blank) |
| `POST /admin/festivals/{id}/logo` | Replace a festival's logo image |
| `POST /admin/festivals/{id}/tracks` | Upload a music track (beats are computed on upload) |
| `POST /admin/festivals/{id}/recap` | Trigger the festival recap |
| `GET /admin/festivals` · `GET /admin/festivals/{id}/stats` · `GET /admin/renders/{id}/file` | List / stats / recap file |
| `GET /admin/festivals/{id}/members` · `PATCH /admin/festivals/{id}/members/{member_id}` `{is_official}` | List festival members and grant/revoke the Official Photographer verified badge (owner only) |
| `GET /festivals/{code}/logo` | Public festival logo image used on the tear-ticket pass |
| `GET /public-url` | Active public base URL for join links & QR codes (`PUBLIC_URL` → `data/tunnel_url.txt` written by `-Tunnel`/`--tunnel` → request host) |
| `GET /festivals/{code}/qr.png` | Join QR code (public, encodes `<public-url>/f/<code>`, `Cache-Control: no-store` so tunnel updates show immediately) |

**Contract rule:** request/response models live in `backend/app/schemas.py` (pydantic) and are mirrored in `frontend/src/api/types.ts`. If you change one, change the other in the same PR.

---

## 8. Frontend screens (mobile-first)

Design rules:
- Bottom navigation within thumb reach.
- Big tap targets (≥ 44px).
- Works one-handed.
- Dark theme by default (festival at night).
- Visual system: Obsidian `#09090b` / Graphite `#141417`–`#1e1e23` dark palette with `#8a2be2` → `#ffa500` gradient accent, minimalist `PV` monogram app icon (`frontend/public/icon.svg`), SF Pro Display font, WebGL2 `Aurora` background, WebGL `WarpText` festival titles, and unified glass `PillNav` bottom dock with centered `+` Upload button.
- Desktop mode: attendee pages, bottom sheets, and viewer/modal action bars center cleanly over the full-bleed `Aurora` background (`max-w-lg` for `Me` / `FindMe` / `Story` / `Upload` / `Gallery` header / sheets / modals, `max-w-5xl` multi-column Masonry for the main Gallery grid; `<640px` phone layouts stay untouched), and `Viewer` adds `←`/`→`/`Esc` keyboard shortcuts and desktop prev/next buttons.
- Loading, empty and error states on every screen.

1. **Join**: enter the 6-character code in React Bits `CodeSlots` (no submit button; auto-redirects on valid code, red error slots + warning below on invalid code) or open via QR `/f/{code}` → pick a nickname → tear the React Bits `TearTicket` pass showing the festival logo and chosen nickname on the stub (works identically via drag or click/tap; waits 1s after tear before entering).
2. **Gallery**:
   - Rounded frosted header (`rounded-b-[32px]`, centered `max-w-lg`) with `WarpText` festival title and full-width spring-animated **All / Before / During / After** phase tabs.
   - React Bits spring-animated `Masonry` grid (`Masonry.tsx` / `Masonry.css`, original colors and original `w`/`h` aspect ratios, blur-to-focus scroll reveal, hover zoom + captions and drag-to-reorder on desktop; 2 columns on phone, `columnWidth=240` auto columns in `max-w-5xl` on desktop) with infinite scroll, video/private badges, processing placeholders, a custom **Verified** badge (`IconVerified`) on the bottom-left for Official Photographer uploads, and a live like heart + count pill on the bottom-right (ordered by most-liked first, re-sorting optimistically on like/unlike).
3. **Upload** (floating + button):
   - Two clean entrypoints: **in-app fullscreen live camera (`CameraModal.tsx`, `getUserMedia` + `MediaRecorder`)** with Photo/Video mode pill, front/back flip, 15s circular recording progress ring, and multi-shot capture queue (avoids the OS Camera/Camcorder/Files chooser) + **Photo library** multi-select (uses a fallback when `crypto.randomUUID()` is unavailable so LAN HTTP phone testing works too).
   - Client-side resize to 2048px (`browser-image-compression`) to save festival 4G. Keep EXIF, or read `taken_at` client-side and send it along.
   - Reject videos over 15s client-side.
   - Per-file progress, a private toggle, and a **PWA IndexedDB offline queue** (`offlineQueue.ts` + `useOfflineSync.ts`): shows an offline status banner, saves items locally if offline or if the connection drops mid-upload, renders a **"Queued offline (N)"** preview card + BottomNav `+` badge, and auto-syncs on reconnect.
4. **Viewer**:
   - Full-screen with swipe between items (plus `←`/`→`/`Esc` keyboard shortcuts and desktop prev/next arrows), header `"Official"` pill + bottom-left verified badge on Official Photographer uploads, "I'm in this", like heart with live count, download, and owner private/delete controls.
5. **Find me**:
   - **Allow face search** ON/OFF toggle (`POST /search/face/discoverable`), also available on **Me**.
   - Consent sheet → **Revolut-style fullscreen live front-camera verification (`getUserMedia`)** with real-time SCRFD landmark pose tracking via `POST /search/face/probe` (no photo upload picker). Automatically guides and verifies **Center → Left → Opposite side** with live oval ring color/progress, framing prompts (`Move closer`, `Center your face`, `Turn slightly left`, `Turn to the other side`), haptic feedback, and a green verified checkmark. Shows a clear HTTPS/permission prompt if the live camera is unavailable instead of silently opening an image uploader.
   - Saves the 3-angle face signature **only on the user's phone (`localStorage`)** so opening **Find me** auto-refreshes (and offers a 1-tap **Refresh** button) for new photos without re-scanning, plus **Rescan face** and **Forget my face** actions (also cleared when leaving the festival).
   - Explicit scanning spinner state, results grid with checkboxes showing only photos not already in "Photos of me" (with an "all caught up" state if every match is already saved) → "Add to my photos".
6. **My Story** & **Festival Wrapped** (`/wrapped`):
   - **Festival Wrapped** banner (also accessible from **Me**) opens a fullscreen tap/swipe Spotify-Wrapped-style story deck showing your festival persona, key stats, **Your Festival Duo!** (detected via shared `appearances` or automatic face-embedding clustering — no tagging required), **what you were doing during each festival event** (matched to organizer schedule slots or auto time-of-day chapters), AI top shot, and a canvas-generated shareable PNG summary card.
   - Buttons: **My Story / Hype edit / Collage** → in **My Story**, pick between **Classic Story** (Python AI with photo filters, music picker, and drag/remove `Preview photos`) or the two **Remotion** templates (**Cinema Recap** · 12 shots, **Kinetic Hype** · 10 shots with exact-count gallery selector). **Hype edit** and **Collage** use the Python AI flow.
   - Live progress (poll every 2s) → player → share via the Web Share API (file) or download.
7. **Me**: "Photos of me" (with **Download all** `.zip` export) / "Favorites" / "My uploads" tabs, quick **Wrapped** button, **Allow face search** toggle, right-side **My festivals** switcher drawer, sign out on this device.
8. **Organizer landing** `/landing` (public, responsive for phone and desktop; linked from the code-entry screen as "Organizing a festival?"): hero with **List your festival** (→ signup) and log in, how it works, and what the festival gets (crowd uploads, branding, shareable videos, Find me, private uploads). Visuals are CSS mock-ups; it only advertises features that work today.
9. **Admin** `/admin` (organizer login at `/organizer/login`, signup at `/organizer/signup`): shows only your festivals; create a festival (requires uploading a festival logo photo; custom codes must be 6-char `[A-Z0-9]{6}` or left blank to auto-generate), replace festival logo, show its QR, upload tracks, upload video stickers / a border frame, grant/revoke **Official photographers** verified badges, manage **Schedule & events (Wrapped)** (plus 1-tap sample schedule), trigger and view the recap, see stats.

---

## 9. Team, ownership & timeline

| Owner | Area | Owns directories |
|---|---|---|
| **A**: Backend/Infra | API, DB, storage, auth, admin, seed, tunnel | `docker-compose.yml`, `Caddyfile`, `backend/app/`, `backend/alembic/`, `backend/scripts/` |
| **B**: AI/Worker/Render | ingest, vision, selection, beats, video/collage rendering | `backend/worker/` |
| **C**: Frontend | PWA, all screens, design | `frontend/` |

Shared files (`AGENTS.md`, `backend/app/schemas.py`, `frontend/src/api/types.ts`, `backend/app/models.py`): announce changes to the team, and keep PRs small.

| Hours | A | B | C |
|---|---|---|---|
| 0–2 | docker-compose, Caddy, FastAPI skeleton, models + alembic, tunnel tested on a phone | venv, verify CUDA (`check_gpu.py`: torch + onnxruntime + InsightFace + CLIP) | Vite + Tailwind + PWA scaffold, routing, design tokens |
| 2–8 | join/token, upload → object storage, gallery API, enqueue ingest | ingest: thumbs, EXIF, phase, faces, CLIP, scores | Join, Gallery, Upload screens |
| 8–14 | face search, appearances, tags, renders API | beats, selection, Story renderer, then Hype | Viewer + tagging, Find me, My Story |
| 14–18 | admin endpoints, seed script, recap job | collage, video ingest (proxy, frames, best segment) | Admin page, video tiles, share |
| 18–21 | bug bash, load seed data (150+ items) | tune thresholds and render looks | polish, empty/loading states, PWA icons |
| 21–24 | **everyone**: buffer · pre-render backup videos · pitch deck · rehearse the demo on real phones over the tunnel | | |

**Cut-line priority.** If time runs short, drop from the bottom; never start a lower item while a higher one is broken.
1. Join / upload / gallery
2. Ingest + face search
3. Story video
4. Hype edit
5. Collage
6. Tagging
7. Recap
8. Video uploads (riskiest; start only once the photo pipeline is solid)

---

## 10. Workflow rules (for agents and humans)

### Tasks
- Work is tracked in **GitHub issues** with labels `owner:A-backend`, `owner:B-ai`, `owner:C-frontend`, `demo` and `pitch`. `ready-now` means no blockers. Assign yourself before starting, and reference the issue in your PR (`Closes #N`).

### Git
- **Document every change in `AGENTS.md`** in the same PR (decisions, API endpoints, frontend screens/flows, and constraints).
- **Nobody pushes directly to `main`**, humans and agents alike. All work lands through a pull request (flow below). Never force-push `main`.
- `main` must always run. Branch names: `feat/<area>-<thing>` (e.g. `feat/worker-faces`, `feat/fe-gallery`), `fix/<thing>`, `docs/<thing>`, `chore/<thing>`. One issue per branch.
- **Small PRs**, merged fast. Rebase on `main` often, since three people are pushing for 24h.
- **Conventional commits**: `feat(worker): add face detection`, `fix(api): ...`, `docs: ...`, `chore: ...`.
- Stay inside your owner's directories unless the change is coordinated.
- Never commit `.env`, model weights, uploaded media, `seed_photos/`, `node_modules/`, or `.venv/`.

### Pull request flow (required for every change)
```powershell
# 1. start from a fresh main
git checkout main; git pull
git checkout -b feat/<area>-<thing>

# 2. work in small conventional commits ... then, before opening the PR:
git fetch origin; git rebase origin/main
cd backend; ruff check .; pytest; cd ..          # if you touched backend/
cd frontend; npm run build; cd ..                # if you touched frontend/

# 3. push + open the PR against main
git push -u origin feat/<area>-<thing>
gh pr create --base main --title "feat(area): short summary" --body "..."

# 4. merge once it's green (merge commit, then delete the branch)
gh pr merge <number> --merge --delete-branch
```
- **PR description:** what changed and why · **how it was verified** (commands run, phone tested?) · what is *not* verified yet · `Closes #N` · a screenshot or video for UI changes.
- **Review:** at hackathon pace the author may merge their own PR once the checks pass and the description is complete. **Exceptions** that need one teammate's OK first: changes to shared contracts or schema (`backend/app/schemas.py`, `frontend/src/api/types.ts`, `backend/app/models.py`, `backend/alembic/versions/`), to `docker-compose.yml`, or to the decisions in this file.
- **Migrations:** at most one Alembic revision per PR. If two PRs both add a revision, the second one runs `alembic merge heads` (or rebases its `down_revision`) before merging.
- **After any merge, everyone syncs:**
  ```powershell
  git checkout main; git pull
  cd backend; alembic upgrade head      # if migrations changed (then e.g. scripts/reanalyze_tracks.py if the PR says so)
  pip install -e ".[dev]"               # if backend deps changed
  cd ../frontend; npm install           # if frontend deps changed
  ```
- **Agents** (Claude Code etc.) follow the same flow: create a branch, open a PR with the description above, merge when green, and leave a teammate's uncommitted local changes alone (use `git worktree` or `git stash` if needed).

### Coding conventions
- **Python:**
  - 3.12, type hints everywhere, pydantic v2 schemas.
  - `ruff` for lint + format.
  - SQLAlchemy 2.0 + Alembic for DB changes (never hand-edit a DB).
  - Config only via `app/config.py` (pydantic-settings, reads `.env`).
- **TypeScript:**
  - `strict` mode, ESLint + Prettier.
  - Functional React components + hooks.
  - Tailwind for styling.
  - All API calls go through `frontend/src/api/` (no inline `fetch` in components).
- Heavy work (anything over ~200ms, or anything touching ML/FFmpeg) **always** runs in the worker, never inside a request handler. One exception: `POST /search/face`, which embeds a single selfie synchronously. That uses a shared model instance in the API process.
- Models are loaded **once per process** (module-level lazy singletons), never per job.
- Every worker job must be **idempotent** (safe to retry) and must set `status=failed` + `error` on exception.

### Privacy rules (non-negotiable)
- Selfie images and selfie embeddings are **never persisted on the server**: no DB, no disk, no logs. (The optional 3-angle face signature for one-tap refresh lives exclusively in the user's own browser `localStorage` and can be deleted anytime via "Forget my face" or leaving the festival.)
- Face search requires `consent=true` in the request, and the UI shows a consent sheet first.
- Private media never appears to anyone except its uploader: gallery, search, recap, other people's stories.
- `search_blocked` faces are never returned by face search.

### Definition of done
- [ ] Tests for the logic pass (`pytest backend/tests`, frontend `npm run lint && npm run build`).
- [ ] Works **on a real phone over the tunnel**, not just on desktop.
- [ ] No new secrets in git. `.env.example` is updated if a new variable was added.
- [ ] `AGENTS.md` is updated if a decision, endpoint, table or command changed, and the status checklist (§12) is ticked.

---

## 11. How to run

**One command** (after the prerequisites below):
- **Linux / macOS**: `./start.sh` (`--tunnel` adds the phone HTTPS URL, `--setup-only` installs without running).
- **Windows**: `.\start.ps1`, or double-click `start.cmd` (`-Tunnel` adds the phone HTTPS URL, `-SetupOnly` installs without running).

Both launchers set up whatever is missing, start infra, API, worker and frontend, and print all clickable local/LAN/tunnel page URLs (`/`, `/admin`, `/find`, `/upload`, `/story`, `/me`, `/api/docs`); Ctrl+C stops the apps. The manual steps are below.

> Prerequisites: Docker Desktop, Python 3.12, Node 20+, FFmpeg on PATH (`winget install Gyan.FFmpeg`), NVIDIA driver, `cloudflared` (`winget install Cloudflare.cloudflared`). First run downloads ~1.3 GB of models into `models/`.

```powershell
# 0. config
copy .env.example .env

# 1. infra (Postgres+pgvector, Redis, SeaweedFS, Caddy)
docker compose up -d

# 2. backend (native venv)
cd backend
py -3.12 -m venv .venv; .\.venv\Scripts\Activate.ps1
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu126   # CUDA torch FIRST
pip install -e ".[dev]"
alembic upgrade head
python -m worker.check_gpu            # must list CUDA for torch + onnxruntime
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000

# 3. worker (second terminal, same venv)
dramatiq worker.tasks --processes 1 --threads 2

# 4. frontend (third terminal)
cd frontend; npm install; npm run dev  # :5173, proxied by Caddy at :8080

# 5. phone access (HTTPS, needed for the camera)
cloudflared tunnel --url http://localhost:8080

# seed demo data (subfolders pre/ during/ post/ give EXIF-less photos a synthetic date)
python scripts/seed.py --festival DEMO26 --name "Demo Fest" --dir ../seed_photos

# organizer page: http://localhost:8080/admin  (create an account at /organizer/signup)
# or: the demo organizer account + its festivals in one go (DEMO26 gets ../seed_photos and ../seed_music;
# the password is in .env as SEED_ORGANIZER_PASSWORD)
python scripts/seed_demo.py

# give the seeded festival to your account (prompts for a password if the account is new)
python scripts/assign_organizer.py --festival DEMO26 --email you@example.com

# tests
pytest backend/tests
```

---

## 12. Status checklist

Tick these as features land on `main`.

- [x] Plan & workflow documented (this file)
- [x] Infra: docker-compose (Postgres+pgvector, Redis, SeaweedFS, Caddy) + tunnel tested on a phone
- [x] GPU check passes (torch + CLIP on CUDA, face models on CPU, NVENC)
- [x] DB models + migrations
- [x] Join with festival code → token
- [x] Upload (photos) → object storage → ingest job
- [x] Ingest: thumbnails, EXIF, phase
- [x] Faces detected + embeddings stored (397 faces on the seed set, incl. crowds and an iPhone .mov)
- [x] CLIP embedding + quality score
- [x] Gallery with phase tabs
- [x] Find me (face search with consent) + "add to my photos" (API verified, 0.4–0.7 s per search; upgraded to in-app `getUserMedia` camera + fallback)
- [ ] Hide me opt-out
- [x] Beat detection on track upload
- [x] Selection (score + dedupe + MMR)
- [x] Story video render
- [x] Hype edit render
- [x] Collage image
- [x] Tap-to-tag faces (API verified; UI not yet tested on a phone)
- [x] Admin page (festival, QR, tracks, stats)
- [x] Festival recap
- [x] Video uploads (proxy, frames, best segment)
- [ ] PWA installable, icons, polish
- [x] Seed data loaded (150+ items): festival `DEMO26`, 152 items
- [ ] Backup videos pre-rendered, pitch deck, demo rehearsed

---

## 13. Demo script (target: 3 minutes)

1. Scan the QR code on the screen → join as a nickname (5 seconds, no account).
2. Upload a few photos from the phone → they appear under **Before / During / After** automatically.
3. **Find me**: take a selfie → every photo of me across the gallery shows up → add them to my photos.
4. Tap a face → tag a teammate.
5. **Generate Story** → watch progress → play the beat-synced vertical video → share to Instagram.
6. **Hype edit** + **Collage** for quick social posts.
7. Organizer view (log in as the organizer) → **Festival recap** on the big screen.
8. Closing slide: free, open-source models, privacy by design (selfies never stored), and the scaling story.
