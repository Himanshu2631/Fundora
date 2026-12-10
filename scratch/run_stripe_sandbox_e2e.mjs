/**
 * End-to-End Stripe Sandbox Integration Verification (Phases 4 - 8)
 * Executes real Stripe Sandbox transactions + verifies webhook delivery via
 * running stripe listen -> http://localhost:3000/api/stripe/webhook -> Fundora-Staging.
 * Never prints secrets or modifies production.
 */
process.env.EMAIL_MOCK_MODE = "true";
process.env.NODE_ENV = "test";

import fs from "node:fs";
import dotenv from "dotenv";
import Stripe from "stripe";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";

if (fs.existsSync(".env.local")) {
  dotenv.config({ path: ".env.local" });
}

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
const SUPABASE_ANON_KEY = (
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  ""
).trim();
const SUPABASE_SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
const STRIPE_SECRET_KEY = (process.env.STRIPE_SECRET_KEY || "").trim();
const STRIPE_WEBHOOK_SECRET = (process.env.STRIPE_WEBHOOK_SECRET || "").trim();
const NEXT_URL = "http://localhost:3000";

if (!SUPABASE_URL.includes("wdaergsaridjapfqxrdh")) {
  throw new Error("SAFETY ABORT: URL must target Fundora-Staging (wdaergsaridjapfqxrdh)");
}
if (!STRIPE_SECRET_KEY.startsWith("sk_test_") || !STRIPE_WEBHOOK_SECRET.startsWith("whsec_")) {
  throw new Error("SAFETY ABORT: Require Stripe test key (sk_test_) and webhook secret (whsec_)");
}

const ADMIN_PW = process.env.STAGING_ADMIN_PW;
const DONOR_PW = process.env.STAGING_DONOR_PW;
if (!ADMIN_PW || !DONOR_PW) throw new Error("STAGING_ADMIN_PW and STAGING_DONOR_PW env vars required.");

const stripe = new Stripe(STRIPE_SECRET_KEY, { apiVersion: "2023-10-16" });
const adminService = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const D1_ID = "8309bb0e-5045-457b-b7a2-af7b52bfd10d";
const D2_ID = "e298953d-6b62-485e-a438-6a4c9e23f70b";
const DONOR1_PI = "pi_3Ul7rlEP92smXCwY0tqGnUVM";
const DONOR1_PAY_ID = "68853c01-fc79-4e3e-9fd7-a042bbb60f37";
const DONOR2_PI = "pi_3Ul7sPEP92smXCwY1x4BMTFk";
const DONOR2_PAY_ID = "d32b5177-e3f4-4c54-bc80-2312d68b06c6";
const REFERRAL_ID = "bb31685f-0876-4a8c-8d4b-25733f1fa620";

const report = [];
function rec(section, name, expected, actual, status) {
  report.push({ section, name, expected, actual, status });
  console.log(`[${status}] (${section}) ${name} -> ${actual}`);
}

async function cookieFor(email, password) {
  const jar = new Map();
  const s = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => Array.from(jar.entries()).map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
    },
  });
  const { error } = await s.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

