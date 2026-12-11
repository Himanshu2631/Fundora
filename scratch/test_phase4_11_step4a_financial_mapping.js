/**
 * Fundora Phase 4.11 — Step 4A Test Suite
 * Verified Financial Feature Mapping & Accounting Rules Verification
 *
 * Covers:
 * 1. Failed and pending payments contribute zero verified revenue.
 * 2. Duplicate invoice/payment records are not double counted.
 * 3. Multiple charity allocations do not exceed applicable paid subscription amount.
 * 4. Currency units are normalized consistently.
 * 5. Allocations and payments outside the 24/48-hour window are excluded.
 * 6. Missing or ambiguous payment-to-charity attribution does not produce fabricated amounts.
 * 7. Existing 56-feature payload schema remains compatible with the live FastAPI service.
 */

import { buildCampaignViabilityPayload } from "../lib/ml/payloadMapper.js";
import { predictCampaignViability } from "../lib/ml/fastapi.js";

// Helper assertion function
function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

// Master mock creator for deterministic testing without mutating real databases
function createMockSupabase({ campaign, selections = [], payments = [] }) {
  return {
    from: (table) => {
      if (table === "charities") {
        return {
          select: () => ({
            eq: (f, v) => ({
              maybeSingle: async () => ({
                data: campaign && campaign[f] === v ? { ...campaign } : null,
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "user_charity_selections") {
        return {
          select: () => ({
            eq: (f, v) => ({
              data: selections.filter((s) => s[f] === v),
              error: null,
            }),
          }),
        };
      }
      if (table === "payments") {
        return {
          select: () => {
            const chain = {
              in: (f, vals) => ({
                then: async (resolve) => {
                  const filtered = payments.filter((p) => vals.includes(p[f]));
                  resolve({ data: filtered, error: null });
                },
              }),
              then: async (resolve) => {
                resolve({ data: payments, error: null });
              },
            };
            return chain;
          },
        };
      }
      return {
        select: () => ({
          eq: () => ({
            data: [],
            error: null,
          }),
        }),
      };
    },
  };
}

async function runStep4ATests() {
  console.log("======================================================================");
  console.log("FUNDORA PHASE 4.11 — STEP 4A: VERIFIED FINANCIAL FEATURE MAPPING TESTS");
  console.log("======================================================================\n");

  const launchIso = "2026-09-01T10:00:00.000Z";
  const launchMs = new Date(launchIso).getTime();

  const baseCampaign = {
    id: "CH-VERIFY-01",
    name: "Himalayan Forest Restoration Initiative",
    description: "Community-driven reforestation preserving biodiversity corridors in the Western Himalayas.",
    why_matters: "Prevents soil erosion and provides watershed protection for 200,000 residents.",
    impact: "Over 50,000 indigenous broadleaf saplings planted to date.",
    image_url: "/himalaya_forest.jpg",
    category: "Environment",
    country: "IN",
    goal: 50000.0,
    created_at: launchIso,
  };

  let totalTests = 0;
  let passedTests = 0;

  function trackTest(name, fn) {
    totalTests++;
    try {
      fn();
      passedTests++;
      console.log(`[PASS] ${name}`);
    } catch (err) {
      console.error(`[FAIL] ${name}: ${err.message}`);
    }
  }

  // --------------------------------------------------------------------------
  // TEST 1: Failed and pending payments contribute zero verified revenue
  // --------------------------------------------------------------------------
  {
    const mockSelections = [
      { id: "sel-fail", user_id: "user-failed", charity_id: baseCampaign.id, contribution_percentage: 50, created_at: new Date(launchMs + 3600 * 1000).toISOString() },
      { id: "sel-pend", user_id: "user-pending", charity_id: baseCampaign.id, contribution_percentage: 40, created_at: new Date(launchMs + 7200 * 1000).toISOString() },
    ];
    const mockPayments = [
      { id: "pay-1", user_id: "user-failed", amount: 1299.0, status: "failed", stripe_invoice_id: "in_failed_001", created_at: new Date(launchMs + 4000 * 1000).toISOString() },
      { id: "pay-2", user_id: "user-pending", amount: 499.0, status: "pending", stripe_invoice_id: "in_pending_001", created_at: new Date(launchMs + 7500 * 1000).toISOString() },
    ];

    const client = createMockSupabase({ campaign: baseCampaign, selections: mockSelections, payments: mockPayments });
    const payload = await buildCampaignViabilityPayload(baseCampaign.id, { supabaseClient: client });

    trackTest("Test 1A: Failed and pending payments produce zero donations", () => {
      assert(payload.donations.length === 0, `Expected 0 donations, got ${payload.donations.length}`);
      assert(payload.attribution_audit.total_verified_allocated_amount === 0, `Expected 0 total revenue, got ${payload.attribution_audit.total_verified_allocated_amount}`);
      assert(payload.attribution_audit.unsettled_payments_skipped === 2, `Expected 2 unsettled payments skipped, got ${payload.attribution_audit.unsettled_payments_skipped}`);
    });
  }

  // --------------------------------------------------------------------------
  // TEST 2: Duplicate invoice/payment records are not double counted
  // --------------------------------------------------------------------------
  {
    const mockSelections = [
      { id: "sel-dup", user_id: "user-dup", charity_id: baseCampaign.id, contribution_percentage: 50, created_at: new Date(launchMs + 3600 * 1000).toISOString() },
    ];
    const mockPayments = [
      // Same invoice delivered twice by webhook
      { id: "pay-dup-1", user_id: "user-dup", amount: 1000.0, status: "succeeded", stripe_invoice_id: "in_dup_unique_999", created_at: new Date(launchMs + 5000 * 1000).toISOString() },
      { id: "pay-dup-2", user_id: "user-dup", amount: 1000.0, status: "succeeded", stripe_invoice_id: "in_dup_unique_999", created_at: new Date(launchMs + 5100 * 1000).toISOString() },
    ];

    const client = createMockSupabase({ campaign: baseCampaign, selections: mockSelections, payments: mockPayments });
    const payload = await buildCampaignViabilityPayload(baseCampaign.id, { supabaseClient: client });

    trackTest("Test 2A: Deduplication by stripe_invoice_id prevents double counting", () => {
      assert(payload.donations.length === 1, `Expected exactly 1 donation after deduplication, got ${payload.donations.length}`);
      assert(payload.donations[0].amount === 500.0, `Expected 50% of 1000 = 500, got ${payload.donations[0].amount}`);
      assert(payload.attribution_audit.duplicate_payments_skipped === 1, `Expected 1 duplicate skipped, got ${payload.attribution_audit.duplicate_payments_skipped}`);
      assert(payload.attribution_audit.total_verified_allocated_amount === 500.0, `Expected 500.0 total revenue, got ${payload.attribution_audit.total_verified_allocated_amount}`);
    });
  }

  // --------------------------------------------------------------------------
  // TEST 3: Multiple charity allocations do not exceed the applicable paid subscription amount
  // --------------------------------------------------------------------------
  {
    const campaignB = { ...baseCampaign, id: "CH-VERIFY-02", name: "Clean Water Grid" };
    const campaignC = { ...baseCampaign, id: "CH-VERIFY-03", name: "Rural Education Initiative" };

    const userPayment = { id: "pay-multi", user_id: "user-split", amount: 1299.0, status: "succeeded", stripe_invoice_id: "in_split_001", created_at: new Date(launchMs + 10000 * 1000).toISOString() };

    const selA = [{ id: "sel-A", user_id: "user-split", charity_id: baseCampaign.id, contribution_percentage: 40, created_at: new Date(launchMs + 2000 * 1000).toISOString() }];
    const selB = [{ id: "sel-B", user_id: "user-split", charity_id: campaignB.id, contribution_percentage: 35, created_at: new Date(launchMs + 2000 * 1000).toISOString() }];
    const selC = [{ id: "sel-C", user_id: "user-split", charity_id: campaignC.id, contribution_percentage: 25, created_at: new Date(launchMs + 2000 * 1000).toISOString() }];

    const clientA = createMockSupabase({ campaign: baseCampaign, selections: selA, payments: [userPayment] });
    const clientB = createMockSupabase({ campaign: campaignB, selections: selB, payments: [userPayment] });
    const clientC = createMockSupabase({ campaign: campaignC, selections: selC, payments: [userPayment] });

    const payloadA = await buildCampaignViabilityPayload(baseCampaign.id, { supabaseClient: clientA });
    const payloadB = await buildCampaignViabilityPayload(campaignB.id, { supabaseClient: clientB });
    const payloadC = await buildCampaignViabilityPayload(campaignC.id, { supabaseClient: clientC });

    trackTest("Test 3A: Sum of pro-rata allocations across charities equals exactly the paid subscription fee (<= 100%)", () => {
      const amtA = payloadA.donations[0].amount;
      const amtB = payloadB.donations[0].amount;
      const amtC = payloadC.donations[0].amount;
      const sum = Math.round((amtA + amtB + amtC) * 100) / 100;

      assert(amtA === 519.6, `Charity A (40% of 1299) expected 519.6, got ${amtA}`);
      assert(amtB === 454.65, `Charity B (35% of 1299) expected 454.65, got ${amtB}`);
      assert(amtC === 324.75, `Charity C (25% of 1299) expected 324.75, got ${amtC}`);
      assert(sum === 1299.0, `Sum across all charities (${sum}) must equal paid subscription amount (1299.0)`);
    });
  }

  // --------------------------------------------------------------------------
  // TEST 4: Currency units are normalized consistently
  // --------------------------------------------------------------------------
  {
    const mockSelections = [
      { id: "sel-curr", user_id: "user-inr", charity_id: baseCampaign.id, contribution_percentage: 50, created_at: new Date(launchMs + 3600 * 1000).toISOString() },
    ];
    const mockPayments = [
      { id: "pay-inr", user_id: "user-inr", amount: 4999.0, status: "succeeded", stripe_invoice_id: "in_inr_001", created_at: new Date(launchMs + 5000 * 1000).toISOString() },
    ];

    const client = createMockSupabase({ campaign: baseCampaign, selections: mockSelections, payments: mockPayments });

    // With explicit exchange rate (e.g. 1 USD = ~83.33 INR, rate = 0.012)
    const payloadUsd = await buildCampaignViabilityPayload(baseCampaign.id, {
      supabaseClient: client,
      currency: "USD",
      exchangeRate: 0.012,
    });

    // Default 1:1 rate
    const payloadNative = await buildCampaignViabilityPayload(baseCampaign.id, {
      supabaseClient: client,
    });

    trackTest("Test 4A: Currency normalization applies exchange rate correctly and deterministically", () => {
      // 4999 * 0.012 = 59.988 -> 50% = 29.99
      assert(payloadUsd.donations[0].amount === 30.0 || payloadUsd.donations[0].amount === 29.99, `Normalized USD amount expected ~30.00, got ${payloadUsd.donations[0].amount}`);
      assert(payloadUsd.attribution_audit.currency === "USD", "Audit currency marked USD");
      assert(payloadUsd.attribution_audit.exchange_rate === 0.012, "Audit exchange rate recorded");

      // Default rate 1.0: 50% of 4999 = 2499.5
      assert(payloadNative.donations[0].amount === 2499.5, `Native rate expected 2499.5, got ${payloadNative.donations[0].amount}`);
    });
  }

  // --------------------------------------------------------------------------
  // TEST 5: Allocations and payments outside the 24/48-hour window are excluded
  // --------------------------------------------------------------------------
  {
    const mockSelections = [
      // 1h after launch (valid)
      { id: "sel-early", user_id: "user-early", charity_id: baseCampaign.id, contribution_percentage: 30, created_at: new Date(launchMs + 3600 * 1000).toISOString() },
      // 72h after launch (OUT OF WINDOW)
      { id: "sel-late", user_id: "user-late", charity_id: baseCampaign.id, contribution_percentage: 50, created_at: new Date(launchMs + 259200 * 1000).toISOString() },
    ];
    const mockPayments = [
      // Payment at 2h (valid)
      { id: "pay-early", user_id: "user-early", amount: 499.0, status: "succeeded", stripe_invoice_id: "in_early", created_at: new Date(launchMs + 7200 * 1000).toISOString() },
      // Payment at -2h before launch (OUT OF WINDOW: before campaign existed)
      { id: "pay-pre", user_id: "user-early", amount: 499.0, status: "succeeded", stripe_invoice_id: "in_pre", created_at: new Date(launchMs - 7200 * 1000).toISOString() },
      // Payment at 72h after launch (OUT OF WINDOW: post-48h)
      { id: "pay-late", user_id: "user-late", amount: 1299.0, status: "succeeded", stripe_invoice_id: "in_late", created_at: new Date(launchMs + 259200 * 1000).toISOString() },
    ];

    const client = createMockSupabase({ campaign: baseCampaign, selections: mockSelections, payments: mockPayments });
    const payload = await buildCampaignViabilityPayload(baseCampaign.id, { supabaseClient: client });

    trackTest("Test 5A: Events before launch or after 48 hours are strictly excluded", () => {
      assert(payload.donations.length === 1, `Expected exactly 1 donation in 48h window, got ${payload.donations.length}`);
      assert(payload.donations[0].amount === 149.7, `Expected 30% of 499 = 149.7, got ${payload.donations[0].amount}`);
      assert(payload.attribution_audit.selections_48h_count === 1, `Late selection excluded from 48h count`);
      assert(payload.attribution_audit.out_of_window_payments_skipped === 1, `Expected 1 out of window payment skipped, got ${payload.attribution_audit.out_of_window_payments_skipped}`);
    });
  }

  // --------------------------------------------------------------------------
  // TEST 6: Missing or ambiguous payment-to-charity attribution does not produce fabricated amounts
  // --------------------------------------------------------------------------
  {
    // User selected charity with 80% allocation, but has zero payments in the database
    const mockSelections = [
      { id: "sel-unpaid", user_id: "user-unpaid", charity_id: baseCampaign.id, contribution_percentage: 80, created_at: new Date(launchMs + 3600 * 1000).toISOString() },
    ];
    // No payments in DB
    const client = createMockSupabase({ campaign: baseCampaign, selections: mockSelections, payments: [] });
    const payload = await buildCampaignViabilityPayload(baseCampaign.id, { supabaseClient: client });

    trackTest("Test 6A: Selections without verified payment records produce zero revenue (NO FABRICATION)", () => {
      // In old code: Math.max(10, 80 * 5) = $400.00 would have been fabricated!
      assert(payload.donations.length === 0, `Expected 0 donations without verified payment, got ${payload.donations.length}`);
      assert(payload.attribution_audit.total_verified_allocated_amount === 0.0, "Total verified revenue is 0.0");
      assert(payload.attribution_audit.status === "verified_zero_or_unsupported", "Marked as verified zero or unsupported");
      assert(payload.attribution_audit.reason.includes("No settled subscription payments"), "Explains absence of settled payments");
    });
  }

  // --------------------------------------------------------------------------
  // TEST 7: Schema compatibility with live FastAPI service (port 8000)
  // --------------------------------------------------------------------------
  {
    process.env.ML_API_URL = process.env.ML_API_URL || "http://127.0.0.1:8000";

    // 7A: Test payload with verified allocated donations
    const mockSelections = [
      { id: "sel-live", user_id: "user-live", charity_id: baseCampaign.id, contribution_percentage: 50, created_at: new Date(launchMs + 3600 * 1000).toISOString() },
    ];
    const mockPayments = [
      { id: "pay-live", user_id: "user-live", amount: 200.0, status: "succeeded", stripe_invoice_id: "in_live_001", created_at: new Date(launchMs + 5000 * 1000).toISOString() },
    ];
    const client = createMockSupabase({ campaign: baseCampaign, selections: mockSelections, payments: mockPayments });
    const payloadWithDonations = await buildCampaignViabilityPayload(baseCampaign.id, { supabaseClient: client });

    let livePrediction1 = null;
    try {
      livePrediction1 = await predictCampaignViability(payloadWithDonations);
    } catch (e) {
      console.error("Live FastAPI call failed:", e);
    }

    trackTest("Test 7A: Grounded payload with verified allocations executes through live FastAPI endpoint", () => {
      assert(livePrediction1 !== null, "Prediction response returned from FastAPI");
      assert(typeof livePrediction1.viability_score === "number", "Viability score is numeric");
      assert(typeof livePrediction1.risk_probability === "number", "Risk probability is numeric");
      assert(typeof livePrediction1.risk_level === "string", "Risk level is string");
      assert(Array.isArray(livePrediction1.explanation.top_risk_factors), "SHAP explanation present");
    });

    // 7B: Test payload with zero donations (unsupported / zero attribution)
    const clientEmpty = createMockSupabase({ campaign: baseCampaign, selections: [], payments: [] });
    const payloadEmpty = await buildCampaignViabilityPayload(baseCampaign.id, { supabaseClient: clientEmpty });

    let livePrediction2 = null;
    try {
      livePrediction2 = await predictCampaignViability(payloadEmpty);
    } catch (e) {
      console.error("Live FastAPI call with zero donations failed:", e);
    }

    trackTest("Test 7B: Grounded payload with zero donations executes safely without Pydantic schema rejection", () => {
      assert(livePrediction2 !== null, "Prediction response returned from FastAPI for 0 donations");
      assert(livePrediction2.risk_level === "HIGH RISK", "Zero early donations correctly flagged as high risk by MDCC model");
      assert(livePrediction2.risk_probability > 0.8, "High risk probability due to zero early donations in MDCC distribution");
    });
  }

  console.log("\n----------------------------------------------------------------------");
  console.log(`STEP 4A TEST SUMMARY: ${passedTests}/${totalTests} TESTS PASSED`);
  console.log("----------------------------------------------------------------------\n");

  if (passedTests !== totalTests) {
    process.exit(1);
  }
}

runStep4ATests().catch((err) => {
  console.error("FATAL TEST SUITE ERROR:", err);
  process.exit(1);
});
