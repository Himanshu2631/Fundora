import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { supabase } = await requireAdmin(request);

    const [allocRes, distRes, profilesRes, charitiesRes] = await Promise.all([
      supabase.from("user_charity_selections").select("*").order("created_at", { ascending: false }),
      supabase.from("charity_distributions").select("*").order("created_at", { ascending: false }),
      supabase.from("profiles").select("id, email, full_name"),
      supabase.from("charities").select("id, name, category"),
    ]);

    const profilesMap = new Map((profilesRes.data || []).map((p) => [p.id, p]));
    const charitiesMap = new Map((charitiesRes.data || []).map((c) => [c.id, c]));

    const allocations = (allocRes.data || []).map((a) => ({
      ...a,
      user_email: profilesMap.get(a.user_id)?.email || "Unknown",
      user_name: profilesMap.get(a.user_id)?.full_name || "Member",
      charity_name: charitiesMap.get(a.charity_id)?.name || "Unknown Cause",
      charity_category: charitiesMap.get(a.charity_id)?.category || "General",
    }));

    const distributions = (distRes.data || []).map((d) => ({
      ...d,
      user_email: profilesMap.get(d.user_id)?.email || "Unknown",
      user_name: profilesMap.get(d.user_id)?.full_name || "Member",
      charity_name: charitiesMap.get(d.charity_id)?.name || "Unknown Cause",
      charity_category: charitiesMap.get(d.charity_id)?.category || "General",
    }));

    return NextResponse.json({
      success: true,
      allocations,
      distributions,
    });
  } catch (err) {
    return handleAdminApiError(err, "Failed to fetch allocation and distribution records.");
  }
}
