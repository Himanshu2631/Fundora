import { syncStripeSubscriptionToDatabase } from "@/services/subscriptionService";
import { resolvePlanFromPriceId } from "@/lib/plans";
import { getRuntimeSecurityPolicy } from "@/lib/runtimeMode";
import {
  awardPaymentImpactPoints,
  qualifyAndRewardReferralForPayment,
  reconcilePaymentRefundImpact,
} from "./impactEngineService.js";
import {
  sendSubscriptionConfirmationEmail,
  sendPaymentSucceededEmail,
  sendPaymentFailedEmail,
  sendPaymentRefundedEmail,
  sendSubscriptionCancelledEmail,
  sendSystemUpdateEmail,
} from "@/lib/email";

function toIsoFromStripeEpoch(epochSeconds, fallback = new Date().toISOString()) {
  const num = Number(epochSeconds);
  if (Number.isFinite(num) && num > 0) {
    return new Date(num * 1000).toISOString();
  }
  return fallback;
}

/**
 * Atomically claims an incoming Stripe webhook event for idempotent processing.
 * Relies on the UNIQUE constraint on stripe_webhook_events.stripe_event_id
 * to prevent concurrent duplicate execution.
 */
export async function claimWebhookEvent(event, supabase) {
  if (!event?.id) {
    return { duplicate: false };
  }

  const { error: insertErr } = await supabase.from("stripe_webhook_events").insert({
    stripe_event_id: event.id,
    event_type: event.type || "unknown",
    status: "processing",
    payload_summary: {
      object_id: event.data?.object?.id || null,
      livemode: Boolean(event.livemode),
    },
  });

  if (insertErr) {
    if (insertErr.code === "23505" || String(insertErr.message || "").includes("duplicate key")) {
      // Allow retry only if a prior attempt explicitly failed
      const { data: existing } = await supabase
        .from("stripe_webhook_events")
        .select("id, status")
        .eq("stripe_event_id", event.id)
        .maybeSingle();

      if (existing && existing.status === "failed") {
        await supabase
          .from("stripe_webhook_events")
          .update({ status: "processing" })
          .eq("id", existing.id);
        return { duplicate: false };
      }
      return { duplicate: true };
    }
    if (insertErr.code === "PGRST205" || insertErr.code === "42P01") {
      return { duplicate: false, tableMissing: true };
    }
    throw insertErr;
  }

  return { duplicate: false };
}

async function finalizeWebhookEvent(event, status, supabase) {
  if (!event?.id) return;
  try {
    await supabase
      .from("stripe_webhook_events")
      .update({ status })
      .eq("stripe_event_id", event.id);
  } catch {
    // Graceful no-op if idempotency table is not present
  }
}

/**
 * Creates pending_settlement distribution tracking records for a verified non-mock payment.
 * Prevents duplicate rows per (payment_id, charity_id) and never auto-marks distributions as completed.
 */
export async function createPendingDistributionsForPayment(
  { userId, paymentId, amount, charityId = null, campaignId = null, currency = "inr", stripeLivemode = undefined },
  supabase
) {
  if (!userId || !paymentId || !amount || Number(amount) <= 0) return [];

  try {
    const policy = getRuntimeSecurityPolicy();
    if (policy.mode === "real_production") {
      let effectiveLivemode = stripeLivemode;
      if (effectiveLivemode === undefined) {
        const { data: payRow } = await supabase
          .from("payments")
          .select("stripe_livemode")
          .eq("id", paymentId)
          .maybeSingle();
        effectiveLivemode = payRow ? payRow.stripe_livemode : null;
      }
      if (effectiveLivemode !== true) {
        console.warn(`[Distribution Tracking] Skipped non-live payment ${paymentId} in live production.`);
        return [];
      }
    }
    // Prevent duplicate distribution generation for the same payment
    const { data: existingDists } = await supabase
      .from("charity_distributions")
      .select("id")
      .eq("payment_id", paymentId)
      .limit(1);

    if (existingDists && existingDists.length > 0) {
      return [];
    }

    if (charityId) {
      const distRecord = {
        user_id: userId,
        charity_id: charityId,
        payment_id: paymentId,
        allocated_percentage: 100,
        amount: Math.round(Number(amount) * 100) / 100,
        currency: String(currency || "inr").toLowerCase(),
        distribution_status: "pending_settlement",
        settlement_mode: "manual_admin_record",
        notes: campaignId
          ? `Verified campaign-specific donation (${campaignId}) awaiting charity settlement.`
          : "Verified one-time donation awaiting charity settlement.",
      };
      if (campaignId) distRecord.campaign_id = campaignId;

      let { data, error } = await supabase
        .from("charity_distributions")
        .insert(distRecord)
        .select();

      if (error && error.message?.includes("campaign_id")) {
        delete distRecord.campaign_id;
        const retry = await supabase.from("charity_distributions").insert(distRecord).select();
        data = retry.data;
        error = retry.error;
      }

      if (error && error.code !== "PGRST205" && error.code !== "42P01") {
        console.warn("[Distribution Tracking] Insert error:", error.message);
      }
      return data || [];
    }

    const { data: selections, error: selErr } = await supabase
      .from("user_charity_selections")
      .select("charity_id, contribution_percentage")
      .eq("user_id", userId);

    if (selErr || !selections || selections.length === 0) {
      return [];
    }

    // Clamp total allocated percentage to 100% as a defensive cap
    let remainingPct = 100;
    const rows = [];
    for (const sel of selections) {
      const pct = Math.min(remainingPct, Math.max(0, Number(sel.contribution_percentage) || 0));
      if (pct <= 0) continue;
      remainingPct -= pct;
      rows.push({
        user_id: userId,
        charity_id: sel.charity_id,
        payment_id: paymentId,
        allocated_percentage: pct,
        amount: Math.round(((Number(amount) * pct) / 100) * 100) / 100,
        currency: String(currency || "inr").toLowerCase(),
        distribution_status: "pending_settlement",
        settlement_mode: "manual_admin_record",
        notes: "Calculated from saved allocation preference after verified payment.",
      });
    }

    if (rows.length === 0) return [];

    const { data, error } = await supabase
      .from("charity_distributions")
      .insert(rows)
      .select();

    if (error && error.code !== "PGRST205" && error.code !== "42P01") {
      console.warn("[Distribution Tracking] Batch insert error:", error.message);
    }
    return data || [];
  } catch (err) {
    console.warn("[Distribution Tracking] Exception:", err.message);
    return [];
  }
}

