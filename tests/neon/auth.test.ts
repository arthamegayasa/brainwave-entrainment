import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createLocalJWKSet, jwtVerify } from "jose";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";

// The only external transport stub. No real mail ever leaves the test suite.
const sendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

const issuer = "https://auth-test.example.org/api/auth/v1";
const address = () => randomUUID() + "@example.org";
const password = "synthetic secret 1";
const key = () => generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
  format: "pem", type: "pkcs8",
}).toString();

let auth: typeof import("../../server/neon/auth.ts");
function request(path: string, data?: object, token?: string) {
  const headers = new Headers({ "content-type": "application/json" });
  if (token) headers.set("authorization", "Bearer " + token);
  return auth.handleAuth(new Request(issuer + path, {
    headers, method: data ? "POST" : "GET", body: data ? JSON.stringify(data) : undefined,
  }));
}

function lastLink() {
  const mail = sendMail.mock.calls.at(-1)![0] as { to: string; text: string };
  const link = new URL(mail.text.match(/https:\/\/\S+/)![0]);
  const redeem = (origin = link.origin) => auth.handleAuth(new Request(issuer + "/verify", {
    method: "POST", headers: { origin }, body: new URLSearchParams(link.hash.slice(1)),
  }));
  return { mail, link, redeem };
}

// Exercise the browser's form submission with the actual response headers.
// Only the isolated Actions job runs this test. No requests leave the browser.
async function confirmInBrowser(link: URL) {
  const { chromium } = await import("playwright");
  const { route } = await import("../../server/neon/route.ts");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage();
    const verify = issuer + "/verify";
    const form = await route(new Request(verify));
    const body = await form.text();
    await page.route("**/*", (intercept) => {
      const req = intercept.request();
      if (req.url() === verify && req.method() === "GET") {
        return intercept.fulfill({ headers: Object.fromEntries(form.headers), body });
      }
      return intercept.fulfill({ status: 204 });
    });
    await page.goto(link.href);
    const [submission] = await Promise.all([
      page.waitForRequest(req => req.url() === verify && req.method() === "POST"),
      page.getByRole("button", { name: "Continue" }).click(),
    ]);
    const headers = await submission.allHeaders();
    const posted = submission.postData() ?? "";
    expect(new URLSearchParams(posted).get("token") === new URLSearchParams(link.hash.slice(1)).get("token")).toBe(true);
    const response = await route(new Request(verify, { method: "POST", headers, body: posted }));
    const error = response.status === 400 ? (await response.clone().json()).error_code : null;
    expect({ status: response.status, error, origin: headers.origin }).toEqual({
      status: 303, error: null, origin: link.origin,
    });
    return response;
  } finally {
    await browser.close();
  }
}

beforeAll(async () => {
  vi.stubEnv("SWARA_JWT_PRIVATE_KEY", key());
  vi.stubEnv("SWARA_JWT_ISSUER", issuer);
  vi.stubEnv("SWARA_JWT_AUDIENCE", "swara-tests");
  vi.stubEnv("SWARA_SMTP_URL", "smtps://username:fake@localhost:465");
  vi.stubEnv("SWARA_MAIL_FROM", "noreply@example.org");
  vi.stubEnv("NEON_DATABASE_URL", process.env.SWARA_AUTH_TEST_URL ?? "postgres://127.0.0.1:1/unused");
  auth = await import("../../server/neon/auth.ts");
});
afterAll(() => { vi.unstubAllEnvs(); });

it("publishes only public keys and rejects unrelated tokens and untrusted signups", async () => {
  const res = await request("/.well-known/jwks.json");
  expect(res.status).toBe(200);
  const { keys } = await res.json();
  expect(keys).toHaveLength(1);
  expect(Object.keys(keys[0]).sort()).toEqual(["alg", "e", "kid", "kty", "n", "use"]);
  expect((await request("/user", undefined, "foreign")).status).toBe(403);
  expect((await request("/signup", { email: address(), password })).ok).toBe(false);
});

