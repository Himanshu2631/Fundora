/**
 * Objective 2 Automated Verification Suite — Impact Score Engine
 *
 * Tests all required scoring rules, monthly caps, partial awards, concurrency locking,
 * payment/refund integration, activity verification workflows, currency conversion,
 * RLS & ledger immutability safeguards, and privacy-safe leaderboards hermetically.
 *
 * Run with:
 *   $env:NODE_ENV='test'; $env:EMAIL_MOCK_MODE='true'; node --import ./scratch/alias-loader.mjs scratch/test_objective2_impact_engine.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

process.env.NODE_ENV = "test";
process.env.EMAIL_MOCK_MODE = "true";

import {
  SCORING_TIMEZONE,
  MONTHLY_TOTAL_CAP,
  IMPACT_CATEGORIES,
  getKolkataPeriodMonth,
  convertToInr,
  calculateOneTimeDonationPoints,
  calculateRecurringCyclePoints,
  calculateVolunteerHoursPoints,
  calculateReferralPoints,
  calculateSharePoints,
  applyMonthlyCap,
} from "../lib/impact/scoringConfig.js";
import {
  awardImpactPoints,
  reverseImpactPoints,
  awardPaymentImpactPoints,
  reconcilePaymentRefundImpact,
  qualifyAndRewardReferralForPayment,
  reviewVolunteerSubmission,
  verifyCampaignShareVisit,
  getUserImpactSummary,
  getLeaderboardData,
} from "../services/impactEngineService.js";
import { processStripeWebhookEvent } from "../services/webhookService.js";
import { allocateCharity } from "../services/charityService.js";
import { recordImpactEvent } from "../services/impactScoreService.js";
import { addImpactScore, updateImpactScore, deleteImpactScore } from "../services/impactService.js";
import { GET as impactSummaryGet } from "../app/api/impact/summary/route.js";
import { GET as leaderboardGet } from "../app/api/impact/leaderboard/route.js";
import { GET as volunteerGet, POST as volunteerPost } from "../app/api/impact/volunteering/route.js";
import { PATCH as adminVolunteerPatch } from "../app/api/admin/volunteering/[id]/route.js";
import { POST as referralPost } from "../app/api/impact/referrals/route.js";
import { POST as sharePost } from "../app/api/impact/shares/route.js";
import { POST as shareVerifyPost } from "../app/api/impact/shares/verify/route.js";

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
            err = { code: "23505", message: "duplicate key value violates unique constraint idx_scores_idempotency_key" };
            break;
          }
          if (
            table === "volunteer_submissions" &&
            db[table].some(
              (v) =>
                v.user_id === item.user_id &&
                v.charity_id === item.charity_id &&
                v.activity_date === item.activity_date &&
                ["pending", "approved"].includes(v.status)
            )
          ) {
            err = { code: "23505", message: "duplicate key value violates unique constraint idx_unique_active_volunteer_submission" };
            break;
          }
          if (table === "referrals" && db[table].some((r) => r.referred_user_id === item.referred_user_id)) {
            err = { code: "23505", message: "duplicate key value violates unique constraint referrals_referred_user_id_key" };
            break;
          }
          if (
            table === "campaign_shares" &&
            db[table].some(
              (s) => s.user_id === item.user_id && s.charity_id === item.charity_id && s.period_month === item.period_month
            )
          ) {
            err = { code: "23505", message: "duplicate key value violates unique constraint idx_unique_share_user_charity_month" };
            break;
          }
          if (table === "stripe_webhook_events" && db[table].some((e) => e.stripe_event_id === item.stripe_event_id)) {
            err = { code: "23505", message: "duplicate key value violates unique constraint" };
            break;
          }
          if (table === "payments" && item.stripe_invoice_id && db[table].some((p) => p.stripe_invoice_id === item.stripe_invoice_id)) {
            err = { code: "23505", message: "duplicate key value violates unique constraint" };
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
          single: async () => ({ data: singleData, error: err }),
          maybeSingle: async () => ({ data: singleData, error: err }),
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
          } else if (opts.onConflict === "user_id,charity_id") {
            idx = db[table].findIndex((r) => r.user_id === item.user_id && r.charity_id === item.charity_id);
          }
          if (idx !== -1) {
            db[table][idx] = { ...db[table][idx], ...item, updated_at: new Date().toISOString() };
            results.push(db[table][idx]);
          } else {
            const row = {
              id: item.id || nextId(table.slice(0, 4)),
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              ...item,
            };
            db[table].push(row);
            results.push(row);
          }
        }
        return {
          select: () => ({
            single: async () => ({ data: results[0] || null, error: null }),
            then: (resolve) => resolve({ data: results, error: null }),
          }),
          then: (resolve) => resolve({ data: results, error: null }),
        };
      },

      update(updates) {
        const filters = [];
        const applyUpdate = () => {
          const updated = [];
          db[table] = db[table].map((row) => {
            const match = filters.every((f) => {
              if (f.op === "in") return f.val.includes(row[f.col]);
              if (f.op === "neq") return row[f.col] !== f.val;
              return row[f.col] === f.val;
            });
            if (match) {
              const next = { ...row, ...updates, updated_at: new Date().toISOString() };
              updated.push(next);
              return next;
            }
            return row;
          });
          return updated;
        };

        const chain = {
          eq(col, val) {
            filters.push({ op: "eq", col, val });
            return chain;
          },
          neq(col, val) {
            filters.push({ op: "neq", col, val });
            return chain;
          },
          in(col, val) {
            filters.push({ op: "in", col, val });
            return chain;
          },
          select: () => ({
            single: async () => {
              const u = applyUpdate();
              return { data: u[0] || null, error: u[0] ? null : { message: "Not found" } };
            },
            maybeSingle: async () => {
              const u = applyUpdate();
              return { data: u[0] || null, error: null };
            },
            then: (resolve) => {
              const u = applyUpdate();
              return resolve({ data: u, error: null });
            },
          }),
          then: (resolve) => {
            const u = applyUpdate();
            return resolve({ data: u, error: null });
          },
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
  // 1. Scoring formulas & Asia/Kolkata timezone boundaries
  await runTest("1. Scoring Policy Rules, Caps & Asia/Kolkata Timezone", async () => {
    assert.equal(SCORING_TIMEZONE, "Asia/Kolkata");
    assert.equal(MONTHLY_TOTAL_CAP, 100);
    assert.equal(IMPACT_CATEGORIES.donation.monthlyCap, 30);
    assert.equal(IMPACT_CATEGORIES.recurring_giving.monthlyCap, 25);
    assert.equal(IMPACT_CATEGORIES.volunteering.monthlyCap, 20);
    assert.equal(IMPACT_CATEGORIES.referral.monthlyCap, 15);
    assert.equal(IMPACT_CATEGORIES.sharing.monthlyCap, 10);

    // IST boundary: Nov 30 18:00 UTC = Nov 30 23:30 IST; Nov 30 19:00 UTC = Dec 01 00:30 IST
    assert.equal(getKolkataPeriodMonth("2026-11-30T18:00:00Z"), "2026-11");
    assert.equal(getKolkataPeriodMonth("2026-11-30T19:00:00Z"), "2026-12");

    assert.equal(calculateOneTimeDonationPoints(1299, "inr").rawPoints, 12);
    assert.equal(calculateOneTimeDonationPoints(99, "inr").rawPoints, 0);
    assert.equal(calculateRecurringCyclePoints(), 5);
    assert.equal(calculateVolunteerHoursPoints(3), 15);
    assert.equal(calculateReferralPoints(), 10);
    assert.equal(calculateSharePoints(), 1);

    // Partial cap award test (referrals: 10 already used of 15 cap -> 2nd gets 5)
    const partialRef = applyMonthlyCap({ rawPoints: 10, categoryUsed: 10, totalMonthUsed: 10, activityType: "referral" });
    assert.equal(partialRef.awarded, 5);
    assert.equal(partialRef.partialAward, true);
  });

  // 2. Currency conversion
  await runTest("2. Currency Conversion to INR & Unsupported Rejection", async () => {
    assert.equal(convertToInr(100, "inr"), 100);
    assert.equal(convertToInr(10, "USD"), 835);
    const usdDon = calculateOneTimeDonationPoints(50, "usd");
    assert.equal(usdDon.amountInr, 4175);
    assert.equal(usdDon.rawPoints, 41);

    const eurDon = calculateOneTimeDonationPoints(10, "EUR");
    assert.equal(eurDon.rawPoints, 9);

    assert.throws(() => convertToInr(100, "XYZ"), /Unsupported payment currency/);
  });

  // 3. Mock, failed, pending payments & charity allocations earn ZERO points
  await runTest("3. Mock, Failed, Pending & Allocation Exclusion", async () => {
    const userId = "test-user-excl-1";
    const charityId = "char-excl-1";
    const supabase = createInMemorySupabase({
      initialData: {
        profiles: [{ id: userId, email: "excl@test.local", role: "user" }],
        charities: [{ id: charityId, name: "Clean Water", status: "Active" }],
      },
    });

    const mockPayRes = await awardPaymentImpactPoints(
      { id: "p-mock", user_id: userId, amount: 4999, status: "succeeded", payment_type: "one_time_donation", is_mock: true, verified_source: "mock_test", stripe_invoice_id: "mock-in-1" },
      { supabase }
    );
    assert.equal(mockPayRes.points_awarded, 0);

    const failPayRes = await awardPaymentImpactPoints(
      { id: "p-fail", user_id: userId, amount: 1500, status: "failed", payment_type: "one_time_donation", is_mock: false },
      { supabase }
    );
    assert.equal(failPayRes.points_awarded, 0);

    const pendPayRes = await awardPaymentImpactPoints(
      { id: "p-pend", user_id: userId, amount: 1500, status: "pending", payment_type: "subscription", is_mock: false },
      { supabase }
    );
    assert.equal(pendPayRes.points_awarded, 0);

    // Saving charity allocation preference must generate zero Impact Score points
    await allocateCharity(userId, charityId, 100, supabase);
    assert.equal(supabase.db.scores.length, 0);
  });

  // 4. Duplicate payment prevention & no double-counting as donation + recurring
  await runTest("4. Duplicate Payment Prevention & Single Category Attribution", async () => {
    const userId = "test-user-dup-1";
    const supabase = createInMemorySupabase({
      initialData: { profiles: [{ id: userId, email: "dup@test.local", role: "user" }] },
    });

    const oneTimePay = {
      id: "pay-ot-1",
      user_id: userId,
      amount: 1200,
      status: "succeeded",
      payment_type: "one_time_donation",
      currency: "inr",
      is_mock: false,
      created_at: "2026-12-05T10:00:00Z",
    };

    const first = await awardPaymentImpactPoints(oneTimePay, { supabase });
    assert.equal(first.points_awarded, 12);

    // Re-evaluating same payment (even if caller tries changing payment_type) is blocked by award:payment:pay-ot-1
    const second = await awardPaymentImpactPoints({ ...oneTimePay, payment_type: "subscription" }, { supabase });
    assert.equal(second.already_awarded, true);
    assert.equal(supabase.db.scores.length, 1);

    // Distinct recurring payment earns 5 pts (recurring_giving), NOT donation pts
    const subPay = {
      id: "pay-sub-1",
      user_id: userId,
      amount: 4999,
      status: "succeeded",
      payment_type: "subscription",
      currency: "inr",
      is_mock: false,
      created_at: "2026-12-05T10:05:00Z",
    };
    const subAward = await awardPaymentImpactPoints(subPay, { supabase });
    assert.equal(subAward.points_awarded, 5);
    assert.equal(supabase.db.impact_monthly_summaries[0].donation_points, 12);
    assert.equal(supabase.db.impact_monthly_summaries[0].recurring_points, 5);
    assert.equal(supabase.db.impact_monthly_summaries[0].total_points, 17);
  });

  // 5. Partial & full refund reversals through Stripe webhook handler
  await runTest("5. Webhook Payment Award & Partial/Full Refund Reversals", async () => {
    const userId = "test-user-wh-1";
    const referrerId = "test-user-ref-wh";
    const charityId = "char-wh-1";

    const supabase = createInMemorySupabase({
      initialData: {
        profiles: [
          { id: userId, email: "donor-wh@test.local", role: "user", stripe_customer_id: "cus_wh_1", impact_score_all_time: 0 },
          { id: referrerId, email: "referrer-wh@test.local", role: "user", referral_code: "FDR-REFWH1", impact_score_all_time: 0 },
        ],
        charities: [{ id: charityId, name: "Forest Reserve", status: "Active" }],
        referrals: [
          { id: "ref-wh-1", referrer_id: referrerId, referred_user_id: userId, referral_code: "FDR-REFWH1", status: "pending" },
        ],
      },
    });

    // Real verified one-time donation via checkout.session.completed (₹1,500)
    await processStripeWebhookEvent(
      {
        id: "evt_wh_don_1",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_wh_don_1",
            mode: "payment",
            payment_status: "paid",
            payment_intent: "pi_wh_don_1",
            customer: "cus_wh_1",
            amount_total: 150000,
            currency: "inr",
            metadata: { supabase_user_id: userId, charity_id: charityId },
          },
        },
      },
      { supabase, stripe: {} }
    );

    const donorSummary1 = await getUserImpactSummary(userId, undefined, { supabase });
    const refSummary1 = await getUserImpactSummary(referrerId, undefined, { supabase });
    assert.equal(donorSummary1.allTimeTotal, 15);
    assert.equal(refSummary1.allTimeTotal, 10, "Qualifying payment must award +10 referral points");

    // Partial refund of ₹600 -> net remaining ₹900 -> donor points drop from 15 to 9 (-6 reversal)
    await processStripeWebhookEvent(
      {
        id: "evt_wh_part_ref",
        type: "charge.refunded",
        data: { object: { id: "ch_wh_1", payment_intent: "pi_wh_don_1", amount_refunded: 60000 } },
      },
      { supabase, stripe: {} }
    );

    const donorSummary2 = await getUserImpactSummary(userId, undefined, { supabase });
    const refSummary2 = await getUserImpactSummary(referrerId, undefined, { supabase });
    assert.equal(donorSummary2.allTimeTotal, 9);
    assert.equal(refSummary2.allTimeTotal, 10, "Partial refund still leaves payment verified, so referral stays intact");

    // Full refund of ₹1,500 -> donor drops to 0, referral reverses from 10 to 0
    await processStripeWebhookEvent(
      {
        id: "evt_wh_full_ref",
        type: "charge.refunded",
        data: { object: { id: "ch_wh_1", payment_intent: "pi_wh_don_1", amount_refunded: 150000 } },
      },
      { supabase, stripe: {} }
    );

    const donorSummary3 = await getUserImpactSummary(userId, undefined, { supabase });
    const refSummary3 = await getUserImpactSummary(referrerId, undefined, { supabase });
    assert.equal(donorSummary3.allTimeTotal, 0);
    assert.equal(refSummary3.allTimeTotal, 0, "Full refund of qualifying payment must reverse referral points");
  });

  // 6. Self-referrals, duplicate referrals, partial 15-pt referral cap
  await runTest("6. Referral Qualification, Self-Referral Guard & 15-pt Partial Cap", async () => {
    const refUser = { id: "test-ref-owner", email: "owner@test.local" };
    const friend1 = { id: "test-friend-1", email: "friend1@test.local" };
    const friend2 = { id: "test-friend-2", email: "friend2@test.local" };
    const supabase = createInMemorySupabase({
      authUser: refUser,
      initialData: {
        profiles: [
          { id: refUser.id, email: refUser.email, role: "user", referral_code: "FDR-OWNER1" },
          { id: friend1.id, email: friend1.email, role: "user", referral_code: "FDR-FRND1" },
          { id: friend2.id, email: friend2.email, role: "user", referral_code: "FDR-FRND2" },
        ],
      },
    });

    // Self-referral attempt via POST /api/impact/referrals -> 400
    const selfReq = new Request("http://localhost/api/impact/referrals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ referralCode: "FDR-OWNER1" }),
    });
    selfReq.supabaseClient = supabase;
    const selfRes = await referralPost(selfReq);
    assert.equal(selfRes.status, 400);

    // Friend 1 claims owner's code -> pending (0 points yet)
    const friend1Client = {
      ...supabase,
      auth: { getUser: async () => ({ data: { user: friend1 }, error: null }) },
    };
    const claim1Req = new Request("http://localhost/api/impact/referrals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ referralCode: "FDR-OWNER1" }),
    });
    claim1Req.supabaseClient = friend1Client;
    const claim1Res = await referralPost(claim1Req);
    assert.equal(claim1Res.status, 201);
    assert.equal((await getUserImpactSummary(refUser.id, undefined, { supabase })).allTimeTotal, 0);

    // Mock payment from friend1 must NOT qualify referral
    await qualifyAndRewardReferralForPayment(
      { id: "p-mock-f1", user_id: friend1.id, amount: 499, status: "succeeded", is_mock: true, stripe_invoice_id: "mock-1" },
      { supabase }
    );
    assert.equal((await getUserImpactSummary(refUser.id, undefined, { supabase })).allTimeTotal, 0);

    // Friend 1 completes real payment -> owner earns +10 pts
    await qualifyAndRewardReferralForPayment(
      { id: "p-real-f1", user_id: friend1.id, amount: 499, status: "succeeded", is_mock: false, stripe_invoice_id: "in_f1", created_at: "2026-12-05T10:00:00Z" },
      { supabase }
    );
    assert.equal((await getUserImpactSummary(refUser.id, "2026-12", { supabase })).breakdown.referral.points, 10);

    // Friend 2 claims & pays in same month -> 2nd referral gets partial cap (+5 -> total 15)
    const friend2Client = {
      ...supabase,
      auth: { getUser: async () => ({ data: { user: friend2 }, error: null }) },
    };
    const claim2Req = new Request("http://localhost/api/impact/referrals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ referralCode: "FDR-OWNER1" }),
    });
    claim2Req.supabaseClient = friend2Client;
    assert.equal((await referralPost(claim2Req)).status, 201);

    await qualifyAndRewardReferralForPayment(
      { id: "p-real-f2", user_id: friend2.id, amount: 499, status: "succeeded", is_mock: false, stripe_invoice_id: "in_f2", created_at: "2026-12-06T10:00:00Z" },
      { supabase }
    );
    const ownerSummary = await getUserImpactSummary(refUser.id, "2026-12", { supabase });
    assert.equal(ownerSummary.breakdown.referral.points, 15);
    assert.equal(ownerSummary.breakdown.referral.remaining, 0);
  });

  // 7. Volunteering submission, unverified zero points, admin approval & revocation
  await runTest("7. Volunteering Workflow (Pending=0, Non-Admin=403, Admin Approve & Revoke)", async () => {
    const donor = { id: "test-vol-donor", email: "vol@test.local" };
    const admin = { id: "test-vol-admin", email: "adm@test.local" };
    const charityId = "char-vol-1";

    const supabase = createInMemorySupabase({
      authUser: donor,
      initialData: {
        profiles: [
          { id: donor.id, email: donor.email, role: "user" },
          { id: admin.id, email: admin.email, role: "admin" },
        ],
        charities: [{ id: charityId, name: "Clean Water Corps", status: "Active" }],
      },
    });

    const subReq = new Request("http://localhost/api/impact/volunteering", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        charityId,
        activityDate: "2026-12-05",
        hours: 3,
        description: "Organized neighborhood clean water testing kits.",
      }),
    });
    subReq.supabaseClient = supabase;
    const subRes = await volunteerPost(subReq);
    assert.equal(subRes.status, 201);
    const subJson = await subRes.json();
    assert.equal(subJson.pointsAwarded, 0);
    assert.equal((await getUserImpactSummary(donor.id, "2026-12", { supabase })).allTimeTotal, 0);

    // Duplicate same charity + date rejected -> 409
    const dupSubReq = new Request("http://localhost/api/impact/volunteering", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        charityId,
        activityDate: "2026-12-05",
        hours: 3,
        description: "Organized neighborhood clean water testing kits.",
      }),
    });
    dupSubReq.supabaseClient = supabase;
    const dupSubRes = await volunteerPost(dupSubReq);
    assert.equal(dupSubRes.status, 409);

    // Non-admin approval attempt -> 403
    const nonAdmApproveReq = new Request(`http://localhost/api/admin/volunteering/${subJson.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "approve" }),
    });
    nonAdmApproveReq.supabaseClient = supabase;
    const nonAdmRes = await adminVolunteerPatch(nonAdmApproveReq, { params: Promise.resolve({ id: subJson.data.id }) });
    assert.equal(nonAdmRes.status, 403);

    // Admin approves -> +15 pts
    const adminClient = {
      ...supabase,
      auth: { getUser: async () => ({ data: { user: admin }, error: null }) },
    };
    const admApproveReq = new Request(`http://localhost/api/admin/volunteering/${subJson.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "approve", approvedHours: 3 }),
    });
    admApproveReq.supabaseClient = adminClient;
    const admRes = await adminVolunteerPatch(admApproveReq, { params: Promise.resolve({ id: subJson.data.id }) });
    assert.equal(admRes.status, 200);
    assert.equal((await getUserImpactSummary(donor.id, "2026-12", { supabase })).breakdown.volunteering.points, 15);

    // Admin revokes -> points reversed back to 0
    const admRevokeReq = new Request(`http://localhost/api/admin/volunteering/${subJson.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "revoke", reviewNotes: "Attendance sheet mismatch" }),
    });
    admRevokeReq.supabaseClient = adminClient;
    const revRes = await adminVolunteerPatch(admRevokeReq, { params: Promise.resolve({ id: subJson.data.id }) });
    assert.equal(revRes.status, 200);
    assert.equal((await getUserImpactSummary(donor.id, "2026-12", { supabase })).allTimeTotal, 0);
  });

  // 8. Campaign sharing verification, self-click rejection, repeat dedup, and cooldown
  await runTest("8. Repeated Sharing Prevention, Self-Click Block & Cooldown", async () => {
    const sharer = { id: "test-sharer-1", email: "sharer@test.local" };
    const charity1 = "char-sh-1";
    const charity2 = "char-sh-2";
    const supabase = createInMemorySupabase({
      authUser: sharer,
      initialData: {
        profiles: [{ id: sharer.id, email: sharer.email, role: "user" }],
        charities: [
          { id: charity1, name: "Campaign One", status: "Active" },
          { id: charity2, name: "Campaign Two", status: "Active" },
        ],
      },
    });

    // Creating share link yields 0 points
    const createReq1 = new Request("http://localhost/api/impact/shares", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ charityId: charity1, channel: "whatsapp" }),
    });
    createReq1.supabaseClient = supabase;
    const createRes1 = await sharePost(createReq1);
    assert.equal(createRes1.status, 201);
    const { shareToken: token1 } = await createRes1.json();
    assert.equal((await getUserImpactSummary(sharer.id, undefined, { supabase })).allTimeTotal, 0);

    // Self-click fails 400
    const selfVerifyReq = new Request("http://localhost/api/impact/shares/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shareToken: token1, visitorFingerprint: "fp-self" }),
    });
    selfVerifyReq.supabaseClient = supabase;
    assert.equal((await shareVerifyPost(selfVerifyReq)).status, 400);

    // Distinct anonymous external visitor click succeeds (+1 pt)
    const anonClient = {
      ...supabase,
      auth: { getUser: async () => ({ data: { user: null }, error: { message: "Anon" } }) },
    };
    const extVerifyReq1 = new Request("http://localhost/api/impact/shares/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.55" },
      body: JSON.stringify({ shareToken: token1, visitorFingerprint: "fp-ext-1" }),
    });
    extVerifyReq1.supabaseClient = anonClient;
    const extRes1 = await shareVerifyPost(extVerifyReq1);
    assert.equal(extRes1.status, 200);
    const extJson1 = await extRes1.json();
    assert.equal(extJson1.pointsAwarded, 1);

    // Repeated visit on same campaign link does not award another point
    const extVerifyReq1b = new Request("http://localhost/api/impact/shares/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.55" },
      body: JSON.stringify({ shareToken: token1, visitorFingerprint: "fp-ext-1" }),
    });
    extVerifyReq1b.supabaseClient = anonClient;
    const extRes2 = await shareVerifyPost(extVerifyReq1b);
    assert.equal(extRes2.status, 200);
    const extJson2 = await extRes2.json();
    assert.equal(extJson2.alreadyVerified, true);
    assert.equal(extJson2.pointsAwarded, 0);

    // Creating a second campaign share works, but verifying immediately triggers 429 cooldown
    const createReq2 = new Request("http://localhost/api/impact/shares", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ charityId: charity2, channel: "link" }),
    });
    createReq2.supabaseClient = supabase;
    const { shareToken: token2 } = await (await sharePost(createReq2)).json();

    const cooldownReq = new Request("http://localhost/api/impact/shares/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shareToken: token2, visitorFingerprint: "fp-ext-2" }),
    });
    cooldownReq.supabaseClient = anonClient;
    const cooldownRes = await shareVerifyPost(cooldownReq);
    assert.equal(cooldownRes.status, 429);
  });

  // 9. Concurrent award requests cannot bypass monthly caps
  await runTest("9. Concurrent Award Requests Strictly Respect Category & Monthly Caps", async () => {
    const userId = "test-user-conc-1";
    const supabase = createInMemorySupabase({
      initialData: { profiles: [{ id: userId, email: "conc@test.local", role: "user" }] },
    });

    // Launch 6 parallel ₹1,000 one-time donation awards (60 raw pts total, monthly donation cap = 30)
    const parallelPayResults = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((i) =>
        awardImpactPoints(
          {
            userId,
            activityType: "donation",
            sourceReference: `payment:conc-${i}`,
            idempotencyKey: `award:payment:conc-${i}`,
            rawPoints: 10,
            periodMonth: "2026-12",
            action: "verified_one_time_donation",
            description: `Concurrent Donation ${i}`,
          },
          { supabase }
        )
      )
    );

    const totalAwarded = parallelPayResults.reduce((sum, r) => sum + (Number(r.points_awarded) || 0), 0);
    assert.equal(totalAwarded, 30, "Sum of concurrent donation awards must never exceed 30 monthly cap");

    const summary = await getUserImpactSummary(userId, "2026-12", { supabase });
    assert.equal(summary.breakdown.donation.points, 30);
    assert.equal(summary.monthlyTotal, 30);
  });

  // 10. RLS & Client Mutation Safeguards
  await runTest("10. RLS Lockdown & Client Tampering Restrictions", async () => {
    await assert.rejects(() => recordImpactEvent("u1", { action: "hack", points: 999 }), /disabled/);
    await assert.rejects(() => addImpactScore("u1", 50, "2026-12-07"), /disabled/);
    await assert.rejects(() => updateImpactScore("id1", "u1", { score: 999 }), /immutable/);
    await assert.rejects(() => deleteImpactScore("id1"), /immutable/);

    // Static verification of Objective 2 SQL RLS & triggers
    const sqlPath = path.join(process.cwd(), "supabase/migrations/20261208000000_objective2_impact_score.sql");
    const sql = fs.readFileSync(sqlPath, "utf8");
    assert.ok(sql.includes('DROP POLICY IF EXISTS "Users can insert their own scores" ON public.scores'));
    assert.ok(sql.includes('DROP POLICY IF EXISTS "Users can update their own scores" ON public.scores'));
    assert.ok(sql.includes('DROP POLICY IF EXISTS "Users can delete their own scores" ON public.scores'));
    assert.ok(sql.includes('DROP POLICY IF EXISTS "Scores are viewable by authenticated users" ON public.scores'));
    assert.ok(sql.includes("CREATE TRIGGER trg_guard_scores_ledger_mutations"));
    assert.ok(sql.includes("CREATE TRIGGER trg_prevent_scores_ledger_delete"));
    assert.ok(sql.includes("CREATE TRIGGER trg_guard_profile_privileged_columns") || sql.includes("guard_profile_privileged_columns()"));
    assert.ok(sql.includes("REVOKE ALL ON FUNCTION public.award_impact_points"));
  });

  // 11. Monthly vs All-Time Totals & Privacy-Safe Leaderboard API
  await runTest("11. Monthly vs All-Time Totals & Privacy-Safe Leaderboard API", async () => {
    const userA = { id: "test-lb-a", email: "secret-a@test.local" };
    const userB = { id: "test-lb-b", email: "secret-b@test.local" };
    const supabase = createInMemorySupabase({
      authUser: userA,
      initialData: {
        profiles: [
          { id: userA.id, email: userA.email, full_name: "Alice Impact", role: "user", account_status: "active", impact_score_all_time: 0 },
          { id: userB.id, email: userB.email, full_name: "Bob Impact", role: "user", account_status: "active", impact_score_all_time: 0 },
        ],
      },
    });

    // User A earns 20 pts in 2026-11 and 10 pts in 2026-12 (All-time = 30, Dec = 10)
    await awardImpactPoints(
      { userId: userA.id, activityType: "donation", sourceReference: "payment:nov-a", idempotencyKey: "award:nov-a", rawPoints: 20, periodMonth: "2026-11", action: "don", description: "Nov Gift" },
      { supabase }
    );
    await awardImpactPoints(
      { userId: userA.id, activityType: "donation", sourceReference: "payment:dec-a", idempotencyKey: "award:dec-a", rawPoints: 10, periodMonth: "2026-12", action: "don", description: "Dec Gift" },
      { supabase }
    );
    // User B earns 25 pts in 2026-12 (All-time = 25, Dec = 25)
    await awardImpactPoints(
      { userId: userB.id, activityType: "donation", sourceReference: "payment:dec-b", idempotencyKey: "award:dec-b", rawPoints: 25, periodMonth: "2026-12", action: "don", description: "Dec Gift" },
      { supabase }
    );

    const monthlyReq = new Request("http://localhost/api/impact/leaderboard?scope=monthly&periodMonth=2026-12");
    monthlyReq.supabaseClient = supabase;
    const monthlyJson = await (await leaderboardGet(monthlyReq)).json();
    assert.equal(monthlyJson.data.entries[0].displayName, "Bob Impact");
    assert.equal(monthlyJson.data.entries[0].score, 25);
    assert.equal(monthlyJson.data.entries[1].score, 10);

    const allTimeReq = new Request("http://localhost/api/impact/leaderboard?scope=all_time");
    allTimeReq.supabaseClient = supabase;
    const allTimeJson = await (await leaderboardGet(allTimeReq)).json();
    assert.equal(allTimeJson.data.entries[0].displayName, "Alice Impact");
    assert.equal(allTimeJson.data.entries[0].score, 30);

    // Privacy check: leaderboard payload must NOT leak emails, source references, or userB's ID
    const serialized = JSON.stringify(allTimeJson);
    assert.ok(!serialized.includes("secret-a@test.local"));
    assert.ok(!serialized.includes("secret-b@test.local"));
    assert.ok(!serialized.includes("test-lb-b"));
    assert.ok(!serialized.includes("payment:dec-b"));

    // Summary endpoint check
    const sumReq = new Request("http://localhost/api/impact/summary?periodMonth=2026-12");
    sumReq.supabaseClient = supabase;
    const sumJson = await (await impactSummaryGet(sumReq)).json();
    assert.equal(sumJson.data.monthlyTotal, 10);
    assert.equal(sumJson.data.allTimeTotal, 30);
  });

  const failed = results.filter((r) => !r.passed);
  console.log(`\nObjective 2 Summary: ${results.length - failed.length}/${results.length} tests passed.`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
