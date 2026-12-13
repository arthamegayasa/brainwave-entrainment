import { Pool } from "pg";

// The server role can call the account-management routines and is never
// available to the client. A missing URL must not fall back to PG* settings.
const url = process.env.NEON_DATABASE_URL;
if (process.env.VITE_NEON_ENABLED === "true") {
  if (!url) throw new Error("NEON_DATABASE_URL is required in Neon mode");
  const database = new URL(url);
  if (process.env.VERCEL && (
    !database.hostname.endsWith(".neon.tech") ||
    database.username !== "swara_runtime" ||
    !["require", "verify-full"].includes(database.searchParams.get("sslmode") ?? "")
  )) throw new Error("Use the TLS-enabled Neon account runtime connection");
}
export const pool = new Pool({
  connectionString: url,
  max: 4,
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 10_000,
  allowExitOnIdle: true,
});
pool.on("error", () => console.error("SwaraSanti database connection interrupted"));
