import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { RenderKind, RenderOut } from "../api/types";
import { IconDownload, IconShare, IconSparkle } from "../components/Icons";
import { ErrorNote, Spinner } from "../components/Ui";
import { usePoll } from "../hooks/usePoll";

const PRESETS: { kind: Exclude<RenderKind, "recap">; title: string; sub: string }[] = [
  { kind: "story", title: "My Story", sub: "~50s · before → during → after, cut to the beat" },
  { kind: "hype", title: "Hype edit", sub: "~15s · festival only, a cut on every beat" },
  { kind: "collage", title: "Collage", sub: "3×3 best moments · perfect for stories" },
];

const LABEL: Record<RenderKind, string> = { story: "My Story", hype: "Hype edit", collage: "Collage", recap: "Festival recap" };

async function share(r: RenderOut) {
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

function RenderCard({ r }: { r: RenderOut }) {
  const active = r.status === "pending" || r.status === "running";
  return (
    <div className="overflow-hidden rounded-3xl border border-line bg-ink-2">
      {r.status === "done" && r.url ? (
        r.kind === "collage" ? (
          <img src={r.url} alt="" className="w-full" />
        ) : (
          <video src={r.url} controls playsInline preload="metadata" className="aspect-[9/16] w-full bg-black" />
        )
      ) : (
        <div className="flex aspect-[9/16] max-h-80 w-full flex-col items-center justify-center gap-3 bg-ink-3 px-8 text-center">
          {active ? (
            <>
              <Spinner className="size-8" />
              <div className="font-semibold">{r.status === "pending" ? "Queued…" : "Picking your best shots & cutting to the beat…"}</div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-ink">
                <div className="bg-festival h-full transition-all" style={{ width: `${Math.max(4, r.progress * 100)}%` }} />
              </div>
            </>
          ) : (
            <div className="text-sm text-red-200">{r.error ?? "Something went wrong"}</div>
          )}
        </div>
      )}
      <div className="flex items-center gap-2 p-3">
        <div className="flex-1">
          <div className="font-semibold">{LABEL[r.kind]}</div>
          <div className="text-xs text-muted">{new Date(r.created_at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}</div>
        </div>
        {r.status === "done" && r.url && (
          <>
            <a href={r.url} download className="flex size-11 items-center justify-center rounded-xl bg-ink-3" aria-label="Download">
              <IconDownload width={20} height={20} />
            </a>
            <button onClick={() => share(r)} className="bg-festival flex h-11 items-center gap-2 rounded-xl px-4 font-semibold">
              <IconShare width={18} height={18} /> Share
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export default function Story() {
  const [renders, setRenders] = useState<RenderOut[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.myRenders().then(setRenders).catch((e) => setError(e.message));
  }, []);
  useEffect(refresh, [refresh]);
  usePoll(refresh, 2000, renders.some((r) => r.status === "pending" || r.status === "running"));

  async function generate(kind: Exclude<RenderKind, "recap">) {
    setError(null);
    setStarting(kind);
    try {
      await api.createRender(kind);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(null);
    }
  }

  return (
    <div className="mx-auto max-w-lg">
      <header className="pt-safe px-4 pb-3">
        <div className="text-xs uppercase tracking-wider text-muted">AI edits</div>
        <h1 className="text-2xl font-black">My story</h1>
        <p className="mt-1 text-sm text-muted">Built from your uploads and photos you added from Find me.</p>
      </header>
      <div className="flex flex-col gap-2 px-4">
        {PRESETS.map((p) => (
          <button
            key={p.kind}
            onClick={() => generate(p.kind)}
            disabled={!!starting}
            className="flex items-center gap-4 rounded-2xl border border-line bg-ink-2 p-4 text-left active:bg-ink-3 disabled:opacity-60"
          >
            <span className="bg-festival flex size-12 shrink-0 items-center justify-center rounded-xl">
              {starting === p.kind ? <Spinner /> : <IconSparkle />}
            </span>
            <span className="flex-1">
              <span className="block font-bold">{p.title}</span>
              <span className="block text-xs text-muted">{p.sub}</span>
            </span>
          </button>
        ))}
        <ErrorNote error={error} />
      </div>
      <div className="mt-6 flex flex-col gap-4 px-4">
        {renders.map((r) => (
          <RenderCard key={r.id} r={r} />
        ))}
      </div>
    </div>
  );
}
