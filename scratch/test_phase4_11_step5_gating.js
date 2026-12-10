/**
 * Phase 4.11 — Step 5: Safe ML Research Gating Verification Suite
 *
 * Tests:
 * 1. Public API allowlist for unauthenticated users (scores, risk levels, SHAP factors omitted)
 * 2. Public API allowlist for regular authenticated users (role === 'user')
 * 3. Email-spoofed non-admin users (admin@... with role === 'user') strictly denied research data
 * 4. Unexpected assessment fields proven blocked from leaking through public allowlist
 * 5. History endpoints (both query param ?history=true and /history route) strictly allowlisted for non-admins
 * 6. Admin user (role === 'admin') receives full research benchmark with metric_label and attribution audit
 * 7. Server-side protection on admin detail route and ML bridge (/api/admin/assessments/[id] and /api/ml/viability)
 * 8. Financial attribution audit correctness (dynamic amounts/currencies, non-donation language)
 * 9. UI component gating behavior (compact mode null for non-admin, neutral telemetry for full section)
 *
 * Run with: node scratch/test_phase4_11_step5_gating.js
 */

import assert from "node:assert";
import { GET as campaignViabilityHandler } from "../app/api/campaigns/[id]/viability/route.js";
import { GET as charityViabilityHandler } from "../app/api/charities/[id]/viability/route.js";
import { GET as campaignHistoryHandler } from "../app/api/campaigns/[id]/viability/history/route.js";
import { GET as charityHistoryHandler } from "../app/api/charities/[id]/viability/history/route.js";
import { GET as adminDetailHandler } from "../app/api/admin/assessments/[id]/route.js";
import { POST as mlBridgeHandler } from "../app/api/ml/viability/route.js";

// ============================================================
// MOCK DATA FIXTURES
// ============================================================

const MOCK_CAMPAIGN = {
  id: "charity-uuid-001",
  name: "Clean Water for All",
  description: "Constructing clean water wells in drought-affected villages.",
  category: "Clean Water",
  image_url: "/water.png",
  created_at: "2026-09-01T10:00:00Z",
};

const MOCK_ASSESSMENT_WITH_LEAKABLE_FIELDS = {
  id: "assess-uuid-001",
  campaign_id: "charity-uuid-001",
  viability_score: 82,
  risk_probability: 0.185,
  risk_level: "LOW RISK",
  assessment_type: "initial_48h",
  prediction_horizon_hours: 48,
  model_name: "Random Forest Champion",
  model_type: "RandomForestClassifier",
  n_features: 56,
  calibration: "Platt Scaling (Sigmoid)",
  base_rate_risk: 0.4996,
  top_risk_factors: ["Target goal is in top quartile"],
  top_supporting_factors: ["High early donor velocity", "Detailed campaign narrative"],
  detailed_risk_factors: [{ feature: "goal", impact: 0.12 }],
  detailed_supporting_factors: [{ feature: "early_donations_count", impact: 0.35 }],
  attribution_audit: {
    method: "verified_subscription_allocation",
    is_direct_donation: false,
    currency: "EUR",
    total_verified_allocated_amount: 145.5,
    deduped_succeeded_payments_count: 3,
    selections_48h_count: 4,
    status: "verified_attributed",
  },
  // UNEXPECTED / ACCIDENTAL DATABASE FIELDS THAT MUST NEVER LEAK:
  secret_internal_score: 99.4,
  leaked_model_weights: [0.1, 0.2, 0.3],
  debug_donor_hash: "secret_hash_value_999",
  internal_shap_array: [0.12, -0.45],
  created_at: "2026-09-03T10:00:00Z",
  updated_at: "2026-09-03T10:00:00Z",
};

const MOCK_HISTORY_RECORDS = [
  { ...MOCK_ASSESSMENT_WITH_LEAKABLE_FIELDS, id: "hist-001", created_at: "2026-09-02T10:00:00Z" },
  { ...MOCK_ASSESSMENT_WITH_LEAKABLE_FIELDS, id: "hist-002", created_at: "2026-09-03T10:00:00Z" },
];

