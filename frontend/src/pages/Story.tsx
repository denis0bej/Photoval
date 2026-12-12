import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { RenderKind, RenderOut } from "../api/types";
import { IconDownload, IconPlay, IconShare, IconSparkle, IconX } from "../components/Icons";
import { Empty, ErrorNote, Spinner } from "../components/Ui";
import { usePoll } from "../hooks/usePoll";

const PRESETS: { kind: Exclude<RenderKind, "recap">; title: string; sub: string }[] = [
  { kind: "story", title: "My Story", sub: "~50s · to the beat" },
  { kind: "hype", title: "Hype edit", sub: "~15s · fast cuts" },
  { kind: "collage", title: "Collage", sub: "3×3 · best shots" },
];

const LABEL: Record<RenderKind, string> = {
  story: "My Story",
  hype: "Hype edit",
  collage: "Collage",
  recap: "Festival recap",
};

type FilterKind = "all" | RenderKind;

async function shareRender(r: RenderOut) {
  if (!r.url) return;
  const isImage = r.kind === "collage";
  const name = `photoval-${r.kind}.${isImage ? "png" : "mp4"}`;
  try {
    const blob = await (await fetch(r.url)).blob();
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: "My festival on Photoval" });
      return;
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
  }
  const a = document.createElement("a");
  a.href = r.url;
  a.download = name;
  a.click();
}

function ActiveRenderCard({ r }: { r: RenderOut }) {
  return (
    <div className="rounded-2xl border border-line bg-ink-2 p-4">
      <div className="flex items-center gap-3">
        <Spinner className="size-6 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{LABEL[r.kind]}</div>
          <div className="text-xs text-muted">
            {r.status === "pending"
              ? "Queued…"
              : r.kind === "collage"
                ? "Picking your best 9 shots…"
                : "Picking your best shots & cutting to the beat…"}
          </div>
        </div>
        <span className="text-xs font-bold tabular-nums text-accent">
          {Math.round(Math.max(0.04, r.progress) * 100)}%
        </span>
      </div>
      <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-ink-3">
        <div className="bg-festival h-full transition-all" style={{ width: `${Math.max(4, r.progress * 100)}%` }} />
      </div>
    </div>
  );
}

