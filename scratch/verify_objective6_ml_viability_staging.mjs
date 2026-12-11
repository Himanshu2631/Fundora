/**
 * Objective 6 Section 5: Actual ML Viability Verification (xgboost_mdcc_48h_v1)
 * against isolated Next.js (http://127.0.0.1:3002) + FastAPI (http://127.0.0.1:8010)
 * + Fundora-Staging (wdaergsaridjapfqxrdh).
 *
 * Cleans up temporary test campaigns, payments, and test assessments after recording results.
 */
process.env.EMAIL_MOCK_MODE = "true";

import fs from "node:fs";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { buildCampaignViabilityPayload, InsufficientCampaignDataError } from "../lib/ml/payloadMapper.js";
import { isCampaignViabilityAssessmentEligible } from "../lib/ml/eligibilityService.js";
import { evaluateCampaignFeatureCompatibility } from "../lib/ml/featureCompatibility.js";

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
const ML_API_KEY = (process.env.ML_API_KEY || "").trim();
const NEXT_URL = process.env.PW_BASE_URL || "http://127.0.0.1:3002";
const ML_URL = process.env.ML_API_URL || "http://127.0.0.1:8010";

if (!SUPABASE_URL.includes("wdaergsaridjapfqxrdh")) {
  throw new Error("SAFETY ABORT: Must target Fundora-Staging (wdaergsaridjapfqxrdh)");
}

const adminService = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const checks = [];
function record(name, passed, detail) {
  checks.push({ name, passed, detail });
  console.log(`[${passed ? "PASS" : "FAIL"}] ${name} -> ${detail}`);
}

async function getSessionCookie(email) {
  const { data: linkData, error: linkErr } = await adminService.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (linkErr) throw linkErr;
  const jar = new Map();
  const ssr = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => Array.from(jar.entries()).map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
    },
  });
  const { data: otpData, error: otpErr } = await ssr.auth.verifyOtp({
    token_hash: linkData.properties.hashed_token,
    type: "magiclink",
  });
  if (otpErr) throw otpErr;
  const cookieHeader = Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return { user: otpData.user, cookieHeader };
}

function tierForScore(score) {
  if (score >= 70) return "LOW RISK";
  if (score >= 40) return "MEDIUM RISK";
  return "HIGH RISK";
}

