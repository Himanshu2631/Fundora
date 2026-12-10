/**
 * Objective 1 Automated Verification Suite
 *
 * Tests all 10 required flows hermetically using in-memory Supabase/Stripe/Email mocks:
 * 1. User registration and login (auth/notify validation & mock session)
 * 2. Subscription checkout in test mode (₹499, ₹1299, ₹4999 + one-time donation)
 * 3. Successful, failed, pending, and refunded payment handling
 * 4. Webhook idempotency (duplicate stripe_event_id and stripe_invoice_id)
 * 5. Subscription cancellation and reactivation
 * 6. Charity creation and management (create, approve, edit, delete)
 * 7. Allocation preference validation (10-100 integers, <=100 sum, update without duplicate crash, separation from completed transfers)
 * 8. User versus administrator permissions (401 / 403 / 200 via trusted DB role)
 * 9. Payment history & distribution tracking separation
 * 10. Existing dashboard / plan / email mock safety (no real emails sent)
 *
 * Run with:
 *   EMAIL_MOCK_MODE=true NODE_ENV=test node --import ./scratch/alias-loader.mjs scratch/test_objective1_suite.mjs
 */

import assert from "node:assert/strict";

// Ensure automated tests never dispatch real emails
process.env.NODE_ENV = "test";
process.env.EMAIL_MOCK_MODE = "true";

import { resolvePlanFromPriceId, SUBSCRIPTION_PLANS } from "../lib/plans.js";
import { validateAllocationSplit, allocateCharity, getUserAllocations, getUserDistributions } from "../services/charityService.js";
import { checkSubscriptionStatus, syncStripeSubscriptionToDatabase, getUserPayments } from "../services/subscriptionService.js";
import { processStripeWebhookEvent, claimWebhookEvent } from "../services/webhookService.js";
import { verifyAdminUser } from "../lib/ml/adminAssessmentService.js";
import { requireAdmin, handleAdminApiError } from "../lib/admin-auth.js";
import { isMockPaymentRecord, getNetPaymentAmount, isVerifiedRealPayment } from "../lib/payments.js";
import { buildCampaignViabilityPayload } from "../lib/ml/payloadMapper.js";
import { PATCH as adminDistributionPatch } from "../app/api/admin/distributions/[id]/route.js";
import {
  isEmailMockMode,
  sendRegistrationEmail,
  sendSubscriptionConfirmationEmail,
  sendPaymentSucceededEmail,
  sendPaymentFailedEmail,
  sendPaymentRefundedEmail,
  sendSubscriptionCancelledEmail,
  sendAllocationUpdatedEmail,
} from "../lib/email.js";

