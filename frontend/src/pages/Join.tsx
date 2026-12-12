import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import type { Festival } from "../api/types";
import { Button, ErrorNote } from "../components/Ui";
import { useSession } from "../hooks/useSession";

export default function Join() {
  const { code: codeParam } = useParams();
  const { setSession } = useSession();
  const nav = useNavigate();
  const [code, setCode] = useState((codeParam ?? "").toUpperCase());
  const [festival, setFestival] = useState<Festival | null>(null);
  const [nickname, setNickname] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setFestival(null);
    if (code.trim().length < 4) return;
    const t = setTimeout(() => {
      api.festival(code.trim()).then(setFestival).catch(() => setFestival(null));
    }, 300);
    return () => clearTimeout(t);
  }, [code]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      setSession(await api.join(code.trim(), nickname.trim()));
      nav("/", { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pt-safe mx-auto flex min-h-dvh max-w-md flex-col px-6 pb-10">
      <div className="mt-16 mb-10">
        <img src="/icon.svg" alt="" className="mb-6 size-16" />
        <h1 className="text-4xl font-black tracking-tight">
          <span className="text-festival">Photoval</span>
        </h1>
        <p className="mt-3 text-lg text-muted">
          Your festival story — before, during and after — told by everyone's photos.
        </p>
      </div>

      <form onSubmit={submit} className="flex flex-col gap-4">
        {!codeParam && (
          <label className="flex flex-col gap-2">
            <span className="text-sm font-medium text-muted">Festival code</span>
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="e.g. UNTOLD"
              autoCapitalize="characters"
              className="h-14 rounded-2xl border border-line bg-ink-2 px-4 text-lg font-semibold tracking-widest outline-none focus:border-pink"
            />
          </label>
        )}
        {festival && (
          <div className="rounded-2xl border border-line bg-ink-2 px-4 py-3">
            <div className="text-xs uppercase tracking-wider text-muted">Joining</div>
            <div className="text-xl font-bold">{festival.name}</div>
          </div>
        )}
        <label className="flex flex-col gap-2">
          <span className="text-sm font-medium text-muted">Your nickname</span>
          <input
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            placeholder="What should friends call you?"
            maxLength={40}
            className="h-14 rounded-2xl border border-line bg-ink-2 px-4 text-lg outline-none focus:border-pink"
          />
        </label>
        <ErrorNote error={error} />
        <Button type="submit" loading={busy} disabled={!nickname.trim() || !code.trim()} className="mt-2 h-14 text-lg">
          Join the festival
        </Button>
        <p className="text-center text-xs text-muted">No account, no password. Your device remembers you.</p>
      </form>
    </div>
  );
}
