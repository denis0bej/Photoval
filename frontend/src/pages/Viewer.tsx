import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import type { MediaDetail } from "../api/types";
import { IconBack, IconDownload, IconHeart, IconLock, IconTrash, IconVerified } from "../components/Icons";
import { triggerLikeSpark } from "../components/LikeSparkOverlay";
import { ShinyText } from "../components/ShinyText";
import { Button, ErrorNote, Spinner } from "../components/Ui";
import { galleryOrder } from "./galleryOrder";

const PHASE_LABEL = { pre: "Before", during: "During", post: "After" } as const;

export default function Viewer() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const [m, setM] = useState<MediaDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const touch = useRef<number | null>(null);

  useEffect(() => {
    setM(null);
    setSaved(false);
    api.mediaDetail(id).then(setM).catch((e) => setError(e.message));
  }, [id]);

  const idx = galleryOrder.indexOf(id);
  const hasPrev = idx > 0;
  const hasNext = idx >= 0 && idx < galleryOrder.length - 1;
  const go = useCallback(
    (delta: number) => {
      const next = galleryOrder[idx + delta];
      if (idx >= 0 && next) nav(`/m/${next}`, { replace: true });
    },
    [idx, nav],
  );

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "Escape") nav(-1);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [go, nav]);

  async function togglePrivate() {
    if (!m) return;
    const updated = await api.setPrivate(m.id, !m.is_private);
    setM({ ...m, is_private: updated.is_private });
  }

  async function remove() {
    if (!m || !confirm("Delete this for everyone?")) return;
    await api.deleteMedia(m.id);
    nav(-1);
  }

  async function addToMine() {
    if (!m) return;
    await api.addAppearances([m.id]);
    setSaved(true);
  }

  async function toggleFavorite(e: MouseEvent<HTMLButtonElement>) {
    if (!m) return;
    const next = !m.is_favorited;
    if (next) triggerLikeSpark(e);
    setM({
      ...m,
      is_favorited: next,
      like_count: Math.max(0, (m.like_count ?? 0) + (next ? 1 : -1)),
    });
    navigator.vibrate?.(20);
    try {
      if (next) await api.favorite(m.id);
      else await api.unfavorite(m.id);
    } catch {
      setM((prev) =>
        prev
          ? {
              ...prev,
              is_favorited: !next,
              like_count: Math.max(0, (prev.like_count ?? 0) + (next ? -1 : 1)),
            }
          : prev,
      );
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black"
      onTouchStart={(e) => (touch.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touch.current === null) return;
        const dx = e.changedTouches[0].clientX - touch.current;
        if (Math.abs(dx) > 70) go(dx < 0 ? 1 : -1);
        touch.current = null;
      }}
    >
      <header className="pt-safe absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-black/80 to-transparent px-2 pb-6">
        <div className="mx-auto flex w-full max-w-lg items-center gap-2">
          <button onClick={() => nav(-1)} className="flex size-11 items-center justify-center" aria-label="Back">
            <IconBack />
          </button>
          {m && (
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 truncate text-sm font-semibold">
                {m.uploader.is_official ? (
                  <ShinyText text={m.uploader.nickname} className="truncate" />
                ) : (
                  <span className="truncate">{m.uploader.nickname}</span>
                )}
                {m.uploader.is_official && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sky-500/20 px-2 py-0.5 text-[10px] font-bold ring-1 ring-sky-400/30">
                    <IconVerified width={13} height={13} />
                    <ShinyText text="Official" />
                  </span>
                )}
              </div>
              <div className="text-xs text-white/60">
                {m.phase ? PHASE_LABEL[m.phase] : ""}
                {m.taken_at ? ` · ${new Date(m.taken_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : ""}
              </div>
            </div>
          )}
        </div>
      </header>

      <div className="relative flex flex-1 items-center justify-center overflow-hidden">
        {hasPrev && (
          <button
            type="button"
            onClick={() => go(-1)}
            aria-label="Previous photo"
            className="absolute left-4 z-10 hidden size-11 items-center justify-center rounded-full border border-white/15 bg-black/55 text-white backdrop-blur-md transition hover:bg-black/80 active:scale-95 sm:flex"
          >
            <IconBack />
          </button>
        )}
        {hasNext && (
          <button
            type="button"
            onClick={() => go(1)}
            aria-label="Next photo"
            className="absolute right-4 z-10 hidden size-11 items-center justify-center rounded-full border border-white/15 bg-black/55 text-white backdrop-blur-md transition hover:bg-black/80 active:scale-95 sm:flex"
          >
            <span className="inline-flex rotate-180">
              <IconBack />
            </span>
          </button>
        )}
        {error && <ErrorNote error={error} />}
        {!m && !error && <Spinner />}
        {m && (
          <div className="relative inline-block">
            {m.kind === "video" && m.video_url ? (
              <video
                src={m.video_url}
                poster={m.large_url ?? undefined}
                controls
                playsInline
                autoPlay
                className="block max-h-[78dvh] max-w-[100vw] sm:max-w-[min(88vw,860px)] sm:rounded-2xl"
              />
            ) : (
              <img
                src={m.large_url ?? ""}
                alt=""
                className="block max-h-[78dvh] max-w-[100vw] sm:max-w-[min(88vw,860px)] sm:rounded-2xl"
              />
            )}
            {m.uploader.is_official && (
              <span
                title="Official photographer"
                aria-label="Official photographer"
                className="pointer-events-none absolute bottom-2 left-2 z-10 flex size-8 items-center justify-center rounded-full bg-black/60 shadow-md backdrop-blur-md"
              >
                <IconVerified width={20} height={20} />
              </span>
            )}
          </div>
        )}
      </div>

      {m && (
        <footer className="pb-safe bg-gradient-to-t from-black via-black/90 to-transparent px-4 pt-6">
          <div className="mx-auto flex w-full max-w-lg gap-2">
            <Button variant="ghost" className="flex-1" onClick={addToMine} disabled={saved}>
              {saved ? "Added ✓" : "I'm in this"}
            </Button>
            <button
              onClick={toggleFavorite}
              className={`flex h-12 items-center justify-center rounded-2xl border transition active:scale-95 ${
                (m.like_count ?? 0) > 0 ? "gap-1.5 px-3.5" : "w-12"
              } ${
                m.is_favorited
                  ? "border-rose-500/40 bg-rose-500/20 text-rose-400"
                  : "border-line bg-ink-3 text-white"
              }`}
              aria-label={m.is_favorited ? "Unlike photo" : "Like photo"}
            >
              <IconHeart filled={m.is_favorited} />
              {(m.like_count ?? 0) > 0 && (
                <span className="text-sm font-bold tabular-nums">{m.like_count}</span>
              )}
            </button>
            <a href={`/api/media/${m.id}/original`} download className="flex size-12 items-center justify-center rounded-2xl border border-line bg-ink-3" aria-label="Download">
              <IconDownload />
            </a>
            {m.is_mine && (
              <>
                <button onClick={togglePrivate} className={`flex size-12 items-center justify-center rounded-2xl border border-line ${m.is_private ? "bg-accent/25 text-accent" : "bg-ink-3"}`} aria-label="Toggle private">
                  <IconLock />
                </button>
                <button onClick={remove} className="flex size-12 items-center justify-center rounded-2xl border border-red-500/30 bg-red-500/10 text-red-300" aria-label="Delete">
                  <IconTrash />
                </button>
              </>
            )}
          </div>
        </footer>
      )}
    </div>
  );
}
