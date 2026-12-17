import { deriveModelProvenance } from "./assessmentService.js";
import { getNetPaymentAmount, isMockPaymentRecord, isSandboxStripePayment } from "../payments.js";
import { getRuntimeSecurityPolicy } from "../runtimeMode.js";

async function computeCharityLiveProgress(supabase, charityId, launchIso = null) {
  if (!supabase || !charityId || typeof supabase.from !== "function") return null;
  try {
    const query = supabase
      .from("payments")
      .select("id, user_id, charity_id, campaign_id, amount, refunded_amount, currency, status, payment_type, is_mock, stripe_livemode, created_at, event_occurred_at")
      .eq("charity_id", charityId);

    const { data: rows, error } = await query;
    if (error || !Array.isArray(rows)) return null;

    const runtimePolicy = getRuntimeSecurityPolicy();
    const startMs = launchIso ? new Date(launchIso).getTime() : NaN;
    const cutoff48Ms = Number.isFinite(startMs) ? startMs + 48 * 3600 * 1000 : NaN;

    let netRaised = 0;
    let first48hNetRaised = 0;
    let post48hNetRaised = 0;
    let liveNetRaised = 0;
    let sandboxNetRaised = 0;
    let verifiedPaymentCount = 0;
    let currency = "INR";

    for (const p of rows) {
      if (!p || isMockPaymentRecord(p)) continue;
      if (runtimePolicy.mode === "real_production") {
        if (isSandboxStripePayment(p) || p.stripe_livemode !== true) continue;
      } else if (p.stripe_livemode === null || p.stripe_livemode === undefined) {
        continue;
      }
      if (p.status !== "succeeded" && p.status !== "partially_refunded") continue;
      const net = getNetPaymentAmount(p);
      if (net <= 0) continue;

      verifiedPaymentCount += 1;
      netRaised += net;
      if (p.currency && String(p.currency).trim()) {
        currency = String(p.currency).trim().toUpperCase();
      }
      if (p.stripe_livemode === true) liveNetRaised += net;
      else sandboxNetRaised += net;

      const ts = p.event_occurred_at || p.created_at;
      const payMs = ts ? new Date(ts).getTime() : NaN;
      if (Number.isFinite(payMs) && Number.isFinite(startMs) && Number.isFinite(cutoff48Ms)) {
        if (payMs >= startMs && payMs <= cutoff48Ms) {
          first48hNetRaised += net;
        } else if (payMs > cutoff48Ms) {
          post48hNetRaised += net;
        }
      }
    }

    const round2 = (n) => Math.round(n * 100) / 100;
    return {
      currency,
      net_raised: round2(netRaised),
      first_48h_net_raised: round2(first48hNetRaised),
      post_48h_net_raised: round2(post48hNetRaised),
      live_net_raised: round2(liveNetRaised),
      sandbox_net_raised: round2(sandboxNetRaised),
      verified_payment_count: verifiedPaymentCount,
      contains_only_sandbox_funds: netRaised > 0 && liveNetRaised === 0 && sandboxNetRaised > 0,
    };
  } catch {
    return null;
  }
}

/**
 * Server-side data-access layer for Campaign Viability Assessments
 * dedicated to the Sahayata Admin Viability Dashboard.
 *
 * SECURITY GUARANTEES:
 * 1. Server-side only execution.
 * 2. Every function verifies that the active session belongs to an authorized administrator.
 * 3. Never trusts client-provided role flags or untrusted headers.
 * 4. Never exposes service-role keys, database internals, donor information, or payment data.
 * 5. Uses efficient database filtering, ordering, and server-side pagination.
 */

/**
 * Validates that the active session user is an authorized administrator.
 * Strictly verifies the administrator role from the trusted database profile:
 * - Checks authenticated user session via supabase.auth.getUser()
 * - Verifies administrator role explicitly from public.profiles table (role === 'admin')
 * - Denies access by default if unauthenticated, profile is missing, or role is not 'admin'
 *
 * @param {Object} supabaseClient - Authenticated Supabase server client.
 * @returns {Promise<{user: Object, profile: Object}>} Authenticated admin user and profile.
 * @throws {Error} 401 Unauthorized if user is not logged in.
 * @throws {Error} 403 Forbidden if user is authenticated but not an admin.
 */
