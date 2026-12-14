import assert from "node:assert/strict";
import {
  getSupabaseCredentials,
  extractSupabaseProjectRef,
  extractJwtProjectRef,
  isServiceRoleKeyCompatible,
} from "../lib/supabase-credentials.js";
import { resolveServiceRoleKey } from "../lib/supabase-admin.js";

function makeFakeJwt(payload) {
  const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${h}.${p}.sig`;
}

const origUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const origAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const origPub = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const origSrv = process.env.SUPABASE_SERVICE_ROLE_KEY;
const origSec = process.env.SUPABASE_SECRET_KEY;

try {
  // 1. Stale NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY + valid NEXT_PUBLIC_SUPABASE_ANON_KEY (Vercel bug scenario)
  process.env.NEXT_PUBLIC_SUPABASE_URL = " https://wdaergsaridjapfqxrdh.supabase.co ";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_valid_staging_key_12345";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_stale_old_project_99999";
  let creds = getSupabaseCredentials();
  assert.equal(creds.url, "https://wdaergsaridjapfqxrdh.supabase.co");
  assert.equal(creds.anonKey, "sb_publishable_valid_staging_key_12345");
  assert.equal(creds.isPlaceholder, false);

  // 2. Local .env.local setup: only NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY set
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_local_staging_only_123";
  creds = getSupabaseCredentials();
  assert.equal(creds.anonKey, "sb_publishable_local_staging_only_123");
  assert.equal(creds.isPlaceholder, false);

  // 3. Cross-project JWT rejection in ANON falls back cleanly to compatible PUBLISHABLE
  const wrongRefJwt = makeFakeJwt({ iss: "supabase", ref: "wrongoldprojectref", role: "anon" });
  const rightRefJwt = makeFakeJwt({ iss: "supabase", ref: "wdaergsaridjapfqxrdh", role: "anon" });
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = wrongRefJwt;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = rightRefJwt;
  creds = getSupabaseCredentials();
  assert.equal(creds.anonKey, rightRefJwt);
  assert.equal(creds.isPlaceholder, false);

  // 4. Single wrong-project JWT only -> treated as incompatible/placeholder
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = wrongRefJwt;
  creds = getSupabaseCredentials();
  assert.equal(creds.isPlaceholder, true);

  // 5. Server-side resolveServiceRoleKey rejects stale SUPABASE_SECRET_KEY fallback, anon JWTs, and sb_publishable_
  process.env.SUPABASE_SECRET_KEY = "sb_secret_stale_integration_override_123";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_publishable_wrong_key_type_123";
  assert.equal(resolveServiceRoleKey("https://wdaergsaridjapfqxrdh.supabase.co"), "");
  process.env.SUPABASE_SERVICE_ROLE_KEY = rightRefJwt; // anon role JWT must be rejected
  assert.equal(resolveServiceRoleKey("https://wdaergsaridjapfqxrdh.supabase.co"), "");
  const wrongRefSrvJwt = makeFakeJwt({ iss: "supabase", ref: "wrongoldprojectref", role: "service_role" });
  process.env.SUPABASE_SERVICE_ROLE_KEY = wrongRefSrvJwt;
  assert.equal(resolveServiceRoleKey("https://wdaergsaridjapfqxrdh.supabase.co"), "");

  // 6. Valid staging sb_secret_ or staging service_role JWT succeeds and strips newlines/quotes
  process.env.SUPABASE_SERVICE_ROLE_KEY = ' "sb_secret_valid_staging_service_key_abc"\n';
  assert.equal(
    resolveServiceRoleKey("https://wdaergsaridjapfqxrdh.supabase.co"),
    "sb_secret_valid_staging_service_key_abc"
  );
  const rightRefSrvJwt = makeFakeJwt({ iss: "supabase", ref: "wdaergsaridjapfqxrdh", role: "service_role" });
  assert.equal(isServiceRoleKeyCompatible(rightRefSrvJwt, "wdaergsaridjapfqxrdh"), true);

  assert.equal(extractSupabaseProjectRef("https://wdaergsaridjapfqxrdh.supabase.co"), "wdaergsaridjapfqxrdh");
  assert.equal(extractJwtProjectRef(rightRefJwt), "wdaergsaridjapfqxrdh");

  console.log("PASS: All client & server Supabase credential resolution tests passed (6/6).");
} finally {
  if (origUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = origUrl;
  if (origAnon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = origAnon;
  if (origPub === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY; else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = origPub;
  if (origSrv === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = origSrv;
  if (origSec === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = origSec;
}
