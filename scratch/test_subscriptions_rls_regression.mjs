import assert from "node:assert/strict";
import fs from "node:fs";

console.log("=== TARGETED REGRESSION: SUBSCRIPTIONS RLS & SERVER MUTATION HARDENING ===");

const migSql = fs.readFileSync("supabase/migrations/20261209000000_subscriptions_rls_hardening.sql", "utf8");
assert.match(migSql, /ALTER TABLE public\.subscriptions ENABLE ROW LEVEL SECURITY;/i);
assert.match(migSql, /DROP POLICY IF EXISTS "Users can insert their own subscriptions" ON public\.subscriptions;/i);
assert.match(migSql, /DROP POLICY IF EXISTS "Users can update their own subscriptions" ON public\.subscriptions;/i);
console.log("PASS 1: Corrective migration 20261209000000 drops unsafe client subscription INSERT/UPDATE policies.");

for (const file of ["app/api/stripe/cancel/route.js", "app/api/stripe/reactivate/route.js"]) {
  const src = fs.readFileSync(file, "utf8");
  assert.match(src, /createAdminClient/, `${file} must import and use createAdminClient for subscription updates`);
  assert.match(src, /\.eq\("user_id",\s*user\.id\)/, `${file} must scope subscription update to authenticated user.id`);
  assert.doesNotMatch(src, /supabase\s*\.from\("subscriptions"\)\s*\.update/, `${file} must not mutate subscriptions with user RLS client`);
  console.log(`PASS 2 (${file}): Uses server-side createAdminClient scoped to verified user.id.`);
}

console.log("=== ALL TARGETED SUBSCRIPTION HARDENING REGRESSIONS PASSED ===");
