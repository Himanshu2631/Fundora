import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase-admin";
import { PLAN_MONTHLY_PRICES } from "@/lib/plans";
import {
  getNetPaymentAmount,
  isMockPaymentRecord,
  isSandboxStripePayment,
  isVerifiedLiveFinancialContribution,
} from "@/lib/payments";
import { classifyDistributionCategory } from "@/services/distributionService";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    await requireAdmin(request, request?.supabaseClient || null);
    const dbClient = request?.supabaseClient || (await createAdminClient(request?.cookies));

    const [
      profilesRes,
      subscriptionsRes,
      charitiesRes,
      paymentsRes,
      allocationsRes,
      distributionsRes,
      scoresRes,
      assessmentsRes,
      participationRes,
      entriesRes,
    ] = await Promise.all([
      dbClient.from("profiles").select("id, email, full_name, role, account_status, created_at"),
      dbClient.from("subscriptions").select("*"),
      dbClient.from("charities").select("id, name, category, status, featured, raised, created_at"),
      dbClient.from("payments").select("id, user_id, amount, refunded_amount, status, payment_type, is_mock, stripe_livemode, verified_source, stripe_invoice_id, created_at"),
      dbClient.from("user_charity_selections").select("id, user_id, charity_id, contribution_percentage"),
      dbClient.from("charity_distributions").select("id, payment_id, amount, distribution_status, is_simulated, settlement_mode"),
      dbClient.from("scores").select("id, user_id, score"),
      dbClient.from("campaign_viability_assessments").select("id, viability_score, risk_level, created_at"),
      dbClient.from("draw_participation").select("id, status"),
      dbClient.from("draw_entries").select("id"),
    ]);

    const profiles = profilesRes.data || [];
    const subscriptions = subscriptionsRes.data || [];
    const charities = charitiesRes.data || [];
    const payments = paymentsRes.data || [];
    const allocations = allocationsRes.data || [];
    const distributions = distributionsRes.data || [];
    const scores = scoresRes.data || [];
    const assessments = assessmentsRes.data || [];
    const drawParticipation = participationRes.data || [];
    const drawEntries = entriesRes.data || [];

    const activeSubs = subscriptions.filter((s) => s.status === "active" || s.status === "trialing");
    const mrrInr = activeSubs.reduce((sum, s) => {
      const key = (s.plan_type || s.plan_name || "").toLowerCase();
      return sum + (PLAN_MONTHLY_PRICES[key] || 0);
    }, 0);

    const verifiedCollectedInr = payments
      .filter((p) => isVerifiedLiveFinancialContribution(p))
      .reduce((sum, p) => sum + getNetPaymentAmount(p), 0);

    const sandboxCollectedInr = payments
      .filter((p) => !isMockPaymentRecord(p) && isSandboxStripePayment(p) && getNetPaymentAmount(p) > 0)
      .reduce((sum, p) => sum + getNetPaymentAmount(p), 0);

    const sandboxPaymentsCount = payments.filter((p) => !isMockPaymentRecord(p) && isSandboxStripePayment(p)).length;
    const mockPaymentsCount = payments.filter((p) => isMockPaymentRecord(p)).length;

    const paymentsById = new Map(payments.map((p) => [p.id, p]));
    const classifiedDistributions = distributions.map((d) => ({
      ...d,
      category: classifyDistributionCategory(d, d.payment_id ? paymentsById.get(d.payment_id) || null : null),
    }));

    const pendingRealSettlementInr = classifiedDistributions
      .filter((d) => d.category === "pending_real_settlement")
      .reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0);

    const pendingSandboxSettlementInr = classifiedDistributions
      .filter((d) => d.category === "pending_sandbox_settlement")
      .reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0);

    const completedDistributionsInr = classifiedDistributions
      .filter((d) => d.category === "completed_real_distribution")
      .reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0);

    const simulatedSandboxDistributionsInr = classifiedDistributions
      .filter((d) => d.category === "simulated_sandbox_distribution")
      .reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0);

    const pendingSettlementInr = pendingRealSettlementInr;

    const totalImpactPoints = scores.reduce((sum, s) => sum + (parseInt(s.score, 10) || 0), 0);

    return NextResponse.json({
      success: true,
      stats: {
        totalUsers: profiles.length,
        activeUsers: profiles.filter((p) => (p.account_status || "active") === "active").length,
        suspendedUsers: profiles.filter((p) => p.account_status === "suspended").length,
        activeSubscribers: activeSubs.length,
        totalSubscriptions: subscriptions.length,
        mrrInr,
        verifiedCollectedInr,
        sandboxCollectedInr,
        sandboxPaymentsCount,
        mockPaymentsCount,
        totalPayments: payments.length,
        succeededPayments: payments.filter((p) => p.status === "succeeded" || p.status === "partially_refunded").length,
        failedPayments: payments.filter((p) => p.status === "failed").length,
        pendingPayments: payments.filter((p) => p.status === "pending").length,
        refundedPayments: payments.filter((p) => p.status === "refunded").length,
        totalCharities: charities.length,
        activeCharities: charities.filter((c) => (c.status || "Active") === "Active").length,
        pendingCharities: charities.filter((c) => c.status === "Pending Vetting").length,
        totalAllocations: allocations.length,
        pendingSettlementInr,
        pendingRealSettlementInr,
        pendingSandboxSettlementInr,
        completedDistributionsInr,
        simulatedSandboxDistributionsInr,
        totalImpactPoints,
        scoreEventsCount: scores.length,
        drawParticipationCount: drawParticipation.length,
        drawEntriesCount: drawEntries.length,
        totalAssessments: assessments.length,
      },
      recentProfiles: profiles.slice(0, 5),
      recentCharities: charities.slice(0, 5),
      recentAssessments: assessments.slice(0, 5),
      subscriptions,
      charities,
    });
  } catch (err) {
    return handleAdminApiError(err, "Failed to load platform statistics.");
  }
}
