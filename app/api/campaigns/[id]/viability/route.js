import { NextResponse } from "next/server.js";
import {
  getCampaignViabilityAssessment,
  getCampaignViabilityAssessmentHistory,
} from "../../../../../lib/ml/assessmentService.js";
import { verifyAdminUser } from "../../../../../lib/ml/adminAssessmentService.js";
import { createServer } from "../../../../../lib/supabase-server.js";
import { createAdminClient } from "../../../../../lib/supabase-admin.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Safe public allowlist for non-admin callers.
 * Strictly constructs a new object containing only non-sensitive, allowlisted fields.
 * Model scores, risk probabilities, risk levels, SHAP factors, and attribution_audit
 * are NEVER returned to non-admin users.
 */
function sanitizePublicAssessment(record, campaignId) {
  if (!record) return null;
  return {
    id: record.id || null,
    campaign_id: record.campaign_id || campaignId,
    assessment_type: record.assessment_type || "initial_48h",
    status: "research_restricted",
    created_at: record.created_at || null,
    message:
      "Early machine-learning viability forecasts are restricted to administrative research. Public community support metrics are evaluated across active monthly billing cycles.",
  };
}

/**
 * GET /api/campaigns/[id]/viability
 *
 * Endpoint to retrieve a campaign's viability assessment.
 * - Non-admin users: Receives strictly allowlisted public metadata with status 'research_restricted'.
 *   Experimental scores, probabilities, and risk levels are completely omitted.
 * - Verified administrators (role === 'admin'): Receives full experimental research benchmark
 *   enriched with explicit GoFundMe benchmark labels and attribution audit.
 */
export async function GET(request, context) {
  try {
    const params = await (context?.params || {});
    const campaignId = params?.id;

    if (!campaignId || typeof campaignId !== "string" || !campaignId.trim()) {
      return NextResponse.json(
        { error: "Valid campaign ID is required." },
        { status: 400 }
      );
    }

    const cleanCampaignId = campaignId.trim();
    let url;
    try {
      url = new URL(request?.url || "http://localhost");
    } catch {
      url = { searchParams: new Map() };
    }
    const searchParams = url.searchParams || new Map();
    const includeHistory = searchParams.get("history") === "true" || searchParams.get("include_history") === "true";
    const historyOnly = searchParams.get("mode") === "history" || searchParams.get("history_only") === "true";
    const sortOrderParam = searchParams.get("sortOrder") || searchParams.get("sort_order") || "desc";
    const sortOrder = sortOrderParam.toLowerCase() === "asc" ? "asc" : "desc";
    const rawLimit = searchParams.get("limit");
    const limit = rawLimit ? parseInt(rawLimit, 10) : undefined;

    const cookieStore = request?.cookies;
    let supabaseClient = request?.supabaseClient;
    if (!supabaseClient) {
      try {
        supabaseClient = await createServer(cookieStore);
      } catch (clientErr) {
        console.warn("[Viability API] Unable to initialize Supabase server client:", clientErr.message);
      }
    }

    // 1. Verify administrative privileges strictly via trusted database profile
    let isAdmin = false;
    if (supabaseClient) {
      try {
        const authResult = await verifyAdminUser(supabaseClient);
        if (authResult?.profile?.role === "admin") {
          isAdmin = true;
        }
      } catch {
        isAdmin = false;
      }
    }

    // 2. Determine read client (keep injected test client intact; otherwise use privileged server read before allowlist sanitization)
    const readClient = request?.supabaseClient || (isAdmin ? supabaseClient : await createAdminClient(cookieStore));

    // 3. Handle history-only mode
    if (historyOnly) {
      const history = await getCampaignViabilityAssessmentHistory(cleanCampaignId, {
        cookieStore,
        supabaseClient: readClient,
        sortOrder,
        limit,
      });

      const responseHistory = isAdmin
        ? history.map((h) => ({
            ...h,
            is_admin: true,
            is_experimental: true,
            metric_label: "External Crowdfunding Viability Benchmark (GoFundMe Reference)",
          }))
        : history.map((h) => sanitizePublicAssessment(h, cleanCampaignId));

      const response = NextResponse.json(
        {
          success: true,
          data: responseHistory,
          history: responseHistory,
        },
        { status: 200 }
      );
      response.headers.set("Cache-Control", "no-store, max-age=0, must-revalidate");
      return response;
    }

    // 4. Fetch latest assessment
    const assessment = await getCampaignViabilityAssessment(cleanCampaignId, { cookieStore, supabaseClient: readClient });

    let history;
    if (includeHistory) {
      history = await getCampaignViabilityAssessmentHistory(cleanCampaignId, {
        cookieStore,
        supabaseClient: readClient,
        sortOrder,
        limit,
      });
    }

    // 4. Construct response using safe allowlist for non-admins, full research benchmark for admins
    let responseData;
    let responseHistory;

    if (isAdmin) {
      responseData = assessment
        ? {
            ...assessment,
            is_admin: true,
            is_experimental: true,
            metric_label: "External Crowdfunding Viability Benchmark (GoFundMe Reference)",
            research_disclaimer:
              `Notice: This metric is an experimental research benchmark generated by an early-viability machine learning model (${assessment.model_name || "XGBoost Champion"}) trained on GoFundMe (MDCC) crowdfunding campaigns. It is NOT validated for Fundora's recurring-subscription or allocation model and is strictly restricted to administrative research analysis.`,
          }
        : null;

      responseHistory = includeHistory
        ? (history || []).map((h) => ({
            ...h,
            is_admin: true,
            is_experimental: true,
            metric_label: "External Crowdfunding Viability Benchmark (GoFundMe Reference)",
          }))
        : undefined;
    } else {
      // Non-admin / public view: Strictly apply public allowlist
      responseData = assessment ? sanitizePublicAssessment(assessment, cleanCampaignId) : null;
      responseHistory = includeHistory
        ? (history || []).map((h) => sanitizePublicAssessment(h, cleanCampaignId))
        : undefined;
    }

    const payload = {
      success: true,
      data: responseData,
    };
    if (includeHistory) {
      payload.history = responseHistory || [];
    }

    const response = NextResponse.json(payload, { status: 200 });
    response.headers.set("Cache-Control", "no-store, max-age=0, must-revalidate");
    return response;
  } catch (err) {
    console.error("[User Viability API Route Error]:", err.message);
    return NextResponse.json(
      { error: "Unable to retrieve campaign viability assessment." },
      { status: 500 }
    );
  }
}

