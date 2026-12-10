/**
 * Phase 4.8: Final Deployed Staging Smoke Test Suite
 *
 * Verifies the deployed/staged Fundora application across:
 * 1. Next.js Viability Route Handlers
 * 2. Live FastAPI Inference Engine (/health, /status, /predict/viability)
 * 3. Remote Staging Supabase Connectivity & History Retrieval
 * 4. Admin RBAC & Cron Bearer Token Security Enforcement
 * 5. Vercel Cron Configuration & Schedule Compatibility Audit
 * 6. User-Facing Viability & Admin Monitoring on Ordinary Baseline Campaigns
 * 7. Zero Residual Write Verification
 */

import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";

if (fs.existsSync(".env.local")) {
  dotenv.config({ path: ".env.local" });
}

import {
  checkFastApiHealth,
  predictCampaignViability,
} from "../lib/ml/fastapi.js";
import {
  getCampaignViabilityAssessment,
  getCampaignViabilityAssessmentHistory,
} from "../lib/ml/assessmentService.js";
import {
  getCampaignViabilityAssessments,
  getCampaignViabilitySummary,
} from "../lib/ml/adminAssessmentService.js";
import {
  verifyCronAuthorization,
} from "../lib/ml/assessmentScheduler.js";
import { GET as userCampaignViabilityRoute } from "../app/api/campaigns/[id]/viability/route.js";
import { GET as userCharityViabilityRoute } from "../app/api/charities/[id]/viability/route.js";
import { GET as adminAssessmentsRoute } from "../app/api/admin/assessments/route.js";
import { GET as adminSummaryRoute } from "../app/api/admin/assessments/summary/route.js";
import { GET as cronRoute } from "../app/api/cron/viability-assessment/route.js";

