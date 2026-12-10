/**
 * Live Staging + Stripe Sandbox Verification for Tasks 1, 2, 3, and 4:
 *  - Task 1: Real Stripe Sandbox PaymentIntent -> ₹200 Partial Refund -> verify charity_distributions.amount === 300
 *            atomically when payments.status flips to partially_refunded, plus ₹300 full refund -> cancelled & ledger reconciled.
 *  - Task 2: Audit recurring billing cycles & invoices for donor.staging (exact 3 cycles = 15 pts in 2026-12).
 *  - Task 3: Confirm admin stats excludes sandbox & unclassified NULL historical rows from verifiedCollectedInr.
 *  - Task 4: Verify Next.js POST /api/ml/viability against live FastAPI with ML_API_KEY (Admin=200, Donor=403, Unauth=401).
 */
process.env.EMAIL_MOCK_MODE = "true";
process.env.NODE_ENV = "test";

import fs from "node:fs";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import dotenv from "dotenv";
import Stripe from "stripe";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { processStripeWebhookEvent } from "../services/webhookService.js";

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
const NEXT_URL = process.env.SIGNOFF_NEXT_URL || "http://127.0.0.1:3001";

if (!SUPABASE_URL.includes("wdaergsaridjapfqxrdh")) {
  throw new Error("SAFETY ABORT: Must target Fundora-Staging (wdaergsaridjapfqxrdh)");
}
if (!STRIPE_SECRET_KEY.startsWith("sk_test_")) {
  throw new Error("SAFETY ABORT: Require Stripe sk_test_ sandbox key");
}

const stripe = new Stripe(STRIPE_SECRET_KEY, { apiVersion: "2023-10-16" });
const adminService = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const D1_ID = "8309bb0e-5045-457b-b7a2-af7b52bfd10d";
const ACRES_ID = "ba1a2c35-60da-46b7-9da9-297f56187b75";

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

