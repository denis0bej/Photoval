import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, getAdminKey, setAdminKey } from "../api/client";
import type { Festival, FestivalAssetOut, StatsOut } from "../api/types";
import { Button, ErrorNote, Spinner } from "../components/Ui";
import WarpText from "../components/WarpText";
import { usePoll } from "../hooks/usePoll";

const input = "h-12 w-full rounded-xl border border-line bg-ink-3 px-4 outline-none focus:border-accent";

function CreateFestival({ onCreated }: { onCreated: (f: Festival) => void }) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [tz, setTz] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [logo, setLogo] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!logo) {
      setLogoPreview(null);
      return;
    }
    const url = URL.createObjectURL(logo);
    setLogoPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [logo]);

  function onLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    if (file && !file.type.startsWith("image/")) {
      setError("Please select an image file for the festival logo.");
      return;
    }
    setError(null);
    setLogo(file);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!logo) {
      setError("A festival logo photo is required for the ticket login animation.");
      return;
    }
    const cleanCode = code.trim().toUpperCase();
    if (cleanCode && !/^[A-Z0-9]{6}$/.test(cleanCode)) {
      setError("Festival code must be exactly 6 letters/numbers (or leave blank to auto-generate).");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      // datetime-local has no zone: interpret it in the browser's zone, send ISO with offset
      const f = await api.admin.createFestival(
        {
          name,
          code: cleanCode || undefined,
          start_at: new Date(start).toISOString(),
          end_at: new Date(end).toISOString(),
          timezone: tz,
        },
        logo,
      );
      onCreated(f);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-3xl border border-line bg-ink-2 p-4">
      <h2 className="text-lg font-bold">New festival</h2>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted">
          Festival logo photo <span className="text-accent">*</span>
        </span>
        <label className="group flex cursor-pointer flex-col items-center justify-center gap-2 overflow-hidden rounded-2xl border border-dashed border-line bg-ink-3 p-4 text-center transition hover:border-accent">
          {logoPreview ? (
            <div className="flex w-full items-center gap-3 text-left">
              <img src={logoPreview} alt="Festival logo preview" className="size-16 rounded-xl object-cover ring-1 ring-white/15" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-white">{logo?.name}</div>
                <div className="text-xs text-muted">Used on the tear-ticket login pass · Tap to replace</div>
              </div>
            </div>
          ) : (
            <>
              <div className="flex size-12 items-center justify-center rounded-2xl bg-ink-2 text-xl text-accent">+</div>
              <div className="text-sm font-semibold text-white">Upload festival logo</div>
              <div className="text-xs text-muted">Required · Shown on the attendee tear-ticket login animation</div>
            </>
          )}
          <input type="file" accept="image/*" className="hidden" onChange={onLogoChange} />
        </label>
      </div>
      <input className={input} placeholder="Name (e.g. UNTOLD 2026)" value={name} onChange={(e) => setName(e.target.value)} required />
      <input
        className={input}
        placeholder="Code (optional, 6 chars — auto-generated if empty)"
        maxLength={6}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 6))}
      />
      <label className="text-xs text-muted">
        Starts
        <input className={input} type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required />
      </label>
      <label className="text-xs text-muted">
        Ends
        <input className={input} type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required />
      </label>
      <input className={input} placeholder="Timezone" value={tz} onChange={(e) => setTz(e.target.value)} />
      <ErrorNote error={error} />
      <Button type="submit" loading={busy} disabled={!logo}>
        Create festival
      </Button>
    </form>
  );
}

function RecapPlayer({ renderId }: { renderId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let obj: string | null = null;
    fetch(`/api/admin/renders/${renderId}/file`, { headers: { "X-Admin-Key": getAdminKey() } })
      .then((r) => r.blob())
      .then((b) => setUrl((obj = URL.createObjectURL(b))));
    return () => {
      if (obj) URL.revokeObjectURL(obj);
    };
  }, [renderId]);
  return url ? <video src={url} controls playsInline className="aspect-[9/16] w-full rounded-2xl bg-black" /> : <Spinner />;
}

