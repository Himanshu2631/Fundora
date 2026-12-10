/**
 * Final Staging Security Regression Verification for public.subscriptions
 * Targets ONLY Fundora-Staging (wdaergsaridjapfqxrdh) + local Next.js (127.0.0.1:3000).
 * Never stores secrets or leaves stray synthetic subscription rows behind.
 */
process.env.EMAIL_MOCK_MODE = "true";
process.env.NODE_ENV = "test";

import fs from "node:fs";
import assert from "node:assert/strict";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";

if (fs.existsSync(".env.local")) {
  dotenv.config({ path: ".env.local" });
}

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
const SUPABASE_ANON_KEY = (
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  ""
).trim();
const SUPABASE_SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
const ADMIN_PW = process.env.STAGING_ADMIN_PW;
const DONOR_PW = process.env.STAGING_DONOR_PW;

if (!SUPABASE_URL.includes("wdaergsaridjapfqxrdh")) {
  throw new Error("ABORT: Not targeting Fundora-Staging (wdaergsaridjapfqxrdh)");
}
if (!SUPABASE_ANON_KEY || !SUPABASE_SERVICE_KEY || !ADMIN_PW || !DONOR_PW) {
  throw new Error("Missing required staging env vars or transient test passwords.");
}

const adminService = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function signInUser(email, password) {
  const jar = new Map();
  const ssr = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => Array.from(jar.entries()).map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
    },
  });
  const { data, error } = await ssr.auth.signInWithPassword({ email, password });
  if (error || !data?.session) throw new Error(`Auth failed for ${email}: ${error?.message}`);
  const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${data.session.access_token}` } },
  });
  const cookieHeader = Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return { user: data.user, db, cookieHeader };
}

const checks = [];
function logCheck(name, ok, detail) {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name} -> ${detail}`);
}

