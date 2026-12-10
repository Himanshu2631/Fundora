import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { supabase } = await requireAdmin(request, request?.supabaseClient || null);
    const url = new URL(request.url);
    const statusFilter = url.searchParams.get("status");

    let query = supabase
      .from("volunteer_submissions")
      .select("*")
      .order("created_at", { ascending: false });

    if (statusFilter && ["pending", "approved", "rejected", "revoked"].includes(statusFilter)) {
      query = query.eq("status", statusFilter);
    }

    const [{ data: submissions, error }, { data: profiles }, { data: charities }] = await Promise.all([
      query,
      supabase.from("profiles").select("id, full_name, email"),
      supabase.from("charities").select("id, name"),
    ]);

    if (error) throw error;

    const profileMap = new Map((profiles || []).map((p) => [p.id, p]));
    const charityMap = new Map((charities || []).map((c) => [c.id, c]));

    const enriched = (submissions || []).map((s) => ({
      ...s,
      user_name: profileMap.get(s.user_id)?.full_name || "Member",
      user_email: profileMap.get(s.user_id)?.email || "Unknown",
      charity_name: charityMap.get(s.charity_id)?.name || "Verified Cause",
    }));

    return NextResponse.json({ success: true, data: enriched });
  } catch (err) {
    return handleAdminApiError(err, "Failed to fetch volunteer submissions.");
  }
}
