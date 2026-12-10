import { NextResponse } from "next/server.js";
import { getCampaignViabilityAssessmentHistory } from "../../../../../../lib/ml/assessmentService.js";
import { verifyAdminUser } from "../../../../../../lib/ml/adminAssessmentService.js";
import { createServer } from "../../../../../../lib/supabase-server.js";
import { createAdminClient } from "../../../../../../lib/supabase-admin.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Safe public allowlist for non-admin callers.
 * Strictly constructs a new object containing only non-sensitive, allowlisted fields.
 */
function sanitizePublicAssessment(record, charityId) {
  if (!record) return null;
  return {
    id: record.id || null,
    campaign_id: record.campaign_id || charityId,
    assessment_type: record.assessment_type || "initial_48h",
    status: "research_restricted",
    created_at: record.created_at || null,
    message:
      "Early machine-learning viability forecasts are restricted to administrative research. Public community support metrics are evaluated across active monthly billing cycles.",
  };
}

/**
 * GET /api/charities/[id]/viability/history
 *
 * Dedicated alias endpoint to retrieve assessment history for a charity campaign.
 * - Non-admin users: Receives strictly allowlisted public history.
 * - Verified administrators: Receives full historical assessment records.
 */
export async function GET(request, context) {
  try {
    const params = await (context?.params || {});
    const charityId = params?.id;

    if (!charityId || typeof charityId !== "string" || !charityId.trim()) {
      return NextResponse.json(
        { error: "Valid charity/campaign ID is required." },
        { status: 400 }
      );
    }

    const cleanCharityId = charityId.trim();
    let url;
    try {
      url = new URL(request?.url || "http://localhost");
    } catch {
      url = { searchParams: new Map() };
    }
    const searchParams = url.searchParams || new Map();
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
        console.warn("[Charity Viability History API] Unable to initialize Supabase server client:", clientErr.message);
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

    const readClient = request?.supabaseClient || (isAdmin ? supabaseClient : await createAdminClient(cookieStore));

    const history = await getCampaignViabilityAssessmentHistory(cleanCharityId, {
      cookieStore,
      supabaseClient: readClient,
      sortOrder,
      limit,
    });

    const sanitizedHistory = isAdmin
      ? history.map((h) => ({
          ...h,
          is_admin: true,
          is_experimental: true,
          metric_label: "External Crowdfunding Viability Benchmark (GoFundMe Reference)",
        }))
      : history.map((h) => sanitizePublicAssessment(h, cleanCharityId));

    const response = NextResponse.json(
      {
        success: true,
        data: sanitizedHistory,
        history: sanitizedHistory,
      },
      { status: 200 }
    );

    response.headers.set("Cache-Control", "no-store, max-age=0, must-revalidate");
    return response;
  } catch (err) {
    console.error("[Charity Viability History Route Error]:", err.message);
    return NextResponse.json(
      { error: "Unable to retrieve charity viability assessment history." },
      { status: 500 }
    );
  }
}
