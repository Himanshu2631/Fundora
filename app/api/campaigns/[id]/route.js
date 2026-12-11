import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { getCampaignDetailWithProgress } from "@/lib/campaigns/campaignService";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request, context) {
  try {
    const params = await (context?.params || {});
    const campaignId = String(params?.id || "").trim();
    if (!campaignId) {
      return NextResponse.json({ error: "Valid campaign id is required." }, { status: 400 });
    }

    const supabase = await createServer(request?.cookies);
    const detail = await getCampaignDetailWithProgress(supabase, campaignId, {
      publicOnly: true,
    });

    if (!detail) {
      return NextResponse.json({ error: "Campaign not found or not published." }, { status: 404 });
    }

    return NextResponse.json(
      { success: true, data: detail },
      { status: 200, headers: { "Cache-Control": "no-store, max-age=0, must-revalidate" } }
    );
  } catch (err) {
    console.error("[Public Campaign Detail API Error]:", err.message);
    return NextResponse.json({ error: "Failed to load campaign details." }, { status: 500 });
  }
}
