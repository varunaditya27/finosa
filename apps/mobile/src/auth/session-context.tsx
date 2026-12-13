import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { apiFetch } from "@/api/client";
import { endSession } from "./end-session";
import { loadToken, onUnauthorized, saveToken } from "./session";

type Status = "loading" | "signedOut" | "signedIn";
export type AuthMode = "login" | "signup";

type SessionValue = {
  status: Status;
  /** Rejects with an ApiError when the server refuses, so the form can show why. */
  authenticate: (mode: AuthMode, email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
};

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<Status>("loading");

  useEffect(() => {
    void loadToken().then((token) => setStatus(token ? "signedIn" : "signedOut"));
  }, []);

  const leave = useCallback(async () => {
    await endSession(queryClient);
    setStatus("signedOut");
  }, [queryClient]);

  useEffect(() => {
    onUnauthorized(() => void leave());
    return () => onUnauthorized(null);
  }, [leave]);

  const authenticate = useCallback(async (mode: AuthMode, email: string, password: string) => {
    const { token } = await apiFetch<{ token: string }>(`/api/v1/auth/${mode === "login" ? "login" : "signup"}`, {
      method: "POST",
      body: { email, password },
    });
    await saveToken(token);
    setStatus("signedIn");
  }, []);

  const signOut = useCallback(async () => {
    // Tell the server so the token stops working, but sign out here even if it cannot be reached.
    await apiFetch("/api/v1/auth/logout", { method: "POST" }).catch(() => undefined);
    await leave();
  }, [leave]);

  return <SessionContext value={{ status, authenticate, signOut }}>{children}</SessionContext>;
}

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside SessionProvider");
  return value;
}
