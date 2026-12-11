/**
 * Objective 6 Section 4: Real Stripe Sandbox Campaign Payment, Webhook,
 * Partial/Full Refund, Out-of-Order & Concurrency Verification against Fundora-Staging.
 *
 * Exercises:
 * - http://localhost:3000 (Next.js connected to Fundora-Staging)
 * - Live stripe listen CLI forwarding real Stripe Sandbox webhooks to /api/stripe/webhook
 * - Real Playwright Chromium completing Stripe Hosted Checkout (4242 test card)
 * - Ephemeral @fundora-staging.test Donor + Referrer accounts (zero cap pollution, cleaned up after)
 */
process.env.EMAIL_MOCK_MODE = "true";

import fs from "node:fs";
import crypto from "node:crypto";
import dotenv from "dotenv";
import Stripe from "stripe";
import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { isVerifiedLiveFinancialContribution } from "../lib/payments.js";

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
const BASE_URL = "http://localhost:3000";

if (!SUPABASE_URL.includes("wdaergsaridjapfqxrdh")) {
  throw new Error("SAFETY ABORT: Must target Fundora-Staging (wdaergsaridjapfqxrdh)");
}
if (!STRIPE_SECRET_KEY.startsWith("sk_test_") || !STRIPE_WEBHOOK_SECRET.startsWith("whsec_")) {
  throw new Error("SAFETY ABORT: Requires Stripe Sandbox sk_test_ and whsec_ secrets");
}

const stripe = new Stripe(STRIPE_SECRET_KEY, { apiVersion: "2023-10-16" });
const adminService = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const checks = [];
function record(name, passed, detail) {
  checks.push({ name, passed, detail });
  console.log(`[${passed ? "PASS" : "FAIL"}] ${name} -> ${detail}`);
}

async function getSessionCookie(email) {
  const { data: linkData, error: linkErr } = await adminService.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (linkErr || !linkData?.properties?.hashed_token) {
    throw new Error(`generateLink failed for ${email}: ${linkErr?.message}`);
  }
  const jar = new Map();
  const ssr = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => Array.from(jar.entries()).map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
    },
  });
  const { data: otpData, error: otpErr } = await ssr.auth.verifyOtp({
    token_hash: linkData.properties.hashed_token,
    type: "magiclink",
  });
  if (otpErr || !otpData?.user) {
    throw new Error(`verifyOtp failed for ${email}: ${otpErr?.message}`);
  }
  const cookieList = Array.from(jar.entries()).map(([name, value]) => ({
    name,
    value,
    domain: "localhost",
    path: "/",
  }));
  const cookieHeader = Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return { user: otpData.user, cookieHeader, cookieList };
}

async function waitFor(fn, timeoutMs = 30000, intervalMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

async function completeStripeHostedCheckout(checkoutUrl, email, cookieList = []) {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    if (cookieList.length > 0) {
      await context.addCookies(cookieList);
    }
    const page = await context.newPage();
    await page.goto(checkoutUrl, { waitUntil: "domcontentloaded", timeout: 45000 });

    const habaneroFrame = page.frameLocator('iframe[src*="elements-inner-habanero"]');
    await habaneroFrame.locator("#payment-numberInput").waitFor({ state: "visible", timeout: 30000 });

    const emailLoc = habaneroFrame.locator("#linkAuthentication-emailInput");
    if (await emailLoc.isVisible().catch(() => false)) {
      const current = await emailLoc.inputValue().catch(() => "");
      if (!current) await emailLoc.fill(email);
    }

    await habaneroFrame.locator("#payment-numberInput").fill("4242424242424242");
    await habaneroFrame.locator("#payment-expiryInput").fill("1229");
    await habaneroFrame.locator("#payment-cvcInput").fill("424");

    const nameLoc = habaneroFrame.locator("#payment-nameInput");
    if (await nameLoc.isVisible().catch(() => false)) {
      await nameLoc.fill("Objective Six Tester");
    }

    // Click the submit button cleanly (avoid matching 'Pay with' Google Pay/Link button)
    const frameSubmit = habaneroFrame.locator('button[type="submit"]').first();
    if (await frameSubmit.isVisible().catch(() => false)) {
      await frameSubmit.click();
    } else {
      await page.locator('[data-testid="hosted-payment-submit-button"], button[type="submit"]').first().click();
    }

    await page.waitForURL(
      (u) => u.hostname === "localhost" || u.hostname === "127.0.0.1",
      { timeout: 45000 }
    );
    return page.url();
  } finally {
    await browser.close();
  }
}

