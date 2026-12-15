import nodemailer from "nodemailer";
import { pool } from "./database.ts";
import { digest, issuer, secret, startSession, transaction, type Identity } from "./sessions.ts";

function mailSettings() {
  const from = process.env.SWARA_MAIL_FROM;
  const config = new URL(process.env.SWARA_SMTP_URL ?? "");
  if (!from || !["smtp:", "smtps:"].includes(config.protocol) || !config.username || !config.password) {
    throw new Error("Missing SwaraSanti mail configuration");
  }
  const secure = config.protocol === "smtps:";
  return {
    from,
    transport: nodemailer.createTransport({
      host: config.hostname, port: Number(config.port || (secure ? 465 : 587)),
      secure, requireTLS: true,
      auth: { user: decodeURIComponent(config.username), pass: decodeURIComponent(config.password) },
      disableFileAccess: true, disableUrlAccess: true,
    }),
  };
}

export async function sendLink(email: string) {
  if (email.endsWith(".invalid")) return;
  const { from, transport } = mailSettings();
  const token = secret();
  const url = issuer() + "/verify#token=" + token;
  // Match resolve-login. A former Clinician can retain a password hash
  // after removal of their managed password copy restores email sign-in.
  const stored = await pool.query(
    `INSERT INTO auth.magic_links(token_hash, email, expires_at)
       SELECT $1, $2, now() + interval '15 minutes'
       WHERE public.password_login_email($2) IS NULL AND NOT EXISTS (
         SELECT 1 FROM auth.users WHERE lower(email) = $2 AND banned_until > now()
       )`,
    [digest(token), email],
  );
  if (!stored.rowCount) return;
  try {
    await transport.sendMail({
      from, to: email, subject: "Sign in to SwaraSanti",
      text: "Open this link to sign in to SwaraSanti. It expires in 15 minutes.\n\n" + url +
        "\n\nIf you did not request this, ignore this email.",
    });
  } catch {
    await pool.query("DELETE FROM auth.magic_links WHERE token_hash = $1", [digest(token)]);
    throw new Error("Email delivery unavailable");
  }
}

// A mail scanner's GET must not consume the token. Keep it in the fragment
// until the recipient confirms, so access logs never contain the credential.
export function confirmationPage() {
  const nonce = secret();
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Sign in to SwaraSanti</title>
    <main><h1>Sign in to SwaraSanti</h1>
    <p>Continue only if you requested this link.</p>
    <form method="post" action="/api/auth/v1/verify">
    <input name="token" type="hidden"><button disabled>Continue</button></form></main>
    <script nonce="${nonce}">
    const token = new URLSearchParams(location.hash.slice(1)).get("token");
    history.replaceState(null, "", location.pathname);
    if (token) {
      document.querySelector("input").value = token;
      document.querySelector("button").disabled = false;
    }
    </script></html>`, { headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
      // A no-referrer form POST sends Origin: null and fails the issuer check.
      // The token stays in the fragment and is removed before submission.
      "referrer-policy": "same-origin",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'`,
    } });
}

export async function redeemLink(request: Request) {
  const site = new URL(issuer()).origin;
  const origin = request.headers.get("origin");
  if (origin && origin !== site) return null;
  if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return null;
  const token = new URLSearchParams(await request.text()).get("token");
  if (!token || !/^[\w-]{43}$/.test(token)) return null;
  const session = await transaction(async db => {
    const link = await db.query<{ email: string }>(
      "DELETE FROM auth.magic_links WHERE token_hash = $1 AND expires_at > now() RETURNING email",
      [digest(token)],
    );
    const email = link.rows[0]?.email;
    if (!email || email.endsWith(".invalid")) return null;
    // Create regular accounts only once they prove mailbox ownership. The
    // existing profile trigger assigns roles, never the incoming request.
    await db.query(
      `INSERT INTO auth.users(email, email_confirmed_at)
       SELECT $1, now() WHERE public.password_login_email($1) IS NULL
       ON CONFLICT DO NOTHING`, [email],
    );
    const { rows } = await db.query<Identity>(
      `UPDATE auth.users SET email_confirmed_at = coalesce(email_confirmed_at, now())
        WHERE lower(email) = $1 AND public.password_login_email($1) IS NULL
          AND (banned_until IS NULL OR banned_until <= now()) RETURNING id, email, created_at`, [email],
    );
    return rows[0] ? startSession(db, rows[0]) : null;
  });
  if (!session) return null;
  const fragment = new URLSearchParams({
    access_token: session.access_token, refresh_token: session.refresh_token,
    expires_in: String(session.expires_in), expires_at: String(session.expires_at),
    token_type: "bearer", type: "magiclink",
  });
  return new Response(null, { status: 303, headers: {
    location: site + "/#" + fragment, "cache-control": "no-store", "referrer-policy": "no-referrer",
  } });
}
