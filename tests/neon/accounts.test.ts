import { afterEach, describe, expect, it, vi } from "vitest";
import { route } from "../../server/neon/route";

const post = (name: string, body = {}) => route(new Request(
  "https://app.example.org/api/functions/v1/" + name,
  { method: "POST", body: JSON.stringify(body) },
));

afterEach(() => vi.unstubAllEnvs());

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
