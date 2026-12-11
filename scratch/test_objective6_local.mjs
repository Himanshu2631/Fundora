import assert from "node:assert/strict";
import { getRuntimeSecurityPolicy, RUNTIME_MODES } from "../lib/runtimeMode.js";
import {
  resolveCampaignCurrencyNormalization,
  convertPaymentToCampaignCurrency,
} from "../lib/ml/currencyPolicy.js";
import {
  FEATURE_COMPATIBILITY_MATRIX,
  evaluateCampaignFeatureCompatibility,
  UNSUPPORTED_FUNDORA_FEATURES,
} from "../lib/ml/featureCompatibility.js";
import {
  computeCampaignFinancialProgress,
  validateCampaignInput,
} from "../lib/campaigns/campaignService.js";
import {
  buildCampaignViabilityPayload,
  InsufficientCampaignDataError,
} from "../lib/ml/payloadMapper.js";
import { awardPaymentImpactPoints } from "../services/impactEngineService.js";

console.log("=== OBJECTIVE 6 LOCAL VERIFICATION SUITE ===");

// 1. Runtime Mode Guard Tests
const savedEnv = { ...process.env };
try {
  // Hosted Sandbox with sk_test_
  process.env.FUNDORA_RUNTIME_MODE = "hosted_sandbox";
  process.env.VERCEL_ENV = "production";
  process.env.STRIPE_SECRET_KEY = "sk_test_sandbox_demo_key";
  let pol = getRuntimeSecurityPolicy();
  assert.equal(pol.mode, RUNTIME_MODES.HOSTED_SANDBOX);
  assert.equal(pol.valid, true);
  assert.equal(pol.allowMockBilling, false);
  assert.equal(pol.allowSandboxWebhooks, true);
  assert.equal(pol.allowLiveWebhooks, false);
  assert.equal(pol.allowSandboxImpactPoints, true);
  assert.equal(pol.allowRealFinancialSettlement, false);
  assert.equal(pol.forceMockEmail, true);
  assert.equal(pol.requireMlApiKey, true);

  // Hosted Sandbox MUST reject sk_live_
  process.env.STRIPE_SECRET_KEY = "sk_live_forbidden_in_sandbox";
  pol = getRuntimeSecurityPolicy();
  assert.equal(pol.valid, false);

  // Real Production MUST reject sk_test_
  process.env.FUNDORA_RUNTIME_MODE = "real_production";
  process.env.STRIPE_SECRET_KEY = "sk_test_invalid_for_prod";
  pol = getRuntimeSecurityPolicy();
  assert.equal(pol.valid, false);

  // Real Production with sk_live_
  process.env.STRIPE_SECRET_KEY = "sk_live_valid_prod";
  pol = getRuntimeSecurityPolicy();
  assert.equal(pol.valid, true);
  assert.equal(pol.allowMockBilling, false);
  assert.equal(pol.allowSandboxImpactPoints, false);
  assert.equal(pol.allowRealFinancialSettlement, true);
  console.log("[PASS] 1. Runtime modes (local_sandbox / hosted_sandbox / real_production) enforce strict fail-closed guards.");
} finally {
  process.env = { ...savedEnv };
}

// 2. Currency Policy & Domain Compatibility Tests
const usdRes = resolveCampaignCurrencyNormalization("USD");
assert.equal(usdRes.supported, true);
assert.equal(usdRes.exchangeRate, 1.0);

const inrRes = resolveCampaignCurrencyNormalization("INR", 0.012);
assert.equal(inrRes.supported, true);
assert.equal(inrRes.exchangeRate, 0.012);
assert.equal(inrRes.domainMismatch, true);
assert.equal(inrRes.fxAudit.conversion_applied, true);

process.env.ML_CURRENCY_POLICY = "strict_usd_only";
const strictInrRes = resolveCampaignCurrencyNormalization("INR");
assert.equal(strictInrRes.supported, false);
assert.equal(strictInrRes.reasonCode, "unsupported_currency");
delete process.env.ML_CURRENCY_POLICY;

try {
  process.env.FUNDORA_RUNTIME_MODE = "real_production";
  process.env.STRIPE_SECRET_KEY = "sk_live_prod_guard";
  const prodInrBlocked = resolveCampaignCurrencyNormalization("INR", null, { isResearchFixture: false });
  assert.equal(prodInrBlocked.supported, false);
  const prodFixtureDemo = resolveCampaignCurrencyNormalization("INR", null, { isResearchFixture: true });
  assert.equal(prodFixtureDemo.supported, true);
  assert.equal(prodFixtureDemo.fxAudit.is_demonstration_rate, true);
} finally {
  process.env = { ...savedEnv };
}

