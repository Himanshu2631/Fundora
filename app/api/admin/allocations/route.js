import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase-admin";
import { getNetPaymentAmount, isMockPaymentRecord, isSandboxStripePayment } from "@/lib/payments";
import { classifyDistributionCategory } from "@/services/distributionService";
import { getRuntimeSecurityPolicy } from "@/lib/runtimeMode";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    await requireAdmin(request, request?.supabaseClient || null);
    const dbClient = request?.supabaseClient || (await createAdminClient(request?.cookies));

    const [allocRes, distRes, profilesRes, charitiesRes, paymentsRes] = await Promise.all([
      dbClient.from("user_charity_selections").select("*").order("created_at", { ascending: false }),
      dbClient.from("charity_distributions").select("*").order("created_at", { ascending: false }),
      dbClient.from("profiles").select("id, email, full_name"),
      dbClient.from("charities").select("id, name, category"),
      dbClient.from("payments").select("id, amount, refunded_amount, status, is_mock, verified_source, stripe_livemode, stripe_invoice_id"),
    ]);

    const profilesMap = new Map((profilesRes.data || []).map((p) => [p.id, p]));
    const charitiesMap = new Map((charitiesRes.data || []).map((c) => [c.id, c]));
    const paymentsMap = new Map((paymentsRes.data || []).map((p) => [p.id, p]));

    const policy = getRuntimeSecurityPolicy();
    const canSimulateSandbox = policy.mode === "hosted_sandbox" || policy.mode === "local_sandbox";

    const allocations = (allocRes.data || []).map((a) => ({
      ...a,
      user_email: profilesMap.get(a.user_id)?.email || "Unknown",
      user_name: profilesMap.get(a.user_id)?.full_name || "Member",
      charity_name: charitiesMap.get(a.charity_id)?.name || "Unknown Cause",
      charity_category: charitiesMap.get(a.charity_id)?.category || "General",
    }));

    const distributions = (distRes.data || []).map((d) => {
      const linkedPayment = d.payment_id ? paymentsMap.get(d.payment_id) || null : null;
      const category = classifyDistributionCategory(d, linkedPayment);
      const isSandboxPayment = Boolean(linkedPayment && !isMockPaymentRecord(linkedPayment) && isSandboxStripePayment(linkedPayment));
      const canSimulate =
        canSimulateSandbox &&
        category === "pending_sandbox_settlement" &&
        linkedPayment &&
        linkedPayment.verified_source === "stripe_webhook" &&
        (linkedPayment.status === "succeeded" || linkedPayment.status === "partially_refunded") &&
        getNetPaymentAmount(linkedPayment) > 0;

      return {
        ...d,
        user_email: profilesMap.get(d.user_id)?.email || "Unknown",
        user_name: profilesMap.get(d.user_id)?.full_name || "Member",
        charity_name: charitiesMap.get(d.charity_id)?.name || "Unknown Cause",
        charity_category: charitiesMap.get(d.charity_id)?.category || "General",
        distribution_category: category,
        payment_stripe_livemode: linkedPayment ? linkedPayment.stripe_livemode ?? null : null,
        payment_is_sandbox: isSandboxPayment,
        payment_status: linkedPayment?.status || null,
        payment_net_amount: linkedPayment ? getNetPaymentAmount(linkedPayment) : null,
        can_simulate: Boolean(canSimulate),
      };
    });

    const summary = {
      plannedPreferenceCount: allocations.length,
      pendingRealTotal: distributions
        .filter((d) => d.distribution_category === "pending_real_settlement")
        .reduce((sum, d) => sum + (Number(d.amount) || 0), 0),
      completedRealTotal: distributions
        .filter((d) => d.distribution_category === "completed_real_distribution")
        .reduce((sum, d) => sum + (Number(d.amount) || 0), 0),
      pendingSandboxTotal: distributions
        .filter((d) => d.distribution_category === "pending_sandbox_settlement")
        .reduce((sum, d) => sum + (Number(d.amount) || 0), 0),
      simulatedSandboxTotal: distributions
        .filter((d) => d.distribution_category === "simulated_sandbox_distribution")
        .reduce((sum, d) => sum + (Number(d.amount) || 0), 0),
    };

    return NextResponse.json({
      success: true,
      runtimeMode: policy.mode,
      canSimulateSandbox,
      summary,
      allocations,
      distributions,
    });
  } catch (err) {
    return handleAdminApiError(err, "Failed to fetch allocation and distribution records.");
  }
}
