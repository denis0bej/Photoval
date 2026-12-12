import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import type {
  MediaOut,
  PlanItem,
  PlanOut,
  RenderCandidatesOut,
  RenderKind,
  RenderOut,
  RenderTemplate,
  TrackOut,
} from "../api/types";
import { IconBack, IconDownload, IconPlay, IconShare, IconSparkle, IconX } from "../components/Icons";
import LatticeLoader from "../components/LatticeLoader";
import { SortableGrid } from "../components/SortableGrid";
import { Button, Empty, ErrorNote, Sheet, Spinner } from "../components/Ui";
import { usePoll } from "../hooks/usePoll";

type Kind = Exclude<RenderKind, "recap">;
type FilterKind = "all" | Kind;

const PRESETS: { kind: Kind; title: string; sub: string }[] = [
  { kind: "story", title: "My Story", sub: "Classic + 2 templates" },
  { kind: "hype", title: "Hype edit", sub: "~15s · fast cuts" },
  { kind: "collage", title: "Collage", sub: "3×3 · best shots" },
];

type StoryEngineOption = "classic" | RenderTemplate;

const STORY_STYLES: {
  id: StoryEngineOption;
  title: string;
  tag: string;
  requiredCount?: number;
  duration: string;
  desc: string;
}[] = [
  {
    id: "classic",
    title: "Classic Story",
    tag: "Python AI",
    duration: "~50s",
    desc: "Before · Festival · After chapters with auto-curated shots",
  },
  {
    id: "cinema_recap",
    title: "Cinema Recap",
    tag: "Remotion · 12 shots",
    requiredCount: 12,
    duration: "~45s",
    desc: "Slit letterbox intro · Welcome to festival · beat-synced full-bleed cuts",
  },
  {
    id: "kinetic_hype",
    title: "Kinetic Hype",
    tag: "Remotion · 10 shots",
    requiredCount: 10,
    duration: "~18s",
    desc: "High-energy beat bursts · bold typography · rapid full-bleed cuts",
  },
];

const TEMPLATE_LABEL: Record<string, string> = {
  cinema_recap: "Cinema Recap",
  kinetic_hype: "Kinetic Hype",
};

const LABEL: Record<RenderKind, string> = {
  story: "My Story",
  hype: "Hype edit",
  collage: "Collage",
  recap: "Festival recap",
};

const MIN_TRACK_S: Record<Kind, number> = { story: 50 * 1.15 + 4, hype: 18 * 1.15 + 4, collage: 0 };
const CHAPTERS = [
  { key: "pre", label: "Before" },
  { key: "during", label: "The Festival" },
  { key: "post", label: "After" },
] as const;

