import { changeOwnPassword, handleAuth } from "./auth.ts";
import { accountClient } from "./accounts.ts";
import { installAccountRuntime } from "../../supabase/functions/_server/endpoint.ts";
import addUsernameLogin from "../../supabase/functions/add-username-login/index.ts";
import changePassword from "../../supabase/functions/change-password/index.ts";
import changeUsername from "../../supabase/functions/change-username/index.ts";
import createClinician from "../../supabase/functions/create-clinician/index.ts";
import createPatient from "../../supabase/functions/create-patient/index.ts";
import deleteAccount from "../../supabase/functions/delete-account/index.ts";
import disconnectPatient from "../../supabase/functions/disconnect-patient/index.ts";
import linkPatient from "../../supabase/functions/link-patient/index.ts";
import passwordAccessLog from "../../supabase/functions/password-access-log/index.ts";
import personalUrl from "../../supabase/functions/personal-url/index.ts";
import promoteClinician from "../../supabase/functions/promote-clinician/index.ts";
import removeClinicianRole from "../../supabase/functions/remove-clinician-role/index.ts";
import resetPassword from "../../supabase/functions/reset-password/index.ts";
import resolveLogin from "../../supabase/functions/resolve-login/index.ts";
import revealPassword from "../../supabase/functions/reveal-password/index.ts";
import setPatientLimit from "../../supabase/functions/set-patient-limit/index.ts";
import setPremiumGrant from "../../supabase/functions/set-premium-grant/index.ts";
import suggestUsername from "../../supabase/functions/suggest-username/index.ts";
import transferPatients from "../../supabase/functions/transfer-patients/index.ts";

const handlers = new Map<string, (request: Request) => Promise<Response>>([
  ["add-username-login", addUsernameLogin],
  ["change-password", changePassword],
  ["change-username", changeUsername],
  ["create-clinician", createClinician],
  ["create-patient", createPatient],
  ["delete-account", deleteAccount],
  ["disconnect-patient", disconnectPatient],
  ["link-patient", linkPatient],
  ["password-access-log", passwordAccessLog],
  ["personal-url", personalUrl],
  ["promote-clinician", promoteClinician],
  ["remove-clinician-role", removeClinicianRole],
  ["reset-password", resetPassword],
  ["resolve-login", resolveLogin],
  ["reveal-password", revealPassword],
  ["set-patient-limit", setPatientLimit],
  ["set-premium-grant", setPremiumGrant],
  ["suggest-username", suggestUsername],
  ["transfer-patients", transferPatients],
]);

installAccountRuntime({
  client: accountClient(),
  copyKey: () => process.env.PASSWORD_COPY_KEY,
  changeOwnPassword,
});

async function dispatch(request: Request) {
  if (process.env.VITE_NEON_ENABLED !== "true") return new Response(null, { status: 404 });
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/auth/v1/")) return handleAuth(request);
  const name = /^\/api\/functions\/v1\/([a-z-]+)$/.exec(url.pathname)?.[1];
  const handler = name && handlers.get(name);
  if (!handler) return new Response(null, { status: 404 });
  return handler(request);
}

export async function route(request: Request): Promise<Response> {
  try {
    const response = await dispatch(request);
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "no-referrer");
    headers.delete("Access-Control-Allow-Origin");
    return new Response(response.body, { status: response.status, headers });
  } catch {
    return Response.json({ error: "server_error" }, {
      status: 500, headers: { "Cache-Control": "no-store" },
    });
  }
}
