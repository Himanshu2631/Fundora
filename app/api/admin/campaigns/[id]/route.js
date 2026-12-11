import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";
import {
  getCampaignDetailWithProgress,
  closeAndRecordCampaignOutcome,
  validateCampaignInput,
} from "@/lib/campaigns/campaignService";
import { isCampaignViabilityAssessmentEligible } from "@/lib/ml/eligibilityService";
import { evaluateCampaignFeatureCompatibility } from "@/lib/ml/featureCompatibility";
import { resolveCampaignCurrencyNormalization } from "@/lib/ml/currencyPolicy";
import { getAdminCampaignAssessmentHistory } from "@/lib/ml/adminAssessmentService";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request, context) {
  try {
    const { supabase } = await requireAdmin(request);
    const params = await (context?.params || {});
    const campaignId = String(params?.id || "").trim();
    if (!campaignId) {
      return NextResponse.json({ error: "Campaign ID is required." }, { status: 400 });
    }

    const detail = await getCampaignDetailWithProgress(supabase, campaignId, { publicOnly: false });
    if (!detail) {
      return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
    }

    const [eligibility, history] = await Promise.all([
      isCampaignViabilityAssessmentEligible(detail, { supabaseClient: supabase }),
      getAdminCampaignAssessmentHistory(campaignId, { supabaseClient: supabase, limit: 25 }).catch(() => []),
    ]);

    const compatibility = evaluateCampaignFeatureCompatibility(detail);
    const currencyCheck = resolveCampaignCurrencyNormalization(detail.currency);

    return NextResponse.json(
      {
        success: true,
        data: {
          ...detail,
          eligibility,
          compatibility,
          currency_policy: currencyCheck,
          assessments: history,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store, max-age=0, must-revalidate" } }
    );
  } catch (err) {
    return handleAdminApiError(err, "Failed to load campaign details.");
  }
}

export async function PATCH(request, context) {
  try {
    const { supabase } = await requireAdmin(request);
    const params = await (context?.params || {});
    const campaignId = String(params?.id || "").trim();
    if (!campaignId) {
      return NextResponse.json({ error: "Campaign ID is required." }, { status: 400 });
    }

    const existing = await getCampaignDetailWithProgress(supabase, campaignId, { publicOnly: false });
    if (!existing) {
      return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    const action = typeof body?.action === "string" ? body.action.trim() : null;

    if (action === "close" || action === "record_outcome" || action === "cancel") {
      const updated = await closeAndRecordCampaignOutcome(supabase, campaignId, {
        action,
        outcomeNotes: body.outcome_notes,
      });
      return NextResponse.json({ success: true, data: updated }, { status: 200 });
    }

    if (action === "publish") {
      if (existing.publication_status === "closed" || existing.publication_status === "cancelled") {
        return NextResponse.json(
          { error: `Cannot publish a campaign that is already '${existing.publication_status}'.` },
          { status: 400 }
        );
      }
      const { data: published, error: pubErr } = await supabase
        .from("campaigns")
        .update({ publication_status: "published" })
        .eq("id", campaignId)
        .select("*, charities(id, name, category, status)")
        .single();
      if (pubErr) throw pubErr;
      return NextResponse.json(
        { success: true, data: { ...published, progress: existing.progress } },
        { status: 200 }
      );
    }

    const merged = {
      charity_id: existing.charity_id,
      title: body.title !== undefined ? body.title : existing.title,
      description: body.description !== undefined ? body.description : existing.description,
      category: body.category !== undefined ? body.category : existing.category,
      country: body.country !== undefined ? body.country : existing.country,
      image_url: body.image_url !== undefined ? body.image_url : existing.image_url,
      num_body_photos: body.num_body_photos !== undefined ? body.num_body_photos : existing.num_body_photos,
      funding_goal: body.funding_goal !== undefined ? body.funding_goal : existing.funding_goal,
      currency: body.currency !== undefined ? body.currency : existing.currency,
      start_at: body.start_at !== undefined ? body.start_at : existing.start_at,
      deadline_at: body.deadline_at !== undefined ? body.deadline_at : existing.deadline_at,
      publication_status:
        body.publication_status !== undefined ? body.publication_status : existing.publication_status,
    };

    const validationErrors = validateCampaignInput(merged, { isUpdate: true });
    if (validationErrors.length > 0) {
      return NextResponse.json({ error: validationErrors.join(" ") }, { status: 400 });
    }

    // Protect financial/temporal integrity after verified payments exist
    if (existing.progress.verified_payment_count > 0) {
      if (
        Number(merged.funding_goal) !== Number(existing.funding_goal) ||
        String(merged.currency).toUpperCase() !== String(existing.currency).toUpperCase() ||
        new Date(merged.start_at).getTime() !== new Date(existing.start_at).getTime()
      ) {
        return NextResponse.json(
          { error: "funding_goal, currency, and start_at are locked once verified payments have been recorded." },
          { status: 400 }
        );
      }
    }

    const { data: updated, error: updErr } = await supabase
      .from("campaigns")
      .update({
        title: String(merged.title).trim().slice(0, 200),
        description: String(merged.description).trim(),
        category: String(merged.category).trim().slice(0, 80),
        country: String(merged.country).trim().toUpperCase().slice(0, 8),
        image_url: String(merged.image_url || "").trim().slice(0, 500),
        num_body_photos: Math.max(0, parseInt(merged.num_body_photos || 0, 10) || 0),
        funding_goal: Math.round(Number(merged.funding_goal) * 100) / 100,
        currency: String(merged.currency).trim().toUpperCase(),
        start_at: new Date(merged.start_at).toISOString(),
        deadline_at: new Date(merged.deadline_at).toISOString(),
        publication_status: merged.publication_status,
      })
      .eq("id", campaignId)
      .select("*, charities(id, name, category, status)")
      .single();

    if (updErr) throw updErr;
    return NextResponse.json(
      { success: true, data: { ...updated, progress: existing.progress } },
      { status: 200 }
    );
  } catch (err) {
    return handleAdminApiError(err, "Failed to update campaign.");
  }
}
