import { describe, expect, it, vi } from "vitest";
import { createNeonFetch } from "../../src/lib/neonFetch";

const base = "https://app.example.org/api";
const data = "https://project.neon.tech/rest/v1";

describe("SwaraSanti backend selection", () => {
  it("sends signed data requests to Neon without unrelated Supabase headers", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response("[]"));
    const request = createNeonFetch(base, data, transport);
    await request(base + "/rest/v1/plays?select=id&order=id", {
      headers: { authorization: "Bearer signed-session", apikey: "unused", "X-Client-Info": "sdk" },
    });
    const [url, options] = transport.mock.calls[0];
    expect(url.toString()).toBe(data + "/plays?select=id&order=id");
    const headers = new Headers(options?.headers);
    expect(headers.get("authorization")).toBe("Bearer signed-session");
    expect(headers.has("apikey")).toBe(false);
    expect(headers.has("x-client-info")).toBe(false);
  });

  it("keeps sign-in and account requests same-origin and rejects unknown destinations", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}"));
    const request = createNeonFetch(base, data, transport);
    for (const path of ["/auth/v1/token?grant_type=password", "/functions/v1/resolve-login"]) {
      await request(base + path, { method: "POST", body: "{}" });
      expect(transport.mock.lastCall?.[0].toString()).toBe(base + path);
    }
    await expect(request("https://wrong.example.org/api/rest/v1/plays")).rejects.toThrow();
    await expect(request(base + "/functions/v1/create-transaction")).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("fails closed on missing or insecure data endpoints", () => {
    expect(() => createNeonFetch(base, "")).toThrow();
    expect(() => createNeonFetch(base, "http://external.test/rest/v1")).toThrow();
    expect(() => createNeonFetch(base, "https://user:pass@example.org")).toThrow();
  });
});