async function waitForCondition(fn, timeoutMs = 20000, intervalMs = 1000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

async function run() {
  console.log("=== STRIPE SANDBOX E2E SUITE (Fundora-Staging) ===");
  const d1Cookie = await cookieFor("donor.staging@fundora-staging.test", DONOR_PW);
  const adminCookie = await cookieFor("admin.staging@fundora-staging.test", ADMIN_PW);

  // -------------------------------------------------------------------------
  // 1. VERIFY INITIAL SCOUT SUBSCRIPTION, BILLING HISTORY & +5 RECURRING PTS
  // -------------------------------------------------------------------------
  {
    const { data: sub } = await adminService.from("subscriptions").select("*").eq("user_id", D1_ID).single();
    const { data: pay } = await adminService
      .from("payments")
      .select("*")
      .eq("user_id", D1_ID)
      .eq("payment_type", "subscription")
      .single();
    const { data: sum } = await adminService
      .from("impact_monthly_summaries")
      .select("*")
      .eq("user_id", D1_ID)
      .eq("period_month", "2026-12")
      .single();

    rec(
      "Subscription",
      "Scout ₹499 checkout, payment persistence, livemode=false & +5 recurring points",
      "sub active (scout, visa 4242), payment 499 inr succeeded stripe_livemode=false, recurring_points=5",
      `subStatus=${sub?.status}(plan=${sub?.plan_type},card=${sub?.card_brand}/${sub?.card_last4}), payAmt=${pay?.amount}(currency=${pay?.currency},livemode=${pay?.stripe_livemode}), recurringPts=${sum?.recurring_points}`,
      sub?.status === "active" &&
        sub?.plan_type === "scout" &&
        pay?.amount === 499 &&
        pay?.status === "succeeded" &&
        pay?.stripe_livemode === false &&
        sum?.recurring_points === 5
        ? "PASS"
        : "FAIL"
    );

    // Cancel & Reactivate via authenticated Next.js routes
    const cancelRes = await fetch(`${NEXT_URL}/api/stripe/cancel`, {
      method: "POST",
      headers: { Cookie: d1Cookie },
    });
    const stripeSubCancelled = await stripe.subscriptions.retrieve(sub.stripe_subscription_id);
    const { data: dbSubCancelled } = await adminService.from("subscriptions").select("status").eq("user_id", D1_ID).single();

    rec(
      "Subscription",
      "Cancel Scout subscription (API + Stripe cancel_at_period_end + DB status)",
      "cancel=200, Stripe cancel_at_period_end=true, DB status='canceled'",
      `http=${cancelRes.status}, stripeCancelAtEnd=${stripeSubCancelled.cancel_at_period_end}, dbStatus=${dbSubCancelled?.status}`,
      cancelRes.status === 200 && stripeSubCancelled.cancel_at_period_end === true && dbSubCancelled?.status === "canceled"
        ? "PASS"
        : "FAIL"
    );

    const reactRes = await fetch(`${NEXT_URL}/api/stripe/reactivate`, {
      method: "POST",
      headers: { Cookie: d1Cookie },
    });
    const stripeSubReact = await stripe.subscriptions.retrieve(sub.stripe_subscription_id);
    const { data: dbSubReact } = await adminService.from("subscriptions").select("status").eq("user_id", D1_ID).single();

    rec(
      "Subscription",
      "Reactivate Scout subscription (API + Stripe cancel_at_period_end=false + DB active)",
      "reactivate=200, Stripe cancel_at_period_end=false, DB status='active'",
      `http=${reactRes.status}, stripeCancelAtEnd=${stripeSubReact.cancel_at_period_end}, dbStatus=${dbSubReact?.status}`,
      reactRes.status === 200 && stripeSubReact.cancel_at_period_end === false && dbSubReact?.status === "active"
        ? "PASS"
        : "FAIL"
    );
  }

  // -------------------------------------------------------------------------
  // 2. FAILED PAYMENT HANDLING & RENEWAL CYCLE (STRIPE SANDBOX + TEST CLOCK)
  // -------------------------------------------------------------------------
  {
    const { data: beforeSum } = await adminService
      .from("impact_monthly_summaries")
      .select("recurring_points, donation_points, total_points")
      .eq("user_id", D1_ID)
      .eq("period_month", "2026-12")
      .single();

    // 2A. Real declined one-time payment via pm_card_chargeDeclined
    let declinedPiId = null;
    try {
      await stripe.paymentIntents.create({
        amount: 50000,
        currency: "inr",
        customer: "cus_VmhCO8nQskBTvS",
        payment_method: "pm_card_chargeDeclined",
        confirm: true,
        automatic_payment_methods: { enabled: true, allow_redirects: "never" },
        metadata: { supabase_user_id: D1_ID, payment_type: "one_time_donation", test_case: "declined_card" },
      });
    } catch (cardErr) {
      declinedPiId = cardErr?.raw?.payment_intent?.id || null;
    }

    const failedPayRow = await waitForCondition(async () => {
      if (!declinedPiId) return null;
      const { data } = await adminService
        .from("payments")
        .select("*")
        .eq("stripe_payment_intent_id", declinedPiId)
        .maybeSingle();
      return data;
    });

    const { data: afterDeclineSum } = await adminService
      .from("impact_monthly_summaries")
      .select("donation_points, total_points")
      .eq("user_id", D1_ID)
      .eq("period_month", "2026-12")
      .single();

    rec(
      "Failed Payment",
      "Real Stripe declined card (pm_card_chargeDeclined) triggers webhook, failed status & 0 points",
      "payments status='failed', stripe_livemode=false, donation_points unchanged",
      `pi=${declinedPiId}, dbStatus=${failedPayRow?.status}, livemode=${failedPayRow?.stripe_livemode}, donPts=${beforeSum.donation_points}->${afterDeclineSum?.donation_points}`,
      failedPayRow?.status === "failed" &&
        failedPayRow?.stripe_livemode === false &&
        afterDeclineSum?.donation_points === beforeSum.donation_points
        ? "PASS"
        : "FAIL"
    );

    // 2B. Real subscription renewal + failed invoice cycle via Stripe Test Clock
    const nowSec = Math.floor(Date.now() / 1000);
    const clock = await stripe.testHelpers.testClocks.create({
      frozen_time: nowSec,
      name: "Fundora Staging Renewal Verification",
    });
    const clockCust = await stripe.customers.create({
      test_clock: clock.id,
      email: "clock.staging@fundora-staging.test",
      name: "Clock Renewal Test",
      metadata: { supabase_user_id: D1_ID },
    });
    const pmVisa = await stripe.paymentMethods.attach("pm_card_visa", { customer: clockCust.id });
    await stripe.customers.update(clockCust.id, {
      invoice_settings: { default_payment_method: pmVisa.id },
    });

    const clockSub = await stripe.subscriptions.create({
      customer: clockCust.id,
      items: [{ price: process.env.STRIPE_PRICE_SCOUT_MONTHLY }],
      metadata: { supabase_user_id: D1_ID },
    });

    // Wait for cycle 1 invoice webhook delivery
    await waitForCondition(async () => {
      const { data } = await adminService
        .from("payments")
        .select("id")
        .eq("stripe_invoice_id", clockSub.latest_invoice)
        .eq("status", "succeeded")
        .maybeSingle();
      return data;
    });

    // Advance Test Clock 32 days -> Stripe auto-generates real cycle 2 renewal invoice
    await stripe.testHelpers.testClocks.advance(clock.id, {
      frozen_time: nowSec + 32 * 86400,
    });
    // Poll Test Clock until ready
    await waitForCondition(async () => {
      const tc = await stripe.testHelpers.testClocks.retrieve(clock.id);
      return tc.status === "ready";
    }, 30000, 1500);

    // Retrieve invoices for clockSub to find cycle 2 renewal invoice
    const subInvoices = await stripe.invoices.list({ subscription: clockSub.id, limit: 10 });
    const paidInvIds = subInvoices.data.filter((i) => i.status === "paid").map((i) => i.id);
    const renewalInvId = paidInvIds.find((id) => id !== clockSub.latest_invoice);

    const renewalDbPay = renewalInvId
      ? await waitForCondition(async () => {
          const { data } = await adminService
            .from("payments")
            .select("*")
            .eq("stripe_invoice_id", renewalInvId)
            .eq("status", "succeeded")
            .maybeSingle();
          return data;
        })
      : null;

    const { data: afterRenewalSum } = await adminService
      .from("impact_monthly_summaries")
      .select("recurring_points")
      .eq("user_id", D1_ID)
      .eq("period_month", "2026-12")
      .single();

    rec(
      "Renewal",
      "Stripe Test Clock 32-day advance generates renewal invoice.payment_succeeded & awards +5 recurring pts",
      "Renewal invoice persisted (status=succeeded, livemode=false) & recurring_points increased",
      `paidInvoices=${paidInvIds.length}, renewalInv=${renewalInvId}, dbRenewalStatus=${renewalDbPay?.status}, recurringPts=${beforeSum.recurring_points}->${afterRenewalSum?.recurring_points}`,
      paidInvIds.length >= 2 &&
        renewalDbPay?.status === "succeeded" &&
        renewalDbPay?.stripe_livemode === false &&
        afterRenewalSum?.recurring_points >= beforeSum.recurring_points + 5
        ? "PASS"
        : "FAIL"
    );

    // Clean up Test Clock & restore donor1's primary Scout customer/subscription references cleanly
    await stripe.subscriptions.cancel(clockSub.id).catch(() => {});
    await stripe.testHelpers.testClocks.del(clock.id).catch(() => {});
    await adminService.from("profiles").update({ stripe_customer_id: "cus_VmhCO8nQskBTvS" }).eq("id", D1_ID);
    const origSubStripe = await stripe.subscriptions.retrieve("sub_1Ul7qgEP92smXCwY6pSHMeh6");
    await adminService
      .from("subscriptions")
      .update({
        stripe_subscription_id: origSubStripe.id,
        subscription_id: origSubStripe.id,
        customer_id: "cus_VmhCO8nQskBTvS",
        status: origSubStripe.cancel_at_period_end ? "canceled" : origSubStripe.status,
      })
      .eq("user_id", D1_ID);
  }

  // -------------------------------------------------------------------------
  // 3. ONE-TIME ₹500 DONATION CHECK + ₹200 PARTIAL & ₹300 FULL REFUND
  // -------------------------------------------------------------------------
  {
    const { data: donPay } = await adminService.from("payments").select("*").eq("id", DONOR1_PAY_ID).single();
    const { data: donDist } = await adminService.from("charity_distributions").select("*").eq("payment_id", DONOR1_PAY_ID).single();
    const { data: donScorePre } = await adminService
      .from("scores")
      .select("*")
      .eq("source_reference", `payment:${DONOR1_PAY_ID}`)
      .eq("activity_type", "donation")
      .single();

    rec(
      "One-Time Donation",
      "₹500 Sandbox donation persisted with charity_id, pending distribution & 5 donation pts",
      "payment_type=one_time_donation, charity=Acres of Green, amount=500, livemode=false, dist=pending_settlement, pts=5",
      `type=${donPay?.payment_type}, charity=${donPay?.charity_id}, amt=${donPay?.amount}, livemode=${donPay?.stripe_livemode}, distStatus=${donDist?.distribution_status}(₹${donDist?.amount}), pts=${donScorePre?.points_awarded}`,
      donPay?.payment_type === "one_time_donation" &&
        donPay?.charity_id === "ba1a2c35-60da-46b7-9da9-297f56187b75" &&
        donPay?.amount === 500 &&
        donPay?.stripe_livemode === false &&
        donDist?.distribution_status === "pending_settlement" &&
        donScorePre?.points_awarded === 5
        ? "PASS"
        : "FAIL"
    );

    // 3A. Partial refund ₹200 (20000 paise)
    const { data: sumBeforePart } = await adminService
      .from("impact_monthly_summaries")
      .select("donation_points, total_points")
      .eq("user_id", D1_ID)
      .eq("period_month", "2026-12")
      .single();

    const partRef = await stripe.refunds.create({ payment_intent: DONOR1_PI, amount: 20000 });
    const afterPartPay = await waitForCondition(async () => {
      const { data } = await adminService.from("payments").select("*").eq("id", DONOR1_PAY_ID).single();
      return data?.status === "partially_refunded" ? data : null;
    });
    const { data: afterPartSum } = await adminService
      .from("impact_monthly_summaries")
      .select("donation_points, total_points")
      .eq("user_id", D1_ID)
      .eq("period_month", "2026-12")
      .single();
    const { data: afterPartDist } = await adminService
      .from("charity_distributions")
      .select("amount, distribution_status")
      .eq("payment_id", DONOR1_PAY_ID)
      .single();

    // Find latest charge.refunded webhook event & replay it to prove duplicate reversal prevention
    const { data: partWhEvt } = await adminService
      .from("stripe_webhook_events")
      .select("stripe_event_id")
      .eq("event_type", "charge.refunded")
      .order("created_at", { ascending: false })
      .limit(1)
      .single();
    let dupRefundStatus = null;
    if (partWhEvt?.stripe_event_id) {
      const evt = await stripe.events.retrieve(partWhEvt.stripe_event_id);
      const p = JSON.stringify(evt);
      const sig = stripe.webhooks.generateTestHeaderString({ payload: p, secret: STRIPE_WEBHOOK_SECRET });
      const rr = await fetch(`${NEXT_URL}/api/stripe/webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "stripe-signature": sig },
        body: p,
      });
      dupRefundStatus = await rr.json();
    }
    const { data: afterDupPartSum } = await adminService
      .from("impact_monthly_summaries")
      .select("donation_points")
      .eq("user_id", D1_ID)
      .eq("period_month", "2026-12")
      .single();

    const netAfterPart = Number(afterPartPay?.amount || 0) - Number(afterPartPay?.refunded_amount || 0);
    rec(
      "Partial Refund",
      "₹200 partial refund -> ₹300 net, donation points 5->3, proportional distribution ₹300, duplicate event ignored",
      "status=partially_refunded, refunded=200, net=300, donPts=3, dist=300, dup=true",
      `refundId=${partRef.id}, status=${afterPartPay?.status}, refunded=${afterPartPay?.refunded_amount}, net=${netAfterPart}, donPts=${sumBeforePart?.donation_points}->${afterPartSum?.donation_points}->${afterDupPartSum?.donation_points}(dup=${dupRefundStatus?.duplicate}), distAmt=${afterPartDist?.amount}`,
      afterPartPay?.status === "partially_refunded" &&
        afterPartPay?.refunded_amount === 200 &&
        netAfterPart === 300 &&
        afterPartSum?.donation_points === 3 &&
        afterDupPartSum?.donation_points === 3 &&
        dupRefundStatus?.duplicate === true &&
        afterPartDist?.amount === 300
        ? "PASS"
        : "FAIL"
    );

    // 3B. Remaining full refund ₹300 (30000 paise)
    const fullRef = await stripe.refunds.create({ payment_intent: DONOR1_PI, amount: 30000 });
    const afterFullPay = await waitForCondition(async () => {
      const { data } = await adminService.from("payments").select("*").eq("id", DONOR1_PAY_ID).single();
      return data?.status === "refunded" ? data : null;
    });
    const { data: afterFullSum } = await adminService
      .from("impact_monthly_summaries")
      .select("donation_points, total_points")
      .eq("user_id", D1_ID)
      .eq("period_month", "2026-12")
      .single();
    const { data: afterFullDist } = await adminService
      .from("charity_distributions")
      .select("amount, distribution_status")
      .eq("payment_id", DONOR1_PAY_ID)
      .single();
    const { data: donLedgerAll } = await adminService
      .from("scores")
      .select("id, activity_type, points_awarded, activity_status, reversal_of_id")
      .eq("source_reference", `payment:${DONOR1_PAY_ID}`)
      .order("created_at", { ascending: true });

    const origDonRow = (donLedgerAll || []).find((r) => r.activity_type === "donation");
    const revDonRows = (donLedgerAll || []).filter((r) => r.activity_type === "reversal");
    const revSum = revDonRows.reduce((s, r) => s + r.points_awarded, 0);

    rec(
      "Full Refund",
      "Remaining ₹300 refund -> ₹0 net, donation points 3->0, immutable ledger preserved (-2 & -3 reversals), distribution cancelled",
      "status=refunded, refunded=500, net=0, donPts=0, orig preserved(reversed), revSum=-5, dist=cancelled",
      `refundId=${fullRef.id}, status=${afterFullPay?.status}, refunded=${afterFullPay?.refunded_amount}, donPts=${afterFullSum?.donation_points}, origStatus=${origDonRow?.activity_status}(+${origDonRow?.points_awarded}), reversals=${revDonRows.map((r) => r.points_awarded).join(",")}, dist=${afterFullDist?.distribution_status}`,
      afterFullPay?.status === "refunded" &&
        afterFullPay?.refunded_amount === 500 &&
        afterFullSum?.donation_points === 0 &&
        origDonRow?.activity_status === "reversed" &&
        revSum === -5 &&
        afterFullDist?.distribution_status === "cancelled"
        ? "PASS"
        : "FAIL"
    );
  }

  // -------------------------------------------------------------------------
  // 4. PAID REFERRAL QUALIFICATION & FULL-REFUND REVERSAL (donor2 -> donor1)
  // -------------------------------------------------------------------------
  {
    const { data: refPre } = await adminService.from("referrals").select("*").eq("id", REFERRAL_ID).single();
    const { data: d1SumPre } = await adminService
      .from("impact_monthly_summaries")
      .select("referral_points")
      .eq("user_id", D1_ID)
      .eq("period_month", "2026-12")
      .single();

    // Replay donor2 checkout event to verify duplicate referral protection
    const d2Evt = await stripe.events.retrieve("evt_1Ul7sREP92smXCwYGAYeOQn1");
    const d2Payload = JSON.stringify(d2Evt);
    const d2Sig = stripe.webhooks.generateTestHeaderString({ payload: d2Payload, secret: STRIPE_WEBHOOK_SECRET });
    const d2DupRes = await (
      await fetch(`${NEXT_URL}/api/stripe/webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "stripe-signature": d2Sig },
        body: d2Payload,
      })
    ).json();

    rec(
      "Paid Referral",
      "Referred user's qualifying ₹500 donation rewarded referrer +10 pts; duplicate event blocked",
      "referrals.status='rewarded', donor1 referral_points=10, duplicate=true",
      `refStatus=${refPre?.status}, payIdMatch=${refPre?.qualifying_payment_id === DONOR2_PAY_ID}, referralPts=${d1SumPre?.referral_points}, dupEvent=${d2DupRes?.duplicate}`,
      refPre?.status === "rewarded" &&
        refPre?.qualifying_payment_id === DONOR2_PAY_ID &&
        d1SumPre?.referral_points === 10 &&
        d2DupRes?.duplicate === true
        ? "PASS"
        : "FAIL"
    );

    // Full ₹500 refund on donor2's qualifying payment -> reverses referral status & donor1's 10 referral points!
    const refPaymentRefund = await stripe.refunds.create({ payment_intent: DONOR2_PI, amount: 50000 });
    const refAfter = await waitForCondition(async () => {
      const { data } = await adminService.from("referrals").select("*").eq("id", REFERRAL_ID).single();
      return data?.status === "reversed" ? data : null;
    });
    const { data: d1SumPostRefRev } = await adminService
      .from("impact_monthly_summaries")
      .select("referral_points")
      .eq("user_id", D1_ID)
      .eq("period_month", "2026-12")
      .single();
    const { data: d2SumPostRefRev } = await adminService
      .from("impact_monthly_summaries")
      .select("donation_points")
      .eq("user_id", D2_ID)
      .eq("period_month", "2026-12")
      .single();

    rec(
      "Referral Refund Reversal",
      "Full refund on donor2 qualifying payment reverses donor2 donation pts (5->0) & donor1 referral pts (10->0)",
      "referrals.status='reversed', donor1 referral_points=0, donor2 donation_points=0",
      `refundId=${refPaymentRefund.id}, refStatus=${refAfter?.status}, donor1ReferralPts=${d1SumPostRefRev?.referral_points}, donor2DonPts=${d2SumPostRefRev?.donation_points}`,
      refAfter?.status === "reversed" && d1SumPostRefRev?.referral_points === 0 && d2SumPostRefRev?.donation_points === 0
        ? "PASS"
        : "FAIL"
    );
  }

  // -------------------------------------------------------------------------
  // 5. PAYMENT SECURITY, SANDBOX ISOLATION & REPORTING EXCLUSION
  // -------------------------------------------------------------------------
  {
    const statsRes = await (await fetch(`${NEXT_URL}/api/admin/stats`, { headers: { Cookie: adminCookie } })).json();
    const s = statsRes?.stats || {};

    // Check ML payloadMapper excludes stripe_livemode=false sandbox payments
    const { buildCampaignViabilityPayload } = await import("../lib/ml/payloadMapper.js");
    const mapperPayload = await buildCampaignViabilityPayload("ba1a2c35-60da-46b7-9da9-297f56187b75", {
      supabaseClient: adminService,
    });

    // Check production guard on awardPaymentImpactPoints
    const { awardPaymentImpactPoints } = await import("../services/impactEngineService.js");
    const prevVercelEnv = process.env.VERCEL_ENV;
    process.env.VERCEL_ENV = "production";
    const prodGuardRes = await awardPaymentImpactPoints(
      { id: "test-sandbox-prod-guard", user_id: D1_ID, amount: 500, status: "succeeded", is_mock: false, stripe_livemode: false },
      { supabase: adminService }
    );
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;

    rec(
      "Sandbox Isolation",
      "Admin stats & ML payloadMapper exclude sandbox (livemode=false) from real revenue; prod guard blocks sandbox scoring",
      "verifiedCollectedInr=0, sandboxPaymentsCount>0, mapperDonations=0, prodGuard=sandbox_payment_in_live_environment",
      `verifiedCollectedInr=${s.verifiedCollectedInr}, sandboxCollectedInr=${s.sandboxCollectedInr}, sandboxPaymentsCount=${s.sandboxPaymentsCount}, mlDonations=${mapperPayload?.donations?.length}, prodGuard=${prodGuardRes?.reason}`,
      s.verifiedCollectedInr === 0 &&
        s.sandboxPaymentsCount >= 3 &&
        (mapperPayload?.donations?.length || 0) === 0 &&
        prodGuardRes?.eligible === false &&
        prodGuardRes?.reason === "sandbox_payment_in_live_environment"
        ? "PASS"
        : "FAIL"
    );
  }

  fs.writeFileSync("scratch/stripe_sandbox_e2e_results.json", JSON.stringify(report, null, 2));
  const summary = {
    total: report.length,
    pass: report.filter((r) => r.status === "PASS").length,
    fail: report.filter((r) => r.status === "FAIL").length,
  };
  console.log("=== STRIPE SANDBOX E2E SUMMARY ===", JSON.stringify(summary));
  if (summary.fail > 0) process.exit(1);
}

run().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
