import { Link } from "react-router-dom";
import type { MediaOut } from "../api/types";
import { IconCheck, IconLock, IconPlay } from "./Icons";
import { Spinner } from "./Ui";

export function MediaTile({
  m,
  selected,
  onToggle,
}: {
  m: MediaOut;
  selected?: boolean;
  onToggle?: () => void;
}) {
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
      {onToggle && (
        <span
          className={`absolute bottom-2 right-2 flex size-7 items-center justify-center rounded-full border-2 ${
            selected ? "border-white bg-festival text-white" : "border-white/80 bg-black/30"
          }`}
        >
          {selected && <IconCheck width={16} height={16} strokeWidth={3} />}
        </span>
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

export function MediaGrid({ items }: { items: MediaOut[] }) {
  return (
    <div className="columns-2 gap-2 sm:columns-3">
      {items.map((m) => (
        <MediaTile key={m.id} m={m} />
      ))}
    </div>
  );
}
