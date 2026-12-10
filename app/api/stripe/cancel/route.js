import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { createAdminClient } from "@/lib/supabase-admin";
import { stripe, isStripeMock, isStripeConfigured } from "@/lib/stripe";
import { sendSubscriptionCancelledEmail } from "@/lib/email";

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
      return NextResponse.json({ error: "No active subscription found" }, { status: 404 });
    }

    const adminDb = await createAdminClient();
    const { data: profile } = await adminDb
      .from("profiles")
      .select("email, full_name")
      .eq("id", user.id)
      .maybeSingle();

    const notifyCancel = () => {
      const targetEmail = profile?.email || user.email;
      if (targetEmail) {
        sendSubscriptionCancelledEmail(targetEmail, {
          userName: profile?.full_name || targetEmail.split("@")[0],
          renewalDate: subscription.renewal_date,
        }).catch((err) => console.error("Failed sending cancellation email:", err));
      }
    };

    if (isStripeMock || (!isStripeConfigured && (!subscription.stripe_subscription_id || subscription.stripe_subscription_id.startsWith("mock-")))) {
      if (!isStripeMock && !isStripeConfigured) {
        return NextResponse.json({ error: "Stripe billing is not configured on the server." }, { status: 503 });
      }
      const { error: cancelError } = await adminDb
        .from("subscriptions")
        .update({ status: "canceled" })
        .eq("id", subscription.id)
        .eq("user_id", user.id);

      if (cancelError) throw cancelError;
      notifyCancel();
      return NextResponse.json({ success: true, message: "Subscription canceled successfully." });
    }

    if (!isStripeConfigured) {
      return NextResponse.json({ error: "Stripe billing is not configured on the server." }, { status: 503 });
    }

    await stripe.subscriptions.update(subscription.stripe_subscription_id, {
      cancel_at_period_end: true,
    });

    const { error: dbError } = await adminDb
      .from("subscriptions")
      .update({ status: "canceled" })
      .eq("id", subscription.id)
      .eq("user_id", user.id);

    if (dbError) {
      console.error("Failed to update database status after Stripe cancel:", dbError);
    }

    notifyCancel();
    return NextResponse.json({ success: true, message: "Subscription set to cancel at period end." });
  } catch (error) {
    console.error("Error in Stripe Cancel Route:", error);
    return NextResponse.json({ error: error.message || "Internal Server Error" }, { status: 500 });
  }
}
