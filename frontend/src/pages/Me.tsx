import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { MediaOut } from "../api/types";
import { MediaGrid } from "../components/MediaGrid";
import { Button, Empty, Spinner } from "../components/Ui";
import { useSession } from "../hooks/useSession";

type MeTab = "of-me" | "tagged" | "favorites" | "uploads";

export default function Me() {
  const { session, setSession } = useSession();
  const nav = useNavigate();
  const [tab, setTab] = useState<MeTab>("of-me");
  const [items, setItems] = useState<MediaOut[] | null>(null);

  useEffect(() => {
    setItems(null);
    const p =
      tab === "of-me"
        ? api.myPhotos()
        : tab === "tagged"
          ? api.myTagged()
          : tab === "favorites"
            ? api.myFavorites()
            : api.media({ mine: true }).then((r) => r.items);
    p.then(setItems).catch(() => setItems([]));
  }, [tab]);

  function handleFavoriteChange(id: string, favorited: boolean) {
    if (tab === "favorites" && !favorited) {
      setItems((prev) => (prev ? prev.filter((m) => m.id !== id) : prev));
    } else {
      setItems((prev) => (prev ? prev.map((m) => (m.id === id ? { ...m, is_favorited: favorited } : m)) : prev));
    }
  }

  function leave() {
    if (!confirm("Leave this festival on this device? Your uploads stay in the gallery.")) return;
    setSession(null);
    nav("/", { replace: true });
  }

  return (
    <div className="mx-auto max-w-lg">
      <header className="pt-safe px-4 pb-3">
        <div className="flex items-center gap-3">
          <span className="bg-festival flex size-14 items-center justify-center rounded-full text-2xl font-black">
            {session?.member.nickname.slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-black">{session?.member.nickname}</h1>
            <div className="truncate text-sm text-muted">
              {session?.festival.name} · code {session?.festival.code}
            </div>
          </div>
        </div>
        <div className="no-scrollbar mt-4 flex gap-2 overflow-x-auto">
          {(
            [
              ["of-me", "Photos of me"],
              ["tagged", "Tagged in"],
              ["favorites", "Favorites"],
              ["uploads", "My uploads"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`h-9 shrink-0 rounded-full px-4 text-sm font-semibold ${tab === k ? "bg-white text-ink" : "bg-ink-3 text-muted"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </header>
      <div className="px-2">
        {items === null ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : items.length === 0 ? (
          <Empty
            title={
              tab === "of-me"
                ? "No photos of you yet"
                : tab === "tagged"
                  ? "No tagged photos yet"
                  : tab === "favorites"
                    ? "No favorites yet"
                    : "No uploads yet"
            }
          >
            {tab === "of-me"
              ? "Use Find me, or tap “I'm in this” on any photo."
              : tab === "tagged"
                ? "Photos where friends tag your face will show up here."
                : tab === "favorites"
                  ? "Tap the heart on any photo or clip in the gallery to save it here."
                  : "Tap + to upload."}
          </Empty>
        ) : (
          <MediaGrid items={items} onFavoriteChange={handleFavoriteChange} />
        )}
      </div>
      <div className="px-4 py-8">
        <Button variant="ghost" className="w-full" onClick={leave}>
          Leave festival on this device
        </Button>
      </div>
    </div>
  );
}
