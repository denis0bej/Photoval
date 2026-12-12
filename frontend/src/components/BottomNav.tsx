import { NavLink, useNavigate } from "react-router-dom";
import { IconFace, IconFilm, IconGrid, IconPlus } from "./Icons";

const item = ({ isActive }: { isActive: boolean }) =>
  `flex flex-1 flex-col items-center gap-1 py-2 text-[11px] font-medium ${isActive ? "text-white" : "text-muted"}`;

export function BottomNav() {
  const nav = useNavigate();
  return (
    <nav className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-line bg-ink/90 backdrop-blur-lg">
      <div className="mx-auto flex max-w-lg items-end px-2">
        <NavLink to="/" end className={item}>
          <IconGrid /> Gallery
        </NavLink>
        <NavLink to="/find" className={item}>
          <IconFace /> Find me
        </NavLink>
        <div className="flex flex-1 justify-center">
          <button
            onClick={() => nav("/upload")}
            aria-label="Upload"
            className="bg-festival -mt-6 flex size-16 items-center justify-center rounded-full shadow-xl shadow-pink/30 active:scale-95"
          >
            <IconPlus width={30} height={30} strokeWidth={2.5} />
          </button>
        </div>
        <NavLink to="/story" className={item}>
          <IconFilm /> My story
        </NavLink>
        <NavLink to="/me" className={item}>
          <span className="flex size-6 items-center justify-center rounded-full bg-ink-3 text-[11px] font-bold">
            ☺
          </span>
          Me
        </NavLink>
      </div>
    </nav>
  );
}
