import { createHash, createPrivateKey, createPublicKey, randomBytes, randomUUID } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import type { PoolClient } from "pg";
import { pool } from "./database.ts";

const lifetime = 300;
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const secret = () => randomBytes(32).toString("base64url");

export function issuer() {
  const value = process.env.SWARA_JWT_ISSUER;
  if (!value || new URL(value).protocol !== "https:" || value !== new URL(value).origin + "/api/auth/v1") {
    throw new Error("Missing or invalid SwaraSanti issuer");
  }
  return value;
}
const audience = () => process.env.SWARA_JWT_AUDIENCE || "authenticated";

function keys() {
  const pem = process.env.SWARA_JWT_PRIVATE_KEY;
  if (!pem) throw new Error("Missing SwaraSanti signing key");
  const normalized = pem.replaceAll("\\n", "\n");
  const privateKey = createPrivateKey(normalized);
  if (privateKey.asymmetricKeyType !== "rsa" || (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error("A dedicated RSA key of at least 2048 bits is required");
  }
  const publicKey = createPublicKey(normalized);
  const kid = digest(publicKey.export({ type: "spki", format: "pem" }).toString());
  return { privateKey, publicKey, kid };
}

export function jwks() {
  const { publicKey, kid } = keys();
  return { keys: [{ ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" }] };
}

export type Identity = { id: string; email: string; created_at: Date };
export function publicUser(row: Identity) {
  return {
    id: row.id, email: row.email, created_at: row.created_at.toISOString(),
    aud: audience(), role: "authenticated", app_metadata: { provider: "email" }, user_metadata: {},
  };
}

export async function transaction<T>(run: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await run(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

async function issue(row: Identity, sessionId: string, refresh: string) {
  const { privateKey, kid } = keys();
  const now = Math.floor(Date.now() / 1000);
  const jwt = await new SignJWT({ role: "authenticated", session_id: sessionId })
    .setProtectedHeader({ alg: "RS256", typ: "JWT", kid })
    .setIssuer(issuer()).setAudience(audience()).setSubject(row.id)
    .setIssuedAt(now).setExpirationTime(now + lifetime).sign(privateKey);
  return {
    token_type: "bearer", access_token: jwt, expires_in: lifetime,
    expires_at: now + lifetime, refresh_token: refresh, user: publicUser(row),
  };
}

// The caller holds the user row lock so a simultaneous password reset
// either prevents login or revokes the newly created session.
export async function startSession(db: PoolClient, user: Identity) {
  const sessionId = randomUUID();
  const refresh = secret();
  await db.query("UPDATE auth.users SET last_sign_in_at = now() WHERE id = $1", [user.id]);
  await db.query(
    "INSERT INTO auth.sessions (id, user_id, refresh_hash, expires_at) VALUES ($1, $2, $3, now() + interval '30 days')",
    [sessionId, user.id, digest(refresh)],
  );
  return issue(user, sessionId, refresh);
}

export async function rotate(token: string) {
  if (!/^[\w-]{43}$/.test(token)) return null;
  return transaction(async db => {
    const next = secret();
    const { rows } = await db.query<Identity & { session_id: string }>(
      `UPDATE auth.sessions AS s SET refresh_hash = $2
         FROM auth.users AS u
        WHERE s.refresh_hash = $1 AND s.user_id = u.id AND s.expires_at > now()
          AND (u.banned_until IS NULL OR u.banned_until <= now())
        RETURNING s.id AS session_id, u.id, u.email, u.created_at`,
      [digest(token), digest(next)],
    );
    return rows[0] ? issue(rows[0], rows[0].session_id, next) : null;
  });
}

export async function currentSession(token: string) {
  if (!token || token.length > 4096) return null;
  const { publicKey, kid } = keys();
  const verified = await jwtVerify(token, publicKey, {
    issuer: issuer(), audience: audience(), algorithms: ["RS256"],
    requiredClaims: ["sub", "exp", "iat", "session_id"], maxTokenAge: lifetime,
  }).catch(() => null);
  if (!verified || verified.protectedHeader.kid !== kid || verified.payload.role !== "authenticated") return null;
  const { sub, session_id } = verified.payload;
  if (typeof session_id !== "string" || typeof sub !== "string") return null;
  const { rows } = await pool.query<Identity>(
    `SELECT u.id, u.email, u.created_at FROM auth.users u JOIN auth.sessions s ON u.id = s.user_id
      WHERE s.id = $1 AND s.user_id = $2 AND s.expires_at > now()
        AND (u.banned_until IS NULL OR u.banned_until <= now())`, [session_id, sub],
  );
  return rows[0] ? { user: publicUser(rows[0]), sessionId: session_id } : null;
}
