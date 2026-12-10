import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { createAdminClient } from "@/lib/supabase-admin";
import { isStripeMock, isStripeConfigured, isProductionRuntime } from "@/lib/stripe";
import { resolvePlanFromPriceId, PLAN_LABELS } from "@/lib/plans";
import { syncStripeSubscriptionToDatabase } from "@/services/subscriptionService";
import {
  sendSubscriptionConfirmationEmail,
  sendPaymentSucceededEmail,
  sendPaymentFailedEmail,
  sendPaymentRefundedEmail,
  sendSubscriptionCancelledEmail,
  sendSubscriptionReactivatedEmail,
  sendSystemUpdateEmail,
} from "@/lib/email";

export const dynamic = "force-dynamic";

const ALLOWED_MOCK_DONATION_AMOUNTS = new Set([100, 500, 1000, 2500]);

export async function POST(req) {
  try {
    if (isProductionRuntime || !isStripeMock || isStripeConfigured) {
      return NextResponse.json(
        { error: "Mock billing endpoints are disabled in production or when Stripe is configured." },
        { status: 403 }
      );
    }

    const authClient = await createServer();
    const {
      data: { user },
      error: authError,
    } = await authClient.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Use admin/system client for DB persistence while strictly flagging records as mock_test
    const supabase = await createAdminClient();

    const body = await req.json().catch(() => ({}));
    const { priceId, action, status, amount: rawAmount, charityId, description } = body;
    const actionType = action || "checkout";

    const { data: currentSub } = await supabase
      .from("subscriptions")
      .select("*")
      .eq("user_id", user.id)
      .maybeSingle();

    const userName = user.user_metadata?.full_name || user.email?.split("@")[0] || "Member";

    if (actionType === "donate") {
      const parsedAmount = Number(rawAmount);
      if (!Number.isInteger(parsedAmount) || !ALLOWED_MOCK_DONATION_AMOUNTS.has(parsedAmount)) {
        return NextResponse.json(
          { error: "Mock donations only allow preset test amounts: ₹100, ₹500, ₹1,000, or ₹2,500." },
          { status: 400 }
        );
      }

      const invoiceRef = "mock-don-" + Math.random().toString(36).substring(2, 14);
      const { data: paymentRow, error: payErr } = await supabase
        .from("payments")
        .insert({
          user_id: user.id,
          amount: parsedAmount,
          status: "succeeded",
          payment_type: "one_time_donation",
          charity_id: charityId || null,
          currency: "inr",
          stripe_invoice_id: invoiceRef,
          stripe_payment_intent_id: "mock-pi-" + Math.random().toString(36).substring(2, 14),
          description: description || "Simulated Test Donation (Not Verified Real Payment)",
          invoice_pdf_url: `/dashboard/billing/invoice?payment_id=${invoiceRef}`,
          hosted_invoice_url: `/dashboard/billing/invoice?payment_id=${invoiceRef}`,
          is_mock: true,
          verified_source: "mock_test",
          created_at: new Date().toISOString(),
        })
        .select()
        .single();

      if (payErr) throw payErr;

      // NOTE: Mock transactions NEVER award real Impact Score points or enter charity settlement queues.
      sendPaymentSucceededEmail(user.email, {
        userName,
        amount: paymentRow.amount,
        paymentType: "one_time_donation",
        invoiceId: invoiceRef,
      }).catch(() => {});

      return NextResponse.json({
        success: true,
        action: "donate",
        isMock: true,
        payment: paymentRow,
      });
    }

    if (actionType === "checkout") {
      if (!priceId) {
        return NextResponse.json({ error: "priceId is required for checkout action" }, { status: 400 });
      }

      const resolved = resolvePlanFromPriceId(priceId);
      if (!resolved) {
        return NextResponse.json({ error: "Unsupported priceId" }, { status: 400 });
      }

      const renewalDate = new Date();
      if (resolved.billingCycle === "yearly") {
        renewalDate.setFullYear(renewalDate.getFullYear() + 1);
      } else {
        renewalDate.setMonth(renewalDate.getMonth() + 1);
      }

      const stripeSubId = "mock-sub-" + Math.random().toString(36).substring(2, 15);
      const stripeCustomerId =
        currentSub?.customer_id || "mock-cus-" + Math.random().toString(36).substring(2, 15);

      await supabase
        .from("profiles")
        .update({ stripe_customer_id: stripeCustomerId })
        .eq("id", user.id);

      await syncStripeSubscriptionToDatabase(
        user.id,
        stripeSubId,
        priceId,
        "active",
        renewalDate.toISOString(),
        supabase,
        "Visa",
        "4242",
        stripeCustomerId
      );

      const stripeInvoiceId = "mock-in-" + Math.random().toString(36).substring(2, 15);
      const { data: insertedPay } = await supabase
        .from("payments")
        .insert({
          user_id: user.id,
          amount: resolved.amount,
          status: "succeeded",
          payment_type: "subscription",
          currency: "inr",
          stripe_price_id: priceId,
          stripe_invoice_id: stripeInvoiceId,
          stripe_subscription_id: stripeSubId,
          description: `${resolved.name} (${resolved.billingCycle}) [Mock Test]`,
          invoice_pdf_url: `/dashboard/billing/invoice?payment_id=${stripeInvoiceId}`,
          hosted_invoice_url: `/dashboard/billing/invoice?payment_id=${stripeInvoiceId}`,
          is_mock: true,
          verified_source: "mock_test",
          created_at: new Date().toISOString(),
        })
        .select()
        .single();

      // NOTE: Mock transactions NEVER award real Impact Score points or enter charity settlement queues.
      sendSubscriptionConfirmationEmail(user.email, {
        userName,
        planName: resolved.name,
        amount: resolved.amount,
      }).catch(() => {});

      sendPaymentSucceededEmail(user.email, {
        userName,
        amount: resolved.amount,
        paymentType: "subscription",
        invoiceId: stripeInvoiceId,
      }).catch(() => {});

      return NextResponse.json({
        success: true,
        action: "checkout",
        isMock: true,
        payment: insertedPay,
      });
    }

    if (actionType === "update_status") {
      if (!status) {
        return NextResponse.json({ error: "status is required for update_status action" }, { status: 400 });
      }
      if (!currentSub) {
        return NextResponse.json({ error: "No subscription to update. Please checkout first." }, { status: 400 });
      }

      const validStatuses = [
        "active",
        "canceled",
        "past_due",
        "incomplete",
        "incomplete_expired",
        "trialing",
        "unpaid",
      ];
      if (!validStatuses.includes(status)) {
        return NextResponse.json({ error: `Invalid status: ${status}` }, { status: 400 });
      }

      await supabase.from("subscriptions").update({ status }).eq("user_id", user.id);
      return NextResponse.json({ success: true, action: "update_status", status });
    }

    if (actionType === "payment_succeeded") {
      if (!currentSub) {
        return NextResponse.json({ error: "No active subscription to pay. Please checkout first." }, { status: 400 });
      }

      const priceId = currentSub.stripe_price_id || "price_scout_monthly";
      const resolved = resolvePlanFromPriceId(priceId) || { amount: 499, billingCycle: "monthly", name: "Eco Scout" };

      const currentRenewal = new Date(currentSub.renewal_date);
      const newRenewal = new Date(currentRenewal > new Date() ? currentRenewal : new Date());
      if (resolved.billingCycle === "yearly") {
        newRenewal.setFullYear(newRenewal.getFullYear() + 1);
      } else {
        newRenewal.setMonth(newRenewal.getMonth() + 1);
      }

      const stripeInvoiceId = "mock-in-" + Math.random().toString(36).substring(2, 15);
      await supabase.from("payments").insert({
        user_id: user.id,
        amount: resolved.amount,
        status: "succeeded",
        payment_type: "subscription",
        currency: "inr",
        stripe_price_id: priceId,
        stripe_invoice_id: stripeInvoiceId,
        stripe_subscription_id: currentSub.stripe_subscription_id,
        description: `${resolved.name} Renewal (${resolved.billingCycle}) [Mock Test]`,
        invoice_pdf_url: `/dashboard/billing/invoice?payment_id=${stripeInvoiceId}`,
        hosted_invoice_url: `/dashboard/billing/invoice?payment_id=${stripeInvoiceId}`,
        is_mock: true,
        verified_source: "mock_test",
        created_at: new Date().toISOString(),
      });

      await supabase
        .from("subscriptions")
        .update({ status: "active", renewal_date: newRenewal.toISOString() })
        .eq("user_id", user.id);

      sendPaymentSucceededEmail(user.email, {
        userName,
        amount: resolved.amount,
        paymentType: "subscription",
        invoiceId: stripeInvoiceId,
      }).catch(() => {});

      return NextResponse.json({ success: true, action: "payment_succeeded", isMock: true });
    }

    if (actionType === "payment_failed") {
      if (!currentSub) {
        return NextResponse.json({ error: "No active subscription to log failure. Please checkout first." }, { status: 400 });
      }

      const priceId = currentSub.stripe_price_id || "price_scout_monthly";
      const resolved = resolvePlanFromPriceId(priceId) || { amount: 499, billingCycle: "monthly", name: "Eco Scout" };
      const stripeInvoiceId = "mock-in-" + Math.random().toString(36).substring(2, 15);

      await supabase.from("payments").insert({
        user_id: user.id,
        amount: resolved.amount,
        status: "failed",
        payment_type: "subscription",
        currency: "inr",
        stripe_price_id: priceId,
        stripe_invoice_id: stripeInvoiceId,
        stripe_subscription_id: currentSub.stripe_subscription_id,
        description: `${resolved.name} Failed Charge [Mock Test]`,
        invoice_pdf_url: `/dashboard/billing/invoice?payment_id=${stripeInvoiceId}`,
        hosted_invoice_url: `/dashboard/billing/invoice?payment_id=${stripeInvoiceId}`,
        is_mock: true,
        verified_source: "mock_test",
        created_at: new Date().toISOString(),
      });

      await supabase.from("subscriptions").update({ status: "past_due" }).eq("user_id", user.id);

      sendPaymentFailedEmail(user.email, {
        userName,
        amount: resolved.amount,
        invoiceId: stripeInvoiceId,
      }).catch(() => {});

      return NextResponse.json({ success: true, action: "payment_failed", isMock: true });
    }

    if (actionType === "payment_pending") {
      const priceId = currentSub?.stripe_price_id || "price_scout_monthly";
      const resolved = resolvePlanFromPriceId(priceId) || { amount: 499, billingCycle: "monthly", name: "Eco Scout" };
      const stripeInvoiceId = "mock-in-" + Math.random().toString(36).substring(2, 15);

      const { data: pendingPay } = await supabase
        .from("payments")
        .insert({
          user_id: user.id,
          amount: resolved.amount,
          status: "pending",
          payment_type: "subscription",
          currency: "inr",
          stripe_price_id: priceId,
          stripe_invoice_id: stripeInvoiceId,
          description: `${resolved.name} Pending Settlement [Mock Test]`,
          is_mock: true,
          verified_source: "mock_test",
          created_at: new Date().toISOString(),
        })
        .select()
        .single();

      return NextResponse.json({ success: true, action: "payment_pending", isMock: true, payment: pendingPay });
    }

    if (actionType === "payment_refunded") {
      const { data: latestPaid } = await supabase
        .from("payments")
        .select("*")
        .eq("user_id", user.id)
        .eq("status", "succeeded")
        .eq("is_mock", true)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!latestPaid) {
        return NextResponse.json({ error: "No mock payment found to refund." }, { status: 400 });
      }

      await supabase
        .from("payments")
        .update({
          status: "refunded",
          refunded_amount: latestPaid.amount,
          refunded_at: new Date().toISOString(),
        })
        .eq("id", latestPaid.id);

      sendPaymentRefundedEmail(user.email, {
        userName,
        amount: latestPaid.amount,
        paymentId: latestPaid.stripe_invoice_id || latestPaid.id,
      }).catch(() => {});

      return NextResponse.json({ success: true, action: "payment_refunded", isMock: true, paymentId: latestPaid.id });
    }

    if (actionType === "delete") {
      if (!currentSub) {
        return NextResponse.json({ error: "No active subscription to delete." }, { status: 400 });
      }

      const endedAt = new Date(Date.now() - 5000).toISOString();
      await supabase
        .from("subscriptions")
        .update({ status: "canceled", renewal_date: endedAt })
        .eq("user_id", user.id);

      sendSubscriptionCancelledEmail(user.email, {
        userName,
        renewalDate: endedAt,
      }).catch(() => {});

      return NextResponse.json({ success: true, action: "delete" });
    }

    if (actionType === "reactivate") {
      if (!currentSub) {
        return NextResponse.json({ error: "No active subscription to reactivate." }, { status: 400 });
      }

      await supabase.from("subscriptions").update({ status: "active" }).eq("user_id", user.id);

      sendSubscriptionReactivatedEmail(user.email, {
        userName,
        planName: PLAN_LABELS[currentSub.plan_type] || "Giving Plan",
      }).catch(() => {});

      return NextResponse.json({ success: true, action: "reactivate" });
    }

    if (actionType === "upgrade_preview") {
      sendSystemUpdateEmail(user.email, {
        userName,
        updateTitle: "Membership Updated",
        updateDetails: "Your membership settings were updated.",
      }).catch(() => {});
      return NextResponse.json({ success: true, action: "upgrade_preview" });
    }

    return NextResponse.json({ error: "Unhandled action type" }, { status: 400 });
  } catch (error) {
    console.error("Error in mock-complete route:", error);
    return NextResponse.json({ error: error.message || "Internal Server Error" }, { status: 500 });
  }
}