const mmss = (s: number | null) =>
  s == null ? "" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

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
  const loaderLabel =
    r.status === "pending"
      ? "Queued"
      : r.kind === "collage"
        ? "Building collage"
        : "Generating clip";
  return (
    <div className="rounded-2xl border border-line bg-ink-2 p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 truncate font-semibold">
          {LABEL[r.kind]}
          {r.template && TEMPLATE_LABEL[r.template] ? ` · ${TEMPLATE_LABEL[r.template]}` : ""}
        </div>
        <span className="shrink-0 text-xs font-bold tabular-nums text-accent">
          {Math.round(Math.max(0.04, r.progress) * 100)}%
        </span>
      </div>
      <div className="mt-2.5 flex items-center text-muted">
        <LatticeLoader
          status="working"
          label={loaderLabel}
          doneLabel="Done in"
          errorLabel="Failed after"
          pattern="orbit"
          grid={3}
          shape="round"
          doneColor="#22c55e"
          errorColor="#ef4444"
          cellSize={6}
          gap={2}
          fontSize={14}
          step={90}
          idleOpacity={0.15}
          glow={false}
          glowColor=""
          showTimer
          color="#f5f5f5"
        />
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
          {r.template && TEMPLATE_LABEL[r.template] ? TEMPLATE_LABEL[r.template] : LABEL[r.kind]}
        </span>
        {!isImage && (
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="flex size-11 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-md">
              <IconPlay width={18} height={18} />
            </span>
          </span>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-2.5 pb-2 pt-6">
          <div className="truncate text-[11px] text-white/80">
            {new Date(r.created_at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
            {r.track_title ? ` · ♪ ${r.track_title}` : ""}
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
  useEffect(() => {
    if (!r) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [r, onClose]);

  if (!r || !r.url) return null;
  const isImage = r.kind === "collage";
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      <header className="pt-safe px-4 pb-3">
        <div className="mx-auto flex w-full max-w-lg items-center justify-between">
          <div className="min-w-0 pr-2">
            <div className="text-base font-bold">
              {LABEL[r.kind]}
              {r.template && TEMPLATE_LABEL[r.template] ? ` · ${TEMPLATE_LABEL[r.template]}` : ""}
            </div>
            <div className="truncate text-xs text-white/60">
              {new Date(r.created_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
              {r.track_title ? ` · ♪ ${r.track_title}` : ""}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex size-11 shrink-0 items-center justify-center rounded-full bg-white/10"
            aria-label="Close preview"
          >
            <IconX />
          </button>
        </div>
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
      <footer className="pb-safe px-4 pt-3">
        <div className="mx-auto flex w-full max-w-lg gap-2">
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
        </div>
      </footer>
    </div>
  );
}

function Toggle({ on, onClick, title, sub }: { on: boolean; onClick: () => void; title: string; sub: string }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-3 rounded-2xl border border-line bg-ink-3 p-4 text-left">
      <div className="flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-muted">{sub}</div>
      </div>
      <span className={`h-7 w-12 shrink-0 rounded-full p-1 transition ${on ? "bg-festival" : "bg-line"}`}>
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
    `flex w-full items-center gap-3 rounded-2xl border p-3 text-left ${selected ? "border-accent bg-accent/10" : "border-line bg-ink-3"}`;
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
  const [step, setStep] = useState<"options" | "preview" | "gallery">("options");
  const [storyStyle, setStoryStyle] = useState<StoryEngineOption>("classic");
  const [withMe, setWithMe] = useState(false);
  const [byMe, setByMe] = useState(false);
  const [trackId, setTrackId] = useState<string | null>(null);
  const [tracks, setTracks] = useState<TrackOut[]>([]);
  const [counts, setCounts] = useState<RenderCandidatesOut | null>(null);
  const [plan, setPlan] = useState<PlanOut | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [gallery, setGallery] = useState<MediaOut[]>([]);
  const [galleryCursor, setGalleryCursor] = useState<string | null>(null);
  const [galleryMine, setGalleryMine] = useState(false);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [selectedMedia, setSelectedMedia] = useState<MediaOut[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const replanSeq = useRef(0);

  const activeTemplateSpec =
    kind === "story" && storyStyle !== "classic"
      ? STORY_STYLES.find((s) => s.id === storyStyle) ?? null
      : null;

  useEffect(() => {
    if (!kind) return;
    setStep("options");
    setStoryStyle("classic");
    setSelectedMedia([]);
    setGallery([]);
    setGalleryCursor(null);
    setGalleryMine(false);
    setPlan(null);
    setError(null);
    setTrackId(null); // every new video starts on Auto
    if (kind !== "collage") api.tracks().then(setTracks).catch(() => setTracks([]));
  }, [kind]);

  useEffect(() => {
    if (!kind) return;
    api.renderCandidates(withMe, byMe).then(setCounts).catch(() => setCounts(null));
  }, [kind, withMe, byMe]);

  const loadGallery = useCallback(async (mineOnly: boolean, nextCursor: string | null) => {
    setGalleryLoading(true);
    try {
      const page = await api.media({ mine: mineOnly || undefined, cursor: nextCursor });
      const ready = page.items.filter((m) => m.status === "ready");
      setGallery((prev) => (nextCursor ? [...prev, ...ready] : ready));
      setGalleryCursor(page.next_cursor);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGalleryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (kind === "story" && step === "gallery") {
      void loadGallery(galleryMine, null);
    }
  }, [kind, step, galleryMine, loadGallery]);

  // trackId = the user's choice (null = Auto). Once previewed, edits and the render reuse the track the preview
  // was fitted to (Auto resolved), without changing what the picker shows.
  const base = (locked = false) => ({
    kind: kind!,
    template: activeTemplateSpec ? (activeTemplateSpec.id as RenderTemplate) : undefined,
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

  async function createFromGallery() {
    if (!activeTemplateSpec?.requiredCount || selectedMedia.length !== activeTemplateSpec.requiredCount) return;
    setBusy(true);
    setError(null);
    try {
      await api.createRender({
        kind: "story",
        template: activeTemplateSpec.id as RenderTemplate,
        track_id: trackId,
        media_ids: selectedMedia.map((m) => m.id),
      });
      onCreated();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function togglePick(m: MediaOut) {
    if (!activeTemplateSpec?.requiredCount) return;
    const limit = activeTemplateSpec.requiredCount;
    setSelectedMedia((prev) => {
      if (prev.some((x) => x.id === m.id)) return prev.filter((x) => x.id !== m.id);
      if (prev.length >= limit) return prev;
      return [...prev, m];
    });
  }

  function autoFillGallery() {
    if (!activeTemplateSpec?.requiredCount) return;
    const limit = activeTemplateSpec.requiredCount;
    setSelectedMedia((prev) => {
      const next = [...prev];
      const have = new Set(prev.map((m) => m.id));
      for (const m of gallery) {
        if (next.length >= limit) break;
        if (!have.has(m.id)) {
          next.push(m);
          have.add(m.id);
        }
      }
      return next;
    });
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

  const reqCount = activeTemplateSpec?.requiredCount ?? 0;
  const exactReady = reqCount > 0 && selectedMedia.length === reqCount;

  return (
    <Sheet open={!!kind} onClose={onClose}>
      {step === "gallery" && activeTemplateSpec ? (
        <div className="flex flex-col gap-4 pb-4">
          <div className="flex items-center gap-2">
            <button onClick={() => setStep("options")} className="flex size-10 items-center justify-center rounded-xl bg-ink-3" aria-label="Back">
              <IconBack />
            </button>
            <div className="min-w-0 flex-1">
              <div className="font-black">
                {activeTemplateSpec.title} · {selectedMedia.length} / {reqCount}
              </div>
              <div className="truncate text-xs text-muted">
                Pick exact {reqCount} photos/videos in playback order
              </div>
            </div>
            {selectedMedia.length > 0 && (
              <button type="button" onClick={() => setSelectedMedia([])} className="text-sm text-accent">
                Clear
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setGalleryMine(false)}
                className={`h-8 rounded-full px-3 text-xs font-semibold ${!galleryMine ? "bg-white text-ink" : "bg-ink-3 text-muted"}`}
              >
                All gallery
              </button>
              <button
                type="button"
                onClick={() => setGalleryMine(true)}
                className={`h-8 rounded-full px-3 text-xs font-semibold ${galleryMine ? "bg-white text-ink" : "bg-ink-3 text-muted"}`}
              >
                My uploads
              </button>
            </div>
            {!exactReady && gallery.length > 0 && (
              <button
                type="button"
                onClick={autoFillGallery}
                className="h-8 rounded-full bg-ink-3 px-3 text-xs font-semibold text-accent"
              >
                Auto-fill ({reqCount - selectedMedia.length})
              </button>
            )}
          </div>

          <div className="max-h-[46dvh] overflow-y-auto pr-0.5">
            {galleryLoading && gallery.length === 0 ? (
              <div className="flex justify-center py-10">
                <Spinner />
              </div>
            ) : gallery.length === 0 ? (
              <div className="py-8 text-center text-sm text-muted">No ready photos or videos in this view yet.</div>
            ) : (
              <div className="grid grid-cols-3 gap-1.5">
                {gallery.map((m) => {
                  const order = selectedMedia.findIndex((s) => s.id === m.id);
                  const isPicked = order >= 0;
                  const maxed = !isPicked && selectedMedia.length >= reqCount;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => togglePick(m)}
                      disabled={maxed}
                      className={`relative aspect-square overflow-hidden rounded-xl bg-ink-3 transition ${
                        isPicked ? "ring-2 ring-accent ring-offset-1 ring-offset-ink" : maxed ? "opacity-40" : ""
                      }`}
                    >
                      {m.thumb_url ? <img src={m.thumb_url} alt="" loading="lazy" className="size-full object-cover" /> : null}
                      {m.kind === "video" && (
                        <span className="absolute bottom-1 left-1 flex items-center gap-0.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          <IconPlay width={10} height={10} />
                          {m.duration ? `${Math.round(m.duration)}s` : "VID"}
                        </span>
                      )}
                      {isPicked && (
                        <span className="bg-festival absolute right-1 top-1 flex size-6 items-center justify-center rounded-full text-xs font-black text-white shadow">
                          {order + 1}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            {galleryCursor && (
              <button
                type="button"
                onClick={() => void loadGallery(galleryMine, galleryCursor)}
                disabled={galleryLoading}
                className="mt-3 w-full rounded-xl border border-line bg-ink-3 py-2 text-xs font-semibold text-white/80"
              >
                {galleryLoading ? "Loading…" : "Load more from gallery"}
              </button>
            )}
          </div>

          <ErrorNote error={error} />
          <Button onClick={createFromGallery} loading={busy} disabled={!exactReady || !tracks.length}>
            {!tracks.length
              ? "Waiting for organizer music track"
              : exactReady
                ? `Create ${activeTemplateSpec.title}`
                : `Select ${reqCount - selectedMedia.length} more`}
          </Button>
        </div>
      ) : step === "options" ? (
        <div className="flex flex-col gap-5 pb-4">
          <h2 className="text-xl font-black">{preset.title}</h2>
          {kind === "story" && (
            <section className="flex flex-col gap-2">
              <div className="text-sm font-semibold text-muted">Style &amp; Engine</div>
              {STORY_STYLES.map((st) => {
                const selected = storyStyle === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => {
                      setStoryStyle(st.id);
                      setSelectedMedia([]);
                      setError(null);
                    }}
                    className={`flex w-full flex-col gap-1 rounded-2xl border p-3.5 text-left transition ${
                      selected ? "border-accent bg-accent/10" : "border-line bg-ink-3"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold">{st.title}</span>
                      <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-semibold text-white/90">
                        {st.tag} · {st.duration}
                      </span>
                    </div>
                    <div className="text-xs text-muted">{st.desc}</div>
                  </button>
                );
              })}
            </section>
          )}
          {(!kind || kind !== "story" || storyStyle === "classic") && (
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
          )}
          {kind !== "collage" && (
            <section className="flex flex-col gap-2">
              <div className="text-sm font-semibold text-muted">Music</div>
              <TrackPicker kind={kind} tracks={tracks} value={trackId} onChange={setTrackId} />
            </section>
          )}
          <ErrorNote error={error} />
          {activeTemplateSpec ? (
            <Button onClick={() => setStep("gallery")} disabled={!tracks.length}>
              {!tracks.length
                ? "Organizer needs to upload music first"
                : `Choose ${reqCount} from gallery`}
            </Button>
          ) : (
            <Button onClick={openPreview} loading={busy} disabled={!counts?.count}>
              Preview photos
            </Button>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-4 pb-4">
          <div className="flex items-center gap-2">
            <button onClick={() => setStep("options")} className="flex size-10 items-center justify-center rounded-xl bg-ink-3" aria-label="Back">
              <IconBack />
            </button>
            <div className="min-w-0 flex-1">
              <div className="font-black">
                {rows.length} {rows.length === 1 ? "photo" : "photos"}
              </div>
              <div className="truncate text-xs text-muted">
                {plan?.seconds ? `~${Math.round(plan.seconds)}s` : ""}
                {plan?.track ? ` · ♪ ${plan.track.title}` : ""}
              </div>
            </div>
            <button onClick={openPreview} className="text-sm text-accent">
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
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterKind>("all");
  const [preview, setPreview] = useState<RenderOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState<Kind | null>(null);

  const refresh = useCallback(() => {
    api
      .myRenders()
      .then(setRenders)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(refresh, [refresh]);
  usePoll(refresh, 2000, renders.some((r) => r.status === "pending" || r.status === "running"));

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
        <h1 className="text-2xl font-black">My story</h1>
      </header>

      <div className="px-4">
        <Link
          to="/wrapped"
          className="mb-3 flex items-center gap-3.5 rounded-3xl border border-white/15 bg-gradient-to-r from-[#8a2be2]/35 via-[#321761]/55 to-[#ffa500]/30 p-4 backdrop-blur-md transition active:scale-[0.98]"
        >
          <span className="bg-festival flex size-12 shrink-0 items-center justify-center rounded-2xl shadow-lg">
            <IconSparkle width={22} height={22} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-base font-black leading-tight">Festival Wrapped</div>
            <div className="mt-0.5 text-xs text-white/75">Your duo &amp; festival moments</div>
          </div>
          <span className="shrink-0 rounded-full bg-white/15 px-3 py-1.5 text-xs font-bold text-white">Open →</span>
        </Link>

        <div className="grid grid-cols-3 gap-2.5">
          {PRESETS.map((p) => {
            const isRunning = myRenders.some(
              (r) => r.kind === p.kind && (r.status === "pending" || r.status === "running"),
            );
            return (
              <button
                key={p.kind}
                onClick={() => setCreating(p.kind)}
                disabled={isRunning}
                className="flex aspect-square flex-col items-center justify-center gap-2 rounded-2xl border border-line bg-ink-2 p-2.5 text-center transition active:scale-[0.97] active:bg-ink-3 disabled:opacity-60"
              >
                <span className="bg-festival flex size-10 shrink-0 items-center justify-center rounded-xl">
                  {isRunning ? <Spinner className="size-4" /> : <IconSparkle width={20} height={20} />}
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

      <CreateSheet
        kind={creating}
        onClose={() => setCreating(null)}
        onCreated={() => {
          setFilter("all");
          refresh();
        }}
      />
      <PreviewModal r={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
