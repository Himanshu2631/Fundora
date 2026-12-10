import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { supabase } = await requireAdmin(request);
    const { searchParams } = new URL(request.url);
    const statusFilter = searchParams.get("status");
    const typeFilter = searchParams.get("paymentType");

    let query = supabase
      .from("payments")
      .select("*")
      .order("created_at", { ascending: false });

    if (statusFilter && statusFilter !== "all") {
      query = query.eq("status", statusFilter);
    }
    if (typeFilter && typeFilter !== "all") {
      query = query.eq("payment_type", typeFilter);
    }

    const [paymentsRes, profilesRes, charitiesRes] = await Promise.all([
      query,
      supabase.from("profiles").select("id, email, full_name"),
      supabase.from("charities").select("id, name"),
    ]);

    if (paymentsRes.error) throw paymentsRes.error;

    const profilesMap = new Map((profilesRes.data || []).map((p) => [p.id, p]));
    const charitiesMap = new Map((charitiesRes.data || []).map((c) => [c.id, c]));

    const data = (paymentsRes.data || []).map((p) => {
      const profile = profilesMap.get(p.user_id);
      const charity = p.charity_id ? charitiesMap.get(p.charity_id) : null;
      return {
        ...p,
        user_email: profile?.email || "Unknown",
        user_name: profile?.full_name || profile?.email?.split("@")[0] || "Member",
        charity_name: charity?.name || null,
      };
    });

    return NextResponse.json({ success: true, data });
  } catch (err) {
    return handleAdminApiError(err, "Failed to fetch payment records.");
  }
}