async function resolveUserId(supabase, metadataUserId, stripeCustomerId) {
  if (metadataUserId) return metadataUserId;
  if (!stripeCustomerId) return null;

  const { data: profile } = await supabase
    .from("profiles")
    .select("id")
    .eq("stripe_customer_id", stripeCustomerId)
    .maybeSingle();

  return profile?.id || null;
}

async function getUserProfile(supabase, userId) {
  if (!userId) return null;
  const { data } = await supabase
    .from("profiles")
    .select("id, email, full_name, stripe_customer_id")
    .eq("id", userId)
    .maybeSingle();
  return data || null;
}

async function extractCardDetails(stripe, defaultPaymentMethodId) {
  let cardBrand = null;
  let cardLast4 = null;
  if (!defaultPaymentMethodId || !stripe?.paymentMethods?.retrieve) {
    return { cardBrand, cardLast4 };
  }
  try {
    const pmId =
      typeof defaultPaymentMethodId === "string"
        ? defaultPaymentMethodId
        : defaultPaymentMethodId.id;
    const pm = await stripe.paymentMethods.retrieve(pmId);
    if (pm?.card) {
      cardBrand = pm.card.brand;
      cardLast4 = pm.card.last4;
    }
  } catch (e) {
    console.error("[Stripe Webhook] Error retrieving payment method:", e.message);
  }
  return { cardBrand, cardLast4 };
}

function extractInvoiceSubscriptionId(invoice) {
  if (!invoice) return null;
  return (
    invoice.subscription ||
    invoice.parent?.subscription_details?.subscription ||
    invoice.lines?.data?.[0]?.parent?.subscription_item_details?.subscription ||
    null
  );
}

function extractInvoicePriceId(invoice) {
  const line = invoice?.lines?.data?.[0];
  if (!line) return null;
  return (
    line.price?.id ||
    line.pricing?.price_details?.price ||
    line.plan?.id ||
    null
  );
}

function extractInvoiceMetadataUserId(invoice) {
  return (
    invoice?.parent?.subscription_details?.metadata?.supabase_user_id ||
    invoice?.subscription_details?.metadata?.supabase_user_id ||
    invoice?.metadata?.supabase_user_id ||
    null
  );
}

function extractSubscriptionPeriodEnd(sub) {
  return (
    sub?.current_period_end ||
    sub?.items?.data?.[0]?.current_period_end ||
    Math.floor(Date.now() / 1000) + 2592000
  );
}

/**
 * Processes a verified Stripe webhook event against Supabase.
 * Supports atomic idempotency, out-of-order events, and full/partial refunds.
 */