// Helper to create mock Supabase client
function createMockClient({ user = null, role = null, email = null } = {}) {
  return {
    auth: {
      getUser: async () => ({
        data: {
          user: user
            ? {
                id: user,
                email: email || `${user}@example.com`,
              }
            : null,
        },
        error: user ? null : { message: "Not authenticated" },
      }),
    },
    from: (table) => {
      if (table === "profiles") {
        return {
          select: () => ({
            eq: () => {
              const res = {
                data: role ? { id: user, role, email: email || `${user}@example.com` } : null,
                error: null,
              };
              return {
                single: async () => res,
                maybeSingle: async () => res,
              };
            },
          }),
        };
      }
      if (table === "campaign_viability_assessments") {
        return {
          select: () => ({
            eq: (field, val) => ({
              order: () => ({
                limit: () => ({
                  then: async (resolve) => resolve({ data: MOCK_HISTORY_RECORDS, error: null }),
                }),
                then: async (resolve) => resolve({ data: MOCK_HISTORY_RECORDS, error: null }),
              }),
              maybeSingle: async () => ({
                data: val === "assess-uuid-001" || val === "charity-uuid-001"
                  ? { ...MOCK_ASSESSMENT_WITH_LEAKABLE_FIELDS, charities: MOCK_CAMPAIGN }
                  : null,
                error: null,
              }),
              single: async () => ({
                data: val === "assess-uuid-001" || val === "charity-uuid-001"
                  ? { ...MOCK_ASSESSMENT_WITH_LEAKABLE_FIELDS, charities: MOCK_CAMPAIGN }
                  : null,
                error: null,
              }),
              then: async (resolve) => resolve({
                data: [{ ...MOCK_ASSESSMENT_WITH_LEAKABLE_FIELDS, charities: MOCK_CAMPAIGN }],
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "charities") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: MOCK_CAMPAIGN, error: null }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      };
    },
  };
}

async function runStep5Tests() {
  console.log("=======================================================================");
  console.log("FUNDORA PHASE 4.11 — STEP 5: SAFE ML RESEARCH GATING VERIFICATION SUITE");
  console.log("=======================================================================\n");

  let totalChecks = 0;
  let passedChecks = 0;

  function check(desc, condition) {
    totalChecks++;
    try {
      assert(condition, desc);
      passedChecks++;
      console.log(`  ✓ ${desc}`);
    } catch (err) {
      console.error(`  ✗ FAIL: ${desc}`);
      console.error(`    ${err.message}`);
    }
  }

  // --------------------------------------------------------------------------
  // TEST 1: Unauthenticated Public API Access (Safe Allowlist Enforcement)
  // --------------------------------------------------------------------------
  console.log("TEST 1: Unauthenticated request to /api/campaigns/[id]/viability");
  {
    const req = {
      url: "http://localhost:3000/api/campaigns/charity-uuid-001/viability?history=true",
      supabaseClient: createMockClient({ user: null }),
    };
    const res = await campaignViabilityHandler(req, { params: Promise.resolve({ id: "charity-uuid-001" }) });
    check("Returns HTTP 200 OK", res.status === 200);

    const body = await res.json();
    check("Response has success: true", body.success === true);
    check("Status is 'research_restricted'", body.data?.status === "research_restricted");
    check("Informational message is returned", typeof body.data?.message === "string" && body.data.message.includes("restricted to administrative research"));

    // Verify ALLOWLIST strictly contains only safe public fields
    const safeKeys = new Set(["id", "campaign_id", "assessment_type", "status", "created_at", "message"]);
    const returnedKeys = Object.keys(body.data || {});
    const unexpectedKeys = returnedKeys.filter((k) => !safeKeys.has(k));
    check(`Only allowlisted keys returned (unexpected keys: [${unexpectedKeys.join(", ")}])`, unexpectedKeys.length === 0);

    // Verify RESTRICTED fields are completely omitted
    check("Viability score is omitted", body.data?.viability_score === undefined);
    check("Risk probability is omitted", body.data?.risk_probability === undefined);
    check("Risk level is omitted", body.data?.risk_level === undefined);
    check("Top supporting factors are omitted", body.data?.top_supporting_factors === undefined);
    check("Top risk factors are omitted", body.data?.top_risk_factors === undefined);
    check("Attribution audit is omitted", body.data?.attribution_audit === undefined);
    check("Model metadata (model_name) is omitted", body.data?.model_name === undefined);

    // Verify HISTORY is also allowlisted
    check("History is returned as an array", Array.isArray(body.history));
    check("History entries have status 'research_restricted'", body.history.every((h) => h.status === "research_restricted"));
    check("No history entry contains viability_score", body.history.every((h) => h.viability_score === undefined));
    check("No history entry contains risk_level", body.history.every((h) => h.risk_level === undefined));
  }

  // --------------------------------------------------------------------------
  // TEST 2: Authenticated Regular User Access (role === 'user')
  // --------------------------------------------------------------------------
  console.log("\nTEST 2: Authenticated regular user (role === 'user') request");
  {
    const req = {
      url: "http://localhost:3000/api/campaigns/charity-uuid-001/viability",
      supabaseClient: createMockClient({ user: "usr-reg-001", role: "user" }),
    };
    const res = await campaignViabilityHandler(req, { params: Promise.resolve({ id: "charity-uuid-001" }) });
    check("Returns HTTP 200 OK", res.status === 200);

    const body = await res.json();
    check("Regular user receives status 'research_restricted'", body.data?.status === "research_restricted");
    check("Regular user receives NO viability score", body.data?.viability_score === undefined);
    check("Regular user receives NO risk probability", body.data?.risk_probability === undefined);
    check("Regular user receives NO SHAP factors", body.data?.top_supporting_factors === undefined);
    check("Regular user receives NO attribution audit", body.data?.attribution_audit === undefined);
  }

  // --------------------------------------------------------------------------
  // TEST 3: Email-Spoofed Non-Admin User (admin@example.com with role === 'user')
  // --------------------------------------------------------------------------
  console.log("\nTEST 3: Email-spoofed user (email: 'admin@example.com', role: 'user')");
  {
    const req = {
      url: "http://localhost:3000/api/campaigns/charity-uuid-001/viability",
      supabaseClient: createMockClient({ user: "usr-spoof-001", role: "user", email: "admin@example.com" }),
    };
    const res = await campaignViabilityHandler(req, { params: Promise.resolve({ id: "charity-uuid-001" }) });
    check("Returns HTTP 200 OK", res.status === 200);

    const body = await res.json();
    check("Email-spoofed user denied research benchmark (status === 'research_restricted')", body.data?.status === "research_restricted");
    check("Email-spoofed user receives NO viability score", body.data?.viability_score === undefined);
    check("Email-spoofed user receives NO attribution audit", body.data?.attribution_audit === undefined);
    check("is_admin is not true", body.data?.is_admin !== true);
  }

  // --------------------------------------------------------------------------
  // TEST 4: Unexpected Field Leakage Proof (Explicit Allowlist Safety)
  // --------------------------------------------------------------------------
  console.log("\nTEST 4: Unexpected field leakage proof");
  {
    const req = {
      url: "http://localhost:3000/api/charities/charity-uuid-001/viability?history=true",
      supabaseClient: createMockClient({ user: null }),
    };
    const res = await charityViabilityHandler(req, { params: Promise.resolve({ id: "charity-uuid-001" }) });
    const body = await res.json();

    check("secret_internal_score does not leak", body.data?.secret_internal_score === undefined);
    check("leaked_model_weights does not leak", body.data?.leaked_model_weights === undefined);
    check("debug_donor_hash does not leak", body.data?.debug_donor_hash === undefined);
    check("internal_shap_array does not leak", body.data?.internal_shap_array === undefined);
    check("History entries also do not leak secret_internal_score", body.history.every((h) => h.secret_internal_score === undefined));
  }

  // --------------------------------------------------------------------------
  // TEST 5: Dedicated /history Sub-Routes Gating
  // --------------------------------------------------------------------------
  console.log("\nTEST 5: Dedicated /history sub-routes for campaigns and charities");
  {
    // Campaign history route
    const reqCamp = {
      url: "http://localhost:3000/api/campaigns/charity-uuid-001/viability/history",
      supabaseClient: createMockClient({ user: null }),
    };
    const resCamp = await campaignHistoryHandler(reqCamp, { params: Promise.resolve({ id: "charity-uuid-001" }) });
    check("Campaign /history returns HTTP 200 OK", resCamp.status === 200);
    const bodyCamp = await resCamp.json();
    check("Campaign /history data entries have status 'research_restricted'", bodyCamp.data.every((h) => h.status === "research_restricted"));
    check("Campaign /history data entries omit viability_score", bodyCamp.data.every((h) => h.viability_score === undefined));

    // Charity history alias route
    const reqChar = {
      url: "http://localhost:3000/api/charities/charity-uuid-001/viability/history",
      supabaseClient: createMockClient({ user: null }),
    };
    const resChar = await charityHistoryHandler(reqChar, { params: Promise.resolve({ id: "charity-uuid-001" }) });
    check("Charity /history returns HTTP 200 OK", resChar.status === 200);
    const bodyChar = await resChar.json();
    check("Charity /history data entries have status 'research_restricted'", bodyChar.data.every((h) => h.status === "research_restricted"));
    check("Charity /history data entries omit risk_level", bodyChar.data.every((h) => h.risk_level === undefined));
  }

  // --------------------------------------------------------------------------
  // TEST 6: Verified Administrator Receives Full Research Benchmark
  // --------------------------------------------------------------------------
  console.log("\nTEST 6: Verified administrator (role === 'admin') receives full research benchmark");
  {
    const req = {
      url: "http://localhost:3000/api/campaigns/charity-uuid-001/viability?history=true",
      supabaseClient: createMockClient({ user: "usr-admin-001", role: "admin" }),
    };
    const res = await campaignViabilityHandler(req, { params: Promise.resolve({ id: "charity-uuid-001" }) });
    check("Admin request returns HTTP 200 OK", res.status === 200);

    const body = await res.json();
    check("Admin receives is_admin: true", body.data?.is_admin === true);
    check("Admin receives is_experimental: true", body.data?.is_experimental === true);
    check("Admin receives metric_label identifying GoFundMe reference benchmark", body.data?.metric_label === "External Crowdfunding Viability Benchmark (GoFundMe Reference)");
    check("Admin receives prominent research_disclaimer", typeof body.data?.research_disclaimer === "string" && body.data.research_disclaimer.includes("NOT validated for Fundora's recurring-subscription"));
    check("Admin receives stored viability_score (82)", body.data?.viability_score === 82);
    check("Admin receives stored risk_level ('LOW RISK')", body.data?.risk_level === "LOW RISK");
    check("Admin receives stored risk_probability (0.185)", body.data?.risk_probability === 0.185);
    check("Admin receives supporting factors", Array.isArray(body.data?.top_supporting_factors) && body.data.top_supporting_factors.length === 2);
    check("Admin receives attribution_audit object", typeof body.data?.attribution_audit === "object");
    check("Admin receives full history array with scores", body.history.every((h) => h.is_admin === true && typeof h.viability_score === "number"));
  }

  // --------------------------------------------------------------------------
  // TEST 7: Financial Attribution Audit Correctness
  // --------------------------------------------------------------------------
  console.log("\nTEST 7: Financial attribution audit verification");
  {
    const req = {
      url: "http://localhost:3000/api/campaigns/charity-uuid-001/viability",
      supabaseClient: createMockClient({ user: "usr-admin-001", role: "admin" }),
    };
    const res = await campaignViabilityHandler(req, { params: Promise.resolve({ id: "charity-uuid-001" }) });
    const body = await res.json();
    const audit = body.data?.attribution_audit;

    check("Audit currency is dynamic (EUR, not hardcoded USD)", audit?.currency === "EUR");
    check("Attributed revenue amount is dynamic (145.50)", audit?.total_verified_allocated_amount === 145.5);
    check("Verified payment count is dynamic (3)", audit?.deduped_succeeded_payments_count === 3);
    check("Active selection count is dynamic (4)", audit?.selections_48h_count === 4);
    check("Audit status is dynamic ('verified_attributed')", audit?.status === "verified_attributed");
    check("is_direct_donation is strictly false (non-donation language)", audit?.is_direct_donation === false);
  }

  // --------------------------------------------------------------------------
  // TEST 8: Server-Side Protection on Admin Detail & ML Routes
  // --------------------------------------------------------------------------
  console.log("\nTEST 8: Server-side protection on admin detail & ML endpoints");
  {
    // 1. Admin Detail Route (/api/admin/assessments/[id])
    const unauthReq = { cookies: null };
    const unauthRes = await adminDetailHandler(unauthReq, { params: Promise.resolve({ id: "assess-uuid-001" }) });
    check("Unauthenticated call to admin detail route returns 401", unauthRes.status === 401);

    // 2. ML Bridge Route (/api/ml/viability)
    const unauthMlReq = { cookies: null, json: async () => ({}) };
    const unauthMlRes = await mlBridgeHandler(unauthMlReq);
    check("Unauthenticated call to /api/ml/viability returns 401", unauthMlRes.status === 401);

    // 3. Regular user to ML Bridge Route
    const regMlReq = {
      cookies: null,
      supabaseClient: createMockClient({ user: "reg-user", role: "user" }),
      json: async () => ({}),
    };
    const regMlRes = await mlBridgeHandler(regMlReq);
    check("Non-admin call to /api/ml/viability returns 403 Forbidden", regMlRes.status === 403);
  }

  // --------------------------------------------------------------------------
  // TEST 9: UI Component Integrity & Server-Side Admin Page Gating
  // --------------------------------------------------------------------------
  console.log("\nTEST 9: UI Component Integrity & Server-Side Admin Page Gating");
  {
    const fs = await import("node:fs/promises");
    const uiComponentCode = await fs.readFile("components/charity/EarlyViabilitySection.js", "utf-8");
    const serverPageCode = await fs.readFile("app/admin/assessments/[id]/page.js", "utf-8");
    const clientPageCode = await fs.readFile("app/admin/assessments/[id]/AssessmentDetailClient.js", "utf-8");

    // 1. Non-admin compact mode returns null
    check("EarlyViabilitySection compact mode returns null for non-admin/restricted", uiComponentCode.includes("if (isResearchRestricted) {\n    if (compact) {\n      // In compact mode, omit all experimental model badges and scores\n      return null;"));

    // 2. Non-admin full section renders "Community Telemetry & Support"
    check("EarlyViabilitySection renders neutral Community Telemetry & Support title", uiComponentCode.includes("Community Telemetry & Support"));

    // 3. Guarded factual fields in non-admin UI
    check("Category rendered only if present in database", uiComponentCode.includes("charity?.category"));
    check("Auditor score rendered only if present in database", uiComponentCode.includes("charity?.auditor_score != null"));
    check("Spending ratio rendered only if present in database", uiComponentCode.includes("charity?.spending_ratio != null"));

    // 4. Admin research banner and attribution audit in EarlyViabilitySection
    check("Admin view includes GoFundMe Reference warning banner", uiComponentCode.includes("External Crowdfunding Viability Benchmark (GoFundMe Reference)"));
    check("Admin view includes Financial Attribution Audit card", uiComponentCode.includes("Financial Attribution Audit"));

    // 5. Server-side page guards data access
    check("Server page imports verifyAdminUser", serverPageCode.includes("verifyAdminUser"));
    check("Server page redirects unauthenticated to /admin-login", serverPageCode.includes('redirect("/admin-login")'));
    check("Server page redirects non-admin to /dashboard", serverPageCode.includes('redirect("/dashboard")'));
    const bodyCode = serverPageCode.slice(serverPageCode.indexOf("export default async function"));
    check("Server page fetches assessment ONLY after admin check", bodyCode.indexOf("verifyAdminUser") < bodyCode.indexOf("getCampaignViabilityAssessmentById"));

    // 6. Admin client detail page displays proper benchmark title and audit card
    check("Admin detail client displays GoFundMe reference benchmark label", clientPageCode.includes("External Crowdfunding Viability Benchmark (GoFundMe Reference)"));
    check("Admin detail client renders Attribution Audit card with dynamic amounts", clientPageCode.includes("Financial Attribution Audit") && clientPageCode.includes("total_verified_allocated_amount"));
  }

  console.log("\n=======================================================================");
  console.log(`TOTAL CHECKS: ${totalChecks} | PASSED: ${passedChecks} | FAILED: ${totalChecks - passedChecks}`);
  console.log("=======================================================================\n");

  if (passedChecks !== totalChecks) {
    process.exit(1);
  }
}

runStep5Tests().catch((err) => {
  console.error("FATAL ERROR IN TEST SUITE:", err);
  process.exit(1);
});
