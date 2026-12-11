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
    const { priceId, amount, charityId, campaignId, description } = body;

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

      // If targeting a finite-goal campaign, validate campaign server-side (published, active, before deadline)
      let verifiedCampaign = null;
      let resolvedCharityId = charityId ? String(charityId) : "";
      let checkoutCurrency = "inr";
      let resolvedDescription = description ? String(description).slice(0, 120) : "One-Time Philanthropic Donation";

      if (campaignId && String(campaignId).trim()) {
        const cleanCampId = String(campaignId).trim();
        const { data: camp, error: campErr } = await supabase
          .from("campaigns")
          .select("id, charity_id, title, currency, publication_status, deadline_at, is_research_fixture")
          .eq("id", cleanCampId)
          .maybeSingle();

        if (campErr || !camp) {
          return NextResponse.json({ error: "Selected campaign does not exist." }, { status: 404 });
        }
        if (camp.is_research_fixture) {
          return NextResponse.json({ error: "Research benchmark fixtures cannot receive real or sandbox donations." }, { status: 400 });
        }
        if (camp.publication_status !== "published") {
          return NextResponse.json(
            { error: `Campaign is '${camp.publication_status}' and is not accepting donations.` },
            { status: 400 }
          );
        }
        if (camp.deadline_at && new Date() > new Date(camp.deadline_at)) {
          return NextResponse.json(
            { error: "Campaign funding deadline has passed and checkout is closed." },
            { status: 400 }
          );
        }

        verifiedCampaign = camp;
        resolvedCharityId = camp.charity_id;
        checkoutCurrency = String(camp.currency || "INR").toLowerCase();
        resolvedDescription = `Campaign Donation: ${String(camp.title).slice(0, 95)}`;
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
        if (resolvedCharityId) params.set("charity_id", resolvedCharityId);
        if (verifiedCampaign?.id) params.set("campaign_id", verifiedCampaign.id);
        if (resolvedDescription) params.set("description", resolvedDescription);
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
              currency: checkoutCurrency,
              product_data: {
                name: resolvedDescription,
              },
              unit_amount: Math.round(parsedAmount * 100),
            },
            quantity: 1,
          },
        ],
        success_url: verifiedCampaign
          ? `${origin}/dashboard/subscription/success?session_id={CHECKOUT_SESSION_ID}&mode=payment&campaign_id=${verifiedCampaign.id}`
          : `${origin}/dashboard/subscription/success?session_id={CHECKOUT_SESSION_ID}&mode=payment`,
        cancel_url: `${origin}/dashboard/subscription/cancel`,
        metadata: {
          supabase_user_id: user.id,
          payment_type: "one_time_donation",
          charity_id: resolvedCharityId,
          campaign_id: verifiedCampaign ? verifiedCampaign.id : "",
          description: resolvedDescription,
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
