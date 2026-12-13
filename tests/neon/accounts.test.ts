import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { planAction } from "../../src/lib/planAction";

const database = process.env.SWARA_AUTH_TEST_URL;
let route: typeof import("../../server/neon/route").route;

beforeAll(async () => {
  if (database) {
    const db = new URL(database);
    if (db.pathname !== "/swara_neon_test" || !["localhost", "127.0.0.1", "postgres"].includes(db.hostname)) {
      throw new Error("Only the isolated CI service may run account tests");
    }
    vi.stubEnv("NEON_DATABASE_URL", database);
  }
  ({ route } = await import("../../server/neon/route"));
});

const post = (name: string, body = {}) => route(new Request(
  "https://app.example.org/api/functions/v1/" + name,
  { method: "POST", body: JSON.stringify(body) },
));

afterEach(() => vi.unstubAllEnvs());

it("keeps current Premium grants and hides both Subscribe actions during the migration", () => {
  expect(planAction({ active: true, signedIn: true, neon: true })).toBe("active");
  expect(planAction({ active: false, signedIn: true, neon: true })).toBe("unavailable");
  expect(planAction({ active: false, signedIn: false, neon: true })).toBe("unavailable");
  expect(planAction({ active: false, signedIn: false, neon: false })).toBe("sign-in");
  expect(planAction({ active: false, signedIn: true, neon: false })).toBe("subscribe");
});

describe.skipIf(!database)("Account role in isolated PostgreSQL", () => {
  it("can resolve account identifiers but cannot read private content or modify billing", async () => {
    const { pool } = await import("../../server/neon/database");
    const { rows } = await pool.query("select current_user as role");
    expect(rows[0].role).toBe("swara_runtime");
    vi.stubEnv("VITE_NEON_ENABLED", "true");
    const resolved = await post("resolve-login", { identifier: "fictional@example.org" });
    expect(resolved.status).toBe(200);
    expect(await resolved.json()).toEqual({ method: "magic_link" });
    const personal = await post("personal-url", { username: "fictional-unclaimed" });
    expect(personal.status).toBe(404);
    for (const sql of [
      "select notes from public.custom_audio_notes limit 0",
      "select value from public.app_config limit 0",
      "select * from public.custom_audios limit 0",
      "select * from public.plays limit 0",
      "select * from public.downloads limit 0",
      "update public.entitlements set status='inactive' where false",
      "delete from public.password_access_log where false",
      "update public.username_history set released_at=now() where false",
      "delete from public.profiles where false",
      "update auth.users set banned_until=null where false",
    ]) {
      await expect(pool.query(sql), sql).rejects.toMatchObject({ code: "42501" });
    }
  });
});

describe("SwaraSanti Vercel account API", () => {
  it("leaves the new backend unavailable until explicitly enabled", async () => {
    vi.stubEnv("VITE_NEON_ENABLED", "false");
    expect((await post("resolve-login")).status).toBe(404);
  });

  it("does not allow account writes, secret retrieval or admin reports without a session", async () => {
    vi.stubEnv("VITE_NEON_ENABLED", "true");
    for (const name of [
      "add-username-login", "change-password", "change-username", "create-clinician",
      "create-patient", "delete-account", "disconnect-patient", "link-patient",
      "password-access-log", "promote-clinician", "remove-clinician-role",
      "reset-password", "reveal-password", "set-patient-limit", "set-premium-grant",
      "suggest-username", "transfer-patients",
    ]) {
      const response = await post(name);
      expect(response.status, name).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("validates public login requests and never exposes an arbitrary privileged query", async () => {
    vi.stubEnv("VITE_NEON_ENABLED", "true");
    const response = await post("resolve-login");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_identifier" });
    for (const name of ["rpc", "create-transaction", "midtrans-webhook", "constructor", "__proto__"]) {
      expect((await post(name)).status).toBe(404);
    }
  });
});
