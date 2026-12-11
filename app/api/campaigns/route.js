import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { listCampaignsWithProgress } from "@/lib/campaigns/campaignService";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * GET /api/campaigns
 * Public endpoint returning published/closed non-fixture finite-goal campaigns
 * with privacy-safe derived funding progress. Never returns donor PII or ML scores.
 */
export async function GET(request) {
  try {
    const supabase = await createServer(request?.cookies);
    const campaigns = await listCampaignsWithProgress(supabase, {
      publicOnly: true,
      includeFixtures: false,
    });

    return NextResponse.json(
      { success: true, data: campaigns },
      { status: 200, headers: { "Cache-Control": "no-store, max-age=0, must-revalidate" } }
    );
  } catch (err) {
    console.error("[Public Campaigns API Error]:", err.message);
    return NextResponse.json({ error: "Failed to load campaigns." }, { status: 500 });
  }
}
