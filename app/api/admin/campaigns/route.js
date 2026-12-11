import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";
import { createCampaign, listCampaignsWithProgress } from "@/lib/campaigns/campaignService";
import { isCampaignViabilityAssessmentEligible } from "@/lib/ml/eligibilityService";
import { getCampaignsViabilityAssessments } from "@/lib/ml/assessmentService";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request) {
  try {
    const { supabase } = await requireAdmin(request);
    const campaigns = await listCampaignsWithProgress(supabase, {
      publicOnly: false,
      includeFixtures: true,
    });

    const ids = campaigns.map((c) => c.id);
    const latestAssessments = ids.length > 0
      ? await getCampaignsViabilityAssessments(ids, { supabaseClient: supabase }).catch(() => ({}))
      : {};

    const enriched = await Promise.all(
      campaigns.map(async (c) => {
        const latest = latestAssessments[c.id] || null;
        const eligibility = await isCampaignViabilityAssessmentEligible(c, {
          supabaseClient: supabase,
        });
        return {
          ...c,
          latest_assessment: latest,
          eligibility,
        };
      })
    );

    return NextResponse.json(
      { success: true, data: enriched },
      { status: 200, headers: { "Cache-Control": "no-store, max-age=0, must-revalidate" } }
    );
  } catch (err) {
    return handleAdminApiError(err, "Failed to load admin campaigns.");
  }
}

export async function POST(request) {
  try {
    const { supabase, user } = await requireAdmin(request);
    const body = await request.json().catch(() => ({}));
    const created = await createCampaign(supabase, body, user.id);

    return NextResponse.json(
      { success: true, data: created },
      { status: 201, headers: { "Cache-Control": "no-store, max-age=0, must-revalidate" } }
    );
  } catch (err) {
    if (err?.statusCode === 404) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return handleAdminApiError(err, "Failed to create campaign.");
  }
}
