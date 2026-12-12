import imageCompression from "browser-image-compression";
import exifr from "exifr";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { CameraModal, type CapturedMedia } from "../components/CameraModal";
import { IconCamera, IconLock, IconPhotos, IconPlay, IconX } from "../components/Icons";
import { Button, ErrorNote } from "../components/Ui";
import { useOfflineSync } from "../hooks/useOfflineSync";
import { useSession } from "../hooks/useSession";
import {
  enqueueOfflineUploads,
  isLikelyOfflineError,
  removeOfflineUpload,
  type OfflineUploadItem,
} from "../lib/offlineQueue";

const MAX_VIDEO_S = 15;
const BATCH = 4;

// Standard `image/*,video/*` triggers the native Photo Library on iOS and Android's Photo Picker where supported.
const GALLERY_ACCEPT = "image/*,video/*";

interface Picked {
  id: string;
  file: File;
  preview: string;
  kind: "photo" | "video";
  duration?: number;
  error?: string;
}

function makeId(): string {
  // crypto.randomUUID() is undefined in non-secure contexts (e.g. phone testing over LAN http://<ip>:8080);
  // calling it unguarded silently aborted onPick before any files appeared in the preview grid.
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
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
  const { session } = useSession();
  const { isOnline, queuedItems, syncing, syncError, syncNow } = useOfflineSync();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [isPrivate, setPrivate] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queuedPreviews, setQueuedPreviews] = useState<Record<string, string>>({});

  useEffect(() => {
    const urls: Record<string, string> = {};
    for (const q of queuedItems) {
      urls[q.id] = URL.createObjectURL(q.blob);
    }
    setQueuedPreviews(urls);
    return () => {
      for (const u of Object.values(urls)) URL.revokeObjectURL(u);
    };
  }, [queuedItems]);

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    const next: Picked[] = [];
    for (const file of files) {
      const kind = file.type.startsWith("video/") || /\.(mov|mp4|webm|m4v)$/i.test(file.name) ? "video" : "photo";
      const p: Picked = { id: makeId(), file, preview: URL.createObjectURL(file), kind };
      if (kind === "video") {
        const d = await videoDuration(file);
        if (Number.isFinite(d) && d > 0) p.duration = d;
        // Guard against Infinity from Chrome MediaRecorder WebM blobs lacking duration metadata.
        if (Number.isFinite(d) && d > MAX_VIDEO_S + 0.5) p.error = `${Math.round(d)}s — max ${MAX_VIDEO_S}s`;
      }
      next.push(p);
    }
    setPicked((prev) => [...prev, ...next]);
  }

  function onCameraCapture(item: CapturedMedia) {
    setPicked((prev) => [
      ...prev,
      {
        id: makeId(),
        file: item.file,
        preview: item.preview,
        kind: item.kind,
        duration: item.duration,
      },
    ]);
  }

  const valid = picked.filter((p) => !p.error);
  const lastPicked = picked.length > 0 ? picked[picked.length - 1] : null;

  async function queuePickedOffline(items: Picked[], note: string) {
    const festivalId = session?.festival.id;
    if (!festivalId) {
      setError("No active festival session.");
      return;
    }
    const prepared: OfflineUploadItem[] = await Promise.all(
      items.map(async (p) => {
        const takenAt = p.kind === "photo" ? await readTakenAt(p.file) : null;
        const file = p.kind === "photo" ? await shrink(p.file) : p.file;
        return {
          id: p.id,
          festivalId,
          blob: file,
          filename: file.name,
          contentType: file.type || "application/octet-stream",
          kind: p.kind,
          duration: p.duration,
          takenAt,
          isPrivate,
          createdAt: new Date().toISOString(),
          error: null,
        };
      }),
    );
    await enqueueOfflineUploads(prepared);
    setPicked([]);
    setProgress(null);
    setNotice(note);
  }

  async function upload() {
    setError(null);
    setNotice(null);
    setProgress(0);
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      await queuePickedOffline(
        valid,
        `Saved ${valid.length} ${valid.length === 1 ? "item" : "items"} offline — will auto-upload when back online.`,
      );
      return;
    }
    try {
      const rejected: string[] = [];
      for (let i = 0; i < valid.length; i += BATCH) {
        const batch = valid.slice(i, i + BATCH);
        try {
          const takenAt = await Promise.all(batch.map((p) => (p.kind === "photo" ? readTakenAt(p.file) : null)));
          const files = await Promise.all(batch.map((p) => (p.kind === "photo" ? shrink(p.file) : p.file)));
          const res = await api.upload(files, takenAt, isPrivate, (f) =>
            setProgress((i + f * batch.length) / valid.length),
          );
          rejected.push(...res.rejected);
        } catch (batchErr) {
          if (isLikelyOfflineError(batchErr)) {
            const remaining = valid.slice(i);
            await queuePickedOffline(
              remaining,
              `Connection dropped — saved ${remaining.length} ${remaining.length === 1 ? "item" : "items"} in offline queue.`,
            );
            return;
          }
          throw batchErr;
        }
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
    <div className={`mx-auto flex min-h-[calc(100dvh-7.5rem)] max-w-lg flex-col ${picked.length > 0 ? "pb-20" : ""}`}>
      <header className="pt-safe px-4 pb-2">
        <div className="text-xs uppercase tracking-wider text-muted">Upload</div>
        <h1 className="text-2xl font-black">Add photos &amp; clips</h1>
        {!isOnline && (
          <div className="mt-2 rounded-2xl border border-amber-400/35 bg-amber-400/15 px-3.5 py-2.5 text-xs font-medium text-amber-100">
            You&apos;re offline — picked photos and clips will stay safely in the offline queue and upload automatically once connection returns.
          </div>
        )}
      </header>

      <input
        ref={fileInputRef}
        type="file"
        accept={GALLERY_ACCEPT}
        multiple
        className="sr-only"
        onChange={onPick}
      />

      <div
        className={`flex flex-1 flex-col items-center px-6 ${
          picked.length === 0 ? "justify-center py-4" : "pt-3"
        }`}
      >
        {picked.length === 0 ? (
          <div className="flex w-full flex-col items-center gap-5">
            {/* Two stacked square cards with generous side margins and spacing */}
            <button
              type="button"
              onClick={() => setCameraOpen(true)}
              className="bg-festival relative flex aspect-square w-44 flex-col items-center justify-center gap-3 rounded-3xl p-4 text-center shadow-lg shadow-purple-900/30 transition active:scale-[0.97]"
            >
              <span className="absolute right-3 top-3 rounded-full bg-black/25 px-2.5 py-0.5 text-[10px] font-semibold backdrop-blur-sm">
                Live
              </span>
              <span className="flex size-14 items-center justify-center rounded-2xl bg-black/25 backdrop-blur-sm">
                <IconCamera width={28} height={28} />
              </span>
              <div>
                <div className="text-base font-bold leading-tight">Open camera</div>
                <div className="mt-1 text-xs text-white/85">Photo or {MAX_VIDEO_S}s clip</div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex aspect-square w-44 flex-col items-center justify-center gap-3 rounded-3xl border border-line bg-ink-2 p-4 text-center transition active:scale-[0.97] active:bg-ink-3"
            >
              <span className="flex size-14 items-center justify-center rounded-2xl bg-ink-3 text-accent">
                <IconPhotos width={28} height={28} />
              </span>
              <div>
                <div className="text-base font-bold leading-tight">Photo library</div>
                <div className="mt-1 text-xs text-muted">From gallery</div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setPrivate(!isPrivate)}
              className="flex w-full max-w-[260px] items-center gap-3 rounded-2xl border border-line bg-ink-2 px-4 py-3 text-left"
            >
              <IconLock className={`shrink-0 ${isPrivate ? "text-accent" : "text-muted"}`} />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold">Keep private</div>
                <div className="text-[11px] leading-snug text-muted">Hidden from gallery</div>
              </div>
              <span className={`h-6 w-11 shrink-0 rounded-full p-0.5 transition ${isPrivate ? "bg-festival" : "bg-line"}`}>
                <span className={`block size-5 rounded-full bg-white transition ${isPrivate ? "translate-x-5" : ""}`} />
              </span>
            </button>
          </div>
        ) : (
          <div className="flex w-full flex-col gap-3">
            {/* Compact top controls once items are selected so previews stay immediately in view */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setCameraOpen(true)}
                className="bg-festival flex h-12 items-center justify-center gap-2 rounded-2xl text-sm font-bold active:scale-[0.98]"
              >
                <IconCamera width={18} height={18} />
                Camera
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex h-12 items-center justify-center gap-2 rounded-2xl border border-line bg-ink-2 text-sm font-semibold active:scale-[0.98]"
              >
                <IconPhotos width={18} height={18} className="text-accent" />
                Add more
              </button>
            </div>

            <button
              type="button"
              onClick={() => setPrivate(!isPrivate)}
              className="flex w-full items-center gap-3 rounded-2xl border border-line bg-ink-2 px-4 py-3 text-left"
            >
              <IconLock className={`shrink-0 ${isPrivate ? "text-accent" : "text-muted"}`} />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold">Keep private</div>
                <div className="text-[11px] leading-snug text-muted">Hidden from gallery</div>
              </div>
              <span className={`h-6 w-11 shrink-0 rounded-full p-0.5 transition ${isPrivate ? "bg-festival" : "bg-line"}`}>
                <span className={`block size-5 rounded-full bg-white transition ${isPrivate ? "translate-x-5" : ""}`} />
              </span>
            </button>
          </div>
        )}

        {picked.length > 0 && (
          <div className="mt-5 grid w-full grid-cols-3 gap-2">
            {picked.map((p) => (
              <div key={p.id} className="relative aspect-square overflow-hidden rounded-xl bg-ink-3">
                {p.kind === "video" ? (
                  <video src={p.preview} muted playsInline className="size-full object-cover" />
                ) : (
                  <img src={p.preview} alt="" className="size-full object-cover" />
                )}
                {p.kind === "video" && (
                  <span className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-semibold">
                    <IconPlay width={9} height={9} />
                    {p.duration ? `${Math.max(1, Math.round(p.duration))}s` : ""}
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

        <div className="mt-3 w-full max-w-[310px]">
          <ErrorNote error={error ?? syncError} />
          {notice && (
            <div className="mt-2 rounded-xl border border-emerald-400/30 bg-emerald-500/15 px-3.5 py-2.5 text-xs text-emerald-100">
              {notice}
            </div>
          )}
        </div>

        {queuedItems.length > 0 && (
          <div className="mt-5 w-full rounded-3xl border border-amber-400/30 bg-ink-2 p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div>
                <div className="text-sm font-bold">Queued offline ({queuedItems.length})</div>
                <div className="text-[11px] text-muted">
                  {syncing
                    ? "Syncing with festival…"
                    : isOnline
                      ? "Ready to sync to gallery"
                      : "Waiting for connection"}
                </div>
              </div>
              {isOnline && (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => void syncNow()}
                  className="bg-festival h-8 shrink-0 rounded-full px-3 text-xs font-bold text-white disabled:opacity-50"
                >
                  {syncing ? "Syncing…" : "Sync now"}
                </button>
              )}
            </div>
            <div className="grid grid-cols-4 gap-2">
              {queuedItems.map((q) => (
                <div key={q.id} className="relative aspect-square overflow-hidden rounded-xl bg-ink-3">
                  {queuedPreviews[q.id] &&
                    (q.kind === "video" ? (
                      <video src={queuedPreviews[q.id]} muted playsInline className="size-full object-cover" />
                    ) : (
                      <img src={queuedPreviews[q.id]} alt="" className="size-full object-cover" />
                    ))}
                  {q.isPrivate && (
                    <span className="absolute left-1 top-1 rounded-full bg-black/70 p-0.5">
                      <IconLock width={10} height={10} />
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void removeOfflineUpload(q.id)}
                    aria-label="Remove queued item"
                    className="absolute right-1 top-1 flex size-5 items-center justify-center rounded-full bg-black/70"
                  >
                    <IconX width={11} height={11} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Floating upload action sits cleanly above the 5-button BottomNav once items are ready */}
      {picked.length > 0 && (
        <div className="fixed inset-x-0 bottom-24 z-30 px-4">
          <div className="mx-auto max-w-lg rounded-2xl border border-line bg-ink/90 p-2.5 shadow-2xl backdrop-blur-lg">
            {progress !== null && (
              <div className="mb-2.5 h-2 overflow-hidden rounded-full bg-ink-3">
                <div className="bg-festival h-full transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
            )}
            <Button className="w-full" onClick={upload} disabled={!valid.length} loading={progress !== null && progress < 1}>
              {isOnline ? "Upload" : "Save offline"} {valid.length || ""} {valid.length === 1 ? "item" : "items"}
            </Button>
          </div>
        </div>
      )}

      <CameraModal
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={onCameraCapture}
        capturedCount={picked.length}
        lastPreview={lastPicked ? { url: lastPicked.preview, kind: lastPicked.kind } : null}
      />
    </div>
  );
}
