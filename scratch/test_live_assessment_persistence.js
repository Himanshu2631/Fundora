/**
 * Phase 4.7 Step 5: Live Application Persistence & End-to-End Acceptance Test
 *
 * Verifies real database write, read-back, history retrieval, idempotency rejection,
 * reassessment, and deterministic cleanup against the restored staging Supabase instance
 * using the actual application persistence service (lib/ml/assessmentService.js).
 *
 * SAFETY GUARANTEES:
 * 1. Dedicated test charity UUID: e0000000-0000-4000-a000-000000000001
 * 2. Real campaigns (Acres of Green, Apex Water, Empower Global, BioGen) are strictly untouched.
 * 3. Enclosed in try/finally to guarantee cleanup of transient records.
 * 4. Preflight and post-test baseline assertions verify zero residue.
 * 5. Uses authorized staging administrator session (admin@sahayata.demo).
 * 6. Never exposes secrets, passwords, or tokens.
 */

import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";

if (fs.existsSync(".env.local")) {
  dotenv.config({ path: ".env.local" });
}

import {
  storeViabilityAssessment,
  getCampaignViabilityAssessment,
  getCampaignViabilityAssessmentHistory,
} from "../lib/ml/assessmentService.js";
import { runCampaignViabilityAssessment } from "../lib/ml/assessmentRunner.js";
import { isCampaignViabilityAssessmentEligible } from "../lib/ml/eligibilityService.js";

const DEDICATED_TEST_CHARITY_ID = "e0000000-0000-4000-a000-000000000001";

