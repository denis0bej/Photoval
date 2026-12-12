import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, faceProfileKey, loadFaceProfile, loadSession, saveFaceProfile, saveSession } from "../api/client";
import { decryptFaceVault } from "../api/faceVault";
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

  // Validate the stored token, re-sync auth cookie, and restore encrypted face vault if needed.
  useEffect(() => {
    if (!session) {
      setReady(true);
      return;
    }
    api
      .me()
      .then(async (s) => {
        const merged = { ...s, token: session.token };
        setSession(merged);
        const key = faceProfileKey(merged.member);
        if (merged.face_vault && key && !loadFaceProfile(key, merged.member.id)) {
          const vectors = await decryptFaceVault(merged.face_vault);
          if (vectors) saveFaceProfile(key, vectors);
        }
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) setSession(null);
      })
      .finally(() => setReady(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <Ctx.Provider value={{ session, ready, setSession }}>{children}</Ctx.Provider>;
}

export const useSession = () => useContext(Ctx);