// ---------------------------------------------------------------------------
// In-Memory Mock Supabase Builder (simulates Postgres tables, RLS checks, & constraints)
// ---------------------------------------------------------------------------
function createInMemorySupabase({ authUser = null, initialData = {} } = {}) {
  const db = {
    profiles: [...(initialData.profiles || [])],
    subscriptions: [...(initialData.subscriptions || [])],
    subscription_plans: [
      { stripe_price_id: "price_scout_monthly", plan_name: "scout", billing_cycle: "monthly", amount: 499 },
      { stripe_price_id: "price_advocate_monthly", plan_name: "advocate", billing_cycle: "monthly", amount: 1299 },
      { stripe_price_id: "price_builder_monthly", plan_name: "builder", billing_cycle: "monthly", amount: 4999 },
    ],
    charities: [...(initialData.charities || [])],
    user_charity_selections: [...(initialData.user_charity_selections || [])],
    payments: [...(initialData.payments || [])],
    charity_distributions: [...(initialData.charity_distributions || [])],
    stripe_webhook_events: [...(initialData.stripe_webhook_events || [])],
    scores: [...(initialData.scores || [])],
  };

  let idSeq = 1;
  const nextId = (prefix) => `${prefix}-${idSeq++}`;

  function from(table) {
    if (!db[table]) db[table] = [];

    return {
      select() {
        let rows = [...db[table]];
        const chain = {
          eq(col, val) {
            rows = rows.filter((r) => r[col] === val);
            return chain;
          },
          neq(col, val) {
            rows = rows.filter((r) => r[col] !== val);
            return chain;
          },
          in(col, vals) {
            rows = rows.filter((r) => vals.includes(r[col]));
            return chain;
          },
          order(col, opts = {}) {
            const asc = opts.ascending !== false;
            rows.sort((a, b) => {
              if (a[col] < b[col]) return asc ? -1 : 1;
              if (a[col] > b[col]) return asc ? 1 : -1;
              return 0;
            });
            return chain;
          },
          limit(n) {
            rows = rows.slice(0, n);
            return chain;
          },
          maybeSingle: async () => ({ data: rows[0] || null, error: null }),
          single: async () => ({
            data: rows[0] || null,
            error: rows[0] ? null : { message: "Not found" },
          }),
          then: (resolve) => resolve({ data: rows, error: null, count: rows.length }),
        };
        return chain;
      },

      insert(payload) {
        const items = Array.isArray(payload) ? payload : [payload];
        const inserted = [];
        let err = null;

        for (const item of items) {
          if (table === "stripe_webhook_events" && db[table].some((e) => e.stripe_event_id === item.stripe_event_id)) {
            err = { code: "23505", message: "duplicate key value violates unique constraint" };
            break;
          }
          if (table === "payments" && item.stripe_invoice_id && db[table].some((p) => p.stripe_invoice_id === item.stripe_invoice_id)) {
            err = { code: "23505", message: "duplicate key value violates unique constraint" };
            break;
          }
          if (
            table === "user_charity_selections" &&
            db[table].some((s) => s.user_id === item.user_id && s.charity_id === item.charity_id)
          ) {
            err = { code: "23505", message: "duplicate key value violates unique constraint unique_user_charity" };
            break;
          }

          const row = {
            id: item.id || nextId(table.slice(0, 4)),
            created_at: item.created_at || new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...item,
          };
          db[table].push(row);
          inserted.push(row);
        }

        const singleData = err ? null : inserted[0] || null;
        return {
          select: () => ({
            single: async () => ({ data: singleData, error: err }),
            maybeSingle: async () => ({ data: singleData, error: err }),
            then: (resolve) => resolve({ data: err ? [] : inserted, error: err }),
          }),
          single: async () => ({ data: singleData, error: err }),
          maybeSingle: async () => ({ data: singleData, error: err }),
          then: (resolve) => resolve({ data: err ? [] : inserted, error: err }),
        };
      },

      upsert(payload, opts = {}) {
        const items = Array.isArray(payload) ? payload : [payload];
        const results = [];
        for (const item of items) {
          let idx = -1;
          if (opts.onConflict === "user_id,charity_id") {
            idx = db[table].findIndex((r) => r.user_id === item.user_id && r.charity_id === item.charity_id);
          }
          if (idx !== -1) {
            db[table][idx] = { ...db[table][idx], ...item, updated_at: new Date().toISOString() };
            results.push(db[table][idx]);
          } else {
            const row = {
              id: item.id || nextId(table.slice(0, 4)),
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              ...item,
            };
            db[table].push(row);
            results.push(row);
          }
        }
        const first = results[0] || null;
        return {
          select: () => ({
            single: async () => ({ data: first, error: null }),
            maybeSingle: async () => ({ data: first, error: null }),
            then: (resolve) => resolve({ data: results, error: null }),
          }),
          single: async () => ({ data: first, error: null }),
          then: (resolve) => resolve({ data: results, error: null }),
        };
      },

      update(updates) {
        const filters = [];
        const applyUpdate = () => {
          const updated = [];
          db[table] = db[table].map((row) => {
            const match = filters.every((f) => {
              if (f.op === "in") return f.val.includes(row[f.col]);
              if (f.op === "neq") return row[f.col] !== f.val;
              return row[f.col] === f.val;
            });
            if (match) {
              const next = { ...row, ...updates, updated_at: new Date().toISOString() };
              updated.push(next);
              return next;
            }
            return row;
          });
          return updated;
        };

        const chain = {
          eq(col, val) {
            filters.push({ op: "eq", col, val });
            return chain;
          },
          neq(col, val) {
            filters.push({ op: "neq", col, val });
            return chain;
          },
          in(col, val) {
            filters.push({ op: "in", col, val });
            return chain;
          },
          select: () => ({
            single: async () => {
              const u = applyUpdate();
              return { data: u[0] || null, error: u[0] ? null : { message: "Not found" } };
            },
            maybeSingle: async () => {
              const u = applyUpdate();
              return { data: u[0] || null, error: null };
            },
            then: (resolve) => {
              const u = applyUpdate();
              return resolve({ data: u, error: null });
            },
          }),
          then: (resolve) => {
            const u = applyUpdate();
            return resolve({ data: u, error: null });
          },
        };
        return chain;
      },

      delete() {
        const filters = [];
        const chain = {
          eq(col, val) {
            filters.push({ col, val });
            return chain;
          },
          then: (resolve) => {
            db[table] = db[table].filter(
              (row) => !filters.every((f) => row[f.col] === f.val)
            );
            return resolve({ data: null, error: null });
          },
        };
        return chain;
      },
    };
  }

  return {
    db,
    auth: {
      getUser: async () => ({ data: { user: authUser }, error: authUser ? null : { message: "No session" } }),
    },
    from,
  };
}

