import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { supabase } = await requireAdmin(request);

    const [subsRes, profilesRes] = await Promise.all([
      supabase.from("subscriptions").select("*").order("created_at", { ascending: false }),
      supabase.from("profiles").select("id, email, full_name"),
    ]);

    if (subsRes.error) throw subsRes.error;

    const profilesMap = new Map((profilesRes.data || []).map((p) => [p.id, p]));
    const data = (subsRes.data || []).map((sub) => {
      const profile = profilesMap.get(sub.user_id);
      return {
        ...sub,
        user_email: profile?.email || "Unknown",
        user_name: profile?.full_name || profile?.email?.split("@")[0] || "Member",
      };
    });

    return NextResponse.json({ success: true, data });
  } catch (err) {
    return handleAdminApiError(err, "Failed to fetch subscriptions.");
  }
}

export async function PATCH(request) {
  try {
    const { supabase } = await requireAdmin(request);
    const body = await request.json().catch(() => ({}));
    const { id, status } = body;

    const allowed = new Set(["active", "canceled", "past_due", "trialing", "unpaid"]);
    if (!id || !allowed.has(status)) {
      return NextResponse.json({ error: "Valid subscription id and status are required." }, { status: 400 });
    }

    const { data, error } = await supabase
      .from("subscriptions")
      .update({ status })
      .eq("id", id)
      .select()
      .single();

    if (error) throw error;
    return NextResponse.json({ success: true, data });
  } catch (err) {
    return handleAdminApiError(err, "Failed to update subscription.");
  }
}
