import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { api, faceProfileKey, saveFaceProfile } from "../api/client";
import { decryptFaceVault, deriveAndStoreVaultKey } from "../api/faceVault";
import type { Festival, JoinOut } from "../api/types";
import CodeSlots, { type CodeSlotsStatus } from "../components/CodeSlots";
import { IconQr } from "../components/Icons";
import { QrScannerModal } from "../components/QrScannerModal";
import TearTicket from "../components/TearTicket";
import WarpText from "../components/WarpText";
import { Button, ErrorNote, Spinner } from "../components/Ui";
import { useSession } from "../hooks/useSession";

function formatDateRange(startIso: string, endIso: string): string {
  try {
    const start = new Date(startIso);
    const end = new Date(endIso);
    const fmtMonth = new Intl.DateTimeFormat("en", { month: "short" });
    if (start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear()) {
      return `${start.getDate()}–${end.getDate()} ${fmtMonth.format(end)}`;
    }
    return `${start.getDate()} ${fmtMonth.format(start)} – ${end.getDate()} ${fmtMonth.format(end)}`;
  } catch {
    return "";
  }
}

export default function Join() {
  const { code: codeParam } = useParams();
  const { setSession } = useSession();
  const nav = useNavigate();

  const [code, setCode] = useState((codeParam ?? "").toUpperCase());
  const [codeStatus, setCodeStatus] = useState<CodeSlotsStatus>("idle");
  const [festival, setFestival] = useState<Festival | null>(null);
  const [loadingFestival, setLoadingFestival] = useState(Boolean(codeParam));
  const [lookupError, setLookupError] = useState<string | null>(null);

  // Flow steps:
  // "code"   -> enter 6-char festival code or scan QR (or switch to direct "signin")
  // "signin" -> direct sign-in on another device without re-entering a festival code
  // "login"  -> create unique username + password, or sign in to this festival
  // "ticket" -> React Bits TearTicket animation on new account signup
  const [step, setStep] = useState<"code" | "signin" | "login" | "ticket">(codeParam ? "login" : "code");
  const [authMode, setAuthMode] = useState<"signup" | "login">("signup");
  const [ticketKey, setTicketKey] = useState(0);
  const [tornDone, setTornDone] = useState(false);

  const [nickname, setNickname] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const tearTimerRef = useRef<number | null>(null);
  const redirectTimerRef = useRef<number | null>(null);
  const validateReqRef = useRef(0);

  useEffect(() => {
    return () => {
      if (tearTimerRef.current) window.clearTimeout(tearTimerRef.current);
      if (redirectTimerRef.current) window.clearTimeout(redirectTimerRef.current);
    };
  }, []);

  // Load festival immediately when arriving via /f/:code
  useEffect(() => {
    if (!codeParam) return;
    const normalized = codeParam.trim().toUpperCase();
    setCode(normalized);
    setCodeStatus("idle");
    setLoadingFestival(true);
    setLookupError(null);
    setStep("login");
    setTornDone(false);
    api
      .festival(normalized)
      .then((f) => {
        setFestival(f);
        setLookupError(null);
      })
      .catch((err) => {
        setFestival(null);
        setCodeStatus("error");
        setLookupError((err as Error).message || "Invalid festival code.");
        setStep("code");
      })
      .finally(() => setLoadingFestival(false));
  }, [codeParam]);

  const finishAuth = useCallback(
    async (session: JoinOut, username: string, pwd: string) => {
      await deriveAndStoreVaultKey(username, pwd);
      if (session.face_vault) {
        const vectors = await decryptFaceVault(session.face_vault);
        const key = faceProfileKey(session.member);
        if (vectors && key) saveFaceProfile(key, vectors);
      }
      setSession(session);
      nav("/", { replace: true });
    },
    [nav, setSession],
  );

  const verifyCode = useCallback(async (rawCode: string) => {
    const normalized = rawCode.trim().toUpperCase();
    if (!normalized) return;

    const reqId = ++validateReqRef.current;
    setLoadingFestival(true);
    setLookupError(null);

    try {
      const f = await api.festival(normalized);
      if (reqId !== validateReqRef.current) return;
      setFestival(f);
      setCode(f.code);
      setLookupError(null);
      setCodeStatus("success");
      setTornDone(false);
      setTicketKey((k) => k + 1);
      if (redirectTimerRef.current) window.clearTimeout(redirectTimerRef.current);
      redirectTimerRef.current = window.setTimeout(() => {
        setStep("login");
      }, 750);
    } catch (err) {
      if (reqId !== validateReqRef.current) return;
      setFestival(null);
      setCodeStatus("error");
      const msg = (err as Error).message?.trim();
      setLookupError(msg || "Invalid festival code.");
    } finally {
      if (reqId === validateReqRef.current) {
        setLoadingFestival(false);
      }
    }
  }, []);

  function handleCodeChange(next: string) {
    setCode(next);
    if (next.length > 0 && codeStatus === "error") {
      setCodeStatus("idle");
      setLookupError(null);
    }
  }

  function handleCodeComplete(fullCode: string) {
    void verifyCode(fullCode);
  }

  function handleQrScanned(scannedCode: string) {
    setQrOpen(false);
    setCode(scannedCode);
    setCodeStatus("idle");
    setLookupError(null);
    void verifyCode(scannedCode);
  }

  async function submitDirectSignIn(e: React.FormEvent) {
    e.preventDefault();
    if (!nickname.trim() || !password) return;
    setError(null);
    setBusy(true);
    try {
      const session = await api.login(nickname.trim(), password);
      await finishAuth(session, nickname.trim(), password);
    } catch (err) {
      setError((err as Error).message || "Wrong username or password");
    } finally {
      setBusy(false);
    }
  }

  async function submitFestivalAuth(e: React.FormEvent) {
    e.preventDefault();
    if (!nickname.trim() || password.length < 4) {
      setError("Password must be at least 4 characters.");
      return;
    }
    setError(null);
    if (authMode === "login") {
      setBusy(true);
      try {
        const session = await api.join(code.trim(), nickname.trim(), password, "login");
        await finishAuth(session, nickname.trim(), password);
      } catch (err) {
        setError((err as Error).message || "Wrong username or password");
      } finally {
        setBusy(false);
      }
      return;
    }
    setTornDone(false);
    setTicketKey((k) => k + 1);
    setStep("ticket");
  }

  async function handleTicketTear() {
    if (busy) return;
    setTornDone(true);
    setError(null);
    setBusy(true);
    try {
      const waitForDrop = new Promise<void>((resolve) => {
        if (tearTimerRef.current) window.clearTimeout(tearTimerRef.current);
        tearTimerRef.current = window.setTimeout(resolve, 1000);
      });
      const [session] = await Promise.all([
        api.join(code.trim(), nickname.trim(), password, "signup"),
        waitForDrop,
      ]);
      await finishAuth(session, nickname.trim(), password);
    } catch (err) {
      setTornDone(false);
      setTicketKey((k) => k + 1);
      setError((err as Error).message || "Could not join festival");
      // Bounce back to the credentials form if username is already taken.
      setStep("login");
    } finally {
      setBusy(false);
    }
  }

  const dateRange = festival ? formatDateRange(festival.start_at, festival.end_at) : "";
  const ticketImage = festival?.logo_url ?? "/icon.svg";

  return (
    <div className="pt-safe relative mx-auto flex min-h-dvh max-w-md flex-col justify-center overflow-hidden px-6 pb-10">
      <AnimatePresence mode="wait">
        {step === "code" && (
          <motion.div
            key="code-step"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -16 }}
            transition={{ duration: 0.25 }}
            className="flex flex-col"
          >
            <div className="mb-10">
              <img src="/icon.svg" alt="" className="mb-6 size-16" />
              <h1 className="text-4xl font-black tracking-tight">
                <span className="text-festival">Photoval</span>
              </h1>
              <p className="mt-3 text-lg text-muted">
                Your festival story — before, during and after.
              </p>
            </div>

            <div className="flex flex-col gap-4">
              <span className="text-center text-sm font-medium text-muted">Festival code</span>
              <div className="flex justify-center">
                <CodeSlots
                  length={6}
                  value={code}
                  onChange={handleCodeChange}
                  onComplete={handleCodeComplete}
                  status={codeStatus}
                  autoFocus
                  accentColor="#ffa500"
                  inkColor="#8a2be2"
                  slotColor="#1e1e23"
                  digitColor="#09090b"
                  dangerColor="#ef4444"
                  slotSize={46}
                  gap={8}
                  radius={12}
                  ariaLabel="Festival code"
                />
              </div>

              {loadingFestival && codeStatus !== "success" && (
                <div className="flex items-center justify-center gap-2 text-xs text-muted">
                  <Spinner />
                  <span>Checking code…</span>
                </div>
              )}

              {lookupError && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-500/40 bg-red-500/15 px-3.5 py-2.5 text-center text-sm font-medium text-red-300"
                >
                  {lookupError}
                </div>
              )}

              <div className="mt-2 flex items-center gap-3">
                <div className="h-px flex-1 bg-line" />
                <span className="text-xs text-muted">or</span>
                <div className="h-px flex-1 bg-line" />
              </div>

              <button
                type="button"
                onClick={() => setQrOpen(true)}
                className="flex h-12 w-full items-center justify-center gap-2.5 rounded-2xl border border-line bg-ink-2 text-sm font-semibold text-white transition active:scale-[0.98] active:bg-ink-3"
              >
                <IconQr width={20} height={20} className="text-accent" />
                Scan QR code
              </button>

              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setStep("signin");
                }}
                className="mt-2 text-center text-sm font-semibold text-accent"
              >
                Already have an account? Sign in
              </button>

              <Link
                to="/landing"
                className="mx-auto inline-flex min-h-11 items-center text-sm text-muted underline underline-offset-4"
              >
                Organizing a festival?
              </Link>
            </div>
          </motion.div>
        )}

        {step === "signin" && (
          <motion.div
            key="signin-step"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -16 }}
            transition={{ duration: 0.25 }}
            className="flex flex-col"
          >
            <div className="mb-8">
              <img src="/icon.svg" alt="" className="mb-5 size-14" />
              <h1 className="text-3xl font-black">Welcome back</h1>
              <p className="mt-1 text-sm text-muted">Pick up right where you left off.</p>
            </div>

            <form onSubmit={submitDirectSignIn} className="flex flex-col gap-3.5">
              <input
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                placeholder="Username"
                autoComplete="username"
                maxLength={40}
                autoFocus
                className="h-14 rounded-2xl border border-line bg-ink-2 px-4 text-base outline-none focus:border-accent"
              />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                autoComplete="current-password"
                maxLength={128}
                className="h-14 rounded-2xl border border-line bg-ink-2 px-4 text-base outline-none focus:border-accent"
              />
              <ErrorNote error={error} />
              <Button type="submit" loading={busy} disabled={!nickname.trim() || !password} className="mt-1 h-14 text-base">
                Sign in
              </Button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setStep("code");
                }}
                className="mt-2 text-center text-sm text-muted"
              >
                ← Join with festival code or QR
              </button>
            </form>
          </motion.div>
        )}

        {step === "login" && (
          <motion.div
            key="login-step"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.3 }}
            className="flex flex-col"
          >
            {loadingFestival || !festival ? (
              <div className="flex min-h-[420px] flex-col items-center justify-center gap-4">
                <Spinner />
                <p className="text-sm text-muted">Loading festival…</p>
              </div>
            ) : (
              <>
                <div className="mb-6 flex flex-col items-center text-center">
                  <div className="mb-3 flex items-center gap-3">
                    <img
                      src={ticketImage}
                      alt={`${festival.name} logo`}
                      className="size-12 rounded-xl object-cover ring-1 ring-white/15"
                    />
                    <div className="text-left">
                      <div className="text-festival text-xs font-semibold uppercase tracking-widest">Welcome</div>
                      {dateRange && <div className="text-xs text-muted">{dateRange}</div>}
                    </div>
                  </div>
                  <WarpText
                    text={festival.name}
                    warpStrength={0.08}
                    warpScale={1.7}
                    speed={0.55}
                    lens="bulge"
                    pointerInfluence={0.42}
                    pointerStrength={0.38}
                    refraction={0.018}
                    chromatic={0.35}
                    idleDrift={0.2}
                    ripple
                    clickRipple
                    intro
                    fontSize={116}
                    fontWeight={800}
                    style={{ height: "90px", minHeight: "90px" }}
                    fontFamily="inherit"
                    letterSpacing="-0.06em"
                    lineHeight={0.9}
                  />
                </div>

                <div className="mb-4 grid grid-cols-2 gap-1.5 rounded-2xl border border-line bg-ink-2 p-1">
                  {(
                    [
                      ["signup", "Create account"],
                      ["login", "Sign in"],
                    ] as const
                  ).map(([m, label]) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        setAuthMode(m);
                        setError(null);
                      }}
                      className={`h-10 rounded-xl text-sm font-semibold transition ${
                        authMode === m ? "bg-white text-ink" : "text-muted"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <form onSubmit={submitFestivalAuth} className="flex flex-col gap-3.5">
                  <input
                    value={nickname}
                    onChange={(e) => setNickname(e.target.value)}
                    placeholder="Unique username"
                    autoComplete="username"
                    maxLength={40}
                    autoFocus
                    className="h-14 rounded-2xl border border-line bg-ink-2 px-4 text-base outline-none focus:border-accent"
                  />
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={authMode === "signup" ? "Password (min 4 chars)" : "Password"}
                    autoComplete={authMode === "signup" ? "new-password" : "current-password"}
                    maxLength={128}
                    className="h-14 rounded-2xl border border-line bg-ink-2 px-4 text-base outline-none focus:border-accent"
                  />
                  <ErrorNote error={error} />
                  <Button
                    type="submit"
                    loading={busy}
                    disabled={!nickname.trim() || password.length < 4}
                    className="mt-1 h-14 text-base"
                  >
                    {authMode === "signup" ? "Get my pass" : "Sign in & enter"}
                  </Button>
                  {!codeParam && (
                    <button
                      type="button"
                      onClick={() => {
                        if (redirectTimerRef.current) window.clearTimeout(redirectTimerRef.current);
                        setCode("");
                        setCodeStatus("idle");
                        setLookupError(null);
                        setError(null);
                        setStep("code");
                      }}
                      className="mx-auto mt-1 text-xs text-muted underline-offset-4 hover:text-white hover:underline"
                    >
                      Use a different festival code
                    </button>
                  )}
                </form>
              </>
            )}
          </motion.div>
        )}

        {step === "ticket" && festival && (
          <motion.div
            key="ticket-step"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, y: -24, scale: 0.96 }}
            transition={{ duration: 0.3 }}
            className="flex flex-col items-center text-center"
          >
            <div className="mb-3 w-full">
              <div className="text-festival text-xs font-semibold uppercase tracking-[0.25em]">Festival Pass</div>
              <WarpText
                text={festival.name}
                warpStrength={0.08}
                warpScale={1.7}
                speed={0.55}
                lens="bulge"
                pointerInfluence={0.42}
                pointerStrength={0.38}
                refraction={0.018}
                chromatic={0.35}
                idleDrift={0.2}
                ripple
                clickRipple
                intro
                fontSize={116}
                fontWeight={800}
                style={{ height: "110px", minHeight: "110px" }}
                fontFamily="inherit"
                letterSpacing="-0.06em"
                lineHeight={0.9}
              />
            </div>

            <div className="flex w-full justify-center py-2">
              <TearTicket
                key={`${festival.id}-${ticketKey}`}
                orientation="vertical"
                image={ticketImage}
                imageAlt={`${festival.name} logo`}
                scrim={false}
                width={310}
                height={460}
                stubSize={132}
                radius={18}
                holes={12}
                holeSize={6}
                notch={3}
                roughness={0}
                tearAngle={30}
                stretch={30}
                resistance={0.45}
                rotate={4}
                tilt={true}
                tiltMax={9}
                tiltReach={260}
                parallax={6}
                perspective={1000}
                background="#141417"
                stubBackground="#1e1e23"
                color="#f5f5f5"
                border={true}
                borderWidth={1}
                recenter={true}
                ariaLabel={`Tear ${festival.name} festival ticket stub to enter`}
                onTear={handleTicketTear}
                stub={
                  <div className="flex h-full flex-col justify-between px-6 pt-7 pb-6 text-left">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[17px] font-semibold tracking-tight">{nickname.trim()}</span>
                      <span className="bg-festival shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold text-white">
                        TEAR HERE
                      </span>
                    </div>
                    <div className="flex items-end justify-between gap-3">
                      <span className="text-xs opacity-60">Photoval · All stages</span>
                      <span className="text-xs font-semibold tracking-widest opacity-70 tabular-nums">
                        {festival.code}
                      </span>
                    </div>
                  </div>
                }
              >
                <div
                  className="flex h-full items-center justify-between gap-3 px-6"
                  style={{
                    paddingTop: "calc(var(--tt-body-h) * var(--tt-span) - var(--tt-inset))",
                  }}
                >
                  <span className="truncate text-[15px] font-semibold tracking-tight">{festival.name}</span>
                  {dateRange && <span className="shrink-0 text-[13px] opacity-55">{dateRange}</span>}
                </div>
              </TearTicket>
            </div>

            <p className="mt-5 text-sm text-muted">
              {tornDone ? "Pass accepted — entering festival…" : "Tap or drag the bottom stub to enter"}
            </p>

            {error && (
              <div className="mt-3 w-full">
                <ErrorNote error={error} />
              </div>
            )}

            {!tornDone && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setStep("login");
                }}
                className="mt-4 text-xs text-muted underline-offset-4 hover:text-white hover:underline"
              >
                Back
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <QrScannerModal open={qrOpen} onClose={() => setQrOpen(false)} onScanned={handleQrScanned} />
    </div>
  );
}
