import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { MediaOut } from "../api/types";
import { MediaGrid } from "../components/MediaGrid";
import { Button, Empty, Spinner } from "../components/Ui";
import { useSession } from "../hooks/useSession";

export default function Me() {
  const { session, setSession } = useSession();
  const nav = useNavigate();
  const [tab, setTab] = useState<"of-me" | "uploads">("of-me");
  const [items, setItems] = useState<MediaOut[] | null>(null);

  useEffect(() => {
    setItems(null);
    const p = tab === "of-me" ? api.myPhotos() : api.media({ mine: true }).then((r) => r.items);
    p.then(setItems).catch(() => setItems([]));
  }, [tab]);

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
        <div className="mt-4 flex gap-2">
          {(
            [
              ["of-me", "Photos of me"],
              ["uploads", "My uploads"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`h-9 rounded-full px-4 text-sm font-semibold ${tab === k ? "bg-white text-ink" : "bg-ink-3 text-muted"}`}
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
          <Empty title={tab === "of-me" ? "No photos of you yet" : "No uploads yet"}>
            {tab === "of-me" ? "Use Find me, or tap “I'm in this” on any photo." : "Tap + to upload."}
          </Empty>
        ) : (
          <MediaGrid items={items} />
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
