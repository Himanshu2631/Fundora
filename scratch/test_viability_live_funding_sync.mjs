import assert from "node:assert/strict";
import { buildCampaignViabilityPayload } from "../lib/ml/payloadMapper.js";
import {
  getCampaignViabilityAssessments,
  getCampaignViabilityAssessmentById,
} from "../lib/ml/adminAssessmentService.js";
import { runCampaignViabilityAssessment } from "../lib/ml/assessmentRunner.js";

console.log("=== VIABILITY LIVE FUNDING SYNC & SANDBOX ATTRIBUTION TESTS ===");

const savedEnv = { ...process.env };

function makeSupabaseMock({ charities = [], campaigns = [], payments = [], selections = [], assessments = [] }) {
  return {
    auth: {
      getUser: async () => ({ data: { user: { id: "admin-1", email: "admin@test.local" } }, error: null }),
    },
    from(table) {
      const state = { table, filters: [], orderCols: [], limitN: null, rangePair: null };
      const applyFilters = (rows) => {
        let out = [...rows];
        for (const f of state.filters) {
          if (f.op === "eq") out = out.filter((r) => r[f.col] === f.val);
          else if (f.op === "in") out = out.filter((r) => f.vals.includes(r[f.col]));
        }
        return out;
      };
      const exec = () => {
        if (table === "profiles") return { data: [{ id: "admin-1", role: "admin" }], error: null };
        if (table === "charities") return { data: applyFilters(charities), error: null };
        if (table === "campaigns") return { data: applyFilters(campaigns), error: null };
        if (table === "payments") return { data: applyFilters(payments), error: null };
        if (table === "user_charity_selections") return { data: applyFilters(selections), error: null };
        if (table === "campaign_viability_assessments") {
          const filtered = applyFilters(assessments);
          const sliced = state.rangePair ? filtered.slice(state.rangePair[0], state.rangePair[1] + 1) : filtered;
          return { data: sliced, count: filtered.length, error: null };
        }
        return { data: [], error: null };
      };
      const chain = {
        select() { return chain; },
        eq(col, val) { state.filters.push({ op: "eq", col, val }); return chain; },
        in(col, vals) { state.filters.push({ op: "in", col, vals }); return chain; },
        order() { return chain; },
        limit(n) { state.limitN = n; return chain; },
        range(a, b) { state.rangePair = [a, b]; return chain; },
        maybeSingle: async () => {
          const res = exec();
          return { data: res.data?.[0] || null, error: null };
        },
        single: async () => {
          const res = exec();
          return { data: res.data?.[0] || null, error: null };
        },
        then(resolve, reject) {
          return Promise.resolve(exec()).then(resolve, reject);
        },
      };
      return chain;
    },
    rpc: async () => ({ data: [], error: null }),
  };
}

