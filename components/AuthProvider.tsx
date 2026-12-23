import type { PropsWithChildren } from "react";
import type { Session, Subscription, SupabaseClient, User } from "@supabase/supabase-js";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

type AuthSessionState = {
  supabase: SupabaseClient | null;
  session: Session | null;
  loading: boolean;
  clientError: Error | null;
};

type AuthState = AuthSessionState & {
  user: User | null;
  getAccessToken: () => Promise<string | null>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);
const missingClientError = new Error(
  "Supabase browser client is unavailable. Check NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY."
);

const initialSession: AuthSessionState = {
  supabase: null,
  session: null,
  loading: true,
  clientError: null,
};

const fallbackAuthValue: AuthState = {
  ...initialSession,
  user: null,
  async getAccessToken() {
    return null;
  },
  async signOut() {},
};

export function AuthProvider({ children }: PropsWithChildren) {
  const [auth, setAuth] = useState(initialSession);
  const { supabase, session } = auth;

  useEffect(() => {
    let active = true;
    let subscription: Subscription | undefined;
    import("../lib/client/supabase").then(({ getSupabaseBrowserClient }) => {
      if (!active) return;
      const client = getSupabaseBrowserClient();
      // The same subscription delivers the initial session and later changes.
      subscription = client.auth.onAuthStateChange((_event, nextSession) => {
        if (active) setAuth({ supabase: client, session: nextSession, loading: false, clientError: null });
      }).data.subscription;
    }).catch((error: unknown) => {
      if (active) setAuth({ ...initialSession, loading: false, clientError: error instanceof Error ? error : missingClientError });
    });

    return () => {
      active = false;
      subscription?.unsubscribe();
    };
  }, []);

  const getAccessToken = useCallback(async () => {
    if (!supabase) return null;
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  }, [supabase]);

  const signOut = useCallback(async () => {
    if (supabase) await supabase.auth.signOut();
  }, [supabase]);

  const value = useMemo<AuthState>(
    () => ({
      ...auth,
      user: session?.user ?? null,
      getAccessToken,
      signOut,
    }),
    [auth, getAccessToken, session, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  return value || fallbackAuthValue;
}
