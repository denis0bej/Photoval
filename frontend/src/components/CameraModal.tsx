import { useCallback, useEffect, useRef, useState } from "react";
import { IconCamera, IconFlip, IconX } from "./Icons";
import { Button, Spinner } from "./Ui";

export interface CapturedMedia {
  file: File;
  kind: "photo" | "video";
  preview: string;
  duration?: number;
}

type CaptureMode = "photo" | "video";
type Facing = "environment" | "user";

const MAX_VIDEO_S = 15;
const VIDEO_MIMES = [
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
];

function pickVideoMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return VIDEO_MIMES.find((m) => MediaRecorder.isTypeSupported(m));
}

/** Request camera (+ mic if available) with smooth fallbacks across mobile & desktop browsers. */
async function requestCameraStream(facing: Facing, withAudio: boolean): Promise<MediaStream> {
  const attempts: MediaStreamConstraints[] = [
    {
      video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: withAudio,
    },
    { video: { facingMode: { ideal: facing } }, audio: withAudio },
    // If mic permission was blocked/missing, still open video-only so camera works seamlessly.
    { video: { facingMode: { ideal: facing } }, audio: false },
    { video: true, audio: false },
  ];
  let lastErr: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastErr = err;
      if (
        !constraints.audio &&
        err instanceof DOMException &&
        (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")
      ) {
        throw err;
      }
    }
  }
  throw lastErr;
}

function formatTimer(seconds: number): string {
  const s = Math.min(MAX_VIDEO_S, Math.floor(seconds));
  return `0:${String(s).padStart(2, "0")}`;
}

