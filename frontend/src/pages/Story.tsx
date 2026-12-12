import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { PlanItem, PlanOut, RenderCandidatesOut, RenderKind, RenderOut, TrackOut } from "../api/types";
import { IconBack, IconDownload, IconPlay, IconShare, IconSparkle } from "../components/Icons";
import { SortableGrid } from "../components/SortableGrid";
import { Button, ErrorNote, Sheet, Spinner } from "../components/Ui";
import { usePoll } from "../hooks/usePoll";

const PRESETS: { kind: Exclude<RenderKind, "recap">; title: string; sub: string }[] = [
  { kind: "story", title: "My Story", sub: "~50s · before → during → after, cut to the beat" },
  { kind: "hype", title: "Hype edit", sub: "~15s · festival only, cuts and effects on the beat" },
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
          <div className="text-xs text-muted">
            {new Date(r.created_at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
            {r.track_title ? ` · ♪ ${r.track_title}` : ""}
          </div>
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

type Kind = Exclude<RenderKind, "recap">;
const MIN_TRACK_S: Record<Kind, number> = { story: 50 * 1.15 + 4, hype: 18 * 1.15 + 4, collage: 0 };
const CHAPTERS = [
  { key: "pre", label: "Before" },
  { key: "during", label: "The Festival" },
  { key: "post", label: "After" },
] as const;

const mmss = (s: number | null) => (s == null ? "" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);

function Toggle({ on, onClick, title, sub }: { on: boolean; onClick: () => void; title: string; sub: string }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-3 rounded-2xl border border-line bg-ink-3 p-4 text-left">
      <div className="flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-muted">{sub}</div>
      </div>
      <span className={`h-7 w-12 shrink-0 rounded-full p-1 transition ${on ? "bg-pink" : "bg-line"}`}>
        <span className={`block size-5 rounded-full bg-white transition ${on ? "translate-x-5" : ""}`} />
      </span>
    </button>
  );
}

function TrackPicker({
  kind,
  tracks,
  value,
  onChange,
}: {
  kind: Kind;
  tracks: TrackOut[];
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const stopAt = useRef<number>(0);
  const [playing, setPlaying] = useState<string | null>(null);

  function preview(t: TrackOut) {
    const a = audio.current;
    if (!a) return;
    if (playing === t.id) {
      a.pause();
      setPlaying(null);
      return;
    }
    a.src = api.trackAudioUrl(t.id);
    a.currentTime = t.preview_start ?? 0;
    stopAt.current = (t.preview_start ?? 0) + 10;
    a.play().catch(() => setPlaying(null));
    setPlaying(t.id);
  }

  useEffect(() => () => audio.current?.pause(), []);

  const row = (selected: boolean) =>
    `flex w-full items-center gap-3 rounded-2xl border p-3 text-left ${selected ? "border-pink bg-pink/10" : "border-line bg-ink-3"}`;
  return (
    <div className="flex flex-col gap-2">
      <audio
        ref={audio}
        onTimeUpdate={(e) => {
          if (e.currentTarget.currentTime >= stopAt.current) {
            e.currentTarget.pause();
            setPlaying(null);
          }
        }}
        onEnded={() => setPlaying(null)}
      />
      <button onClick={() => onChange(null)} className={row(value === null)}>
        <span className="bg-festival flex size-10 shrink-0 items-center justify-center rounded-xl">
          <IconSparkle width={18} height={18} />
        </span>
        <span className="flex-1">
          <span className="block font-semibold">Auto</span>
          <span className="block text-xs text-muted">We pick a festival track that fits</span>
        </span>
      </button>
      {tracks.map((t) => {
        const short = (t.duration ?? 0) < MIN_TRACK_S[kind];
        return (
          <div key={t.id} className={row(value === t.id)}>
            <button
              onClick={() => preview(t)}
              className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-ink-2"
              aria-label={playing === t.id ? "Stop preview" : "Play a 10 second preview"}
            >
              {playing === t.id ? <span className="block size-3 rounded-sm bg-white" /> : <IconPlay width={16} height={16} />}
            </button>
            <button onClick={() => onChange(t.id)} className="min-w-0 flex-1 text-left">
              <span className="block truncate font-semibold">{t.title}</span>
              <span className="block text-xs text-muted">
                {mmss(t.duration)}
                {t.bpm ? ` · ${Math.round(t.bpm)} BPM` : ""}
                {short && kind !== "collage" ? " · short track, the video will be shorter" : ""}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

function Thumb({ item }: { item: PlanItem }) {
  return item.media.thumb_url ? (
    <img src={item.media.thumb_url} alt="" draggable={false} className="pointer-events-none size-full object-cover" />
  ) : (
    <div className="size-full bg-ink-3" />
  );
}

type Row = PlanItem & { id: string };

function CreateSheet({ kind, onClose, onCreated }: { kind: Kind | null; onClose: () => void; onCreated: () => void }) {
  const [step, setStep] = useState<"options" | "preview">("options");
  const [withMe, setWithMe] = useState(false);
  const [byMe, setByMe] = useState(false);
  const [trackId, setTrackId] = useState<string | null>(null);
  const [tracks, setTracks] = useState<TrackOut[]>([]);
  const [counts, setCounts] = useState<RenderCandidatesOut | null>(null);
  const [plan, setPlan] = useState<PlanOut | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const replanSeq = useRef(0);

  useEffect(() => {
    if (!kind) return;
    setStep("options");
    setPlan(null);
    setError(null);
    setTrackId(null); // every new video starts on Auto
    if (kind !== "collage") api.tracks().then(setTracks).catch(() => setTracks([]));
  }, [kind]);

  useEffect(() => {
    if (!kind) return;
    api.renderCandidates(withMe, byMe).then(setCounts).catch(() => setCounts(null));
  }, [kind, withMe, byMe]);

  // trackId = the user's choice (null = Auto). Once previewed, edits and the render reuse the track the preview
  // was fitted to (Auto resolved), without changing what the picker shows.
  const base = (locked = false) => ({
    kind: kind!,
    with_me: withMe,
    by_me: byMe,
    track_id: locked && plan?.track ? plan.track.id : trackId,
  });

  function applyPlan(p: PlanOut) {
    setPlan(p);
    setRows(p.items.map((it) => ({ ...it, id: it.media.id })));
  }

  async function openPreview() {
    setBusy(true);
    setError(null);
    try {
      const p = await api.planRender(base());
      applyPlan(p);
      setStep("preview");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // after each edit, ask the server what fits the track now (and the new length)
  async function edit(next: Row[]) {
    setRows(next);
    if (!next.length) return;
    const seq = ++replanSeq.current;
    try {
      const p = await api.planRender({ ...base(true), media_ids: next.map((r) => r.id) });
      if (seq === replanSeq.current) applyPlan(p);
    } catch (e) {
      if (seq === replanSeq.current) setError((e as Error).message);
    }
  }

  async function create() {
    setBusy(true);
    setError(null);
    try {
      await api.createRender({ ...base(true), media_ids: rows.map((r) => r.id) });
      onCreated();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!kind) return null;
  const preset = PRESETS.find((p) => p.kind === kind)!;
  const filterHint =
    withMe && byMe ? "Your uploads that you're in" : withMe ? "Only Photos of me" : byMe ? "Only your uploads" : "Your uploads + Photos of me";

  const section = (key: string | null) => {
    const list = key ? rows.filter((r) => r.chapter === key) : rows;
    return (
      <SortableGrid<Row>
        items={list}
        render={(it) => <Thumb item={it} />}
        onRemove={(id) => edit(rows.filter((r) => r.id !== id))}
        onChange={(nextSection) => {
          if (!key) return edit(nextSection);
          // put the reordered chapter back in place, other chapters untouched
          const queue = [...nextSection];
          edit(rows.map((r) => (r.chapter === key ? queue.shift()! : r)));
        }}
      />
    );
  };

  return (
    <Sheet open={!!kind} onClose={onClose}>
      {step === "options" ? (
        <div className="flex flex-col gap-5 pb-4">
          <h2 className="text-xl font-black">{preset.title}</h2>
          <section className="flex flex-col gap-2">
            <div className="text-sm font-semibold text-muted">Photos</div>
            <Toggle
              on={withMe}
              onClick={() => setWithMe(!withMe)}
              title="Photos I'm in"
              sub={`From Photos of me${counts ? ` · ${counts.photos_of_me}` : ""}`}
            />
            <Toggle on={byMe} onClick={() => setByMe(!byMe)} title="Photos I uploaded" sub={`Your uploads${counts ? ` · ${counts.my_uploads}` : ""}`} />
            <div className="px-1 text-xs text-muted">
              {filterHint} → <b className="text-white">{counts ? counts.count : "…"}</b> to pick from
            </div>
          </section>
          {kind !== "collage" && (
            <section className="flex flex-col gap-2">
              <div className="text-sm font-semibold text-muted">Music</div>
              <TrackPicker kind={kind} tracks={tracks} value={trackId} onChange={setTrackId} />
            </section>
          )}
          <ErrorNote error={error} />
          <Button onClick={openPreview} loading={busy} disabled={!counts?.count}>
            Preview photos
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-4 pb-4">
          <div className="flex items-center gap-2">
            <button onClick={() => setStep("options")} className="flex size-10 items-center justify-center rounded-xl bg-ink-3" aria-label="Back">
              <IconBack />
            </button>
            <div className="min-w-0 flex-1">
              <div className="font-black">{rows.length} {rows.length === 1 ? "photo" : "photos"}</div>
              <div className="truncate text-xs text-muted">
                {plan?.seconds ? `~${Math.round(plan.seconds)}s` : ""}
                {plan?.track ? ` · ♪ ${plan.track.title}` : ""}
              </div>
            </div>
            <button onClick={openPreview} className="text-sm text-pink">
              Reset
            </button>
          </div>
          <div className="text-xs text-muted">Tap ✕ to remove · long-press and drag to move</div>
          {kind === "story"
            ? CHAPTERS.filter((c) => rows.some((r) => r.chapter === c.key)).map((c) => (
                <section key={c.key} className="flex flex-col gap-2">
                  <div className="text-sm font-bold">{c.label}</div>
                  {section(c.key)}
                </section>
              ))
            : section(null)}
          {!rows.length && <div className="py-6 text-center text-sm text-muted">No photos left — tap Reset.</div>}
          <ErrorNote error={error} />
          <Button onClick={create} loading={busy} disabled={!rows.length}>
            Create {preset.title.toLowerCase()}
          </Button>
        </div>
      )}
    </Sheet>
  );
}

export default function Story() {
  const [renders, setRenders] = useState<RenderOut[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState<Kind | null>(null);

  const refresh = useCallback(() => {
    api.myRenders().then(setRenders).catch((e) => setError(e.message));
  }, []);
  useEffect(refresh, [refresh]);
  usePoll(refresh, 2000, renders.some((r) => r.status === "pending" || r.status === "running"));

  return (
    <div className="mx-auto max-w-lg">
      <header className="pt-safe px-4 pb-3">
        <h1 className="text-2xl font-black">My story</h1>
        <p className="mt-1 text-sm text-muted">Pick your photos and the festival track, then we cut it to the beat.</p>
      </header>
      <div className="flex flex-col gap-2 px-4">
        {PRESETS.map((p) => (
          <button
            key={p.kind}
            onClick={() => setCreating(p.kind)}
            className="flex items-center gap-4 rounded-2xl border border-line bg-ink-2 p-4 text-left active:bg-ink-3"
          >
            <span className="bg-festival flex size-12 shrink-0 items-center justify-center rounded-xl">
              <IconSparkle />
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
      <CreateSheet kind={creating} onClose={() => setCreating(null)} onCreated={refresh} />
    </div>
  );
}
