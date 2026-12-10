/**
 * Objective 3 Automated Verification Suite — Frontend, Workflows, Security & Fail-Closed Guards
 *
 * Covers:
 * 1. Leaderboard tie handling (1, 1, 3), topThree, pagination, and currentUserEntry tracking
 * 2. Public cause landing API (/api/charities/public/[id]) unauthenticated access + ML restriction check
 * 3. Production fail-closed RPC enforcement (in-memory fallback restricted to NODE_ENV === 'test')
 * 4. Webhook scoring retry consistency (succeeded payment retry still heals missing points)
 * 5. Admin /api/admin/participation RBAC (401 / 403 / 200), categoryBreakdown & suspicious signals
 * 6. Dashboard / Charity / Signup / Admin UI source & workflow verification (no legacy manual forms or fake share awards)
 * 7. SQL SECURITY DEFINER search_path & REVOKE permissions audit
 *
 * Run with:
 *   $env:NODE_ENV='test'; $env:EMAIL_MOCK_MODE='true'; node --import ./scratch/alias-loader.mjs scratch/test_objective3_ui_and_flows.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

process.env.NODE_ENV = "test";
process.env.EMAIL_MOCK_MODE = "true";

import { getLeaderboardData, awardImpactPoints } from "../services/impactEngineService.js";
import { processStripeWebhookEvent } from "../services/webhookService.js";
import { GET as leaderboardGet } from "../app/api/impact/leaderboard/route.js";
import { GET as summaryGet } from "../app/api/impact/summary/route.js";
import { GET as publicCharityGet } from "../app/api/charities/public/[id]/route.js";
import { GET as adminParticipationGet } from "../app/api/admin/participation/route.js";
import { POST as sharePost } from "../app/api/impact/shares/route.js";

function createInMemorySupabase({ authUser = null, initialData = {} } = {}) {
  const db = {
    profiles: [...(initialData.profiles || [])],
    subscriptions: [...(initialData.subscriptions || [])],
    charities: [...(initialData.charities || [])],
    user_charity_selections: [...(initialData.user_charity_selections || [])],
    payments: [...(initialData.payments || [])],
    charity_distributions: [...(initialData.charity_distributions || [])],
    stripe_webhook_events: [...(initialData.stripe_webhook_events || [])],
    scores: [...(initialData.scores || [])],
    impact_monthly_summaries: [...(initialData.impact_monthly_summaries || [])],
    volunteer_submissions: [...(initialData.volunteer_submissions || [])],
    referrals: [...(initialData.referrals || [])],
    campaign_shares: [...(initialData.campaign_shares || [])],
    draws: [...(initialData.draws || [])],
    draw_participation: [...(initialData.draw_participation || [])],
    draw_entries: [...(initialData.draw_entries || [])],
  };

  let idSeq = 1;
  const nextId = (prefix) => `${prefix}-${idSeq++}`;

  function from(table) {
    if (!db[table]) db[table] = [];
    return {
      select() {
        let rows = [...db[table]];
        const chain = {
          eq(col, val) {
            rows = rows.filter((r) => r[col] === val);
            return chain;
          },
          neq(col, val) {
            rows = rows.filter((r) => r[col] !== val);
            return chain;
          },
          in(col, vals) {
            rows = rows.filter((r) => vals.includes(r[col]));
            return chain;
          },
          order(col, opts = {}) {
            const asc = opts.ascending !== false;
            rows.sort((a, b) => {
              if (a[col] < b[col]) return asc ? -1 : 1;
              if (a[col] > b[col]) return asc ? 1 : -1;
              return 0;
            });
            return chain;
          },
          limit(n) {
            rows = rows.slice(0, n);
            return chain;
          },
          maybeSingle: async () => ({ data: rows[0] || null, error: null }),
          single: async () => ({
            data: rows[0] || null,
            error: rows[0] ? null : { message: "Not found" },
          }),
          then: (resolve) => resolve({ data: rows, error: null, count: rows.length }),
        };
        return chain;
      },
      insert(payload) {
        const items = Array.isArray(payload) ? payload : [payload];
        const inserted = [];
        let err = null;
        for (const item of items) {
          if (table === "scores" && item.idempotency_key && db[table].some((s) => s.idempotency_key === item.idempotency_key)) {
            err = { code: "23505", message: "duplicate key" };
            break;
          }
          if (table === "stripe_webhook_events" && db[table].some((e) => e.stripe_event_id === item.stripe_event_id)) {
            err = { code: "23505", message: "duplicate key" };
            break;
          }
          const row = {
            id: item.id || nextId(table.slice(0, 4)),
            created_at: item.created_at || new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...item,
          };
          db[table].push(row);
          inserted.push(row);
        }
        const singleData = err ? null : inserted[0] || null;
        return {
          select: () => ({
            single: async () => ({ data: singleData, error: err }),
            maybeSingle: async () => ({ data: singleData, error: err }),
            then: (resolve) => resolve({ data: err ? [] : inserted, error: err }),
          }),
          then: (resolve) => resolve({ data: err ? [] : inserted, error: err }),
        };
      },
      upsert(payload, opts = {}) {
        const items = Array.isArray(payload) ? payload : [payload];
        const results = [];
        for (const item of items) {
          let idx = -1;
          if (opts.onConflict === "user_id,period_month") {
            idx = db[table].findIndex((r) => r.user_id === item.user_id && r.period_month === item.period_month);
          }
          if (idx !== -1) {
            db[table][idx] = { ...db[table][idx], ...item };
            results.push(db[table][idx]);
          } else {
            const row = { id: item.id || nextId(table.slice(0, 4)), ...item };
            db[table].push(row);
            results.push(row);
          }
        }
        return { then: (resolve) => resolve({ data: results, error: null }) };
      },
      update(updates) {
        const filters = [];
        const applyUpdate = () => {
          const updated = [];
          db[table] = db[table].map((row) => {
            const match = filters.every((f) => (f.op === "in" ? f.val.includes(row[f.col]) : row[f.col] === f.val));
            if (match) {
              const next = { ...row, ...updates };
              updated.push(next);
              return next;
            }
            return row;
          });
          return updated;
        };
        const chain = {
          eq(col, val) { filters.push({ op: "eq", col, val }); return chain; },
          in(col, val) { filters.push({ op: "in", col, val }); return chain; },
          select: () => ({
            single: async () => { const u = applyUpdate(); return { data: u[0] || null, error: u[0] ? null : { message: "Not found" } }; },
            maybeSingle: async () => { const u = applyUpdate(); return { data: u[0] || null, error: null }; },
            then: (resolve) => resolve({ data: applyUpdate(), error: null }),
          }),
          then: (resolve) => resolve({ data: applyUpdate(), error: null }),
        };
        return chain;
      },
    };
  }

  return {
    db,
    auth: {
      getUser: async () => ({ data: { user: authUser }, error: authUser ? null : { message: "No session" } }),
    },
    from,
  };
}

const results = [];
async function runTest(name, fn) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
    results.push({ name, passed: true });
  } catch (err) {
    console.error(`FAIL: ${name}\n  -> ${err.stack || err.message}`);
    results.push({ name, passed: false, error: err });
  }
}

async function main() {
  // 1. Leaderboard tie handling, topThree, pagination & currentUserEntry
  await runTest("1. Leaderboard Competition Ties (1,1,3), Pagination & CurrentUser Tracking", async () => {
    const viewer = { id: "u-5", email: "u5@test.local" };
    const supabase = createInMemorySupabase({
      authUser: viewer,
      initialData: {
        profiles: [
          { id: "u-1", full_name: "Asha Rao", account_status: "active", impact_score_all_time: 80 },
          { id: "u-2", full_name: "Dev Patel", account_status: "active", impact_score_all_time: 80 },
          { id: "u-3", full_name: "Meera Nair", account_status: "active", impact_score_all_time: 50 },
          { id: "u-4", full_name: "Rohan Das", account_status: "active", impact_score_all_time: 25 },
          { id: "u-5", full_name: "Kiran Sen", account_status: "active", impact_score_all_time: 10 },
        ],
        impact_monthly_summaries: [
          { user_id: "u-1", period_month: "2026-12", total_points: 40 },
          { user_id: "u-2", period_month: "2026-12", total_points: 40 },
          { user_id: "u-3", period_month: "2026-12", total_points: 20 },
          { user_id: "u-4", period_month: "2026-12", total_points: 15 },
          { user_id: "u-5", period_month: "2026-12", total_points: 5 },
        ],
      },
    });

    const page1Req = new Request("http://localhost/api/impact/leaderboard?scope=monthly&periodMonth=2026-12&page=1&pageSize=2");
    page1Req.supabaseClient = supabase;
    const page1Json = await (await leaderboardGet(page1Req)).json();

    assert.equal(page1Json.data.entries.length, 2);
    assert.equal(page1Json.data.entries[0].rank, 1);
    assert.equal(page1Json.data.entries[1].rank, 1, "Tied top scores must both receive rank #1");
    assert.equal(page1Json.data.topThree[2].rank, 3, "Rank after 2-way #1 tie must be #3");
    assert.equal(page1Json.data.currentUserEntry.rank, 5);
    assert.equal(page1Json.data.pagination.totalPages, 3);
    assert.equal(page1Json.data.pagination.hasNextPage, true);

    const page3Req = new Request("http://localhost/api/impact/leaderboard?scope=monthly&periodMonth=2026-12&page=3&pageSize=2");
    page3Req.supabaseClient = supabase;
    const page3Json = await (await leaderboardGet(page3Req)).json();
    assert.equal(page3Json.data.entries.length, 1);
    assert.equal(page3Json.data.entries[0].isCurrentUser, true);
    assert.equal(page3Json.data.entries[0].rank, 5);
  });

  // 2. Public charity share landing endpoint & ML safety
  await runTest("2. Public Cause Endpoint Accessible Without Auth & Hides Restricted ML", async () => {
    const supabase = createInMemorySupabase({
      authUser: null,
      initialData: {
        charities: [
          {
            id: "char-pub-1",
            name: "Clean Water Trust",
            description: "Drilling solar boreholes in arid villages.",
            category: "Clean Water",
            status: "Active",
            verification_source: "NGO Darpan",
            registration_number: "MH-2026-901",
            auditor_score: "9.8",
          },
          {
            id: "char-hidden-1",
            name: "Unapproved Org",
            description: "Still under review.",
            status: "Pending Vetting",
          },
        ],
      },
    });

    const okReq = new Request("http://localhost/api/charities/public/char-pub-1");
    okReq.supabaseClient = supabase;
    const okRes = await publicCharityGet(okReq, { params: Promise.resolve({ id: "char-pub-1" }) });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.data.name, "Clean Water Trust");
    assert.equal(okJson.data.viability_score, undefined);

    const pendReq = new Request("http://localhost/api/charities/public/char-hidden-1");
    pendReq.supabaseClient = supabase;
    const pendRes = await publicCharityGet(pendReq, { params: Promise.resolve({ id: "char-hidden-1" }) });
    assert.equal(pendRes.status, 404);

    // Tracked share link points to /causes/[id]?share=...
    const authUser = { id: "u-sharer", email: "sh@test.local" };
    const authSupabase = createInMemorySupabase({
      authUser,
      initialData: {
        profiles: [{ id: authUser.id, email: authUser.email, role: "user" }],
        charities: [{ id: "char-pub-1", name: "Clean Water Trust", status: "Active" }],
      },
    });
    const shReq = new Request("http://localhost/api/impact/shares", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ charityId: "char-pub-1", channel: "whatsapp" }),
    });
    shReq.supabaseClient = authSupabase;
    const shRes = await sharePost(shReq);
    assert.equal(shRes.status, 201);
    const shJson = await shRes.json();
    assert.ok(shJson.shareUrl.startsWith("/causes/char-pub-1?share="));
  });

  // 3. Production fail-closed RPC enforcement outside NODE_ENV=test
  await runTest("3. Production Fail-Closed When Atomic Scoring RPC Is Unavailable", async () => {
    const supabaseWithoutRpc = createInMemorySupabase({
      initialData: { profiles: [{ id: "u-prod", role: "user" }] },
    });

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await assert.rejects(
        () =>
          awardImpactPoints(
            {
              userId: "u-prod",
              activityType: "donation",
              sourceReference: "payment:prod-1",
              rawPoints: 10,
              periodMonth: "2026-12",
            },
            { supabase: supabaseWithoutRpc }
          ),
        /atomic database scoring RPCs are required/
      );
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  // 4. Webhook retry heals payment-to-points consistency
  await runTest("4. Failed Webhook Scoring Retry Heals Missing Points Without Double-Charging", async () => {
    const userId = "u-heal-1";
    const supabase = createInMemorySupabase({
      initialData: {
        profiles: [{ id: userId, email: "heal@test.local", role: "user", stripe_customer_id: "cus_heal" }],
        // Prior webhook attempt inserted succeeded payment & marked event failed before scoring ran
        payments: [
          {
            id: "pay-heal-1",
            user_id: userId,
            amount: 1299,
            status: "succeeded",
            payment_type: "subscription",
            currency: "inr",
            stripe_invoice_id: "in_heal_1",
            is_mock: false,
            verified_source: "stripe_webhook",
            created_at: "2026-12-06T10:00:00Z",
          },
        ],
        stripe_webhook_events: [
          { id: "we-heal", stripe_event_id: "evt_heal_1", event_type: "invoice.payment_succeeded", status: "failed" },
        ],
      },
    });

    const retryOut = await processStripeWebhookEvent(
      {
        id: "evt_heal_1",
        type: "invoice.payment_succeeded",
        data: {
          object: {
            id: "in_heal_1",
            customer: "cus_heal",
            amount_paid: 129900,
            currency: "inr",
          },
        },
      },
      { supabase, stripe: {} }
    );

    assert.equal(retryOut.duplicate, false);
    assert.equal(supabase.db.payments.length, 1, "No duplicate payment row inserted on retry");
    assert.equal(supabase.db.scores.length, 1, "Missing recurring points awarded on webhook retry");
    assert.equal(supabase.db.scores[0].points_awarded, 5);
  });

  // 5. Admin participation endpoint RBAC, summaryStats & summary policy metadata
  await runTest("5. Admin Participation RBAC (401/403/200), Category Breakdown & Policy Check", async () => {
    const regularUser = { id: "u-reg", email: "reg@test.local" };
    const adminUser = { id: "u-adm", email: "adm@test.local" };
    const baseData = {
      profiles: [
        { id: regularUser.id, email: regularUser.email, full_name: "Reg", role: "user", impact_score_all_time: 10 },
        { id: adminUser.id, email: adminUser.email, full_name: "Adm", role: "admin", impact_score_all_time: 0 },
      ],
      scores: [
        {
          id: "sc-1",
          user_id: regularUser.id,
          score: 10,
          points_awarded: 10,
          activity_type: "donation",
          source_reference: "payment:p1",
          activity_status: "active",
          verification_status: "verified",
          period_month: "2026-12",
          created_at: "2026-12-07T00:00:00Z",
        },
      ],
      referrals: [
        { id: "rf-1", referrer_id: regularUser.id, referred_user_id: regularUser.id, referral_code: "FDR-SELF", status: "rejected", rejection_reason: "Self referral" },
      ],
    };

    const anonReq = new Request("http://localhost/api/admin/participation");
    anonReq.supabaseClient = createInMemorySupabase({ authUser: null, initialData: baseData });
    assert.equal((await adminParticipationGet(anonReq)).status, 401);

    const userReq = new Request("http://localhost/api/admin/participation");
    userReq.supabaseClient = createInMemorySupabase({ authUser: regularUser, initialData: baseData });
    assert.equal((await adminParticipationGet(userReq)).status, 403);

    const admReq = new Request("http://localhost/api/admin/participation");
    admReq.supabaseClient = createInMemorySupabase({ authUser: adminUser, initialData: baseData });
    const admRes = await adminParticipationGet(admReq);
    assert.equal(admRes.status, 200);
    const admJson = await admRes.json();
    assert.equal(admJson.summaryStats.totalPoints, 10);
    assert.equal(admJson.summaryStats.categoryBreakdown.donation, 10);
    assert.equal(admJson.summaryStats.suspiciousSignals, 1);

    // /api/impact/summary includes centralized policy metadata
    const sumReq = new Request("http://localhost/api/impact/summary?periodMonth=2026-12");
    sumReq.supabaseClient = createInMemorySupabase({ authUser: regularUser, initialData: baseData });
    const sumJson = await (await summaryGet(sumReq)).json();
    assert.equal(sumJson.data.policy.monthlyTotalCap, 100);
    assert.equal(sumJson.data.policy.categories.recurring_giving.pointsPerCycle, 5);
  });

  // 6. Frontend UI & SQL SECURITY DEFINER search_path checks
  await runTest("6. UI Workflow Integrity & SQL Fixed search_path Security Check", async () => {
    const scoresUi = fs.readFileSync(path.join(process.cwd(), "app/dashboard/scores/page.js"), "utf8");
    const charityUi = fs.readFileSync(path.join(process.cwd(), "app/dashboard/charity/page.js"), "utf8");
    const adminPartUi = fs.readFileSync(path.join(process.cwd(), "app/admin/participation/page.js"), "utf8");
    const sql = fs.readFileSync(path.join(process.cwd(), "supabase/migrations/20261208000000_objective2_impact_score.sql"), "utf8");

    assert.ok(!scoresUi.includes("addImpactScore"), "Legacy manual point form must be removed from scores page");
    assert.ok(!charityUi.includes("Volunteer (+30)"), "Legacy fake +30 volunteer button must be removed");
    assert.ok(!charityUi.includes("Share (+5)"), "Legacy fake +5 share button must be removed");
    assert.ok(adminPartUi.includes("/api/admin/volunteering/"), "Admin UI must use protected volunteering review route");

    // Verify every SECURITY DEFINER function in Objective 2 SQL sets search_path cleanly
    const secDefMatches = sql.match(/SECURITY DEFINER SET search_path = public, pg_temp/g) || [];
    assert.equal(secDefMatches.length, 6, "All 6 SECURITY DEFINER functions must lock search_path = public, pg_temp");
    assert.ok(sql.includes("GRANT EXECUTE ON FUNCTION public.recalculate_user_impact_totals"));
  });

  const failed = results.filter((r) => !r.passed);
  console.log(`\nObjective 3 Summary: ${results.length - failed.length}/${results.length} tests passed.`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