function CreationTile({ r, onOpen }: { r: RenderOut; onOpen: () => void }) {
  const isImage = r.kind === "collage";
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-ink-2">
      <button
        type="button"
        onClick={onOpen}
        className="relative block aspect-[9/16] w-full overflow-hidden bg-black text-left"
      >
        {r.url &&
          (isImage ? (
            <img src={r.url} alt={LABEL[r.kind]} loading="lazy" className="size-full object-cover" />
          ) : (
            <video src={r.url} muted playsInline preload="metadata" className="size-full object-cover" />
          ))}
        <span className="absolute left-2 top-2 rounded-full bg-black/65 px-2.5 py-0.5 text-[11px] font-semibold backdrop-blur-md">
          {LABEL[r.kind]}
        </span>
        {!isImage && (
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="flex size-11 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-md">
              <IconPlay width={18} height={18} />
            </span>
          </span>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-2.5 pb-2 pt-6">
          <div className="text-[11px] text-white/80">
            {new Date(r.created_at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
          </div>
        </div>
      </button>
      <div className="flex items-center gap-1.5 p-2">
        {r.url && (
          <>
            <a
              href={r.url}
              download={`photoval-${r.kind}.${isImage ? "png" : "mp4"}`}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-ink-3 active:scale-95"
              aria-label="Download"
            >
              <IconDownload width={16} height={16} />
            </a>
            <button
              type="button"
              onClick={() => void shareRender(r)}
              className="bg-festival flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl text-xs font-bold active:scale-95"
            >
              <IconShare width={14} height={14} /> Share
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function PreviewModal({ r, onClose }: { r: RenderOut | null; onClose: () => void }) {
  if (!r || !r.url) return null;
  const isImage = r.kind === "collage";
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      <header className="pt-safe flex items-center justify-between px-4 pb-3">
        <div>
          <div className="text-base font-bold">{LABEL[r.kind]}</div>
          <div className="text-xs text-white/60">
            {new Date(r.created_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex size-11 items-center justify-center rounded-full bg-white/10"
          aria-label="Close preview"
        >
          <IconX />
        </button>
      </header>
      <div className="flex flex-1 items-center justify-center overflow-hidden px-3">
        {isImage ? (
          <img src={r.url} alt={LABEL[r.kind]} className="max-h-[76dvh] max-w-full rounded-2xl object-contain" />
        ) : (
          <video
            src={r.url}
            controls
            playsInline
            autoPlay
            className="max-h-[76dvh] max-w-full rounded-2xl bg-black"
          />
        )}
      </div>
      <footer className="pb-safe flex gap-2 px-4 pt-3">
        <a
          href={r.url}
          download={`photoval-${r.kind}.${isImage ? "png" : "mp4"}`}
          className="flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl border border-line bg-ink-3 text-sm font-semibold"
        >
          <IconDownload width={18} height={18} /> Download
        </a>
        <button
          type="button"
          onClick={() => void shareRender(r)}
          className="bg-festival flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl text-sm font-bold"
        >
          <IconShare width={18} height={18} /> Share
        </button>
      </footer>
    </div>
  );
}

export default function Story() {
  const [renders, setRenders] = useState<RenderOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterKind>("all");
  const [preview, setPreview] = useState<RenderOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api
      .myRenders()
      .then(setRenders)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(refresh, [refresh]);
  usePoll(refresh, 2000, renders.some((r) => r.status === "pending" || r.status === "running"));

  async function generate(kind: Exclude<RenderKind, "recap">) {
    setError(null);
    setStarting(kind);
    try {
      await api.createRender(kind);
      setFilter("all");
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(null);
    }
  }

  const filterTabs: { key: FilterKind; label: string }[] = [
    { key: "all", label: "All" },
    { key: "story", label: "Story" },
    { key: "hype", label: "Hype edit" },
    { key: "collage", label: "Collage" },
  ];

  // Show only the user's own creations (Story, Hype edit, Collage) in this section.
  const myRenders = renders.filter((r) => r.kind !== "recap");
  const filtered = filter === "all" ? myRenders : myRenders.filter((r) => r.kind === filter);
  const activeRenders = filtered.filter((r) => r.status === "pending" || r.status === "running");
  const doneRenders = filtered.filter((r) => r.status === "done" && r.url);
  const failedRenders = filtered.filter((r) => r.status === "failed");

  return (
    <div className="mx-auto max-w-lg pb-6">
      <header className="pt-safe px-4 pb-3">
        <div className="text-xs uppercase tracking-wider text-muted">AI edits</div>
        <h1 className="text-2xl font-black">My story</h1>
        <p className="mt-1 text-sm text-muted">Built from your uploads and photos you added from Find me.</p>
      </header>

      <div className="px-4">
        <div className="grid grid-cols-3 gap-2.5">
          {PRESETS.map((p) => {
            const isRunning = myRenders.some(
              (r) => r.kind === p.kind && (r.status === "pending" || r.status === "running"),
            );
            return (
              <button
                key={p.kind}
                onClick={() => generate(p.kind)}
                disabled={!!starting || isRunning}
                className="flex aspect-square flex-col items-center justify-center gap-2 rounded-2xl border border-line bg-ink-2 p-2.5 text-center transition active:scale-[0.97] active:bg-ink-3 disabled:opacity-60"
              >
                <span className="bg-festival flex size-10 shrink-0 items-center justify-center rounded-xl">
                  {starting === p.kind || isRunning ? <Spinner className="size-4" /> : <IconSparkle width={20} height={20} />}
                </span>
                <div>
                  <span className="block text-xs font-bold leading-tight">{p.title}</span>
                  <span className="mt-0.5 block text-[10px] leading-tight text-muted">
                    {isRunning ? "Generating…" : p.sub}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
        <div className="mt-2">
          <ErrorNote error={error} />
        </div>
      </div>

      {/* Dedicated creations gallery section */}
      <section className="mt-6 px-4">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-extrabold">Your creations</h2>
          {myRenders.length > 0 && <span className="text-xs text-muted">{doneRenders.length} ready</span>}
        </div>

        <div className="no-scrollbar mt-3 flex gap-2 overflow-x-auto">
          {filterTabs.map((t) => {
            const count =
              t.key === "all"
                ? myRenders.filter((r) => r.status === "done").length
                : myRenders.filter((r) => r.kind === t.key && r.status === "done").length;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setFilter(t.key)}
                className={`h-8 shrink-0 rounded-full px-3.5 text-xs font-semibold transition ${
                  filter === t.key ? "bg-white text-ink" : "bg-ink-3 text-muted"
                }`}
              >
                {t.label}
                {count > 0 ? ` (${count})` : ""}
              </button>
            );
          })}
        </div>

        {activeRenders.length > 0 && (
          <div className="mt-4 flex flex-col gap-3">
            {activeRenders.map((r) => (
              <ActiveRenderCard key={r.id} r={r} />
            ))}
          </div>
        )}

        {loading ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : doneRenders.length === 0 && activeRenders.length === 0 ? (
          <Empty title={filter === "all" ? "No creations yet" : `No ${LABEL[filter]} yet`}>
            Tap one of the styles above to generate your first AI edit or collage.
          </Empty>
        ) : (
          doneRenders.length > 0 && (
            <div className="mt-4 grid grid-cols-2 gap-3">
              {doneRenders.map((r) => (
                <CreationTile key={r.id} r={r} onOpen={() => setPreview(r)} />
              ))}
            </div>
          )
        )}

        {failedRenders.length > 0 && (
          <div className="mt-4 flex flex-col gap-2">
            {failedRenders.slice(0, 3).map((r) => (
              <div
                key={r.id}
                className="rounded-2xl border border-red-500/25 bg-red-500/10 px-4 py-3 text-xs text-red-200"
              >
                <span className="font-semibold">{LABEL[r.kind]} failed:</span> {r.error ?? "Something went wrong"}
              </div>
            ))}
          </div>
        )}
      </section>

      <PreviewModal r={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