const testDb = process.env.SWARA_AUTH_TEST_URL;
describe.skipIf(!testDb)("isolated PostgreSQL authentication", () => {
  beforeAll(() => {
    const db = new URL(testDb!);
    if (db.pathname !== "/swara_neon_test" || !["localhost", "127.0.0.1", "postgres"].includes(db.hostname)) {
      throw new Error("Only an isolated CI PostgreSQL service can run these tests");
    }
  });

  it("issues a scoped token, rotates refresh once, and revokes the session at logout", async () => {
    const email = address();
    const admin = auth.createAuthAdmin();
    const account = await admin.createUser({ email, password, email_confirm: true });
    expect(account.error).toBeNull();
    const id = account.data.user!.id;
    const duplicate = await admin.createUser({ email, password, email_confirm: true });
    expect(duplicate.error?.code).toBe("email_exists");
    const login = (secret: string) => request("/token?grant_type=password", { email, password: secret });
    expect((await login("wrong password")).status).toBe(400);
    const res = await login(password);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const session = await res.json();
    const keys = await (await request("/.well-known/jwks.json")).json();
    const { payload } = await jwtVerify(session.access_token, createLocalJWKSet(keys), {
      issuer, audience: "swara-tests", algorithms: ["RS256"],
    });
    expect(payload).toMatchObject({ sub: id, role: "authenticated" });
    expect(payload.exp! - payload.iat!).toBeLessThanOrEqual(300);
    expect((await auth.getUser(session.access_token)).data.user?.id).toBe(id);
    vi.stubEnv("SWARA_JWT_AUDIENCE", "another-project");
    expect((await request("/user", undefined, session.access_token)).status).toBe(403);
    vi.stubEnv("SWARA_JWT_AUDIENCE", "swara-tests");
    expect((await request("/admin/users", { email: address(), password }, session.access_token)).ok).toBe(false);
    expect(JSON.stringify(session)).not.toContain("encrypted_password");
    const refresh = () => request("/token?grant_type=refresh_token", { refresh_token: session.refresh_token });
    const attempts = await Promise.all([refresh(), refresh()]);
    expect(attempts.map(r => r.status).sort()).toEqual([200, 400]);
    const rotated = await attempts.find(r => r.ok)!.json();
    expect((await request("/logout", {}, rotated.access_token)).ok).toBe(true);
    expect((await request("/user", undefined, rotated.access_token)).status).toBe(403);
    expect((await request("/token?grant_type=refresh_token", { refresh_token: rotated.refresh_token })).ok).toBe(false);
    expect((await admin.deleteUser(id)).error).toBeNull();
  }, 15000);

  it("keeps only the changing device signed in and revokes every session on admin reset", async () => {
    const admin = auth.createAuthAdmin();
    const email = address();
    const account = await admin.createUser({ email, password, email_confirm: true });
    const id = account.data.user!.id;
    const login = async () => (await request("/token?grant_type=password", { email, password })).json();
    const first = await login();
    const second = await login();
    await auth.changeOwnPassword(first.access_token, password + "new");
    expect((await request("/user", undefined, first.access_token)).status).toBe(200);
    expect((await request("/user", undefined, second.access_token)).status).toBe(403);
    expect((await login()).access_token).toBeUndefined();
    expect((await admin.updateUserById(id, { password })).error).toBeNull();
    expect((await request("/user", undefined, first.access_token)).status).toBe(403);
    await admin.deleteUser(id);
  }, 15000);

  it("confirms a single-use email link from the browser and ignores arbitrary redirect targets", async () => {
    vi.stubEnv("VITE_NEON_ENABLED", "true");
    sendMail.mockClear();
    const email = address();
    const response = await request("/otp?redirect_to=https://elsewhere.invalid", { email });
    expect(response.status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const { mail, link, redeem } = lastLink();
    expect(mail.to).toBe(email);
    expect(link.origin + link.pathname).toBe(issuer + "/verify");
    expect(link.search).toBe("");
    for (const origin of ["null", "https://elsewhere.invalid"]) {
      expect((await redeem(origin)).status).toBe(400);
    }
    const verified = await confirmInBrowser(link);
    expect(verified.headers.get("referrer-policy")).toBe("no-referrer");
    const landing = new URL(verified.headers.get("location")!);
    expect(landing.origin).toBe(new URL(issuer).origin);
    const token = new URLSearchParams(landing.hash.slice(1)).get("access_token")!;
    const user = await auth.getUser(token);
    expect(user.data.user?.email).toBe(email);
    expect((await redeem()).status).toBe(400);
    await auth.createAuthAdmin().deleteUser(user.data.user!.id);
    expect((await request("/user", undefined, token)).status).toBe(403);
  }, 20_000);

  it("rejects a genuinely expired link even from the correct origin", async () => {
    const { pool } = await import("../../server/neon/database.ts");
    const { digest, secret } = await import("../../server/neon/sessions.ts");
    const token = secret();
    await pool.query(
      "INSERT INTO auth.magic_links(token_hash, email, expires_at) VALUES ($1, $2, now() - interval '1 second')",
      [digest(token), address()],
    );
    const result = await auth.handleAuth(new Request(issuer + "/verify", {
      method: "POST", headers: { origin: new URL(issuer).origin }, body: new URLSearchParams({ token }),
    }));
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ error_code: "otp_expired" });
  });

  it("restores magic links to the same account after removing the Clinician role", async () => {
    sendMail.mockClear();
    const { pool } = await import("../../server/neon/database.ts");
    const email = address();
    const admin = auth.createAuthAdmin();
    const { data } = await admin.createUser({ email, password, email_confirm: true });
    const id = data.user!.id;
    const promote = () => pool.query("SELECT public.complete_new_clinician($1, 'Example', 'fixture')", [id]);
    await promote();
    await request("/otp", { email });
    expect(sendMail).not.toHaveBeenCalled();
    await pool.query("SELECT public.remove_clinician_role($1, null, null)", [id]);
    await request("/otp", { email });
    expect(sendMail).toHaveBeenCalledTimes(1);
    const verified = await lastLink().redeem();
    expect(verified.status).toBe(303);
    const landing = new URL(verified.headers.get("location")!);
    const token = new URLSearchParams(landing.hash.slice(1)).get("access_token")!;
    expect((await auth.getUser(token)).data.user?.id).toBe(id);
    await request("/otp", { email });
    expect(sendMail).toHaveBeenCalledTimes(2);
    await promote();
    expect((await lastLink().redeem()).status).toBe(400);
    await admin.deleteUser(id);
  });

  it("does not create a shadow login for a managed contact or allow a banned mailbox", async () => {
    sendMail.mockClear();
    const { pool } = await import("../../server/neon/database.ts");
    const email = address();
    await request("/otp", { email });
    expect(sendMail).toHaveBeenCalledTimes(1);
    const admin = auth.createAuthAdmin();
    const patient = await admin.createUser({ email: randomUUID() + "@login.serenade.invalid", password, email_confirm: true });
    const id = patient.data.user!.id;
    await pool.query("UPDATE public.profiles SET username = $2, contact_email = $3 WHERE user_id = $1",
      [id, "test" + randomUUID().slice(0, 8), email]);
    await request("/otp", { email });
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect((await lastLink().redeem()).status).toBe(400);
    expect((await pool.query("SELECT 1 FROM auth.users WHERE email = $1", [email])).rowCount).toBe(0);
    await admin.deleteUser(id);

    const other = address();
    await request("/otp", { email: other });
    expect(sendMail).toHaveBeenCalledTimes(2);
    // Only the isolated fixture owner can ban a user. The application role cannot.
    const { Client } = await import("pg");
    const fixture = new Client({ connectionString: testDb, options: "-c role=postgres" });
    await fixture.connect();
    const banned = await fixture.query("INSERT INTO auth.users(email, banned_until) VALUES ($1, now() + interval '1 day') RETURNING id", [other])
      .finally(() => fixture.end());
    await request("/otp", { email: other });
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect((await lastLink().redeem()).status).toBe(400);
    await admin.deleteUser(banned.rows[0].id);
  });

  it("throttles repeated password attempts and refuses multiple SMTP recipients", async () => {
    const email = address();
    for (let i = 0; i < 8; i++) {
      await request("/token?grant_type=password", { email, password: "x" });
    }
    expect((await request("/token?grant_type=password", { email, password })).status).toBe(429);
    expect((await request("/otp", { email: email + "," + address() })).status).toBe(400);
  });
});
