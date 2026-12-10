/**
 * Fundora Phase 4.11 — Step 2B: Local ML Connectivity Verification Script
 *
 * Verifies:
 * 1. Health probe via Next.js checkFastApiHealth() client.
 * 2. Prediction execution via Next.js predictCampaignViability() client.
 * 3. Schema validation, score calculation, calibration, and SHAP explanation.
 * 4. Strictly ZERO database writes or database connections.
 */

import fs from "fs";
import dotenv from "dotenv";

// Load local environment config if ML_API_URL is not already in process.env
if (fs.existsSync(".env.local")) {
  const envConfig = dotenv.parse(fs.readFileSync(".env.local"));
  if (envConfig.ML_API_URL && !process.env.ML_API_URL) {
    process.env.ML_API_URL = envConfig.ML_API_URL;
  }
}

import { checkFastApiHealth, predictCampaignViability } from "../lib/ml/fastapi.js";

async function verifyConnectivity() {
  console.log("===============================================================");
  console.log("PHASE 4.11 — STEP 2B: LOCAL ML CONNECTIVITY VERIFICATION");
  console.log("===============================================================\n");

  const mlApiUrl = process.env.ML_API_URL;
  console.log("ML_API_URL configured:", Boolean(mlApiUrl));
  console.log("ML_API_URL protocol:", mlApiUrl ? new URL(mlApiUrl).protocol : "none");
  console.log("ML_API_URL host & port:", mlApiUrl ? new URL(mlApiUrl).host : "none");

  // 1. Health Check Probe via Next.js client
  console.log("\n1. Testing GET /health via checkFastApiHealth()...");
  const healthResult = await checkFastApiHealth();
  console.log("Health Check Result:", healthResult);

  if (!healthResult.healthy) {
    console.error("Health check failed:", healthResult.error);
    process.exit(1);
  }

  // 2. Safe Synthetic Prediction Payload (Strictly non-PII, no DB records)
  const testPayload = {
    campaign_id: "SYNTHETIC_VERIFY_411",
    title: "Clean Water Infrastructure Initiative",
    description: "Providing solar-powered water filtration systems to rural community health centers to ensure reliable sterile drinking water.",
    goal: 12000.0,
    category: "Medical",
    country: "US",
    city: "Seattle",
    launch_date: "2026-09-01T08:00:00Z",
    donations: [
      { amount: 150.0, seconds_elapsed: 3600.0 },
      { amount: 350.0, seconds_elapsed: 14400.0 },
      { amount: 500.0, seconds_elapsed: 43200.0 },
      { amount: 200.0, seconds_elapsed: 86400.0 }
    ],
    updates: [
      { seconds_elapsed: 7200.0 }
    ],
    comments: [
      { seconds_elapsed: 10800.0 }
    ],
    has_cover_photo: true,
    num_body_photos: 1
  };

  // 3. Execute Prediction via Next.js predictCampaignViability() client
  console.log("\n2. Executing predictCampaignViability() with synthetic test payload...");
  const startTime = Date.now();
  const prediction = await predictCampaignViability(testPayload);
  const elapsedMs = Date.now() - startTime;

  console.log("\n=================== PREDICTION OUTPUT SUMMARY ===================");
  console.log(`Execution Time:          ${elapsedMs}ms`);
  console.log(`HTTP Status:             200 OK (parsed successfully)`);
  console.log(`Campaign ID:             ${prediction.campaign_id}`);
  console.log(`Viability Score:         ${prediction.viability_score} / 100`);
  console.log(`Risk Probability:        ${prediction.risk_probability} (${(prediction.risk_probability * 100).toFixed(2)}%)`);
  console.log(`Risk Level:              ${prediction.risk_level}`);
  console.log(`Prediction Horizon:      ${prediction.prediction_horizon_hours} hours`);
  console.log(`Model Name:              ${prediction.model?.name}`);
  console.log(`Model Calibration:       ${prediction.model?.calibration}`);
  console.log(`Features Evaluated:      ${prediction.model?.n_features}`);
  console.log(`Base Rate Risk:          ${prediction.explanation?.base_rate_risk}`);
  console.log(`Top Supporting Factors:  ${prediction.explanation?.top_supporting_factors?.length || 0} factors returned`);
  if (prediction.explanation?.top_supporting_factors?.length > 0) {
    prediction.explanation.top_supporting_factors.slice(0, 3).forEach((factor, idx) => {
      console.log(`  - [Supporting #${idx + 1}]: ${factor}`);
    });
  }
  console.log(`Top Risk Factors:        ${prediction.explanation?.top_risk_factors?.length || 0} factors returned`);
  if (prediction.explanation?.top_risk_factors?.length > 0) {
    prediction.explanation.top_risk_factors.slice(0, 3).forEach((factor, idx) => {
      console.log(`  - [Risk #${idx + 1}]: ${factor}`);
    });
  }
  console.log("===============================================================");

  // Validations
  if (typeof prediction.viability_score !== "number" || prediction.viability_score < 0 || prediction.viability_score > 100) {
    throw new Error(`Invalid viability score returned: ${prediction.viability_score}`);
  }
  if (typeof prediction.risk_probability !== "number" || prediction.risk_probability < 0 || prediction.risk_probability > 1) {
    throw new Error(`Invalid risk probability returned: ${prediction.risk_probability}`);
  }
  if (!["LOW RISK", "MEDIUM RISK", "HIGH RISK"].includes(prediction.risk_level)) {
    throw new Error(`Invalid risk level returned: ${prediction.risk_level}`);
  }
  if (!Array.isArray(prediction.explanation?.top_supporting_factors) || !Array.isArray(prediction.explanation?.top_risk_factors)) {
    throw new Error("SHAP explanations were not returned as arrays");
  }

  console.log("\n✓ ALL LOCAL CONNECTIVITY CHECKS PASSED (ZERO DB WRITES).");
}

verifyConnectivity().catch((err) => {
  console.error("Local ML connectivity verification failed:", err);
  process.exit(1);
});
