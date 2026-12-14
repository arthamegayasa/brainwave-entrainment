import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

const database = process.env.SWARA_AUTH_TEST_URL;
const issuer = "https://accounts-test.example.org/api/auth/v1";
const base = "https://accounts-test.example.org/api";
const password = "fictional-pass-2026";

afterAll(() => vi.unstubAllEnvs());

describe.skipIf(!database)("Account functions with disposable CI PostgreSQL", () => {
  it("preserves Patient login, Clinician boundaries and per-account recovery across copy key rotation", async () => {
    const db = new URL(database!);
    if (db.pathname !== "/swara_neon_test" || !["localhost", "127.0.0.1", "postgres"].includes(db.hostname)) {
      throw new Error("Only an isolated CI database can run these tests");
    }
    vi.stubEnv("NEON_DATABASE_URL", database!);
    vi.stubEnv("VITE_NEON_ENABLED", "true");
    vi.stubEnv("SWARA_JWT_ISSUER", issuer);
    vi.stubEnv("SWARA_JWT_PRIVATE_KEY", generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" }).toString());
    vi.stubEnv("PASSWORD_COPY_KEY", randomBytes(32).toString("base64"));

    const { route } = await import("../../server/neon/route.ts");
    const { pool } = await import("../../server/neon/database.ts");
    const { createAuthAdmin } = await import("../../server/neon/auth.ts");
    const post = (path: string, body: object, token?: string) => {
      const headers = new Headers({ "content-type": "application/json" });
      if (token) headers.set("authorization", "Bearer " + token);
      return route(new Request(base + path, { method: "POST", headers, body: JSON.stringify(body) }));
    };

    async function login(email: string, secret = password): Promise<{ access_token: string; user: { id: string } }> {
      const res = await post("/auth/v1/token?grant_type=password", { email, password: secret });
      expect(res.status).toBe(200);
      return res.json();
    }

    async function staffSession(role: "clinician" | "admin") {
      const email = randomUUID() + "@example.org";
      const { data, error } = await createAuthAdmin().createUser({ email, password, email_confirm: true });
      expect(error).toBeNull();
      await pool.query(
        "UPDATE public.profiles SET role=$2, clinician_origin=$3, patient_limit=3 WHERE user_id=$1",
        [data.user!.id, role, role === "clinician" ? "admin" : null],
      );
      return (await login(email)).access_token;
    }

    const owner = await staffSession("clinician");
    const other = await staffSession("clinician");
    const admin = await staffSession("admin");
    async function createPatient() {
      const username = "patient-" + randomUUID().slice(0, 8);
      const created = await post("/functions/v1/create-patient", {
        username, password, email: "", name: "Synthetic Patient",
      }, owner);
      expect(created.status).toBe(200);
      const { patientId } = await created.json();
      expect(patientId).toBeTruthy();
      return { patientId, username };
    }
    const { patientId, username } = await createPatient();
    const second = await createPatient();
    // A migration rotates the copy key without changing the account's login hash.
    vi.stubEnv("PASSWORD_COPY_KEY", randomBytes(32).toString("base64"));
    const resolved = await post("/functions/v1/resolve-login", { identifier: username });
    const { loginEmail } = await resolved.json();
    const patient = await login(loginEmail);
    expect(patient.user.id).toBe(patientId);

    const body = { patientId, premium: false };
    const denied = await post("/functions/v1/set-premium-grant", body, other);
    expect(denied.ok).toBe(false);
    const changed = await post("/functions/v1/set-premium-grant", body, owner);
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ premium: false });
    const privateData = await post("/functions/v1/reveal-password", { accountId: patientId }, other);
    expect(privateData.status).toBe(403);
    const reveal = (accountId: string) => post("/functions/v1/reveal-password", { accountId }, admin);
    const unavailable = await reveal(patientId);
    expect(unavailable.status).toBe(404);
    expect(await unavailable.json()).toEqual({ error: "no_password_copy" });

    const replacement = "replacement-" + randomUUID();
    const updated = await post("/functions/v1/change-password", { password: replacement }, patient.access_token);
    expect(updated.status).toBe(200);
    expect((await login(loginEmail, replacement)).user.id).toBe(patientId);
    const current = await reveal(patientId);
    expect(current.status).toBe(200);
    expect((await current.json()).password === replacement).toBe(true);
    const untouched = await reveal(second.patientId);
    expect(untouched.status).toBe(404);
    expect(await untouched.json()).toEqual({ error: "no_password_copy" });
    expect((await post("/functions/v1/reveal-password", { accountId: patientId }, other)).status).toBe(403);
  }, 30_000);
});
