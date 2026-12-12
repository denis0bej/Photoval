import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, loadSession, saveSession } from "../api/client";
import type { JoinOut } from "../api/types";

interface SessionCtx {
  session: JoinOut | null;
  ready: boolean;
  setSession: (s: JoinOut | null) => void;
}

const Ctx = createContext<SessionCtx>({ session: null, ready: false, setSession: () => {} });

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setState] = useState<JoinOut | null>(() => loadSession());
  const [ready, setReady] = useState(false);

  const setSession = useCallback((s: JoinOut | null) => {
    saveSession(s);
    setState(s);
  }, []);

  // Validate the stored token and re-sync the auth cookie (needed for <img>/<video> requests).
  useEffect(() => {
    if (!session) {
      setReady(true);
      return;
    }
    api
      .me()
      .then((s) => setSession({ ...s, token: session.token }))
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) setSession(null);
      })
      .finally(() => setReady(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <Ctx.Provider value={{ session, ready, setSession }}>{children}</Ctx.Provider>;
}

export const useSession = () => useContext(Ctx);
