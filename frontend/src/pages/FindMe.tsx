import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  api,
  clearFaceProfile,
  faceProfileKey,
  loadFaceProfile,
  saveFaceProfile,
  type LocalFaceProfile,
} from "../api/client";
import { encryptFaceVault } from "../api/faceVault";
import type { FaceMatch, ProbeTarget } from "../api/types";
import { IconCheck, IconFace, IconX } from "../components/Icons";
import { MediaTile } from "../components/MediaGrid";
import { Button, Empty, ErrorNote, Sheet, Spinner } from "../components/Ui";
import { useSession } from "../hooks/useSession";

type Mode = "search" | "hide" | "unhide";
type ProbeVisualStatus = "starting" | "no_face" | "too_far" | "off_center" | "adjust" | "captured" | "verified";

const STEPS = [
  { key: "center", label: "Center", title: "Look straight ahead", arrow: "●" },
  { key: "left", label: "Left", title: "Slowly turn your head left", arrow: "←" },
  { key: "right", label: "Right", title: "Turn slowly to the other side", arrow: "→" },
] as const;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Request front-facing live camera with graceful constraint fallbacks across iOS/Android/desktop. */
async function requestFrontCamera(): Promise<MediaStream> {
  const attempts: MediaStreamConstraints[] = [
    { video: { facingMode: { ideal: "user" }, width: { ideal: 720 }, height: { ideal: 720 } }, audio: false },
    { video: { facingMode: "user" }, audio: false },
    { video: true, audio: false },
  ];
  let lastErr: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastErr = err;
      // Stop retrying immediately if the user explicitly denied camera permission.
      if (err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")) {
        throw err;
      }
    }
  }
  throw lastErr;
}

