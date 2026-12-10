/**
 * Sign-off verification for Tasks 1, 3, and 4 fixes:
 *  - Task 1: charge.refunded webhook retry consistency & ordering (reconcile + distributions before payment status flip)
 *  - Task 3: strict stripe_livemode === true live reporting, null unclassified historical handling, ML filtering, and prod settlement blocking
 *  - Task 4: ML_API_KEY fail-closed client guard + FastAPI integration
 */
process.env.NODE_ENV = "test";
process.env.EMAIL_MOCK_MODE = "true";

import assert from "node:assert/strict";
import {
  isMockPaymentRecord,
  isSandboxStripePayment,
  isUnclassifiedHistoricalPayment,
  isVerifiedRealPayment,
  isVerifiedLiveFinancialContribution,
} from "../lib/payments.js";
import { buildCampaignViabilityPayload } from "../lib/ml/payloadMapper.js";
import { predictCampaignViability } from "../lib/ml/fastapi.js";
import { processStripeWebhookEvent } from "../services/webhookService.js";
import { PATCH as adminDistributionPatch } from "../app/api/admin/distributions/[id]/route.js";

function runPaymentClassificationTests() {
  const livePay = { id: "p-live", amount: 500, status: "succeeded", is_mock: false, verified_source: "stripe_webhook", stripe_livemode: true };
  const sandboxPay = { id: "p-sbx", amount: 500, status: "succeeded", is_mock: false, verified_source: "stripe_webhook", stripe_livemode: false };
  const histNullPay = { id: "p-null", amount: 500, status: "succeeded", is_mock: false, verified_source: "stripe_webhook", stripe_livemode: null };
  const mockPay = { id: "p-mock", amount: 500, status: "succeeded", is_mock: true, verified_source: "mock_test", stripe_livemode: false };

  assert.equal(isVerifiedLiveFinancialContribution(livePay), true);
  assert.equal(isVerifiedLiveFinancialContribution(sandboxPay), false);
  assert.equal(isVerifiedLiveFinancialContribution(histNullPay), false);
  assert.equal(isVerifiedLiveFinancialContribution(mockPay), false);

  assert.equal(isSandboxStripePayment(sandboxPay), true);
  assert.equal(isUnclassifiedHistoricalPayment(histNullPay), true);
  assert.equal(isUnclassifiedHistoricalPayment(mockPay), false);
  assert.equal(isUnclassifiedHistoricalPayment(livePay), false);
  assert.equal(isMockPaymentRecord(mockPay), true);
  assert.equal(isVerifiedRealPayment(livePay), true);
  console.log("[PASS] 1. Historical NULL, sandbox (false), mock, and live (true) classification helpers");
}

async function runMlFilteringTests() {
  const launchIso = "2026-09-01T10:00:00.000Z";
  const launchMs = new Date(launchIso).getTime();
  const campaign = {
    id: "CH-SIGNOFF",
    name: "Signoff Filter Test",
    description: "Testing exclusion of sandbox, unclassified historical, mock, and unsupported currency rows.",
    goal: 10000,
    category: "Education",
    country: "IN",
    created_at: launchIso,
  };
  const selections = [
    { id: "s1", user_id: "u1", charity_id: campaign.id, contribution_percentage: 50, created_at: new Date(launchMs + 1000 * 1000).toISOString() },
  ];
  const payments = [
    { id: "pay-sbx", user_id: "u1", amount: 500, currency: "inr", status: "succeeded", stripe_livemode: false, created_at: new Date(launchMs + 2000 * 1000).toISOString() },
    { id: "pay-null", user_id: "u1", amount: 500, currency: "inr", status: "succeeded", stripe_livemode: null, created_at: new Date(launchMs + 3000 * 1000).toISOString() },
    { id: "pay-eur", user_id: "u1", amount: 500, currency: "eur", status: "succeeded", stripe_livemode: true, created_at: new Date(launchMs + 4000 * 1000).toISOString() },
    { id: "pay-live-ok", user_id: "u1", amount: 1000, currency: "inr", status: "succeeded", stripe_livemode: true, created_at: new Date(launchMs + 5000 * 1000).toISOString() },
  ];

  const client = {
    from: (table) => {
      if (table === "charities") {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: campaign, error: null }) }) }) };
      }
      if (table === "user_charity_selections") {
        return { select: () => ({ eq: () => ({ data: selections, error: null }) }) };
      }
      if (table === "payments") {
        return {
          select: () => ({
            in: () => ({ then: async (r) => r({ data: payments, error: null }) }),
            eq: () => ({ then: async (r) => r({ data: [], error: null }) }),
            then: async (r) => r({ data: payments, error: null }),
          }),
        };
      }
      return { select: () => ({ eq: () => ({ data: [], error: null }) }) };
    },
  };

  const payload = await buildCampaignViabilityPayload(campaign.id, { supabaseClient: client });
  assert.equal(payload.donations.length, 1);
  assert.equal(payload.donations[0].amount, 500);
  console.log("[PASS] 2. ML payloadMapper excludes sandbox, unclassified NULL, and mismatched currency rows");
}

