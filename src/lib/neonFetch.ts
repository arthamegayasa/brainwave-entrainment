// Keep GoTrue-compatible authentication and account calls same-origin. Only
// authenticated PostgREST traffic goes to the configured Neon Data API.
export function createNeonFetch(base: string, endpoint: string, transport = fetch): typeof fetch {
  const api = new URL(endpoint);
  const origin = new URL(base);
  if (api.protocol !== "https:" || !api.hostname.endsWith(".neon.tech") ||
      api.username || api.password || api.search || api.hash) {
    throw new Error("Invalid Neon Data API URL");
  }
  const dataRoot = api.href.replace(/\/+$/, "");
  return async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.origin !== origin.origin || !url.pathname.startsWith(origin.pathname + "/")) {
      throw new Error("Unexpected backend origin");
    }
    const path = url.pathname.slice(origin.pathname.length);
    if (path.startsWith("/rest/v1/")) {
      const headers = new Headers(options?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.delete("apikey");
      headers.delete("x-client-info");
      const target = dataRoot + path.slice("/rest/v1".length) + url.search;
      const request = input instanceof Request ? new Request(target, input) : target;
      return transport(request, { ...options, headers, redirect: "error", credentials: "omit" });
    }
    if (!path.startsWith("/auth/v1/") && !path.startsWith("/functions/v1/")) {
      throw new Error("Unsupported backend route");
    }
    if (path === "/functions/v1/create-transaction") throw new Error("Checkout unavailable");
    return transport(input, { ...options, redirect: "error" });
  };
}
