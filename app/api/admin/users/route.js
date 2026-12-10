import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";
import { getNetPaymentAmount, isVerifiedRealPayment } from "@/lib/payments";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { supabase } = await requireAdmin(request);

    const [profilesRes, subsRes, scoresRes, allocsRes, paymentsRes] = await Promise.all([
      supabase.from("profiles").select("*").order("created_at", { ascending: false }),
      supabase.from("subscriptions").select("*"),
      supabase.from("scores").select("user_id, score"),
      supabase.from("user_charity_selections").select("user_id, charity_id, contribution_percentage"),
      supabase.from("payments").select("user_id, amount, refunded_amount, status, is_mock, verified_source, stripe_invoice_id"),
    ]);

    if (profilesRes.error) {
      throw profilesRes.error;
    }

    const profiles = profilesRes.data || [];
    const subscriptions = subsRes.data || [];
    const scores = scoresRes.data || [];
    const allocations = allocsRes.data || [];
    const payments = paymentsRes.data || [];

    const users = profiles.map((p) => {
      const sub = subscriptions.find((s) => s.user_id === p.id) || null;
      const userScores = scores.filter((s) => s.user_id === p.id);
      const userAllocs = allocations.filter((a) => a.user_id === p.id);
      const userPaid = payments
        .filter((pay) => pay.user_id === p.id && isVerifiedRealPayment(pay))
        .reduce((sum, pay) => sum + getNetPaymentAmount(pay), 0);

      return {
        id: p.id,
        name: p.full_name || p.email?.split("@")[0] || "Unnamed User",
        email: p.email,
        role: p.role || "user",
        status: p.account_status || "active",
        plan: sub?.plan_type || null,
        subscriptionStatus: sub?.status || "inactive",
        score: userScores.reduce((sum, s) => sum + (parseInt(s.score, 10) || 0), 0),
        scoreEventsCount: userScores.length,
        charitiesCount: userAllocs.length,
        totalAllocatedPercent: userAllocs.reduce((sum, a) => sum + (a.contribution_percentage || 0), 0),
        verifiedPaidInr: userPaid,
        joinedAt: p.created_at,
      };
    });

    return NextResponse.json({ success: true, data: users });
  } catch (err) {
    return handleAdminApiError(err, "Failed to retrieve users.");
  }
}