async function runProdSettlementBlockTests() {
  const prevEnv = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = "production";
  try {
    const mockDb = (paymentRow) => ({
      auth: { getUser: async () => ({ data: { user: { id: "admin-1" } }, error: null }) },
      from: (table) => {
        if (table === "profiles") {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: "admin-1", role: "admin" }, error: null }) }) }) };
        }
        if (table === "charity_distributions") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: "dist-1", payment_id: paymentRow.id, distribution_status: "pending_settlement", amount: 500 }, error: null }),
              }),
            }),
          };
        }
        if (table === "payments") {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: paymentRow, error: null }) }) }) };
        }
        return { select: () => ({ eq: () => ({ data: [], error: null }) }) };
      },
    });

    for (const badPay of [
      { id: "p-sbx", amount: 500, refunded_amount: 0, status: "succeeded", is_mock: false, stripe_livemode: false },
      { id: "p-null", amount: 500, refunded_amount: 0, status: "succeeded", is_mock: false, stripe_livemode: null },
    ]) {
      const req = new Request("http://localhost/api/admin/distributions/dist-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ distribution_status: "completed", settlement_reference: "UTR_12345" }),
      });
      req.supabaseClient = mockDb(badPay);
      const res = await adminDistributionPatch(req, { params: Promise.resolve({ id: "dist-1" }) });
      assert.equal(res.status, 400);
    }
    console.log("[PASS] 3. Live production settlement rejects both sandbox (false) and unclassified (null) payments");
  } finally {
    if (prevEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevEnv;
  }
}

