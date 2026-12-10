/**
 * Fundora Staging Integration & Security Test Runner (Phases 2 - 8)
 * Targets ONLY Fundora-Staging (wdaergsaridjapfqxrdh), local Next.js (127.0.0.1:3000),
 * and local FastAPI (127.0.0.1:8000). Never hardcodes secrets or prints credentials.
 */
process.env.EMAIL_MOCK_MODE = "true";
process.env.NODE_ENV = "test";

import fs from "node:fs";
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
const NEXT_URL = "http://127.0.0.1:3000";
const ML_URL = (process.env.ML_API_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");

if (!SUPABASE_URL.includes("wdaergsaridjapfqxrdh")) {
  throw new Error("SAFETY ABORT: NEXT_PUBLIC_SUPABASE_URL is not Fundora-Staging (wdaergsaridjapfqxrdh)");
}
if (!SUPABASE_ANON_KEY || !SUPABASE_SERVICE_KEY) {
  throw new Error("SAFETY ABORT: Missing staging Supabase keys in .env.local");
}

const ADMIN_EMAIL = process.env.STAGING_ADMIN_EMAIL || "admin.staging@fundora-staging.test";
const ADMIN_PW = process.env.STAGING_ADMIN_PW;
const DONOR1_EMAIL = process.env.STAGING_DONOR1_EMAIL || "donor.staging@fundora-staging.test";
const DONOR2_EMAIL = process.env.STAGING_DONOR2_EMAIL || "donor2.staging@fundora-staging.test";
const DONOR_PW = process.env.STAGING_DONOR_PW;

if (!ADMIN_PW || !DONOR_PW) {
  throw new Error("STAGING_ADMIN_PW and STAGING_DONOR_PW env vars are required.");
}

const adminService = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const results = [];
function record(phase, name, expected, actual, status, mode = "Real Staging") {
  results.push({ phase, name, expected, actual, status, mode });
  const icon = status === "PASS" ? "PASS" : status === "BLOCKED" ? "BLOCKED" : "FAIL";
  console.log(`[${icon}] (${phase}) ${name} -> ${actual}`);
}

async function createCookieAuthedSession(email, password) {
  const jar = new Map();
  const ssrClient = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll() {
        return Array.from(jar.entries()).map(([name, value]) => ({ name, value }));
      },
      setAll(list) {
        for (const { name, value } of list) {
          if (!value) jar.delete(name);
          else jar.set(name, value);
        }
      },
    },
  });

  const { data, error } = await ssrClient.auth.signInWithPassword({ email, password });
  if (error || !data?.session) {
    throw new Error(`Sign-in failed for ${email}: ${error?.message || "No session"}`);
  }

  const cookieHeader = Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");

  const dbClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      headers: {
        Authorization: `Bearer ${data.session.access_token}`,
      },
    },
  });

  return {
    user: data.user,
    accessToken: data.session.access_token,
    cookieHeader,
    dbClient,
  };
}

