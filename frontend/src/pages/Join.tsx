import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { api } from "../api/client";
import type { Festival } from "../api/types";
import CodeSlots, { type CodeSlotsStatus } from "../components/CodeSlots";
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
  // 1. "code"   -> only when arriving at "/" without a festival code in the URL
  // 2. "login"  -> pick a nickname for this festival
  // 3. "ticket" -> React Bits TearTicket animation showing the festival's logo & chosen nickname
  const [step, setStep] = useState<"code" | "ticket" | "login">(codeParam ? "login" : "code");
  const [ticketKey, setTicketKey] = useState(0);
  const [tornDone, setTornDone] = useState(false);

  const [nickname, setNickname] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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
        setLookupError((err as Error).message || "Invalid festival code. Please check the code and try again.");
        setStep("code");
      })
      .finally(() => setLoadingFestival(false));
  }, [codeParam]);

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
      setLookupError(msg || "Invalid festival code. Please check the code and try again.");
    } finally {
      if (reqId === validateReqRef.current) {
        setLoadingFestival(false);
      }
    }
  }, []);

  function handleCodeChange(next: string) {
    setCode(next);
    // CodeSlots internally drains and emits "" after an error animation; keep the red state until new input arrives.
    if (next.length > 0 && codeStatus === "error") {
      setCodeStatus("idle");
      setLookupError(null);
    }
  }

  function handleCodeComplete(fullCode: string) {
    void verifyCode(fullCode);
  }

  function submitNickname(e: React.FormEvent) {
    e.preventDefault();
    if (!nickname.trim()) return;
    setError(null);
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
      const [session] = await Promise.all([api.join(code.trim(), nickname.trim()), waitForDrop]);
      setSession(session);
      nav("/", { replace: true });
    } catch (err) {
      setTornDone(false);
      setTicketKey((k) => k + 1);
      setError((err as Error).message || "Could not join festival");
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
                Your festival story — before, during and after — told by everyone's photos.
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

              <p className="text-center text-xs text-muted">
                Scan the festival QR code or enter its code to tear your entry pass.
              </p>
            </div>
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
                <div className="mb-8 flex flex-col items-center text-center">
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
                    style={{ height: "96px", minHeight: "96px" }}
                    fontFamily="inherit"
                    letterSpacing="-0.06em"
                    lineHeight={0.9}
                  />
                  <p className="mt-2 text-base text-muted">
                    Pick a nickname so friends can tag you in photos and build your festival story.
                  </p>
                </div>

                <form onSubmit={submitNickname} className="flex flex-col gap-4">
                  <label className="flex flex-col gap-2">
                    <span className="text-sm font-medium text-muted">Your nickname</span>
                    <input
                      value={nickname}
                      onChange={(e) => setNickname(e.target.value)}
                      placeholder="What should friends call you?"
                      maxLength={40}
                      autoFocus
                      className="h-14 rounded-2xl border border-line bg-ink-2 px-4 text-lg outline-none focus:border-accent"
                    />
                  </label>
                  <ErrorNote error={error} />
                  <Button type="submit" disabled={!nickname.trim()} className="mt-2 h-14 text-lg">
                    Get my pass
                  </Button>
                  <p className="text-center text-xs text-muted">No account, no password. Your device remembers you.</p>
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
                Change nickname
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