export async function verifyAdminUser(supabaseClient) {
  if (!supabaseClient || typeof supabaseClient.from !== "function") {
    const err = new Error("Supabase client is required for authentication verification.");
    err.statusCode = 500;
    err.code = "SERVER_ERROR";
    throw err;
  }

  // 1. Verify authenticated user
  const { data: { user } = {}, error: authError } = await supabaseClient.auth.getUser();
  if (authError || !user) {
    const err = new Error("Unauthorized: Authentication required.");
    err.statusCode = 401;
    err.code = "UNAUTHORIZED";
    throw err;
  }

  // 2. Fetch profile to check role
  const { data: profile, error: profileError } = await supabaseClient
    .from("profiles")
    .select("id, email, role, full_name")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    const err = new Error("Failed to verify user authorization status.");
    err.statusCode = 500;
    err.code = "AUTH_VERIFICATION_ERROR";
    throw err;
  }

  // 3. Verify admin role strictly from trusted database profile
  if (!profile || profile.role !== "admin") {
    const err = new Error("Forbidden: Administrator privileges required.");
    err.statusCode = 403;
    err.code = "FORBIDDEN";
    throw err;
  }

  return { user, profile };
}

/**
 * Retrieves a paginated and filtered list of campaign viability assessments for the Admin Dashboard.
 *
 * @param {Object} [options] - Query options and filters.
 * @param {number} [options.page=1] - Current 1-based page number.
 * @param {number} [options.pageSize=10] - Number of records per page (max 100).
 * @param {string} [options.riskLevel] - Filter by risk level ('LOW RISK', 'MEDIUM RISK', 'HIGH RISK').
 * @param {string} [options.campaignId] - Filter by specific campaign UUID/ID.
 * @param {string} [options.assessmentType] - Filter by assessment type ('initial_48h', 'reassessment', 'manual').
 * @param {string} [options.sortOrder="desc"] - Sort direction for assessment timestamp ('asc' or 'desc').
 * @param {Object} [options.supabaseClient] - Optional authenticated Supabase server client.
 * @returns {Promise<{assessments: Array<Object>, pagination: Object}>} Paginated assessments and metadata.
 * @throws {Error} If unauthorized or if the query fails.
 */