/** Organizer stickers + border for the videos (mixed into the built-in festival set). */
function VideoDecor({ festivalId }: { festivalId: string }) {
  const [assets, setAssets] = useState<FestivalAssetOut[]>([]);
  const [busy, setBusy] = useState<"sticker" | "frame" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.admin.assets(festivalId).then(setAssets).catch((e) => setError(e.message));
  }, [festivalId]);
  useEffect(load, [load]);

  async function upload(e: React.ChangeEvent<HTMLInputElement>, kind: "sticker" | "frame") {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    setBusy(kind);
    setError(null);
    try {
      for (const file of files) await api.admin.uploadAsset(festivalId, file, kind);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const stickers = assets.filter((a) => a.kind === "sticker");
  const frame = assets.find((a) => a.kind === "frame");
  return (
    <div className="rounded-3xl border border-line bg-ink-2 p-4">
      <h3 className="mb-1 font-bold">Video stickers &amp; border</h3>
      <p className="mb-3 text-xs text-muted">
        Every video already gets festival stickers and a border in your logo&apos;s colours. Add your own transparent PNG
        stickers (mixed in), or a full-screen frame PNG with a transparent middle (replaces the built-in border).
      </p>
      {stickers.length > 0 && (
        <div className="mb-3 grid grid-cols-4 gap-2">
          {stickers.map((a) => (
            <div key={a.id} className="relative aspect-square rounded-xl bg-ink-3 p-2">
              <img src={a.url} alt="" className="size-full object-contain" />
              <button
                onClick={() => api.admin.deleteAsset(festivalId, a.id).then(load)}
                className="absolute right-1 top-1 flex size-6 items-center justify-center rounded-full bg-black/70 text-xs"
                aria-label="Remove sticker"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      {frame && (
        <div className="mb-3 flex items-center gap-3 text-sm">
          <img src={frame.url} alt="" className="h-24 rounded-lg bg-ink-3" />
          <span className="flex-1 text-muted">Custom border in use</span>
          <button onClick={() => api.admin.deleteAsset(festivalId, frame.id).then(load)} className="text-red-300">
            Remove
          </button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <label className="flex h-12 cursor-pointer items-center justify-center rounded-xl border border-dashed border-line text-sm font-semibold">
          {busy === "sticker" ? <Spinner /> : "+ Stickers (PNG)"}
          <input type="file" accept="image/png,image/webp" multiple className="hidden" onChange={(e) => upload(e, "sticker")} />
        </label>
        <label className="flex h-12 cursor-pointer items-center justify-center rounded-xl border border-dashed border-line text-sm font-semibold">
          {busy === "frame" ? <Spinner /> : frame ? "Replace border" : "+ Border (PNG)"}
          <input type="file" accept="image/png,image/webp" className="hidden" onChange={(e) => upload(e, "frame")} />
        </label>
      </div>
      <div className="mt-2">
        <ErrorNote error={error} />
      </div>
    </div>
  );
}

function FestivalPanel({ f, onUpdated }: { f: Festival; onUpdated: (updated: Festival) => void }) {
  const [stats, setStats] = useState<StatsOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [logoVersion, setLogoVersion] = useState(0);
  const refresh = useCallback(() => {
    api.admin.stats(f.id).then(setStats).catch((e) => setError(e.message));
  }, [f.id]);
  useEffect(refresh, [refresh]);
  const busy = !!stats && (stats.tracks.some((t) => t.status !== "ready" && t.status !== "failed") || stats.recaps.some((r) => r.status === "pending" || r.status === "running"));
  usePoll(refresh, 2500, busy);

  const joinUrl = `${location.origin}/f/${f.code}`;

  async function onTrack(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploading(true);
    try {
      await api.admin.uploadTrack(f.id, file, file.name.replace(/\.\w+$/, ""));
      refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
    }
  }

  async function recap() {
    setError(null);
    try {
      await api.admin.recap(f.id);
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function onLogoUpdate(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);
    try {
      const updated = await api.admin.uploadLogo(f.id, file);
      setLogoVersion((v) => v + 1);
      onUpdated(updated);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const latestRecap = stats?.recaps[0];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-center gap-3 rounded-3xl border border-line bg-ink-2 p-5 text-center">
        {f.logo_url && (
          <img
            src={`${f.logo_url}${f.logo_url.includes("?") ? "&" : "?"}v=${logoVersion}`}
            alt={`${f.name} logo`}
            className="size-20 rounded-2xl object-cover ring-1 ring-white/15"
          />
        )}
        <WarpText
          text={f.name}
          warpStrength={0.08}
          warpScale={1.7}
          speed={0.55}
          lens="bulge"
          pointerInfluence={0.42}
          pointerStrength={0.38}
          refraction={0.018}
          chromatic={0.35}
          idleDrift={0.2}
          ripple
          clickRipple
          intro
          fontSize={116}
          fontWeight={800}
          style={{ height: "84px", minHeight: "84px" }}
          fontFamily="inherit"
          letterSpacing="-0.06em"
          lineHeight={0.9}
        />
        <img src={`/api/festivals/${f.code}/qr.png`} alt="Join QR code" className="w-56 rounded-2xl bg-white p-2" />
        <div className="text-4xl font-black tracking-[0.3em]">{f.code}</div>
        <div className="break-all text-xs text-muted">{joinUrl}</div>
        <div className="mt-1 flex flex-wrap justify-center gap-2">
          <Link
            to={`/f/${f.code}`}
            className="inline-flex h-10 items-center justify-center rounded-xl bg-festival px-4 text-sm font-semibold text-white"
          >
            Preview ticket login →
          </Link>
          <label className="inline-flex h-10 cursor-pointer items-center justify-center rounded-xl border border-line bg-ink-3 px-4 text-sm font-semibold text-white">
            {f.logo_url ? "Change logo" : "+ Add logo"}
            <input type="file" accept="image/*" className="hidden" onChange={onLogoUpdate} />
          </label>
        </div>
      </div>

      <ErrorNote error={error} />

      {stats && (
        <div className="grid grid-cols-2 gap-2 text-center">
          {(
            [
              ["People", stats.members],
              ["Uploads", `${stats.media_ready}/${stats.media}`],
              ["Faces", stats.faces],
              ["Before · During · After", `${stats.by_phase.pre ?? 0} · ${stats.by_phase.during ?? 0} · ${stats.by_phase.post ?? 0}`],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="rounded-2xl border border-line bg-ink-2 p-3">
              <div className="text-xl font-bold">{v}</div>
              <div className="text-xs text-muted">{k}</div>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-3xl border border-line bg-ink-2 p-4">
        <h3 className="mb-2 font-bold">Festival music</h3>
        <p className="mb-3 text-xs text-muted">Licensed or royalty-free tracks only. Beats are detected automatically.</p>
        {stats?.tracks.map((t) => (
          <div key={t.id} className="flex items-center justify-between border-t border-line py-2 text-sm">
            <span className="truncate">{t.title}</span>
            <span className="text-muted">{t.status === "ready" ? `${Math.round(t.bpm ?? 0)} bpm` : t.status}</span>
          </div>
        ))}
        <label className="mt-3 flex h-12 cursor-pointer items-center justify-center rounded-xl border border-dashed border-line text-sm font-semibold">
          {uploading ? <Spinner /> : "+ Upload track"}
          <input type="file" accept="audio/*" className="hidden" onChange={onTrack} />
        </label>
      </div>

      <VideoDecor festivalId={f.id} />

      <div className="rounded-3xl border border-line bg-ink-2 p-4">
        <h3 className="mb-3 font-bold">Festival recap</h3>
        <Button className="w-full" onClick={recap} disabled={busy}>
          Generate recap from everyone's best photos
        </Button>
        {latestRecap && (
          <div className="mt-4">
            {latestRecap.status === "done" ? (
              <RecapPlayer renderId={latestRecap.id} />
            ) : latestRecap.status === "failed" ? (
              <ErrorNote error={latestRecap.error} />
            ) : (
              <div className="flex items-center gap-3 text-sm text-muted">
                <Spinner /> Rendering… {Math.round(latestRecap.progress * 100)}%
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default function Admin() {
  const [key, setKey] = useState(getAdminKey());
  const [festivals, setFestivals] = useState<Festival[] | null>(null);
  const [selected, setSelected] = useState<Festival | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api.admin
      .festivals()
      .then((fs) => {
        setFestivals(fs);
        setSelected((cur) => cur ?? fs[0] ?? null);
      })
      .catch((e) => {
        setFestivals(null);
        setError(e.message);
      });
  }, []);
  useEffect(load, [load]);

  return (
    <div className="pt-safe mx-auto max-w-lg px-4 pb-16">
      <h1 className="mb-4 flex items-center gap-2.5 text-2xl font-black">
        <img src="/icon.svg" alt="" className="size-8 rounded-[9px]" />
        <span>
          <span className="text-festival">Photoval</span> organizer
        </span>
      </h1>
      {festivals === null ? (
        <div className="flex flex-col gap-3">
          <input className={input} type="password" placeholder="Admin key" value={key} onChange={(e) => setKey(e.target.value)} />
          <Button
            onClick={() => {
              setAdminKey(key);
              load();
            }}
          >
            Unlock
          </Button>
          <ErrorNote error={error} />
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="no-scrollbar flex gap-2 overflow-x-auto">
            {festivals.map((f) => (
              <button
                key={f.id}
                onClick={() => setSelected(f)}
                className={`h-9 shrink-0 rounded-full px-4 text-sm font-semibold ${selected?.id === f.id ? "bg-white text-ink" : "bg-ink-3 text-muted"}`}
              >
                {f.name}
              </button>
            ))}
            <button
              onClick={() => setSelected(null)}
              className={`h-9 shrink-0 rounded-full px-4 text-sm font-semibold ${!selected ? "bg-white text-ink" : "bg-ink-3 text-muted"}`}
            >
              + New
            </button>
          </div>
          {selected ? (
            <FestivalPanel
              key={selected.id}
              f={selected}
              onUpdated={(updated) => {
                setFestivals((prev) => prev?.map((item) => (item.id === updated.id ? updated : item)) ?? null);
                setSelected(updated);
              }}
            />
          ) : (
            <CreateFestival
              onCreated={(f) => {
                setFestivals([f, ...festivals]);
                setSelected(f);
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