async function runPhase48Audit() {
  console.log("==================================================================");
  console.log("FUNDORA — PHASE 4.8: FINAL STAGING SMOKE TEST & READ-ONLY AUDIT");
  console.log("==================================================================\n");

  const matrix = [];

  function record(section, testName, status, details = "") {
    matrix.push({ section, testName, status, details });
    const mark = status === "PASS" ? "✓" : status === "FAIL" ? "✗" : "⚠";
    console.log(`[${mark} ${status}] [${section}] ${testName}${details ? ` — ${details}` : ""}`);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const mlApiUrl = process.env.ML_API_URL || "http://127.0.0.1:8000";
  const cronSecret = process.env.CRON_SECRET;

  // -------------------------------------------------------------------------
  // 1. Next.js Viability Route Architecture Verification
  // -------------------------------------------------------------------------
  console.log("--- 1. Next.js Viability Route Architecture ---");
  const routesToCheck = [
    { name: "User Campaign Viability", path: "app/api/campaigns/[id]/viability/route.js" },
    { name: "User Charity Viability (Alias)", path: "app/api/charities/[id]/viability/route.js" },
    { name: "Admin Assessments List", path: "app/api/admin/assessments/route.js" },
    { name: "Admin Assessment Detail", path: "app/api/admin/assessments/[id]/route.js" },
    { name: "Admin Assessments Summary", path: "app/api/admin/assessments/summary/route.js" },
    { name: "Admin ML Assessments (Alias)", path: "app/api/admin/ml/assessments/route.js" },
    { name: "Vercel Cron Trigger", path: "app/api/cron/viability-assessment/route.js" },
  ];

  let allRoutesExist = true;
  for (const r of routesToCheck) {
    if (fs.existsSync(r.path)) {
      record("1. Route Architecture", r.name, "PASS", `Verified ${r.path}`);
    } else {
      record("1. Route Architecture", r.name, "FAIL", `Missing ${r.path}`);
      allRoutesExist = false;
    }
  }

  // -------------------------------------------------------------------------
  // 2. FastAPI Staging URL, /health, /status, and /predict/viability
  // -------------------------------------------------------------------------
  console.log("\n--- 2. FastAPI ML Service Live Probe ---");
  try {
    const health = await checkFastApiHealth();
    if (health.healthy) {
      record("2. FastAPI Service", "Health Probe (/health)", "PASS", `Status 200 from ${mlApiUrl}/health`);
    } else {
      record("2. FastAPI Service", "Health Probe (/health)", "FAIL", `Unhealthy: ${health.error}`);
    }

    // Status probe
    const statusRes = await fetch(`${mlApiUrl}/status`);
    if (statusRes.ok) {
      const statusData = await statusRes.json();
      const isReady = statusData.status === "ready" && statusData.model_loaded === true;
      record(
        "2. FastAPI Service",
        "Predictor Status (/status)",
        isReady ? "PASS" : "FAIL",
        `Model: ${statusData.model_type}, Features: ${statusData.n_features}, Calibration: ${statusData.calibration_status}`
      );
    } else {
      record("2. FastAPI Service", "Predictor Status (/status)", "FAIL", `HTTP ${statusRes.status}`);
    }

    // Live Inference probe with a 48h campaign fixture
    const predictionFixture = {
      campaign_id: "test-smoke-probe-001",
      title: "Clean Water Well Construction",
      description: "Providing clean sustainable drinking water to rural communities lacking basic infrastructure.",
      category: "Environment",
      country: "US",
      goal: 15000,
      currency: "USD",
      launch_date: "2026-10-24T12:00:00Z",
      donations: [
        { amount: 50, timestamp: "2026-10-24T14:00:00Z" },
        { amount: 100, timestamp: "2026-10-25T09:00:00Z" },
        { amount: 25, timestamp: "2026-10-26T08:00:00Z" },
      ],
      updates_count_48h: 2,
      comments_count_48h: 5,
      shares_count_48h: 42,
      has_video: true,
      image_count: 3,
    };

    const inferenceRes = await predictCampaignViability(predictionFixture);
    const validInference =
      typeof inferenceRes.viability_score === "number" &&
      typeof inferenceRes.risk_probability === "number" &&
      ["LOW RISK", "MEDIUM RISK", "HIGH RISK"].includes(inferenceRes.risk_level) &&
      inferenceRes.model?.n_features === 56 &&
      Array.isArray(inferenceRes.explanation?.top_risk_factors);

    if (validInference) {
      record(
        "2. FastAPI Service",
        "ML Inference Probe (/predict/viability)",
        "PASS",
        `Score: ${inferenceRes.viability_score}/100, Risk: ${inferenceRes.risk_level} (p=${inferenceRes.risk_probability}), SHAP Top Factors: ${inferenceRes.explanation.top_risk_factors.length}`
      );
    } else {
      record("2. FastAPI Service", "ML Inference Probe (/predict/viability)", "FAIL", "Invalid inference response structure");
    }
  } catch (err) {
    record("2. FastAPI Service", "ML Inference Probe", "FAIL", err.message);
  }

  // -------------------------------------------------------------------------
  // 3. Deployed Supabase Staging Connectivity & History Retrieval
  // -------------------------------------------------------------------------
  console.log("\n--- 3. Remote Staging Supabase Connectivity ---");
  const supabase = createClient(supabaseUrl, publishableKey);

  try {
    const { count: charityCount, error: cErr } = await supabase
      .from("charities")
      .select("*", { count: "exact", head: true });

    if (cErr) {
      record("3. Supabase Connectivity", "Charities Table Connection", "FAIL", cErr.message);
    } else {
      record(
        "3. Supabase Connectivity",
        "Charities Table Connection",
        charityCount === 4 ? "PASS" : "FAIL",
        `Found ${charityCount} baseline charities on remote host pnxtsqhqicewxcpciwbg.supabase.co`
      );
    }

    const { count: assessCount, error: aErr } = await supabase
      .from("campaign_viability_assessments")
      .select("*", { count: "exact", head: true });

    if (aErr) {
      record("3. Supabase Connectivity", "Assessments Table Connection", "FAIL", aErr.message);
    } else {
      record(
        "3. Supabase Connectivity",
        "Assessments Table Connection",
        assessCount === 0 ? "PASS" : "FAIL",
        `Found ${assessCount} assessments in remote database (clean baseline verified)`
      );
    }

    // Fetch baseline campaign for read-back testing
    const { data: firstCharity } = await supabase
      .from("charities")
      .select("id, name")
      .limit(1)
      .single();

    if (firstCharity) {
      const history = await getCampaignViabilityAssessmentHistory(firstCharity.id, {
        supabaseClient: supabase,
      });
      record(
        "3. Supabase Connectivity",
        "Assessment History Retrieval Probe",
        Array.isArray(history) && history.length === 0 ? "PASS" : "FAIL",
        `Retrieved history for baseline campaign '${firstCharity.name}' (count: ${history.length})`
      );
    }
  } catch (err) {
    record("3. Supabase Connectivity", "Remote Query Probe", "FAIL", err.message);
  }

  // -------------------------------------------------------------------------
  // 4. Admin RBAC and Cron Bearer-Token Enforcement
  // -------------------------------------------------------------------------
  console.log("\n--- 4. Authorization & Security Enforcement ---");

  // 4A. Cron Bearer Token Enforcement
  const unauthCronReq = new Request("http://localhost/api/cron/viability-assessment");
  const unauthCronRes = await cronRoute(unauthCronReq);
  const unauthCronJson = await unauthCronRes.json();
  const unauthCronBlocked = unauthCronRes.status === 401 && unauthCronJson.error?.includes("Unauthorized");
  record(
    "4. Security Enforcement",
    "Cron Missing Token Rejection",
    unauthCronBlocked ? "PASS" : "FAIL",
    `HTTP ${unauthCronRes.status}: ${unauthCronJson.error}`
  );

  const fakeCronReq = new Request("http://localhost/api/cron/viability-assessment", {
    headers: { authorization: "Bearer invalid_cron_token_123" },
  });
  const fakeCronRes = await cronRoute(fakeCronReq);
  const fakeCronJson = await fakeCronRes.json();
  const fakeCronBlocked = fakeCronRes.status === 401 && fakeCronJson.error?.includes("Unauthorized");
  record(
    "4. Security Enforcement",
    "Cron Invalid Token Rejection",
    fakeCronBlocked ? "PASS" : "FAIL",
    `HTTP ${fakeCronRes.status}: ${fakeCronJson.error}`
  );

  const cronVerification = verifyCronAuthorization({
    headers: { get: () => `Bearer ${cronSecret}` },
  });
  record(
    "4. Security Enforcement",
    "Cron Valid Token Verification",
    cronVerification.authorized === true ? "PASS" : "FAIL",
    "Authorized via server-side CRON_SECRET matching"
  );

  // 4B. Admin RBAC Enforcement
  const unauthAdminReq = new Request("http://localhost/api/admin/assessments");
  const unauthAdminRes = await adminAssessmentsRoute(unauthAdminReq);
  const unauthAdminJson = await unauthAdminRes.json();
  const unauthAdminBlocked = unauthAdminRes.status === 401;
  record(
    "4. Security Enforcement",
    "Admin Route Unauthenticated Rejection",
    unauthAdminBlocked ? "PASS" : "FAIL",
    `HTTP ${unauthAdminRes.status}: ${unauthAdminJson.error}`
  );

  // Authenticate admin session for valid authorization probe
  let adminClient = null;
  try {
    const authClient = createClient(supabaseUrl, publishableKey);
    const { data: authData } = await authClient.auth.signInWithPassword({
      email: "admin@sahayata.demo",
      password: "Admin@123",
    });

    if (authData?.user) {
      adminClient = authClient;
      const { assessments, pagination } = await getCampaignViabilityAssessments({
        supabaseClient: adminClient,
      });
      record(
        "4. Security Enforcement",
        "Admin Session Authorized Access",
        Array.isArray(assessments) ? "PASS" : "FAIL",
        `Admin access granted. Total count: ${pagination?.total || 0}`
      );
    } else {
      record("4. Security Enforcement", "Admin Session Authorized Access", "FAIL", "Admin sign-in failed");
    }
  } catch (err) {
    record("4. Security Enforcement", "Admin Session Authorized Access", "FAIL", err.message);
  }

  // -------------------------------------------------------------------------
  // 5. Deployed Vercel Cron Configuration & Schedule Compatibility
  // -------------------------------------------------------------------------
  console.log("\n--- 5. Vercel Cron Configuration & Plan Compatibility ---");
  try {
    const vercelConfigRaw = fs.readFileSync("vercel.json", "utf-8");
    const vercelConfig = JSON.parse(vercelConfigRaw);
    const cronItem = vercelConfig.crons?.[0];

    if (!cronItem) {
      record("5. Vercel Cron", "Cron Definition", "FAIL", "No crons defined in vercel.json");
    } else {
      const isExpectedPath = cronItem.path === "/api/cron/viability-assessment";
      const isDailySchedule = cronItem.schedule === "0 0 * * *";

      record(
        "5. Vercel Cron",
        "Cron Endpoint Path",
        isExpectedPath ? "PASS" : "FAIL",
        `Target: ${cronItem.path}`
      );

      record(
        "5. Vercel Cron",
        "Cron Schedule Definition",
        isDailySchedule ? "PASS" : "FAIL",
        `Schedule: '${cronItem.schedule}' (Daily at 00:00 UTC)`
      );

      // Compatibility check:
      // Vercel Hobby tier permits crons once per day. 0 0 * * * is exactly 1/day.
      // Vercel Pro tier permits crons up to 1/min.
      record(
        "5. Vercel Cron",
        "Vercel Hobby/Pro Plan Compatibility",
        isDailySchedule ? "PASS" : "FAIL",
        "Compatible with both Vercel Hobby (max 1/day) and Vercel Pro tiers."
      );
    }

    // Inspect execution logs status
    // Since Vercel CLI is not installed locally and no remote telemetry/Vercel token is attached,
    // we clearly document that live Vercel cloud cron logs are pending Vercel dashboard review.
    record(
      "5. Vercel Cron",
      "Vercel Cloud Execution Logs Probe",
      "BLOCKED",
      "No Vercel CLI / remote cloud log integration linked in local environment. Scheduled run requires Vercel Dashboard verification."
    );
  } catch (err) {
    record("5. Vercel Cron", "Vercel Config Parsing", "FAIL", err.message);
  }

  // -------------------------------------------------------------------------
  // 6. User-Facing Viability & Admin Monitoring on Baseline Campaigns
  // -------------------------------------------------------------------------
  console.log("\n--- 6. User-Facing & Admin Monitoring Probes on Baseline Campaigns ---");
  try {
    const { data: baselineCharities } = await supabase
      .from("charities")
      .select("id, name")
      .limit(1);

    const testCampaign = baselineCharities?.[0];
    if (testCampaign) {
      // 6A. User Campaign Viability Route
      const userCampaignReq = new Request(`http://localhost/api/campaigns/${testCampaign.id}/viability`);
      const userCampaignRes = await userCampaignViabilityRoute(userCampaignReq, {
        params: Promise.resolve({ id: testCampaign.id }),
      });
      const userCampaignJson = await userCampaignRes.json();

      record(
        "6. Baseline Monitoring",
        "User Campaign Viability Query",
        userCampaignRes.status === 200 && userCampaignJson.success === true && userCampaignJson.data === null
          ? "PASS"
          : "FAIL",
        `HTTP 200, returned null cleanly for unassessed campaign '${testCampaign.name}'`
      );

      // 6B. User Charity Viability Route Alias
      const userCharityReq = new Request(`http://localhost/api/charities/${testCampaign.id}/viability`);
      const userCharityRes = await userCharityViabilityRoute(userCharityReq, {
        params: Promise.resolve({ id: testCampaign.id }),
      });
      const userCharityJson = await userCharityRes.json();

      record(
        "6. Baseline Monitoring",
        "User Charity Viability Query (Alias)",
        userCharityRes.status === 200 && userCharityJson.success === true && userCharityJson.data === null
          ? "PASS"
          : "FAIL",
        `HTTP 200, returned null cleanly for unassessed charity '${testCampaign.name}'`
      );

      // 6C. User History Query (?history=true)
      const userHistoryReq = new Request(`http://localhost/api/campaigns/${testCampaign.id}/viability?history=true`);
      const userHistoryRes = await userCampaignViabilityRoute(userHistoryReq, {
        params: Promise.resolve({ id: testCampaign.id }),
      });
      const userHistoryJson = await userHistoryRes.json();

      record(
        "6. Baseline Monitoring",
        "User History Query (?history=true)",
        userHistoryRes.status === 200 && Array.isArray(userHistoryJson.history) && userHistoryJson.history.length === 0
          ? "PASS"
          : "FAIL",
        "HTTP 200, returned empty history array [] cleanly"
      );
    }

    // 6D. Admin Monitoring Summary Probe
    if (adminClient) {
      const summary = await getCampaignViabilitySummary({
        supabaseClient: adminClient,
      });

      const validSummary =
        summary.totalAssessed === 0 &&
        summary.highRiskCount === 0 &&
        summary.mediumRiskCount === 0 &&
        summary.lowRiskCount === 0;

      record(
        "6. Baseline Monitoring",
        "Admin Aggregate Summary Monitoring",
        validSummary ? "PASS" : "FAIL",
        `Total: ${summary.totalAssessed}, High: ${summary.highRiskCount}, Medium: ${summary.mediumRiskCount}, Low: ${summary.lowRiskCount}`
      );
    }

    // 6E. Confirm Zero Residual Records Created
    const { count: finalAssessCount } = await supabase
      .from("campaign_viability_assessments")
      .select("*", { count: "exact", head: true });

    record(
      "6. Baseline Monitoring",
      "Zero Write Guarantee",
      finalAssessCount === 0 ? "PASS" : "FAIL",
      `Assessments count strictly remained 0 (no records created during read-only probe)`
    );
  } catch (err) {
    record("6. Baseline Monitoring", "Monitoring Probe", "FAIL", err.message);
  }

  // -------------------------------------------------------------------------
  // Final Results Summary
  // -------------------------------------------------------------------------
  console.log("\n==================================================================");
  const passed = matrix.filter((m) => m.status === "PASS").length;
  const failed = matrix.filter((m) => m.status === "FAIL").length;
  const blocked = matrix.filter((m) => m.status === "BLOCKED").length;

  console.log(`PHASE 4.8 FINAL AUDIT SUMMARY:`);
  console.log(`PASS:    ${passed}`);
  console.log(`FAIL:    ${failed}`);
  console.log(`BLOCKED: ${blocked}`);
  console.log("==================================================================");

  return { matrix, passed, failed, blocked };
}

runPhase48Audit();