export async function getCampaignViabilityAssessments(options = {}) {
  const {
    page: rawPage = 1,
    pageSize: rawPageSize = 10,
    riskLevel,
    campaignId,
    assessmentType,
    sortOrder = "desc",
    supabaseClient: customClient,
  } = options;

  let supabase = customClient;
  if (!supabase) {
    const { createServer } = await import("../supabase-server.js");
    supabase = await createServer(options?.cookieStore);
  }

  // Enforce server-side administrator authorization
  await verifyAdminUser(supabase);

  // Validate and sanitize pagination inputs
  const page = Math.max(1, parseInt(rawPage, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(rawPageSize, 10) || 10));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const ascending = sortOrder === "asc";

  // Retrieve paginated assessment records with optional filters
  const fullListSelect = `
      id,
      campaign_id,
      funding_campaign_id,
      charity_id,
      entity_kind,
      viability_score,
      risk_probability,
      risk_level,
      assessment_type,
      prediction_horizon_hours,
      model_name,
      model_version,
      model_type,
      feature_snapshot,
      attribution_audit,
      created_at,
      charities (
        id,
        name,
        category,
        image_url,
        created_at
      )
    `;
  const fallbackListSelect = `
      id,
      campaign_id,
      viability_score,
      risk_probability,
      risk_level,
      assessment_type,
      prediction_horizon_hours,
      model_name,
      model_type,
      created_at,
      charities (
        id,
        name,
        category,
        image_url
      )
    `;

  const applyListFilters = (q) => {
    let fq = q;
    if (riskLevel && typeof riskLevel === "string" && riskLevel.trim()) {
      fq = fq.eq("risk_level", riskLevel.trim().toUpperCase());
    }
    if (campaignId && typeof campaignId === "string" && campaignId.trim()) {
      fq = fq.eq("campaign_id", campaignId.trim());
    }
    if (assessmentType && typeof assessmentType === "string" && assessmentType.trim()) {
      fq = fq.eq("assessment_type", assessmentType.trim());
    }
    return fq.order("created_at", { ascending }).range(from, to);
  };

  let { data, count, error } = await applyListFilters(
    supabase.from("campaign_viability_assessments").select(fullListSelect, { count: "exact" })
  );

  if (
    error &&
    (error.message?.includes("model_version") ||
      error.message?.includes("funding_campaign_id") ||
      error.message?.includes("feature_snapshot") ||
      error.message?.includes("attribution_audit"))
  ) {
    const fallbackRes = await applyListFilters(
      supabase.from("campaign_viability_assessments").select(fallbackListSelect, { count: "exact" })
    );
    data = fallbackRes.data;
    count = fallbackRes.count;
    error = fallbackRes.error;
  }

  if (error) {
    throw new Error(`Failed to retrieve viability assessments: ${error.message}`);
  }

  const rawAssessments = Array.isArray(data) ? data : [];

  // Format records cleanly with finite campaign & live funding metadata
  let campaignProgressCache = new Map();
  let charityProgressCache = new Map();

  const assessments = await Promise.all(
    rawAssessments.map(async (row) => {
      let charity = Array.isArray(row.charities) ? row.charities[0] : row.charities;
      let finiteCampaign = null;
      const targetCampaignId = row.funding_campaign_id || row.campaign_id;

      if (targetCampaignId) {
        if (campaignProgressCache.has(targetCampaignId)) {
          finiteCampaign = campaignProgressCache.get(targetCampaignId);
        } else {
          try {
            const { getCampaignDetailWithProgress } = await import("../campaigns/campaignService.js");
            finiteCampaign = await getCampaignDetailWithProgress(supabase, targetCampaignId, { publicOnly: false });
          } catch {
            finiteCampaign = null;
          }
          campaignProgressCache.set(targetCampaignId, finiteCampaign);
        }
      }

      if (!charity && !finiteCampaign && (row.charity_id || row.campaign_id)) {
        try {
          const { data: directCharity } = await supabase
            .from("charities")
            .select("id, name, category, image_url, created_at")
            .eq("id", row.charity_id || row.campaign_id)
            .maybeSingle();
          if (directCharity) {
            charity = directCharity;
          }
        } catch {
          // Ignore on minimal unit mocks
        }
      }

      let charityProgress = null;
      const targetCharityId = !finiteCampaign ? (row.charity_id || row.campaign_id) : null;
      if (targetCharityId) {
        if (charityProgressCache.has(targetCharityId)) {
          charityProgress = charityProgressCache.get(targetCharityId);
        } else {
          charityProgress = await computeCharityLiveProgress(supabase, targetCharityId, charity?.created_at);
          charityProgressCache.set(targetCharityId, charityProgress);
        }
      }

      const snap = row.feature_snapshot || {};
      const prov = deriveModelProvenance(row);
      const entityKind =
        row.entity_kind ||
        (finiteCampaign ? (finiteCampaign.is_research_fixture ? "research_fixture" : "campaign") : "charity_benchmark");

      const currentNetRaised = finiteCampaign
        ? Number(finiteCampaign.progress?.net_raised ?? 0)
        : Number(charityProgress?.net_raised ?? snap.current_total_raised_native ?? 0);
      const fundingGoal = finiteCampaign
        ? Number(finiteCampaign.funding_goal ?? 0)
        : snap.funding_goal_native
          ? Number(snap.funding_goal_native)
          : null;
      const fundingCurrency = finiteCampaign
        ? String(finiteCampaign.progress?.currency || finiteCampaign.currency || "INR").toUpperCase()
        : String(charityProgress?.currency || snap.current_funding_currency || snap.funding_goal_currency || "INR").toUpperCase();
      const progressPct =
        finiteCampaign
          ? Number(finiteCampaign.progress?.progress_percentage ?? 0)
          : fundingGoal && fundingGoal > 0
            ? Math.min(100, Math.round((currentNetRaised / fundingGoal) * 1000) / 10)
            : null;
      const goalReached = Boolean(
        finiteCampaign &&
          (finiteCampaign.outcome_status === "funded" ||
            (Number(finiteCampaign.funding_goal) > 0 && currentNetRaised >= Number(finiteCampaign.funding_goal)))
      );

      return {
        id: row.id,
        campaign_id: row.campaign_id,
        funding_campaign_id: row.funding_campaign_id || null,
        entity_kind: entityKind,
        campaign_title: finiteCampaign?.title || charity?.name || null,
        campaign_category: finiteCampaign?.category || charity?.category || null,
        campaign_image_url: finiteCampaign?.image_url || charity?.image_url || null,
        viability_score: Number(row.viability_score),
        risk_probability: Number(row.risk_probability),
        risk_level: row.risk_level,
        assessment_type: row.assessment_type,
        prediction_horizon_hours: Number(row.prediction_horizon_hours || 48),
        model_name: row.model_name,
        model_version: prov.model_version,
        model_type: row.model_type,
        is_historical_model: prov.is_historical_model,
        current_net_raised: currentNetRaised,
        first_48h_raised_native: Number(
          finiteCampaign?.progress?.first_48h_net_raised ?? snap.first_48h_raised_native ?? 0
        ),
        funding_goal: fundingGoal,
        funding_currency: fundingCurrency,
        progress_percentage: progressPct,
        outcome_status: finiteCampaign?.outcome_status || null,
        goal_reached: goalReached,
        verified_payment_count: finiteCampaign
          ? Number(finiteCampaign.progress?.verified_payment_count ?? 0)
          : Number(charityProgress?.verified_payment_count ?? snap.current_payment_count ?? 0),
        created_at: row.created_at,
      };
    })
  );

  const totalCount = count !== null && count !== undefined ? Number(count) : assessments.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return {
    assessments,
    pagination: {
      page,
      pageSize,
      totalCount,
      totalPages,
      hasNextPage: page < totalPages,
      hasPreviousPage: page > 1,
    },
  };
}