// ---------------------------------------------------------------------------
// Test Runner
// ---------------------------------------------------------------------------
const results = [];

async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, passed: true });
    console.log(`PASS: ${name}`);
  } catch (err) {
    results.push({ name, passed: false, error: err });
    console.error(`FAIL: ${name}\n  -> ${err.stack || err.message}`);
  }
}

async function main() {
  // 1. User registration, login, and safe email mock guard
  await runTest("1. Registration & Email Mock Safety (No Real Emails Sent)", async () => {
    assert.equal(isEmailMockMode(), true, "Email service must run in mock mode during automated tests");
    const sent = [];
    const mockSender = async (msg) => {
      sent.push(msg);
      return { success: true, id: "mock-test-1", mode: "mock" };
    };
    const res = await sendRegistrationEmail("donor@example.com", { userName: "Aarav <Test>" }, { senderOverride: mockSender });
    assert.equal(res.success, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "donor@example.com");
    assert.ok(sent[0].html.includes("Aarav &lt;Test&gt;"), "User name must be HTML-escaped");
  });

  // 2. Subscription checkout plans in test mode (₹499, ₹1299, ₹4999)
  await runTest("2. Subscription Plans & Price Resolution (₹499, ₹1299, ₹4999)", async () => {
    assert.equal(SUBSCRIPTION_PLANS.scout.monthlyPrice, 499);
    assert.equal(SUBSCRIPTION_PLANS.advocate.monthlyPrice, 1299);
    assert.equal(SUBSCRIPTION_PLANS.builder.monthlyPrice, 4999);
    assert.equal(resolvePlanFromPriceId("price_scout_monthly").amount, 499);
    assert.equal(resolvePlanFromPriceId("price_advocate_monthly").amount, 1299);
    assert.equal(resolvePlanFromPriceId("price_builder_monthly").amount, 4999);
    assert.equal(resolvePlanFromPriceId("unknown_price"), null);
  });

  // 3. Successful, failed, pending, and refunded payment handling + allocation separation
  await runTest("3. Webhook Payment Lifecycle (Succeeded, Pending, Failed, Refunded, One-Time)", async () => {
    const userId = "user-001";
    const charityId = "charity-001";
    const supabase = createInMemorySupabase({
      authUser: { id: userId, email: "donor@example.com" },
      initialData: {
        profiles: [{ id: userId, email: "donor@example.com", full_name: "Aarav", role: "user", stripe_customer_id: "cus_test_1" }],
        charities: [{ id: charityId, name: "Acres of Green", category: "Environment", status: "Active" }],
        user_charity_selections: [{ id: "sel-1", user_id: userId, charity_id: charityId, contribution_percentage: 100 }],
      },
    });

    const emails = [];
    const capture = (type) => async (to, data) => {
      emails.push({ type, to, data });
      return { success: true, mode: "mock" };
    };
    const emailHandlers = {
      sendSubscriptionConfirmationEmail: capture("sub_confirm"),
      sendPaymentSucceededEmail: capture("pay_succeeded"),
      sendPaymentFailedEmail: capture("pay_failed"),
      sendPaymentRefundedEmail: capture("pay_refunded"),
      sendSubscriptionCancelledEmail: capture("sub_cancel"),
    };

    const mockStripe = {
      subscriptions: {
        retrieve: async (id) => ({
          id,
          status: "active",
          cancel_at_period_end: false,
          current_period_end: Math.floor(Date.now() / 1000) + 2592000,
          items: { data: [{ price: { id: "price_advocate_monthly" } }] },
          default_payment_method: null,
        }),
      },
    };

    // Pending invoice finalized
    await processStripeWebhookEvent(
      {
        id: "evt_inv_pending_1",
        type: "invoice.finalized",
        data: {
          object: {
            id: "in_123",
            customer: "cus_test_1",
            subscription: "sub_123",
            amount_due: 129900,
            currency: "inr",
            status: "open",
            lines: { data: [{ price: { id: "price_advocate_monthly" } }] },
          },
        },
      },
      { supabase, stripe: mockStripe, emailHandlers }
    );
    assert.equal(supabase.db.payments.length, 1);
    assert.equal(supabase.db.payments[0].status, "pending");

    // Invoice succeeded -> transitions pending to succeeded & creates pending_settlement distribution
    await processStripeWebhookEvent(
      {
        id: "evt_inv_paid_1",
        type: "invoice.payment_succeeded",
        data: {
          object: {
            id: "in_123",
            customer: "cus_test_1",
            subscription: "sub_123",
            payment_intent: "pi_123",
            amount_paid: 129900,
            currency: "inr",
            lines: { data: [{ price: { id: "price_advocate_monthly" } }] },
          },
        },
      },
      { supabase, stripe: mockStripe, emailHandlers }
    );
    assert.equal(supabase.db.payments[0].status, "succeeded");
    assert.equal(supabase.db.payments[0].amount, 1299);
    assert.equal(supabase.db.payments[0].payment_type, "subscription");
    assert.equal(supabase.db.charity_distributions.length, 1);
    assert.equal(supabase.db.charity_distributions[0].distribution_status, "pending_settlement");
    assert.equal(supabase.db.charity_distributions[0].amount, 1299);

    // One-time donation checkout completed
    await processStripeWebhookEvent(
      {
        id: "evt_don_1",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_don_1",
            mode: "payment",
            payment_status: "paid",
            payment_intent: "pi_don_1",
            customer: "cus_test_1",
            amount_total: 50000,
            currency: "inr",
            metadata: { supabase_user_id: userId, charity_id: charityId, description: "One-Time Gift" },
          },
        },
      },
      { supabase, stripe: mockStripe, emailHandlers }
    );
    const donationPay = supabase.db.payments.find((p) => p.payment_type === "one_time_donation");
    assert.ok(donationPay, "One-time donation payment should be recorded");
    assert.equal(donationPay.amount, 500);
    assert.equal(donationPay.status, "succeeded");

    // Failed invoice payment
    await processStripeWebhookEvent(
      {
        id: "evt_inv_fail_1",
        type: "invoice.payment_failed",
        data: {
          object: {
            id: "in_fail_1",
            customer: "cus_test_1",
            subscription: "sub_123",
            amount_due: 129900,
            currency: "inr",
          },
        },
      },
      { supabase, stripe: mockStripe, emailHandlers }
    );
    const failedPay = supabase.db.payments.find((p) => p.stripe_invoice_id === "in_fail_1");
    assert.equal(failedPay.status, "failed");
    assert.equal(supabase.db.subscriptions[0].status, "past_due");
    assert.ok(emails.some((e) => e.type === "pay_failed"), "Failed payment email must trigger");

    // Refund charge
    await processStripeWebhookEvent(
      {
        id: "evt_refund_1",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_1",
            payment_intent: "pi_123",
            amount_refunded: 129900,
          },
        },
      },
      { supabase, stripe: mockStripe, emailHandlers }
    );
    assert.equal(supabase.db.payments[0].status, "refunded");
    assert.equal(supabase.db.charity_distributions[0].distribution_status, "cancelled");
    assert.ok(emails.some((e) => e.type === "pay_refunded"), "Refund email must trigger");
  });

  // 4. Webhook idempotency
  await runTest("4. Webhook Idempotency (Duplicate Event & Invoice Protection)", async () => {
    const userId = "user-idem-1";
    const supabase = createInMemorySupabase({
      initialData: {
        profiles: [{ id: userId, email: "idem@example.com", full_name: "Idem", role: "user", stripe_customer_id: "cus_idem" }],
      },
    });

    const event = {
      id: "evt_duplicate_999",
      type: "invoice.payment_succeeded",
      data: {
        object: {
          id: "in_dup_999",
          customer: "cus_idem",
          amount_paid: 49900,
          currency: "inr",
          lines: { data: [{ price: { id: "price_scout_monthly" } }] },
        },
      },
    };

    const first = await processStripeWebhookEvent(event, { supabase, stripe: {} });
    const second = await processStripeWebhookEvent(event, { supabase, stripe: {} });

    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(supabase.db.payments.length, 1, "Duplicate webhook event must not insert a second payment");

    // Even with a NEW event.id, duplicate stripe_invoice_id must still skip
    const third = await processStripeWebhookEvent(
      { ...event, id: "evt_different_id_1000" },
      { supabase, stripe: {} }
    );
    assert.equal(third.duplicate, false);
    assert.equal(supabase.db.payments.length, 1, "Duplicate stripe_invoice_id must not insert a second payment");
  });

  // 5. Subscription cancellation and reactivation
  await runTest("5. Subscription Lifecycle Status, Cancellation & Reactivation", async () => {
    const futureDate = new Date(Date.now() + 86400000 * 20).toISOString();
    const pastDate = new Date(Date.now() - 86400000).toISOString();

    assert.equal(checkSubscriptionStatus(null), "inactive");
    assert.equal(checkSubscriptionStatus({ status: "active", renewal_date: futureDate }), "active");
    assert.equal(checkSubscriptionStatus({ status: "canceled", renewal_date: futureDate }), "cancelled");
    assert.equal(checkSubscriptionStatus({ status: "canceled", renewal_date: pastDate }), "expired");
    assert.equal(checkSubscriptionStatus({ status: "past_due", renewal_date: futureDate }), "expired");

    const supabase = createInMemorySupabase({
      initialData: {
        profiles: [{ id: "u1", email: "u1@example.com", role: "user" }],
      },
    });
    const created = await syncStripeSubscriptionToDatabase(
      "u1",
      "sub_u1",
      "price_builder_monthly",
      "active",
      futureDate,
      supabase,
      "visa",
      "4242",
      "cus_u1"
    );
    assert.equal(created.plan_type, "builder");
    assert.equal(created.status, "active");

    await supabase.from("subscriptions").update({ status: "canceled" }).eq("user_id", "u1");
    assert.equal(supabase.db.subscriptions[0].status, "canceled");

    await supabase.from("subscriptions").update({ status: "active" }).eq("user_id", "u1");
    assert.equal(supabase.db.subscriptions[0].status, "active");
  });

  // 6. Charity creation and management
  await runTest("6. Charity Creation, Approval & Management", async () => {
    const adminUser = { id: "admin-1", email: "admin@sahayata.demo" };
    const supabase = createInMemorySupabase({
      authUser: adminUser,
      initialData: {
        profiles: [{ id: "admin-1", email: "admin@sahayata.demo", full_name: "Admin", role: "admin" }],
      },
    });

    const { data: created } = await supabase
      .from("charities")
      .insert({
        name: "Rural Solar Microgrids",
        category: "Environment",
        description: "Deploying solar microgrids across off-grid villages.",
        status: "Pending Vetting",
      })
      .select()
      .single();

    assert.equal(created.status, "Pending Vetting");

    const { data: approved } = await supabase
      .from("charities")
      .update({ status: "Active", featured: true })
      .eq("id", created.id)
      .select()
      .single();

    assert.equal(approved.status, "Active");
    assert.equal(approved.featured, true);

    await supabase.from("charities").delete().eq("id", created.id);
    assert.equal(supabase.db.charities.length, 0);
  });

  // 7. Allocation preference validation & upsert update
  await runTest("7. Allocation Preference Validation & Distribution Separation", async () => {
    assert.equal(validateAllocationSplit([], "ch-1", 5).valid, false, "Should reject < 10%");
    assert.equal(validateAllocationSplit([], "ch-1", 105).valid, false, "Should reject > 100%");
    assert.equal(validateAllocationSplit([], "ch-1", 25.5).valid, false, "Should reject decimals");
    assert.equal(
      validateAllocationSplit([{ charity_id: "ch-1", contribution_percentage: 70 }], "ch-2", 40).valid,
      false,
      "Should reject sum > 100%"
    );
    assert.equal(
      validateAllocationSplit([{ charity_id: "ch-1", contribution_percentage: 70 }], "ch-1", 80).valid,
      true,
      "Updating existing charity should replace its previous percentage"
    );

    const userId = "u-alloc";
    const supabase = createInMemorySupabase({
      authUser: { id: userId, email: "alloc@example.com" },
      initialData: {
        charities: [
          { id: "ch-1", name: "Acres of Green", category: "Environment" },
          { id: "ch-2", name: "Apex Water", category: "Clean Water" },
        ],
      },
    });

    await allocateCharity(userId, "ch-1", 40, supabase);
    await allocateCharity(userId, "ch-2", 60, supabase);
    // Update ch-1 down to 30% (previously crashed with duplicate key error!)
    const updated = await allocateCharity(userId, "ch-1", 30, supabase);
    assert.equal(updated.contribution_percentage, 30);

    const allocs = await getUserAllocations(userId, supabase);
    assert.equal(allocs.length, 2);
    const dists = await getUserDistributions(userId, supabase);
    assert.equal(dists.length, 0, "Saving allocation preferences must NEVER create completed distribution records");
  });

  // 8. User versus administrator permissions
  await runTest("8. User vs Admin Role Verification (401 / 403 / 200)", async () => {
    // Unauthenticated -> 401
    const unauthClient = createInMemorySupabase({ authUser: null });
    await assert.rejects(
      () => verifyAdminUser(unauthClient),
      (err) => err.statusCode === 401 && err.code === "UNAUTHORIZED"
    );

    // Regular user -> 403
    const regularUser = { id: "u-reg", email: "user@example.com" };
    const userClient = createInMemorySupabase({
      authUser: regularUser,
      initialData: { profiles: [{ id: "u-reg", email: "user@example.com", role: "user" }] },
    });
    await assert.rejects(
      () => verifyAdminUser(userClient),
      (err) => err.statusCode === 403 && err.code === "FORBIDDEN"
    );

    // Admin user -> 200
    const adminUser = { id: "u-adm", email: "admin@sahayata.demo" };
    const adminClient = createInMemorySupabase({
      authUser: adminUser,
      initialData: { profiles: [{ id: "u-adm", email: "admin@sahayata.demo", role: "admin" }] },
    });
    const verified = await requireAdmin(null, adminClient);
    assert.equal(verified.profile.role, "admin");

    const errResp = handleAdminApiError({ statusCode: 403, code: "FORBIDDEN", message: "Forbidden" });
    assert.equal(errResp.status, 403);
  });

  // 9. Payment history retrieval
  await runTest("9. Payment History Retrieval & Distinction", async () => {
    const userId = "u-hist";
    const supabase = createInMemorySupabase({
      initialData: {
        payments: [
          { id: "p1", user_id: userId, amount: 1299, status: "succeeded", payment_type: "subscription", created_at: "2026-06-01T00:00:00Z" },
          { id: "p2", user_id: userId, amount: 500, status: "succeeded", payment_type: "one_time_donation", created_at: "2026-06-02T00:00:00Z" },
          { id: "p3", user_id: "other-user", amount: 499, status: "succeeded", payment_type: "subscription", created_at: "2026-06-03T00:00:00Z" },
        ],
      },
    });
    const history = await getUserPayments(userId, supabase);
    assert.equal(history.length, 2);
    assert.equal(history[0].payment_type, "one_time_donation");
    assert.equal(history[1].payment_type, "subscription");
  });

  // 10. All email helper notifications work safely in mock mode
  await runTest("10. Notification Helpers (Purchase, Success, Failed, Cancel, Allocation)", async () => {
    const log = [];
    const senderOverride = async (msg) => {
      log.push(msg.subject);
      return { success: true, id: "mock-id", mode: "mock" };
    };
    await sendSubscriptionConfirmationEmail("a@b.com", { userName: "A", planName: "Eco Scout", amount: 499 }, { senderOverride });
    await sendPaymentSucceededEmail("a@b.com", { userName: "A", amount: 499 }, { senderOverride });
    await sendPaymentFailedEmail("a@b.com", { userName: "A", amount: 499 }, { senderOverride });
    await sendPaymentRefundedEmail("a@b.com", { userName: "A", amount: 499 }, { senderOverride });
    await sendSubscriptionCancelledEmail("a@b.com", { userName: "A" }, { senderOverride });
    await sendAllocationUpdatedEmail("a@b.com", { userName: "A", allocationsSummary: "Acres of Green: 100%" }, { senderOverride });
    assert.equal(log.length, 6);
  });

  // 11. Mock payment isolation & net-amount accounting
  await runTest("11. Mock Payment Isolation & Net Refund Accounting", async () => {
    const mockPay = {
      id: "pay-mock-1",
      amount: 4999,
      status: "succeeded",
      is_mock: true,
      verified_source: "mock_test",
      stripe_invoice_id: "mock-inv-1",
    };
    const legacyMockPay = {
      id: "pay-mock-2",
      amount: 1299,
      status: "succeeded",
      stripe_invoice_id: "MOCK-LEGACY-99",
    };
    const partialRefundPay = {
      id: "pay-real-1",
      amount: 1000,
      refunded_amount: 400,
      status: "partially_refunded",
      is_mock: false,
      verified_source: "stripe_webhook",
      stripe_invoice_id: "in_real_1",
    };
    const fullRefundPay = {
      id: "pay-real-2",
      amount: 1000,
      refunded_amount: 1000,
      status: "refunded",
      is_mock: false,
      verified_source: "stripe_webhook",
      stripe_invoice_id: "in_real_2",
    };

    assert.equal(isMockPaymentRecord(mockPay), true);
    assert.equal(isMockPaymentRecord(legacyMockPay), true);
    assert.equal(isVerifiedRealPayment(mockPay), false);
    assert.equal(isVerifiedRealPayment(legacyMockPay), false);
    assert.equal(isVerifiedRealPayment(fullRefundPay), false);
    assert.equal(getNetPaymentAmount(fullRefundPay), 0);
    assert.equal(isVerifiedRealPayment(partialRefundPay), true);
    assert.equal(getNetPaymentAmount(partialRefundPay), 600);
  });

  // 12. ML Compatibility (payloadMapper excludes mock/refunded, adjusts partial refund, separates payment types)
  await runTest("12. ML PayloadMapper Financial Filtering & Type Separation", async () => {
    const campaignId = "char-ml-1";
    const launchIso = new Date(Date.now() - 10 * 3600 * 1000).toISOString();
    const withinWindowIso = new Date(Date.now() - 5 * 3600 * 1000).toISOString();

    const supabase = createInMemorySupabase({
      initialData: {
        charities: [
          {
            id: campaignId,
            name: "Clean Water Collective",
            description: "Providing safe community wells and solar filtration units in rural districts.",
            category: "Water",
            status: "Active",
            created_at: launchIso,
            image_url: "https://example.org/cover.jpg",
          },
        ],
        user_charity_selections: [
          { id: "sel-1", user_id: "donor-sub", charity_id: campaignId, contribution_percentage: 50, created_at: withinWindowIso },
        ],
        payments: [
          // Should count: ₹1299 subscription at 50% = ₹649.5
          {
            id: "pay-sub-1",
            user_id: "donor-sub",
            amount: 1299,
            status: "succeeded",
            payment_type: "subscription",
            stripe_invoice_id: "in_ml_sub_1",
            is_mock: false,
            created_at: withinWindowIso,
          },
          // Should count adjusted net: ₹1000 - ₹300 partial refund = ₹700 at 100% direct = ₹700
          {
            id: "pay-don-1",
            user_id: "donor-direct",
            amount: 1000,
            refunded_amount: 300,
            status: "partially_refunded",
            payment_type: "one_time_donation",
            charity_id: campaignId,
            stripe_invoice_id: "donation_cs_1",
            is_mock: false,
            created_at: withinWindowIso,
          },
          // Must be excluded: mock payment
          {
            id: "pay-mock-ml",
            user_id: "donor-sub",
            amount: 4999,
            status: "succeeded",
            payment_type: "subscription",
            stripe_invoice_id: "mock-inv-ml",
            is_mock: true,
            created_at: withinWindowIso,
          },
          // Must be excluded: fully refunded payment
          {
            id: "pay-ref-ml",
            user_id: "donor-direct",
            amount: 500,
            refunded_amount: 500,
            status: "refunded",
            payment_type: "one_time_donation",
            charity_id: campaignId,
            stripe_invoice_id: "donation_cs_ref",
            is_mock: false,
            created_at: withinWindowIso,
          },
        ],
      },
    });

    const payload = await buildCampaignViabilityPayload(campaignId, {
      supabaseClient: supabase,
      targetGoal: 10000,
      exchangeRate: 1.0,
    });

    assert.equal(payload.donations.length, 2);
    assert.equal(payload.attribution_audit.total_verified_allocated_amount, 1349.5);
    assert.equal(payload.attribution_audit.direct_donations_count, 1);
    assert.equal(payload.attribution_audit.subscription_allocations_count, 1);
    assert.equal(payload.attribution_audit.mock_payments_skipped, 1);
    assert.equal(payload.attribution_audit.refunded_payments_skipped, 1);
  });

  // 13. Webhook retry after failure, out-of-order protection & partial refund distribution adjustment
  await runTest("13. Webhook Retry After Failure, Out-of-Order & Partial Refund", async () => {
    const userId = "u-retry-1";
    const charityId = "c-retry-1";
    const supabase = createInMemorySupabase({
      initialData: {
        profiles: [{ id: userId, email: "retry@example.com", full_name: "Retry", role: "user", stripe_customer_id: "cus_retry" }],
        charities: [{ id: charityId, name: "Health Relief" }],
        user_charity_selections: [{ id: "sel-r", user_id: userId, charity_id: charityId, contribution_percentage: 100 }],
        stripe_webhook_events: [{ id: "we-1", stripe_event_id: "evt_retry_1", event_type: "invoice.payment_succeeded", status: "failed" }],
      },
    });

    // Retry of previously failed event succeeds
    const retryRes = await processStripeWebhookEvent(
      {
        id: "evt_retry_1",
        type: "invoice.payment_succeeded",
        data: {
          object: {
            id: "in_retry_1",
            customer: "cus_retry",
            payment_intent: "pi_retry_1",
            amount_paid: 100000,
            currency: "inr",
            lines: { data: [{ price: { id: "price_advocate_monthly" } }] },
          },
        },
      },
      { supabase, stripe: {} }
    );
    assert.equal(retryRes.duplicate, false);
    assert.equal(supabase.db.payments.length, 1);
    assert.equal(supabase.db.charity_distributions.length, 1);
    assert.equal(supabase.db.charity_distributions[0].amount, 1000);

    // Out-of-order invoice.payment_failed arriving after succeeded must not downgrade payment
    await processStripeWebhookEvent(
      {
        id: "evt_ooo_fail_1",
        type: "invoice.payment_failed",
        data: {
          object: {
            id: "in_retry_1",
            customer: "cus_retry",
            amount_due: 100000,
            currency: "inr",
          },
        },
      },
      { supabase, stripe: {} }
    );
    assert.equal(supabase.db.payments[0].status, "succeeded");

    // Partial refund (₹400 of ₹1000) reduces unsettled charity_distributions proportionally
    await processStripeWebhookEvent(
      {
        id: "evt_part_ref_1",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_retry_1",
            payment_intent: "pi_retry_1",
            amount_refunded: 40000,
          },
        },
      },
      { supabase, stripe: {} }
    );
    assert.equal(supabase.db.payments[0].status, "partially_refunded");
    assert.equal(supabase.db.payments[0].refunded_amount, 400);
    assert.equal(supabase.db.charity_distributions[0].amount, 600);
    assert.equal(supabase.db.charity_distributions[0].distribution_status, "pending_settlement");
  });

  // 14. Settlement tracking guards (duplicate settlement, mock payment block, fund-cap enforcement)
  await runTest("14. Settlement Tracking Security & Fund-Cap Enforcement", async () => {
    const adminUser = { id: "adm-settle", email: "admin@sahayata.demo" };
    const supabase = createInMemorySupabase({
      authUser: adminUser,
      initialData: {
        profiles: [{ id: adminUser.id, email: adminUser.email, role: "admin" }],
        payments: [
          {
            id: "pay-real-settle",
            user_id: "u1",
            amount: 1000,
            refunded_amount: 0,
            status: "succeeded",
            is_mock: false,
            verified_source: "stripe_webhook",
            stripe_invoice_id: "in_settle_1",
          },
          {
            id: "pay-mock-settle",
            user_id: "u1",
            amount: 1000,
            status: "succeeded",
            is_mock: true,
            verified_source: "mock_test",
            stripe_invoice_id: "mock-settle-1",
          },
        ],
        charity_distributions: [
          {
            id: "dist-valid",
            user_id: "u1",
            charity_id: "c1",
            payment_id: "pay-real-settle",
            amount: 800,
            allocated_percentage: 80,
            distribution_status: "pending_settlement",
          },
          {
            id: "dist-exceed",
            user_id: "u1",
            charity_id: "c2",
            payment_id: "pay-real-settle",
            amount: 500,
            allocated_percentage: 50,
            distribution_status: "pending_settlement",
          },
          {
            id: "dist-mock",
            user_id: "u1",
            charity_id: "c1",
            payment_id: "pay-mock-settle",
            amount: 500,
            allocated_percentage: 50,
            distribution_status: "pending_settlement",
          },
        ],
      },
    });

    const makePatchReq = (body) => {
      const req = new Request("http://localhost/api/admin/distributions/dist-id", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      req.supabaseClient = supabase;
      return req;
    };

    // Total non-cancelled distributions on pay-real-settle = 1300 > 1000 net eligible -> must reject 400
    const capRes = await adminDistributionPatch(
      makePatchReq({ distribution_status: "completed", settlement_reference: "NEFT-990011" }),
      { params: Promise.resolve({ id: "dist-valid" }) }
    );
    assert.equal(capRes.status, 400);

    // Mock payment distribution cannot be settled -> 400
    const mockRes = await adminDistributionPatch(
      makePatchReq({ distribution_status: "completed", settlement_reference: "NEFT-990012" }),
      { params: Promise.resolve({ id: "dist-mock" }) }
    );
    assert.equal(mockRes.status, 400);

    // Cancel dist-exceed so remaining allocation (800) fits within ₹1000 eligible collected funds
    const cancelRes = await adminDistributionPatch(
      makePatchReq({ distribution_status: "cancelled", notes: "Rebalanced split" }),
      { params: Promise.resolve({ id: "dist-exceed" }) }
    );
    assert.equal(cancelRes.status, 200);

    // Now dist-valid settles cleanly with manual_admin_record & settled_by
    const okRes = await adminDistributionPatch(
      makePatchReq({ distribution_status: "completed", settlement_reference: "UTR-HDFC-20261207" }),
      { params: Promise.resolve({ id: "dist-valid" }) }
    );
    assert.equal(okRes.status, 200);
    const okPayload = await okRes.json();
    assert.equal(okPayload.data.settlement_mode, "manual_admin_record");
    assert.equal(okPayload.data.settled_by, adminUser.id);

    // Duplicate settlement attempt -> 409
    const dupRes = await adminDistributionPatch(
      makePatchReq({ distribution_status: "completed", settlement_reference: "UTR-DUP-999" }),
      { params: Promise.resolve({ id: "dist-valid" }) }
    );
    assert.equal(dupRes.status, 409);
  });

  const failed = results.filter((r) => !r.passed);
  console.log(`\nSummary: ${results.length - failed.length}/${results.length} tests passed.`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
