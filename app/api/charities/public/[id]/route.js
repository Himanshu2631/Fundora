import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";

/**
 * Public, non-authenticated read-only endpoint for active cause/charity details
 * (supports public tracked share landing pages without exposing donor or restricted ML data).
 */
export async function GET(request, context) {
  try {
    const params = await context.params;
    const charityId = params?.id;

    if (!charityId || typeof charityId !== "string" || !charityId.trim()) {
      return NextResponse.json({ error: "Valid charity ID is required." }, { status: 400 });
    }

    const supabase = request?.supabaseClient || (await createAdminClient(request?.cookies));
    const { data: charity, error } = await supabase
      .from("charities")
      .select(
        "id, name, description, why_matters, impact, category, image_url, auditor_score, spending_ratio, verification_source, registration_number, featured, status"
      )
      .eq("id", charityId.trim())
      .maybeSingle();

    if (error) throw error;
    if (!charity || (charity.status && charity.status !== "Active")) {
      return NextResponse.json({ error: "Cause not found or inactive." }, { status: 404 });
    }

    return NextResponse.json({ success: true, data: charity });
  } catch (err) {
    console.error("[GET /api/charities/public/[id]] error:", err);
    return NextResponse.json({ error: "Failed to load cause details." }, { status: 500 });
  }
}
