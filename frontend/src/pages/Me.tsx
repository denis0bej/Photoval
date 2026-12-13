import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, faceProfileKey, loadFaceProfile } from "../api/client";
import type { MediaOut, MyFestivalOut } from "../api/types";
import { IconCheck, IconDownload, IconGrid, IconQr, IconSparkle, IconVerified, IconX } from "../components/Icons";
import { MediaGrid } from "../components/MediaGrid";
import { QrScannerModal } from "../components/QrScannerModal";
import { ShinyText } from "../components/ShinyText";
import { Button, Empty, ErrorNote, Spinner } from "../components/Ui";
import { useSession } from "../hooks/useSession";
import { setGalleryOrder } from "./galleryOrder";

type MeTab = "of-me" | "favorites" | "uploads";

export default function Me() {
  const { session, setSession } = useSession();
  const nav = useNavigate();
  const [tab, setTab] = useState<MeTab>("of-me");
  const [items, setItems] = useState<MediaOut[] | null>(null);
  const [toggling, setToggling] = useState(false);
  const [visError, setVisError] = useState<string | null>(null);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [dlError, setDlError] = useState<string | null>(null);

  // Right-side "My festivals" drawer
  const [festivalsOpen, setFestivalsOpen] = useState(false);
  const [festivals, setFestivals] = useState<MyFestivalOut[] | null>(null);
  const [switching, setSwitching] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [festError, setFestError] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);

  const discoverable = session?.member.discoverable ?? true;
  const currentFestivalId = session?.festival.id ?? "";

  useEffect(() => {
    setItems(null);
    setDlError(null);
    const p =
      tab === "of-me"
        ? api.myPhotos()
        : tab === "favorites"
          ? api.myFavorites()
          : api.media({ mine: true }).then((r) => r.items);
    p.then(setItems).catch(() => setItems([]));
  }, [tab, currentFestivalId]);

  useEffect(() => {
    if (items) setGalleryOrder(items.filter((m) => m.status === "ready").map((m) => m.id));
  }, [items]);

  async function downloadAll() {
    if (downloadingAll) return;
    setDownloadingAll(true);
    setDlError(null);
    try {
      await api.downloadMyPhotos();
    } catch (err) {
      setDlError((err as Error).message || "Could not download photos");
    } finally {
      setDownloadingAll(false);
    }
  }

  const loadMyFestivals = useCallback(() => {
    setFestError(null);
    api
      .myFestivals()
      .then(setFestivals)
      .catch((e) => setFestError((e as Error).message));
  }, []);

  useEffect(() => {
    if (festivalsOpen) loadMyFestivals();
  }, [festivalsOpen, loadMyFestivals]);

  function handleFavoriteChange(id: string, favorited: boolean) {
    if (tab === "favorites" && !favorited) {
      setItems((prev) => (prev ? prev.filter((m) => m.id !== id) : prev));
    } else {
      setItems((prev) =>
        prev
          ? prev.map((m) =>
              m.id === id
                ? {
                    ...m,
                    is_favorited: favorited,
                    like_count: Math.max(0, (m.like_count ?? 0) + (favorited ? 1 : -1)),
                  }
                : m,
            )
          : prev,
      );
    }
  }

  function signOut() {
    if (!confirm("Sign out on this device?")) return;
    setSession(null);
    nav("/", { replace: true });
  }

  async function toggleDiscoverable() {
    if (!session) return;
    const next = !discoverable;
    const localProfile = loadFaceProfile(faceProfileKey(session.member), session.member.id);
    setToggling(true);
    setVisError(null);
    try {
      const res = await api.setFaceDiscoverable(next, localProfile?.vectors);
      setSession({ ...session, member: { ...session.member, discoverable: res.discoverable } });
    } catch (err) {
      setVisError((err as Error).message);
    } finally {
      setToggling(false);
    }
  }

  async function switchTo(body: { festival_id?: string; code?: string }) {
    setSwitching(true);
    setFestError(null);
    try {
      const nextSession = await api.switchFestival(body);
      setSession(nextSession);
      setJoinCode("");
      setFestivalsOpen(false);
    } catch (err) {
      setFestError((err as Error).message || "Could not switch festival");
    } finally {
      setSwitching(false);
    }
  }

  function handleJoinSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase();
    if (cleaned.length !== 6) {
      setFestError("Enter a 6-character festival code.");
      return;
    }
    void switchTo({ code: cleaned });
  }

  return (
    <div className="mx-auto max-w-lg">
      <header className="pt-safe px-4 pb-3">
        <div className="flex items-center gap-3">
          <span className="bg-festival flex size-14 shrink-0 items-center justify-center rounded-full text-2xl font-black">
            {session?.member.nickname.slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h1 className="truncate text-2xl font-black">
                {session?.member.is_official ? (
                  <ShinyText text={session.member.nickname} className="truncate" />
                ) : (
                  session?.member.nickname
                )}
              </h1>
              {session?.member.is_official && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-bold ring-1 ring-sky-400/30">
                  <IconVerified width={14} height={14} />
                  <ShinyText text="Official" />
                </span>
              )}
            </div>
            <div className="truncate text-sm text-muted">
              {session?.festival.name} · {session?.festival.code}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Link
              to="/wrapped"
              className="bg-festival inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-xs font-bold text-white shadow-md active:scale-95"
            >
              <IconSparkle width={14} height={14} /> Wrapped
            </Link>
            <button
              type="button"
              onClick={() => setFestivalsOpen(true)}
              className="inline-flex h-10 items-center gap-1.5 rounded-full border border-line bg-ink-2 px-3 text-xs font-semibold text-white active:scale-95"
              aria-label="My festivals"
            >
              <IconGrid width={14} height={14} className="text-accent" />
              Festivals
            </button>
          </div>
        </div>
        <div className="no-scrollbar mt-4 flex gap-2 overflow-x-auto">
          {(
            [
              ["of-me", "Photos of me"],
              ["favorites", "Favorites"],
              ["uploads", "My uploads"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`h-9 shrink-0 rounded-full px-4 text-sm font-semibold ${tab === k ? "bg-white text-ink" : "bg-ink-3 text-muted"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      <div className="px-2">
        {items === null ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : items.length === 0 ? (
          <Empty
            title={
              tab === "of-me"
                ? "No photos of you yet"
                : tab === "favorites"
                  ? "No favorites yet"
                  : "No uploads yet"
            }
          />
        ) : (
          <>
            {tab === "of-me" && (
              <div className="mb-2.5 flex flex-col gap-2 px-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted">
                    {items.length} item{items.length === 1 ? "" : "s"}
                  </span>
                  <button
                    type="button"
                    onClick={() => void downloadAll()}
                    disabled={downloadingAll}
                    className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-ink-2 px-3.5 text-xs font-semibold text-white transition hover:bg-ink-3 active:scale-95 disabled:opacity-50"
                  >
                    {downloadingAll ? <Spinner className="size-3.5" /> : <IconDownload width={14} height={14} />}
                    {downloadingAll ? "Preparing ZIP…" : "Download all"}
                  </button>
                </div>
                {dlError && <ErrorNote error={dlError} />}
              </div>
            )}
            <MediaGrid items={items} onFavoriteChange={handleFavoriteChange} />
          </>
        )}
      </div>

      <div className="flex flex-col gap-3 px-4 py-8">
        <div className="rounded-2xl border border-line bg-ink-2 p-4">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold">Allow face search</div>
              <div className="text-xs text-muted">{discoverable ? "Visible in search" : "Hidden from search"}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={discoverable}
              aria-label="Allow face search"
              disabled={toggling}
              onClick={() => void toggleDiscoverable()}
              className={`h-7 w-12 shrink-0 rounded-full p-1 transition disabled:opacity-50 ${
                discoverable ? "bg-festival" : "bg-line"
              }`}
            >
              <span
                className={`block size-5 rounded-full bg-white transition ${discoverable ? "translate-x-5" : ""}`}
              />
            </button>
          </div>
          {visError && (
            <div className="mt-2.5">
              <ErrorNote error={visError} />
            </div>
          )}
        </div>
        <Button variant="ghost" className="w-full" onClick={signOut}>
          Sign out
        </Button>
      </div>

      {/* Right-side My Festivals drawer */}
      {festivalsOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm"
          onClick={() => setFestivalsOpen(false)}
        >
          <aside
            className="pt-safe pb-safe flex h-full w-[86vw] max-w-sm flex-col border-l border-line bg-ink-2 px-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4">
              <h2 className="text-lg font-black">My festivals</h2>
              <button
                type="button"
                onClick={() => setFestivalsOpen(false)}
                className="flex size-10 items-center justify-center rounded-full bg-ink-3"
                aria-label="Close"
              >
                <IconX width={18} height={18} />
              </button>
            </div>

            <div className="no-scrollbar flex-1 space-y-2 overflow-y-auto pb-4">
              {festivals === null ? (
                <div className="flex justify-center py-8">
                  <Spinner />
                </div>
              ) : (
                festivals.map((item) => (
                  <button
                    key={item.festival.id}
                    type="button"
                    disabled={switching}
                    onClick={() => {
                      if (item.is_current) {
                        setFestivalsOpen(false);
                      } else {
                        void switchTo({ festival_id: item.festival.id });
                      }
                    }}
                    className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition active:scale-[0.98] ${
                      item.is_current
                        ? "border-accent/60 bg-accent/10"
                        : "border-line bg-ink-3/70 hover:bg-ink-3"
                    }`}
                  >
                    <img
                      src={item.festival.logo_url ?? "/icon.svg"}
                      alt=""
                      className="size-11 shrink-0 rounded-xl object-cover ring-1 ring-white/15"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-bold">{item.festival.name}</div>
                      <div className="text-xs text-muted">{item.festival.code}</div>
                    </div>
                    {item.is_current && (
                      <span className="bg-festival flex size-6 shrink-0 items-center justify-center rounded-full text-white">
                        <IconCheck width={14} height={14} />
                      </span>
                    )}
                  </button>
                ))
              )}

              <div className="mt-4 rounded-2xl border border-line bg-ink-3/50 p-3.5">
                <div className="mb-2.5 text-xs font-bold uppercase tracking-wider text-muted">
                  Join another festival
                </div>
                <form onSubmit={handleJoinSubmit} className="flex gap-2">
                  <input
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
                    placeholder="6-char code"
                    maxLength={6}
                    className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-ink-2 px-3 text-sm font-bold tracking-widest uppercase outline-none focus:border-accent"
                  />
                  <Button type="submit" loading={switching} disabled={joinCode.length !== 6} className="min-h-11 px-4 text-sm">
                    Join
                  </Button>
                </form>
                <button
                  type="button"
                  disabled={switching}
                  onClick={() => setQrOpen(true)}
                  className="mt-2.5 flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-line bg-ink-2 text-xs font-semibold text-white active:scale-[0.98]"
                >
                  <IconQr width={16} height={16} className="text-accent" />
                  Scan festival QR
                </button>
              </div>

              {festError && <ErrorNote error={festError} />}
            </div>

            <div className="border-t border-line pt-3">
              <Button variant="ghost" className="w-full" onClick={signOut}>
                Sign out
              </Button>
            </div>
          </aside>
        </div>
      )}

      <QrScannerModal
        open={qrOpen}
        onClose={() => setQrOpen(false)}
        onScanned={(scannedCode) => {
          setQrOpen(false);
          void switchTo({ code: scannedCode });
        }}
      />
    </div>
  );
}
