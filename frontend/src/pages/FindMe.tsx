import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { FaceMatch } from "../api/types";
import { IconFace, IconX } from "../components/Icons";
import { MediaTile } from "../components/MediaGrid";
import { Button, Empty, ErrorNote, Sheet, Spinner } from "../components/Ui";

type Mode = "search" | "hide";

export default function FindMe() {
  const nav = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [consentOpen, setConsentOpen] = useState(false);
  const [consent, setConsent] = useState(false);
  const [mode, setMode] = useState<Mode>("search");
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [matches, setMatches] = useState<FaceMatch[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);

  /** Stop all active camera tracks and close the in-app viewfinder. */
  function stopCamera() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraOpen(false);
    setCameraReady(false);
  }

  // Bind the MediaStream after React mounts the <video> element so the preview never opens blank.
  useEffect(() => {
    if (!cameraOpen || !streamRef.current || !videoRef.current) return;
    const v = videoRef.current;
    v.srcObject = streamRef.current;
    v.play().catch(() => {});
  }, [cameraOpen]);

  // Always release the camera if the user navigates away while the viewfinder is open.
  useEffect(() => stopCamera, []);

  function start(m: Mode) {
    setMode(m);
    setConsent(false);
    setError(null);
    setNotice(null);
    setConsentOpen(true);
  }

  /**
   * Prefer an in-app front camera (getUserMedia) over <input type="file" capture="user">:
   * launching the external mobile camera app backgrounds Chrome, which drops Vite's dev HMR socket
   * (or triggers OS tab eviction) and reloads the page on return — wiping search results.
   * Falls back to the file/camera input when getUserMedia is unavailable (plain HTTP) or denied.
   */
  async function openCamera() {
    setConsentOpen(false);
    if (!navigator.mediaDevices?.getUserMedia) {
      input.current?.click();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 1280 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraReady(false);
      setCameraOpen(true);
    } catch {
      // Camera permission denied or unavailable — fall back to file/native picker.
      input.current?.click();
    }
  }

  /** Send the in-memory selfie blob to face search or hide-me (never persisted client-side). */
  async function scanBlob(blob: Blob) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "search") {
        const res = await api.faceSearch(blob);
        setMatches(res.matches);
        setSelected(new Set(res.matches.map((m) => m.media.id)));
      } else {
        const res = await api.hideMe(blob);
        setNotice(`Done — ${res.hidden_faces} matching face${res.hidden_faces === 1 ? "" : "s"} hidden from face search.`);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /** Capture a single <=960px JPEG frame in memory, release the camera immediately, and scan it. */
  function captureFrame() {
    const v = videoRef.current;
    if (!v || !v.videoWidth || !v.videoHeight) return;
    const scale = Math.min(1, 960 / Math.max(v.videoWidth, v.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(v.videoWidth * scale);
    canvas.height = Math.round(v.videoHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    stopCamera();
    canvas.toBlob(
      (blob) => {
        if (blob) void scanBlob(blob);
      },
      "image/jpeg",
      0.88,
    );
  }

  async function onSelfie(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await scanBlob(file);
  }

  async function save() {
    setBusy(true);
    try {
      await api.addAppearances([...selected]);
      nav("/me");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="mx-auto max-w-lg">
      <header className="pt-safe px-4 pb-3">
        <div className="text-xs uppercase tracking-wider text-muted">Face search</div>
        <h1 className="text-2xl font-black">Find me</h1>
      </header>

      <input ref={input} type="file" accept="image/*" capture="user" className="hidden" onChange={onSelfie} />

      <div className="px-4">
        {busy && (
          <div className="mb-4 flex items-center justify-center gap-3 rounded-2xl border border-line bg-ink-2 px-4 py-4 text-sm font-medium">
            <Spinner /> {mode === "search" ? "Scanning gallery for your face…" : "Hiding your face from search…"}
          </div>
        )}

        {matches === null ? (
          <div className="flex flex-col items-center gap-5 rounded-3xl border border-line bg-ink-2 px-6 py-10 text-center">
            <div className="bg-festival flex size-20 items-center justify-center rounded-full">
              <IconFace width={40} height={40} />
            </div>
            <div>
              <div className="text-xl font-bold">Find every photo you're in</div>
              <p className="mt-2 text-sm text-muted">
                Take a quick selfie and we'll search the whole festival gallery for your face.
              </p>
            </div>
            <Button className="w-full" onClick={() => start("search")} loading={busy && mode === "search"}>
              Scan my face
            </Button>
          </div>
        ) : (
          <>
            <div className="mb-3 flex items-center justify-between">
              <div className="font-semibold">
                {matches.length} photo{matches.length === 1 ? "" : "s"} found
              </div>
              <button className="text-sm text-accent" disabled={busy} onClick={() => start("search")}>
                Scan again
              </button>
            </div>
            {matches.length === 0 ? (
              <Empty title="No matches yet">Try again in better light, or check back after more uploads.</Empty>
            ) : (
              <div className="columns-2 gap-2 pb-32">
                {matches.map((m) => (
                  <MediaTile key={m.media.id} m={m.media} selected={selected.has(m.media.id)} onToggle={() => toggle(m.media.id)} />
                ))}
              </div>
            )}
          </>
        )}

        <div className="mt-4 flex flex-col gap-3">
          <ErrorNote error={error} />
          {notice && <div className="rounded-xl border border-line bg-ink-2 px-4 py-3 text-sm">{notice}</div>}
        </div>

        {matches === null && (
          <button className="mx-auto mt-8 block text-sm text-muted underline" onClick={() => start("hide")}>
            Don't want to be found? Hide me from face search
          </button>
        )}
      </div>

      {matches && matches.length > 0 && (
        <div className="fixed inset-x-0 bottom-24 z-30 px-4">
          <div className="mx-auto max-w-lg">
            <Button className="w-full" onClick={save} disabled={!selected.size} loading={busy}>
              Add {selected.size} to my photos
            </Button>
          </div>
        </div>
      )}

      {cameraOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black">
          <div className="pt-safe flex items-center justify-between px-4 pb-3">
            <div className="text-sm font-semibold">Center your face in good light</div>
            <button onClick={stopCamera} className="flex size-11 items-center justify-center rounded-full bg-white/10" aria-label="Close camera">
              <IconX />
            </button>
          </div>
          <div className="relative flex-1 overflow-hidden">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              onLoadedMetadata={() => setCameraReady(true)}
              className="size-full -scale-x-100 object-cover"
            />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="h-72 w-56 rounded-full border-2 border-white/60 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
            </div>
          </div>
          <div className="pb-safe flex flex-col items-center gap-3 bg-black/90 px-4 pt-4">
            <Button className="w-full max-w-xs" onClick={captureFrame} disabled={!cameraReady}>
              {cameraReady ? "Take selfie & scan" : "Starting camera…"}
            </Button>
            <button
              className="text-xs text-muted underline"
              onClick={() => {
                stopCamera();
                input.current?.click();
              }}
            >
              Use camera roll instead
            </button>
          </div>
        </div>
      )}

      <Sheet open={consentOpen} onClose={() => setConsentOpen(false)}>
        <h2 className="text-lg font-bold">{mode === "search" ? "Before we scan" : "Hide me from face search"}</h2>
        <ul className="mt-3 flex flex-col gap-2 text-sm text-muted">
          <li>• Your selfie is turned into a face signature only in memory, used for this search, then deleted.</li>
          <li>• We never store your selfie or its face signature.</li>
          {mode === "search" ? (
            <li>• Only photos you're allowed to see are searched. Private photos of others are never shown.</li>
          ) : (
            <li>• Every matching face in this festival will be excluded from everyone's face search.</li>
          )}
        </ul>
        <label className="mt-5 flex items-start gap-3 rounded-2xl border border-line bg-ink-3 p-4">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 size-5 accent-accent" />
          <span className="text-sm">I agree to my face being scanned for this {mode === "search" ? "search" : "opt-out"}.</span>
        </label>
        <Button className="mb-4 mt-4 w-full" disabled={!consent} onClick={openCamera}>
          Open camera
        </Button>
      </Sheet>
    </div>
  );
}
