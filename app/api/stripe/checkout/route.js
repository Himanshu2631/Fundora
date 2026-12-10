import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { stripe, isStripeMock, isStripeConfigured } from "@/lib/stripe";
import { resolvePlanFromPriceId, resolveStripeCheckoutPriceId } from "@/lib/plans";

export async function POST(req) {
  try {
    const supabase = await createServer();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!isStripeConfigured && !isStripeMock) {
      return NextResponse.json(
        { error: "Stripe billing is not configured on the server." },
        { status: 503 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const mode = body.mode === "payment" ? "payment" : "subscription";
    const { priceId, amount, charityId, description } = body;

    const requestUrl = new URL(req.url);
    const origin = requestUrl.origin;

    if (mode === "payment") {
      const parsedAmount = Number(amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount < 50 || parsedAmount > 1000000) {
        return NextResponse.json(
          { error: "Donation amount must be between ₹50 and ₹10,00,000." },
          { status: 400 }
        );
      }

      if (isStripeMock && !isStripeConfigured) {
        const allowedMockAmounts = new Set([100, 500, 1000, 2500]);
        const normalizedMockAmt = allowedMockAmounts.has(Math.round(parsedAmount))
          ? Math.round(parsedAmount)
          : 500;
        const params = new URLSearchParams({
          mode: "payment",
          amount: String(normalizedMockAmt),
        });
        if (charityId) params.set("charity_id", String(charityId));
        if (description) params.set("description", String(description).slice(0, 120));
        return NextResponse.json({
          url: `/dashboard/subscription/mock-checkout?${params.toString()}`,
        });
      }

      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("stripe_customer_id, email, full_name")
        .eq("id", user.id)
        .single();

      if (profileError || !profile) {
        return NextResponse.json({ error: "User profile not found" }, { status: 404 });
      }

      let stripeCustomerId = profile.stripe_customer_id;
      if (!stripeCustomerId) {
        const customer = await stripe.customers.create({
          email: profile.email,
          name: profile.full_name || user.email,
          metadata: { supabase_user_id: user.id },
        });
        stripeCustomerId = customer.id;
        await supabase
          .from("profiles")
          .update({ stripe_customer_id: stripeCustomerId })
          .eq("id", user.id);
      }

      const session = await stripe.checkout.sessions.create({
        payment_method_types: ["card"],
        mode: "payment",
        customer: stripeCustomerId,
        line_items: [
          {
            price_data: {
              currency: "inr",
              product_data: {
                name: description ? String(description).slice(0, 120) : "One-Time Philanthropic Donation",
              },
              unit_amount: Math.round(parsedAmount * 100),
            },
            quantity: 1,
          },
        ],
        success_url: `${origin}/dashboard/subscription/success?session_id={CHECKOUT_SESSION_ID}&mode=payment`,
        cancel_url: `${origin}/dashboard/subscription/cancel`,
        metadata: {
          supabase_user_id: user.id,
          payment_type: "one_time_donation",
          charity_id: charityId ? String(charityId) : "",
          description: description ? String(description).slice(0, 120) : "One-Time Philanthropic Donation",
        },
      });

      return NextResponse.json({ url: session.url });
    }

    // Subscription checkout
    if (!priceId || typeof priceId !== "string") {
      return NextResponse.json({ error: "priceId is required" }, { status: 400 });
    }

    const resolvedPlan = resolvePlanFromPriceId(priceId);
    if (!resolvedPlan) {
      return NextResponse.json({ error: "Unsupported subscription priceId" }, { status: 400 });
    }

    if (isStripeMock && !isStripeConfigured) {
      return NextResponse.json({
        url: `/dashboard/subscription/mock-checkout?price_id=${encodeURIComponent(priceId)}`,
      });
    }

    const resolvedStripePrice = resolveStripeCheckoutPriceId(priceId);
    if (!resolvedStripePrice) {
      return NextResponse.json(
        { error: `Server-approved Stripe price is not configured for plan: ${resolvedPlan.name} (${resolvedPlan.billingCycle}).` },
        { status: 400 }
      );
    }
    const checkoutStripePriceId = resolvedStripePrice.stripePriceId;

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("stripe_customer_id, email, full_name")
      .eq("id", user.id)
      .single();

    if (profileError || !profile) {
      return NextResponse.json({ error: "User profile not found" }, { status: 404 });
    }

    let stripeCustomerId = profile.stripe_customer_id;
    if (!stripeCustomerId) {
      const customer = await stripe.customers.create({
        email: profile.email,
        name: profile.full_name || user.email,
        metadata: { supabase_user_id: user.id },
      });
      stripeCustomerId = customer.id;
      await supabase
        .from("profiles")
        .update({ stripe_customer_id: stripeCustomerId })
        .eq("id", user.id);
    }

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      line_items: [{ price: checkoutStripePriceId, quantity: 1 }],
      mode: "subscription",
      customer: stripeCustomerId,
      success_url: `${origin}/dashboard/subscription/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/dashboard/subscription/cancel`,
      metadata: {
        supabase_user_id: user.id,
        price_id: checkoutStripePriceId,
        plan_key: resolvedPlan.planKey,
      },
    });

    return NextResponse.json({ url: session.url });
  } catch (error) {
    console.error("Error in Stripe Checkout API Route:", error);
    return NextResponse.json({ error: error.message || "Internal Server Error" }, { status: 500 });
  }
}