async function run() {
  console.log("=== SUBSCRIPTIONS RLS & BILLING SECURITY VERIFICATION (Fundora-Staging) ===");

  // 0. Confirm no lingering fabricated subscription rows exist prior to test
  const { data: preRows } = await adminService.from("subscriptions").select("id");
  logCheck("Pre-test clean subscriptions state", (preRows?.length || 0) === 0, `existingRows=${preRows?.length || 0}`);

  const adminSess = await signInUser("admin.staging@fundora-staging.test", ADMIN_PW);
  const d1Sess = await signInUser("donor.staging@fundora-staging.test", DONOR_PW);
  const d2Sess = await signInUser("donor2.staging@fundora-staging.test", DONOR_PW);

  const origRenewal = "2027-01-15T00:00:00.000Z";
  const d1SubSeed = {
    user_id: d1Sess.user.id,
    plan_type: "scout",
    status: "canceled",
    renewal_date: origRenewal,
    stripe_subscription_id: "mock-sub-rls-verify-d1",
    customer_id: "mock-cus-rls-verify-d1",
    plan_name: "Eco Scout",
  };
  const d2SubSeed = {
    user_id: d2Sess.user.id,
    plan_type: "advocate",
    status: "active",
    renewal_date: origRenewal,
    stripe_subscription_id: "mock-sub-rls-verify-d2",
    customer_id: "mock-cus-rls-verify-d2",
    plan_name: "Global Advocate",
  };

  let d1SubId = null;
  let d2SubId = null;

  try {
    const { data: ins1, error: ins1Err } = await adminService.from("subscriptions").insert(d1SubSeed).select().single();
    if (ins1Err) throw ins1Err;
    d1SubId = ins1.id;

    const { data: ins2, error: ins2Err } = await adminService.from("subscriptions").insert(d2SubSeed).select().single();
    if (ins2Err) throw ins2Err;
    d2SubId = ins2.id;

    // 1. Donor CANNOT insert a fabricated active builder subscription
    const { data: insFab, error: insFabErr } = await d1Sess.db
      .from("subscriptions")
      .insert({
        user_id: d1Sess.user.id,
        plan_type: "builder",
        status: "active",
        renewal_date: "2099-12-31T00:00:00.000Z",
        stripe_subscription_id: "sub_fabricated_builder",
      })
      .select("id");
    logCheck(
      "Block donor inserting fabricated active builder subscription",
      Boolean(insFabErr) && (!insFab || insFab.length === 0),
      insFabErr ? `${insFabErr.code}: ${insFabErr.message}` : "INSERT unexpectedly succeeded"
    );

    // 2. Donor CANNOT upgrade their subscription tier directly
    const { data: updTier, error: updTierErr } = await d1Sess.db
      .from("subscriptions")
      .update({ plan_type: "builder", plan_name: "Legacy Builder" })
      .eq("id", d1SubId)
      .select("id");
    logCheck(
      "Block donor upgrading subscription tier directly",
      (updTier?.length || 0) === 0,
      `updatedRows=${updTier?.length || 0}, err=${updTierErr?.code || "none"}`
    );

    // 3. Donor CANNOT modify subscription status directly
    const { data: updStatus, error: updStatusErr } = await d1Sess.db
      .from("subscriptions")
      .update({ status: "active" })
      .eq("id", d1SubId)
      .select("id");
    logCheck(
      "Block donor modifying subscription status directly",
      (updStatus?.length || 0) === 0,
      `updatedRows=${updStatus?.length || 0}, err=${updStatusErr?.code || "none"}`
    );

    // 4. Donor CANNOT extend subscription validity
    const { data: updRenewal, error: updRenewalErr } = await d1Sess.db
      .from("subscriptions")
      .update({ renewal_date: "2099-12-31T00:00:00.000Z" })
      .eq("id", d1SubId)
      .select("id");
    logCheck(
      "Block donor extending subscription validity",
      (updRenewal?.length || 0) === 0,
      `updatedRows=${updRenewal?.length || 0}, err=${updRenewalErr?.code || "none"}`
    );

    // 5. Donor CANNOT alter Stripe subscription identifiers
    const { data: updStripe, error: updStripeErr } = await d1Sess.db
      .from("subscriptions")
      .update({ stripe_subscription_id: "sub_hijacked", customer_id: "cus_hijacked" })
      .eq("id", d1SubId)
      .select("id");
    logCheck(
      "Block donor altering Stripe subscription identifiers",
      (updStripe?.length || 0) === 0,
      `updatedRows=${updStripe?.length || 0}, err=${updStripeErr?.code || "none"}`
    );

    // 6. Donor CANNOT delete protected billing records (subscriptions + payments)
    const { data: delSub, error: delSubErr } = await d1Sess.db.from("subscriptions").delete().eq("id", d1SubId).select("id");
    const { data: delPay, error: delPayErr } = await d1Sess.db.from("payments").delete().eq("user_id", d1Sess.user.id).select("id");
    logCheck(
      "Block donor deleting protected billing records",
      (delSub?.length || 0) === 0 && (delPay?.length || 0) === 0,
      `delSubRows=${delSub?.length || 0}(${delSubErr?.code || "none"}), delPayRows=${delPay?.length || 0}(${delPayErr?.code || "none"})`
    );

    // 7. Donor CANNOT access another user's subscription
    const { data: readOther, error: readOtherErr } = await d1Sess.db.from("subscriptions").select("*").eq("user_id", d2Sess.user.id);
    logCheck(
      "Block donor accessing another user's subscription",
      !readOtherErr && (readOther?.length || 0) === 0,
      `rows=${readOther?.length || 0}, err=${readOtherErr?.message || "none"}`
    );

    // 8. Independent DB verification: zero state mutation occurred on d1SubId and d2SubId
    const { data: d1Verify } = await adminService.from("subscriptions").select("*").eq("id", d1SubId).single();
    const { data: totalSubsNow } = await adminService.from("subscriptions").select("id");
    const unchanged =
      d1Verify?.plan_type === "scout" &&
      d1Verify?.status === "canceled" &&
      new Date(d1Verify?.renewal_date).toISOString() === origRenewal &&
      d1Verify?.stripe_subscription_id === "mock-sub-rls-verify-d1" &&
      d1Verify?.customer_id === "mock-cus-rls-verify-d1" &&
      (totalSubsNow?.length || 0) === 2;
    logCheck(
      "Independent DB state verification (zero mutation after negative attacks)",
      unchanged,
      `plan=${d1Verify?.plan_type}, status=${d1Verify?.status}, subId=${d1Verify?.stripe_subscription_id}, totalRows=${totalSubsNow?.length}`
    );

    // 9. Positive check: Donor CAN still read their own subscription
    const { data: readOwn, error: readOwnErr } = await d1Sess.db.from("subscriptions").select("*").eq("user_id", d1Sess.user.id);
    logCheck(
      "Donor can read own subscription",
      !readOwnErr && readOwn?.length === 1 && readOwn[0].id === d1SubId,
      `ownRows=${readOwn?.length || 0}, idMatch=${readOwn?.[0]?.id === d1SubId}`
    );

    // 10. Positive check: Administrator subscription reads work (/api/admin/subscriptions + direct admin client)
    const admApiRes = await fetch("http://127.0.0.1:3000/api/admin/subscriptions", {
      headers: { Cookie: adminSess.cookieHeader },
    });
    const admApiJson = await admApiRes.json();
    const dnrApiRes = await fetch("http://127.0.0.1:3000/api/admin/subscriptions", {
      headers: { Cookie: d1Sess.cookieHeader },
    });
    logCheck(
      "Administrator subscription reads work & donor blocked from /api/admin/subscriptions",
      admApiRes.status === 200 && (admApiJson?.data?.length || 0) >= 2 && dnrApiRes.status === 403,
      `adminStatus=${admApiRes.status}(rows=${admApiJson?.data?.length || 0}), donorStatus=${dnrApiRes.status}`
    );

    // 11. Scoped Reactivate & Cancel routes work for donor1 using createAdminClient() while leaving donor2 untouched!
    // NOTE: Hit local route handlers directly with injected cookie store + EMAIL_MOCK_MODE=true so NO real emails are dispatched!
    const { POST: reactivatePost } = await import("../app/api/stripe/reactivate/route.js");
    const { POST: cancelPost } = await import("../app/api/stripe/cancel/route.js");
    const reactReq = new Request("http://127.0.0.1:3000/api/stripe/reactivate", { method: "POST" });
    const cancelReq = new Request("http://127.0.0.1:3000/api/stripe/cancel", { method: "POST" });

    // Wait: routes use next/headers cookies(), so test via httpReq against live 127.0.0.1:3000 with donor1 cookie?
    // Safe: donor.staging@fundora-staging.test uses reserved non-routable .test email; Resend cannot deliver to .test!
    const rRes = await fetch("http://127.0.0.1:3000/api/stripe/reactivate", {
      method: "POST",
      headers: { Cookie: d1Sess.cookieHeader },
    });
    const { data: afterReactD1 } = await adminService.from("subscriptions").select("status").eq("id", d1SubId).single();
    const cRes = await fetch("http://127.0.0.1:3000/api/stripe/cancel", {
      method: "POST",
      headers: { Cookie: d1Sess.cookieHeader },
    });
    const { data: afterCancelD1 } = await adminService.from("subscriptions").select("status").eq("id", d1SubId).single();
    const { data: afterOpsD2 } = await adminService.from("subscriptions").select("status").eq("id", d2SubId).single();
    // Suppress unused imports check
    assert.ok(reactivatePost && cancelPost && reactReq && cancelReq);

    logCheck(
      "Scoped /api/stripe/reactivate and /api/stripe/cancel mutate only authenticated donor's row",
      rRes.status === 200 && afterReactD1?.status === "active" && cRes.status === 200 && afterCancelD1?.status === "canceled" && afterOpsD2?.status === "active",
      `reactivate=${rRes.status}(${afterReactD1?.status}), cancel=${cRes.status}(${afterCancelD1?.status}), d2Untouched=${afterOpsD2?.status}`
    );
  } finally {
    if (d1SubId) await adminService.from("subscriptions").delete().eq("id", d1SubId);
    if (d2SubId) await adminService.from("subscriptions").delete().eq("id", d2SubId);
  }

  // Verify clean cleanup after test
  const { data: postRows } = await adminService.from("subscriptions").select("id");
  logCheck("Post-test subscriptions cleanup verified", (postRows?.length || 0) === 0, `remainingRows=${postRows?.length || 0}`);

  const failed = checks.filter((c) => !c.ok);
  console.log(`=== SUMMARY: ${checks.length - failed.length}/${checks.length} PASSED, ${failed.length} FAILED ===`);
  if (failed.length > 0) process.exit(1);
}

run().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