async function run() {
  console.log("=== OBJECTIVE 6 SECTION 5: ML VIABILITY VERIFICATION (xgboost_mdcc_48h_v1) ===");
  const adminSess = await getSessionCookie("admin.staging@fundora-staging.test");
  const donorSess = await getSessionCookie("donor.staging@fundora-staging.test");

  // 1. FastAPI /status & ML_API_KEY auth check
  const statusRes = await fetch(`${ML_URL}/status`);
  const statusJson = await statusRes.json();
  record(
    "Active FastAPI serves xgboost_mdcc_48h_v1 (XGBClassifier) with raw_margin_log_odds SHAP",
    statusRes.ok &&
      statusJson.active_bundle === "xgboost_mdcc_48h_v1" &&
      statusJson.model_type === "XGBClassifier" &&
      statusJson.explanation_output_type === "raw_margin_log_odds",
    JSON.stringify({ bundle: statusJson.active_bundle, type: statusJson.model_type, shap: statusJson.explanation_output_type })
  );

  if (ML_API_KEY) {
    const noKeyRes = await fetch(`${ML_URL}/predict/viability`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const badKeyRes = await fetch(`${ML_URL}/predict/viability`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-ML-API-Key": "wrong-key-xyz" },
      body: JSON.stringify({}),
    });
    const donorAdminApiRes = await fetch(`${NEXT_URL}/api/admin/assessments/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: donorSess.cookieHeader },
      body: JSON.stringify({ campaignId: "ba1a2c35-60da-46b7-9da9-297f56187b75" }),
    });
    record(
      "ML API authentication & admin authorization fail closed (401/403)",
      noKeyRes.status === 401 && badKeyRes.status === 401 && donorAdminApiRes.status === 403,
      `noKey=${noKeyRes.status}, badKey=${badKeyRes.status}, donorRun=${donorAdminApiRes.status}`
    );
  }

  const { data: charities } = await adminService
    .from("charities")
    .select("id, name")
    .in("status", ["Active", "active"])
    .limit(1);
  const charityId = charities[0].id;

  const createdCampaignIds = [];
  const createdPaymentIds = [];
  const createdAssessmentIds = [];
  const inferenceExamples = [];

  try {
    // 2. <48h campaign rejection
    const startYoung = new Date(Date.now() - 18 * 3600 * 1000).toISOString();
    const deadlineFuture = new Date(Date.now() + 14 * 86400 * 1000).toISOString();
    const { data: youngCamp } = await adminService
      .from("campaigns")
      .insert({
        charity_id: charityId,
        title: "ML Verify Young Campaign <48h",
        description: "Campaign under 48 hours old to verify strict eligibility deferral.",
        category: "Medical",
        country: "IN",
        funding_goal: 50000,
        currency: "INR",
        start_at: startYoung,
        deadline_at: deadlineFuture,
        publication_status: "published",
        is_research_fixture: true,
        fixture_kind: "synthetic_test",
      })
      .select()
      .single();
    createdCampaignIds.push(youngCamp.id);

    const youngElig = await isCampaignViabilityAssessmentEligible(youngCamp, { supabaseClient: adminService });
    const youngRunRes = await fetch(`${NEXT_URL}/api/admin/assessments/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminSess.cookieHeader },
      body: JSON.stringify({ campaignId: youngCamp.id }),
    });
    const youngRunJson = await youngRunRes.json();
    record(
      "Campaigns younger than 48h are ineligible and produce zero premature assessments",
      !youngElig.eligible && youngRunJson?.skipped === true && !youngRunJson?.assessmentId,
      `eligible=${youngElig.eligible}, skipped=${youngRunJson?.skipped}, reason=${youngRunJson?.reason}`
    );

    // 3. Invalid goal / missing deadline / evergreen charity strict rejection & unsupported currency rejection
    let noFallbackErr = null;
    try {
      await buildCampaignViabilityPayload(charityId, {
        supabaseClient: adminService,
        requireFiniteCampaign: true,
      });
    } catch (e) {
      noFallbackErr = e;
    }

    let badEurErr = null;
    try {
      const mockEurClient = {
        from: (t) =>
          t === "campaigns"
            ? {
                select: () => ({
                  eq: () => ({
                    maybeSingle: async () => ({
                      data: {
                        id: "mock-eur-01",
                        title: "Euro Currency Fixture",
                        description: "Testing strict currency rejection on unsupported EUR.",
                        funding_goal: 5000,
                        currency: "EUR",
                        start_at: new Date(Date.now() - 72 * 3600 * 1000).toISOString(),
                        deadline_at: deadlineFuture,
                        is_research_fixture: true,
                      },
                      error: null,
                    }),
                  }),
                }),
              }
            : { select: () => ({ eq: async () => ({ data: [], error: null }) }) },
      };
      await buildCampaignViabilityPayload("mock-eur-01", { supabaseClient: mockEurClient });
    } catch (e) {
      badEurErr = e;
    }

    const incompat = evaluateCampaignFeatureCompatibility({
      id: charityId,
      title: "No Goal Or Deadline",
      description: "Evergreen partner without target.",
    });
    record(
      "Strict mode rejects missing goals/deadlines (no arbitrary ₹10k default) and unsupported EUR currency",
      noFallbackErr instanceof InsufficientCampaignDataError &&
        badEurErr?.code === "UNSUPPORTED_CURRENCY" &&
        !incompat.compatible,
      `strictErr=${noFallbackErr?.code}, eurErr=${badEurErr?.code}, compat=${incompat.compatible}`
    );

    // 4. First-48h financial feature extraction + post-cutoff & mock exclusion + INR->USD FX symmetry
    const startMature = new Date(Date.now() - 80 * 3600 * 1000).toISOString();
    const matureMs = new Date(startMature).getTime();
    const { data: inrCamp } = await adminService
      .from("campaigns")
      .insert({
        charity_id: charityId,
        title: "INR 48h Window & Mock Isolation Fixture",
        description: "Mature INR campaign testing 48h cutoff, FX normalization, mock filtering & missing social features.",
        category: "Environment",
        country: "IN",
        image_url: "https://example.org/cover.jpg",
        funding_goal: 50000,
        currency: "INR",
        start_at: startMature,
        deadline_at: deadlineFuture,
        publication_status: "published",
        is_research_fixture: true,
        fixture_kind: "synthetic_test",
      })
      .select()
      .single();
    createdCampaignIds.push(inrCamp.id);

    const { data: seedPays, error: seedPayErr } = await adminService
      .from("payments")
      .insert([
        {
          user_id: donorSess.user.id,
          charity_id: charityId,
          campaign_id: inrCamp.id,
          amount: 15000,
          currency: "INR",
          status: "succeeded",
          payment_type: "one_time_donation",
          is_mock: false,
          verified_source: "stripe_webhook",
          stripe_livemode: false,
          stripe_invoice_id: `inv_ml_early_${Date.now()}`,
          event_occurred_at: new Date(matureMs + 10 * 3600 * 1000).toISOString(),
        },
        {
          user_id: donorSess.user.id,
          charity_id: charityId,
          campaign_id: inrCamp.id,
          amount: 10000,
          currency: "INR",
          status: "succeeded",
          payment_type: "one_time_donation",
          is_mock: true,
          verified_source: "mock_test",
          stripe_invoice_id: `inv_ml_mock_${Date.now()}`,
          event_occurred_at: new Date(matureMs + 12 * 3600 * 1000).toISOString(),
        },
        {
          user_id: donorSess.user.id,
          charity_id: charityId,
          campaign_id: inrCamp.id,
          amount: 20000,
          currency: "INR",
          status: "succeeded",
          payment_type: "one_time_donation",
          is_mock: false,
          verified_source: "stripe_webhook",
          stripe_livemode: false,
          stripe_invoice_id: `inv_ml_late_${Date.now()}`,
          event_occurred_at: new Date(matureMs + 60 * 3600 * 1000).toISOString(),
        },
      ])
      .select("id");
    if (seedPayErr) throw seedPayErr;
    for (const sp of seedPays) createdPaymentIds.push(sp.id);

    const inrPayload = await buildCampaignViabilityPayload(inrCamp.id, { supabaseClient: adminService });
    record(
      "48h window excludes post-cutoff (+60h) & mock payments while normalizing INR->USD and flagging 4 uncollected features",
      inrPayload.feature_snapshot.first_48h_raised_native === 15000 &&
        inrPayload.feature_snapshot.first_48h_raised_usd === 177 &&
        inrPayload.goal === 590 &&
        inrPayload.attribution_audit.mock_payments_skipped === 1 &&
        inrPayload.attribution_audit.out_of_window_payments_skipped === 1 &&
        inrPayload.feature_snapshot.unsupported_features.length === 4,
      `native=${inrPayload.feature_snapshot.first_48h_raised_native}, usd=${inrPayload.feature_snapshot.first_48h_raised_usd}, goalUsd=${inrPayload.goal}, unsupported=${inrPayload.feature_snapshot.unsupported_features.join(",")}`
    );

    // 5. Representative LOW, MEDIUM, and HIGH risk research fixtures executed live through Next.js -> FastAPI (xgboost_mdcc_48h_v1)
    const fixtures = [
      {
        label: "LOW",
        title: "Emergency Pediatric Surgery Fund - Verified Hospital Partner",
        description:
          "Urgent medical fund covering cardiac surgery, ICU recovery, family lodging, and post-operative rehabilitation for three pediatric patients. Transparent breakdown: $3,200 hospital surgical bill, $900 ICU medication, $400 recovery supplies, and $500 outpatient care. Weekly clinical milestone updates and hospital receipts provided directly by attending physicians.",
        category: "Medical",
        country: "US",
        image_url: "https://example.org/pediatric.jpg",
        num_body_photos: 3,
        goal: 5000,
        donations: Array.from({ length: 14 }, (_, i) => ({ amount: 300, hoursOffset: 2 + i * 2.8 })), // $4,200 / $5,000 in first 48h
      },
      {
        label: "MEDIUM",
        title: "Community Solar Microgrid Expansion for Two Villages",
        description:
          "Installing shared battery storage and solar water pumps for two rural agricultural communities facing seasonal power blackouts. Phase 1 equipment quotes are finalized with local technicians, and matching grants remain under community review. Funds cover panels, inverters, wiring, and technician training over four weeks.",
        category: "Community",
        country: "US",
        image_url: "https://example.org/solar.jpg",
        num_body_photos: 2,
        goal: 10000,
        donations: Array.from({ length: 10 }, (_, i) => ({ amount: 610, hoursOffset: 3 + i * 4.2 })), // $6,100 / $10,000 in 48h -> moderate risk range
      },
      {
        label: "HIGH",
        title: "Large Regional Infrastructure Grant Without Initial Commitments",
        description:
          "Seeking substantial regional infrastructure capital with no anchor donors lined up yet.",
        category: "Other",
        country: "US",
        image_url: "",
        num_body_photos: 0,
        goal: 50000,
        donations: [], // $0 in first 48h -> strong HIGH underfunding risk
      },
    ];

    let allTiersOk = true;
    const seenTiers = [];
    for (const fx of fixtures) {
      const fxStart = new Date(Date.now() - 96 * 3600 * 1000).toISOString();
      const fxLaunchMs = new Date(fxStart).getTime();
      const { data: campRow, error: cErr } = await adminService
        .from("campaigns")
        .insert({
          charity_id: charityId,
          title: fx.title,
          description: fx.description,
          category: fx.category,
          country: fx.country,
          image_url: fx.image_url,
          num_body_photos: fx.num_body_photos,
          funding_goal: fx.goal,
          currency: "USD",
          start_at: fxStart,
          deadline_at: deadlineFuture,
          publication_status: "published",
          is_research_fixture: true,
          fixture_kind: "mdcc_historical",
        })
        .select()
        .single();
      if (cErr) throw cErr;
      createdCampaignIds.push(campRow.id);

      if (fx.donations.length > 0) {
        const payRows = fx.donations.map((d, idx) => ({
          user_id: donorSess.user.id,
          charity_id: charityId,
          campaign_id: campRow.id,
          amount: d.amount,
          currency: "USD",
          status: "succeeded",
          payment_type: "one_time_donation",
          is_mock: false,
          stripe_livemode: false,
          stripe_invoice_id: `inv_fx_${fx.label}_${Date.now()}_${idx}`,
          verified_source: "stripe_webhook",
          event_occurred_at: new Date(fxLaunchMs + d.hoursOffset * 3600 * 1000).toISOString(),
        }));
        const { data: pIns, error: pInsErr } = await adminService.from("payments").insert(payRows).select("id");
        if (pInsErr) throw pInsErr;
        for (const p of pIns) createdPaymentIds.push(p.id);
      }

      const runRes = await fetch(`${NEXT_URL}/api/admin/assessments/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminSess.cookieHeader },
        body: JSON.stringify({ campaignId: campRow.id, assessmentType: "initial_48h" }),
      });
      const runJson = await runRes.json();
      if (!runRes.ok || !runJson?.assessmentId) {
        throw new Error(`Fixture ${fx.label} assessment failed: ${JSON.stringify(runJson)}`);
      }
      createdAssessmentIds.push(runJson.assessmentId);

      const { data: stored } = await adminService
        .from("campaign_viability_assessments")
        .select("*")
        .eq("id", runJson.assessmentId)
        .single();

      const expectedScore = Math.round((1 - Number(stored.risk_probability)) * 100);
      const expectedTier = tierForScore(expectedScore);
      const validRow =
        stored.model_version === "xgboost_mdcc_48h_v1" &&
        stored.model_type === "XGBClassifier" &&
        stored.explanation_output_type === "raw_margin_log_odds" &&
        stored.viability_score === expectedScore &&
        stored.risk_level === expectedTier &&
        String(stored.research_benchmark_status).includes("External Crowdfunding");
      if (!validRow) allTiersOk = false;
      seenTiers.push(`${fx.label}=>${stored.risk_level}(score=${stored.viability_score},p=${stored.risk_probability})`);

      inferenceExamples.push({
        fixture_expected: fx.label,
        title: fx.title,
        goal_usd: fx.goal,
        raised_48h_usd: stored.feature_snapshot?.first_48h_raised_usd ?? 0,
        risk_probability: stored.risk_probability,
        viability_score: stored.viability_score,
        risk_level: stored.risk_level,
        model_version: stored.model_version,
        explanation_output_type: stored.explanation_output_type,
        top_risk_factor: stored.top_risk_factors?.[0] || null,
        top_supporting_factor: stored.top_supporting_factors?.[0] || null,
      });

      // Verify concurrent duplicate initial_48h requests on the first fixture
      if (fx.label === "LOW") {
        const [dup1, dup2] = await Promise.all([
          fetch(`${NEXT_URL}/api/admin/assessments/run`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: adminSess.cookieHeader },
            body: JSON.stringify({ campaignId: campRow.id, assessmentType: "initial_48h" }),
          }).then((r) => r.json()),
          fetch(`${NEXT_URL}/api/admin/assessments/run`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: adminSess.cookieHeader },
            body: JSON.stringify({ campaignId: campRow.id, assessmentType: "initial_48h" }),
          }).then((r) => r.json()),
        ]);
        if (dup1?.assessmentId) createdAssessmentIds.push(dup1.assessmentId);
        if (dup2?.assessmentId) createdAssessmentIds.push(dup2.assessmentId);
        const { count: cnt } = await adminService
          .from("campaign_viability_assessments")
          .select("id", { count: "exact", head: true })
          .eq("campaign_id", campRow.id)
          .eq("assessment_type", "initial_48h");
        record(
          "Concurrent duplicate initial_48h assessment requests skipped safely (exactly 1 row)",
          dup1?.skipped === true && dup2?.skipped === true && cnt === 1,
          `dup1Skip=${dup1?.skipped}, dup2Skip=${dup2?.skipped}, count=${cnt}`
        );
      }
    }

    record(
      "Representative research fixtures predicted with xgboost_mdcc_48h_v1, consistent rounding & raw_margin_log_odds SHAP",
      allTiersOk && seenTiers.length === 3,
      seenTiers.join(" | ")
    );
    fs.writeFileSync("scratch/objective6_inference_examples.json", JSON.stringify(inferenceExamples, null, 2));

    // 6. Verify historical RF record remains untouched
    const { data: rfHist } = await adminService
      .from("campaign_viability_assessments")
      .select("id, model_name, model_type, viability_score, risk_probability")
      .eq("id", "402bcefb-5efa-48de-953d-2016a06db930")
      .single();
    record(
      "Historical Random Forest record (402bcefb) untouched after XGBoost campaign assessments",
      rfHist?.model_type === "RandomForestClassifier" && rfHist?.viability_score === 4,
      JSON.stringify(rfHist)
    );
  } finally {
    if (createdAssessmentIds.length > 0) {
      await adminService.from("campaign_viability_assessments").delete().in("id", createdAssessmentIds);
    }
    if (createdPaymentIds.length > 0) {
      await adminService.from("payments").delete().in("id", createdPaymentIds);
    }
    if (createdCampaignIds.length > 0) {
      await adminService.from("campaigns").delete().in("id", createdCampaignIds);
    }
  }

  const passed = checks.filter((c) => c.passed).length;
  console.log(`\nSECTION 5 SUMMARY: ${passed}/${checks.length} CHECKS PASSED`);
  if (passed !== checks.length) process.exit(1);
}

run().catch((err) => {
  console.error("Fatal ML Viability Staging Verification error:", err);
  process.exit(1);
});
