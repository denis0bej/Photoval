import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { MediaOut, Phase } from "../api/types";
import { MediaGrid } from "../components/MediaGrid";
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
    <div>
      <header className="pt-safe sticky top-0 z-30 bg-ink/90 px-4 pb-3 backdrop-blur-lg">
        <div className="text-xs uppercase tracking-wider text-muted">Gallery</div>
        <h1 className="truncate text-2xl font-black">{session?.festival.name}</h1>
        <div className="no-scrollbar mt-3 flex gap-2 overflow-x-auto">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`h-9 shrink-0 rounded-full px-4 text-sm font-semibold ${
                tab === t.key ? "bg-white text-ink" : "bg-ink-3 text-muted"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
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