export default function FindMe() {
  const nav = useNavigate();
  const { session, setSession } = useSession();
  const memberId = session?.member.id ?? "";
  const profileKey = faceProfileKey(session?.member);
  const discoverable = session?.member.discoverable ?? true;

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanActiveRef = useRef(false);

  const [profile, setProfile] = useState<LocalFaceProfile | null>(() =>
    profileKey ? loadFaceProfile(profileKey, memberId) : null,
  );
  const [consentOpen, setConsentOpen] = useState(false);
  const [consent, setConsent] = useState(false);
  const [mode, setMode] = useState<Mode>("search");

  // Live Revolut-style scanner state
  const [scannerOpen, setScannerOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [stepIdx, setStepIdx] = useState(0); // 0 = center, 1 = first side, 2 = opposite side
  const [capturedSteps, setCapturedSteps] = useState(0);
  const [probeStatus, setProbeStatus] = useState<ProbeVisualStatus>("starting");
  const [guidance, setGuidance] = useState("Starting camera…");

  // Search results state
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("Checking for new photos of you…");
  const [error, setError] = useState<string | null>(null);
  const [matches, setMatches] = useState<FaceMatch[] | null>(null);
  const [alreadySavedCount, setAlreadySavedCount] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);

  /** Stop all live camera tracks and abort any active probe loop. */
  const stopScanner = useCallback(() => {
    scanActiveRef.current = false;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setScannerOpen(false);
    setCameraReady(false);
    setCameraError(null);
    setStepIdx(0);
    setCapturedSteps(0);
    setProbeStatus("starting");
    setGuidance("Starting camera…");
  }, []);

  useEffect(() => stopScanner, [stopScanner]);

  /** Filter search results against "Photos of me" so only unsaved photos are offered to add. */
  const applySearchResults = useCallback((allMatches: FaceMatch[], existingIds: Set<string>) => {
    const fresh = allMatches.filter((m) => !existingIds.has(m.media.id));
    setMatches(fresh);
    setAlreadySavedCount(allMatches.length - fresh.length);
    setSelected(new Set(fresh.map((m) => m.media.id)));
  }, []);

  /** One-tap refresh using the face signature stored strictly on this phone (no camera needed). */
  const refreshFromProfile = useCallback(
    async (prof: LocalFaceProfile) => {
      setBusy(true);
      setBusyLabel("Checking for new photos of you…");
      setError(null);
      setNotice(null);
      try {
        const [res, existing] = await Promise.all([
          api.faceSearchVectors(prof.vectors),
          api.myPhotos().catch(() => []),
        ]);
        applySearchResults(res.matches, new Set(existing.map((m) => m.id)));
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [applySearchResults],
  );

  // If the user already scanned their face on this phone, auto-check for new photos on open.
  useEffect(() => {
    if (!profileKey && !memberId) return;
    const saved = loadFaceProfile(profileKey, memberId);
    setProfile(saved);
    if (saved) void refreshFromProfile(saved);
  }, [profileKey, memberId, refreshFromProfile]);

  /** Grab one compact JPEG frame from the live <video> element in memory (~12–18 KB). */
  const grabFrame = useCallback((maxSide = 440): Promise<Blob | null> => {
    const v = videoRef.current;
    if (!v || !v.videoWidth || !v.videoHeight) return Promise.resolve(null);
    const scale = Math.min(1, maxSide / Math.max(v.videoWidth, v.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(v.videoWidth * scale);
    canvas.height = Math.round(v.videoHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return Promise.resolve(null);
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
  }, []);

  // Bind the MediaStream after React mounts the <video> element so the preview never opens blank.
  useEffect(() => {
    if (!scannerOpen || !streamRef.current || !videoRef.current) return;
    const v = videoRef.current;
    v.srcObject = streamRef.current;
    v.play()
      .then(() => {
        if (v.videoWidth > 0) setCameraReady(true);
      })
      .catch(() => {});
  }, [scannerOpen, cameraError]);

  /**
   * Revolut-style live verification loop:
   * Automatically probes live video frames via /api/search/face/probe (SCRFD landmarks ~30ms),
   * verifying face size, centering, and real head-turn yaw across Center -> Side 1 -> Opposite Side.
   * Uses a local `cancelled` flag per effect run so React StrictMode double-mounts never collide.
   */
  useEffect(() => {
    if (!scannerOpen || !cameraReady || cameraError) return;
    let cancelled = false;
    scanActiveRef.current = true;

    async function runLiveLoop() {
      const vectors: number[][] = [];
      let firstSide: "pos" | "neg" | null = null;
      const isVisibilityStep = mode === "hide" || mode === "unhide";
      const totalSteps = isVisibilityStep ? 1 : 3;
      let consecutiveErrors = 0;

      for (let idx = 0; idx < totalSteps; idx++) {
        if (cancelled || !scanActiveRef.current) return;
        setStepIdx(idx);
        setProbeStatus("adjust");
        setGuidance(isVisibilityStep ? "Look straight at the camera" : STEPS[idx].title);

        const target: ProbeTarget =
          idx === 0 ? "center" : idx === 1 ? "side_any" : firstSide === "pos" ? "side_neg" : "side_pos";

        while (!cancelled && scanActiveRef.current) {
          const frame = await grabFrame(isVisibilityStep ? 720 : 440);
          if (cancelled || !scanActiveRef.current) return;
          if (!frame) {
            await sleep(200);
            continue;
          }

          try {
            const res = await api.faceProbe(frame, target);
            if (cancelled || !scanActiveRef.current) return;
            consecutiveErrors = 0;

            setProbeStatus(res.status);
            setGuidance(res.message);

            if (res.ok) {
              if (isVisibilityStep) {
                const nextDiscoverable = mode === "unhide";
                setCapturedSteps(1);
                setProbeStatus("verified");
                setGuidance("Face verified");
                navigator.vibrate?.(50);
                await sleep(400);
                if (cancelled) return;
                stopScanner();
                setBusy(true);
                setBusyLabel(
                  nextDiscoverable ? "Restoring your face to search…" : "Hiding your face from search…",
                );
                try {
                  const visRes = await api.setFaceDiscoverable(
                    nextDiscoverable,
                    res.vector ? [res.vector] : undefined,
                  );
                  if (session) {
                    setSession({
                      ...session,
                      member: { ...session.member, discoverable: visRes.discoverable },
                    });
                  }
                  if (!visRes.discoverable) setMatches(null);
                  setNotice(
                    visRes.discoverable
                      ? `Face search enabled — ${visRes.updated_faces} face${visRes.updated_faces === 1 ? "" : "s"} can be found again.`
                      : `Hidden — ${visRes.updated_faces} matching face${visRes.updated_faces === 1 ? "" : "s"} excluded from face search.`,
                  );
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setBusy(false);
                }
                return;
              }

              if (res.vector) vectors.push(res.vector);
              if (idx === 1 && res.side) firstSide = res.side;
              setCapturedSteps(idx + 1);
              navigator.vibrate?.(45);
              await sleep(500);
              break;
            }
          } catch (err) {
            if (cancelled || !scanActiveRef.current) return;
            consecutiveErrors += 1;
            const msg = err instanceof Error ? err.message : "Scan error";
            if (consecutiveErrors >= 2) {
              setProbeStatus("no_face");
              setGuidance(msg);
            }
          }

          await sleep(220);
        }
      }

      if (cancelled || !scanActiveRef.current || vectors.length === 0) return;

      // Show crisp "Face verified" completion state before closing the live camera.
      setProbeStatus("verified");
      setGuidance("Face verified!");
      navigator.vibrate?.([40, 60, 80]);
      await sleep(550);
      if (cancelled || !scanActiveRef.current) return;

      stopScanner();
      if (profileKey) {
        saveFaceProfile(profileKey, vectors);
        const saved = loadFaceProfile(profileKey, memberId);
        setProfile(saved);
        // Back up client-side encrypted ciphertext so signing in on another device restores the scan.
        void encryptFaceVault(vectors).then((vault) => {
          if (vault) return api.saveFaceVault(vault).catch(() => {});
        });
        if (saved) await refreshFromProfile(saved);
      } else {
        await refreshFromProfile({ vectors, savedAt: new Date().toISOString() });
      }
    }

    void runLiveLoop();
    return () => {
      cancelled = true;
    };
  }, [scannerOpen, cameraReady, cameraError, mode, grabFrame, memberId, profileKey, refreshFromProfile, stopScanner, session, setSession]);

  function start(m: Mode) {
    setMode(m);
    setConsent(false);
    setError(null);
    setNotice(null);
    setConsentOpen(true);
  }

  /** Open the live fullscreen camera scanner (never silently falls back to an image upload picker). */
  async function openLiveScanner() {
    setConsentOpen(false);
    setCameraError(null);
    setCameraReady(false);
    setStepIdx(0);
    setCapturedSteps(0);
    setProbeStatus("starting");
    setGuidance("Starting camera…");
    setScannerOpen(true);

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        "Live face scan requires HTTPS. Open Photoval with the https://...trycloudflare.com link (run ./start.sh --tunnel) instead of plain http://.",
      );
      return;
    }

    try {
      const stream = await requestFrontCamera();
      streamRef.current = stream;
      // Attach immediately if video element is already mounted; effect also covers initial mount.
      const v = videoRef.current;
      if (v) {
        v.srcObject = stream;
        v.play()
          .then(() => setCameraReady(true))
          .catch(() => {});
      }
    } catch (err) {
      if (err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")) {
        setCameraError("Camera access was denied. Allow camera permission in your browser settings and tap Try again.");
      } else {
        setCameraError("Could not start the front camera. Make sure no other app is using the camera and tap Try again.");
      }
    }
  }

  async function save() {
    setBusy(true);
    setBusyLabel("Saving to Photos of me…");
    try {
      await api.addAppearances([...selected]);
      nav("/me");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function forgetFace() {
    if (profileKey) clearFaceProfile(profileKey, memberId);
    void api.saveFaceVault(null).catch(() => {});
    setProfile(null);
    setMatches(null);
    setAlreadySavedCount(0);
    setSelected(new Set());
    setNotice("Face signature removed.");
  }

  async function toggleDiscoverable() {
    const next = !discoverable;
    setError(null);
    setNotice(null);
    if (profile && profile.vectors.length > 0) {
      setBusy(true);
      setBusyLabel(next ? "Restoring your face to search…" : "Hiding your face from search…");
      try {
        const res = await api.setFaceDiscoverable(next, profile.vectors);
        if (session) {
          setSession({ ...session, member: { ...session.member, discoverable: res.discoverable } });
        }
        if (!res.discoverable) {
          setMatches(null);
          setNotice(
            `Hidden — ${res.updated_faces} matching face${res.updated_faces === 1 ? "" : "s"} excluded from face search.`,
          );
        } else {
          setNotice(
            `Face search enabled — ${res.updated_faces} face${res.updated_faces === 1 ? "" : "s"} can be found again.`,
          );
          await refreshFromProfile(profile);
        }
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(false);
      }
      return;
    }
    start(next ? "unhide" : "hide");
  }

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const ringActiveColor =
    probeStatus === "verified" || probeStatus === "captured"
      ? "#34d399"
      : probeStatus === "no_face" || probeStatus === "too_far" || probeStatus === "off_center"
        ? "#fbbf24"
        : "#ffffff";

  return (
    <div className="mx-auto max-w-lg">
      <header className="pt-safe px-4 pb-3">
        <h1 className="text-2xl font-black">Find me</h1>
      </header>

      <div className="px-4">
        <div className="mb-4 flex items-center gap-3 rounded-2xl border border-line bg-ink-2 p-4">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold">Allow face search</div>
            <div className="text-xs text-muted">{discoverable ? "Visible in search" : "Hidden from search"}</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={discoverable}
            aria-label="Allow face search"
            disabled={busy}
            onClick={() => void toggleDiscoverable()}
            className={`h-7 w-12 shrink-0 rounded-full p-1 transition disabled:opacity-50 ${
              discoverable ? "bg-festival" : "bg-line"
            }`}
          >
            <span
              className={`block size-5 rounded-full bg-white transition ${discoverable ? "translate-x-5" : ""}`}
            />
          </button>
        </div>

        {profile && (
          <div className="mb-4 rounded-2xl border border-line bg-ink-2 p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-semibold">Face scan</div>
                <div className="text-xs text-muted">Saved on device</div>
              </div>
              <Button
                className="min-h-10 shrink-0 px-4 text-sm"
                onClick={() => void refreshFromProfile(profile)}
                loading={busy}
              >
                Refresh
              </Button>
            </div>
            <div className="mt-3 flex items-center gap-4 border-t border-line pt-2.5 text-xs">
              <button className="text-accent" disabled={busy} onClick={() => start("search")}>
                Rescan face
              </button>
              <button className="text-muted underline" disabled={busy} onClick={forgetFace}>
                Forget my face
              </button>
            </div>
          </div>
        )}

        {busy && (
          <div className="mb-4 flex items-center justify-center gap-3 rounded-2xl border border-line bg-ink-2 px-4 py-4 text-sm font-medium">
            <Spinner /> {busyLabel}
          </div>
        )}

        {matches === null ? (
          !profile && (
            <div className="flex flex-col items-center gap-5 rounded-3xl border border-line bg-ink-2 px-6 py-10 text-center">
              <div className="bg-festival flex size-20 items-center justify-center rounded-full">
                <IconFace width={40} height={40} />
              </div>
              <div>
                <div className="text-xl font-bold">Scan your face once</div>
                <p className="mt-1.5 text-sm text-muted">
                  Stays only on your phone — refresh anytime for new photos.
                </p>
              </div>
              <Button className="w-full" onClick={() => start("search")} loading={busy && mode === "search"}>
                Start live face scan
              </Button>
            </div>
          )
        ) : (
          <>
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <div className="font-semibold">
                  {matches.length} new photo{matches.length === 1 ? "" : "s"} found
                </div>
                {alreadySavedCount > 0 && (
                  <div className="text-xs text-muted">{alreadySavedCount} already in Photos of me</div>
                )}
              </div>
              {!profile && (
                <button className="shrink-0 text-sm text-accent" disabled={busy} onClick={() => start("search")}>
                  Scan again
                </button>
              )}
            </div>
            {matches.length === 0 ? (
              alreadySavedCount > 0 ? (
                <div className="flex flex-col items-center gap-4 px-6 py-12 text-center">
                  <div className="text-lg font-semibold">You're all caught up</div>
                  <div className="text-sm text-muted">
                    All {alreadySavedCount} matching photo{alreadySavedCount === 1 ? " is" : "s are"} already in Photos of me.
                  </div>
                  <div className="flex gap-2">
                    {profile && (
                      <Button onClick={() => void refreshFromProfile(profile)} loading={busy}>
                        Check again
                      </Button>
                    )}
                    <Button variant="ghost" onClick={() => nav("/me")}>
                      View Photos of me
                    </Button>
                  </div>
                </div>
              ) : (
                <Empty title="No matches yet">
                  {profile
                    ? "Tap Refresh after more festival photos are uploaded."
                    : "Try again in better light, or check back after more uploads."}
                </Empty>
              )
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

      {/* Fullscreen Revolut-style live face scanner */}
      {scannerOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black">
          <div className="pt-safe px-4 pb-3">
            <div className="mx-auto flex w-full max-w-lg items-center justify-between">
              <div>
                <div className="text-base font-bold">
                  {mode === "search"
                    ? "Live face verification"
                    : mode === "hide"
                      ? "Verify face to hide"
                      : "Verify face to allow search"}
                </div>
                <div className="text-xs text-muted">
                  {mode === "search"
                    ? `Step ${Math.min(capturedSteps + 1, 3)} of 3 · automatic capture`
                    : "Look straight at the camera"}
                </div>
              </div>
              <button onClick={stopScanner} className="flex size-11 items-center justify-center rounded-full bg-white/10" aria-label="Close scanner">
                <IconX />
              </button>
            </div>
          </div>

          {cameraError ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-5 px-6 text-center">
              <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-5 text-sm text-red-100">
                {cameraError}
              </div>
              <div className="flex w-full max-w-xs flex-col gap-2">
                <Button className="w-full" onClick={() => void openLiveScanner()}>
                  Try again
                </Button>
                <Button variant="ghost" className="w-full" onClick={stopScanner}>
                  Close
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="relative flex-1 overflow-hidden">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  onLoadedMetadata={() => setCameraReady(true)}
                  onCanPlay={() => setCameraReady(true)}
                  className="size-full -scale-x-100 object-cover"
                />

                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <div className="relative h-80 w-60">
                    {/* Dark Revolut-style vignette outside the face oval */}
                    <div className="size-full rounded-full shadow-[0_0_0_9999px_rgba(0,0,0,0.68)]" />

                    {/* Live 3-segment progress ring around the oval */}
                    <svg viewBox="0 0 240 320" className="absolute inset-0 size-full -rotate-90">
                      {mode === "search" ? (
                        STEPS.map((s, idx) => {
                          const done = idx < capturedSteps || probeStatus === "verified";
                          const active = idx === stepIdx && !done;
                          // Ellipse perimeter (~885px) split into 3 segments with gaps
                          const dash = 272;
                          const gap = 885 - dash;
                          const offset = -(idx * 295);
                          return (
                            <ellipse
                              key={s.key}
                              cx="120"
                              cy="160"
                              rx="116"
                              ry="156"
                              fill="none"
                              stroke={done ? "#34d399" : active ? ringActiveColor : "rgba(255,255,255,0.18)"}
                              strokeWidth={done || active ? 7 : 3}
                              strokeLinecap="round"
                              strokeDasharray={`${dash} ${gap}`}
                              strokeDashoffset={offset}
                              className="transition-all duration-300"
                            />
                          );
                        })
                      ) : (
                        <ellipse
                          cx="120"
                          cy="160"
                          rx="116"
                          ry="156"
                          fill="none"
                          stroke={ringActiveColor}
                          strokeWidth={6}
                          className="transition-all duration-300"
                        />
                      )}
                    </svg>

                    {/* Green verified checkmark overlay */}
                    {probeStatus === "verified" && (
                      <div className="absolute inset-0 flex items-center justify-center rounded-full bg-emerald-500/25 backdrop-blur-[1px]">
                        <div className="flex size-20 items-center justify-center rounded-full bg-emerald-500 text-white shadow-xl">
                          <IconCheck width={40} height={40} strokeWidth={3} />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Live guidance pill */}
                  <div className="mt-7 px-4 text-center">
                    <div
                      className={`inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-base font-bold shadow-lg backdrop-blur-md transition-colors ${
                        probeStatus === "verified" || probeStatus === "captured"
                          ? "bg-emerald-500 text-white"
                          : probeStatus === "no_face" || probeStatus === "too_far" || probeStatus === "off_center"
                            ? "bg-amber-500/90 text-black"
                            : "bg-white/95 text-black"
                      }`}
                    >
                      {!cameraReady ? (
                        <>
                          <Spinner className="border-black/20 border-t-black" /> Starting camera…
                        </>
                      ) : (
                        <>
                          {mode === "search" && probeStatus !== "verified" && <span>{STEPS[stepIdx]?.arrow}</span>}
                          <span>{guidance}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Bottom step indicators */}
              <div className="pb-safe flex flex-col items-center gap-3 bg-black/95 px-4 pt-4">
                {mode === "search" && (
                  <div className="flex gap-2">
                    {STEPS.map((s, idx) => {
                      const done = idx < capturedSteps || probeStatus === "verified";
                      const active = idx === stepIdx && !done;
                      return (
                        <span
                          key={s.key}
                          className={`rounded-full px-3.5 py-1 text-xs font-semibold transition-colors ${
                            done
                              ? "bg-emerald-500 text-white"
                              : active
                                ? "bg-white text-ink"
                                : "bg-white/10 text-muted"
                          }`}
                        >
                          {done ? "✓ " : `${idx + 1}. `}
                          {s.label}
                        </span>
                      );
                    })}
                  </div>
                )}
                <p className="pb-2 text-center text-xs text-muted">
                  Hold your phone at eye level — each angle captures automatically.
                </p>
              </div>
            </>
          )}
        </div>
      )}

      <Sheet open={consentOpen} onClose={() => setConsentOpen(false)}>
        <h2 className="text-lg font-bold">
          {mode === "search"
            ? "Before we scan"
            : mode === "hide"
              ? "Hide me from face search"
              : "Allow face search again"}
        </h2>
        <ul className="mt-3 flex flex-col gap-2 text-sm text-muted">
          <li>• Live camera frames are checked in memory on the server and discarded immediately — never stored.</li>
          {mode === "search" ? (
            <>
              <li>• Your 3-angle face signature is saved only on this phone so you can tap Refresh for new photos anytime.</li>
              <li>• Tap "Forget my face" (or leave the festival) anytime to delete it from this device.</li>
              <li>• Private photos of others are never searched or shown.</li>
            </>
          ) : mode === "hide" ? (
            <>
              <li>• Every matching face in this festival will be excluded from everyone's face search.</li>
              <li>• Newly uploaded photos matching your hidden gallery faces are blocked automatically too.</li>
            </>
          ) : (
            <li>• Your matching faces in this festival will become searchable again in Find me.</li>
          )}
        </ul>
        <label className="mt-5 flex items-start gap-3 rounded-2xl border border-line bg-ink-3 p-4">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 size-5 accent-accent" />
          <span className="text-sm">
            I agree to my face being scanned for this {mode === "search" ? "search" : "visibility change"}.
          </span>
        </label>
        <Button className="mb-4 mt-4 w-full" disabled={!consent} onClick={() => void openLiveScanner()}>
          Start live camera
        </Button>
      </Sheet>
    </div>
  );
}
