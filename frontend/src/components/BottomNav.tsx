import { useRef, type AnchorHTMLAttributes, type CSSProperties, type PointerEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useOfflineSync } from "../hooks/useOfflineSync";
import { IconFace, IconFilm, IconGrid, IconPlus, IconUser } from "./Icons";
import PillNav from "./PillNav";

function RouterLink({ href = "/", ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <Link to={href} {...rest} />;
}

const LEFT_ITEMS = [
  { label: "Gallery", href: "/", icon: <IconGrid width={20} height={20} aria-hidden="true" /> },
  { label: "Find me", href: "/find", icon: <IconFace width={20} height={20} aria-hidden="true" /> },
];

const RIGHT_ITEMS = [
  { label: "My story", href: "/story", icon: <IconFilm width={20} height={20} aria-hidden="true" /> },
  { label: "Me", href: "/me", icon: <IconUser width={20} height={20} aria-hidden="true" /> },
];

const PILL_STYLE = {
  "--pn-h": "52px",
  "--pn-inner": "52px",
  "--pn-pad": "0px",
  "--pn-x": "6px",
  "--pn-font": "10.5px",
  "--pn-item-gap": "4px",
  "--pn-tile": "linear-gradient(180deg, #25252c 0%, #16161b 100%)",
  "--pn-tile-rim":
    "inset 0 0 0 1px rgba(255, 255, 255, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 4px 10px -4px rgba(0, 0, 0, 0.75)",
} as CSSProperties;

export function BottomNav() {
  const nav = useNavigate();
  const { pathname } = useLocation();
  const plusMarkRef = useRef<HTMLSpanElement>(null);
  const { queuedItems } = useOfflineSync();
  const queuedCount = queuedItems.length;

  const spinPlus = (event: PointerEvent<HTMLButtonElement>) => {
    const mark = plusMarkRef.current;
    if (!mark || event.pointerType === "touch" || mark.getAnimations().length) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    mark.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(180deg)" }], {
      duration: 600,
      easing: "cubic-bezier(0.65, 0, 0.25, 1)",
    });
  };

  return (
    <div className="pb-safe pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-3 pb-3 pt-2">
      <div className="pointer-events-auto relative flex w-full max-w-[392px] items-center justify-center gap-1.5 rounded-full bg-[rgba(20,20,23,0.84)] p-1.5 shadow-[0_22px_44px_-18px_rgba(0,0,0,0.85),0_6px_16px_-8px_rgba(0,0,0,0.55),inset_0_0_0_1px_rgba(255,255,255,0.08),inset_0_1px_0_rgba(255,255,255,0.09)] backdrop-blur-xl [backdrop-filter:blur(20px)_saturate(1.6)]">
        <PillNav
          className="photoval-pill-nav min-w-0 flex-1"
          items={LEFT_ITEMS}
          activeHref={pathname}
          linkComponent={RouterLink}
          itemStyle="pill"
          hoverEffect="fill"
          indicator="dot"
          layout="split"
          surface="none"
          size="md"
          bounce={0.3}
          stretch={0.5}
          collapse="never"
          intro
          highlightColor="linear-gradient(135deg, #8a2be2, #ffa500)"
          highlightTextColor="#ffffff"
          ariaLabel="Primary navigation left"
          style={PILL_STYLE}
        />

        <button
          type="button"
          onClick={() => nav("/upload")}
          onPointerEnter={spinPlus}
          aria-label="Upload"
          className="bg-festival relative z-10 -my-1.5 flex size-14 shrink-0 items-center justify-center rounded-full text-white shadow-[0_14px_32px_-6px_rgba(138,43,226,0.55),0_8px_20px_-6px_rgba(255,165,0,0.4),inset_0_1px_0_rgba(255,255,255,0.45)] transition-transform duration-200 hover:scale-105 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <span ref={plusMarkRef} className="grid place-items-center">
            <IconPlus width={26} height={26} strokeWidth={2.6} aria-hidden="true" />
          </span>
          {queuedCount > 0 && (
            <span
              title={`${queuedCount} offline queued`}
              className="absolute -right-1 -top-1 flex min-w-5 items-center justify-center rounded-full bg-amber-400 px-1 py-0.5 text-[10px] font-black leading-none text-black shadow"
            >
              {queuedCount}
            </span>
          )}
        </button>

        <PillNav
          className="photoval-pill-nav min-w-0 flex-1"
          items={RIGHT_ITEMS}
          activeHref={pathname}
          linkComponent={RouterLink}
          itemStyle="pill"
          hoverEffect="fill"
          indicator="dot"
          layout="split"
          surface="none"
          size="md"
          bounce={0.3}
          stretch={0.5}
          collapse="never"
          intro
          highlightColor="linear-gradient(135deg, #8a2be2, #ffa500)"
          highlightTextColor="#ffffff"
          ariaLabel="Primary navigation right"
          style={PILL_STYLE}
        />
      </div>
    </div>
  );
}