async function runRefundOrderingAndRetryTest() {
  const payment = {
    id: "pay-ref-order",
    user_id: "user-order",
    charity_id: "ch-order",
    payment_type: "one_time_donation",
    amount: 500,
    refunded_amount: 0,
    currency: "inr",
    status: "succeeded",
    is_mock: false,
    stripe_payment_intent_id: "pi_order_test",
    verified_source: "stripe_webhook",
    stripe_livemode: false,
    created_at: "2026-12-10T10:00:00.000Z",
  };
  const dist = {
    id: "dist-order",
    payment_id: "pay-ref-order",
    allocated_percentage: 100,
    amount: 500,
    distribution_status: "pending_settlement",
  };
  const ledger = [
    {
      id: "sc-orig",
      user_id: "user-order",
      activity_type: "donation",
      source_reference: "payment:pay-ref-order",
      idempotency_key: "donation:payment:pay-ref-order",
      points_awarded: 5,
      activity_status: "verified",
      period_month: "2026-12",
      created_at: "2026-12-10T10:00:01.000Z",
    },
  ];
  const webhookEvents = [];
  let failDistOnce = true;
  let observedDistAmountWhenPaymentFlipped = null;

  const supabase = {
    rpc: async (fn, params) => {
      if (fn === "reverse_impact_points") {
        const dup = ledger.find((r) => r.idempotency_key === params.p_reversal_idempotency_key);
        if (dup) return { data: { already_reversed: true, status: "duplicate" }, error: null };
        const orig = ledger.find((r) => r.source_reference === params.p_source_reference && r.activity_type !== "reversal");
        const revAlready = ledger
          .filter((r) => r.source_reference === params.p_source_reference && r.activity_type === "reversal")
          .reduce((s, r) => s + Math.abs(r.points_awarded), 0);
        const remaining = (orig?.points_awarded || 0) - revAlready;
        const delta = Math.max(0, remaining - (params.p_target_remaining_points || 0));
        if (delta <= 0) return { data: { points_reversed: 0 }, error: null };
        ledger.push({
          id: `sc-${ledger.length + 1}`,
          user_id: orig?.user_id || "user-order",
          activity_type: "reversal",
          source_reference: params.p_source_reference,
          idempotency_key: params.p_reversal_idempotency_key,
          points_awarded: -delta,
          activity_status: "verified",
          reversal_of_id: orig?.id || null,
          period_month: "2026-12",
        });
        return { data: { status: "reversed", points_reversed: delta }, error: null };
      }
      return { data: null, error: null };
    },
    from: (table) => {
      if (table === "stripe_webhook_events") {
        return {
          insert: async (row) => {
            if (webhookEvents.some((e) => e.stripe_event_id === row.stripe_event_id)) {
              return { error: { code: "23505", message: "duplicate key" } };
            }
            webhookEvents.push({ id: "ev-1", ...row });
            return { error: null };
          },
          select: () => ({
            eq: (_col, val) => ({
              maybeSingle: async () => ({ data: webhookEvents.find((e) => e.stripe_event_id === val) || null, error: null }),
            }),
          }),
          update: (upd) => ({
            eq: (_col, val) => {
              const found = webhookEvents.find((e) => e.stripe_event_id === val || e.id === val);
              if (found) Object.assign(found, upd);
              return Promise.resolve({ error: null });
            },
          }),
        };
      }
      if (table === "payments") {
        return {
          select: () => ({
            eq: (_col, val) => ({
              maybeSingle: async () => ({ data: val === payment.stripe_payment_intent_id || val === payment.id ? payment : null, error: null }),
            }),
          }),
          update: (upd) => ({
            eq: () => {
              observedDistAmountWhenPaymentFlipped = dist.amount;
              Object.assign(payment, upd);
              return Promise.resolve({ error: null });
            },
          }),
        };
      }
      if (table === "charity_distributions") {
        return {
          select: () => ({
            eq: () => ({
              in: async () => ({ data: [dist], error: null }),
            }),
          }),
          update: (upd) => ({
            eq: async () => {
              if (failDistOnce) {
                failDistOnce = false;
                return { error: { message: "simulated transient DB write interruption" } };
              }
              Object.assign(dist, upd);
              return { error: null };
            },
          }),
        };
      }
      if (table === "scores") {
        return {
          select: () => ({
            eq: (_c1, v1) => ({
              in: () => ({
                order: async () => ({ data: ledger.filter((r) => r.source_reference === v1), error: null }),
              }),
              eq: async () => ({ data: ledger.filter((r) => r.reversal_of_id === v1), error: null }),
            }),
          }),
        };
      }
      if (table === "referrals") {
        return { select: () => ({ eq: () => ({ eq: async () => ({ data: [], error: null }) }) }) };
      }
      if (table === "profiles") {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
      }
      return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
    },
  };

  const refundEvt = {
    id: "evt_refund_retry_1",
    type: "charge.refunded",
    livemode: false,
    data: { object: { payment_intent: "pi_order_test", amount_refunded: 20000 } },
  };

  let threw = false;
  try {
    await processStripeWebhookEvent(refundEvt, { supabase, stripe: {} });
  } catch {
    threw = true;
  }
  assert.equal(threw, true);
  assert.equal(payment.status, "succeeded", "Payment status must remain succeeded when interrupted before completion");
  assert.equal(webhookEvents[0].status, "failed");

  const retryRes = await processStripeWebhookEvent(refundEvt, { supabase, stripe: {} });
  assert.equal(retryRes.duplicate, false);
  assert.equal(payment.status, "partially_refunded");
  assert.equal(dist.amount, 300);
  assert.equal(observedDistAmountWhenPaymentFlipped, 300, "Distribution amount must be 300 BEFORE payment flips to partially_refunded");
  assert.equal(ledger.filter((r) => r.activity_type === "reversal").length, 1, "No duplicate reversal on retry");
  assert.equal(ledger.find((r) => r.activity_type === "reversal").points_awarded, -2);
  console.log("[PASS] 4. Refund ordering & interrupted webhook retry consistency verified (no race, no duplicate reversal)");
}

async function runMlFailClosedClientTest() {
  const prevKey = process.env.ML_API_KEY;
  const prevUrl = process.env.ML_API_URL;
  const prevVercel = process.env.VERCEL_ENV;
  process.env.ML_API_URL = "http://127.0.0.1:8000";
  process.env.ML_API_KEY = "";
  process.env.VERCEL_ENV = "production";
  try {
    let blocked = false;
    try {
      await predictCampaignViability({});
    } catch (e) {
      blocked = String(e.message).includes("ML_API_KEY");
    }
    assert.equal(blocked, true);
    console.log("[PASS] 5. Next.js predictCampaignViability fails closed in production when ML_API_KEY is missing");
  } finally {
    if (prevKey === undefined) delete process.env.ML_API_KEY;
    else process.env.ML_API_KEY = prevKey;
    if (prevUrl === undefined) delete process.env.ML_API_URL;
    else process.env.ML_API_URL = prevUrl;
    if (prevVercel === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercel;
  }
}

runPaymentClassificationTests();
await runMlFilteringTests();
await runProdSettlementBlockTests();
await runRefundOrderingAndRetryTest();
await runMlFailClosedClientTest();
console.log("=== ALL SIGNOFF FIX TESTS PASSED (5/5) ===");