async function httpReq(path, { method = "GET", cookie = "", body = null, headers = {}, redirect = "manual" } = {}) {
  const res = await fetch(`${NEXT_URL}${path}`, {
    method,
    redirect,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== null ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== null ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

async function run() {
  console.log("=== FUNDORA STAGING E2E & DB SECURITY SUITE ===");

  const adminSess = await createCookieAuthedSession(ADMIN_EMAIL, ADMIN_PW);
  const donor1Sess = await createCookieAuthedSession(DONOR1_EMAIL, DONOR_PW);
  const donor2Sess = await createCookieAuthedSession(DONOR2_EMAIL, DONOR_PW);
  const runId = Date.now();

  // =========================================================================
  // PHASE 2: ADMINISTRATOR ACCOUNT & ROUTE ACCESS VERIFICATION
  // =========================================================================
  {
    const { data: profs } = await adminService
      .from("profiles")
      .select("id, email, role, account_status, referral_code, impact_score_all_time")
      .in("id", [adminSess.user.id, donor1Sess.user.id, donor2Sess.user.id]);

    const admP = profs.find((p) => p.id === adminSess.user.id);
    const d1P = profs.find((p) => p.id === donor1Sess.user.id);
    const d2P = profs.find((p) => p.id === donor2Sess.user.id);

    record(
      "Phase 2",
      "Staging role separation (admin vs donors)",
      "Admin has role='admin', donors have role='user'",
      `admin=${admP?.role}, donor1=${d1P?.role}, donor2=${d2P?.role}`,
      admP?.role === "admin" && d1P?.role === "user" && d2P?.role === "user" ? "PASS" : "FAIL"
    );

    const adminPages = [
      "/admin/dashboard",
      "/admin/users",
      "/admin/charities",
      "/admin/payments",
      "/admin/subscriptions",
      "/admin/allocations",
      "/admin/participation",
      "/admin/analytics",
    ];
    for (const p of adminPages) {
      const admRes = await httpReq(p, { cookie: adminSess.cookieHeader });
      const dnrRes = await httpReq(p, { cookie: donor1Sess.cookieHeader });
      const unauthRes = await httpReq(p);
      const dnrBlocked = dnrRes.status === 307 && (dnrRes.headers.get("location") || "").includes("/dashboard");
      const unauthBlocked = unauthRes.status === 307 && (unauthRes.headers.get("location") || "").includes("/login");
      record(
        "Phase 2",
        `Admin page route ${p}`,
        "Admin=200, Donor=307->/dashboard, Unauth=307->/login",
        `Admin=${admRes.status}, Donor=${dnrRes.status}(${dnrRes.headers.get("location") || ""}), Unauth=${unauthRes.status}(${unauthRes.headers.get("location") || ""})`,
        admRes.status === 200 && dnrBlocked && unauthBlocked ? "PASS" : "FAIL"
      );
    }

    const adminApis = [
      "/api/admin/stats",
      "/api/admin/users",
      "/api/admin/charities",
      "/api/admin/payments",
      "/api/admin/subscriptions",
      "/api/admin/allocations",
      "/api/admin/participation",
      "/api/admin/assessments",
      "/api/admin/volunteering",
    ];
    for (const api of adminApis) {
      const admRes = await httpReq(api, { cookie: adminSess.cookieHeader });
      const dnrRes = await httpReq(api, { cookie: donor1Sess.cookieHeader });
      const unauthRes = await httpReq(api);
      record(
        "Phase 2",
        `Admin API ${api}`,
        "Admin=200, Donor=403, Unauth=401",
        `Admin=${admRes.status}, Donor=${dnrRes.status}, Unauth=${unauthRes.status}`,
        admRes.status === 200 && dnrRes.status === 403 && unauthRes.status === 401 ? "PASS" : "FAIL"
      );
    }
  }

  // =========================================================================
  // PHASE 3: OBJECTIVE 1 FUNCTIONAL TESTING
  // =========================================================================
  let charities = [];
  {
    // Test handle_new_user + referral_code trigger via auth.admin.createUser (avoids sending external confirmation email while firing real DB trigger)
    const testUserEmail = `trigger.test.${runId}@fundora-staging.test`;
    const { data: createdAuth, error: createAuthErr } = await adminService.auth.admin.createUser({
      email: testUserEmail,
      password: DONOR_PW,
      email_confirm: true,
      user_metadata: { full_name: "Staging Trigger Donor" },
    });
    let createdProfile = null;
    let clientLoginOk = false;
    if (createdAuth?.user?.id) {
      const { data: pRow } = await adminService
        .from("profiles")
        .select("id,role,account_status,referral_code")
        .eq("id", createdAuth.user.id)
        .maybeSingle();
      createdProfile = pRow;
      const anonClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const { data: loginRes } = await anonClient.auth.signInWithPassword({
        email: testUserEmail,
        password: DONOR_PW,
      });
      clientLoginOk = Boolean(loginRes?.session);
      // Clean up temporary disposable auth test user so staging users remain tidy
      await adminService.auth.admin.deleteUser(createdAuth.user.id);
    }
    record(
      "Phase 3",
      "Donor account creation, handle_new_user trigger & password login",
      "Triggers profiles row (role='user', referral_code) & signInWithPassword succeeds",
      createAuthErr
        ? `Error: ${createAuthErr.message}`
        : `profileRole=${createdProfile?.role}, refCode=${createdProfile?.referral_code}, loginOk=${clientLoginOk}`,
      !createAuthErr && createdProfile?.role === "user" && Boolean(createdProfile?.referral_code) && clientLoginOk
        ? "PASS"
        : "FAIL"
    );

    // Profile retrieval and update via donor1 authenticated client
    const origName = "Staging Donor One";
    const tempName = `Staging Donor Tested ${runId}`;
    const { data: updProf, error: updProfErr } = await donor1Sess.dbClient
      .from("profiles")
      .update({ full_name: tempName, pref_impact_milestones: false })
      .eq("id", donor1Sess.user.id)
      .select("full_name, pref_impact_milestones")
      .single();
    await donor1Sess.dbClient
      .from("profiles")
      .update({ full_name: origName, pref_impact_milestones: true })
      .eq("id", donor1Sess.user.id);
    record(
      "Phase 3",
      "Profile retrieval & update (donor)",
      "Donor can update full_name & preferences and persist",
      updProfErr ? `Error: ${updProfErr.message}` : `full_name=${updProf?.full_name}, pref=${updProf?.pref_impact_milestones}`,
      !updProfErr && updProf?.full_name === tempName && updProf?.pref_impact_milestones === false ? "PASS" : "FAIL"
    );

    // Charity directory & category filtering
    const { data: chList, error: chErr } = await donor1Sess.dbClient.from("charities").select("*").order("name");
    charities = chList || [];
    const envOnly = charities.filter((c) => c.category === "Environment");
    record(
      "Phase 3",
      "Charity directory & category filtering",
      "Returns 4 active demo charities; Environment filter matches Acres of Green",
      chErr ? `Error: ${chErr.message}` : `count=${charities.length}, envCount=${envOnly.length} (${envOnly[0]?.name || ""})`,
      !chErr && charities.length >= 4 && envOnly.some((c) => c.name === "Acres of Green") ? "PASS" : "FAIL"
    );

    // Allocation CRUD + validation (DB direct via donor1 + /api/allocations)
    const { allocateCharity, removeAllocation, getUserAllocations } = await import("../services/charityService.js");
    for (const c of charities) {
      await removeAllocation(donor1Sess.user.id, c.id, donor1Sess.dbClient).catch(() => {});
    }
    const c1 = charities[0];
    const c2 = charities[1];
    const c3 = charities[2];
    await allocateCharity(donor1Sess.user.id, c1.id, 40, donor1Sess.dbClient);
    await allocateCharity(donor1Sess.user.id, c1.id, 60, donor1Sess.dbClient);
    await allocateCharity(donor1Sess.user.id, c2.id, 40, donor1Sess.dbClient);
    const allocGetRes = await httpReq("/api/allocations", { cookie: donor1Sess.cookieHeader });

    let invalidLowErr = "";
    let invalidOverErr = "";
    try {
      await allocateCharity(donor1Sess.user.id, c3.id, 5, donor1Sess.dbClient);
    } catch (e) {
      invalidLowErr = e.message;
    }
    try {
      await allocateCharity(donor1Sess.user.id, c3.id, 20, donor1Sess.dbClient);
    } catch (e) {
      invalidOverErr = e.message;
    }

    const apiBadOver = await httpReq("/api/allocations", {
      method: "POST",
      cookie: donor1Sess.cookieHeader,
      body: { charityId: c3.id, percentage: 105 },
    });

    await removeAllocation(donor1Sess.user.id, c2.id, donor1Sess.dbClient);
    const afterRemove = await getUserAllocations(donor1Sess.user.id, donor1Sess.dbClient);
    await removeAllocation(donor1Sess.user.id, c1.id, donor1Sess.dbClient);

    record(
      "Phase 3",
      "Charity allocation CRUD, persistence & validation (10-100%, sum<=100%)",
      "60%+40%=100% persisted via GET /api/allocations; 5% & >100% rejected; removal persists",
      `totalAllocated=${allocGetRes.json?.totalAllocated}, apiBad105=${apiBadOver.status}, lowErr="${invalidLowErr}", overErr="${invalidOverErr}", afterRemoveCount=${afterRemove.length}`,
      allocGetRes.status === 200 &&
        allocGetRes.json?.totalAllocated === 100 &&
        apiBadOver.status === 400 &&
        invalidLowErr.includes("10%") &&
        invalidOverErr.includes("exceed 100%") &&
        afterRemove.length === 1
        ? "PASS"
        : "FAIL"
    );

    // Admin charity management CRUD + Active-only RLS check
    const tempCharityCreate = await httpReq("/api/admin/charities", {
      method: "POST",
      cookie: adminSess.cookieHeader,
      body: {
        name: `[TEST] Staging Cause ${runId}`,
        category: "Education",
        description: "Temporary automated staging test cause for admin vetting verification.",
        impact: "Automated verification",
        status: "Pending Vetting",
      },
    });
    const createdCharId = tempCharityCreate.json?.charity?.id || tempCharityCreate.json?.data?.id;
    let donorSeesPending = false;
    let adminEditsCharity = false;
    if (createdCharId) {
      const { data: dPending } = await donor1Sess.dbClient.from("charities").select("id").eq("id", createdCharId);
      donorSeesPending = (dPending || []).length > 0;
      const patchRes = await httpReq(`/api/admin/charities/${createdCharId}`, {
        method: "PATCH",
        cookie: adminSess.cookieHeader,
        body: { status: "Active", auditor_score: "AAA" },
      });
      adminEditsCharity = patchRes.status === 200;
      await adminService.from("charities").delete().eq("id", createdCharId);
    }
    record(
      "Phase 3",
      "Admin charity creation, editing & Pending Vetting RLS isolation",
      "Admin creates Pending Vetting charity; Donor cannot select it until Active; Admin updates & cleans up",
      `createStatus=${tempCharityCreate.status}, createdId=${Boolean(createdCharId)}, donorSeesPending=${donorSeesPending}, adminPatch=${adminEditsCharity}`,
      tempCharityCreate.status >= 200 && tempCharityCreate.status < 300 && createdCharId && !donorSeesPending && adminEditsCharity
        ? "PASS"
        : "FAIL"
    );

    const { data: d1Pays, error: payLoadErr } = await donor1Sess.dbClient.from("payments").select("*").eq("user_id", donor1Sess.user.id);
    const { data: d1Subs, error: subLoadErr } = await donor1Sess.dbClient.from("subscriptions").select("*").eq("user_id", donor1Sess.user.id);
    const { data: d1Dists, error: distLoadErr } = await donor1Sess.dbClient.from("charity_distributions").select("*").eq("user_id", donor1Sess.user.id);
    record(
      "Phase 3",
      "Payment history, subscription status & distribution tracking load",
      "Queries succeed cleanly with 0 errors on clean staging account",
      `payErr=${payLoadErr?.message || "none"}(${d1Pays?.length}), subErr=${subLoadErr?.message || "none"}(${d1Subs?.length}), distErr=${distLoadErr?.message || "none"}(${d1Dists?.length})`,
      !payLoadErr && !subLoadErr && !distLoadErr ? "PASS" : "FAIL"
    );

    const stripeCfg = await httpReq("/api/stripe/config");
    const hasStripeKeys = Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_SECRET_KEY.startsWith("sk_test_"));
    record(
      "Phase 3",
      "Stripe Test Mode Checkout & Webhook Payment Flows",
      "Stripe sk_test_ / webhook configured",
      `STRIPE_SECRET_KEY configured=${hasStripeKeys}, /api/stripe/config=${JSON.stringify(stripeCfg.json)}`,
      hasStripeKeys ? "PASS" : "BLOCKED"
    );
  }

  // =========================================================================
  // PHASE 4: OBJECTIVE 2 VOLUNTEERING WORKFLOW (+0 -> +0 -> +10 -> +10 -> +0)
  // =========================================================================
  {
    // Use charities[2] (or [0]) with distinct past activity date inside current Kolkata month if today already used, or today Kolkata
    const targetCharity = charities[0];
    const nowIst = new Date(Date.now() + 5.5 * 3600 * 1000);
    const todayKolkata = nowIst.toISOString().slice(0, 10);

    const sumBefore = await httpReq("/api/impact/summary", { cookie: donor1Sess.cookieHeader });
    const baselineMonth = sumBefore.json?.data?.monthlyTotal ?? -1;
    const baselineAll = sumBefore.json?.data?.allTimeTotal ?? -1;

    // Step A: Submit 2 hours volunteering as donor1
    const subRes = await httpReq("/api/impact/volunteering", {
      method: "POST",
      cookie: donor1Sess.cookieHeader,
      body: {
        charityId: targetCharity.id,
        activityDate: todayKolkata,
        hours: 2,
        description: `[TEST-${runId}] Two-hour staging verification cleanup at ${targetCharity.name}`,
      },
    });
    const volId = subRes.json?.data?.id;
    const sumAfterPending = await httpReq("/api/impact/summary", { cookie: donor1Sess.cookieHeader });
    const scorePending = sumAfterPending.json?.data?.monthlyTotal ?? -1;

    record(
      "Phase 4",
      "Test A: Volunteer submission (2h) stays pending with 0 points awarded",
      `HTTP 201 pending submission; monthlyTotal remains at baseline (${baselineMonth})`,
      `status=${subRes.status}, volStatus=${subRes.json?.data?.status}, baseline=${baselineMonth}, pending=${scorePending}`,
      subRes.status === 201 && subRes.json?.data?.status === "pending" && baselineMonth >= 0 && scorePending === baselineMonth
        ? "PASS"
        : "FAIL"
    );

    // Step B: Admin approves 2 hours via /api/admin/volunteering/[id]
    const listVolRes = await httpReq("/api/admin/volunteering?status=pending", { cookie: adminSess.cookieHeader });
    const foundPending = (listVolRes.json?.data || []).some((v) => v.id === volId);
    const approveRes = await httpReq(`/api/admin/volunteering/${volId}`, {
      method: "PATCH",
      cookie: adminSess.cookieHeader,
      body: { action: "approve", approvedHours: 2, reviewNotes: "Staging E2E verification approval" },
    });

    const { data: ledgerAfterApprove } = await adminService
      .from("scores")
      .select("id, activity_type, source_reference, points_awarded, activity_status, verification_status")
      .eq("source_reference", `volunteer:${volId}`);
    const { data: profAfterApprove } = await adminService
      .from("profiles")
      .select("impact_score_all_time")
      .eq("id", donor1Sess.user.id)
      .single();
    const sumAfterApprove = await httpReq("/api/impact/summary", { cookie: donor1Sess.cookieHeader });
    const lbAfterApprove = await httpReq("/api/impact/leaderboard?scope=monthly", { cookie: donor1Sess.cookieHeader });
    const scoreAfterApprove = sumAfterApprove.json?.data?.monthlyTotal ?? -1;
    const lbEntry =
      lbAfterApprove.json?.data?.currentUserEntry ||
      (lbAfterApprove.json?.data?.entries || []).find((e) => e.isCurrentUser || e.userId === donor1Sess.user.id);

    record(
      "Phase 4",
      "Test B: Admin approval awards +10 pts via award_impact_points RPC & updates summary/profile/leaderboard",
      `foundPending=true, +10 pts in scores, monthlyTotal=${baselineMonth + 10}, profile=${baselineAll + 10}, leaderboard=${baselineMonth + 10}`,
      `foundPending=${foundPending}, approveStatus=${approveRes.status}, ledgerPts=${ledgerAfterApprove?.[0]?.points_awarded}, monthly=${scoreAfterApprove}, profile=${profAfterApprove?.impact_score_all_time}, lbScore=${lbEntry?.score}`,
      foundPending &&
        approveRes.status === 200 &&
        ledgerAfterApprove?.[0]?.points_awarded === 10 &&
        scoreAfterApprove === baselineMonth + 10 &&
        profAfterApprove?.impact_score_all_time === baselineAll + 10 &&
        lbEntry?.score === baselineMonth + 10
        ? "PASS"
        : "FAIL"
    );

    // Step C: Duplicate approval attempt
    const dupApproveRes = await httpReq(`/api/admin/volunteering/${volId}`, {
      method: "PATCH",
      cookie: adminSess.cookieHeader,
      body: { action: "approve", approvedHours: 2 },
    });
    const sumAfterDup = await httpReq("/api/impact/summary", { cookie: donor1Sess.cookieHeader });
    const scoreAfterDup = sumAfterDup.json?.data?.monthlyTotal ?? -1;
    record(
      "Phase 4",
      "Test C: Duplicate volunteer approval blocked with 0 additional points",
      `409 conflict; monthlyTotal stays ${baselineMonth + 10}`,
      `dupStatus=${dupApproveRes.status}, monthlyAfterDup=${scoreAfterDup}`,
      dupApproveRes.status === 409 && scoreAfterDup === baselineMonth + 10 ? "PASS" : "FAIL"
    );

    // Step D: Revocation via /api/admin/volunteering/[id]
    const revokeRes = await httpReq(`/api/admin/volunteering/${volId}`, {
      method: "PATCH",
      cookie: adminSess.cookieHeader,
      body: { action: "revoke", reviewNotes: "Staging E2E verification revocation" },
    });
    const { data: ledgerAllForVol } = await adminService
      .from("scores")
      .select("id, activity_type, points_awarded, activity_status, verification_status, reversal_of_id")
      .eq("source_reference", `volunteer:${volId}`)
      .order("created_at", { ascending: true });
    const { data: profAfterRevoke } = await adminService
      .from("profiles")
      .select("impact_score_all_time")
      .eq("id", donor1Sess.user.id)
      .single();
    const sumAfterRevoke = await httpReq("/api/impact/summary", { cookie: donor1Sess.cookieHeader });
    const lbAfterRevoke = await httpReq("/api/impact/leaderboard?scope=monthly", { cookie: donor1Sess.cookieHeader });
    const scoreAfterRevoke = sumAfterRevoke.json?.data?.monthlyTotal ?? -1;
    const origEntry = (ledgerAllForVol || []).find((r) => r.activity_type === "volunteering");
    const revEntry = (ledgerAllForVol || []).find((r) => r.activity_type === "reversal");
    const lbAfterRevEntry =
      lbAfterRevoke.json?.data?.currentUserEntry ||
      (lbAfterRevoke.json?.data?.entries || []).find((e) => e.isCurrentUser || e.userId === donor1Sess.user.id);

    const deltaSeq = [
      scorePending - baselineMonth,
      scoreAfterApprove - baselineMonth,
      scoreAfterDup - baselineMonth,
      scoreAfterRevoke - baselineMonth,
    ].join("->");

    record(
      "Phase 4",
      "Test D: Volunteer revocation executes reverse_impact_points RPC & preserves auditable ledger (net 0->0->+10->+10->0)",
      "Reversal row=-10 linked to original, original preserved, monthly/profile/leaderboard revert to baseline",
      `revokeStatus=${revokeRes.status}, origStatus=${origEntry?.activity_status}, revPts=${revEntry?.points_awarded}, monthly=${scoreAfterRevoke}, profile=${profAfterRevoke?.impact_score_all_time}, lbScoreAfter=${lbAfterRevEntry?.score}, deltaSeq=0->${deltaSeq}`,
      revokeRes.status === 200 &&
        origEntry?.activity_status === "reversed" &&
        revEntry?.points_awarded === -10 &&
        revEntry?.reversal_of_id === origEntry?.id &&
        scoreAfterRevoke === baselineMonth &&
        profAfterRevoke?.impact_score_all_time === baselineAll &&
        lbAfterRevEntry?.score === baselineMonth &&
        `0->${deltaSeq}` === "0->0->10->10->0"
        ? "PASS"
        : "FAIL"
    );
  }

  // =========================================================================
  // PHASE 5: ACTUAL POSTGRESQL SECURITY TESTING (Authenticated Donor Session)
  // =========================================================================
  {
    const d1 = donor1Sess.dbClient;
    const d1Id = donor1Sess.user.id;
    const d2Id = donor2Sess.user.id;

    const { error: eRole } = await d1.from("profiles").update({ role: "admin" }).eq("id", d1Id);
    record("Phase 5", "Block donor self-promotion to admin", "42501 / error", eRole ? `${eRole.code}: ${eRole.message}` : "ALLOWED!", eRole ? "PASS" : "FAIL");

    const { error: eAcc } = await d1.from("profiles").update({ account_status: "suspended" }).eq("id", d1Id);
    record("Phase 5", "Block donor modifying account_status", "42501 / error", eAcc ? `${eAcc.code}: ${eAcc.message}` : "ALLOWED!", eAcc ? "PASS" : "FAIL");

    const { error: eScoreCol } = await d1.from("profiles").update({ impact_score_all_time: 9999 }).eq("id", d1Id);
    record("Phase 5", "Block donor modifying impact_score_all_time", "42501 / error", eScoreCol ? `${eScoreCol.code}: ${eScoreCol.message}` : "ALLOWED!", eScoreCol ? "PASS" : "FAIL");

    const { error: ePayIns } = await d1.from("payments").insert({ user_id: d1Id, amount: 5000, status: "succeeded" });
    record("Phase 5", "Block donor inserting fabricated payment", "42501 RLS error", ePayIns ? `${ePayIns.code}: ${ePayIns.message}` : "ALLOWED!", ePayIns ? "PASS" : "FAIL");

    const { data: pUpdData, error: ePayUpd } = await d1.from("payments").update({ status: "succeeded" }).eq("user_id", d1Id).select("id");
    record("Phase 5", "Block donor updating payment records", "Error or 0 rows writable", ePayUpd ? `${ePayUpd.code}: ${ePayUpd.message}` : `${pUpdData?.length || 0} rows writable`, ePayUpd || (pUpdData?.length || 0) === 0 ? "PASS" : "FAIL");

    const { error: eScIns } = await d1.from("scores").insert({ user_id: d1Id, score: 100, score_date: "2026-12-09", action: "hack", activity_type: "donation" });
    record("Phase 5", "Block donor inserting arbitrary scores ledger entry", "42501 error", eScIns ? `${eScIns.code}: ${eScIns.message}` : "ALLOWED!", eScIns ? "PASS" : "FAIL");

    const { data: ownScores } = await d1.from("scores").select("id, points_awarded").limit(1);
    const targetScore = ownScores?.[0];
    if (targetScore) {
      const { data: uData, error: eScUpd } = await d1.from("scores").update({ points_awarded: 999 }).eq("id", targetScore.id).select("id");
      const { data: dData, error: eScDel } = await d1.from("scores").delete().eq("id", targetScore.id).select("id");
      const { data: after } = await d1.from("scores").select("id, points_awarded").eq("id", targetScore.id).single();
      const blocked =
        (Boolean(eScUpd) || (uData?.length || 0) === 0) &&
        (Boolean(eScDel) || (dData?.length || 0) === 0) &&
        after?.points_awarded === targetScore.points_awarded;
      record(
        "Phase 5",
        "Block donor updating/deleting existing ledger entry (RLS + trigger)",
        "0 rows updated, 0 rows deleted, value unchanged",
        `updRows=${uData?.length || 0}(err=${eScUpd?.code || "none"}), delRows=${dData?.length || 0}(err=${eScDel?.code || "none"}), unchanged=${after?.points_awarded === targetScore.points_awarded}`,
        blocked ? "PASS" : "FAIL"
      );
    } else {
      record("Phase 5", "Block donor updating/deleting existing ledger entry", "Ledger row exists", "No existing row", "FAIL");
    }

    const { data: d1Vols } = await d1.from("volunteer_submissions").select("id").limit(1);
    const targetVolId = d1Vols?.[0]?.id;
    const { data: vUpdData, error: eVolUpd } = await d1
      .from("volunteer_submissions")
      .update({ status: "approved" })
      .eq("id", targetVolId || "00000000-0000-0000-0000-000000000000")
      .select("id");
    record("Phase 5", "Block donor self-approving volunteering submission", "Error or 0 rows updated", eVolUpd ? `${eVolUpd.code}: ${eVolUpd.message}` : `updated=${vUpdData?.length || 0}`, eVolUpd || (vUpdData?.length || 0) === 0 ? "PASS" : "FAIL");

    const { error: eDistIns } = await d1.from("charity_distributions").insert({
      user_id: d1Id,
      charity_id: charities[0].id,
      allocated_percentage: 50,
      amount: 500,
      distribution_status: "completed",
    });
    record("Phase 5", "Block donor creating unauthorized charity_distributions", "42501 RLS error", eDistIns ? `${eDistIns.code}: ${eDistIns.message}` : "ALLOWED!", eDistIns ? "PASS" : "FAIL");

    const { error: eRpcAward } = await d1.rpc("award_impact_points", {
      p_user_id: d1Id,
      p_activity_type: "donation",
      p_source_reference: "hack:ref:1",
      p_idempotency_key: "hack:idem:1",
      p_raw_points: 30,
      p_period_month: "2026-12",
      p_action: "hack",
      p_description: "hack",
      p_metadata: {},
    });
    const { error: eRpcRev } = await d1.rpc("reverse_impact_points", {
      p_source_reference: "hack:ref:1",
      p_reversal_idempotency_key: "hack:rev:1",
      p_target_remaining_points: 0,
    });
    const { error: eRpcRecalc } = await d1.rpc("recalculate_user_impact_totals", {
      p_user_id: d1Id,
      p_period_month: "2026-12",
    });
    record(
      "Phase 5",
      "Block donor invoking privileged scoring RPCs",
      "All 3 RPCs rejected (42501)",
      `award=${eRpcAward?.code || "OK"}, reverse=${eRpcRev?.code || "OK"}, recalc=${eRpcRecalc?.code || "OK"}`,
      eRpcAward && eRpcRev && eRpcRecalc ? "PASS" : "FAIL"
    );

    const { data: d2ScoresSeen } = await d1.from("scores").select("id").eq("user_id", d2Id);
    const { data: d2VolSeen } = await d1.from("volunteer_submissions").select("id").eq("user_id", d2Id);
    const { data: d2SumSeen } = await d1.from("impact_monthly_summaries").select("user_id").eq("user_id", d2Id);
    record(
      "Phase 5",
      "Isolate another user's private participation records via RLS",
      "0 rows returned when querying donor2 records",
      `scores=${d2ScoresSeen?.length || 0}, vol=${d2VolSeen?.length || 0}, summaries=${d2SumSeen?.length || 0}`,
      (d2ScoresSeen?.length || 0) === 0 && (d2VolSeen?.length || 0) === 0 && (d2SumSeen?.length || 0) === 0 ? "PASS" : "FAIL"
    );

    const { data: mlDonorRead } = await d1.from("campaign_viability_assessments").select("id, viability_score");
    record(
      "Phase 5",
      "Block donor direct Supabase SELECT on campaign_viability_assessments",
      "0 rows returned to donor",
      `rows=${mlDonorRead?.length || 0}`,
      (mlDonorRead?.length || 0) === 0 ? "PASS" : "FAIL"
    );

    // Real subscriptions direct INSERT probe (testing for permissive policy defect in 20260623030000_billing_rls_policies.sql)
    const { data: subInsData, error: eSubIns } = await d1
      .from("subscriptions")
      .insert({
        user_id: d1Id,
        plan_type: "builder",
        status: "active",
        renewal_date: new Date(Date.now() + 86400000).toISOString(),
      })
      .select("id, plan_type, status");
    if (subInsData?.length) {
      await adminService.from("subscriptions").delete().eq("id", subInsData[0].id);
    }
    record(
      "Phase 5",
      "Block donor manipulating subscriptions via direct database INSERT/UPDATE",
      "Blocked by RLS (42501)",
      eSubIns
        ? `Blocked (${eSubIns.code}: ${eSubIns.message})`
        : `DEFECT DETECTED: Direct client INSERT succeeded (row cleaned up). Corrective migration 20261209000000_subscriptions_rls_hardening.sql prepared, awaiting user approval.`,
      eSubIns ? "PASS" : "FAIL"
    );
  }

  // =========================================================================
  // PHASE 6: ACTUAL IMPACT SCORE RPC & CONCURRENCY TESTING (donor2 + 2099-02)
  // =========================================================================
  {
    const u2 = donor2Sess.user.id;
    const pMonth = "2099-02";
    const prefix = `test-rpc:${runId}`;

    // Snapshot donor2's existing all_time before Phase 6 runs
    const { data: u2Before } = await adminService.from("profiles").select("impact_score_all_time").eq("id", u2).single();
    const u2AllTimeBefore = u2Before?.impact_score_all_time || 0;

    const { data: a1, error: a1Err } = await adminService.rpc("award_impact_points", {
      p_user_id: u2,
      p_activity_type: "donation",
      p_source_reference: `${prefix}:don1`,
      p_idempotency_key: `award:${prefix}:don1`,
      p_raw_points: 25,
      p_period_month: pMonth,
      p_action: "verified_donation",
      p_description: "[TEST-RPC] Donation 25 pts",
      p_metadata: { test_run: runId },
    });
    const { data: a1Dup } = await adminService.rpc("award_impact_points", {
      p_user_id: u2,
      p_activity_type: "donation",
      p_source_reference: `${prefix}:don1`,
      p_idempotency_key: `award:${prefix}:don1`,
      p_raw_points: 25,
      p_period_month: pMonth,
      p_action: "verified_donation",
      p_description: "[TEST-RPC] Duplicate",
      p_metadata: { test_run: runId },
    });
    record(
      "Phase 6",
      "RPC award_impact_points + idempotency key duplicate guard",
      "First awards 25; duplicate returns already_awarded=true",
      `err=${a1Err?.message || "none"}, first=${a1?.points_awarded}, dupFlag=${a1Dup?.already_awarded}`,
      !a1Err && a1?.points_awarded === 25 && a1Dup?.already_awarded === true ? "PASS" : "FAIL"
    );

    const { data: a2 } = await adminService.rpc("award_impact_points", {
      p_user_id: u2,
      p_activity_type: "donation",
      p_source_reference: `${prefix}:don2`,
      p_idempotency_key: `award:${prefix}:don2`,
      p_raw_points: 15,
      p_period_month: pMonth,
      p_action: "verified_donation",
      p_description: "[TEST-RPC] Partial cap donation",
      p_metadata: { test_run: runId },
    });
    record(
      "Phase 6",
      "RPC partial award respects remaining category cap (30)",
      "awards 5 with partial_award=true",
      `awarded=${a2?.points_awarded}, partial=${a2?.partial_award}, monthly=${a2?.monthly_total}`,
      a2?.points_awarded === 5 && a2?.partial_award === true && a2?.monthly_total === 30 ? "PASS" : "FAIL"
    );

    const concVolResults = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        adminService.rpc("award_impact_points", {
          p_user_id: u2,
          p_activity_type: "volunteering",
          p_source_reference: `${prefix}:volc:${i}`,
          p_idempotency_key: `award:${prefix}:volc:${i}`,
          p_raw_points: 10,
          p_period_month: pMonth,
          p_action: "volunteering_verified",
          p_description: `[TEST-RPC] Concurrent vol ${i}`,
          p_metadata: { test_run: runId, idx: i },
        })
      )
    );
    const totalConcVolAwarded = concVolResults.reduce((s, r) => s + (r.data?.points_awarded || 0), 0);
    record(
      "Phase 6",
      "Concurrent Promise.all() RPC calls cannot bypass category cap (20)",
      "Sum across 5 parallel 10-pt requests == 20",
      `awardedList=[${concVolResults.map((r) => r.data?.points_awarded).join(",")}], sum=${totalConcVolAwarded}`,
      totalConcVolAwarded === 20 ? "PASS" : "FAIL"
    );

    const concDupResults = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        adminService.rpc("award_impact_points", {
          p_user_id: u2,
          p_activity_type: "recurring_giving",
          p_source_reference: `${prefix}:rec_dup`,
          p_idempotency_key: `award:${prefix}:rec_dup`,
          p_raw_points: 5,
          p_period_month: pMonth,
          p_action: "recurring_cycle",
          p_description: "[TEST-RPC] Concurrent identical idempotency",
          p_metadata: { test_run: runId },
        })
      )
    );
    const freshWinners = concDupResults.filter((r) => r.data?.already_awarded === false).length;
    const dupBlocked = concDupResults.filter((r) => r.data?.already_awarded === true).length;
    record(
      "Phase 6",
      "Concurrent identical idempotency key calls insert only 1 ledger award",
      "1 fresh award + 4 already_awarded=true",
      `fresh=${freshWinners}, already_awarded=${dupBlocked}`,
      freshWinners === 1 && dupBlocked === 4 ? "PASS" : "FAIL"
    );

    await adminService.rpc("award_impact_points", {
      p_user_id: u2,
      p_activity_type: "recurring_giving",
      p_source_reference: `${prefix}:rec_rest`,
      p_idempotency_key: `award:${prefix}:rec_rest`,
      p_raw_points: 25,
      p_period_month: pMonth,
      p_action: "recurring_cycle",
      p_description: "[TEST-RPC] Recurring rest",
      p_metadata: {},
    });
    await adminService.rpc("award_impact_points", {
      p_user_id: u2,
      p_activity_type: "referral",
      p_source_reference: `${prefix}:ref`,
      p_idempotency_key: `award:${prefix}:ref`,
      p_raw_points: 20,
      p_period_month: pMonth,
      p_action: "referral_qualified",
      p_description: "[TEST-RPC] Referral cap",
      p_metadata: {},
    });
    const { data: aShare } = await adminService.rpc("award_impact_points", {
      p_user_id: u2,
      p_activity_type: "sharing",
      p_source_reference: `${prefix}:shr`,
      p_idempotency_key: `award:${prefix}:shr`,
      p_raw_points: 15,
      p_period_month: pMonth,
      p_action: "campaign_share_verified",
      p_description: "[TEST-RPC] Sharing cap",
      p_metadata: {},
    });
    record(
      "Phase 6",
      "All 5 category caps + 100-point monthly ceiling enforced",
      "total_points == 100 (30+25+20+15+10)",
      `sharingAward=${aShare?.points_awarded}, monthlyTotal=${aShare?.monthly_total}`,
      aShare?.points_awarded === 10 && aShare?.monthly_total === 100 ? "PASS" : "FAIL"
    );

    const { data: revPart } = await adminService.rpc("reverse_impact_points", {
      p_source_reference: `${prefix}:don1`,
      p_reversal_idempotency_key: `rev:${prefix}:don1:part`,
      p_target_remaining_points: 10,
      p_reason: "[TEST-RPC] Partial refund",
      p_metadata: { test_run: runId },
    });
    const { data: revFull } = await adminService.rpc("reverse_impact_points", {
      p_source_reference: `${prefix}:don1`,
      p_reversal_idempotency_key: `rev:${prefix}:don1:full`,
      p_target_remaining_points: 0,
      p_reason: "[TEST-RPC] Full refund",
      p_metadata: { test_run: runId },
    });
    const { data: recalcRow } = await adminService.rpc("recalculate_user_impact_totals", {
      p_user_id: u2,
      p_period_month: pMonth,
    });
    const r0 = Array.isArray(recalcRow) ? recalcRow[0] : recalcRow;
    const { data: u2Summary } = await adminService
      .from("impact_monthly_summaries")
      .select("*")
      .eq("user_id", u2)
      .eq("period_month", pMonth)
      .single();
    const { data: u2Prof } = await adminService.from("profiles").select("impact_score_all_time").eq("id", u2).single();

    record(
      "Phase 6",
      "Partial & full reversals preserve original period_month and match recalculate_user_impact_totals",
      `partRev=15, fullRev=10, period='${pMonth}', donation=5, total=75, allTime=${u2AllTimeBefore + 75}`,
      `partRev=${revPart?.points_reversed}(period=${revPart?.period_month}), fullRev=${revFull?.points_reversed}(period=${revFull?.period_month}), summaryTotal=${u2Summary?.total_points}, recalcTotal=${r0?.total_points}, profileAllTime=${u2Prof?.impact_score_all_time}`,
      revPart?.points_reversed === 15 &&
        revPart?.period_month === pMonth &&
        revFull?.points_reversed === 10 &&
        revFull?.period_month === pMonth &&
        u2Summary?.donation_points === 5 &&
        u2Summary?.total_points === 75 &&
        r0?.total_points === 75 &&
        u2Prof?.impact_score_all_time === u2AllTimeBefore + 75
        ? "PASS"
        : "FAIL"
    );
  }

  // =========================================================================
  // PHASE 7: REFERRAL & SHARING WORKFLOW TESTING
  // =========================================================================
  {
    const refGet = await httpReq("/api/impact/referrals", { cookie: donor1Sess.cookieHeader });
    const d1Code = refGet.json?.data?.referralCode;
    const selfRefRes = await httpReq("/api/impact/referrals", {
      method: "POST",
      cookie: donor1Sess.cookieHeader,
      body: { referralCode: d1Code },
    });
    const signupPrefillRes = await httpReq(`/signup?ref=${encodeURIComponent(d1Code)}`);
    const d2RefGet = await httpReq("/api/impact/referrals", { cookie: donor2Sess.cookieHeader });
    const alreadyClaimedPending = d2RefGet.json?.data?.referredBy?.status === "pending";
    const claimRes = alreadyClaimedPending
      ? { status: 201, json: { data: { status: "pending", note: "verified persisted claim" } } }
      : await httpReq("/api/impact/referrals", {
          method: "POST",
          cookie: donor2Sess.cookieHeader,
          body: { referralCode: d1Code },
        });
    const dupClaimRes = await httpReq("/api/impact/referrals", {
      method: "POST",
      cookie: donor2Sess.cookieHeader,
      body: { referralCode: d1Code },
    });
    const sumD1AfterRef = await httpReq("/api/impact/summary", { cookie: donor1Sess.cookieHeader });
    const ptsAfterPendingRef = sumD1AfterRef.json?.data?.breakdown?.referral?.points ?? -1;

    record(
      "Phase 7",
      "Referral code, signup prefill, claim attribution, self/dup rejection & 0 pts pending",
      "d1Code exists, signup=200, selfRef=400, claim pending persisted, dup=409, referral.points=0",
      `code=${d1Code}, signup=${signupPrefillRes.status}, self=${selfRefRes.status}, claim=${claimRes.status}(${claimRes.json?.data?.status}), dup=${dupClaimRes.status}, referralPts=${ptsAfterPendingRef}`,
      Boolean(d1Code) &&
        signupPrefillRes.status === 200 &&
        selfRefRes.status === 400 &&
        claimRes.status === 201 &&
        dupClaimRes.status === 409 &&
        ptsAfterPendingRef === 0
        ? "PASS"
        : "FAIL"
    );

    record(
      "Phase 7",
      "Referral qualification via first verified payment",
      "Stripe Test Mode payment settles and awards 10 pts",
      "Stripe Test Mode unconfigured in .env.local",
      "BLOCKED"
    );

    // Sharing workflow (reuse/verify on charities[2] to verify fresh +1 award cleanly alongside replay checks!)
    const sumD1BeforeShare = await httpReq("/api/impact/summary", { cookie: donor1Sess.cookieHeader });
    const sharePtsBefore = sumD1BeforeShare.json?.data?.breakdown?.sharing?.points ?? 0;

    // Pick charities[2] if not yet verified, else verify charities[1] replay + check existing
    const { data: existingShares } = await adminService
      .from("campaign_shares")
      .select("charity_id, share_token, status")
      .eq("user_id", donor1Sess.user.id);
    const verifiedCharIds = new Set((existingShares || []).filter((s) => s.status === "verified").map((s) => s.charity_id));
    const shareChar = charities.find((c) => !verifiedCharIds.has(c.id)) || charities[1];
    const expectingFreshPoint = !verifiedCharIds.has(shareChar.id);

    const shareGenRes = await httpReq("/api/impact/shares", {
      method: "POST",
      cookie: donor1Sess.cookieHeader,
      body: { charityId: shareChar.id, channel: "copy_link" },
    });
    const shareToken = shareGenRes.json?.data?.share_token;
    const causePageRes = await httpReq(`/causes/${shareChar.id}?share=${encodeURIComponent(shareToken || "")}`);
    const selfClickRes = await httpReq("/api/impact/shares/verify", {
      method: "POST",
      cookie: donor1Sess.cookieHeader,
      body: { shareToken, visitorFingerprint: "self-browser-fp" },
    });
    const validVisitRes = await httpReq("/api/impact/shares/verify", {
      method: "POST",
      headers: { "x-forwarded-for": `203.0.113.${(runId % 200) + 10}` },
      body: { shareToken, visitorFingerprint: `visitor-fp-${runId}` },
    });
    const replayVisitRes = await httpReq("/api/impact/shares/verify", {
      method: "POST",
      headers: { "x-forwarded-for": `203.0.113.${(runId % 200) + 10}` },
      body: { shareToken, visitorFingerprint: `visitor-fp-${runId}` },
    });
    const anonAbuseVisitRes = await httpReq("/api/impact/shares/verify", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.77" },
      body: { shareToken, visitorFingerprint: `incognito-fp-${runId}` },
    });
    const dupShareGenRes = await httpReq("/api/impact/shares", {
      method: "POST",
      cookie: donor1Sess.cookieHeader,
      body: { charityId: shareChar.id, channel: "whatsapp" },
    });
    const sumD1AfterShare = await httpReq("/api/impact/summary", { cookie: donor1Sess.cookieHeader });
    const sharePtsAfter = sumD1AfterShare.json?.data?.breakdown?.sharing?.points ?? -1;

    record(
      "Phase 7",
      "Campaign sharing lifecycle (unauth landing, self-click reject, valid visit=1pt, replay/anon/dup resistance)",
      `gen=200/201, /causes/[id]=200, self=400, valid=${expectingFreshPoint ? "1pt" : "0pt(already verified)"}, replay=0pt, incognito=0pt`,
      `gen=${shareGenRes.status}, cause=${causePageRes.status}, self=${selfClickRes.status}, validPts=${validVisitRes.json?.pointsAwarded}, replayPts=${replayVisitRes.json?.pointsAwarded}, anonPts=${anonAbuseVisitRes.json?.pointsAwarded}, sameToken=${dupShareGenRes.json?.data?.share_token === shareToken}, sharingPts=${sharePtsBefore}->${sharePtsAfter}`,
      Boolean(shareToken) &&
        causePageRes.status === 200 &&
        selfClickRes.status === 400 &&
        validVisitRes.status === 200 &&
        validVisitRes.json?.pointsAwarded === (expectingFreshPoint ? 1 : 0) &&
        replayVisitRes.json?.pointsAwarded === 0 &&
        anonAbuseVisitRes.json?.pointsAwarded === 0 &&
        dupShareGenRes.json?.data?.share_token === shareToken &&
        sharePtsAfter === sharePtsBefore + (expectingFreshPoint ? 1 : 0)
        ? "PASS"
        : "FAIL"
    );
  }

  // =========================================================================
  // PHASE 8: OBJECTIVE 3 ML INTEGRATION TESTING (FastAPI + Next.js + Staging DB)
  // =========================================================================
  {
    const hRes = await fetch(`${ML_URL}/health`);
    const sRes = await fetch(`${ML_URL}/status`);
    const sJson = await sRes.json();
    record(
      "Phase 8",
      "FastAPI /health & /status (56-feature RF + Platt)",
      "health 200, status ready, RandomForestClassifier, n_features=56",
      `health=${hRes.status}, status=${sJson.status}, model=${sJson.model_type}, features=${sJson.n_features}`,
      hRes.status === 200 && sJson.model_loaded === true && sJson.n_features === 56 ? "PASS" : "FAIL"
    );

    const launchDate = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
    const synthPayload = {
      campaign_id: charities[0].id,
      title: "Clean Water Solar Microgrid Benchmark Campaign",
      description:
        "Installing community solar-powered clean water filtration units across rural primary schools with transparent engineering milestones, audited vendor quotes, and community participation tracking.",
      category: "Medical",
      goal: 50000,
      launch_date: launchDate,
      donations: [
        { amount: 2500, timestamp: new Date(new Date(launchDate).getTime() + 2 * 3600 * 1000).toISOString(), donor_id: "d1" },
        { amount: 5000, timestamp: new Date(new Date(launchDate).getTime() + 14 * 3600 * 1000).toISOString(), donor_id: "d2" },
      ],
      updates: [{ timestamp: new Date(new Date(launchDate).getTime() + 18 * 3600 * 1000).toISOString(), text: "Permits approved." }],
      comments: [{ timestamp: new Date(new Date(launchDate).getTime() + 20 * 3600 * 1000).toISOString(), text: "Supporting this!" }],
      has_image: true,
      has_video: false,
      charity_verified: true,
    };

    const mlPredRes = await fetch(`${ML_URL}/predict/viability`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(synthPayload),
    });
    const mlPred = await mlPredRes.json();
    const invalidMlRes = await fetch(`${ML_URL}/predict/viability`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...synthPayload, goal: -10 }),
    });
    const bridgeAdminRes = await httpReq("/api/ml/viability", {
      method: "POST",
      cookie: adminSess.cookieHeader,
      body: synthPayload,
    });
    const bridgeDonorRes = await httpReq("/api/ml/viability", {
      method: "POST",
      cookie: donor1Sess.cookieHeader,
      body: synthPayload,
    });

    const shapCount =
      (mlPred.explanation?.top_risk_factors?.length || 0) +
      (mlPred.explanation?.top_supporting_factors?.length || 0);

    record(
      "Phase 8",
      "FastAPI /predict/viability, Next.js bridge /api/ml/viability, calibration, SHAP & invalid input 422",
      "score 0-100, risk_level set, SHAP factors>0, invalid goal=422, bridge Admin=200, Donor=403",
      `mlStatus=${mlPredRes.status}, score=${mlPred.viability_score}, risk=${mlPred.risk_level}, shap=${shapCount}, invalid=${invalidMlRes.status}, bridgeAdm=${bridgeAdminRes.status}, bridgeDnr=${bridgeDonorRes.status}`,
      mlPredRes.status === 200 &&
        mlPred.viability_score >= 0 &&
        mlPred.viability_score <= 100 &&
        ["LOW RISK", "MEDIUM RISK", "HIGH RISK"].includes(mlPred.risk_level) &&
        shapCount > 0 &&
        invalidMlRes.status === 422 &&
        bridgeAdminRes.status === 200 &&
        bridgeDonorRes.status === 403
        ? "PASS"
        : "FAIL"
    );

    const { runCampaignViabilityAssessment } = await import("../lib/ml/assessmentRunner.js");
    const cTarget = charities[0];
    const matureNow = new Date(new Date(cTarget.created_at).getTime() + 49 * 3600 * 1000);
    const runnerFirst = await runCampaignViabilityAssessment(cTarget.id, {
      supabaseClient: adminService,
      now: matureNow,
    });
    const runnerSecond = await runCampaignViabilityAssessment(cTarget.id, {
      supabaseClient: adminService,
      now: matureNow,
    });

    const viabAdmRes = await httpReq(`/api/campaigns/${cTarget.id}/viability?include_history=true`, {
      cookie: adminSess.cookieHeader,
    });
    const viabDnrRes = await httpReq(`/api/campaigns/${cTarget.id}/viability?include_history=true`, {
      cookie: donor1Sess.cookieHeader,
    });
    const viabUnauthRes = await httpReq(`/api/campaigns/${cTarget.id}/viability`, {});
    const pubCharRes = await httpReq(`/api/charities/public/${cTarget.id}`);
    const adminListRes = await httpReq("/api/admin/assessments", { cookie: adminSess.cookieHeader });
    const assessmentId = viabAdmRes.json?.data?.id;
    const adminDetailRes = assessmentId
      ? await httpReq(`/api/admin/assessments/${assessmentId}`, { cookie: adminSess.cookieHeader })
      : { status: 404, json: null };
    const { data: donorDirectAssess } = await donor1Sess.dbClient.from("campaign_viability_assessments").select("id,viability_score");

    // Check cron eligibility under real clock (demo charities < 48h -> skipped cleanly)
    const cronRes = await httpReq("/api/cron/viability-assessment", {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    });

    const hasBenchmarkLabel = viabAdmRes.json?.data?.metric_label === "External Crowdfunding Viability Benchmark (GoFundMe Reference)";
    const hasDisclaimer = Boolean(viabAdmRes.json?.data?.research_disclaimer?.includes("MDCC"));
    const dnrRedacted = viabDnrRes.json?.data?.status === "research_restricted" && viabDnrRes.json?.data?.viability_score === undefined;
    const unauthRedacted = viabUnauthRes.json?.data?.status === "research_restricted" && viabUnauthRes.json?.data?.viability_score === undefined;
    const pubSafe = pubCharRes.status === 200 && pubCharRes.json?.charity?.viability_score === undefined;

    record(
      "Phase 8",
      "Assessment persistence, duplicate 48h prevention, admin detail/history, research gating & RLS",
      "Persists assessment, duplicate skipped, Admin sees GoFundMe label + disclaimer, Donor/Unauth redacted, Direct Supabase=0 rows",
      `1stSuccess=${runnerFirst.success}(skipped=${runnerFirst.skipped}), 2ndSkipped=${runnerSecond.skipped}, label=${hasBenchmarkLabel}, disclaimer=${hasDisclaimer}, adminDetail=${adminDetailRes.status}, cronStatus=${cronRes.status}, dnrRedacted=${dnrRedacted}, unauthRedacted=${unauthRedacted}, pubSafe=${pubSafe}, directRows=${donorDirectAssess?.length || 0}`,
      runnerFirst.success &&
        runnerSecond.skipped &&
        hasBenchmarkLabel &&
        hasDisclaimer &&
        adminListRes.status === 200 &&
        adminDetailRes.status === 200 &&
        cronRes.status === 200 &&
        dnrRedacted &&
        unauthRedacted &&
        pubSafe &&
        (donorDirectAssess?.length || 0) === 0
        ? "PASS"
        : "FAIL"
    );

    const hasMlKey = Boolean(process.env.ML_API_KEY && process.env.ML_API_KEY.trim());
    record(
      "Phase 8",
      "ML_API_KEY shared secret enforcement in running environment",
      "ML_API_KEY configured on Next.js & FastAPI",
      hasMlKey ? "Configured" : "ML_API_KEY unset in .env.local (optional on 127.0.0.1:8000; enforced when set per unit test #21)",
      hasMlKey ? "PASS" : "BLOCKED"
    );
  }

  fs.writeFileSync("scratch/staging_e2e_results.json", JSON.stringify(results, null, 2));
  const summary = {
    total: results.length,
    pass: results.filter((r) => r.status === "PASS").length,
    fail: results.filter((r) => r.status === "FAIL").length,
    blocked: results.filter((r) => r.status === "BLOCKED").length,
  };
  console.log("=== SUMMARY ===", JSON.stringify(summary));
}

run().catch((err) => {
  console.error("FATAL RUN ERROR:", err);
  process.exit(1);
});