/**
 * Securely retrieves a single campaign viability assessment by ID for the Admin Dashboard.
 *
 * @param {string} assessmentId - Unique UUID or ID of the assessment.
 * @param {Object} [options] - Additional options.
 * @param {Object} [options.supabaseClient] - Optional authenticated Supabase server client.
 * @returns {Promise<Object|null>} The assessment details or null if not found.
 * @throws {Error} If assessmentId is invalid, unauthorized, or query fails.
 */
export async function getCampaignViabilityAssessmentById(assessmentId, options = {}) {
  if (!assessmentId || typeof assessmentId !== "string" || !assessmentId.trim()) {
    const err = new Error("Valid assessmentId string is required.");
    err.statusCode = 400;
    err.code = "INVALID_ASSESSMENT_ID";
    throw err;
  }

  const cleanId = assessmentId.trim();
  let supabase = options?.supabaseClient;
  if (!supabase) {
    const { createServer } = await import("../supabase-server.js");
    supabase = await createServer(options?.cookieStore);
  }

  // Enforce server-side administrator authorization
  await verifyAdminUser(supabase);

  // Retrieve single assessment record with associated campaign summary
  const fullByIdSelect = `
      id,
      campaign_id,
      funding_campaign_id,
      charity_id,
      entity_kind,
      viability_score,
      risk_probability,
      risk_level,
      assessment_type,
      prediction_horizon_hours,
      model_name,
      model_version,
      model_type,
      feature_schema_version,
      explanation_output_type,
      observation_cutoff_at,
      feature_snapshot,
      data_quality_warnings,
      research_benchmark_status,
      attribution_audit,
      n_features,
      calibration,
      base_rate_risk,
      top_risk_factors,
      top_supporting_factors,
      detailed_risk_factors,
      detailed_supporting_factors,
      research_disclaimer,
      created_at,
      updated_at,
      charities (
        id,
        name,
        description,
        category,
        image_url,
        created_at
      )
    `;
  const fallbackByIdSelect = `
      id,
      campaign_id,
      viability_score,
      risk_probability,
      risk_level,
      assessment_type,
      prediction_horizon_hours,
      model_name,
      model_type,
      n_features,
      calibration,
      base_rate_risk,
      top_risk_factors,
      top_supporting_factors,
      detailed_risk_factors,
      detailed_supporting_factors,
      research_disclaimer,
      created_at,
      updated_at,
      charities (
        id,
        name,
        description,
        category,
        image_url,
        created_at
      )
    `;

  let { data: row, error } = await supabase
    .from("campaign_viability_assessments")
    .select(fullByIdSelect)
    .eq("id", cleanId)
    .maybeSingle();

  if (
    error &&
    (error.message?.includes("model_version") ||
      error.message?.includes("funding_campaign_id") ||
      error.message?.includes("feature_snapshot") ||
      error.message?.includes("attribution_audit"))
  ) {
    const fallbackByIdRes = await supabase
      .from("campaign_viability_assessments")
      .select(fallbackByIdSelect)
      .eq("id", cleanId)
      .maybeSingle();
    row = fallbackByIdRes.data;
    error = fallbackByIdRes.error;
  }

  if (error) {
    throw new Error(`Failed to retrieve viability assessment: ${error.message}`);
  }

  if (!row) {
    return null;
  }

  let charity = Array.isArray(row.charities) ? row.charities[0] : row.charities;
  let finiteCampaign = null;

  const targetCampId = row.funding_campaign_id || row.campaign_id;
  if (targetCampId) {
    try {
      const { getCampaignDetailWithProgress } = await import("../campaigns/campaignService.js");
      finiteCampaign = await getCampaignDetailWithProgress(supabase, targetCampId, { publicOnly: false });
      if (finiteCampaign && !charity && finiteCampaign.charities) {
        charity = finiteCampaign.charities;
      }
    } catch {
      // Ignore on pre-migration schema or minimal unit mocks
    }
  }

  // Graceful fallback for mock clients where postgREST joins may not be populated
  if (!charity && (row.charity_id || row.campaign_id)) {
    const { data: directCharity } = await supabase
      .from("charities")
      .select("id, name, description, category, image_url, created_at")
      .eq("id", row.charity_id || row.campaign_id)
      .maybeSingle();
    if (directCharity) {
      charity = directCharity;
    }
  }

  // Compute live verified charity progress when record targets an evergreen charity rather than a finite campaign
  let charityProgress = null;
  if (!finiteCampaign && (row.charity_id || row.campaign_id)) {
    charityProgress = await computeCharityLiveProgress(
      supabase,
      row.charity_id || row.campaign_id,
      charity?.created_at || null
    );
  }

  const prov = deriveModelProvenance(row);

  return {
    id: row.id,
    campaign_id: row.campaign_id,
    funding_campaign_id: row.funding_campaign_id || null,
    entity_kind: row.entity_kind || (finiteCampaign ? (finiteCampaign.is_research_fixture ? "research_fixture" : "campaign") : "charity_benchmark"),
    finite_campaign: finiteCampaign,
    charity_progress: charityProgress,
    campaign: finiteCampaign
      ? {
          id: finiteCampaign.id,
          name: finiteCampaign.title,
          description: finiteCampaign.description,
          category: finiteCampaign.category,
          image_url: finiteCampaign.image_url,
          created_at: finiteCampaign.start_at || finiteCampaign.created_at,
        }
      : charity
        ? {
            id: charity.id,
            name: charity.name,
            description: charity.description,
            category: charity.category,
            image_url: charity.image_url,
            created_at: charity.created_at,
          }
        : null,
    viability_score: Number(row.viability_score),
    risk_probability: Number(row.risk_probability),
    risk_level: row.risk_level,
    assessment_type: row.assessment_type,
    prediction_horizon_hours: Number(row.prediction_horizon_hours || 48),
    model_name: row.model_name,
    model_version: prov.model_version,
    model_type: row.model_type,
    explanation_output_type: row.explanation_output_type || prov.explanation_output_type,
    feature_schema_version: row.feature_schema_version || prov.feature_schema_version,
    is_historical_model: prov.is_historical_model,
    observation_cutoff_at: row.observation_cutoff_at || row.feature_snapshot?.observation_cutoff_at || null,
    feature_snapshot: row.feature_snapshot || null,
    data_quality_warnings: Array.isArray(row.data_quality_warnings) ? row.data_quality_warnings : [],
    research_benchmark_status:
      row.research_benchmark_status || "External Crowdfunding Viability Benchmark (GoFundMe Reference)",
    n_features: Number(row.n_features || 56),
    calibration: row.calibration,
    base_rate_risk: Number(row.base_rate_risk ?? 0.4996),
    top_risk_factors: Array.isArray(row.top_risk_factors) ? row.top_risk_factors : [],
    top_supporting_factors: Array.isArray(row.top_supporting_factors) ? row.top_supporting_factors : [],
    detailed_risk_factors: Array.isArray(row.detailed_risk_factors) ? row.detailed_risk_factors : [],
    detailed_supporting_factors: Array.isArray(row.detailed_supporting_factors) ? row.detailed_supporting_factors : [],
    research_disclaimer: row.research_disclaimer || null,
    attribution_audit: row.attribution_audit || null,
    metric_label: row.research_benchmark_status || "External Crowdfunding Viability Benchmark (GoFundMe Reference)",
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Calculates aggregate summary metrics across all campaign viability assessments
 * strictly for the Admin Viability Dashboard.
 *
 * Metrics computed:
 * 1. totalAssessed - total number of assessed campaigns
 * 2. averageViabilityScore - arithmetic mean of valid viability scores (or null if empty)
 * 3. lowRiskCount - count of assessments categorized as 'LOW RISK'
 * 4. mediumRiskCount - count of assessments categorized as 'MEDIUM RISK'
 * 5. highRiskCount - count of assessments categorized as 'HIGH RISK'
 * 6. lastAssessmentTimestamp - ISO timestamp of the latest assessment (or null if empty)
 *
 * @param {Object} [options] - Additional options.
 * @param {Object} [options.supabaseClient] - Optional authenticated Supabase server client.
 * @param {Object} [options.cookieStore] - Optional custom cookie store for server auth.
 * @returns {Promise<Object>} Aggregate summary object.
 * @throws {Error} If unauthorized or if query fails.
 */
export async function getCampaignViabilitySummary(options = {}) {
  let supabase = options?.supabaseClient;
  if (!supabase) {
    const { createServer } = await import("../supabase-server.js");
    supabase = await createServer(options?.cookieStore);
  }

  // Enforce server-side administrator authorization
  await verifyAdminUser(supabase);

  // Retrieve minimal fields required for aggregation
  const { data, error } = await supabase
    .from("campaign_viability_assessments")
    .select("viability_score, risk_level, created_at")
    .order("created_at", { ascending: false });

  if (error) {
    throw new Error(`Failed to retrieve viability summary: ${error.message}`);
  }

  const records = Array.isArray(data) ? data : [];
  const totalAssessed = records.length;

  if (totalAssessed === 0) {
    return {
      hasAssessments: false,
      totalAssessed: 0,
      averageViabilityScore: null,
      lowRiskCount: 0,
      mediumRiskCount: 0,
      highRiskCount: 0,
      lastAssessmentTimestamp: null,
    };
  }

  let sumScore = 0;
  let validScoreCount = 0;
  let lowRiskCount = 0;
  let mediumRiskCount = 0;
  let highRiskCount = 0;

  for (const row of records) {
    const score = Number(row.viability_score);
    if (!isNaN(score) && score >= 0) {
      sumScore += score;
      validScoreCount++;
    }

    const risk = String(row.risk_level || "").toUpperCase();
    if (risk === "LOW RISK") {
      lowRiskCount++;
    } else if (risk === "MEDIUM RISK") {
      mediumRiskCount++;
    } else if (risk === "HIGH RISK") {
      highRiskCount++;
    }
  }

  const averageViabilityScore =
    validScoreCount > 0 ? Math.round((sumScore / validScoreCount) * 10) / 10 : null;

  const lastAssessmentTimestamp = records[0]?.created_at || null;

  return {
    hasAssessments: true,
    totalAssessed,
    averageViabilityScore,
    lowRiskCount,
    mediumRiskCount,
    highRiskCount,
    lastAssessmentTimestamp,
  };
}

/**
 * Securely retrieves the full chronological assessment history for a single campaign for admins.
 *
 * @param {string} campaignId - Unique UUID or ID of the campaign/charity.
 * @param {Object} [options] - Additional options.
 * @param {string} [options.sortOrder="desc"] - Sort direction ('desc' or 'asc').
 * @param {number} [options.limit=50] - Maximum number of records to retrieve.
 * @param {Object} [options.supabaseClient] - Optional authenticated Supabase server client.
 * @param {Object} [options.cookieStore] - Optional custom cookie store for server auth.
 * @returns {Promise<Array<Object>>} Full chronological list of historical assessments.
 * @throws {Error} If unauthorized, campaignId invalid, or query fails.
 */
export async function getAdminCampaignAssessmentHistory(campaignId, options = {}) {
  if (!campaignId || typeof campaignId !== "string" || !campaignId.trim()) {
    const err = new Error("Valid campaignId string is required.");
    err.statusCode = 400;
    err.code = "INVALID_CAMPAIGN_ID";
    throw err;
  }

  const cleanCampaignId = campaignId.trim();
  const sortOrder = options?.sortOrder === "asc" ? "asc" : "desc";
  const ascending = sortOrder === "asc";
  const limit = Math.min(100, Math.max(1, parseInt(options?.limit, 10) || 50));

  let supabase = options?.supabaseClient;
  if (!supabase) {
    const { createServer } = await import("../supabase-server.js");
    supabase = await createServer(options?.cookieStore);
  }

  // Enforce server-side administrator authorization
  await verifyAdminUser(supabase);

  const fullSelectFields = `
    id,
    campaign_id,
    viability_score,
    risk_probability,
    risk_level,
    assessment_type,
    prediction_horizon_hours,
    model_name,
    model_version,
    model_type,
    n_features,
    calibration,
    base_rate_risk,
    top_risk_factors,
    top_supporting_factors,
    detailed_risk_factors,
    detailed_supporting_factors,
    research_disclaimer,
    status,
    created_at,
    updated_at
  `;

  const fallbackSelectFields = `
    id,
    campaign_id,
    viability_score,
    risk_probability,
    risk_level,
    assessment_type,
    prediction_horizon_hours,
    model_name,
    model_type,
    n_features,
    calibration,
    base_rate_risk,
    top_risk_factors,
    top_supporting_factors,
    detailed_risk_factors,
    detailed_supporting_factors,
    research_disclaimer,
    created_at,
    updated_at
  `;

  let query = supabase
    .from("campaign_viability_assessments")
    .select(fullSelectFields)
    .eq("campaign_id", cleanCampaignId)
    .order("created_at", { ascending });

  if (typeof query.order === "function") {
    query = query.order("id", { ascending });
  }
  query = query.limit(limit);

  let { data, error } = await query;

  if (error && (error.message?.includes("status") || error.message?.includes("model_version"))) {
    let fallbackQuery = supabase
      .from("campaign_viability_assessments")
      .select(fallbackSelectFields)
      .eq("campaign_id", cleanCampaignId)
      .order("created_at", { ascending });

    if (typeof fallbackQuery.order === "function") {
      fallbackQuery = fallbackQuery.order("id", { ascending });
    }
    const fallbackRes = await fallbackQuery.limit(limit);
    data = fallbackRes.data;
    error = fallbackRes.error;
  }

  if (error) {
    throw new Error(`Failed to retrieve campaign assessment history: ${error.message}`);
  }

  if (!data || !Array.isArray(data)) {
    return [];
  }

  return data.map((row) => {
    const prov = deriveModelProvenance(row);
    return {
      id: row.id,
      campaign_id: row.campaign_id,
      viability_score: Number(row.viability_score),
      risk_probability: Number(row.risk_probability),
      risk_level: row.risk_level,
      assessment_type: row.assessment_type || "initial_48h",
      prediction_horizon_hours: Number(row.prediction_horizon_hours || 48),
      model_name: row.model_name,
      model_version: prov.model_version,
      model_type: row.model_type,
      explanation_output_type: prov.explanation_output_type,
      feature_schema_version: prov.feature_schema_version,
      is_historical_model: prov.is_historical_model,
      n_features: Number(row.n_features || 56),
      calibration: row.calibration,
      base_rate_risk: Number(row.base_rate_risk ?? 0.4996),
      top_risk_factors: Array.isArray(row.top_risk_factors) ? row.top_risk_factors : [],
      top_supporting_factors: Array.isArray(row.top_supporting_factors) ? row.top_supporting_factors : [],
      detailed_risk_factors: Array.isArray(row.detailed_risk_factors) ? row.detailed_risk_factors : [],
      detailed_supporting_factors: Array.isArray(row.detailed_supporting_factors) ? row.detailed_supporting_factors : [],
      research_disclaimer: row.research_disclaimer || null,
      status: row.status || "completed",
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  });
}

