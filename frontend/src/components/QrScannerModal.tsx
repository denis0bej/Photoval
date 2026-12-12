import { useCallback, useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { IconX } from "./Icons";
import { Button } from "./Ui";

const CODE_RE = /^[A-Z0-9]{6}$/;

/** Extract a 6-character Photoval festival code from a QR payload (URL like /f/ABC123 or raw code). */
export function extractFestivalCode(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Match /f/CODE anywhere in a URL or path
  const pathMatch = trimmed.match(/\/f\/([A-Za-z0-9]{6})(?:[/?#]|$)/i);
  if (pathMatch?.[1]) return pathMatch[1].toUpperCase();

  // Direct 6-char code
  const upper = trimmed.toUpperCase();
  if (CODE_RE.test(upper)) return upper;

  return null;
}

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<{ rawValue?: string }[]>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options?: { formats?: string[] }) => BarcodeDetectorLike;
  }
}

async function requestRearCamera(): Promise<MediaStream> {
  const attempts: MediaStreamConstraints[] = [
    { video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
    { video: { facingMode: "environment" }, audio: false },
    { video: true, audio: false },
  ];
  let lastErr: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastErr = err;
      if (err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")) {
        throw err;
      }
    }
  }
  throw lastErr;
}

export function QrScannerModal({
  open,
  onClose,
  onScanned,
}: {
  open: boolean;
  onClose: () => void;
  onScanned: (code: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const doneRef = useRef(false);

  const [cameraReady, setCameraReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [badQr, setBadQr] = useState(false);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraReady(false);
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    doneRef.current = false;
    setError(null);
    setBadQr(false);

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError("QR scanner requires HTTPS. Open Photoval with the https:// link.");
      return;
    }

    try {
      const stream = await requestRearCamera();
      streamRef.current = stream;
      const v = videoRef.current;
      if (v) {
        v.srcObject = stream;
        await v.play();
        setCameraReady(true);
      }
    } catch (err) {
      if (err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")) {
        setError("Camera access was denied. Allow camera permission and try again.");
      } else {
        setError("Could not start the camera. Make sure no other app is using it.");
      }
    }
  }, [stopCamera]);

  useEffect(() => {
    if (!open) {
      stopCamera();
      return;
    }
    void startCamera();
    return stopCamera;
  }, [open, startCamera, stopCamera]);

  // Continuous QR decode loop: prefers native BarcodeDetector, falls back to jsQR on canvas.
  useEffect(() => {
    if (!open || !cameraReady) return;
    let cancelled = false;
    let rafId = 0;
    let lastTick = 0;

    let detector: BarcodeDetectorLike | null = null;
    try {
      if (typeof window.BarcodeDetector === "function") {
        detector = new window.BarcodeDetector({ formats: ["qr_code"] });
      }
    } catch {
      detector = null;
    }

    const handlePayload = (raw: string) => {
      if (doneRef.current) return;
      const code = extractFestivalCode(raw);
      if (code) {
        doneRef.current = true;
        navigator.vibrate?.(50);
        stopCamera();
        onScanned(code);
      } else {
        setBadQr(true);
      }
    };

    const scanFrame = async (now: number) => {
      if (cancelled || doneRef.current) return;
      if (now - lastTick >= 160) {
        lastTick = now;
        const v = videoRef.current;
        if (v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
          try {
            if (detector) {
              const found = await detector.detect(v);
              const val = found.find((b) => b.rawValue)?.rawValue;
              if (val) {
                handlePayload(val);
                return;
              }
            } else {
              const scale = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
              const cw = Math.round(v.videoWidth * scale);
              const ch = Math.round(v.videoHeight * scale);
              if (!canvasRef.current) canvasRef.current = document.createElement("canvas");
              const c = canvasRef.current;
              if (c.width !== cw || c.height !== ch) {
                c.width = cw;
                c.height = ch;
              }
              const ctx = c.getContext("2d", { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(v, 0, 0, cw, ch);
                const img = ctx.getImageData(0, 0, cw, ch);
                const hit = jsQR(img.data, cw, ch, { inversionAttempts: "dontInvert" });
                if (hit?.data) {
                  handlePayload(hit.data);
                  return;
                }
              }
            }
          } catch {
            // If BarcodeDetector fails on a device, fall back to jsQR on the next tick.
            detector = null;
          }
        }
      }
      if (!cancelled && !doneRef.current) {
        rafId = window.requestAnimationFrame((t) => void scanFrame(t));
      }
    };

    rafId = window.requestAnimationFrame((t) => void scanFrame(t));
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [open, cameraReady, onScanned, stopCamera]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white">
      <header className="pt-safe absolute inset-x-0 top-0 z-20 px-4 pb-3">
        <div className="mx-auto flex w-full max-w-lg items-center justify-between">
          <div className="text-base font-bold">Scan festival QR</div>
          <button
            type="button"
            onClick={onClose}
            className="flex size-11 items-center justify-center rounded-full bg-black/50 backdrop-blur-md"
            aria-label="Close scanner"
          >
            <IconX />
          </button>
        </div>
      </header>

      {error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-5 text-sm text-red-100">{error}</div>
          <div className="flex w-full max-w-xs flex-col gap-2">
            <Button className="w-full" onClick={() => void startCamera()}>
              Try again
            </Button>
            <Button variant="ghost" className="w-full" onClick={onClose}>
              Enter code manually
            </Button>
          </div>
        </div>
      ) : (
        <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black">
          <video ref={videoRef} playsInline muted autoPlay className="size-full object-cover" />

          {/* Viewfinder overlay */}
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <div className="relative size-64 rounded-3xl shadow-[0_0_0_9999px_rgba(0,0,0,0.62)]">
              <span className="absolute -left-0.5 -top-0.5 size-9 rounded-tl-3xl border-l-4 border-t-4 border-accent" />
              <span className="absolute -right-0.5 -top-0.5 size-9 rounded-tr-3xl border-r-4 border-t-4 border-accent" />
              <span className="absolute -bottom-0.5 -left-0.5 size-9 rounded-bl-3xl border-b-4 border-l-4 border-accent" />
              <span className="absolute -bottom-0.5 -right-0.5 size-9 rounded-br-3xl border-b-4 border-r-4 border-accent" />
            </div>
            <div className="mt-6 rounded-full bg-black/60 px-4 py-2 text-xs font-semibold backdrop-blur-md">
              {badQr ? "Not a Photoval festival QR — try another" : "Point at the festival QR code"}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
