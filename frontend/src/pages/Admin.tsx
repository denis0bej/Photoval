import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { Festival, FestivalAssetOut, FestivalEventOut, Member, Organizer, PublicUrlOut, StatsOut } from "../api/types";
import { IconVerified } from "../components/Icons";
import { ShinyText } from "../components/ShinyText";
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

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function FestivalSchedule({ f }: { f: Festival }) {
  const [events, setEvents] = useState<FestivalEventOut[]>([]);
  const [title, setTitle] = useState("");
  const [stage, setStage] = useState("");
  const [start, setStart] = useState(() => toLocalInput(f.start_at));
  const [end, setEnd] = useState(() => toLocalInput(f.end_at));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.admin
      .events(f.id)
      .then(setEvents)
      .catch((e) => setError(e.message));
  }, [f.id]);
  useEffect(load, [load]);

  async function addEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !start || !end) return;
    setBusy(true);
    setError(null);
    try {
      await api.admin.createEvent(f.id, {
        title: title.trim(),
        stage: stage.trim() || null,
        start_at: new Date(start).toISOString(),
        end_at: new Date(end).toISOString(),
      });
      setTitle("");
      setStage("");
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function seedSample() {
    setBusy(true);
    setError(null);
    try {
      await api.admin.seedSampleEvents(f.id);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-3xl border border-line bg-ink-2 p-4">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h3 className="font-bold">Schedule &amp; events (Wrapped)</h3>
        {events.length === 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={seedSample}
            className="rounded-full bg-ink-3 px-3 py-1 text-xs font-semibold text-accent disabled:opacity-50"
          >
            + Sample schedule
          </button>
        )}
      </div>
      <p className="mb-3 text-xs text-muted">
        Define lineup sets or moments so attendees&apos; Festival Wrapped shows what they were doing during each event.
      </p>

      {events.length > 0 && (
        <div className="mb-3 flex flex-col divide-y divide-line rounded-2xl border border-line bg-ink-3/50 px-3">
          {events.map((ev) => (
            <div key={ev.id} className="flex items-center justify-between gap-2 py-2.5 text-sm">
              <div className="min-w-0">
                <div className="truncate font-semibold">
                  {ev.title}
                  {ev.stage && <span className="ml-1.5 text-xs font-normal text-accent">· {ev.stage}</span>}
                </div>
                <div className="text-xs text-muted">
                  {new Date(ev.start_at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })} →{" "}
                  {new Date(ev.end_at).toLocaleString([], { timeStyle: "short" })}
                </div>
              </div>
              <button
                type="button"
                onClick={() => api.admin.deleteEvent(f.id, ev.id).then(load)}
                className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ink-3 text-xs text-red-300"
                aria-label={`Remove ${ev.title}`}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      <form onSubmit={addEvent} className="flex flex-col gap-2">
        <div className="grid grid-cols-2 gap-2">
          <input
            className={input}
            placeholder="Event (e.g. Mainstage Headliner)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
          <input
            className={input}
            placeholder="Stage (optional)"
            value={stage}
            onChange={(e) => setStage(e.target.value)}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-muted">
            Starts
            <input
              type="datetime-local"
              className={`${input} mt-1 px-2 text-xs`}
              value={start}
              onChange={(e) => setStart(e.target.value)}
              required
            />
          </label>
          <label className="text-[11px] text-muted">
            Ends
            <input
              type="datetime-local"
              className={`${input} mt-1 px-2 text-xs`}
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              required
            />
          </label>
        </div>
        <Button type="submit" disabled={busy || !title.trim()}>
          {busy ? <Spinner /> : "+ Add event"}
        </Button>
      </form>
      <div className="mt-2">
        <ErrorNote error={error} />
      </div>
    </div>
  );
}

function FestivalPhotographers({ festivalId }: { festivalId: string }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api.admin
      .members(festivalId)
      .then(setMembers)
      .catch((e) => setError((e as Error).message));
  }, [festivalId]);
  useEffect(load, [load]);

  async function toggleOfficial(m: Member) {
    setBusyId(m.id);
    setError(null);
    try {
      const updated = await api.admin.setMemberOfficial(festivalId, m.id, !m.is_official);
      setMembers((prev) =>
        prev
          ? prev
              .map((item) => (item.id === updated.id ? updated : item))
              .sort((a, b) => Number(Boolean(b.is_official)) - Number(Boolean(a.is_official)) || a.nickname.localeCompare(b.nickname))
          : prev,
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  const term = query.trim().toLowerCase();
  const visible = (members ?? []).filter((m) => !term || m.nickname.toLowerCase().includes(term));

  return (
    <div className="rounded-3xl border border-line bg-ink-2 p-4">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h3 className="font-bold">Official photographers</h3>
        <button type="button" onClick={load} className="text-xs font-semibold text-accent">
          Refresh
        </button>
      </div>
      <p className="mb-3 text-xs text-muted">
        Grant the verified badge to festival photographers. All photos and clips they post display a verified icon on
        the bottom-left corner.
      </p>
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search member nickname…"
        className={`${input} mb-3 h-10 text-sm`}
      />
      {members === null ? (
        <div className="flex justify-center py-4">
          <Spinner />
        </div>
      ) : visible.length === 0 ? (
        <div className="py-3 text-center text-xs text-muted">No matching members in this festival yet.</div>
      ) : (
        <div className="max-h-60 divide-y divide-line overflow-y-auto pr-1">
          {visible.map((m) => {
            const isOfficial = Boolean(m.is_official);
            return (
              <div key={m.id} className="flex items-center justify-between gap-2 py-2.5 text-sm">
                <div className="flex min-w-0 items-center gap-2">
                  {isOfficial ? (
                    <ShinyText text={m.nickname} className="truncate font-semibold" />
                  ) : (
                    <span className="truncate font-semibold">{m.nickname}</span>
                  )}
                  {isOfficial && <IconVerified width={16} height={16} className="shrink-0" />}
                </div>
                <button
                  type="button"
                  disabled={busyId === m.id}
                  onClick={() => void toggleOfficial(m)}
                  className={`h-8 shrink-0 rounded-full px-3 text-xs font-bold transition disabled:opacity-50 ${
                    isOfficial ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-400/40" : "bg-ink-3 text-white/80"
                  }`}
                >
                  {busyId === m.id ? (
                    "Saving…"
                  ) : isOfficial ? (
                    <ShinyText text="Official ✓" />
                  ) : (
                    "Make official"
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div className="mt-2">
        <ErrorNote error={error} />
      </div>
    </div>
  );
}

function FestivalPanel({ f, onUpdated }: { f: Festival; onUpdated: (updated: Festival) => void }) {
  const [stats, setStats] = useState<StatsOut | null>(null);
  const [publicUrl, setPublicUrl] = useState<PublicUrlOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [logoVersion, setLogoVersion] = useState(0);
  const refresh = useCallback(() => {
    api.admin.stats(f.id).then(setStats).catch((e) => setError(e.message));
    api.publicUrl().then(setPublicUrl).catch(() => {});
  }, [f.id]);
  useEffect(refresh, [refresh]);
  const busy = !!stats && (stats.tracks.some((t) => t.status !== "ready" && t.status !== "failed") || stats.recaps.some((r) => r.status === "pending" || r.status === "running"));
  usePoll(refresh, 2500, busy);

  const baseOrigin = publicUrl?.url ?? location.origin;
  const joinUrl = `${baseOrigin}/f/${f.code}`;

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
        <img
          src={`/api/festivals/${f.code}/qr.png?u=${encodeURIComponent(baseOrigin)}`}
          alt="Join QR code"
          className="w-56 rounded-2xl bg-white p-2"
        />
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

      <FestivalPhotographers festivalId={f.id} />

      <FestivalSchedule f={f} />

      <div className="rounded-3xl border border-line bg-ink-2 p-4">
        <h3 className="mb-3 font-bold">Festival recap</h3>
        <Button className="w-full" onClick={recap} disabled={busy}>
          Generate recap from everyone's best photos
        </Button>
        {latestRecap && (
          <div className="mt-4">
            {latestRecap.status === "done" ? (
              <video
                // the organizer cookie authenticates the request
                src={`/api/admin/renders/${latestRecap.id}/file`}
                controls
                playsInline
                className="aspect-[9/16] w-full rounded-2xl bg-black"
              />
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
  const nav = useNavigate();
  const [organizer, setOrganizer] = useState<Organizer | null>(null);
  const [festivals, setFestivals] = useState<Festival[] | null>(null);
  const [selected, setSelected] = useState<Festival | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    Promise.all([api.organizer.me(), api.admin.festivals()])
      .then(([me, fs]) => {
        setOrganizer(me);
        setFestivals(fs);
        setSelected((cur) => cur ?? fs[0] ?? null);
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) nav("/organizer/login", { replace: true });
        else setError(e.message);
      });
  }, [nav]);
  useEffect(load, [load]);

  async function logout() {
    try {
      await api.organizer.logout();
      nav("/organizer/login", { replace: true });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="pt-safe mx-auto max-w-lg px-4 pb-16">
      <h1 className="mb-4 flex items-center gap-2.5 text-2xl font-black">
        <img src="/icon.svg" alt="" className="size-8 rounded-[9px]" />
        <span>
          <span className="text-festival">Photoval</span> organizer
        </span>
      </h1>
      {organizer && (
        <div className="mb-4 flex items-center justify-between gap-3 text-sm text-muted">
          <span className="truncate">{organizer.name}</span>
          <button onClick={logout} className="min-h-11 shrink-0 px-2 font-semibold text-white">
            Log out
          </button>
        </div>
      )}
      {festivals === null ? (
        <div className="flex flex-col items-center gap-3 py-10">
          {error ? (
            <>
              <ErrorNote error={error} />
              <Button variant="ghost" onClick={load}>
                Try again
              </Button>
            </>
          ) : (
            <Spinner />
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <ErrorNote error={error} />
          {festivals.length === 0 && (
            <p className="text-sm text-muted">
              No festivals yet. Create your first one to get its join code and QR.
            </p>
          )}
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
