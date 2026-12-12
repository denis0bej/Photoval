import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { Button, ErrorNote } from "../components/Ui";

const input = "h-12 w-full rounded-xl border border-line bg-ink-3 px-4 outline-none focus:border-accent";

export default function OrganizerAuth({ mode }: { mode: "login" | "signup" }) {
  const signup = mode === "signup";
  const nav = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (signup) await api.organizer.signup({ name, email, password });
      else await api.organizer.login({ email, password });
      nav("/admin", { replace: true });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="pt-safe mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-6 pb-10">
      <img src="/icon.svg" alt="" className="mb-5 size-14" />
      <h1 className="text-3xl font-black tracking-tight">{signup ? "List your festival" : "Organizer log in"}</h1>
      <p className="mt-2 mb-6 text-sm text-muted">
        {signup
          ? "Create your organizer account. Only you can change the festivals you create with it."
          : "Manage your festivals, music and video look."}
      </p>
      <form onSubmit={submit} className="flex flex-col gap-3">
        {signup && (
          <input
            className={input}
            aria-label="Your name or organization"
            placeholder="Your name or organization"
            autoComplete="organization"
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        )}
        <input
          className={input}
          type="email"
          aria-label="Email"
          placeholder="Email"
          autoComplete="email"
          maxLength={254}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <input
          className={input}
          type="password"
          aria-label="Password"
          placeholder={signup ? "Password (8+ characters)" : "Password"}
          autoComplete={signup ? "new-password" : "current-password"}
          minLength={signup ? 8 : undefined}
          maxLength={128}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <ErrorNote error={error} />
        <Button type="submit" loading={busy}>
          {signup ? "Create account" : "Log in"}
        </Button>
      </form>
      <p className="mt-5 text-center text-sm text-muted">
        {signup ? "Already have an account? " : "New here? "}
        <Link to={signup ? "/organizer/login" : "/organizer/signup"} className="font-semibold text-white underline">
          {signup ? "Log in" : "Create an account"}
        </Link>
      </p>
    </div>
  );
}
