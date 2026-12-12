import imageCompression from "browser-image-compression";
import exifr from "exifr";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { IconBack, IconLock, IconPlay, IconX } from "../components/Icons";
import { Button, ErrorNote } from "../components/Ui";

const MAX_VIDEO_S = 15;
const BATCH = 4;

interface Picked {
  id: string;
  file: File;
  preview: string;
  kind: "photo" | "video";
  error?: string;
}

function videoDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => {
      URL.revokeObjectURL(v.src);
      resolve(v.duration);
    };
    v.onerror = () => resolve(0);
    v.src = URL.createObjectURL(file);
  });
}

/** EXIF DateTimeOriginal as a naive "YYYY:MM:DD HH:MM:SS" string (server applies the festival timezone). */
async function readTakenAt(file: File): Promise<string | null> {
  try {
    const tags = await exifr.parse(file, { pick: ["DateTimeOriginal"], reviveValues: false });
    return typeof tags?.DateTimeOriginal === "string" ? tags.DateTimeOriginal : null;
  } catch {
    return null;
  }
}

/** Resize to 2048px to save festival 4G. HEIC (non-Safari) can't be decoded in the browser → send as-is. */
async function shrink(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  try {
    const out = await imageCompression(file, {
      maxWidthOrHeight: 2048,
      initialQuality: 0.85,
      useWebWorker: true,
      preserveExif: true,
      fileType: "image/jpeg",
    });
    return new File([out], file.name.replace(/\.\w+$/, ".jpg"), { type: "image/jpeg" });
  } catch {
    return file;
  }
}

export default function Upload() {
  const nav = useNavigate();
  const [picked, setPicked] = useState<Picked[]>([]);
  const [isPrivate, setPrivate] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    const next: Picked[] = [];
    for (const file of files) {
      const kind = file.type.startsWith("video/") || /\.(mov|mp4|webm|m4v)$/i.test(file.name) ? "video" : "photo";
      // crypto.randomUUID() is undefined in non-secure contexts (e.g. phone testing over LAN http://<ip>:8080);
      // calling it unguarded silently aborted onPick before any files appeared in the preview grid.
      const id =
        typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const p: Picked = { id, file, preview: URL.createObjectURL(file), kind };
      if (kind === "video") {
        const d = await videoDuration(file);
        if (d > MAX_VIDEO_S + 0.5) p.error = `${Math.round(d)}s — max ${MAX_VIDEO_S}s`;
      }
      next.push(p);
    }
    setPicked((prev) => [...prev, ...next]);
  }

  const valid = picked.filter((p) => !p.error);

  async function upload() {
    setError(null);
    setProgress(0);
    try {
      const rejected: string[] = [];
      for (let i = 0; i < valid.length; i += BATCH) {
        const batch = valid.slice(i, i + BATCH);
        const takenAt = await Promise.all(batch.map((p) => (p.kind === "photo" ? readTakenAt(p.file) : null)));
        const files = await Promise.all(batch.map((p) => (p.kind === "photo" ? shrink(p.file) : p.file)));
        const res = await api.upload(files, takenAt, isPrivate, (f) =>
          setProgress((i + f * batch.length) / valid.length),
        );
        rejected.push(...res.rejected);
      }
      setProgress(1);
      if (rejected.length) setError(`Skipped: ${rejected.join(", ")}`);
      else nav("/", { replace: true });
    } catch (e) {
      setError((e as Error).message);
      setProgress(null);
    }
  }

  return (
    <div className="mx-auto min-h-dvh max-w-lg pb-40">
      <header className="pt-safe sticky top-0 z-30 flex items-center gap-2 bg-ink/90 px-2 pb-3 backdrop-blur-lg">
        <button onClick={() => nav(-1)} className="flex size-11 items-center justify-center" aria-label="Back">
          <IconBack />
        </button>
        <h1 className="text-xl font-bold">Add photos & clips</h1>
      </header>

      <div className="px-4">
        <label className="flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-line bg-ink-2 text-center active:bg-ink-3">
          <span className="text-lg font-semibold">Choose from your camera roll</span>
          <span className="text-sm text-muted">Photos and clips up to {MAX_VIDEO_S}s · before, during or after</span>
          <input type="file" accept="image/*,video/*" multiple className="hidden" onChange={onPick} />
        </label>

        {picked.length > 0 && (
          <div className="mt-4 grid grid-cols-3 gap-2">
            {picked.map((p) => (
              <div key={p.id} className="relative aspect-square overflow-hidden rounded-xl bg-ink-3">
                {p.kind === "video" ? (
                  <video src={p.preview} muted playsInline className="size-full object-cover" />
                ) : (
                  <img src={p.preview} alt="" className="size-full object-cover" />
                )}
                {p.kind === "video" && (
                  <span className="absolute left-1.5 top-1.5 rounded-full bg-black/60 p-1">
                    <IconPlay width={10} height={10} />
                  </span>
                )}
                {p.error && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/70 p-2 text-center text-xs text-red-200">
                    {p.error}
                  </div>
                )}
                <button
                  onClick={() => setPicked((prev) => prev.filter((x) => x.id !== p.id))}
                  className="absolute right-1 top-1 flex size-7 items-center justify-center rounded-full bg-black/60"
                  aria-label="Remove"
                >
                  <IconX width={14} height={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        <button
          onClick={() => setPrivate(!isPrivate)}
          className="mt-4 flex w-full items-center gap-3 rounded-2xl border border-line bg-ink-2 p-4 text-left"
        >
          <IconLock className={isPrivate ? "text-accent" : "text-muted"} />
          <div className="flex-1">
            <div className="font-semibold">Keep private</div>
            <div className="text-xs text-muted">Only in your own story — hidden from the gallery and face search</div>
          </div>
          <span className={`h-7 w-12 rounded-full p-1 transition ${isPrivate ? "bg-festival" : "bg-line"}`}>
            <span className={`block size-5 rounded-full bg-white transition ${isPrivate ? "translate-x-5" : ""}`} />
          </span>
        </button>
        <div className="mt-4">
          <ErrorNote error={error} />
        </div>
      </div>

      <div className="pb-safe fixed inset-x-0 bottom-0 border-t border-line bg-ink/95 px-4 pt-3 backdrop-blur-lg">
        <div className="mx-auto max-w-lg">
          {progress !== null && (
            <div className="mb-3 h-2 overflow-hidden rounded-full bg-ink-3">
              <div className="bg-festival h-full transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
          )}
          <Button className="w-full" onClick={upload} disabled={!valid.length} loading={progress !== null && progress < 1}>
            Upload {valid.length || ""} {valid.length === 1 ? "item" : "items"}
          </Button>
        </div>
      </div>
    </div>
  );
}
