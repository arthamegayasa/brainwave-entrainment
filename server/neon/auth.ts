import { emailOf, passwordLogin } from "./credentials.ts";
import { pool } from "./database.ts";
import { confirmationPage, redeemLink, sendLink } from "./magicLinks.ts";
import { currentSession, digest, issuer, jwks, rotate } from "./sessions.ts";

export { changeOwnPassword, createAuthAdmin, getUser } from "./credentials.ts";
export { jwks };

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}
function refuse(status: number, code: string) {
  return json({ code, error_code: code, msg: "Authentication request refused" }, status);
}

// Shared across serverless instances. An atomic upsert prevents concurrent
// requests from passing a check before another request records its attempt.
async function withinLimit(key: string, limit: number) {
  const result = await pool.query<{ attempts: number }>(
    `INSERT INTO auth.rate_limits AS r(key_hash, attempts, resets_at)
       VALUES ($1, 1, now() + interval '5 minutes')
       ON CONFLICT (key_hash) DO UPDATE SET
         attempts = CASE WHEN r.resets_at <= now() THEN 1 ELSE r.attempts + 1 END,
         resets_at = CASE WHEN r.resets_at <= now() THEN excluded.resets_at ELSE r.resets_at END
       RETURNING attempts`, [digest(key)],
  );
  return result.rows[0].attempts <= limit;
}

async function authenticate(request: Request, grant: string) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(issuer()).origin) return refuse(403, "invalid_origin");
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return refuse(415, "unsupported_content_type");
  }
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== "object") return refuse(400, "bad_json");
  if (grant === "refresh_token") {
    const token = typeof input.refresh_token === "string" ? input.refresh_token : "";
    const rotated = await rotate(token);
    return rotated ? json(rotated) : refuse(400, "refresh_token_not_found");
  }
  if (grant !== "password" && grant !== "magic_link") return refuse(400, "unsupported_grant_type");
  const email = emailOf(input.email);
  if (!email) return refuse(400, "email_address_invalid");
  const ip = request.headers.get("x-vercel-forwarded-for") || "unknown";
  const magic = grant === "magic_link";
  if (!await withinLimit(grant + ":ip:" + ip, magic ? 12 : 40)
      || !await withinLimit(grant + ":email:" + email, magic ? 3 : 8)) {
    return refuse(429, "over_request_rate_limit");
  }
  await pool.query(`WITH stale AS (DELETE FROM auth.rate_limits WHERE resets_at <= now()),
                         expired AS (DELETE FROM auth.magic_links WHERE expires_at <= now())
                    DELETE FROM auth.sessions WHERE expires_at <= now()`);
  if (magic) {
    await sendLink(email);
    return json({});
  }
  const session = await passwordLogin(email, typeof input.password === "string" ? input.password : "");
  return session ? json(session) : refuse(400, "invalid_credentials");
}

export async function handleAuth(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === "GET" && path === "/api/auth/v1/.well-known/jwks.json") return json(jwks());
  if (request.method === "GET" && path === "/api/auth/v1/verify") return confirmationPage();
  if (request.method === "POST") {
    if (path === "/api/auth/v1/verify") return await redeemLink(request) ?? refuse(400, "otp_expired");
    if (path === "/api/auth/v1/otp") return authenticate(request, "magic_link");
    if (path === "/api/auth/v1/token") {
      const grant = url.searchParams.get("grant_type");
      if (grant !== "password" && grant !== "refresh_token") return refuse(400, "unsupported_grant_type");
      return authenticate(request, grant);
    }
  }
  const logout = request.method === "POST" && path === "/api/auth/v1/logout";
  if (!logout && !(request.method === "GET" && path === "/api/auth/v1/user")) return refuse(404, "not_found");
  const token = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  const current = token ? await currentSession(token) : null;
  if (!current) return refuse(403, "session_not_found");
  if (!logout) return json(current.user);
  const scope = url.searchParams.get("scope") ?? "global";
  if (!["local", "global", "others"].includes(scope)) return refuse(400, "invalid_scope");
  await pool.query(
    `DELETE FROM auth.sessions WHERE user_id = $1
      AND ($3 = 'global' OR ($3 = 'local' AND id = $2) OR ($3 = 'others' AND id <> $2))`,
    [current.user.id, current.sessionId, scope],
  );
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
