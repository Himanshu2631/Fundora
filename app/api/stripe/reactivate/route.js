import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { createAdminClient } from "@/lib/supabase-admin";
import { stripe, isStripeMock, isStripeConfigured } from "@/lib/stripe";
import { sendSubscriptionReactivatedEmail } from "@/lib/email";
import { PLAN_LABELS } from "@/lib/plans";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const supabase = await createServer();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { data: subscription, error: subError } = await supabase
      .from("subscriptions")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (subError || !subscription) {
      return NextResponse.json({ error: "No subscription found" }, { status: 404 });
    }

    if (subscription.status !== "canceled" && subscription.status !== "cancelled") {
      return NextResponse.json({ error: "Subscription is not cancelled" }, { status: 400 });
    }

    const adminDb = await createAdminClient();
    const { data: profile } = await adminDb
      .from("profiles")
      .select("email, full_name")
      .eq("id", user.id)
      .maybeSingle();

    const notifyReactivate = () => {
      const targetEmail = profile?.email || user.email;
      if (targetEmail) {
        sendSubscriptionReactivatedEmail(targetEmail, {
          userName: profile?.full_name || targetEmail.split("@")[0],
          planName: PLAN_LABELS[subscription.plan_type] || "Giving Plan",
        }).catch((err) => console.error("Failed sending reactivation email:", err));
      }
    };

    if (isStripeMock || (!isStripeConfigured && (!subscription.stripe_subscription_id || subscription.stripe_subscription_id.startsWith("mock-")))) {
      if (!isStripeMock && !isStripeConfigured) {
        return NextResponse.json({ error: "Stripe billing is not configured on the server." }, { status: 503 });
      }
      const renewalDate = new Date();
      renewalDate.setMonth(renewalDate.getMonth() + 1);
      const nextRenewal =
        subscription.renewal_date && new Date(subscription.renewal_date) > new Date()
          ? subscription.renewal_date
          : renewalDate.toISOString();

      const { error: reactivateError } = await adminDb
        .from("subscriptions")
        .update({ status: "active", renewal_date: nextRenewal })
        .eq("id", subscription.id)
        .eq("user_id", user.id);

      if (reactivateError) throw reactivateError;
      notifyReactivate();
      return NextResponse.json({ success: true, message: "Subscription reactivated successfully." });
    }

    if (!isStripeConfigured) {
      return NextResponse.json({ error: "Stripe billing is not configured on the server." }, { status: 503 });
    }

    await stripe.subscriptions.update(subscription.stripe_subscription_id, {
      cancel_at_period_end: false,
    });

    const { error: dbError } = await adminDb
      .from("subscriptions")
      .update({ status: "active" })
      .eq("id", subscription.id)
      .eq("user_id", user.id);

    if (dbError) {
      console.error("Failed to update database status after Stripe reactivate:", dbError);
    }

    notifyReactivate();
    return NextResponse.json({ success: true, message: "Subscription reactivated successfully." });
  } catch (error) {
    console.error("Error in Stripe Reactivate Route:", error);
    return NextResponse.json({ error: error.message || "Internal Server Error" }, { status: 500 });
  }
}
