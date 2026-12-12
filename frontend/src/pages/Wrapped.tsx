import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { WrappedEventActivity, WrappedOut } from "../api/types";
import { IconDownload, IconShare, IconSparkle, IconX } from "../components/Icons";
import { Button, ErrorNote, Spinner } from "../components/Ui";

type SlideId = "cover" | "stats" | "duo" | "peak-event" | "events" | "best-shot" | "summary";

function fmtTimeRange(startIso: string, endIso: string, tz: string): string {
  try {
    const s = new Date(startIso);
    const e = new Date(endIso);
    const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: tz });
    const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz });
    const startTime = timeFmt.format(s);
    const endTime = timeFmt.format(e);
    if (startTime === endTime) return `${dayFmt.format(s)} · ${startTime}`;
    return `${dayFmt.format(s)} · ${startTime}–${endTime}`;
  } catch {
    return "";
  }
}

async function buildSummaryCardBlob(data: WrappedOut): Promise<Blob | null> {
  const w = 1080;
  const h = 1920;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, "#120726");
  bg.addColorStop(0.5, "#09090b");
  bg.addColorStop(1, "#2a1205");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const orb1 = ctx.createRadialGradient(220, 320, 40, 220, 320, 520);
  orb1.addColorStop(0, "rgba(138, 43, 226, 0.55)");
  orb1.addColorStop(1, "rgba(138, 43, 226, 0)");
  ctx.fillStyle = orb1;
  ctx.fillRect(0, 0, w, h);

  const orb2 = ctx.createRadialGradient(860, 1480, 40, 860, 1480, 560);
  orb2.addColorStop(0, "rgba(255, 165, 0, 0.45)");
  orb2.addColorStop(1, "rgba(255, 165, 0, 0)");
  ctx.fillStyle = orb2;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = "rgba(255,255,255,0.6)";
  ctx.font = "700 32px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("FESTIVAL WRAPPED", 80, 140);

  ctx.fillStyle = "#ffffff";
  ctx.font = "900 86px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(data.festival.name.slice(0, 22), 80, 245);

  ctx.fillStyle = "#ffa500";
  ctx.font = "700 44px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(`@${data.member.nickname}`, 80, 315);

  ctx.fillStyle = "rgba(255,255,255,0.07)";
  ctx.beginPath();
  ctx.roundRect(72, 390, w - 144, 250, 42);
  ctx.fill();

  const grad = ctx.createLinearGradient(120, 460, 900, 560);
  grad.addColorStop(0, "#b86bff");
  grad.addColorStop(1, "#ffa500");
  ctx.fillStyle = grad;
  ctx.font = "900 84px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(data.persona, 120, 520);

  ctx.fillStyle = "rgba(255,255,255,0.8)";
  ctx.font = "500 34px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(data.persona_sub.slice(0, 48), 120, 588);

  const statPairs: [string, string][] = [
    ["MEMORIES", String(data.stats.total_memories)],
    ["PHOTOS OF ME", String(data.stats.photos_of_me)],
    ["UPLOADS", String(data.stats.uploads)],
    ["PEAK HOUR", data.stats.peak_hour ?? "—"],
  ];
  statPairs.forEach(([label, val], i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = 72 + col * 484;
    const y = 690 + row * 210;
    ctx.fillStyle = "rgba(255,255,255,0.06)";
    ctx.beginPath();
    ctx.roundRect(x, y, 452, 180, 34);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 76px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(val, x + 38, y + 100);
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.font = "700 26px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(label, x + 38, y + 146);
  });

  const duo = data.top_friends[0];
  ctx.fillStyle = "rgba(255,255,255,0.07)";
  ctx.beginPath();
  ctx.roundRect(72, 1140, w - 144, 240, 40);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.font = "700 28px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("FESTIVAL DUO", 120, 1210);
  ctx.fillStyle = "#ffffff";
  ctx.font = "900 64px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(duo?.member ? duo.member.nickname : "Your Festival Duo!", 120, 1295);
  ctx.fillStyle = "#ffa500";
  ctx.font = "600 32px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(
    duo ? `${duo.shared_count} ${duo.shared_count === 1 ? "photo" : "photos"} together` : "Solo mode",
    120,
    1348,
  );

  const peakEv = [...data.events].sort((a, b) => b.photo_count - a.photo_count)[0];
  ctx.fillStyle = "rgba(255,255,255,0.07)";
  ctx.beginPath();
  ctx.roundRect(72, 1420, w - 144, 240, 40);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.font = "700 28px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("TOP MOMENT", 120, 1490);
  ctx.fillStyle = "#ffffff";
  ctx.font = "900 56px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(peakEv ? peakEv.title.slice(0, 26) : "Full Weekend", 120, 1568);
  ctx.fillStyle = "rgba(255,255,255,0.75)";
  ctx.font = "600 30px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(peakEv ? peakEv.vibe_tag : "", 120, 1622);

  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.font = "700 28px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(`Photoval · ${data.festival.code}`, 80, 1840);

  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