async function main() {
  console.log("=== LIVE STAGING VERIFICATION (TASKS 1-4) ===");
  const ephPass = crypto.randomBytes(16).toString("hex") + "A1!";
  const ts = Date.now();

  // -------------------------------------------------------------------------
  // TASK 2 CHECK: Exact 3 qualifying recurring billing cycles in 2026-12 for donor.staging
  // -------------------------------------------------------------------------
  const { data: recPayments } = await adminService
    .from("payments")
    .select("id, amount, status, stripe_invoice_id, stripe_livemode, created_at")
    .eq("user_id", D1_ID)
    .eq("payment_type", "subscription")
    .order("created_at", { ascending: true });
  const { data: recScores } = await adminService
    .from("scores")
    .select("id, source_reference, points_awarded, period_month, activity_status")
    .eq("user_id", D1_ID)
    .eq("activity_type", "recurring_giving")
    .order("created_at", { ascending: true });

  assert.equal((recPayments || []).length, 3, "Expected 3 recurring payments for donor.staging");
  assert.equal((recScores || []).length, 3, "Expected 3 recurring ledger rows (no duplicates)");
  for (const s of recScores) {
    assert.equal(s.period_month, "2026-12", "All cycles must map to 2026-12");
    assert.equal(s.points_awarded, 5, "Each cycle awards 5 pts");
  }
  const uniqueSources = new Set(recScores.map((s) => s.source_reference));
  assert.equal(uniqueSources.size, 3, "Every recurring point award maps to a unique payment source");
  console.log("[PASS] Task 2: Verified 3 distinct recurring invoices/payments = 15 pts in 2026-12, zero duplicates.");

  // -------------------------------------------------------------------------
  // TASK 1 CHECK: Fresh Stripe Sandbox PaymentIntent -> Partial Refund ₹200 -> Dist immediately ₹300
  // -------------------------------------------------------------------------
  const { data: createdUser, error: createErr } = await adminService.auth.admin.createUser({
    email: `refund.verify.${ts}@fundora-staging.test`,
    password: ephPass,
    email_confirm: true,
    user_metadata: { full_name: "Refund Race Verifier" },
  });
  if (createErr) throw createErr;
  const tempUserId = createdUser.user.id;

  const pi = await stripe.paymentIntents.create({
    amount: 50000,
    currency: "inr",
    confirm: true,
    payment_method: "pm_card_visa",
    automatic_payment_methods: { enabled: true, allow_redirects: "never" },
    metadata: {
      payment_type: "one_time_donation",
      supabase_user_id: tempUserId,
      charity_id: ACRES_ID,
    },
  });
  assert.equal(pi.status, "succeeded");

  await processStripeWebhookEvent(
    {
      id: `evt_live_cs_succ_${ts}`,
      type: "checkout.session.completed",
      livemode: false,
      data: {
        object: {
          id: `cs_live_signoff_${ts}`,
          mode: "payment",
          payment_status: "paid",
          payment_intent: pi.id,
          amount_total: 50000,
          currency: "inr",
          metadata: {
            payment_type: "one_time_donation",
            supabase_user_id: tempUserId,
            charity_id: ACRES_ID,
          },
        },
      },
    },
    { supabase: adminService, stripe }
  );

  const { data: tempPayInit } = await adminService
    .from("payments")
    .select("id, status, amount")
    .eq("stripe_payment_intent_id", pi.id)
    .single();
  const { data: tempDistInit } = await adminService
    .from("charity_distributions")
    .select("id, amount, distribution_status")
    .eq("payment_id", tempPayInit.id)
    .single();
  assert.equal(tempPayInit.status, "succeeded");
  assert.equal(tempDistInit.amount, 500);

  // Execute real Stripe partial refund ₹200
  const partRefund = await stripe.refunds.create({ payment_intent: pi.id, amount: 20000 });
  const piCharge = await stripe.charges.retrieve(pi.latest_charge);
  await processStripeWebhookEvent(
    {
      id: `evt_live_ref_part_${ts}`,
      type: "charge.refunded",
      livemode: false,
      data: { object: piCharge },
    },
    { supabase: adminService, stripe }
  );

  // Immediate read without sleeps or retries — fixed ordering guarantees consistency immediately
  const { data: tempPayPart } = await adminService.from("payments").select("*").eq("id", tempPayInit.id).single();
  const { data: tempDistPart } = await adminService
    .from("charity_distributions")
    .select("amount, distribution_status")
    .eq("payment_id", tempPayInit.id)
    .single();
  const { data: tempSumPart } = await adminService
    .from("impact_monthly_summaries")
    .select("donation_points, total_points")
    .eq("user_id", tempUserId)
    .eq("period_month", "2026-12")
    .single();

  assert.equal(tempPayPart.status, "partially_refunded");
  assert.equal(tempPayPart.refunded_amount, 200);
  assert.equal(tempDistPart.amount, 300, "Distribution amount must equal ₹300 immediately when payment flips");
  assert.equal(tempSumPart.donation_points, 3);
  console.log(`[PASS] Task 1 (Part Refund ${partRefund.id}): net=₹300, distAmt=₹300, donPts=5->3 on first read.`);

  // Full refund remaining ₹300
  const fullRefund = await stripe.refunds.create({ payment_intent: pi.id, amount: 30000 });
  const piChargeFull = await stripe.charges.retrieve(pi.latest_charge);
  await processStripeWebhookEvent(
    {
      id: `evt_live_ref_full_${ts}`,
      type: "charge.refunded",
      livemode: false,
      data: { object: piChargeFull },
    },
    { supabase: adminService, stripe }
  );

  const { data: tempPayFull } = await adminService.from("payments").select("*").eq("id", tempPayInit.id).single();
  const { data: tempDistFull } = await adminService
    .from("charity_distributions")
    .select("distribution_status")
    .eq("payment_id", tempPayInit.id)
    .single();
  const { data: tempSumFull } = await adminService
    .from("impact_monthly_summaries")
    .select("donation_points")
    .eq("user_id", tempUserId)
    .eq("period_month", "2026-12")
    .single();

  assert.equal(tempPayFull.status, "refunded");
  assert.equal(tempDistFull.distribution_status, "cancelled");
  assert.equal(tempSumFull.donation_points, 0);
  console.log(`[PASS] Task 1 (Full Refund ${fullRefund.id}): net=₹0, dist=cancelled, donPts=3->0.`);

  // Clean synthetic payment/dist/summary and exclude temporary profile from active leaderboards
  await adminService.from("charity_distributions").delete().eq("payment_id", tempPayInit.id);
  await adminService.from("payments").delete().eq("id", tempPayInit.id);
  await adminService.from("impact_monthly_summaries").delete().eq("user_id", tempUserId);
  await adminService.from("stripe_webhook_events").delete().in("stripe_event_id", [
    `evt_live_cs_succ_${ts}`,
    `evt_live_ref_part_${ts}`,
    `evt_live_ref_full_${ts}`,
  ]);
  await adminService.from("profiles").update({ account_status: "deleted", full_name: "[TEST_CLEANED]" }).eq("id", tempUserId);

  // -------------------------------------------------------------------------
  // TASKS 3 & 4 CHECK VIA LIVE NEXT.JS + FASTAPI (Ephemeral auth accounts)
  // -------------------------------------------------------------------------
  const ephAdminEmail = `admin.eph.${ts}@fundora-staging.test`;
  const ephDonorEmail = `donor.eph.${ts}@fundora-staging.test`;
  const { data: ephAdmin } = await adminService.auth.admin.createUser({
    email: ephAdminEmail,
    password: ephPass,
    email_confirm: true,
    user_metadata: { full_name: "Ephemeral Admin Verifier" },
  });
  const { data: ephDonor } = await adminService.auth.admin.createUser({
    email: ephDonorEmail,
    password: ephPass,
    email_confirm: true,
    user_metadata: { full_name: "Ephemeral Donor Verifier" },
  });
  await adminService.from("profiles").update({ role: "admin" }).eq("id", ephAdmin.user.id);

  try {
    const d1Cookie = await cookieFor(ephDonorEmail, ephPass);
    const adminCookie = await cookieFor(ephAdminEmail, ephPass);

    const statsJson = await (await fetch(`${NEXT_URL}/api/admin/stats`, { headers: { Cookie: adminCookie } })).json();
    assert.equal(statsJson.stats.verifiedCollectedInr, 0, "Sandbox/unclassified staging payments must NOT enter verifiedCollectedInr");
    console.log(`[PASS] Task 3: Admin stats verifiedCollectedInr=${statsJson.stats.verifiedCollectedInr}, sandboxCollectedInr=${statsJson.stats.sandboxCollectedInr}.`);

    const mlPayload = {
      campaign_id: "SIGNOFF_BRIDGE_TEST",
      title: "Bridge Auth Test",
      description: "Verifying authenticated Next.js -> FastAPI ML bridge with X-ML-API-Key.",
      goal: 5000,
      category: "Medical",
      country: "US",
      launch_date: "2026-09-01T10:00:00Z",
      donations: [],
    };

    const unauthMl = await fetch(`${NEXT_URL}/api/ml/viability`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(mlPayload),
    });
    const donorMl = await fetch(`${NEXT_URL}/api/ml/viability`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: d1Cookie },
      body: JSON.stringify(mlPayload),
    });
    const adminMl = await fetch(`${NEXT_URL}/api/ml/viability`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify(mlPayload),
    });
    const adminMlBody = await adminMl.json();

    assert.equal(unauthMl.status, 401);
    assert.equal(donorMl.status, 403);
    assert.equal(adminMl.status, 200);
    assert.equal(typeof adminMlBody.viability_score, "number");
    console.log(`[PASS] Task 4: /api/ml/viability Unauth=${unauthMl.status}, Donor=${donorMl.status}, Admin=${adminMl.status} (score=${adminMlBody.viability_score}).`);
  } finally {
    await adminService.from("profiles").delete().in("id", [ephAdmin.user.id, ephDonor.user.id]);
    await adminService.auth.admin.deleteUser(ephAdmin.user.id);
    await adminService.auth.admin.deleteUser(ephDonor.user.id);
  }

  console.log("=== ALL LIVE STAGING TASKS 1-4 VERIFIED ===");
}

main().catch((err) => {
  console.error("LIVE VERIFICATION FAILED:", err);
  process.exit(1);
});