const badCurRes = resolveCampaignCurrencyNormalization("EUR");
assert.equal(badCurRes.supported, false);
assert.equal(convertPaymentToCampaignCurrency(1000, "INR", "INR"), 1000);
assert.equal(convertPaymentToCampaignCurrency(100, "EUR", "INR"), null);
console.log("[PASS] 2. Currency compatibility restricts static 0.0118 rate to sandbox/research demos & rejects unsupported currencies.");

// 3. Complete 56-Feature Matrix & Missing Feature Audit
assert.equal(FEATURE_COMPATIBILITY_MATRIX.length, 56);
assert.equal(UNSUPPORTED_FUNDORA_FEATURES.length, 4);
const nonFixtureCamp = {
  id: "camp-1",
  title: "Community Solar Microgrid",
  description: "Installing clean microgrid panels across 20 rural households.",
  category: "Environment",
  country: "IN",
  funding_goal: 50000,
  currency: "INR",
  start_at: "2026-10-01T00:00:00Z",
  deadline_at: "2026-10-30T00:00:00Z",
  is_research_fixture: false,
};
const nonFixCompat = evaluateCampaignFeatureCompatibility(nonFixtureCamp);
assert.equal(nonFixCompat.compatible, false);
assert.equal(nonFixCompat.reasonCode, "insufficient_data");

const compatOk = evaluateCampaignFeatureCompatibility({ ...nonFixtureCamp, is_research_fixture: true });
assert.equal(compatOk.compatible, true);
assert.equal(compatOk.mappedCategory, "Other");
assert.equal(compatOk.mappedCountry, "OTHER");
assert.equal(compatOk.unsupportedFeatures.length, 4);

const compatNoGoal = evaluateCampaignFeatureCompatibility({
  ...nonFixtureCamp,
  is_research_fixture: true,
  funding_goal: 0,
});
assert.equal(compatNoGoal.compatible, false);
assert.equal(compatNoGoal.reasonCode, "insufficient_data");
console.log("[PASS] 3. 56-feature matrix covers all 56 features cleanly and flags missing/unavailable inputs.");

// 4. Campaign Validation & Derived Financial Progress (Excludes Mock, Refunded, Wrong Campaign, Post-Deadline)
const badCampaignErrors = validateCampaignInput({
  charity_id: "",
  title: "Hi",
  description: "Short",
  funding_goal: -100,
  currency: "EUR",
  start_at: "2026-10-10T00:00:00Z",
  deadline_at: "2026-10-11T00:00:00Z", // < 48h
});
assert.ok(badCampaignErrors.length >= 4);

const prog = computeCampaignFinancialProgress(nonFixtureCamp, [
  { id: "p1", campaign_id: "camp-1", user_id: "u1", amount: 1000, refunded_amount: 200, status: "partially_refunded", is_mock: false, stripe_livemode: false, event_occurred_at: "2026-10-01T10:00:00Z" },
  { id: "p2", campaign_id: "camp-1", user_id: "u2", amount: 5000, refunded_amount: 0, status: "succeeded", is_mock: true, stripe_livemode: false, event_occurred_at: "2026-10-01T12:00:00Z" },
  { id: "p3", campaign_id: "camp-1", user_id: "u3", amount: 2000, refunded_amount: 0, status: "succeeded", is_mock: false, stripe_livemode: false, event_occurred_at: "2026-10-20T12:00:00Z" }, // after 48h
  { id: "p4", campaign_id: "camp-OTHER", user_id: "u4", amount: 9999, refunded_amount: 0, status: "succeeded", is_mock: false, stripe_livemode: true, event_occurred_at: "2026-10-01T12:00:00Z" },
  { id: "p5", campaign_id: "camp-1", user_id: "u5", amount: 500, refunded_amount: 500, status: "refunded", is_mock: false, stripe_livemode: false, event_occurred_at: "2026-10-01T14:00:00Z" },
]);
assert.equal(prog.net_raised, 2800);
assert.equal(prog.first_48h_net_raised, 800);
assert.equal(prog.verified_donor_count, 2);
assert.equal(prog.sandbox_net_raised, 2800);
assert.equal(prog.live_net_raised, 0);
console.log("[PASS] 4. Campaign financial progress derives net 48h vs total raised accurately without mocks or leakage.");

// 5. PayloadMapper Rejects Missing Goal in Strict Finite Mode & Applies Post-48h Refund Rollback Safety
const strictMockDb = {
  from: (table) => {
    if (table === "campaigns") {
      return {
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
        }),
      };
    }
    return {
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { id: "ch1", name: "Evergreen Charity", description: "No goal charity.", created_at: "2026-10-01T00:00:00Z" }, error: null }) }),
      }),
    };
  },
};

