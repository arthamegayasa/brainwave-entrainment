import { route } from "../.neon-build/route.mjs";

export default {
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== "/api/account") return route(request);
    const path = url.searchParams.get("swara_path");
    if (!path || !/^(auth|functions)\/v1\/[a-z0-9.\/-]+$/.test(path)) {
      return new Response(null, { status: 404 });
    }
    url.pathname = "/api/" + path;
    url.searchParams.delete("swara_path");
    return route(new Request(url, request));
  },
};
