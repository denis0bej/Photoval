import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { LayoutGroup, motion } from "motion/react";
import { api } from "../api/client";
import type { MediaOut, Phase } from "../api/types";
import { IconHeart, IconLock, IconPlay, IconVerified } from "../components/Icons";
import { triggerLikeSpark } from "../components/LikeSparkOverlay";
import Masonry, { type MasonryItem } from "../components/Masonry";
import { ShinyText } from "../components/ShinyText";
import WarpText from "../components/WarpText";
import { Empty, ErrorNote, Spinner } from "../components/Ui";
import { usePoll } from "../hooks/usePoll";
import { useSession } from "../hooks/useSession";
import { setGalleryOrder } from "./galleryOrder";

const TABS: { key: Phase | "all"; label: string }[] = [
  { key: "all", label: "All" },
  { key: "pre", label: "Before" },
  { key: "during", label: "During" },
  { key: "post", label: "After" },
];

interface GalleryMasonryItem extends MasonryItem {
  id: string;
  media: MediaOut;
}

function useIsDesktop(): boolean {
  const [desktop, setDesktop] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 640px)").matches : false,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 640px)");
    const onChange = (e: MediaQueryListEvent) => setDesktop(e.matches);
    setDesktop(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return desktop;
}

function sortByLikes(list: MediaOut[]): MediaOut[] {
  return [...list].sort((a, b) => {
    const diff = (b.like_count ?? 0) - (a.like_count ?? 0);
    if (diff !== 0) return diff;
    const ta = a.taken_at ? Date.parse(a.taken_at) : 0;
    const tb = b.taken_at ? Date.parse(b.taken_at) : 0;
    if (tb !== ta) return tb - ta;
    return a.id.localeCompare(b.id);
  });
}

