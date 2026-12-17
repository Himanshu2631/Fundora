import { NextResponse } from "next/server.js";
import { createServer } from "../../../../../lib/supabase-server.js";
import { verifyAdminUser } from "../../../../../lib/ml/adminAssessmentService.js";
import { runCampaignViabilityAssessment } from "../../../../../lib/ml/assessmentRunner.js";
import { getRuntimeSecurityPolicy } from "../../../../../lib/runtimeMode.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 120;

const ALLOWED_TYPES = new Set(["initial_48h", "reassessment", "manual"]);

/**
 * POST /api/admin/assessments/run
 * Strictly admin-authenticated endpoint triggering a real FastAPI + Supabase viability assessment.
 */
export async function POST(request) {
  try {
    const supabase = await createServer(request?.cookies);
    await verifyAdminUser(supabase);

    const body = await request.json().catch(() => ({}));
    const campaignId = typeof body?.campaignId === "string" ? body.campaignId.trim() : "";
    const requestedType = typeof body?.assessmentType === "string" ? body.assessmentType.trim() : "reassessment";
    const allowLegacyBenchmark = Boolean(body?.allowLegacyBenchmark);
    const runtimePolicy = getRuntimeSecurityPolicy();
    const allowUnsupportedSocialFeatures =
      runtimePolicy.mode !== "real_production" &&
      Boolean(body?.allowUnsupportedSocialFeatures);

    if (!campaignId) {
      return NextResponse.json({ error: "Valid campaignId is required." }, { status: 400 });
    }
    if (!ALLOWED_TYPES.has(requestedType)) {
      return NextResponse.json({ error: "Invalid assessmentType." }, { status: 400 });
    }

    const result = await runCampaignViabilityAssessment(campaignId, {
      supabaseClient: supabase,
      assessment_type: requestedType,
      requireFiniteCampaign: !allowLegacyBenchmark,
      allowUnsupportedSocialFeatures,
    });

    const status = result.success ? (result.skipped ? 200 : 201) : 422;
    return NextResponse.json(result, {
      status,
      headers: { "Cache-Control": "no-store, max-age=0, must-revalidate" },
    });
  } catch (err) {
    if (err.statusCode === 401 || err.code === "UNAUTHORIZED") {
      return NextResponse.json({ error: "Unauthorized: Authentication required." }, { status: 401 });
    }
    if (err.statusCode === 403 || err.code === "FORBIDDEN") {
      return NextResponse.json({ error: "Forbidden: Administrator privileges required." }, { status: 403 });
    }
    return NextResponse.json(
      { error: err.message || "Failed to execute viability assessment." },
      { status: 500 }
    );
  }
}
