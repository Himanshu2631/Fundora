import { NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { createAdminClient } from "@/lib/supabase-admin";
import { processStripeWebhookEvent } from "@/services/webhookService";

export const dynamic = "force-dynamic";

export async function POST(req) {
  if (!stripe) {
    console.warn("[Stripe Webhook] Received webhook POST, but Stripe is in mock mode.");
    return NextResponse.json({ error: "Stripe is in mock mode" }, { status: 400 });
  }

  const sig = req.headers.get("stripe-signature");
  const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET || "").trim();

  if (!sig || !webhookSecret) {
    return NextResponse.json({ error: "Missing Stripe signature or webhook secret" }, { status: 400 });
  }

  let event;
  try {
    const bodyText = await req.text();
    event = stripe.webhooks.constructEvent(bodyText, sig, webhookSecret);
  } catch (err) {
    console.error("⚠️ Webhook signature verification failed:", err.message);
    return NextResponse.json({ error: `Webhook Error: ${err.message}` }, { status: 400 });
  }

  try {
    const supabase = await createAdminClient();
    const result = await processStripeWebhookEvent(event, { supabase, stripe });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    console.error("Error handling Stripe Webhook event:", error);
    return NextResponse.json({ error: "Webhook handler failed" }, { status: 500 });
  }
}