async function run() {
  console.log("=== OBJECTIVE 6 SECTION 4: STRIPE SANDBOX CAMPAIGN VERIFICATION ===");
  const ts = Date.now();
  const refEmail = `obj6.ref.${ts}@fundora-staging.test`;
  const donEmail = `obj6.donor.${ts}@fundora-staging.test`;
  const tempPassword = `Obj6Test#${ts}`;

  const createdUserIds = [];
  const createdCampaignIds = [];
  const createdCustomerIds = [];
  const syntheticWebhookEventIds = [];
  let createdPaymentIds = [];

  try {
    // Setup dedicated ephemeral referrer + donor
    const { data: uRef, error: eRef } = await adminService.auth.admin.createUser({
      email: refEmail,
      password: tempPassword,
      email_confirm: true,
      user_metadata: { full_name: "Obj6 Referrer" },
    });
    if (eRef) throw eRef;
    createdUserIds.push(uRef.user.id);

    const { data: uDon, error: eDon } = await adminService.auth.admin.createUser({
      email: donEmail,
      password: tempPassword,
      email_confirm: true,
      user_metadata: { full_name: "Obj6 Donor" },
    });
    if (eDon) throw eDon;
    createdUserIds.push(uDon.user.id);

    // Ensure profiles exist
    await adminService.from("profiles").upsert([
      { id: uRef.user.id, email: refEmail, full_name: "Obj6 Referrer", role: "user" },
      { id: uDon.user.id, email: donEmail, full_name: "Obj6 Donor", role: "user" },
    ]);

    const adminSess = await getSessionCookie("admin.staging@fundora-staging.test");
    const refSess = await getSessionCookie(refEmail);
    const donSess = await getSessionCookie(donEmail);

    // Register referral attribution BEFORE donor pays
    const refCodeRes = await fetch(`${BASE_URL}/api/impact/referrals`, {
      headers: { Cookie: refSess.cookieHeader },
    });
    const refCodeJson = await refCodeRes.json();
    const myCode = refCodeJson?.data?.referralCode || refCodeJson?.myCode;
    const claimRes = await fetch(`${BASE_URL}/api/impact/referrals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: donSess.cookieHeader },
      body: JSON.stringify({ referralCode: myCode }),
    });
    const claimOk = claimRes.ok;
    const { data: preRefSum } = await adminService
      .from("impact_monthly_summaries")
      .select("referral_points")
      .eq("user_id", uRef.user.id)
      .maybeSingle();
    record(
      "Referral attributed with zero points before qualifying payment",
      claimOk && Number(preRefSum?.referral_points || 0) === 0,
      `code=${myCode}, claimStatus=${claimRes.status}, prePts=${preRefSum?.referral_points || 0}`
    );

    // Pick an active staging charity
    const { data: charities } = await adminService
      .from("charities")
      .select("id, name")
      .in("status", ["Active", "active"])
      .limit(1);
    const charityId = charities[0].id;

    // 1. Create active published INR campaign via real Admin API
    const startPast = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
    const deadlineFuture = new Date(Date.now() + 10 * 24 * 3600 * 1000).toISOString();
    const createRes = await fetch(`${BASE_URL}/api/admin/campaigns`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminSess.cookieHeader },
      body: JSON.stringify({
        charity_id: charityId,
        title: `Obj6 Sandbox Campaign ${ts}`,
        description: "End-to-end Stripe Sandbox verification campaign for Objective 6 funding and refund checks.",
        category: "Clean Water",
        country: "IN",
        funding_goal: 10000,
        currency: "INR",
        start_at: startPast,
        deadline_at: deadlineFuture,
        publication_status: "published",
      }),
    });
    const createJson = await createRes.json();
    if (!createRes.ok || !createJson?.data?.id) {
      throw new Error(`Admin campaign creation failed (${createRes.status}): ${JSON.stringify(createJson)}`);
    }
    const campLive = createJson.data;
    createdCampaignIds.push(campLive.id);

    // Create expired campaign via adminService so we can verify expired rejection & post-deadline settlement flag
    const expiredStart = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString();
    const expiredDeadline = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { data: campExpired, error: expErr } = await adminService
      .from("campaigns")
      .insert({
        charity_id: charityId,
        title: `Obj6 Expired Campaign ${ts}`,
        description: "Expired campaign to verify checkout rejection and settled_after_deadline detection.",
        category: "Education",
        country: "IN",
        funding_goal: 5000,
        currency: "INR",
        start_at: expiredStart,
        deadline_at: expiredDeadline,
        publication_status: "published",
        is_research_fixture: false,
        created_by: adminSess.user.id,
      })
      .select()
      .single();
    if (expErr) throw expErr;
    createdCampaignIds.push(campExpired.id);

    record("Created staging live & expired test campaigns", true, `live=${campLive.id}, expired=${campExpired.id}`);

    // 2. Expired campaign checkout rejection
    const expCheckoutRes = await fetch(`${BASE_URL}/api/stripe/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: donSess.cookieHeader },
      body: JSON.stringify({
        mode: "payment",
        amount: 500,
        charityId,
        campaignId: campExpired.id,
      }),
    });
    const expCheckoutJson = await expCheckoutRes.json().catch(() => ({}));
    record(
      "Expired campaign checkout rejected cleanly (400)",
      expCheckoutRes.status === 400,
      `status=${expCheckoutRes.status}, error=${expCheckoutJson?.error}`
    );

    // 3. Campaign-specific Checkout creation
    const checkoutRes = await fetch(`${BASE_URL}/api/stripe/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: donSess.cookieHeader },
      body: JSON.stringify({
        mode: "payment",
        amount: 500,
        charityId,
        campaignId: campLive.id,
      }),
    });
    const checkoutJson = await checkoutRes.json();
    if (!checkoutRes.ok || !checkoutJson?.url?.includes("checkout.stripe.com")) {
      throw new Error(`Expected Stripe Checkout URL, got ${checkoutRes.status}: ${JSON.stringify(checkoutJson)}`);
    }
    const csId = checkoutJson.sessionId || (checkoutJson.url.match(/cs_test_[a-zA-Z0-9_]+/)?.[0] || null);
    const stripeSessionPre = csId ? await stripe.checkout.sessions.retrieve(csId) : null;
    if (stripeSessionPre?.customer) createdCustomerIds.push(String(stripeSessionPre.customer));

    record(
      "Campaign Stripe Sandbox Checkout created with trusted server metadata",
      stripeSessionPre?.metadata?.campaign_id === campLive.id &&
        stripeSessionPre?.metadata?.charity_id === charityId &&
        stripeSessionPre?.metadata?.payment_type === "one_time_donation",
      `cs=${csId}, metaCamp=${stripeSessionPre?.metadata?.campaign_id}, metaPayType=${stripeSessionPre?.metadata?.payment_type}`
    );

    // 4. Complete real Stripe Hosted Checkout in Chromium + wait for signed webhook persistence
    const successUrl = await completeStripeHostedCheckout(checkoutJson.url, donEmail, donSess.cookieList);
    const paymentRow = await waitFor(async () => {
      const { data } = await adminService
        .from("payments")
        .select("*")
        .eq("campaign_id", campLive.id)
        .eq("user_id", uDon.user.id)
        .eq("status", "succeeded")
        .maybeSingle();
      return data;
    }, 35000, 1000);
    if (!paymentRow) throw new Error("Timed out waiting for Stripe webhook payment persistence!");
    createdPaymentIds.push(paymentRow.id);

    const { data: distInitial } = await adminService
      .from("charity_distributions")
      .select("*")
      .eq("payment_id", paymentRow.id)
      .single();

    const { data: progInitial } = await adminService.rpc("get_campaign_funding_progress", {
      p_campaign_id: campLive.id,
    });

    const donSumAfterPay = await waitFor(async () => {
      const { data } = await adminService
        .from("impact_monthly_summaries")
        .select("*")
        .eq("user_id", uDon.user.id)
        .maybeSingle();
      return Number(data?.donation_points || 0) >= 5 ? data : null;
    }, 20000, 750);

    const refSumAfterPay = await waitFor(async () => {
      const { data } = await adminService
        .from("impact_monthly_summaries")
        .select("*")
        .eq("user_id", uRef.user.id)
        .maybeSingle();
      return Number(data?.referral_points || 0) >= 10 ? data : null;
    }, 20000, 750);

    record(
      "Real Stripe Checkout webhook persisted campaign payment, distribution, progress & +5/+10 points",
      paymentRow.campaign_id === campLive.id &&
        paymentRow.charity_id === charityId &&
        Number(paymentRow.amount) === 500 &&
        paymentRow.stripe_livemode === false &&
        paymentRow.is_mock === false &&
        paymentRow.settled_after_deadline === false &&
        Boolean(paymentRow.event_occurred_at) &&
        distInitial?.campaign_id === campLive.id &&
        Number(distInitial?.amount) === 500 &&
        Number(progInitial?.[0]?.net_raised_total) === 500 &&
        Number(progInitial?.[0]?.sandbox_net_raised) === 500 &&
        Number(progInitial?.[0]?.live_net_raised) === 0 &&
        Number(donSumAfterPay?.donation_points) === 5 &&
        Number(refSumAfterPay?.referral_points) === 10 &&
        !isVerifiedLiveFinancialContribution(paymentRow),
      `redirect=${successUrl.split("?")[0]}, payId=${paymentRow.id}, distAmt=${distInitial?.amount}, net=${progInitial?.[0]?.net_raised_total}, donPts=${donSumAfterPay?.donation_points}, refPts=${refSumAfterPay?.referral_points}`
    );

    // 5. Duplicate webhook protection (replay same checkout.session.completed event from Stripe API)
    const recentEvts = await stripe.events.list({
      type: "checkout.session.completed",
      limit: 10,
    });
    const replayEvt = (recentEvts?.data || []).find((ev) => ev?.data?.object?.id === csId) || null;
    let dupStatus = null;
    let dupBody = null;
    if (replayEvt) {
      const rawBody = JSON.stringify(replayEvt);
      const sig = stripe.webhooks.generateTestHeaderString({
        payload: rawBody,
        secret: STRIPE_WEBHOOK_SECRET,
      });
      const dupRes = await fetch(`${BASE_URL}/api/stripe/webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "stripe-signature": sig },
        body: rawBody,
      });
      dupStatus = dupRes.status;
      dupBody = await dupRes.json();
    }
    const { count: payCountAfterDup } = await adminService
      .from("payments")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campLive.id);
    const { data: donSumAfterDup } = await adminService
      .from("impact_monthly_summaries")
      .select("donation_points")
      .eq("user_id", uDon.user.id)
      .single();
    record(
      "Duplicate signed webhook delivery idempotently ignored (no double payment/points)",
      Boolean(replayEvt) && dupStatus === 200 && dupBody?.duplicate === true && payCountAfterDup === 1 && Number(donSumAfterDup?.donation_points) === 5,
      `evt=${replayEvt?.id}, status=${dupStatus}, dup=${dupBody?.duplicate}, payRows=${payCountAfterDup}, pts=${donSumAfterDup?.donation_points}`
    );

    // 6. Real Stripe ₹200 Partial Refund (20000 paise) -> Net ₹300, dist ₹300, Impact pts 5 -> 3
    const piId = paymentRow.stripe_payment_intent_id;
    const partRef = await stripe.refunds.create({ payment_intent: piId, amount: 20000 });
    const payAfterPart = await waitFor(async () => {
      const { data } = await adminService.from("payments").select("*").eq("id", paymentRow.id).single();
      return data?.status === "partially_refunded" ? data : null;
    }, 30000, 1000);
    await waitFor(async () => {
      const { data } = await adminService
        .from("impact_monthly_summaries")
        .select("donation_points")
        .eq("user_id", uDon.user.id)
        .single();
      return Number(data?.donation_points) === 3 ? data : null;
    }, 15000, 750);

    const { data: distAfterPart } = await adminService
      .from("charity_distributions")
      .select("*")
      .eq("payment_id", paymentRow.id)
      .single();
    const { data: progAfterPart } = await adminService.rpc("get_campaign_funding_progress", {
      p_campaign_id: campLive.id,
    });
    const { data: donSumAfterPart } = await adminService
      .from("impact_monthly_summaries")
      .select("donation_points")
      .eq("user_id", uDon.user.id)
      .single();
    record(
      "₹200 partial Stripe refund updates payment, distribution (₹300), progress (₹300) & Impact Score (5->3) cleanly",
      payAfterPart?.status === "partially_refunded" &&
        Number(payAfterPart?.refunded_amount) === 200 &&
        Number(distAfterPart?.amount) === 300 &&
        Number(progAfterPart?.[0]?.net_raised_total) === 300 &&
        Number(donSumAfterPart?.donation_points) === 3,
      `refund=${partRef.id}, refAmt=${payAfterPart?.refunded_amount}, distAmt=${distAfterPart?.amount}, prog=${progAfterPart?.[0]?.net_raised_total}, pts=${donSumAfterPart?.donation_points}`
    );

    // 7. Out-of-order stale lower partial refund event (₹100 = 10000 paise) must NOT regress ₹200 refund!
    const oooEventId = `evt_ooo_verify_${ts}`;
    syntheticWebhookEventIds.push(oooEventId);
    const oooEvt = {
      id: oooEventId,
      object: "event",
      api_version: "2023-10-16",
      created: Math.floor(Date.now() / 1000) - 300,
      livemode: false,
      type: "charge.refunded",
      data: {
        object: {
          id: `ch_ooo_${ts}`,
          object: "charge",
          amount: 50000,
          amount_refunded: 10000, // Stale smaller amount (₹100 < existing ₹200)
          currency: "inr",
          payment_intent: piId,
        },
      },
    };
    const oooRaw = JSON.stringify(oooEvt);
    const oooSig = stripe.webhooks.generateTestHeaderString({
      payload: oooRaw,
      secret: STRIPE_WEBHOOK_SECRET,
    });
    const oooRes = await fetch(`${BASE_URL}/api/stripe/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": oooSig },
      body: oooRaw,
    });
    const { data: payAfterOoo } = await adminService.from("payments").select("refunded_amount, status").eq("id", paymentRow.id).single();
    const { data: distAfterOoo } = await adminService.from("charity_distributions").select("amount").eq("payment_id", paymentRow.id).single();
    record(
      "Out-of-order stale ₹100 refund event cannot regress existing ₹200 refund or ₹300 distribution",
      oooRes.status === 200 && Number(payAfterOoo?.refunded_amount) === 200 && Number(distAfterOoo?.amount) === 300,
      `http=${oooRes.status}, refAmt=${payAfterOoo?.refunded_amount}, distAmt=${distAfterOoo?.amount}`
    );

    // 8. Concurrent refund RPC check + Full ₹300 remaining refund (₹500 total) + referral reversal
    const fullRef = await stripe.refunds.create({ payment_intent: piId, amount: 30000 });
    const payAfterFull = await waitFor(async () => {
      const { data } = await adminService.from("payments").select("*").eq("id", paymentRow.id).single();
      return data?.status === "refunded" ? data : null;
    }, 30000, 1000);
    await waitFor(async () => {
      const { data } = await adminService
        .from("impact_monthly_summaries")
        .select("referral_points")
        .eq("user_id", uRef.user.id)
        .single();
      return Number(data?.referral_points) === 0 ? data : null;
    }, 15000, 750);

    // Concurrent idempotent transactional refund calls on full ₹500
    const [cr1, cr2] = await Promise.all([
      adminService.rpc("reconcile_payment_refund_tx", { p_payment_id: paymentRow.id, p_refunded_amount: 500 }),
      adminService.rpc("reconcile_payment_refund_tx", { p_payment_id: paymentRow.id, p_refunded_amount: 500 }),
    ]);

    const { data: distAfterFull } = await adminService
      .from("charity_distributions")
      .select("*")
      .eq("payment_id", paymentRow.id)
      .single();
    const { data: progAfterFull } = await adminService.rpc("get_campaign_funding_progress", {
      p_campaign_id: campLive.id,
    });
    const { data: donSumAfterFull } = await adminService
      .from("impact_monthly_summaries")
      .select("donation_points")
      .eq("user_id", uDon.user.id)
      .single();
    const { data: refSumAfterFull } = await adminService
      .from("impact_monthly_summaries")
      .select("referral_points")
      .eq("user_id", uRef.user.id)
      .single();
    const { data: ledgerRows } = await adminService
      .from("scores")
      .select("activity_type, activity_status, points_awarded")
      .in("user_id", [uDon.user.id, uRef.user.id]);

    record(
      "Full ₹500 refund + concurrent lock cancels distribution, zeroes progress & reverses donor (0) & referrer (0) points",
      payAfterFull?.status === "refunded" &&
        Number(payAfterFull?.refunded_amount) === 500 &&
        distAfterFull?.distribution_status === "cancelled" &&
        Number(progAfterFull?.[0]?.net_raised_total) === 0 &&
        Number(donSumAfterFull?.donation_points) === 0 &&
        Number(refSumAfterFull?.referral_points) === 0 &&
        !cr1.error &&
        !cr2.error &&
        ledgerRows.some((l) => l.activity_status === "reversal" || Number(l.points_awarded) < 0),
      `fullRef=${fullRef.id}, dist=${distAfterFull?.distribution_status}, prog=${progAfterFull?.[0]?.net_raised_total}, donPts=${donSumAfterFull?.donation_points}, refPts=${refSumAfterFull?.referral_points}, ledgerEntries=${ledgerRows?.length}`
    );

    // 9. Settlement after campaign deadline flag (settled_after_deadline = true)
    const lateEvtId = `evt_late_settle_${ts}`;
    syntheticWebhookEventIds.push(lateEvtId);
    const lateEvt = {
      id: lateEvtId,
      object: "event",
      api_version: "2023-10-16",
      created: Math.floor(Date.now() / 1000), // AFTER campExpired.deadline_at!
      livemode: false,
      type: "checkout.session.completed",
      data: {
        object: {
          id: `cs_test_late_${ts}`,
          object: "checkout.session",
          mode: "payment",
          amount_total: 25000,
          currency: "inr",
          payment_status: "paid",
          payment_intent: `pi_late_${ts}`,
          metadata: {
            supabase_user_id: uDon.user.id,
            type: "one_time_donation",
            charity_id: charityId,
            campaign_id: campExpired.id,
            description: "Post-deadline settlement check",
          },
        },
      },
    };
    const lateRaw = JSON.stringify(lateEvt);
    const lateSig = stripe.webhooks.generateTestHeaderString({
      payload: lateRaw,
      secret: STRIPE_WEBHOOK_SECRET,
    });
    const lateRes = await fetch(`${BASE_URL}/api/stripe/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": lateSig },
      body: lateRaw,
    });
    const { data: latePay } = await adminService
      .from("payments")
      .select("id, settled_after_deadline, campaign_id, stripe_livemode")
      .eq("stripe_payment_intent_id", `pi_late_${ts}`)
      .maybeSingle();
    if (latePay?.id) createdPaymentIds.push(latePay.id);
    record(
      "Post-deadline webhook settlement flags settled_after_deadline=true and stays isolated from live financials",
      lateRes.status === 200 &&
        latePay?.campaign_id === campExpired.id &&
        latePay?.settled_after_deadline === true &&
        latePay?.stripe_livemode === false,
      `http=${lateRes.status}, settledAfterDeadline=${latePay?.settled_after_deadline}, livemode=${latePay?.stripe_livemode}`
    );
  } finally {
    // Cleanup temporary test objects cleanly
    if (createdPaymentIds.length > 0) {
      await adminService.from("charity_distributions").delete().in("payment_id", createdPaymentIds);
      await adminService.from("payments").delete().in("id", createdPaymentIds);
    }
    if (createdUserIds.length > 0) {
      await adminService.from("scores").delete().in("user_id", createdUserIds);
      await adminService.from("impact_monthly_summaries").delete().in("user_id", createdUserIds);
      await adminService.from("referrals").delete().in("referrer_id", createdUserIds);
      await adminService.from("referrals").delete().in("referred_user_id", createdUserIds);
      for (const uid of createdUserIds) {
        await adminService.auth.admin.deleteUser(uid).catch(() => {});
      }
    }
    if (syntheticWebhookEventIds.length > 0) {
      await adminService.from("stripe_webhook_events").delete().in("event_id", syntheticWebhookEventIds);
    }
    if (createdCampaignIds.length > 0) {
      await adminService.from("campaigns").delete().in("id", createdCampaignIds);
    }
    for (const cid of createdCustomerIds) {
      await stripe.customers.del(cid).catch(() => {});
    }
  }

  const passed = checks.filter((c) => c.passed).length;
  console.log(`\nSECTION 4 SUMMARY: ${passed}/${checks.length} CHECKS PASSED`);
  if (passed !== checks.length) process.exit(1);
}

run().catch((err) => {
  console.error("Fatal Stripe Campaign Staging Verification error:", err);
  process.exit(1);
});
