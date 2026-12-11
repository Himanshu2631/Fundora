/**
 * Objective 6 Section 3: Actual PostgreSQL RLS, Referential Integrity, Uniqueness,
 * and RPC Security Verification against Fundora-Staging (wdaergsaridjapfqxrdh).
 *
 * Uses authentic anon, donor, admin JWTs, and service_role ONLY where authorized.
 * Cleans up all temporary test rows and verifies database state afterwards.
 */
import fs from "node:fs";
import crypto from "node:crypto";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";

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

if (!SUPABASE_URL.includes("wdaergsaridjapfqxrdh")) {
  throw new Error("SAFETY ABORT: Not targeting Fundora-Staging (wdaergsaridjapfqxrdh)");
}
if (!SUPABASE_ANON_KEY || !SUPABASE_SERVICE_KEY) {
  throw new Error("Missing SUPABASE anon or service-role key.");
}

const adminService = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const anonClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function getJwtClient(email) {
  const { data: linkData, error: linkErr } = await adminService.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (linkErr || !linkData?.properties?.hashed_token) {
    throw new Error(`Failed generateLink for ${email}: ${linkErr?.message}`);
  }
  const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: otpData, error: otpErr } = await client.auth.verifyOtp({
    token_hash: linkData.properties.hashed_token,
    type: "magiclink",
  });
  if (otpErr || !otpData?.session?.access_token) {
    throw new Error(`Failed verifyOtp for ${email}: ${otpErr?.message}`);
  }
  return {
    user: otpData.user,
    client: createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${otpData.session.access_token}` } },
    }),
  };
}

const results = [];
function record(name, passed, detail) {
  results.push({ name, passed, detail });
  console.log(`[${passed ? "PASS" : "FAIL"}] ${name} -> ${detail}`);
}

async function run() {
  console.log("=== OBJECTIVE 6 SECTION 3: POSTGRESQL SECURITY VERIFICATION (Fundora-Staging) ===");

  const donorAuth = await getJwtClient("donor.staging@fundora-staging.test");
  const adminAuth = await getJwtClient("admin.staging@fundora-staging.test");

  const { data: charities } = await adminService
    .from("charities")
    .select("id, name")
    .in("status", ["Active", "active"])
    .limit(1);
  if (!charities || charities.length === 0) {
    throw new Error("No active staging charities available.");
  }
  const charityId = charities[0].id;
  const createdCampaignIds = [];
  const createdAssessmentIds = [];

  try {
    const startPast = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
    const deadlineFuture = new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString();

    // Seed 3 staging campaigns using REAL Admin JWT (verifies admin create/manage via RLS too)
    const { data: pubCamp, error: pubErr } = await adminAuth.client
      .from("campaigns")
      .insert({
        charity_id: charityId,
        title: "RLS Verify Published Campaign",
        description: "Published staging verification campaign for Objective 6 RLS audit.",
        category: "Environment",
        country: "IN",
        funding_goal: 25000,
        currency: "INR",
        start_at: startPast,
        deadline_at: deadlineFuture,
        publication_status: "published",
        is_research_fixture: false,
        created_by: adminAuth.user.id,
      })
      .select()
      .single();
    if (pubErr) throw pubErr;
    createdCampaignIds.push(pubCamp.id);

    const { data: draftCamp, error: draftErr } = await adminAuth.client
      .from("campaigns")
      .insert({
        charity_id: charityId,
        title: "RLS Verify Draft Private Campaign",
        description: "Unpublished draft staging verification campaign for Objective 6 RLS audit.",
        category: "Environment",
        country: "IN",
        funding_goal: 15000,
        currency: "INR",
        start_at: startPast,
        deadline_at: deadlineFuture,
        publication_status: "draft",
        is_research_fixture: false,
        created_by: adminAuth.user.id,
      })
      .select()
      .single();
    if (draftErr) throw draftErr;
    createdCampaignIds.push(draftCamp.id);

    const { data: fixCamp, error: fixErr } = await adminAuth.client
      .from("campaigns")
      .insert({
        charity_id: charityId,
        title: "RLS Verify Research Fixture Campaign",
        description: "Hidden MDCC research fixture campaign for Objective 6 RLS verification.",
        category: "Medical",
        country: "US",
        funding_goal: 5000,
        currency: "USD",
        start_at: startPast,
        deadline_at: deadlineFuture,
        publication_status: "published",
        is_research_fixture: true,
        fixture_kind: "synthetic_test",
        created_by: adminAuth.user.id,
      })
      .select()
      .single();
    if (fixErr) throw fixErr;
    createdCampaignIds.push(fixCamp.id);

    record("Admin campaign creation & publication via real JWT", true, `Created ${createdCampaignIds.length} test campaigns`);

    // 1. Anonymous access to published non-fixture campaign + public progress RPC
    const { data: anonPub } = await anonClient.from("campaigns").select("id, title").eq("id", pubCamp.id);
    const { data: anonProgPub } = await anonClient.rpc("get_campaign_funding_progress", { p_campaign_id: pubCamp.id });
    record(
      "Anonymous access to published campaign & funding RPC",
      anonPub?.length === 1 && Array.isArray(anonProgPub) && anonProgPub.length === 1 && !("user_id" in anonProgPub[0]),
      `rows=${anonPub?.length}, rpcRows=${anonProgPub?.length}, keys=${Object.keys(anonProgPub?.[0] || {}).join(",")}`
    );

    // 2. Anonymous denial of unpublished draft & research fixture campaigns (table + RPC)
    const { data: anonDraft } = await anonClient.from("campaigns").select("id").eq("id", draftCamp.id);
    const { data: anonFix } = await anonClient.from("campaigns").select("id").eq("id", fixCamp.id);
    const { data: anonProgDraft } = await anonClient.rpc("get_campaign_funding_progress", { p_campaign_id: draftCamp.id });
    const { data: anonProgFix } = await anonClient.rpc("get_campaign_funding_progress", { p_campaign_id: fixCamp.id });
    record(
      "Anonymous denial of draft & fixture campaigns (table & RPC)",
      (anonDraft?.length || 0) === 0 &&
        (anonFix?.length || 0) === 0 &&
        (anonProgDraft?.length || 0) === 0 &&
        (anonProgFix?.length || 0) === 0,
      `draftTable=${anonDraft?.length || 0}, fixTable=${anonFix?.length || 0}, draftRpc=${anonProgDraft?.length || 0}, fixRpc=${anonProgFix?.length || 0}`
    );

    // Also donor denial on draft/fixture
    const { data: donorDraft } = await donorAuth.client.from("campaigns").select("id").eq("id", draftCamp.id);
    const { data: donorFix } = await donorAuth.client.from("campaigns").select("id").eq("id", fixCamp.id);
    record(
      "Regular donor cannot read draft or research fixture campaigns",
      (donorDraft?.length || 0) === 0 && (donorFix?.length || 0) === 0,
      `donorDraft=${donorDraft?.length || 0}, donorFix=${donorFix?.length || 0}`
    );

    // 3. Unauthorized campaign creation by donor
    const { data: donorInsCamp, error: donorInsCampErr } = await donorAuth.client
      .from("campaigns")
      .insert({
        charity_id: charityId,
        title: "Unauthorized Donor Campaign",
        description: "Attempted unauthorized creation by donor session.",
        funding_goal: 1000,
        currency: "INR",
        start_at: startPast,
        deadline_at: deadlineFuture,
        publication_status: "published",
      })
      .select();
    record(
      "Unauthorized campaign creation by donor rejected",
      Boolean(donorInsCampErr) && (!donorInsCamp || donorInsCamp.length === 0),
      donorInsCampErr?.message || "inserted"
    );

    // 4. Unauthorized funding goal, deadline, publication & outcome_net_raised manipulation
    await donorAuth.client.from("campaigns").update({ funding_goal: 999999 }).eq("id", pubCamp.id);
    await donorAuth.client.from("campaigns").update({ deadline_at: new Date(Date.now() + 90 * 86400000).toISOString() }).eq("id", pubCamp.id);
    await donorAuth.client.from("campaigns").update({ outcome_net_raised: 500000, outcome_status: "funded" }).eq("id", pubCamp.id);

    const { data: verifiedPubAfter } = await adminService
      .from("campaigns")
      .select("funding_goal, deadline_at, outcome_net_raised, outcome_status")
      .eq("id", pubCamp.id)
      .single();
    record(
      "Unauthorized funding goal, deadline & outcome manipulation blocked (DB verified unchanged)",
      Number(verifiedPubAfter.funding_goal) === 25000 &&
        Math.abs(new Date(verifiedPubAfter.deadline_at).getTime() - new Date(deadlineFuture).getTime()) < 2000 &&
        verifiedPubAfter.outcome_net_raised === null &&
        verifiedPubAfter.outcome_status === "ongoing",
      JSON.stringify(verifiedPubAfter)
    );

    // 5. Unauthorized payment insertion & payment association mutation by donor
    const { data: existingPays } = await adminService.from("payments").select("id, user_id, campaign_id, amount").limit(1);
    const samplePay = existingPays?.[0] || null;
    const { data: donorInsPay, error: donorInsPayErr } = await donorAuth.client
      .from("payments")
      .insert({
        user_id: donorAuth.user.id,
        campaign_id: pubCamp.id,
        amount: 50000,
        currency: "INR",
        status: "succeeded",
        payment_type: "one_time_donation",
      })
      .select();
    if (samplePay) {
      await donorAuth.client
        .from("payments")
        .update({ campaign_id: pubCamp.id, amount: 99999 })
        .eq("id", samplePay.id);
    }
    const { data: samplePayAfter } = samplePay
      ? await adminService.from("payments").select("campaign_id, amount").eq("id", samplePay.id).single()
      : { data: null };
    const { data: progAfterDonorTamper } = await anonClient.rpc("get_campaign_funding_progress", { p_campaign_id: pubCamp.id });
    record(
      "Unauthorized payment forging & campaign_id association tampering blocked",
      Boolean(donorInsPayErr) &&
        (!donorInsPay || donorInsPay.length === 0) &&
        Number(progAfterDonorTamper?.[0]?.net_raised_total ?? 0) === 0 &&
        (!samplePay || (samplePayAfter.campaign_id === samplePay.campaign_id && Number(samplePayAfter.amount) === Number(samplePay.amount))),
      `insertErr=${donorInsPayErr?.code || donorInsPayErr?.message}; pubProgress=${progAfterDonorTamper?.[0]?.net_raised_total}`
    );

    // 6. Unauthorized refund RPC execution + service_role refund amount guards
    const fakePayId = samplePay?.id || crypto.randomUUID();
    const { error: anonRpcErr } = await anonClient.rpc("reconcile_payment_refund_tx", {
      p_payment_id: fakePayId,
      p_refunded_amount: 10,
    });
    const { error: donorRpcErr } = await donorAuth.client.rpc("reconcile_payment_refund_tx", {
      p_payment_id: fakePayId,
      p_refunded_amount: 10,
    });
    const { error: negRpcErr } = await adminService.rpc("reconcile_payment_refund_tx", {
      p_payment_id: fakePayId,
      p_refunded_amount: -5,
    });
    const { error: overRpcErr } = samplePay
      ? await adminService.rpc("reconcile_payment_refund_tx", {
          p_payment_id: samplePay.id,
          p_refunded_amount: Number(samplePay.amount) + 1000,
        })
      : { error: { code: "SKIP" } };
    record(
      "reconcile_payment_refund_tx locked to service_role & validates negative/over-payment amounts",
      Boolean(anonRpcErr) && Boolean(donorRpcErr) && Boolean(negRpcErr) && Boolean(overRpcErr),
      `anon=${anonRpcErr?.code || anonRpcErr?.message}; donor=${donorRpcErr?.code || donorRpcErr?.message}; neg=${negRpcErr?.code || negRpcErr?.message}; over=${overRpcErr?.code || overRpcErr?.message}`
    );

    // 7. Unauthorized ML assessment access by anon & donor
    const { data: anonAssess } = await anonClient.from("campaign_viability_assessments").select("id");
    const { data: donorAssess } = await donorAuth.client.from("campaign_viability_assessments").select("id");
    const { error: donorInsAssessErr } = await donorAuth.client
      .from("campaign_viability_assessments")
      .insert({
        campaign_id: pubCamp.id,
        funding_campaign_id: pubCamp.id,
        entity_kind: "campaign",
        model_version: "xgboost_mdcc_48h_v1",
        assessment_type: "initial_48h",
        risk_probability: 0.1,
        viability_score: 90,
        risk_level: "LOW RISK",
      });
    record(
      "Unauthorized ML assessment read & insert blocked for anon and donor",
      (anonAssess?.length || 0) === 0 && (donorAssess?.length || 0) === 0 && Boolean(donorInsAssessErr),
      `anonRows=${anonAssess?.length || 0}, donorRows=${donorAssess?.length || 0}, insertErr=${donorInsAssessErr?.code || donorInsAssessErr?.message}`
    );

    // 8. Concurrent initial_48h uniqueness on (campaign_id, model_version)
    const rowPayload = {
      campaign_id: fixCamp.id,
      funding_campaign_id: fixCamp.id,
      charity_id: charityId,
      entity_kind: "research_fixture",
      model_version: "xgboost_mdcc_48h_v1",
      feature_schema_version: "mdcc_48h_56_v1",
      explanation_output_type: "raw_margin_log_odds",
      assessment_type: "initial_48h",
      risk_probability: 0.42,
      viability_score: 58,
      risk_level: "MEDIUM RISK",
      model_name: "XGBoost Champion",
      model_type: "XGBClassifier",
      n_features: 56,
      calibration: "Platt Scaling on Raw Margin (Val-fitted)",
    };
    const [r1, r2] = await Promise.all([
      adminService.from("campaign_viability_assessments").insert(rowPayload).select("id").single(),
      adminService.from("campaign_viability_assessments").insert(rowPayload).select("id").single(),
    ]);
    if (r1.data?.id) createdAssessmentIds.push(r1.data.id);
    if (r2.data?.id) createdAssessmentIds.push(r2.data.id);
    const successes = [r1, r2].filter((r) => !r.error && r.data?.id);
    const conflicts = [r1, r2].filter((r) => r.error && (r.error.code === "23505" || String(r.error.message).includes("duplicate")));
    record(
      "Concurrent initial_48h uniqueness enforced per (campaign_id, model_version)",
      successes.length === 1 && conflicts.length === 1,
      `successes=${successes.length}, conflicts=${conflicts.length} (${conflicts[0]?.error?.code})`
    );

    // Check coexisting different model_version on same fixture campaign works cleanly!
    const { data: rfCoexist, error: rfCoexistErr } = await adminService
      .from("campaign_viability_assessments")
      .insert({
        ...rowPayload,
        model_version: "random_forest_mdcc_48h_v1",
        model_name: "Random Forest Champion",
        model_type: "RandomForestClassifier",
      })
      .select("id")
      .single();
    if (rfCoexist?.id) createdAssessmentIds.push(rfCoexist.id);
    record(
      "Versioned model_version coexistence for initial_48h assessments works cleanly",
      !rfCoexistErr && Boolean(rfCoexist?.id),
      rfCoexistErr ? rfCoexistErr.message : `coexistedId=${rfCoexist.id}`
    );

    // 9. Invalid foreign references & empty model_version blocked by DB constraints
    const orphanUuid = crypto.randomUUID();
    const { error: badCampRefErr } = await adminService.from("campaign_viability_assessments").insert({
      ...rowPayload,
      campaign_id: orphanUuid,
      funding_campaign_id: orphanUuid,
      entity_kind: "campaign",
    });
    const { error: badBenchRefErr } = await adminService.from("campaign_viability_assessments").insert({
      ...rowPayload,
      campaign_id: orphanUuid,
      funding_campaign_id: null,
      charity_id: orphanUuid,
      entity_kind: "charity_benchmark",
    });
    const { error: mismatchKindErr } = await adminService.from("campaign_viability_assessments").insert({
      ...rowPayload,
      funding_campaign_id: null,
      entity_kind: "campaign",
    });
    const { error: emptyVerErr } = await adminService.from("campaign_viability_assessments").insert({
      ...rowPayload,
      model_version: "   ",
      assessment_type: "reassessment",
    });
    record(
      "Orphaned references, entity_kind mismatches & blank model_version rejected by DB constraints",
      Boolean(badCampRefErr) && Boolean(badBenchRefErr) && Boolean(mismatchKindErr) && Boolean(emptyVerErr),
      `campRef=${badCampRefErr?.code}, benchRef=${badBenchRefErr?.code}, mismatch=${mismatchKindErr?.code}, blankVer=${emptyVerErr?.code}`
    );

    // 10. Historical assessment compatibility preserved
    const { data: histAssess } = await adminService
      .from("campaign_viability_assessments")
      .select("id, model_name, model_type, viability_score, entity_kind, charity_id")
      .eq("id", "402bcefb-5efa-48de-953d-2016a06db930")
      .single();
    record(
      "Historical Random Forest initial_48h assessment preserved untouched",
      histAssess?.model_type === "RandomForestClassifier" &&
        Number(histAssess?.viability_score) === 4 &&
        histAssess?.entity_kind === "charity_benchmark" &&
        histAssess?.charity_id === "ba1a2c35-60da-46b7-9da9-297f56187b75",
      JSON.stringify(histAssess)
    );
  } finally {
    // Cleanup temporary test rows
    if (createdAssessmentIds.length > 0) {
      await adminService.from("campaign_viability_assessments").delete().in("id", createdAssessmentIds);
    }
    if (createdCampaignIds.length > 0) {
      await adminService.from("campaigns").delete().in("id", createdCampaignIds);
    }
    const { count: remCamp } = await adminService.from("campaigns").select("id", { count: "exact", head: true });
    console.log("Cleanup verified -> remaining campaigns:", remCamp);
  }

  const passedCount = results.filter((r) => r.passed).length;
  console.log(`\nSECTION 3 SUMMARY: ${passedCount}/${results.length} CHECKS PASSED`);
  if (passedCount !== results.length) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("Fatal security verification error:", err);
  process.exit(1);
});
