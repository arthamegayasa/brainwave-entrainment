import { build } from "esbuild";

// Deno's .ts imports and jsr: specifiers stay intact in the legacy functions.
// Resolve them once at build time for the Vercel Node function.
await build({
  entryPoints: ["server/neon/route.ts"],
  outfile: ".neon-build/route.mjs",
  platform: "node",
  format: "esm",
  bundle: true,
  packages: "external",
  alias: { "jsr:@supabase/supabase-js@2": "@supabase/supabase-js" },
  target: "node22",
});
