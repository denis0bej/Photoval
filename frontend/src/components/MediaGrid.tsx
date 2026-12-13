import { useEffect, useState, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import type { MediaOut } from "../api/types";
import { IconCheck, IconHeart, IconLock, IconPlay, IconVerified } from "./Icons";
import { triggerLikeSpark } from "./LikeSparkOverlay";
import { Spinner } from "./Ui";

export function MediaTile({
  m,
  selected,
  onToggle,
  onFavoriteChange,
}: {
  m: MediaOut;
  selected?: boolean;
  onToggle?: () => void;
  onFavoriteChange?: (id: string, favorited: boolean) => void;
}) {
  const [favorited, setFavorited] = useState(Boolean(m.is_favorited));
  const [likeCount, setLikeCount] = useState(m.like_count ?? 0);
  const [favBusy, setFavBusy] = useState(false);

  useEffect(() => {
    setFavorited(Boolean(m.is_favorited));
    setLikeCount(m.like_count ?? 0);
  }, [m.is_favorited, m.like_count]);

  async function toggleFavorite(e: MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.stopPropagation();
    if (favBusy) return;
    const next = !favorited;
    if (next) triggerLikeSpark(e);
    setFavorited(next);
    setLikeCount((c) => Math.max(0, c + (next ? 1 : -1)));
    setFavBusy(true);
    navigator.vibrate?.(20);
    try {
      if (next) await api.favorite(m.id);
      else await api.unfavorite(m.id);
      onFavoriteChange?.(m.id, next);
    } catch {
      setFavorited(!next);
      setLikeCount((c) => Math.max(0, c + (next ? -1 : 1)));
    } finally {
      setFavBusy(false);
    }
  }

  const ratio = m.w && m.h ? `${m.w} / ${m.h}` : "1 / 1";
  const inner = (
    <div className="relative mb-2 overflow-hidden rounded-xl bg-ink-3" style={{ aspectRatio: ratio }}>
      {m.thumb_url ? (
        <img src={m.thumb_url} loading="lazy" alt="" className="size-full object-cover" />
      ) : (
        <div className="flex size-full min-h-32 flex-col items-center justify-center gap-2 text-xs text-muted">
          <Spinner /> {m.status === "failed" ? "Failed" : "Processing…"}
        </div>
      )}
      {m.kind === "video" && (
        <span className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[10px]">
          <IconPlay width={10} height={10} /> {m.duration ? `${Math.round(m.duration)}s` : ""}
        </span>
      )}
      {m.is_private && (
        <span className="absolute left-2 top-2 rounded-full bg-black/60 p-1">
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
      {onToggle ? (
        <span
          className={`absolute bottom-2 right-2 flex size-7 items-center justify-center rounded-full border-2 ${
            selected ? "border-white bg-festival" : "border-white/80 bg-black/30"
          }`}
        >
          {selected && <IconCheck width={16} height={16} strokeWidth={3} />}
        </span>
      ) : (
        m.status === "ready" && (
          <button
            type="button"
            onClick={toggleFavorite}
            aria-label={favorited ? "Unlike photo" : "Like photo"}
            className={`absolute bottom-2 right-2 flex h-8 items-center justify-center rounded-full backdrop-blur-md transition active:scale-90 ${
              likeCount > 0 ? "gap-1 px-2.5" : "w-8"
            } ${
              favorited ? "bg-rose-500/90 text-white shadow-md" : "bg-black/45 text-white/85"
            }`}
          >
            <IconHeart width={15} height={15} filled={favorited} />
            {likeCount > 0 && <span className="text-xs font-bold tabular-nums">{likeCount}</span>}
          </button>
        )
      )}
    </div>
  );
  if (onToggle)
    return (
      <button className="block w-full break-inside-avoid text-left" onClick={onToggle}>
        {inner}
      </button>
    );
  return (
    <Link to={`/m/${m.id}`} className="block break-inside-avoid">
      {inner}
    </Link>
  );
}

export function MediaGrid({
  items,
  onFavoriteChange,
}: {
  items: MediaOut[];
  onFavoriteChange?: (id: string, favorited: boolean) => void;
}) {
  return (
    <div className="columns-2 gap-2 sm:columns-3">
      {items.map((m) => (
        <MediaTile key={m.id} m={m} onFavoriteChange={onFavoriteChange} />
      ))}
    </div>
  );
}
