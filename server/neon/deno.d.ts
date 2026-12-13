// Legacy Edge runtime globals referenced only on the Deno execution path.
declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};
declare module "jsr:@supabase/supabase-js@2" {
  export { createClient, type SupabaseClient } from "@supabase/supabase-js";
}
