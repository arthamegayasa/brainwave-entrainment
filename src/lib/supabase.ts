import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createNeonFetch } from "./neonFetch";

/**
 * Supabase client — created only when payment env vars are present. The app runs
 * fully standalone without them (payments are additive); UI branches on
 * `isPaymentsConfigured` so nothing breaks when the backend isn't wired.
 */
export const neon = import.meta.env.VITE_NEON_ENABLED === "true";
const url = neon ? window.location.origin + "/api" : import.meta.env.VITE_SUPABASE_URL;
const anonKey = neon ? "swara-public" : import.meta.env.VITE_SUPABASE_ANON_KEY;

export const isPaymentsConfigured = Boolean(url && anonKey);

export const supabase: SupabaseClient | null = isPaymentsConfigured
  ? createClient(url, anonKey, neon ? {
      auth: { storageKey: "swara-neon-session" },
      global: { fetch: createNeonFetch(url, import.meta.env.VITE_NEON_DATA_API_URL) },
    } : {})
  : null;

export const MIDTRANS_CLIENT_KEY = neon ? undefined : import.meta.env.VITE_MIDTRANS_CLIENT_KEY as
  | string
  | undefined;

/** Sandbox vs production Snap.js host (sandbox client keys start with "SB-"). */
export const MIDTRANS_IS_SANDBOX = (MIDTRANS_CLIENT_KEY ?? "").startsWith("SB-");