async function shareWrappedCard(data: WrappedOut, downloadOnly = false) {
  const blob = await buildSummaryCardBlob(data);
  if (!blob) return;
  const filename = `photoval-wrapped-${data.festival.code.toLowerCase()}.png`;
  if (!downloadOnly) {
    try {
      const file = new File([blob], filename, { type: "image/png" });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: `${data.festival.name} Wrapped`,
        });
        return;
      }
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

const SLIDE_BG: Record<SlideId, string> = {
  cover: "from-[#2a0d4f] via-[#120b24] to-[#2b1404]",
  stats: "from-[#120b2e] via-[#0d0d14] to-[#261206]",
  duo: "from-[#35104b] via-[#120a1f] to-[#0c1428]",
  "peak-event": "from-[#3a1608] via-[#180b24] to-[#0a0a10]",
  events: "from-[#101028] via-[#09090d] to-[#241005]",
  "best-shot": "from-[#1d0b33] via-[#09090b] to-[#1a0d04]",
  summary: "from-[#2b0c4d] via-[#110a1a] to-[#301603]",
};

function EventCard({ ev, tz }: { ev: WrappedEventActivity; tz: string }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.06] p-3.5 backdrop-blur-md">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-base font-extrabold">{ev.title}</div>
          <div className="text-xs text-white/55">
            {ev.stage ? `${ev.stage} · ` : ""}
            {fmtTimeRange(ev.start_at, ev.end_at, tz)}
          </div>
        </div>
        <span
          className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold ${
            ev.photo_count > 0 ? "bg-accent/20 text-accent" : "bg-white/10 text-white/65"
          }`}
        >
          {ev.vibe_tag}
        </span>
      </div>

      <p className="mt-1.5 text-sm text-white/80">{ev.summary}</p>

      {ev.photos.length > 0 && (
        <div className="no-scrollbar mt-2.5 flex gap-2 overflow-x-auto pb-0.5" onClick={(e) => e.stopPropagation()}>
          {ev.photos.map((p) => (
            <Link
              key={p.id}
              to={`/m/${p.id}`}
              className="relative size-16 shrink-0 overflow-hidden rounded-xl border border-white/15 bg-black/50"
            >
              {p.thumb_url && <img src={p.thumb_url} alt="" className="size-full object-cover" />}
              {p.kind === "video" && (
                <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1 text-[9px] font-bold">▶</span>
              )}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Wrapped() {
  const nav = useNavigate();
  const [data, setData] = useState<WrappedOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [idx, setIdx] = useState(0);
  const [sharing, setSharing] = useState(false);
  const touchStartX = useRef<number | null>(null);

  useEffect(() => {
    api
      .wrapped()
      .then(setData)
      .catch((e) => setError((e as Error).message));
  }, []);

  const peakEvent = useMemo(() => {
    if (!data) return null;
    const active = data.events.filter((e) => e.photo_count > 0);
    if (active.length === 0) return null;
    return [...active].sort((a, b) => b.photo_count - a.photo_count)[0];
  }, [data]);

  const slides = useMemo<SlideId[]>(() => {
    if (!data) return ["cover"];
    const list: SlideId[] = ["cover", "stats", "duo"];
    if (peakEvent) list.push("peak-event");
    if (data.events.length > 0) list.push("events");
    if (data.best_shot?.large_url || data.best_shot?.thumb_url) list.push("best-shot");
    list.push("summary");
    return list;
  }, [data, peakEvent]);

  const safeIdx = Math.min(idx, slides.length - 1);
  const currentSlide = slides[safeIdx];

  const prev = useCallback(() => setIdx((i) => Math.max(0, i - 1)), []);
  const next = useCallback(() => setIdx((i) => Math.min(slides.length - 1, i + 1)), [slides.length]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "ArrowRight" || e.key === " ") next();
      else if (e.key === "ArrowLeft") prev();
      else if (e.key === "Escape") nav(-1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev, nav]);

  function onStageTap(e: React.MouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement;
    if (target.closest("a, button, input")) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    if (relX < 0.3) prev();
    else next();
  }

  function onTouchStart(e: React.TouchEvent) {
    touchStartX.current = e.touches[0]?.clientX ?? null;
  }

  function onTouchEnd(e: React.TouchEvent) {
    if (touchStartX.current == null) return;
    const dx = (e.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
    touchStartX.current = null;
    if (dx > 55) prev();
    else if (dx < -55) next();
  }

  async function handleShare(downloadOnly = false) {
    if (!data) return;
    setSharing(true);
    try {
      await shareWrappedCard(data, downloadOnly);
    } finally {
      setSharing(false);
    }
  }

  if (error) {
    return (
      <div className="pt-safe mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-4 px-5 text-center">
        <ErrorNote error={error} />
        <Button onClick={() => nav(-1)}>Go back</Button>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner className="size-8" />
      </div>
    );
  }

  const duo = data.top_friends[0] ?? null;

  return (
    <div
      className={`fixed inset-0 z-40 flex flex-col bg-gradient-to-br ${SLIDE_BG[currentSlide]} text-white transition-colors duration-500`}
      onClick={onStageTap}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      {/* Top progress bars & close */}
      <header className="pt-safe mx-auto w-full max-w-md shrink-0 px-4 pb-2">
        <div className="flex gap-1.5">
          {slides.map((s, i) => (
            <button
              key={s}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIdx(i);
              }}
              aria-label={`Slide ${i + 1}`}
              className="h-1 flex-1 overflow-hidden rounded-full bg-white/20"
            >
              <div
                className="h-full rounded-full bg-white transition-all duration-300"
                style={{ width: i <= safeIdx ? "100%" : "0%" }}
              />
            </button>
          ))}
        </div>
        <div className="mt-3 flex items-center justify-between">
          <div className="flex min-w-0 items-center gap-2">
            {data.festival.logo_url && (
              <img
                src={data.festival.logo_url}
                alt=""
                className="size-7 shrink-0 rounded-lg object-cover ring-1 ring-white/20"
              />
            )}
            <div className="truncate text-sm font-extrabold">{data.festival.name}</div>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              nav(-1);
            }}
            className="flex size-10 shrink-0 items-center justify-center rounded-full bg-white/10 backdrop-blur-md active:scale-95"
            aria-label="Close Wrapped"
          >
            <IconX width={18} height={18} />
          </button>
        </div>
      </header>

      {/* Main slide body */}
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col overflow-hidden px-5 py-3">
        {currentSlide === "cover" && (
          <div className="flex flex-1 flex-col justify-center">
            <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-bold text-accent">
              <IconSparkle width={14} height={14} /> Festival Wrapped
            </span>
            <h1 className="text-festival mt-5 text-5xl font-black leading-[1.03] tracking-tight">{data.persona}</h1>
            <p className="mt-4 text-lg font-medium text-white/85">{data.persona_sub}</p>
          </div>
        )}

        {currentSlide === "stats" && (
          <div className="flex flex-1 flex-col justify-center">
            <h2 className="text-3xl font-black">Your weekend</h2>
            <div className="mt-6 grid grid-cols-2 gap-3">
              {(
                [
                  ["Memories", String(data.stats.total_memories)],
                  ["Photos of me", String(data.stats.photos_of_me)],
                  ["Uploaded", String(data.stats.uploads)],
                  ["Peak hour", data.stats.peak_hour ?? "—"],
                  ...(data.stats.favorites > 0 ? ([["Favorites", String(data.stats.favorites)]] as const) : []),
                  ...(data.stats.videos > 0 ? ([["Clips", String(data.stats.videos)]] as const) : []),
                ] as const
              ).map(([label, val]) => (
                <div
                  key={label}
                  className="rounded-3xl border border-white/10 bg-white/[0.07] p-5 backdrop-blur-md"
                >
                  <div className="text-4xl font-black tabular-nums">{val}</div>
                  <div className="mt-1.5 text-sm font-semibold text-white/75">{label}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {currentSlide === "duo" && (
          <div className="flex flex-1 flex-col justify-center overflow-hidden">
            <h2 className="text-festival text-4xl font-black leading-tight">Your Festival Duo!</h2>
            {duo ? (
              <>
                <div className="mt-3 flex items-center gap-2.5">
                  {duo.member && <span className="text-2xl font-black text-white">{duo.member.nickname}</span>}
                  <span className="rounded-full bg-accent/20 px-3 py-1 text-xs font-bold text-accent">
                    {duo.shared_count} {duo.shared_count === 1 ? "photo" : "photos"} together
                  </span>
                </div>
                {duo.sample_thumbs.length > 0 && (
                  <div
                    className={`mt-5 grid gap-2.5 ${duo.sample_thumbs.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {duo.sample_thumbs.slice(0, 4).map((thumb, i) => (
                      <Link
                        key={duo.sample_media_ids[i] ?? i}
                        to={`/m/${duo.sample_media_ids[i]}`}
                        className="aspect-square overflow-hidden rounded-2xl border border-white/15 bg-black/50"
                      >
                        <img src={thumb} alt="" className="size-full object-cover" />
                      </Link>
                    ))}
                  </div>
                )}
              </>
            ) : data.biggest_group_photo?.thumb_url ? (
              <div className="mt-5" onClick={(e) => e.stopPropagation()}>
                <Link
                  to={`/m/${data.biggest_group_photo.id}`}
                  className="relative block aspect-[4/5] w-full overflow-hidden rounded-3xl border border-white/15"
                >
                  <img
                    src={data.biggest_group_photo.large_url ?? data.biggest_group_photo.thumb_url}
                    alt=""
                    className="size-full object-cover"
                  />
                  <span className="absolute bottom-3 left-3 rounded-full bg-black/70 px-3.5 py-1.5 text-xs font-bold backdrop-blur-md">
                    {data.biggest_group_faces} people in one shot
                  </span>
                </Link>
              </div>
            ) : (
              <div className="mt-6 flex flex-col items-start gap-4" onClick={(e) => e.stopPropagation()}>
                <p className="text-base text-white/75">Run Find me to discover your festival duo.</p>
                <Link
                  to="/find"
                  className="bg-festival inline-flex h-11 items-center rounded-2xl px-5 text-sm font-bold text-white"
                >
                  Open Find me
                </Link>
              </div>
            )}
          </div>
        )}

        {currentSlide === "peak-event" && peakEvent && (
          <div className="flex flex-1 flex-col justify-center">
            <h2 className="text-4xl font-black leading-tight">{peakEvent.title}</h2>
            <div className="mt-1.5 text-sm text-white/65">
              {peakEvent.stage ? `${peakEvent.stage} · ` : ""}
              {fmtTimeRange(peakEvent.start_at, peakEvent.end_at, data.festival.timezone)}
            </div>

            <div className="mt-4 inline-flex w-fit rounded-full bg-accent/20 px-3.5 py-1 text-xs font-bold text-accent">
              {peakEvent.vibe_tag}
            </div>

            <p className="mt-3 text-base text-white/90">{peakEvent.summary}</p>

            {peakEvent.photos.length > 0 && (
              <div className="mt-5 grid grid-cols-2 gap-2.5" onClick={(e) => e.stopPropagation()}>
                {peakEvent.photos.slice(0, 4).map((p) => (
                  <Link
                    key={p.id}
                    to={`/m/${p.id}`}
                    className="relative aspect-[4/3] overflow-hidden rounded-2xl border border-white/15 bg-black/50"
                  >
                    {p.thumb_url && <img src={p.thumb_url} alt="" className="size-full object-cover" />}
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}

        {currentSlide === "events" && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <h2 className="shrink-0 text-2xl font-black">During the events</h2>
            <div
              className="no-scrollbar mt-3 flex flex-1 flex-col gap-2.5 overflow-y-auto pb-2"
              onClick={(e) => e.stopPropagation()}
            >
              {data.events.map((ev) => (
                <EventCard key={ev.id} ev={ev} tz={data.festival.timezone} />
              ))}
            </div>
          </div>
        )}

        {currentSlide === "best-shot" && data.best_shot && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <h2 className="shrink-0 text-3xl font-black">Your #1 shot</h2>
            <Link
              to={`/m/${data.best_shot.id}`}
              onClick={(e) => e.stopPropagation()}
              className="relative mt-4 flex flex-1 items-center justify-center overflow-hidden rounded-3xl border border-white/15 bg-black/50"
            >
              <img
                src={data.best_shot.large_url ?? data.best_shot.thumb_url ?? ""}
                alt="Your best shot"
                className="size-full object-cover"
              />
            </Link>
          </div>
        )}

        {currentSlide === "summary" && (
          <div className="flex flex-1 flex-col justify-center">
            <div className="rounded-3xl border border-white/15 bg-black/35 p-5 shadow-2xl backdrop-blur-xl">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-white/55">Wrapped</span>
                <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-bold text-accent">
                  {data.festival.code}
                </span>
              </div>
              <h2 className="mt-2 text-2xl font-black">{data.festival.name}</h2>

              <div className="mt-4 rounded-2xl bg-white/[0.06] p-3.5">
                <div className="text-festival text-2xl font-black">{data.persona}</div>
                <div className="mt-0.5 text-sm text-white/75">{data.persona_sub}</div>
              </div>

              <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-2xl bg-white/[0.06] py-3">
                  <div className="text-xl font-black">{data.stats.total_memories}</div>
                  <div className="text-xs text-white/60">Memories</div>
                </div>
                <div className="rounded-2xl bg-white/[0.06] py-3">
                  <div className="text-xl font-black">{data.stats.photos_of_me}</div>
                  <div className="text-xs text-white/60">Of me</div>
                </div>
                <div className="rounded-2xl bg-white/[0.06] py-3">
                  <div className="text-xl font-black">{data.stats.peak_hour ?? "—"}</div>
                  <div className="text-xs text-white/60">Peak</div>
                </div>
              </div>

              {duo && (
                <div className="mt-3 flex items-center justify-between rounded-2xl bg-white/[0.06] px-3.5 py-2.5 text-sm">
                  <span className="text-white/60">Festival Duo</span>
                  <span className="font-bold text-white">
                    {duo.member ? duo.member.nickname : `${duo.shared_count} photos`}
                  </span>
                </div>
              )}

              {peakEvent && (
                <div className="mt-2 flex items-center justify-between rounded-2xl bg-white/[0.06] px-3.5 py-2.5 text-sm">
                  <span className="text-white/60">Top moment</span>
                  <span className="truncate pl-3 font-bold text-accent">{peakEvent.title}</span>
                </div>
              )}
            </div>

            <div className="mt-4 flex gap-2" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                disabled={sharing}
                onClick={() => void handleShare(true)}
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-white/15 bg-white/10 active:scale-95 disabled:opacity-50"
                aria-label="Download Wrapped card"
              >
                <IconDownload width={18} height={18} />
              </button>
              <button
                type="button"
                disabled={sharing}
                onClick={() => void handleShare(false)}
                className="bg-festival flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl text-sm font-bold shadow-lg active:scale-[0.98] disabled:opacity-50"
              >
                <IconShare width={16} height={16} />
                {sharing ? "Preparing…" : "Share Wrapped"}
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Bottom Prev / Next bar */}
      <footer
        className="pb-safe mx-auto flex w-full max-w-md shrink-0 items-center justify-between gap-3 px-5 pt-2"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={prev}
          disabled={safeIdx === 0}
          className="h-10 rounded-full border border-white/15 bg-white/10 px-4 text-xs font-semibold backdrop-blur-md disabled:opacity-30"
        >
          ← Back
        </button>
        <span className="text-xs font-semibold tabular-nums text-white/55">
          {safeIdx + 1} / {slides.length}
        </span>
        {safeIdx < slides.length - 1 ? (
          <button
            type="button"
            onClick={next}
            className="bg-festival h-10 rounded-full px-5 text-xs font-bold text-white"
          >
            Next →
          </button>
        ) : (
          <button
            type="button"
            onClick={() => nav(-1)}
            className="h-10 rounded-full bg-white px-5 text-xs font-bold text-ink"
          >
            Done
          </button>
        )}
      </footer>
    </div>
  );
}
