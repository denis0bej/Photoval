# Photoval

**Your festival, from before to after, told by everyone's photos.**

Photoval is a mobile-first web app for festival attendees:

- 📸 **Upload** photos and short clips from before, during and after the festival. No account needed, just scan the festival QR code.
- 🎬 **AI story videos**: computer vision picks the best shots and cuts beat-synced vertical videos to the festival's music (Story, Hype edit, festival Recap), plus shareable collages.
- 🙋 **Find me**: scan your face to find every photo you appear in. Your selfie is never stored.
- 🏷️ **Tag friends** by tapping a detected face.

Built in 24h at a hackathon with free, open-source, locally hosted tools: React PWA · FastAPI · PostgreSQL + pgvector · Redis · SeaweedFS (S3) · InsightFace models (ONNX) · OpenCLIP · librosa · FFmpeg.

## Docs

**➡️ [AGENTS.md](AGENTS.md)** has the full plan: decisions, architecture, data model, AI pipeline, API, team workflow, timeline and status checklist.

## Quickstart

```powershell
.\start.ps1 -Tunnel                        # everything in one go (or double-click start.cmd)

# or step by step:
copy .env.example .env
docker compose up -d                       # Postgres+pgvector, Redis, SeaweedFS, Caddy
# backend + worker + frontend: see AGENTS.md §11
cloudflared tunnel --url http://localhost:8080   # HTTPS URL to open on your phone
```
