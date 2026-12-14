import assert from "node:assert/strict";
import {
  getSupabaseCredentials,
  extractSupabaseProjectRef,
  extractJwtProjectRef,
} from "../lib/supabase-credentials.js";

function makeFakeJwt(payload) {
  const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${h}.${p}.sig`;
}

const origUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const origAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const origPub = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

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

  // 4. Single wrong-project JWT only -> treated as incompatible/placeholder (fail closed to mock vs wrong project)
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = wrongRefJwt;
  creds = getSupabaseCredentials();
  assert.equal(creds.isPlaceholder, true);

  assert.equal(extractSupabaseProjectRef("https://wdaergsaridjapfqxrdh.supabase.co"), "wdaergsaridjapfqxrdh");
  assert.equal(extractJwtProjectRef(rightRefJwt), "wdaergsaridjapfqxrdh");

  console.log("PASS: All Supabase credential resolution & project-ref safety tests passed (4/4).");
} finally {
  if (origUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = origUrl;
  if (origAnon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = origAnon;
  if (origPub === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY; else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = origPub;
}