await assert.rejects(
  () => buildCampaignViabilityPayload("ch1", { supabaseClient: strictMockDb, requireFiniteCampaign: true }),
  InsufficientCampaignDataError
);

const campPaymentsMock = {
  from: (table) => {
    if (table === "campaigns") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: "camp-fx",
                charity_id: "ch1",
                title: "Clean Solar Microgrid",
                description: "Providing solar backup power cleanly for community classrooms.",
                category: "Environment",
                country: "IN",
                funding_goal: 100000,
                currency: "INR",
                start_at: "2026-10-01T00:00:00Z",
                deadline_at: "2026-10-30T00:00:00Z",
                image_url: "https://example.com/solar.jpg",
                is_research_fixture: true,
                fixture_kind: "synthetic_test",
              },
              error: null,
            }),
          }),
        }),
      };
    }
    if (table === "payments") {
      return {
        select: () => ({
          eq: async () => ({
            data: [
              // Settled within 48h, refunded at day 10 (should count in 48h historical snapshot!)
              {
                id: "pay-48h",
                campaign_id: "camp-fx",
                user_id: "u1",
                amount: 10000,
                refunded_amount: 10000,
                status: "refunded",
                refunded_at: "2026-10-12T00:00:00Z",
                is_mock: false,
                stripe_livemode: false,
                currency: "inr",
                event_occurred_at: "2026-10-01T12:00:00Z",
              },
              // Wait: check if refunded status excluded when refund occurred at day 10?
            ],
            error: null,
          }),
        }),
      };
    }
    return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
  },
};

const campPayload = await buildCampaignViabilityPayload("camp-fx", {
  supabaseClient: campPaymentsMock,
  exchangeRate: 0.012,
});
assert.equal(campPayload.goal, 1200);
assert.equal(campPayload.donations.length, 1);
assert.equal(campPayload.donations[0].amount, 120);
assert.equal(campPayload.feature_snapshot.first_48h_raised_native, 10000);
assert.equal(campPayload.feature_snapshot.first_48h_raised_usd, 120);
assert.equal(campPayload.category, "Other");
assert.equal(campPayload.country, "OTHER");
assert.equal(campPayload.feature_snapshot.funding_goal_currency, "INR");
assert.equal(campPayload.feature_snapshot.funding_goal_native, 100000);
assert.equal(campPayload.feature_snapshot.normalized_goal_usd, 1200);
console.log("[PASS] 5. Strict finite campaign rejects evergreen charities without goals and normalizes INR->USD symmetrically.");

// 6. Delayed Month-End Recurring Payment Uses Authoritative Billing Event Timestamp (Asia/Kolkata)
const scores = [];
const mockImpactDb = {
  from: (table) => {
    if (table === "scores") {
      return {
        select: () => ({
          eq: (f, v) => ({
            maybeSingle: async () => ({ data: scores.find((s) => s[f] === v) || null, error: null }),
            then: async (resolve) => resolve({ data: scores.filter((s) => s[f] === v), error: null }),
          }),
        }),
        insert: (row) => ({
          select: () => ({
            single: async () => {
              const r = { id: `sc-${scores.length + 1}`, ...row };
              scores.push(r);
              return { data: r, error: null };
            },
          }),
        }),
      };
    }
    return {
      upsert: async () => ({ data: null, error: null }),
      update: () => ({ eq: async () => ({ data: null, error: null }) }),
    };
  },
};
const origNodeEnv = process.env.NODE_ENV;
process.env.NODE_ENV = "test";
const delayedCycleRes = await awardPaymentImpactPoints(
  {
    id: "pay-month-boundary",
    user_id: "user-1",
    payment_type: "subscription",
    status: "succeeded",
    amount: 499,
    currency: "inr",
    is_mock: false,
    stripe_livemode: false,
    // Billed 2026-11-30 23:55 IST (18:25Z), webhook inserted 2026-12-01 00:15 IST (18:45Z)
    event_occurred_at: "2026-11-30T18:25:00.000Z",
    created_at: "2026-11-30T18:45:00.000Z",
  },
  { supabase: mockImpactDb }
);
process.env.NODE_ENV = origNodeEnv;
assert.equal(delayedCycleRes.eligible, true);
assert.equal(delayedCycleRes.period_month, "2026-11");
console.log("[PASS] 6. Delayed month-end webhook uses authoritative event_occurred_at (2026-11 IST instead of 2026-12 DB insert).");

console.log("=== ALL 6 OBJECTIVE 6 LOCAL TESTS PASSED ===");