try {
  process.env.FUNDORA_RUNTIME_MODE = "hosted_sandbox";
  process.env.VERCEL_ENV = "production";
  process.env.STRIPE_SECRET_KEY = "sk_test_sandbox_123";

  const charityLaunch = "2026-12-10T18:18:41.000Z";
  const within48h = "2026-12-11T10:00:00.000Z";
  const after48h = "2026-12-17T07:56:44.000Z";

  const charityRow = {
    id: "charity-zero-hunger",
    name: "Zero Hunger Initiative",
    description: "Emergency clinical nutrition and food relief across rural districts.",
    category: "Healthcare",
    created_at: charityLaunch,
    status: "Active",
  };

  // 1. Charity benchmark with post-48h sandbox INR donations preserves strict 48h ML boundary while reporting current raised INR 352500
  const post48Db = makeSupabaseMock({
    charities: [charityRow],
    payments: [
      { id: "p1", charity_id: charityRow.id, user_id: "u1", amount: 250000, currency: "inr", status: "succeeded", payment_type: "one_time_donation", is_mock: false, stripe_livemode: false, event_occurred_at: after48h },
      { id: "p2", charity_id: charityRow.id, user_id: "u1", amount: 102500, currency: "inr", status: "succeeded", payment_type: "one_time_donation", is_mock: false, stripe_livemode: false, event_occurred_at: after48h },
      { id: "pmock", charity_id: charityRow.id, user_id: "u1", amount: 999999, currency: "inr", status: "succeeded", payment_type: "one_time_donation", is_mock: true, stripe_livemode: false, event_occurred_at: within48h },
    ],
  });

  const postPayload = await buildCampaignViabilityPayload(charityRow.id, { supabaseClient: post48Db });
  assert.equal(postPayload.donations.length, 0);
  assert.equal(postPayload.feature_snapshot.first_48h_raised_native, 0);
  assert.equal(postPayload.feature_snapshot.current_total_raised_native, 352500);
  assert.equal(postPayload.feature_snapshot.current_payment_count, 2);
  assert.equal(postPayload.feature_snapshot.current_funding_currency, "INR");
  assert.equal(postPayload.attribution_audit.status, "funded_after_48h_window");
  assert.equal(postPayload.attribution_audit.mock_payments_skipped, 1);
  console.log("PASS 1: Post-48h sandbox INR donations tracked in current_total_raised_native (352500) without leaking into 48h ML input.");

  // 2. Sandbox donations inside 48h on charity_benchmark convert INR -> USD at 0.0118 and feed ML donations
  const earlyDb = makeSupabaseMock({
    charities: [charityRow],
    payments: [
      { id: "p-early", charity_id: charityRow.id, user_id: "u1", amount: 50000, currency: "inr", status: "succeeded", payment_type: "one_time_donation", is_mock: false, stripe_livemode: false, event_occurred_at: within48h },
    ],
  });
  const earlyPayload = await buildCampaignViabilityPayload(charityRow.id, { supabaseClient: earlyDb });
  assert.equal(earlyPayload.donations.length, 1);
  assert.equal(earlyPayload.donations[0].amount, 590);
  assert.equal(earlyPayload.feature_snapshot.first_48h_raised_native, 50000);
  assert.equal(earlyPayload.feature_snapshot.first_48h_raised_usd, 590);
  assert.equal(earlyPayload.attribution_audit.sandbox_payments_included, 1);
  console.log("PASS 2: Sandbox INR donation within 48h converts accurately via INR->USD rate (50,000 INR -> 590 USD).");

  // 3. Real Production strictly rejects sandbox payments for charity_benchmark
  process.env.FUNDORA_RUNTIME_MODE = "real_production";
  process.env.STRIPE_SECRET_KEY = "sk_live_prod_123";
  const prodBlockedPayload = await buildCampaignViabilityPayload(charityRow.id, { supabaseClient: earlyDb });
  assert.equal(prodBlockedPayload.donations.length, 0);
  assert.equal(prodBlockedPayload.attribution_audit.sandbox_payments_included, 0);
  assert.equal(prodBlockedPayload.attribution_audit.mock_payments_skipped, 1);
  console.log("PASS 3: real_production strictly excludes sandbox payments from charity_benchmark inference.");

  // 4. Real Production rejects allowUnsupportedSocialFeatures on non-fixture finite campaigns
  const finiteCamp = {
    id: "camp-nonfix",
    charity_id: charityRow.id,
    title: "Rural Digital Literacy Labs",
    description: "Equipping community classrooms with laptops and solar power.",
    category: "Education",
    country: "IN",
    funding_goal: 75000,
    currency: "INR",
    start_at: charityLaunch,
    deadline_at: "2027-01-04T14:30:20.000Z",
    publication_status: "published",
    outcome_status: "ongoing",
    is_research_fixture: false,
  };
  const prodRunnerDb = makeSupabaseMock({ charities: [charityRow], campaigns: [finiteCamp] });
  const prodRunRes = await runCampaignViabilityAssessment(finiteCamp.id, {
    supabaseClient: prodRunnerDb,
    allowUnsupportedSocialFeatures: true,
    requireFiniteCampaign: true,
  });
  assert.equal(prodRunRes.success, false);
  assert.equal(prodRunRes.errorCategory, "insufficient_data");
  console.log("PASS 4: real_production blocks allowUnsupportedSocialFeatures on non-fixture finite campaigns.");

  // 5. Admin assessments list & detail resolve finite campaign titles, goal_reached, and charity_progress
  process.env.FUNDORA_RUNTIME_MODE = "hosted_sandbox";
  process.env.STRIPE_SECRET_KEY = "sk_test_sandbox_123";
  const listDb = makeSupabaseMock({
    charities: [charityRow],
    campaigns: [finiteCamp],
    payments: [
      { id: "cp1", campaign_id: finiteCamp.id, user_id: "u1", amount: 75500, currency: "inr", status: "succeeded", payment_type: "one_time_donation", is_mock: false, stripe_livemode: false, event_occurred_at: after48h },
      { id: "chp1", charity_id: charityRow.id, user_id: "u1", amount: 352500, currency: "inr", status: "succeeded", payment_type: "one_time_donation", is_mock: false, stripe_livemode: false, event_occurred_at: after48h },
    ],
    assessments: [
      {
        id: "ass-camp",
        campaign_id: finiteCamp.id,
        funding_campaign_id: finiteCamp.id,
        charity_id: charityRow.id,
        entity_kind: "campaign",
        viability_score: 12,
        risk_probability: 0.88,
        risk_level: "HIGH RISK",
        assessment_type: "reassessment",
        prediction_horizon_hours: 48,
        model_name: "XGBoost Champion",
        model_version: "xgboost_mdcc_48h_v1",
        model_type: "XGBClassifier",
        feature_snapshot: { first_48h_raised_native: 0, funding_goal_native: 75000, funding_goal_currency: "INR" },
        created_at: after48h,
      },
      {
        id: "ass-char",
        campaign_id: charityRow.id,
        funding_campaign_id: null,
        charity_id: charityRow.id,
        entity_kind: "charity_benchmark",
        viability_score: 27,
        risk_probability: 0.7261,
        risk_level: "HIGH RISK",
        assessment_type: "reassessment",
        prediction_horizon_hours: 48,
        model_name: "XGBoost Champion",
        model_version: "xgboost_mdcc_48h_v1",
        model_type: "XGBClassifier",
        feature_snapshot: { first_48h_raised_native: 0, funding_goal_native: 10000, funding_goal_currency: "USD" },
        created_at: charityLaunch,
      },
    ],
  });

  const tableRes = await getCampaignViabilityAssessments({ supabaseClient: listDb });
  assert.equal(tableRes.assessments[0].campaign_title, "Rural Digital Literacy Labs");
  assert.equal(tableRes.assessments[0].current_net_raised, 75500);
  assert.equal(tableRes.assessments[0].goal_reached, true);
  assert.equal(tableRes.assessments[1].campaign_title, "Zero Hunger Initiative");
  assert.equal(tableRes.assessments[1].current_net_raised, 352500);

  const detailRes = await getCampaignViabilityAssessmentById("ass-char", { supabaseClient: listDb });
  assert.equal(detailRes.charity_progress.net_raised, 352500);
  assert.equal(detailRes.charity_progress.verified_payment_count, 1);
  console.log("PASS 5: Admin table & detail resolve campaign titles, goal_reached=true (75500/75000), and charity_progress (352500).");

  console.log("=== ALL VIABILITY LIVE FUNDING SYNC TESTS PASSED (5/5) ===");
} finally {
  process.env = { ...savedEnv };
}
