import { useEffect, useRef, useState, type ReactNode } from "react";
import { IconX } from "./Icons";

/**
 * Touch-friendly reorderable grid (no dependency): long-press a tile to pick it up, drag it over another tile
 * to move it there, release to drop. A normal swipe still scrolls. Each tile has a ✕ to remove it.
 */
export function SortableGrid<T extends { id: string }>({
  items,
  onChange,
  onRemove,
  render,
  columns = 3,
}: {
  items: T[];
  onChange: (next: T[]) => void;
  onRemove: (id: string) => void;
  render: (item: T, index: number) => ReactNode;
  columns?: number;
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);
  const press = useRef<{ id: string; x: number; y: number; timer: number } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  // while dragging, stop the page/sheet from scrolling under the finger
  useEffect(() => {
    if (!dragId) return;
    const block = (e: TouchEvent) => e.preventDefault();
    document.addEventListener("touchmove", block, { passive: false });
    return () => document.removeEventListener("touchmove", block);
  }, [dragId]);

  const ordered = (() => {
    if (!dragId || overIndex === null) return items;
    const rest = items.filter((i) => i.id !== dragId);
    const dragged = items.find((i) => i.id === dragId)!;
    rest.splice(overIndex, 0, dragged);
    return rest;
  })();

  function indexAt(x: number, y: number): number | null {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-sort-idx]");
    if (!el || !gridRef.current?.contains(el)) return null;
    return Number(el.dataset.sortIdx);
  }

  function onPointerDown(e: React.PointerEvent, id: string) {
    const { clientX: x, clientY: y } = e;
    const target = e.currentTarget as HTMLElement;
    const pointerId = e.pointerId;
    const timer = window.setTimeout(() => {
      try {
        target.setPointerCapture(pointerId);
      } catch {
        /* pointer already gone */
      }
      setDragId(id);
      setOverIndex(items.findIndex((i) => i.id === id));
      setGhost({ x, y });
      navigator.vibrate?.(15);
    }, 220);
    press.current = { id, x, y, timer };
  }

  function onPointerMove(e: React.PointerEvent) {
    const p = press.current;
    if (!p) return;
    if (!dragId) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) cancel(); // it's a scroll, not a long-press
      return;
    }
    setGhost({ x: e.clientX, y: e.clientY });
    const idx = indexAt(e.clientX, e.clientY);
    if (idx !== null) setOverIndex(idx);
  }

  function onPointerUp() {
    if (dragId && overIndex !== null) {
      const from = items.findIndex((i) => i.id === dragId);
      if (from !== overIndex) onChange(ordered);
    }
    cancel();
  }

  function cancel() {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
    setDragId(null);
    setOverIndex(null);
    setGhost(null);
  }

  const dragged = dragId ? items.find((i) => i.id === dragId) : undefined;
  return (
    <>
      <div ref={gridRef} className="grid gap-2" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {ordered.map((item, i) => (
          <div
            key={item.id}
            data-sort-idx={i}
            onPointerDown={(e) => onPointerDown(e, item.id)}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={cancel}
            onContextMenu={(e) => e.preventDefault()}
            className={`relative aspect-square select-none overflow-hidden rounded-xl bg-ink-3 transition-transform ${
              item.id === dragId ? "scale-95 opacity-30" : ""
            }`}
            style={{ touchAction: dragId ? "none" : "pan-y", WebkitTouchCallout: "none" }}
          >
            {render(item, i)}
            <span className="absolute left-1.5 top-1.5 flex size-6 items-center justify-center rounded-full bg-black/60 text-[11px] font-bold">
              {i + 1}
            </span>
            <button
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onRemove(item.id)}
              className="absolute right-1 top-1 flex size-8 items-center justify-center rounded-full bg-black/65 active:bg-red-500"
              aria-label="Remove from video"
            >
              <IconX width={14} height={14} />
            </button>
          </div>
        ))}
      </div>
      {dragged && ghost && (
        <div
          className="pointer-events-none fixed z-[60] size-24 -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl shadow-2xl ring-2 ring-pink"
          style={{ left: ghost.x, top: ghost.y }}
        >
          {render(dragged, items.indexOf(dragged))}
        </div>
      )}
    </>
  );
}
