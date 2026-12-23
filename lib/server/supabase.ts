import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | undefined;

function requireEnv(name: string, value: string | undefined) {
  if (!value) throw new Error(`Missing required env: ${name}`);
  return value;
}

export function getSupabaseServerClient(legacyKey?: string) {
  const url = requireEnv("SUPABASE_URL", process.env.SUPABASE_URL);
  const key = requireEnv("SUPABASE_SECRET_KEY", process.env.SUPABASE_SECRET_KEY || legacyKey);
  if (!client) {
    client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return client;
}