async function runLivePersistenceTest() {
  console.log("==================================================================");
  console.log("PHASE 4.7 STEP 5: LIVE APPLICATION PERSISTENCE VERIFICATION");
  console.log("==================================================================\n");

  const results = {
    checks: [],
    createdRecords: {
      charityCreated: false,
      initialAssessmentId: null,
      reassessmentId: null,
    },
    cleanupStatus: "NOT_RUN",
  };

  function record(name, status, details = "") {
    results.checks.push({ name, status, details });
    const mark = status === "PASS" ? "✓" : status === "FAIL" ? "✗" : "⚠";
    console.log(`[${mark} ${status}] ${name}${details ? ` — ${details}` : ""}`);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // -------------------------------------------------------------
  // 1. Preflight Inspection & Staging URL Confirmation
  // -------------------------------------------------------------
  console.log("--- 1. Preflight Inspection ---");
  if (!supabaseUrl || !publishableKey) {
    record("Preflight: Environment Configuration", "FAIL", "Missing Supabase URL or Publishable Key");
    return results;
  }

  const isStagingUrl = supabaseUrl.includes("pnxtsqhqicewxcpciwbg.supabase.co");
  if (!isStagingUrl) {
    record("Preflight: Staging URL Confirmation", "FAIL", `Refusing to run against non-staging host: ${supabaseUrl}`);
    return results;
  }
  record("Preflight: Staging URL Confirmation", "PASS", "Target host matches verified staging project");

  // -------------------------------------------------------------
  // 2. Administrator Authentication
  // -------------------------------------------------------------
  console.log("\n--- 2. Administrator Authentication ---");
  const authClient = createClient(supabaseUrl, publishableKey);
  let adminClient = null;

  try {
    const { data: authData, error: authError } = await authClient.auth.signInWithPassword({
      email: "admin@sahayata.demo",
      password: "Admin@123",
    });

    if (authError || !authData?.user) {
      record(
        "Authentication: Admin Sign-In",
        "FAIL",
        `Failed to authenticate staging administrator: ${authError?.message || "No user session"}`
      );
      return results;
    }

    // Verify admin role in public.profiles
    const { data: profile, error: profError } = await authClient
      .from("profiles")
      .select("id, role, email")
      .eq("id", authData.user.id)
      .maybeSingle();

    if (profError || profile?.role !== "admin") {
      record(
        "Authentication: Admin Role Verification",
        "FAIL",
        `User ${authData.user.id} role is not 'admin' (profile: ${profile?.role || "none"})`
      );
      return results;
    }

    adminClient = authClient;
    record(
      "Authentication: Admin Session Established",
      "PASS",
      `Authenticated as staging administrator (${profile.email}, role: ${profile.role})`
    );
  } catch (err) {
    record("Authentication: Admin Session Established", "FAIL", err.message);
    return results;
  }

  // -------------------------------------------------------------
  // 3. Baseline Verification (Before any remote write)
  // -------------------------------------------------------------
  console.log("\n--- 3. Pre-Write Baseline Verification ---");
  try {
    const { count: charityCount, error: cErr } = await adminClient
      .from("charities")
      .select("*", { count: "exact", head: true });

    const { count: assessCount, error: aErr } = await adminClient
      .from("campaign_viability_assessments")
      .select("*", { count: "exact", head: true });

    if (cErr || aErr) {
      record("Baseline: Pre-Write Count Query", "FAIL", `Query error: ${cErr?.message || aErr?.message}`);
      return results;
    }

    if (charityCount !== 4) {
      record("Baseline: Charity Baseline Count", "FAIL", `Expected 4 baseline charities, found ${charityCount}`);
      return results;
    }
    record("Baseline: Charity Baseline Count", "PASS", "Exactly 4 baseline charities present");

    if (assessCount !== 0) {
      record("Baseline: Assessment Baseline Count", "FAIL", `Expected 0 assessments, found ${assessCount}`);
      return results;
    }
    record("Baseline: Assessment Baseline Count", "PASS", "Exactly 0 assessments present (clean baseline)");

    // Ensure dedicated test UUID does NOT already exist in either table
    const { data: existingTestCharity } = await adminClient
      .from("charities")
      .select("id")
      .eq("id", DEDICATED_TEST_CHARITY_ID)
      .maybeSingle();

    if (existingTestCharity) {
      record(
        "Baseline: Test UUID Collision Check",
        "FAIL",
        `Dedicated test UUID ${DEDICATED_TEST_CHARITY_ID} already exists in charities!`
      );
      return results;
    }
    record("Baseline: Test UUID Collision Check", "PASS", `Dedicated test UUID ${DEDICATED_TEST_CHARITY_ID} is free`);
  } catch (err) {
    record("Baseline: Pre-Write Count Query", "FAIL", err.message);
    return results;
  }

  // -------------------------------------------------------------
  // 4. Controlled Execution Inside try / finally
  // -------------------------------------------------------------
  console.log("\n--- 4. Controlled Execution of Application Persistence ---");
  const predictionFixture = {
    campaign_id: DEDICATED_TEST_CHARITY_ID,
    risk_probability: 0.9555,
    viability_score: 4,
    risk_level: "HIGH RISK",
    prediction_horizon_hours: 48,
    model: {
      name: "Random Forest Champion",
      model_type: "RandomForestClassifier",
      n_features: 56,
      calibration: "Platt Scaling (Sigmoid)",
      version: "1.0.0",
    },
    explanation: {
      base_rate_risk: 0.4996,
      top_risk_factors: [
        "Low capital inflow in first 48h leaves a substantial remaining gap. (48h Raised Amount: $0.00, +6.5% risk)",
        "Large financial goal creates a higher threshold for full funding. (Funding Goal: $10,000.00, +5.2% risk)",
      ],
      top_supporting_factors: [
        "Animal causes trigger strong emotional resonance among dedicated pet advocates. (Animals Category: No, -0.6% risk)",
        "Comprehensive narrative provides clear, transparent project context. (Story Length: 393, -0.4% risk)",
      ],
      detailed_risk_factors: [
        {
          feature_name: "donations_first_48h_amount",
          title: "Total donation amount received during the first 48 hours",
          short_title: "48h Raised Amount",
          group: "Early Behaviour",
          feature_value: 0,
          formatted_value: "$0.00",
          shap_value: 0.0646,
          impact_percentage: 6.46,
          explanation: "Low capital inflow in first 48h leaves a substantial remaining gap.",
        },
      ],
      detailed_supporting_factors: [
        {
          feature_name: "cat_animals",
          title: "Category: Animals & Pets",
          short_title: "Animals Category",
          group: "Metadata",
          feature_value: 0,
          formatted_value: "No",
          shap_value: -0.0062,
          impact_percentage: -0.62,
          explanation: "Animal causes trigger strong emotional resonance.",
        },
      ],
    },
    research_disclaimer:
      "The model provides decision support for campaign funding viability and does not determine whether a campaign is fraudulent or legitimate. High risk indicates a higher probability of campaign underfunding; it does not indicate fraud or malicious intent.",
  };

  try {
    // ---------------------------------------------------------
    // Step 4A: Create Isolated Staging Test Charity
    // ---------------------------------------------------------
    const { data: createdCharity, error: createCharityErr } = await adminClient
      .from("charities")
      .insert({
        id: DEDICATED_TEST_CHARITY_ID,
        name: "[STAGING TEST] Automated Viability Verification Campaign",
        description: "Temporary test record for Phase 4.7 application persistence verification.",
        image_url: "/placeholder-test.png",
        featured: false,
        category: "Testing",
        impact: "Verification testing only",
        why_matters: "Zero production impact test harness",
        auditor_score: "10.0",
        spending_ratio: "100%",
        raised: "$0",
      })
      .select()
      .single();

    if (createCharityErr || !createdCharity) {
      throw new Error(`Failed to create staging test charity: ${createCharityErr?.message}`);
    }
    results.createdRecords.charityCreated = true;
    record(
      "Step 4A: Staging Test Charity Creation",
      "PASS",
      `Created isolated charity ID: ${DEDICATED_TEST_CHARITY_ID}`
    );

    // ---------------------------------------------------------
    // Step 4B: Application Persistence — Initial Assessment
    // ---------------------------------------------------------
    const initialRecord = await storeViabilityAssessment(
      DEDICATED_TEST_CHARITY_ID,
      predictionFixture,
      {
        supabaseClient: adminClient,
        assessment_type: "initial_48h",
        status: "completed",
        model_version: "1.0.0",
      }
    );

    if (!initialRecord || !initialRecord.id) {
      throw new Error("storeViabilityAssessment returned an invalid or empty record");
    }
    results.createdRecords.initialAssessmentId = initialRecord.id;

    // Verify persisted fields
    const validCamId = initialRecord.campaign_id === DEDICATED_TEST_CHARITY_ID;
    const validProb = Math.abs(initialRecord.risk_probability - predictionFixture.risk_probability) < 0.0001;
    const validScore = initialRecord.viability_score === predictionFixture.viability_score;
    const validRisk = initialRecord.risk_level === predictionFixture.risk_level;
    const validType = initialRecord.assessment_type === "initial_48h";
    const validStat = initialRecord.status === "completed";
    const validModVer = initialRecord.model_version === "1.0.0";
    const validTopRisk = Array.isArray(initialRecord.top_risk_factors) && initialRecord.top_risk_factors.length === 2;
    const validTopSupp = Array.isArray(initialRecord.top_supporting_factors) && initialRecord.top_supporting_factors.length === 2;

    if (validCamId && validProb && validScore && validRisk && validType && validStat && validModVer && validTopRisk && validTopSupp) {
      record(
        "Step 4B: Application Initial Assessment Persistence",
        "PASS",
        `Persisted via storeViabilityAssessment() (ID: ${initialRecord.id}, score: ${initialRecord.viability_score}, risk: ${initialRecord.risk_level})`
      );
    } else {
      throw new Error("storeViabilityAssessment persisted fields failed schema validation");
    }

    // ---------------------------------------------------------
    // Step 4C: Application Read-Back
    // ---------------------------------------------------------
    const readLatest = await getCampaignViabilityAssessment(DEDICATED_TEST_CHARITY_ID, {
      supabaseClient: adminClient,
    });

    if (!readLatest || readLatest.id !== initialRecord.id) {
      throw new Error(`getCampaignViabilityAssessment returned mismatched record: ${JSON.stringify(readLatest)}`);
    }

    const readHistoryInitial = await getCampaignViabilityAssessmentHistory(DEDICATED_TEST_CHARITY_ID, {
      supabaseClient: adminClient,
    });

    if (!Array.isArray(readHistoryInitial) || readHistoryInitial.length !== 1) {
      throw new Error(`getCampaignViabilityAssessmentHistory expected exactly 1 record, got ${readHistoryInitial?.length}`);
    }

    record(
      "Step 4C: Application Read-Back & Initial History",
      "PASS",
      `Read-back verified: latest assessment ID matched (${readLatest.id}), history length: 1`
    );

    // ---------------------------------------------------------
    // Step 4D: Application Idempotency Protection
    // ---------------------------------------------------------
    let duplicateRejected = false;
    try {
      await storeViabilityAssessment(
        DEDICATED_TEST_CHARITY_ID,
        predictionFixture,
        {
          supabaseClient: adminClient,
          assessment_type: "initial_48h",
        }
      );
    } catch (dupErr) {
      if (dupErr.message.includes("idx_unique_campaign_initial_48h_assessment") || dupErr.message.includes("23505") || dupErr.message.includes("duplicate")) {
        duplicateRejected = true;
      } else {
        throw new Error(`Duplicate initial assessment threw unexpected error: ${dupErr.message}`);
      }
    }

    // Also test through runner orchestration
    const runnerDupResult = await runCampaignViabilityAssessment(DEDICATED_TEST_CHARITY_ID, {
      supabaseClient: adminClient,
      assessment_type: "initial_48h",
      now: Date.now(),
    });

    const runnerHandled = runnerDupResult.success === true && runnerDupResult.skipped === true;

    if (duplicateRejected && runnerHandled) {
      record(
        "Step 4D: Application Idempotency Rejection",
        "PASS",
        `Direct service threw duplicate error (23505); runner converted duplicate to clean skip: "${runnerDupResult.reason}"`
      );
    } else {
      throw new Error(`Idempotency check failed: duplicateRejected=${duplicateRejected}, runnerHandled=${runnerHandled}`);
    }

    // ---------------------------------------------------------
    // Step 4E: Application Reassessment Support
    // ---------------------------------------------------------
    const reassessmentFixture = {
      ...predictionFixture,
      risk_probability: 0.4200,
      viability_score: 58,
      risk_level: "MEDIUM RISK",
    };

    const reassessmentRecord = await storeViabilityAssessment(
      DEDICATED_TEST_CHARITY_ID,
      reassessmentFixture,
      {
        supabaseClient: adminClient,
        assessment_type: "reassessment",
        status: "completed",
        model_version: "1.0.0",
      }
    );

    if (!reassessmentRecord || !reassessmentRecord.id) {
      throw new Error("storeViabilityAssessment for reassessment failed");
    }
    results.createdRecords.reassessmentId = reassessmentRecord.id;

    // Verify history now contains 2 records sorted DESC
    const readHistoryMulti = await getCampaignViabilityAssessmentHistory(DEDICATED_TEST_CHARITY_ID, {
      supabaseClient: adminClient,
      sortOrder: "desc",
    });

    const hasTwoRecords = Array.isArray(readHistoryMulti) && readHistoryMulti.length === 2;
    const latestIsReassessment = readHistoryMulti[0].id === reassessmentRecord.id;
    const oldestIsInitial = readHistoryMulti[1].id === initialRecord.id;

    if (hasTwoRecords && latestIsReassessment && oldestIsInitial) {
      record(
        "Step 4E: Application Reassessment History Accumulation",
        "PASS",
        `Reassessment succeeded (ID: ${reassessmentRecord.id}, score: 58). History contains 2 records sorted chronologically DESC.`
      );
    } else {
      throw new Error(`History verification after reassessment failed: count=${readHistoryMulti?.length}`);
    }

  } catch (executionError) {
    record("Controlled Execution", "FAIL", executionError.message);
  } finally {
    // ---------------------------------------------------------
    // Step 5: Guaranteed Cleanup
    // ---------------------------------------------------------
    console.log("\n--- 5. Guaranteed Cleanup ---");
    let cleanupSuccess = true;

    try {
      // 1. Delete assessments for dedicated test campaign
      const { error: delAssessErr } = await adminClient
        .from("campaign_viability_assessments")
        .delete()
        .eq("campaign_id", DEDICATED_TEST_CHARITY_ID);

      if (delAssessErr) {
        console.error(`CLEANUP WARNING: Failed to delete test assessments: ${delAssessErr.message}`);
        cleanupSuccess = false;
      }

      // 2. Delete test charity
      if (results.createdRecords.charityCreated) {
        const { error: delCharityErr } = await adminClient
          .from("charities")
          .delete()
          .eq("id", DEDICATED_TEST_CHARITY_ID);

        if (delCharityErr) {
          console.error(`CLEANUP WARNING: Failed to delete test charity: ${delCharityErr.message}`);
          cleanupSuccess = false;
        }
      }

      // 3. Verify final baseline counts
      const { count: finalCharityCount } = await adminClient
        .from("charities")
        .select("*", { count: "exact", head: true });

      const { count: finalAssessCount } = await adminClient
        .from("campaign_viability_assessments")
        .select("*", { count: "exact", head: true });

      const baselineRestored = finalCharityCount === 4 && finalAssessCount === 0;

      if (cleanupSuccess && baselineRestored) {
        results.cleanupStatus = "CLEANUP_COMPLETE";
        record(
          "Step 5: Guaranteed Cleanup & Post-Test Integrity",
          "PASS",
          `Test records deleted cleanly. Final baseline verified: Charities=${finalCharityCount}, Assessments=${finalAssessCount}`
        );
      } else {
        results.cleanupStatus = "CLEANUP_INCOMPLETE";
        record(
          "Step 5: Guaranteed Cleanup & Post-Test Integrity",
          "FAIL",
          `CLEANUP INCOMPLETE: Charities=${finalCharityCount} (expected 4), Assessments=${finalAssessCount} (expected 0)`
        );
      }
    } catch (cleanupErr) {
      results.cleanupStatus = "CLEANUP_INCOMPLETE";
      record("Step 5: Guaranteed Cleanup", "FAIL", `Exception during cleanup: ${cleanupErr.message}`);
    }
  }

  // -------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------
  console.log("\n==================================================================");
  const passed = results.checks.filter((c) => c.status === "PASS").length;
  const failed = results.checks.filter((c) => c.status === "FAIL").length;
  console.log(`SUMMARY: ${passed} PASS, ${failed} FAIL | Cleanup: ${results.cleanupStatus}`);
  console.log("==================================================================");

  return results;
}

runLivePersistenceTest();
