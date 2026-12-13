import { compare, hash } from "bcryptjs";
import { PASSWORD_MIN_LENGTH } from "../../supabase/functions/_shared/accountRules.ts";
import { pool } from "./database.ts";
import { currentSession, publicUser, startSession, transaction, type Identity } from "./sessions.ts";

export function emailOf(value: unknown) {
  if (typeof value !== "string") return "";
  const email = value.trim().toLowerCase();
  // Require one mailbox, never a display name, header, or recipient list.
  return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)
    ? email : "";
}

function validPassword(password: string) {
  return password.length >= PASSWORD_MIN_LENGTH && Buffer.byteLength(password) <= 72;
}

export async function passwordLogin(email: string, password: string) {
  if (!email || !validPassword(password)) return null;
  const { rows } = await pool.query<{ encrypted_password: string; id: string }>(
    `SELECT id, encrypted_password FROM auth.users
      WHERE lower(email) = $1 AND email_confirmed_at IS NOT NULL
        AND (banned_until IS NULL OR banned_until <= now())`, [email],
  );
  const account = rows[0];
  if (!account?.encrypted_password) {
    await hash(password, 10);
    return null;
  }
  if (!await compare(password, account.encrypted_password)) return null;
  return transaction(async db => {
    // Recheck under lock. A simultaneous password reset either prevents
    // this session from starting or revokes it after the insert.
    const result = await db.query<Identity>(
      `SELECT id, email, created_at FROM auth.users
        WHERE id = $1 AND lower(email) = $2 AND encrypted_password = $3
          AND email_confirmed_at IS NOT NULL AND (banned_until IS NULL OR banned_until <= now())
        FOR UPDATE`, [account.id, email, account.encrypted_password],
    );
    return result.rows[0] ? startSession(db, result.rows[0]) : null;
  });
}

type Credentials = { email?: string; password: string; email_confirm?: boolean };

async function savePassword(id: string, input: Credentials, keepSession?: string) {
  const email = input.email === undefined ? null : emailOf(input.email);
  if (email === "" || !validPassword(input.password)) throw new Error("Invalid credentials");
  const encrypted = await hash(input.password, 12);
  return transaction(async db => {
    const previous = await db.query<Identity>("SELECT email FROM auth.users WHERE id = $1 FOR UPDATE", [id]);
    if (!previous.rowCount) throw new Error("Account not found");
    if (keepSession) {
      const active = await db.query(
        "SELECT id FROM auth.sessions WHERE id = $1 AND user_id = $2 AND expires_at > now() FOR UPDATE",
        [keepSession, id],
      );
      if (!active.rowCount) throw new Error("Session expired");
    }
    const user = await db.query<Identity>(
      `UPDATE auth.users SET encrypted_password = $2, email = coalesce($3, email), updated_at = now()
        WHERE id = $1 RETURNING id, email, created_at`, [id, encrypted, email],
    );
    await db.query(
      "DELETE FROM auth.sessions WHERE user_id = $1 AND id IS DISTINCT FROM $2::uuid", [id, keepSession ?? null],
    );
    await db.query("DELETE FROM auth.magic_links WHERE lower(email) IN (lower($1), lower($2))",
      [previous.rows[0].email, user.rows[0].email]);
    return user.rows[0];
  });
}

// Only the authorized change-password function can call this after persisting
// any required account copy. The public Auth route cannot update credentials.
export async function changeOwnPassword(token: string, password: string) {
  const current = await currentSession(token);
  if (!current) throw new Error("Session expired");
  await savePassword(current.user.id, { password }, current.sessionId);
}

function failure(code: string) {
  return { data: { user: null }, error: { code, message: "Account operation failed" } };
}

export async function getUser(token: string) {
  const current = await currentSession(token);
  return current ? { data: { user: current.user }, error: null } : failure("session_not_found");
}

async function adminResult(run: () => Promise<Identity | undefined>) {
  try {
    const row = await run();
    return row ? { data: { user: publicUser(row) }, error: null } : failure("user_not_found");
  } catch (error) {
    return failure((error as { code?: string }).code === "23505" ? "email_exists" : "server_error");
  }
}

// Injected only into server-side account functions. No admin REST routes.
export function createAuthAdmin() {
  return {
    createUser(input: Credentials) {
      return adminResult(async () => {
        const email = emailOf(input.email);
        if (!email || !input.email_confirm || !validPassword(input.password)) throw new Error("Invalid account");
        const { rows } = await pool.query<Identity>(
          `INSERT INTO auth.users(email, encrypted_password, email_confirmed_at)
           VALUES ($1, $2, now()) RETURNING id, email, created_at`, [email, await hash(input.password, 12)],
        );
        return rows[0];
      });
    },
    updateUserById(id: string, input: Credentials) {
      return adminResult(() => savePassword(id, input));
    },
    getUserById(id: string) {
      return adminResult(async () => (await pool.query<Identity>(
        "SELECT id, email, created_at FROM auth.users WHERE id = $1", [id],
      )).rows[0]);
    },
    deleteUser(id: string) {
      return adminResult(async () => (await pool.query<Identity>(
        "DELETE FROM auth.users WHERE id = $1 RETURNING id, email, created_at", [id],
      )).rows[0]);
    },
  };
}
