import { useCallback, useEffect, useRef, useState } from "react";
import { LayoutGroup, motion } from "motion/react";
import { api } from "../api/client";
import type { MediaOut, Phase } from "../api/types";
import { MediaGrid } from "../components/MediaGrid";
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

export default function Gallery() {
  const { session } = useSession();
  const [tab, setTab] = useState<Phase | "all">("all");
  const [items, setItems] = useState<MediaOut[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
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

  return (
    <div className="mx-auto max-w-lg">
      <header className="pt-safe sticky top-0 z-30 rounded-b-[32px] border-b border-white/[0.08] bg-ink/45 px-4 pb-3 shadow-[0_12px_32px_-16px_rgba(0,0,0,0.65)] backdrop-blur-xl">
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
                  <motion.span layout="position" animate={{ scale: active ? 1.06 : 1 }} transition={{ type: "spring", stiffness: 420, damping: 26 }}>
                    {t.label}
                  </motion.span>
                </motion.button>
              );
            })}
          </div>
        </LayoutGroup>
      </header>
      <div className="px-2 pt-1">
        <ErrorNote error={error} />
        {items.length === 0 && !loading ? (
          <Empty title="No photos here yet">Tap the + button to add your first ones.</Empty>
        ) : (
          <MediaGrid items={items} />
        )}
        <div ref={sentinel} className="flex h-16 items-center justify-center">
          {loading && <Spinner />}
        </div>
      </div>
    </div>
  );
}