export function CameraModal({
  open,
  onClose,
  onCapture,
  capturedCount,
  lastPreview,
}: {
  open: boolean;
  onClose: () => void;
  onCapture: (item: CapturedMedia) => void;
  capturedCount: number;
  lastPreview: { url: string; kind: "photo" | "video" } | null;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const recStartRef = useRef<number>(0);

  const [mode, setMode] = useState<CaptureMode>("photo");
  const [facing, setFacing] = useState<Facing>("environment");
  const [retryNonce, setRetryNonce] = useState(0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [sessionCount, setSessionCount] = useState(0);

  const canRecordVideo = typeof MediaRecorder !== "undefined";

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopStream = useCallback(() => {
    stopTimer();
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try {
        recorderRef.current.stop();
      } catch {
        /* ignore */
      }
    }
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setReady(false);
    setRecording(false);
    setElapsed(0);
  }, [stopTimer]);

  // Open / switch the live camera stream whenever `open` or `facing` changes.
  useEffect(() => {
    if (!open) {
      stopStream();
      setSessionCount(0);
      setError(null);
      return;
    }

    let cancelled = false;
    setError(null);
    setReady(false);

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError(
        "Live camera requires HTTPS. Open Photoval with the https://...trycloudflare.com link (run ./start.sh) instead of plain http://.",
      );
      return;
    }

    async function start() {
      try {
        // Request audio upfront when supported so switching to Video mode starts recording instantly.
        const stream = await requestCameraStream(facing, canRecordVideo);
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = stream;
        const v = videoRef.current;
        if (v) {
          v.srcObject = stream;
          v.play()
            .then(() => {
              if (!cancelled) setReady(true);
            })
            .catch(() => {});
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")) {
          setError("Camera access was denied. Allow camera permission in your browser settings and tap Try again.");
        } else {
          setError("Could not start the camera. Make sure no other app is using it and tap Try again.");
        }
      }
    }

    void start();
    return () => {
      cancelled = true;
      stopStream();
    };
  }, [open, facing, retryNonce, canRecordVideo, stopStream]);

  async function takePhoto() {
    const v = videoRef.current;
    if (!v || !v.videoWidth || !v.videoHeight) return;
    const scale = Math.min(1, 2048 / Math.max(v.videoWidth, v.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(v.videoWidth * scale);
    canvas.height = Math.round(v.videoHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Mirror captured front-camera selfies so the saved photo matches the live preview.
    if (facing === "user") {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);

    setFlash(true);
    navigator.vibrate?.(25);
    window.setTimeout(() => setFlash(false), 160);

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!blob) return;
    const file = new File([blob], `photoval_${Date.now()}.jpg`, { type: "image/jpeg" });
    onCapture({ file, kind: "photo", preview: URL.createObjectURL(file) });
    setSessionCount((n) => n + 1);
  }

  function stopRecording() {
    stopTimer();
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") {
      rec.stop();
    }
  }

  function startRecording() {
    const stream = streamRef.current;
    if (!stream || !canRecordVideo || recording) return;

    const mime = pickVideoMime();
    let rec: MediaRecorder;
    try {
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch {
      rec = new MediaRecorder(stream);
    }

    chunksRef.current = [];
    recStartRef.current = Date.now();
    recorderRef.current = rec;
    setRecording(true);
    setElapsed(0);
    navigator.vibrate?.(35);

    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
    };

    rec.onstop = () => {
      stopTimer();
      setRecording(false);
      const dur = Math.min(MAX_VIDEO_S, (Date.now() - recStartRef.current) / 1000);
      const finalMime = rec.mimeType || mime || "video/webm";
      const ext = finalMime.includes("mp4") ? ".mp4" : ".webm";
      const blob = new Blob(chunksRef.current, { type: finalMime });
      chunksRef.current = [];
      recorderRef.current = null;
      if (blob.size < 1024) return;
      const file = new File([blob], `photoval_${Date.now()}${ext}`, { type: finalMime });
      onCapture({ file, kind: "video", preview: URL.createObjectURL(file), duration: dur });
      setSessionCount((n) => n + 1);
      navigator.vibrate?.(45);
    };

    rec.start(250);
    timerRef.current = window.setInterval(() => {
      const sec = (Date.now() - recStartRef.current) / 1000;
      setElapsed(sec);
      if (sec >= MAX_VIDEO_S) {
        stopRecording();
      }
    }, 80);
  }

  function onShutter() {
    if (!ready) return;
    if (mode === "photo") {
      void takePhoto();
    } else if (recording) {
      stopRecording();
    } else {
      startRecording();
    }
  }

  if (!open) return null;

  const recProgress = Math.min(1, elapsed / MAX_VIDEO_S);
  const ringCircumference = 2 * Math.PI * 37;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      {/* Live full-bleed camera preview */}
      <div className="relative flex-1 overflow-hidden bg-black">
        {error ? (
          <div className="flex size-full flex-col items-center justify-center gap-5 px-6 text-center">
            <div className="bg-festival flex size-16 items-center justify-center rounded-full opacity-90">
              <IconCamera width={30} height={30} />
            </div>
            <div className="max-w-sm rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-100">
              {error}
            </div>
            <div className="flex w-full max-w-xs flex-col gap-2">
              <Button className="w-full" onClick={() => setRetryNonce((n) => n + 1)}>
                Try again
              </Button>
              <Button variant="ghost" className="w-full" onClick={onClose}>
                Back to Upload
              </Button>
            </div>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              onLoadedMetadata={() => setReady(true)}
              onCanPlay={() => setReady(true)}
              className={`size-full object-cover ${facing === "user" ? "-scale-x-100" : ""}`}
            />

            {!ready && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/70">
                <Spinner className="size-8" />
              </div>
            )}

            {flash && <div className="pointer-events-none absolute inset-0 bg-white/80 transition-opacity" />}

            {/* Top studio bar */}
            <div className="pt-safe absolute inset-x-0 top-0 bg-gradient-to-b from-black/70 via-black/30 to-transparent px-4 pb-6">
              <div className="mx-auto flex w-full max-w-lg items-center justify-between">
                <button
                  onClick={onClose}
                  disabled={recording}
                  className="flex size-11 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-md active:scale-95 disabled:opacity-40"
                  aria-label="Close camera"
                >
                  <IconX />
                </button>

                {recording ? (
                  <div className="flex items-center gap-2 rounded-full bg-red-600/90 px-4 py-1.5 text-sm font-bold text-white shadow-lg backdrop-blur-md">
                    <span className="size-2.5 animate-pulse rounded-full bg-white" />
                    <span>
                      {formatTimer(elapsed)} / 0:{MAX_VIDEO_S}
                    </span>
                  </div>
                ) : (
                  <div className="rounded-full bg-black/45 px-3.5 py-1 text-xs font-semibold text-white/90 backdrop-blur-md">
                    {mode === "photo" ? "PHOTO" : `VIDEO · MAX ${MAX_VIDEO_S}S`}
                  </div>
                )}

                <button
                  onClick={() => setFacing((f) => (f === "environment" ? "user" : "environment"))}
                  disabled={recording}
                  className="flex size-11 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-md active:scale-95 disabled:opacity-40"
                  aria-label="Flip camera"
                >
                  <IconFlip width={20} height={20} />
                </button>
              </div>
            </div>

            {/* Bottom studio controls */}
            <div className="pb-safe absolute inset-x-0 bottom-0 flex flex-col items-center gap-5 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-5 pt-10">
              {/* Photo / Video mode pill */}
              <div className="flex rounded-full border border-white/15 bg-black/55 p-1 backdrop-blur-md">
                <button
                  onClick={() => setMode("photo")}
                  disabled={recording}
                  className={`rounded-full px-5 py-1.5 text-xs font-bold tracking-wide transition ${
                    mode === "photo" ? "bg-white text-black" : "text-white/75"
                  }`}
                >
                  PHOTO
                </button>
                {canRecordVideo && (
                  <button
                    onClick={() => setMode("video")}
                    disabled={recording}
                    className={`rounded-full px-5 py-1.5 text-xs font-bold tracking-wide transition ${
                      mode === "video" ? "bg-festival text-white" : "text-white/75"
                    }`}
                  >
                    VIDEO
                  </button>
                )}
              </div>

              {/* Thumbnail | Shutter | Done row */}
              <div className="grid w-full max-w-sm grid-cols-3 items-center pb-2">
                {/* Last shot thumbnail */}
                <div className="flex justify-start">
                  {lastPreview && capturedCount > 0 && !recording ? (
                    <button
                      onClick={onClose}
                      className="relative size-14 overflow-hidden rounded-2xl border-2 border-white/80 bg-ink-3 shadow-lg active:scale-95"
                      aria-label="Review captured media"
                    >
                      {lastPreview.kind === "video" ? (
                        <video src={lastPreview.url} muted playsInline className="size-full object-cover" />
                      ) : (
                        <img src={lastPreview.url} alt="" className="size-full object-cover" />
                      )}
                      <span className="bg-festival absolute -right-1 -top-1 flex min-w-6 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-bold text-white shadow">
                        {capturedCount}
                      </span>
                    </button>
                  ) : (
                    <div className="size-14" />
                  )}
                </div>

                {/* Shutter button with 15s progress ring */}
                <div className="flex justify-center">
                  <button
                    onClick={onShutter}
                    disabled={!ready}
                    aria-label={mode === "photo" ? "Take photo" : recording ? "Stop recording" : "Start recording"}
                    className="relative flex size-20 items-center justify-center active:scale-95 disabled:opacity-40"
                  >
                    <svg viewBox="0 0 80 80" className="absolute inset-0 size-full -rotate-90">
                      <defs>
                        <linearGradient id="pvRecGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                          <stop offset="0%" stopColor="#8a2be2" />
                          <stop offset="100%" stopColor="#ffa500" />
                        </linearGradient>
                      </defs>
                      <circle cx="40" cy="40" r="37" fill="none" stroke="rgba(255,255,255,0.38)" strokeWidth="4" />
                      {recording && (
                        <circle
                          cx="40"
                          cy="40"
                          r="37"
                          fill="none"
                          stroke="url(#pvRecGrad)"
                          strokeWidth="5"
                          strokeLinecap="round"
                          strokeDasharray={ringCircumference}
                          strokeDashoffset={ringCircumference * (1 - recProgress)}
                        />
                      )}
                    </svg>
                    {mode === "photo" ? (
                      <span className="size-16 rounded-full bg-white shadow-inner transition" />
                    ) : recording ? (
                      <span className="size-7 rounded-lg bg-red-500 shadow-lg transition-all" />
                    ) : (
                      <span className="size-16 rounded-full bg-red-500 shadow-inner transition-all" />
                    )}
                  </button>
                </div>

                {/* Done button */}
                <div className="flex justify-end">
                  {capturedCount > 0 && !recording ? (
                    <button
                      onClick={onClose}
                      className="bg-festival rounded-full px-4 py-2.5 text-sm font-bold text-white shadow-lg active:scale-95"
                    >
                      Done{sessionCount > 0 ? ` (${capturedCount})` : ""}
                    </button>
                  ) : (
                    <div className="size-14" />
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