export async function processStripeWebhookEvent(event, { supabase, stripe, emailHandlers = {} }) {
  const sendSubConfirm = emailHandlers.sendSubscriptionConfirmationEmail || sendSubscriptionConfirmationEmail;
  const sendPaySucceeded = emailHandlers.sendPaymentSucceededEmail || sendPaymentSucceededEmail;
  const sendPayFailed = emailHandlers.sendPaymentFailedEmail || sendPaymentFailedEmail;
  const sendPayRefunded = emailHandlers.sendPaymentRefundedEmail || sendPaymentRefundedEmail;
  const sendSubCancelled = emailHandlers.sendSubscriptionCancelledEmail || sendSubscriptionCancelledEmail;
  const sendSysUpdate = emailHandlers.sendSystemUpdateEmail || sendSystemUpdateEmail;

  const policy = getRuntimeSecurityPolicy();
  if (event?.livemode === true && !policy.allowLiveWebhooks) {
    return {
      received: true,
      ignored: true,
      reason: `Live Stripe webhook rejected in ${policy.mode} mode.`,
      eventType: event.type,
    };
  }
  if (event?.livemode === false && !policy.allowSandboxWebhooks) {
    return {
      received: true,
      ignored: true,
      reason: `Sandbox Stripe webhook rejected in ${policy.mode} mode.`,
      eventType: event.type,
    };
  }

  const claim = await claimWebhookEvent(event, supabase);
  if (claim.duplicate) {
    return { received: true, duplicate: true, eventType: event.type };
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object;
        const stripeCustomerId = session.customer || null;
        const userId = await resolveUserId(
          supabase,
          session.metadata?.supabase_user_id,
          stripeCustomerId
        );

        if (!userId) {
          console.error(`[Stripe Webhook] User not found for checkout session ${session.id}`);
          break;
        }

        const profile = await getUserProfile(supabase, userId);
        const userEmail = profile?.email || session.customer_details?.email || null;
        const userName = profile?.full_name || (userEmail ? userEmail.split("@")[0] : "Member");

        if (stripeCustomerId) {
          await supabase
            .from("profiles")
            .update({ stripe_customer_id: stripeCustomerId })
            .eq("id", userId);
        }

        if (session.mode === "payment") {
          const paymentIntentId =
            typeof session.payment_intent === "string"
              ? session.payment_intent
              : session.payment_intent?.id || null;
          const amount = Number(session.amount_total || 0) / 100;
          const paymentStatus = session.payment_status === "paid" ? "succeeded" : "pending";
          let charityId = session.metadata?.charity_id || null;
          let campaignId = session.metadata?.campaign_id ? String(session.metadata.campaign_id).trim() : null;
          let settledAfterDeadline = false;
          const eventOccurredAt = toIsoFromStripeEpoch(session.created || event.created);
          const currency = String(session.currency || "inr").toLowerCase();
          const invoiceRef = `donation_${session.id}`;

          // Verify campaign association against trusted database records when campaign_id is in Stripe metadata
          if (campaignId) {
            try {
              const { data: campRow } = await supabase
                .from("campaigns")
                .select("id, charity_id, deadline_at, closed_at, publication_status")
                .eq("id", campaignId)
                .maybeSingle();
              if (campRow) {
                charityId = campRow.charity_id || charityId;
                const occMs = new Date(eventOccurredAt).getTime();
                const deadMs = campRow.deadline_at ? new Date(campRow.deadline_at).getTime() : NaN;
                const closedMs = campRow.closed_at ? new Date(campRow.closed_at).getTime() : NaN;
                if (
                  (Number.isFinite(deadMs) && occMs > deadMs) ||
                  (Number.isFinite(closedMs) && occMs > closedMs) ||
                  campRow.publication_status === "closed"
                ) {
                  settledAfterDeadline = true;
                }
              } else {
                campaignId = null;
              }
            } catch {
              // Ignore if table unavailable in minimal test mock
            }
          }

          const { data: existingPay } = await supabase
            .from("payments")
            .select("*")
            .eq("stripe_invoice_id", invoiceRef)
            .maybeSingle();

          let insertedOrUpdated = existingPay;
          if (!existingPay) {
            const insertPaymentObj = {
              user_id: userId,
              amount,
              status: paymentStatus,
              payment_type: "one_time_donation",
              charity_id: charityId || null,
              campaign_id: campaignId || null,
              currency,
              stripe_invoice_id: invoiceRef,
              stripe_payment_intent_id: paymentIntentId,
              stripe_checkout_session_id: session.id,
              description: session.metadata?.description || "One-Time Philanthropic Donation",
              hosted_invoice_url: `/dashboard/billing/invoice?payment_id=${invoiceRef}`,
              invoice_pdf_url: `/dashboard/billing/invoice?payment_id=${invoiceRef}`,
              is_mock: false,
              stripe_livemode: Boolean(event.livemode),
              verified_source: "stripe_webhook",
              event_occurred_at: eventOccurredAt,
              settled_after_deadline: settledAfterDeadline,
              created_at: new Date().toISOString(),
            };
            let { data: insertedPayment, error: insPayErr } = await supabase
              .from("payments")
              .insert(insertPaymentObj)
              .select()
              .single();
            if (
              insPayErr &&
              (insPayErr.message?.includes("campaign_id") ||
                insPayErr.message?.includes("event_occurred_at") ||
                insPayErr.message?.includes("settled_after_deadline"))
            ) {
              delete insertPaymentObj.campaign_id;
              delete insertPaymentObj.event_occurred_at;
              delete insertPaymentObj.settled_after_deadline;
              const retryIns = await supabase.from("payments").insert(insertPaymentObj).select().single();
              insertedPayment = retryIns.data;
            }
            insertedOrUpdated = insertedPayment;
          } else if (existingPay.status === "pending" && paymentStatus === "succeeded") {
            const { data: updatedPayment } = await supabase
              .from("payments")
              .update({
                status: "succeeded",
                stripe_payment_intent_id: paymentIntentId,
                stripe_livemode: Boolean(event.livemode),
              })
              .eq("id", existingPay.id)
              .select()
              .single();
            insertedOrUpdated = updatedPayment;
          }

          if (insertedOrUpdated && paymentStatus === "succeeded") {
            await createPendingDistributionsForPayment(
              {
                userId,
                paymentId: insertedOrUpdated.id,
                amount,
                charityId: charityId || null,
                campaignId: insertedOrUpdated.campaign_id || campaignId || null,
                currency,
              },
              supabase
            );
            await awardPaymentImpactPoints(insertedOrUpdated, { supabase });
            await qualifyAndRewardReferralForPayment(insertedOrUpdated, { supabase });
          }

          if (userEmail && paymentStatus === "succeeded") {
            sendPaySucceeded(userEmail, {
              userName,
              amount,
              paymentType: "one_time_donation",
              invoiceId: invoiceRef,
            }).catch((err) => console.error("Error sending donation email:", err));
          }
          break;
        }

        const stripeSubscriptionId = session.subscription;
        if (!stripeSubscriptionId) break;

        const sub = await stripe.subscriptions.retrieve(stripeSubscriptionId);
        const priceId = sub.items?.data?.[0]?.price?.id || session.metadata?.price_id || "price_scout_monthly";
        let status = sub.status;
        if (sub.cancel_at_period_end) {
          status = "canceled";
        }
        const renewalDate = new Date(extractSubscriptionPeriodEnd(sub) * 1000).toISOString();
        const { cardBrand, cardLast4 } = await extractCardDetails(stripe, sub.default_payment_method);

        await syncStripeSubscriptionToDatabase(
          userId,
          stripeSubscriptionId,
          priceId,
          status,
          renewalDate,
          supabase,
          cardBrand,
          cardLast4,
          stripeCustomerId
        );

        const resolvedPlan = resolvePlanFromPriceId(priceId);
        if (userEmail) {
          sendSubConfirm(userEmail, {
            userName,
            planName: resolvedPlan?.name || "Giving Plan",
            amount: resolvedPlan?.amount,
          }).catch((err) => console.error("Error sending subscription confirmation email:", err));
        }
        break;
      }

      case "checkout.session.async_payment_succeeded": {
        const session = event.data.object;
        const invoiceRef = `donation_${session.id}`;
        const { data: existing } = await supabase
          .from("payments")
          .select("*")
          .eq("stripe_checkout_session_id", session.id)
          .maybeSingle();

        if (!existing || existing.status === "refunded") {
          break;
        }
        if (existing.status === "succeeded") {
          await createPendingDistributionsForPayment(
            {
              userId: existing.user_id,
              paymentId: existing.id,
              amount: existing.amount,
              charityId: existing.charity_id,
              currency: existing.currency || "inr",
            },
            supabase
          );
          await awardPaymentImpactPoints(existing, { supabase });
          await qualifyAndRewardReferralForPayment(existing, { supabase });
          break;
        }

        const { data: payment } = await supabase
          .from("payments")
          .update({ status: "succeeded" })
          .eq("id", existing.id)
          .select()
          .maybeSingle();

        if (payment) {
          await createPendingDistributionsForPayment(
            {
              userId: payment.user_id,
              paymentId: payment.id,
              amount: payment.amount,
              charityId: payment.charity_id,
              currency: payment.currency || "inr",
            },
            supabase
          );
          await awardPaymentImpactPoints(payment, { supabase });
          await qualifyAndRewardReferralForPayment(payment, { supabase });
          const profile = await getUserProfile(supabase, payment.user_id);
          if (profile?.email) {
            sendPaySucceeded(profile.email, {
              userName: profile.full_name || profile.email.split("@")[0],
              amount: payment.amount,
              paymentType: payment.payment_type || "one_time_donation",
              invoiceId: payment.stripe_invoice_id || invoiceRef,
            }).catch(() => { });
          }
        }
        break;
      }

      case "checkout.session.async_payment_failed": {
        const session = event.data.object;
        const { data: existing } = await supabase
          .from("payments")
          .select("*")
          .eq("stripe_checkout_session_id", session.id)
          .maybeSingle();

        if (!existing || existing.status === "succeeded" || existing.status === "refunded" || existing.status === "partially_refunded") {
          break;
        }

        const { data: payment } = await supabase
          .from("payments")
          .update({ status: "failed" })
          .eq("id", existing.id)
          .select()
          .maybeSingle();

        if (payment) {
          const profile = await getUserProfile(supabase, payment.user_id);
          if (profile?.email) {
            sendPayFailed(profile.email, {
              userName: profile.full_name || profile.email.split("@")[0],
              amount: payment.amount,
              invoiceId: payment.stripe_invoice_id,
            }).catch(() => { });
          }
        }
        break;
      }

      case "customer.subscription.created":
      case "customer.subscription.updated": {
        const sub = event.data.object;
        const stripeCustomerId = sub.customer;
        const stripeSubscriptionId = sub.id;
        const priceId = sub.items?.data?.[0]?.price?.id || "price_scout_monthly";
        let status = sub.status;
        if (sub.cancel_at_period_end) {
          status = "canceled";
        }
        const renewalDate = new Date(extractSubscriptionPeriodEnd(sub) * 1000).toISOString();

        const userId = await resolveUserId(supabase, sub.metadata?.supabase_user_id, stripeCustomerId);
        if (!userId) break;

        const { cardBrand, cardLast4 } = await extractCardDetails(stripe, sub.default_payment_method);
        const profile = await getUserProfile(supabase, userId);
        const userEmail = profile?.email;
        const userName = profile?.full_name || (userEmail ? userEmail.split("@")[0] : "Member");

        if (stripeCustomerId) {
          await supabase
            .from("profiles")
            .update({ stripe_customer_id: stripeCustomerId })
            .eq("id", userId);
        }

        const { data: oldSub } = await supabase
          .from("subscriptions")
          .select("*")
          .eq("user_id", userId)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        await syncStripeSubscriptionToDatabase(
          userId,
          stripeSubscriptionId,
          priceId,
          status,
          renewalDate,
          supabase,
          cardBrand,
          cardLast4,
          stripeCustomerId
        );

        if (
          userEmail &&
          oldSub &&
          (oldSub.status === "active" || oldSub.status === "trialing") &&
          oldSub.stripe_price_id &&
          oldSub.stripe_price_id !== priceId
        ) {
          const planLevels = { scout: 1, advocate: 2, builder: 3 };
          const oldPlan = resolvePlanFromPriceId(oldSub.stripe_price_id);
          const newPlan = resolvePlanFromPriceId(priceId);
          const isUpgrade = (planLevels[newPlan?.planKey] || 1) > (planLevels[oldPlan?.planKey] || 1);

          sendSysUpdate(userEmail, {
            userName,
            updateTitle: isUpgrade ? "Membership Upgraded!" : "Membership Updated",
            updateDetails: `Your membership tier changed to ${newPlan?.name || "Giving Plan"}.`,
          }).catch(() => { });
        }
        break;
      }

      case "customer.subscription.deleted": {
        const sub = event.data.object;
        const { data: dbSub } = await supabase
          .from("subscriptions")
          .select("user_id")
          .eq("stripe_subscription_id", sub.id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (dbSub) {
          const endedAt = sub.ended_at
            ? new Date(sub.ended_at * 1000).toISOString()
            : new Date().toISOString();
          await supabase
            .from("subscriptions")
            .update({ status: "canceled", renewal_date: endedAt })
            .eq("user_id", dbSub.user_id);

          const profile = await getUserProfile(supabase, dbSub.user_id);
          if (profile?.email) {
            sendSubCancelled(profile.email, {
              userName: profile.full_name || profile.email.split("@")[0],
              renewalDate: endedAt,
            }).catch(() => { });
          }
        }
        break;
      }

      case "invoice.finalized":
      case "invoice.payment_action_required": {
        const invoice = event.data.object;
        const stripeInvoiceId = invoice.id;
        const userId = await resolveUserId(
          supabase,
          extractInvoiceMetadataUserId(invoice),
          invoice.customer
        );
        if (!userId || !stripeInvoiceId || invoice.status === "paid") break;

        const { data: existingPayment } = await supabase
          .from("payments")
          .select("id, status")
          .eq("stripe_invoice_id", stripeInvoiceId)
          .maybeSingle();

        // Out-of-order safety: never downgrade an already-succeeded/refunded payment back to pending
        if (!existingPayment) {
          const amount = Number(invoice.amount_due || 0) / 100;
          await supabase.from("payments").insert({
            user_id: userId,
            amount,
            status: "pending",
            payment_type: "subscription",
            currency: String(invoice.currency || "inr").toLowerCase(),
            stripe_invoice_id: stripeInvoiceId,
            stripe_subscription_id: extractInvoiceSubscriptionId(invoice),
            stripe_price_id: extractInvoicePriceId(invoice),
            invoice_pdf_url: invoice.invoice_pdf || null,
            hosted_invoice_url: invoice.hosted_invoice_url || null,
            description: "Pending Subscription Invoice",
            is_mock: false,
            stripe_livemode: Boolean(event.livemode),
            verified_source: "stripe_webhook",
            created_at: new Date().toISOString(),
          });
        }
        break;
      }

      case "invoice.paid":
      case "invoice.payment_succeeded": {
        const invoice = event.data.object;
        const stripeCustomerId = invoice.customer;
        const stripeSubscriptionId = extractInvoiceSubscriptionId(invoice);
        const stripeInvoiceId = invoice.id;
        const paymentIntentId =
          typeof invoice.payment_intent === "string"
            ? invoice.payment_intent
            : invoice.payment_intent?.id || null;

        const userId = await resolveUserId(
          supabase,
          extractInvoiceMetadataUserId(invoice),
          stripeCustomerId
        );
        if (!userId) break;

        const amount = Number(invoice.amount_paid || 0) / 100;
        const priceId = extractInvoicePriceId(invoice);
        const currency = String(invoice.currency || "inr").toLowerCase();
        let paymentRecord = null;

        if (stripeInvoiceId) {
          const { data: existingPayment } = await supabase
            .from("payments")
            .select("*")
            .eq("stripe_invoice_id", stripeInvoiceId)
            .maybeSingle();

          if (
            existingPayment &&
            (existingPayment.status === "succeeded" ||
              existingPayment.status === "partially_refunded" ||
              existingPayment.status === "refunded")
          ) {
            // Re-run idempotent downstream hooks on webhook retry so failed scoring cannot leave payment and ledger out of sync
            if (existingPayment.status === "succeeded") {
              await createPendingDistributionsForPayment(
                {
                  userId,
                  paymentId: existingPayment.id,
                  amount: existingPayment.amount,
                  currency: existingPayment.currency || currency,
                },
                supabase
              );
              await awardPaymentImpactPoints(existingPayment, { supabase });
              await qualifyAndRewardReferralForPayment(existingPayment, { supabase });
            }
            break;
          }
          if (existingPayment) {
            const { data: updated } = await supabase
              .from("payments")
              .update({
                amount,
                status: "succeeded",
                stripe_payment_intent_id: paymentIntentId || existingPayment.stripe_payment_intent_id || null,
                stripe_subscription_id: stripeSubscriptionId || existingPayment.stripe_subscription_id || null,
                stripe_price_id: priceId || existingPayment.stripe_price_id || null,
                invoice_pdf_url: invoice.invoice_pdf || null,
                hosted_invoice_url: invoice.hosted_invoice_url || null,
                is_mock: false,
                stripe_livemode: Boolean(event.livemode),
                verified_source: "stripe_webhook",
              })
              .eq("id", existingPayment.id)
              .select()
              .single();
            paymentRecord = updated;
          }
        }

        if (!paymentRecord) {
          const linePeriod = invoice.lines?.data?.[0]?.period;
          const eventOccurredAt = toIsoFromStripeEpoch(
            invoice.status_transitions?.paid_at || invoice.created || event.created
          );
          const billingPeriodStart = toIsoFromStripeEpoch(linePeriod?.start || invoice.period_start, null);
          const billingPeriodEnd = toIsoFromStripeEpoch(linePeriod?.end || invoice.period_end, null);

          const invPaymentObj = {
            user_id: userId,
            amount,
            status: "succeeded",
            payment_type: "subscription",
            currency,
            stripe_invoice_id: stripeInvoiceId,
            stripe_price_id: priceId,
            stripe_payment_intent_id: paymentIntentId,
            stripe_subscription_id: stripeSubscriptionId || null,
            invoice_pdf_url: invoice.invoice_pdf || null,
            hosted_invoice_url: invoice.hosted_invoice_url || null,
            description: "Verified Subscription Payment",
            is_mock: false,
            stripe_livemode: Boolean(event.livemode),
            verified_source: "stripe_webhook",
            event_occurred_at: eventOccurredAt,
            billing_period_start: billingPeriodStart,
            billing_period_end: billingPeriodEnd,
            created_at: new Date().toISOString(),
          };
          let { data: inserted, error: invInsErr } = await supabase
            .from("payments")
            .insert(invPaymentObj)
            .select()
            .single();
          if (invInsErr && (invInsErr.message?.includes("event_occurred_at") || invInsErr.message?.includes("billing_period"))) {
            delete invPaymentObj.event_occurred_at;
            delete invPaymentObj.billing_period_start;
            delete invPaymentObj.billing_period_end;
            const retryInv = await supabase.from("payments").insert(invPaymentObj).select().single();
            inserted = retryInv.data;
            invInsErr = retryInv.error;
          }
          if (invInsErr?.code === "23505" && stripeInvoiceId) {
            // Re-read the existing invoice row: if invoice.finalized won the race and inserted "pending",
            // upgrade it to "succeeded" and continue awarding Impact Score; if already succeeded/refunded, stop.
            const { data: racedPayment } = await supabase
              .from("payments")
              .select("*")
              .eq("stripe_invoice_id", stripeInvoiceId)
              .maybeSingle();

            if (
              !racedPayment ||
              racedPayment.status === "succeeded" ||
              racedPayment.status === "partially_refunded" ||
              racedPayment.status === "refunded"
            ) {
              break;
            }

            const { data: upgraded } = await supabase
              .from("payments")
              .update({
                amount,
                status: "succeeded",
                stripe_payment_intent_id: paymentIntentId || racedPayment.stripe_payment_intent_id || null,
                stripe_subscription_id: stripeSubscriptionId || racedPayment.stripe_subscription_id || null,
                stripe_price_id: priceId || racedPayment.stripe_price_id || null,
                invoice_pdf_url: invoice.invoice_pdf || racedPayment.invoice_pdf_url || null,
                hosted_invoice_url: invoice.hosted_invoice_url || racedPayment.hosted_invoice_url || null,
                description: "Verified Subscription Payment",
                is_mock: false,
                stripe_livemode: Boolean(event.livemode),
                verified_source: "stripe_webhook",
              })
              .eq("id", racedPayment.id)
              .select()
              .single();
            inserted = upgraded;
          }
          paymentRecord = inserted;
        }

        if (paymentRecord) {
          await createPendingDistributionsForPayment(
            {
              userId,
              paymentId: paymentRecord.id,
              amount,
              currency,
            },
            supabase
          );
          await awardPaymentImpactPoints(paymentRecord, { supabase });
          await qualifyAndRewardReferralForPayment(paymentRecord, { supabase });
        }

        if (stripeSubscriptionId && stripe?.subscriptions?.retrieve) {
          try {
            const sub = await stripe.subscriptions.retrieve(stripeSubscriptionId);
            let subStatus = sub.status;
            if (sub.cancel_at_period_end) subStatus = "canceled";
            const renewalDate = new Date(extractSubscriptionPeriodEnd(sub) * 1000).toISOString();
            const { cardBrand, cardLast4 } = await extractCardDetails(stripe, sub.default_payment_method);

            await syncStripeSubscriptionToDatabase(
              userId,
              stripeSubscriptionId,
              priceId || sub.items?.data?.[0]?.price?.id || "price_scout_monthly",
              subStatus,
              renewalDate,
              supabase,
              cardBrand,
              cardLast4,
              stripeCustomerId
            );
          } catch (err) {
            console.error("[Stripe Webhook] Failed syncing subscription on invoice.payment_succeeded:", err.message);
          }
        }

        const profile = await getUserProfile(supabase, userId);
        const userEmail = profile?.email || invoice.customer_email;
        if (userEmail) {
          sendPaySucceeded(userEmail, {
            userName: profile?.full_name || userEmail.split("@")[0],
            amount,
            paymentType: "subscription",
            invoiceId: stripeInvoiceId,
          }).catch(() => { });
        }
        break;
      }

      case "invoice.payment_failed": {
        const invoice = event.data.object;
        const stripeCustomerId = invoice.customer;
        const stripeInvoiceId = invoice.id;
        const userId = await resolveUserId(
          supabase,
          extractInvoiceMetadataUserId(invoice),
          stripeCustomerId
        );
        if (!userId) break;

        const amount = Number(invoice.amount_due || 0) / 100;

        if (stripeInvoiceId) {
          const { data: existingPayment } = await supabase
            .from("payments")
            .select("id, status")
            .eq("stripe_invoice_id", stripeInvoiceId)
            .maybeSingle();

          // Out-of-order safety: never downgrade succeeded/refunded payment to failed
          if (
            existingPayment &&
            (existingPayment.status === "failed" ||
              existingPayment.status === "succeeded" ||
              existingPayment.status === "partially_refunded" ||
              existingPayment.status === "refunded")
          ) {
            break;
          }
          if (existingPayment) {
            await supabase
              .from("payments")
              .update({ status: "failed" })
              .eq("id", existingPayment.id);
          } else {
            await supabase.from("payments").insert({
              user_id: userId,
              amount,
              status: "failed",
              payment_type: "subscription",
              currency: String(invoice.currency || "inr").toLowerCase(),
              stripe_invoice_id: stripeInvoiceId,
              stripe_subscription_id: extractInvoiceSubscriptionId(invoice),
              invoice_pdf_url: invoice.invoice_pdf || null,
              hosted_invoice_url: invoice.hosted_invoice_url || null,
              description: "Failed Subscription Payment",
              is_mock: false,
              stripe_livemode: Boolean(event.livemode),
              verified_source: "stripe_webhook",
              created_at: new Date().toISOString(),
            });
          }
        }

        await supabase
          .from("subscriptions")
          .update({ status: "past_due" })
          .eq("user_id", userId);

        const profile = await getUserProfile(supabase, userId);
        const userEmail = profile?.email || invoice.customer_email;
        if (userEmail) {
          sendPayFailed(userEmail, {
            userName: profile?.full_name || userEmail.split("@")[0],
            amount,
            invoiceId: stripeInvoiceId,
          }).catch(() => { });
        }
        break;
      }

      case "payment_intent.payment_failed": {
        const pi = event.data.object;
        if (pi.invoice) break;

        const userId = await resolveUserId(
          supabase,
          pi.metadata?.supabase_user_id,
          pi.customer
        );
        if (!userId) break;

        const amount = Number(pi.amount || 0) / 100;
        const invoiceRef = `pi_fail_${pi.id}`;
        const { data: existing } = await supabase
          .from("payments")
          .select("id")
          .eq("stripe_invoice_id", invoiceRef)
          .maybeSingle();

        if (!existing) {
          await supabase.from("payments").insert({
            user_id: userId,
            amount,
            status: "failed",
            payment_type: pi.metadata?.payment_type || "one_time_donation",
            charity_id: pi.metadata?.charity_id || null,
            currency: String(pi.currency || "inr").toLowerCase(),
            stripe_invoice_id: invoiceRef,
            stripe_payment_intent_id: pi.id,
            description: "Failed One-Time Payment",
            is_mock: false,
            stripe_livemode: Boolean(event.livemode),
            verified_source: "stripe_webhook",
            created_at: new Date().toISOString(),
          });
        }

        const profile = await getUserProfile(supabase, userId);
        if (profile?.email) {
          sendPayFailed(profile.email, {
            userName: profile.full_name || profile.email.split("@")[0],
            amount,
            invoiceId: invoiceRef,
          }).catch(() => { });
        }
        break;
      }

      case "charge.refunded": {
        const charge = event.data.object;
        const paymentIntentId =
          typeof charge.payment_intent === "string"
            ? charge.payment_intent
            : charge.payment_intent?.id || null;
        const invoiceId =
          typeof charge.invoice === "string"
            ? charge.invoice
            : charge.invoice?.id || null;

        let existingPayment = null;
        if (paymentIntentId) {
          const { data } = await supabase
            .from("payments")
            .select("*")
            .eq("stripe_payment_intent_id", paymentIntentId)
            .maybeSingle();
          existingPayment = data;
        }
        if (!existingPayment && invoiceId) {
          const { data } = await supabase
            .from("payments")
            .select("*")
            .eq("stripe_invoice_id", invoiceId)
            .maybeSingle();
          existingPayment = data;
        }

        if (existingPayment) {
          const grossAmount = Number(existingPayment.amount || 0);
          const incomingRefund = Math.min(
            grossAmount,
            Math.max(0, Number(charge.amount_refunded || 0) / 100 || grossAmount)
          );
          // Monotonic clamping: out-of-order older partial refund events never reduce already-recorded refund totals
          const refundedAmount = Math.max(Number(existingPayment.refunded_amount || 0), incomingRefund);
          const isPartial = refundedAmount > 0 && refundedAmount < grossAmount;
          const nextStatus = isPartial ? "partially_refunded" : "refunded";
          const netRemaining = Math.max(0, Math.round((grossAmount - refundedAmount) * 100) / 100);
          const nowIso = toIsoFromStripeEpoch(event.created, new Date().toISOString());
          const refundNote = !isPartial
            ? "Cancelled due to full payment refund."
            : `Adjusted after partial refund of ₹${refundedAmount}.`;

          let effectiveRefund = refundedAmount;
          let effectiveStatus = nextStatus;

          // 1. Execute atomic DB transaction RPC (locks payment, updates distributions & payment together)
          if (typeof supabase.rpc === "function") {
            const { data: rpcRes, error: rpcErr } = await supabase.rpc("reconcile_payment_refund_tx", {
              p_payment_id: existingPayment.id,
              p_refunded_amount: incomingRefund,
              p_refunded_at: nowIso,
              p_notes: refundNote,
            });
            if (rpcErr) {
              throw rpcErr;
            }
            const row = Array.isArray(rpcRes) ? rpcRes[0] : rpcRes;
            if (row) {
              effectiveRefund = Number(row.effective_refunded_amount ?? refundedAmount);
              effectiveStatus = row.next_status || nextStatus;
            }
          } else {
            // In-memory mock fallback for automated tests without Postgres RPC
            if (!isPartial) {
              await supabase
                .from("charity_distributions")
                .update({ distribution_status: "cancelled", notes: refundNote })
                .eq("payment_id", existingPayment.id)
                .in("distribution_status", ["planned", "pending_settlement", "simulated"]);
            } else {
              const { data: openDists } = await supabase
                .from("charity_distributions")
                .select("*")
                .eq("payment_id", existingPayment.id)
                .in("distribution_status", ["planned", "pending_settlement", "simulated"]);
              if (Array.isArray(openDists)) {
                for (const dist of openDists) {
                  const adjusted = Math.round(((netRemaining * Number(dist.allocated_percentage || 0)) / 100) * 100) / 100;
                  await supabase
                    .from("charity_distributions")
                    .update({ amount: adjusted, notes: refundNote })
                    .eq("id", dist.id);
                }
              }
            }
            await supabase
              .from("payments")
              .update({ status: nextStatus, refunded_amount: refundedAmount, refunded_at: nowIso })
              .eq("id", existingPayment.id);
          }

          // 2. Reconcile Impact Score points & referral reward idempotently using authoritative refunded state
          await reconcilePaymentRefundImpact(
            {
              ...existingPayment,
              status: effectiveStatus,
              refunded_amount: effectiveRefund,
            },
            { supabase }
          );

          const profile = await getUserProfile(supabase, existingPayment.user_id);
          if (profile?.email) {
            sendPayRefunded(profile.email, {
              userName: profile.full_name || profile.email.split("@")[0],
              amount: effectiveRefund,
              paymentId: existingPayment.stripe_invoice_id || existingPayment.id,
            }).catch(() => { });
          }
        }
        break;
      }

      default:
        console.log(`[Stripe Webhook] Unhandled event type: ${event.type}`);
    }

    await finalizeWebhookEvent(event, "processed", supabase);
    return { received: true, duplicate: false, eventType: event.type };
  } catch (err) {
    await finalizeWebhookEvent(event, "failed", supabase);
    throw err;
  }
}
