import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import type { FaceOut, MediaDetail, Member } from "../api/types";
import { IconBack, IconDownload, IconFace, IconHeart, IconLock, IconTrash } from "../components/Icons";
import { Button, ErrorNote, Sheet, Spinner } from "../components/Ui";
import { galleryOrder } from "./galleryOrder";

const PHASE_LABEL = { pre: "Before", during: "During", post: "After" } as const;

function TagSheet({ face, onClose, onDone }: { face: FaceOut | null; onClose: () => void; onDone: (f: FaceOut) => void }) {
  const [q, setQ] = useState("");
  const [members, setMembers] = useState<Member[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setQ("");
    setMembers([]);
  }, [face?.id]);

  useEffect(() => {
    if (!face) return;
    const term = q.trim();
    if (!term) {
      setMembers([]);
      return;
    }
    const t = setTimeout(() => api.members(term).then(setMembers).catch(() => setMembers([])), 150);
    return () => clearTimeout(t);
  }, [q, face]);

  async function pick(m: Member | null) {
    if (!face) return;
    setBusy(true);
    try {
      onDone(m ? await api.tag(face.id, m.id) : await api.untag(face.id));
    } finally {
      setBusy(false);
    }
  }

  const trimmed = q.trim();

  return (
    <Sheet open={!!face} onClose={onClose}>
      <h2 className="mb-3 text-lg font-bold">Who's this?</h2>
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Type a friend's nickname…"
        className="mb-3 h-12 w-full rounded-xl border border-line bg-ink-3 px-4 outline-none focus:border-accent"
      />
      <div className="flex flex-col gap-1 pb-4">
        {face?.tagged_member && (
          <button onClick={() => pick(null)} className="rounded-xl px-3 py-3 text-left text-red-300 active:bg-ink-3">
            Remove tag ({face.tagged_member.nickname})
          </button>
        )}
        {!trimmed ? (
          <div className="py-4 text-center text-sm text-muted">Start typing a nickname to search</div>
        ) : members.length === 0 ? (
          <div className="py-4 text-center text-sm text-muted">No match for “{trimmed}”</div>
        ) : (
          members.map((m) => (
            <button
              key={m.id}
              disabled={busy}
              onClick={() => pick(m)}
              className="flex items-center gap-3 rounded-xl px-3 py-3 text-left active:bg-ink-3"
            >
              <span className="bg-festival flex size-9 items-center justify-center rounded-full font-bold">
                {m.nickname.slice(0, 1).toUpperCase()}
              </span>
              {m.nickname}
            </button>
          ))
        )}
      </div>
    </Sheet>
  );
}

export default function Viewer() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const [m, setM] = useState<MediaDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tagging, setTagging] = useState<FaceOut | null>(null);
  const [showTags, setShowTags] = useState(false);
  const [saved, setSaved] = useState(false);
  const touch = useRef<number | null>(null);

  useEffect(() => {
    setM(null);
    setShowTags(false);
    setSaved(false);
    api.mediaDetail(id).then(setM).catch((e) => setError(e.message));
  }, [id]);

  const idx = galleryOrder.indexOf(id);
  const go = (delta: number) => {
    const next = galleryOrder[idx + delta];
    if (idx >= 0 && next) nav(`/m/${next}`, { replace: true });
  };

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

  async function toggleFavorite() {
    if (!m) return;
    const next = !m.is_favorited;
    setM({ ...m, is_favorited: next });
    navigator.vibrate?.(20);
    try {
      if (next) await api.favorite(m.id);
      else await api.unfavorite(m.id);
    } catch {
      setM((prev) => (prev ? { ...prev, is_favorited: !next } : prev));
    }
  }

  // faces are drawn for photos only (video faces come from different frames)
  const faces = m?.kind === "photo" ? m.faces : [];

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
      <header className="pt-safe absolute inset-x-0 top-0 z-10 flex items-center gap-2 bg-gradient-to-b from-black/80 to-transparent px-2 pb-6">
        <button onClick={() => nav(-1)} className="flex size-11 items-center justify-center" aria-label="Back">
          <IconBack />
        </button>
        {m && (
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold">{m.uploader.nickname}</div>
            <div className="text-xs text-white/60">
              {m.phase ? PHASE_LABEL[m.phase] : ""}
              {m.taken_at ? ` · ${new Date(m.taken_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : ""}
            </div>
          </div>
        )}
      </header>

      <div className="relative flex flex-1 items-center justify-center overflow-hidden">
        {error && <ErrorNote error={error} />}
        {!m && !error && <Spinner />}
        {m && (
          // inline-block wrapper shrinks to the rendered image, so % face boxes line up exactly
          <div className="relative inline-block">
            {m.kind === "video" && m.video_url ? (
              <video src={m.video_url} poster={m.large_url ?? undefined} controls playsInline autoPlay className="block max-h-[78dvh] max-w-[100vw]" />
            ) : (
              <img src={m.large_url ?? ""} alt="" className="block max-h-[78dvh] max-w-[100vw]" />
            )}
            {showTags &&
              faces.map((f) => {
                const [x1, y1, x2, y2] = f.bbox;
                return (
                  <button
                    key={f.id}
                    onClick={() => setTagging(f)}
                    className="absolute rounded-full border-2 border-white/80 shadow-[0_0_0_2px_rgba(0,0,0,.35)] active:border-accent"
                    style={{ left: `${x1 * 100}%`, top: `${y1 * 100}%`, width: `${(x2 - x1) * 100}%`, height: `${(y2 - y1) * 100}%` }}
                    aria-label={f.tagged_member ? f.tagged_member.nickname : "Tag this person"}
                  >
                    {f.tagged_member && (
                      <span className="absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-semibold">
                        {f.tagged_member.nickname}
                      </span>
                    )}
                  </button>
                );
              })}
          </div>
        )}
      </div>

      {m && (
        <footer className="pb-safe flex flex-col gap-2.5 bg-gradient-to-t from-black via-black/90 to-transparent px-4 pt-6">
          {faces.length > 0 && (
            <div className="flex flex-col items-center gap-1.5">
              {showTags && <div className="text-center text-xs text-white/70">Tap a face circle to tag a friend</div>}
              <button
                type="button"
                onClick={() => setShowTags((v) => !v)}
                className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold transition active:scale-95 ${
                  showTags
                    ? "bg-festival text-white shadow-md"
                    : "border border-line bg-ink-2/90 text-white/90"
                }`}
              >
                <IconFace width={16} height={16} />
                {showTags ? "Done tagging" : `Tag friends (${faces.length})`}
              </button>
            </div>
          )}
          <div className="flex gap-2">
            <Button variant="ghost" className="flex-1" onClick={addToMine} disabled={saved}>
              {saved ? "Added ✓" : "I'm in this"}
            </Button>
            <button
              onClick={toggleFavorite}
              className={`flex size-12 items-center justify-center rounded-2xl border transition active:scale-95 ${
                m.is_favorited
                  ? "border-rose-500/40 bg-rose-500/20 text-rose-400"
                  : "border-line bg-ink-3 text-white"
              }`}
              aria-label={m.is_favorited ? "Remove from favorites" : "Save to favorites"}
            >
              <IconHeart filled={m.is_favorited} />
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

      <TagSheet
        face={tagging}
        onClose={() => setTagging(null)}
        onDone={(f) => {
          setM((prev) => (prev ? { ...prev, faces: prev.faces.map((x) => (x.id === f.id ? f : x)) } : prev));
          setTagging(null);
        }}
      />
    </div>
  );
}