export default function Gallery() {
  const nav = useNavigate();
  const { session } = useSession();
  const isDesktop = useIsDesktop();
  const [tab, setTab] = useState<Phase | "all">("all");
  const [items, setItems] = useState<MediaOut[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const favBusyRef = useRef<Set<string>>(new Set());
  const sentinel = useRef<HTMLDivElement>(null);

  const load = useCallback(
    async (reset: boolean) => {
      setLoading(true);
      try {
        const page = await api.media({ phase: tab === "all" ? undefined : tab, cursor: reset ? null : cursor });
        setItems((prev) => (reset ? page.items : [...prev, ...page.items]));
        setCursor(page.next_cursor);
        setError(null);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [tab, cursor],
  );

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void load(true), [tab]);
  useEffect(() => setGalleryOrder(items.filter((m) => m.status === "ready").map((m) => m.id)), [items]);

  // refresh while my uploads are still processing
  const processing = items.some((m) => m.status !== "ready" && m.status !== "failed");
  usePoll(() => load(true), 3000, processing);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => {
      if (e[0].isIntersecting && cursor && !loading) load(false);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [cursor, loading, load]);

  const toggleFavorite = useCallback(async (e: MouseEvent<HTMLButtonElement>, m: MediaOut) => {
    e.preventDefault();
    e.stopPropagation();
    if (favBusyRef.current.has(m.id)) return;
    const next = !m.is_favorited;
    if (next) triggerLikeSpark(e);
    favBusyRef.current.add(m.id);
    setItems((prev) =>
      sortByLikes(
        prev.map((item) =>
          item.id === m.id
            ? { ...item, is_favorited: next, like_count: Math.max(0, (item.like_count ?? 0) + (next ? 1 : -1)) }
            : item,
        ),
      ),
    );
    navigator.vibrate?.(20);
    try {
      if (next) await api.favorite(m.id);
      else await api.unfavorite(m.id);
    } catch {
      setItems((prev) =>
        sortByLikes(
          prev.map((item) =>
            item.id === m.id
              ? { ...item, is_favorited: !next, like_count: Math.max(0, (item.like_count ?? 0) + (next ? -1 : 1)) }
              : item,
          ),
        ),
      );
    } finally {
      favBusyRef.current.delete(m.id);
    }
  }, []);

  const masonryItems = useMemo<GalleryMasonryItem[]>(
    () =>
      items.map((m) => ({
        id: m.id,
        img: m.thumb_url ?? m.large_url ?? undefined,
        width: m.w ?? undefined,
        height: m.h ?? undefined,
        title: m.uploader.nickname,
        description: m.taken_at
          ? new Date(m.taken_at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })
          : undefined,
        hasLeftBadge: Boolean(m.uploader.is_official),
        media: m,
      })),
    [items],
  );

  return (
    <div>
      <div className="sticky top-0 z-30 mx-auto max-w-lg">
        <header className="pt-safe rounded-b-[32px] border-b border-white/[0.08] bg-ink/45 px-4 pb-3 shadow-[0_12px_32px_-16px_rgba(0,0,0,0.65)] backdrop-blur-xl">
          {session?.festival.name && (
            <WarpText
              text={session.festival.name}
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
              style={{ height: "72px", minHeight: "72px" }}
              fontFamily="inherit"
              letterSpacing="-0.06em"
              lineHeight={0.9}
            />
          )}
          <LayoutGroup id="gallery-phase-tabs">
            <div role="tablist" aria-label="Festival phases" className="mt-3 flex w-full items-center gap-2">
              {TABS.map((t) => {
                const active = tab === t.key;
                return (
                  <motion.button
                    key={t.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    layout
                    transition={{ type: "spring", stiffness: 420, damping: 28, mass: 0.7 }}
                    onClick={() => setTab(t.key)}
                    style={{ flexGrow: active ? 1.8 : 1 }}
                    className={`relative flex basis-0 items-center justify-center rounded-full px-3 text-sm font-semibold whitespace-nowrap transition-colors ${
                      active
                        ? "h-11 bg-festival text-white shadow-[0_6px_22px_-6px_rgba(138,43,226,0.55),0_4px_14px_-6px_rgba(255,165,0,0.35)]"
                        : "h-9 bg-ink-3 text-muted hover:text-white"
                    }`}
                  >
                    <motion.span
                      layout="position"
                      animate={{ scale: active ? 1.06 : 1 }}
                      transition={{ type: "spring", stiffness: 420, damping: 26 }}
                    >
                      {t.label}
                    </motion.span>
                  </motion.button>
                );
              })}
            </div>
          </LayoutGroup>
        </header>
      </div>

      <div className="mx-auto max-w-5xl px-2 pt-2 sm:px-4 sm:pt-4">
        <ErrorNote error={error} />
        {items.length === 0 && !loading ? (
          <Empty title="No photos here yet">Tap the + button to add your first ones.</Empty>
        ) : (
          <Masonry
            items={masonryItems}
            columns={isDesktop ? "auto" : 2}
            columnWidth={240}
            gap={isDesktop ? 12 : 8}
            radius={12}
            animateFrom="bottom"
            hoverEffect="zoom"
            captions={isDesktop ? "hover" : "none"}
            lightbox={false}
            draggable={isDesktop}
            stagger={0.05}
            duration={0.6}
            bounce={0.15}
            blurToFocus
            focusOnHover={false}
            parallax={0}
            revealOnScroll
            onItemClick={(item) => nav(`/m/${item.media.id}`)}
            onReorder={(reordered) =>
              setGalleryOrder(reordered.filter((i) => i.media.status === "ready").map((i) => i.media.id))
            }
            renderPlaceholder={(item) => (
              <div className="flex size-full min-h-32 flex-col items-center justify-center gap-2 bg-ink-3 text-xs text-muted">
                <Spinner /> {item.media.status === "failed" ? "Failed" : "Processing…"}
              </div>
            )}
            renderTitle={(item) =>
              item.media.uploader.is_official ? (
                <ShinyText text={item.media.uploader.nickname} />
              ) : (
                item.media.uploader.nickname
              )
            }
            renderOverlay={(item) => {
              const m = item.media;
              const favorited = Boolean(m.is_favorited);
              const likeCount = m.like_count ?? 0;
              return (
                <>
                  {m.kind === "video" && (
                    <span className="pointer-events-none absolute right-2 top-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[10px]">
                      <IconPlay width={10} height={10} /> {m.duration ? `${Math.round(m.duration)}s` : ""}
                    </span>
                  )}
                  {m.is_private && (
                    <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-black/60 p-1">
                      <IconLock width={12} height={12} />
                    </span>
                  )}
                  {m.uploader.is_official && (
                    <span
                      title="Official photographer"
                      aria-label="Official photographer"
                      className="pointer-events-none absolute bottom-2 left-2 z-10 flex size-7 items-center justify-center rounded-full bg-black/55 shadow-md backdrop-blur-md"
                    >
                      <IconVerified width={18} height={18} />
                    </span>
                  )}
                  {m.status === "ready" && (
                    <button
                      type="button"
                      data-masonry-no-drag=""
                      onClick={(e) => void toggleFavorite(e, m)}
                      aria-label={favorited ? "Unlike photo" : "Like photo"}
                      className={`absolute bottom-2 right-2 z-10 flex h-8 items-center justify-center rounded-full backdrop-blur-md transition active:scale-90 ${
                        likeCount > 0 ? "gap-1 px-2.5" : "w-8"
                      } ${
                        favorited ? "bg-rose-500/90 text-white shadow-md" : "bg-black/45 text-white/85"
                      }`}
                    >
                      <IconHeart width={15} height={15} filled={favorited} />
                      {likeCount > 0 && <span className="text-xs font-bold tabular-nums">{likeCount}</span>}
                    </button>
                  )}
                </>
              );
            }}
          />
        )}
        <div ref={sentinel} className="flex h-16 items-center justify-center">
          {loading && <Spinner />}
        </div>
      </div>
    </div>
  );
}
