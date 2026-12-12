import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { FaceMatch } from "../api/types";
import { IconFace } from "../components/Icons";
import { MediaTile } from "../components/MediaGrid";
import { Button, Empty, ErrorNote, Sheet } from "../components/Ui";

type Mode = "search" | "hide";

export default function FindMe() {
  const nav = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [consentOpen, setConsentOpen] = useState(false);
  const [consent, setConsent] = useState(false);
  const [mode, setMode] = useState<Mode>("search");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [matches, setMatches] = useState<FaceMatch[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);

  function start(m: Mode) {
    setMode(m);
    setConsent(false);
    setConsentOpen(true);
  }

  function openCamera() {
    setConsentOpen(false);
    input.current?.click();
  }

  async function onSelfie(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "search") {
        const res = await api.faceSearch(file);
        setMatches(res.matches);
        setSelected(new Set(res.matches.map((m) => m.media.id)));
      } else {
        const res = await api.hideMe(file);
        setNotice(`Done — ${res.hidden_faces} matching face${res.hidden_faces === 1 ? "" : "s"} hidden from face search.`);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    try {
      await api.addAppearances([...selected]);
      nav("/me");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="mx-auto max-w-lg">
      <header className="pt-safe px-4 pb-3">
        <div className="text-xs uppercase tracking-wider text-muted">Face search</div>
        <h1 className="text-2xl font-black">Find me</h1>
      </header>

      <input ref={input} type="file" accept="image/*" capture="user" className="hidden" onChange={onSelfie} />

      <div className="px-4">
        {matches === null ? (
          <div className="flex flex-col items-center gap-5 rounded-3xl border border-line bg-ink-2 px-6 py-10 text-center">
            <div className="bg-festival flex size-20 items-center justify-center rounded-full">
              <IconFace width={40} height={40} />
            </div>
            <div>
              <div className="text-xl font-bold">Find every photo you're in</div>
              <p className="mt-2 text-sm text-muted">
                Take a quick selfie and we'll search the whole festival gallery for your face.
              </p>
            </div>
            <Button className="w-full" onClick={() => start("search")} loading={busy && mode === "search"}>
              Scan my face
            </Button>
          </div>
        ) : (
          <>
            <div className="mb-3 flex items-center justify-between">
              <div className="font-semibold">
                {matches.length} photo{matches.length === 1 ? "" : "s"} found
              </div>
              <button className="text-sm text-pink" onClick={() => start("search")}>
                Scan again
              </button>
            </div>
            {matches.length === 0 ? (
              <Empty title="No matches yet">Try again in better light, or check back after more uploads.</Empty>
            ) : (
              <div className="columns-2 gap-2 pb-32">
                {matches.map((m) => (
                  <MediaTile key={m.media.id} m={m.media} selected={selected.has(m.media.id)} onToggle={() => toggle(m.media.id)} />
                ))}
              </div>
            )}
          </>
        )}

        <div className="mt-4 flex flex-col gap-3">
          <ErrorNote error={error} />
          {notice && <div className="rounded-xl border border-line bg-ink-2 px-4 py-3 text-sm">{notice}</div>}
        </div>

        {matches === null && (
          <button className="mx-auto mt-8 block text-sm text-muted underline" onClick={() => start("hide")}>
            Don't want to be found? Hide me from face search
          </button>
        )}
      </div>

      {matches && matches.length > 0 && (
        <div className="fixed inset-x-0 bottom-24 z-30 px-4">
          <div className="mx-auto max-w-lg">
            <Button className="w-full" onClick={save} disabled={!selected.size} loading={busy}>
              Add {selected.size} to my photos
            </Button>
          </div>
        </div>
      )}

      <Sheet open={consentOpen} onClose={() => setConsentOpen(false)}>
        <h2 className="text-lg font-bold">{mode === "search" ? "Before we scan" : "Hide me from face search"}</h2>
        <ul className="mt-3 flex flex-col gap-2 text-sm text-muted">
          <li>• Your selfie is turned into a face signature only in memory, used for this search, then deleted.</li>
          <li>• We never store your selfie or its face signature.</li>
          {mode === "search" ? (
            <li>• Only photos you're allowed to see are searched. Private photos of others are never shown.</li>
          ) : (
            <li>• Every matching face in this festival will be excluded from everyone's face search.</li>
          )}
        </ul>
        <label className="mt-5 flex items-start gap-3 rounded-2xl border border-line bg-ink-3 p-4">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 size-5 accent-pink" />
          <span className="text-sm">I agree to my face being scanned for this {mode === "search" ? "search" : "opt-out"}.</span>
        </label>
        <Button className="mb-4 mt-4 w-full" disabled={!consent} onClick={openCamera}>
          Open camera
        </Button>
      </Sheet>
    </div>
  );
}
