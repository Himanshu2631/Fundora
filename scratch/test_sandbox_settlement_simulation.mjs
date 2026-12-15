import assert from "node:assert/strict";
import { NextRequest } from "next/server.js";

// Ensure clean sandbox policy baseline for tests unless overridden per test case
delete process.env.FUNDORA_RUNTIME_MODE;
delete process.env.FUNDORA_HOSTED_SANDBOX;
process.env.NODE_ENV = "test";
process.env.EMAIL_MOCK_MODE = "true";
process.env.STRIPE_SECRET_KEY = "sk_test_mock_sandbox_key_123";

import { PATCH as realSettlePatch } from "../app/api/admin/distributions/[id]/route.js";
import { POST as simulatePost } from "../app/api/admin/distributions/[id]/simulate/route.js";
import { GET as adminAllocationsGet } from "../app/api/admin/allocations/route.js";
import { GET as adminStatsGet } from "../app/api/admin/stats/route.js";
import { processStripeWebhookEvent } from "../services/webhookService.js";
import { classifyDistributionCategory } from "../services/distributionService.js";

function createStatefulMockSupabase(seed = {}) {
  const db = {
    profiles: [...(seed.profiles || [])],
    charities: [...(seed.charities || [])],
    subscriptions: [...(seed.subscriptions || [])],
    payments: [...(seed.payments || [])],
    user_charity_selections: [...(seed.user_charity_selections || [])],
    charity_distributions: [...(seed.charity_distributions || [])],
    scores: [...(seed.scores || [])],
    campaign_viability_assessments: [...(seed.campaign_viability_assessments || [])],
    draw_participation: [],
    draw_entries: [],
    stripe_webhook_events: [...(seed.stripe_webhook_events || [])],
  };

  let authUser = seed.authUser || null;

  function makeQuery(table) {
    let filters = [];
    let operation = "select";
    let updatePayload = null;
    let insertPayload = null;

    const execute = async () => {
      let rows = db[table] || [];
      const matches = (r) =>
        filters.every((f) => {
          if (f.type === "eq") return r[f.col] === f.val;
          if (f.type === "in") return Array.isArray(f.vals) && f.vals.includes(r[f.col]);
          return true;
        });

      if (operation === "update") {
        const updated = [];
        for (let i = 0; i < rows.length; i += 1) {
          if (matches(rows[i])) {
            const next = { ...rows[i], ...updatePayload };
            for (const [k, v] of Object.entries(next)) {
              if (v === undefined) delete next[k];
            }
            rows[i] = next;
            updated.push(next);
          }
        }
        return { data: updated, error: null };
      }

      if (operation === "insert") {
        const items = Array.isArray(insertPayload) ? insertPayload : [insertPayload];
        const inserted = items.map((item, idx) => ({
          id: item.id || `${table}-${db[table].length + idx + 1}`,
          created_at: item.created_at || new Date().toISOString(),
          ...item,
        }));
        db[table].push(...inserted);
        return { data: inserted, error: null };
      }

      const filtered = rows.filter(matches);
      return { data: filtered, error: null };
    };

    const builder = {
      select() {
        return builder;
      },
      order() {
        return builder;
      },
      eq(col, val) {
        filters.push({ type: "eq", col, val });
        return builder;
      },
      in(col, vals) {
        filters.push({ type: "in", col, vals });
        return builder;
      },
      update(payload) {
        operation = "update";
        updatePayload = payload;
        return builder;
      },
      insert(payload) {
        operation = "insert";
        insertPayload = payload;
        return builder;
      },
      async maybeSingle() {
        const res = await execute();
        return { data: res.data[0] || null, error: res.error };
      },
      async single() {
        const res = await execute();
        if (!res.data[0]) return { data: null, error: { code: "PGRST116", message: "No rows" } };
        return { data: res.data[0], error: res.error };
      },
      then(resolve, reject) {
        return execute().then(resolve, reject);
      },
    };
    return builder;
  }

  return {
    db,
    setAuthUser(u) {
      authUser = u;
    },
    auth: {
      async getUser() {
        return { data: { user: authUser }, error: null };
      },
    },
    from(table) {
      return makeQuery(table);
    },
  };
}

function makeReq(url, method = "POST", body = {}, supabaseClient = null) {
  const req = new NextRequest(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });
  if (supabaseClient) req.supabaseClient = supabaseClient;
  return req;
}

const seedBase = {
  profiles: [
    { id: "admin-1", email: "admin@fundora-staging.test", full_name: "Staging Admin", role: "admin" },
    { id: "donor-1", email: "admin@example.com", full_name: "Spoofed Donor", role: "user" },
  ],
  charities: [
    { id: "charity-1", name: "Clean Water Foundation", category: "Clean Water", status: "Active" },
  ],
  user_charity_selections: [
    { id: "sel-1", user_id: "donor-1", charity_id: "charity-1", contribution_percentage: 100 },
  ],
  payments: [
    {
      id: "pay-sbx-ok",
      user_id: "donor-1",
      amount: 500,
      refunded_amount: 0,
      status: "succeeded",
      is_mock: false,
      verified_source: "stripe_webhook",
      stripe_livemode: false,
      stripe_payment_intent_id: "pi_sbx_ok",
      stripe_invoice_id: "in_sbx_ok",
    },
    {
      id: "pay-sbx-partial",
      user_id: "donor-1",
      amount: 500,
      refunded_amount: 200,
      status: "partially_refunded",
      is_mock: false,
      verified_source: "stripe_webhook",
      stripe_livemode: false,
    },
    {
      id: "pay-sbx-refunded",
      user_id: "donor-1",
      amount: 500,
      refunded_amount: 500,
      status: "refunded",
      is_mock: false,
      verified_source: "stripe_webhook",
      stripe_livemode: false,
    },
    {
      id: "pay-mock",
      user_id: "donor-1",
      amount: 500,
      refunded_amount: 0,
      status: "succeeded",
      is_mock: true,
      verified_source: "mock_test",
      stripe_livemode: null,
    },
    {
      id: "pay-unclassified",
      user_id: "donor-1",
      amount: 500,
      refunded_amount: 0,
      status: "succeeded",
      is_mock: false,
      verified_source: "stripe_webhook",
      stripe_livemode: null,
    },
    {
      id: "pay-live",
      user_id: "donor-1",
      amount: 1000,
      refunded_amount: 0,
      status: "succeeded",
      is_mock: false,
      verified_source: "stripe_webhook",
      stripe_livemode: true,
    },
  ],
  charity_distributions: [
    {
      id: "dist-sbx-ok",
      user_id: "donor-1",
      charity_id: "charity-1",
      payment_id: "pay-sbx-ok",
      allocated_percentage: 100,
      amount: 500,
      distribution_status: "pending_settlement",
      is_simulated: false,
      settlement_mode: "manual_admin_record",
    },
    {
      id: "dist-sbx-overalloc",
      user_id: "donor-1",
      charity_id: "charity-1",
      payment_id: "pay-sbx-partial",
      allocated_percentage: 100,
      amount: 500, // exceeds net 300!
      distribution_status: "pending_settlement",
      is_simulated: false,
      settlement_mode: "manual_admin_record",
    },
    {
      id: "dist-sbx-refunded",
      user_id: "donor-1",
      charity_id: "charity-1",
      payment_id: "pay-sbx-refunded",
      allocated_percentage: 100,
      amount: 500,
      distribution_status: "pending_settlement",
      is_simulated: false,
      settlement_mode: "manual_admin_record",
    },
    {
      id: "dist-mock",
      user_id: "donor-1",
      charity_id: "charity-1",
      payment_id: "pay-mock",
      allocated_percentage: 100,
      amount: 500,
      distribution_status: "pending_settlement",
      is_simulated: false,
      settlement_mode: "manual_admin_record",
    },
    {
      id: "dist-unclassified",
      user_id: "donor-1",
      charity_id: "charity-1",
      payment_id: "pay-unclassified",
      allocated_percentage: 100,
      amount: 500,
      distribution_status: "pending_settlement",
      is_simulated: false,
      settlement_mode: "manual_admin_record",
    },
    {
      id: "dist-live",
      user_id: "donor-1",
      charity_id: "charity-1",
      payment_id: "pay-live",
      allocated_percentage: 100,
      amount: 1000,
      distribution_status: "pending_settlement",
      is_simulated: false,
      settlement_mode: "manual_admin_record",
    },
  ],
};

// Test 1: Unauthenticated & Donor RBAC rejection
{
  const supa = createStatefulMockSupabase(seedBase);
  const unauthRes = await simulatePost(
    makeReq("http://localhost/api/admin/distributions/dist-sbx-ok/simulate", "POST", {}, supa),
    { params: Promise.resolve({ id: "dist-sbx-ok" }) }
  );
  assert.equal(unauthRes.status, 401);

  supa.setAuthUser({ id: "donor-1", email: "admin@example.com" });
  const donorRes = await simulatePost(
    makeReq("http://localhost/api/admin/distributions/dist-sbx-ok/simulate", "POST", {}, supa),
    { params: Promise.resolve({ id: "dist-sbx-ok" }) }
  );
  assert.equal(donorRes.status, 403);
  console.log("PASS 1: Unauthenticated (401) & Donor RBAC (403) rejected.");
}

// Test 2: Production simulation prohibition (FUNDORA_RUNTIME_MODE=real_production & sk_live_)
{
  const supa = createStatefulMockSupabase({ ...seedBase, authUser: { id: "admin-1" } });
  process.env.FUNDORA_RUNTIME_MODE = "real_production";
  process.env.STRIPE_SECRET_KEY = "sk_live_forbidden_test_key";
  const prodRes = await simulatePost(
    makeReq("http://localhost/api/admin/distributions/dist-sbx-ok/simulate", "POST", {}, supa),
    { params: Promise.resolve({ id: "dist-sbx-ok" }) }
  );
  assert.equal(prodRes.status, 403);

  // Restore hosted_sandbox mode
  process.env.FUNDORA_RUNTIME_MODE = "hosted_sandbox";
  process.env.STRIPE_SECRET_KEY = "sk_test_mock_sandbox_key_123";
  console.log("PASS 2: Production mode & sk_live_ strictly prohibit simulation (403).");
}

// Test 3: Hosted Sandbox real settlement restriction preserved + Successful simulation + Duplicate block
{
  const supa = createStatefulMockSupabase({ ...seedBase, authUser: { id: "admin-1" } });

  // Attempt real settlement on sandbox distribution -> still rejected 400!
  const realOnSbx = await realSettlePatch(
    makeReq(
      "http://localhost/api/admin/distributions/dist-sbx-ok",
      "PATCH",
      { distribution_status: "completed", settlement_reference: "UTR-FAKE-1234" },
      supa
    ),
    { params: Promise.resolve({ id: "dist-sbx-ok" }) }
  );
  assert.equal(realOnSbx.status, 400);
  const realOnSbxBody = await realOnSbx.json();
  assert.match(realOnSbxBody.error, /Stripe sandbox transactions cannot be settled as actual charity transfers/i);

  // Successful simulation
  const simRes = await simulatePost(
    makeReq(
      "http://localhost/api/admin/distributions/dist-sbx-ok/simulate",
      "POST",
      { notes: "Viva demo sandbox disbursement" },
      supa
    ),
    { params: Promise.resolve({ id: "dist-sbx-ok" }) }
  );
  assert.equal(simRes.status, 200);
  const simJson = await simRes.json();
  assert.equal(simJson.simulated, true);
  assert.match(simJson.simulationReference, /^SIM-SBX-\d{8}-[A-F0-9]{8}$/);
  assert.equal(simJson.data.distribution_status, "simulated");
  assert.equal(simJson.data.is_simulated, true);
  assert.equal(simJson.data.settlement_mode, "sandbox_simulation");
  assert.equal(simJson.data.simulated_by, "admin-1");
  assert.ok(simJson.data.simulated_at);
  assert.equal(simJson.data.settlement_reference, null);
  assert.equal(simJson.data.settled_by, null);
  assert.equal(simJson.data.settled_at, null);
  assert.equal(supa.db.scores.length, 0, "Simulation must award zero Impact Score points");

  // Duplicate simulation rejected -> 409
  const dupRes = await simulatePost(
    makeReq("http://localhost/api/admin/distributions/dist-sbx-ok/simulate", "POST", {}, supa),
    { params: Promise.resolve({ id: "dist-sbx-ok" }) }
  );
  assert.equal(dupRes.status, 409);

  // Simulated distribution cannot later be converted into real 'completed' settlement -> 409
  const convertRes = await realSettlePatch(
    makeReq(
      "http://localhost/api/admin/distributions/dist-sbx-ok",
      "PATCH",
      { distribution_status: "completed", settlement_reference: "UTR-TRY-CONVERT" },
      supa
    ),
    { params: Promise.resolve({ id: "dist-sbx-ok" }) }
  );
  assert.equal(convertRes.status, 409);
  console.log("PASS 3: Sandbox simulation succeeded, real transfer block preserved, duplicates & conversion blocked (409).");
}

// Test 4: Refunded, over-allocated partial refund, mock, unclassified & live payment rejection
{
  const supa = createStatefulMockSupabase({ ...seedBase, authUser: { id: "admin-1" } });

  for (const [id, desc] of [
    ["dist-sbx-refunded", "refunded"],
    ["dist-sbx-overalloc", "over-allocated partial refund"],
    ["dist-mock", "mock payment"],
    ["dist-unclassified", "unclassified NULL livemode"],
    ["dist-live", "live payment"],
  ]) {
    const r = await simulatePost(
      makeReq(`http://localhost/api/admin/distributions/${id}/simulate`, "POST", {}, supa),
      { params: Promise.resolve({ id }) }
    );
    assert.equal(r.status, 400, `Expected 400 for ${desc}, got ${r.status}`);
  }

  // Real live distribution STILL settles cleanly via PATCH /distributions/[id] when in real_production
  process.env.FUNDORA_RUNTIME_MODE = "real_production";
  process.env.STRIPE_SECRET_KEY = "sk_live_mock_test_999";
  const settleLive = await realSettlePatch(
    makeReq(
      "http://localhost/api/admin/distributions/dist-live",
      "PATCH",
      { distribution_status: "completed", settlement_reference: "NEFT-REAL-2026" },
      supa
    ),
    { params: Promise.resolve({ id: "dist-live" }) }
  );
  assert.equal(settleLive.status, 200);
  const settleJson = await settleLive.json();
  assert.equal(settleJson.data.distribution_status, "completed");
  assert.equal(settleJson.data.is_simulated, false);
  assert.equal(settleJson.data.settlement_mode, "manual_admin_record");

  process.env.FUNDORA_RUNTIME_MODE = "hosted_sandbox";
  process.env.STRIPE_SECRET_KEY = "sk_test_mock_sandbox_key_123";
  console.log("PASS 4: Invalid/refunded/mock/unclassified/live rejections & real settlement isolation verified.");
}

// Test 5: Admin Stats & Allocations Dashboard totals separate 5 categories strictly
{
  const supa = createStatefulMockSupabase({
    ...seedBase,
    authUser: { id: "admin-1" },
    charity_distributions: [
      {
        id: "d-real-pend",
        user_id: "donor-1",
        charity_id: "charity-1",
        payment_id: "pay-live",
        allocated_percentage: 50,
        amount: 500,
        distribution_status: "pending_settlement",
        is_simulated: false,
        settlement_mode: "manual_admin_record",
      },
      {
        id: "d-real-done",
        user_id: "donor-1",
        charity_id: "charity-1",
        payment_id: "pay-live",
        allocated_percentage: 50,
        amount: 500,
        distribution_status: "completed",
        is_simulated: false,
        settlement_mode: "manual_admin_record",
        settlement_reference: "UTR-REAL-1",
      },
      {
        id: "d-sbx-pend",
        user_id: "donor-1",
        charity_id: "charity-1",
        payment_id: "pay-sbx-ok",
        allocated_percentage: 50,
        amount: 250,
        distribution_status: "pending_settlement",
        is_simulated: false,
        settlement_mode: "manual_admin_record",
      },
      {
        id: "d-sbx-sim",
        user_id: "donor-1",
        charity_id: "charity-1",
        payment_id: "pay-sbx-ok",
        allocated_percentage: 50,
        amount: 250,
        distribution_status: "simulated",
        is_simulated: true,
        settlement_mode: "sandbox_simulation",
        simulation_reference: "SIM-SBX-20261216-ABCD1234",
      },
    ],
  });

  const statsRes = await adminStatsGet(makeReq("http://localhost/api/admin/stats", "GET", {}, supa));
  assert.equal(statsRes.status, 200);
  const { stats } = await statsRes.json();
  assert.equal(stats.verifiedCollectedInr, 1000, "Only live completed net revenue");
  assert.equal(stats.sandboxCollectedInr, 800, "Sandbox revenue stays separate");
  assert.equal(stats.pendingRealSettlementInr, 500);
  assert.equal(stats.pendingSettlementInr, 500, "pendingSettlementInr excludes sandbox");
  assert.equal(stats.completedDistributionsInr, 500, "completedDistributionsInr excludes simulated");
  assert.equal(stats.pendingSandboxSettlementInr, 250);
  assert.equal(stats.simulatedSandboxDistributionsInr, 250);

  const allocRes = await adminAllocationsGet(makeReq("http://localhost/api/admin/allocations", "GET", {}, supa));
  assert.equal(allocRes.status, 200);
  const allocJson = await allocRes.json();
  assert.equal(allocJson.summary.plannedPreferenceCount, 1);
  assert.equal(allocJson.summary.pendingRealTotal, 500);
  assert.equal(allocJson.summary.completedRealTotal, 500);
  assert.equal(allocJson.summary.pendingSandboxTotal, 250);
  assert.equal(allocJson.summary.simulatedSandboxTotal, 250);
  assert.equal(classifyDistributionCategory(supa.db.charity_distributions[3], seedBase.payments[0]), "simulated_sandbox_distribution");
  console.log("PASS 5: Admin stats & allocations strictly separate all 5 distribution states.");
}

// Test 6: Partial & full refund webhook reconciles simulated distribution (cancels on full refund)
{
  const supa = createStatefulMockSupabase({
    ...seedBase,
    charity_distributions: [
      {
        id: "dist-sim-refund-test",
        user_id: "donor-1",
        charity_id: "charity-1",
        payment_id: "pay-sbx-ok",
        allocated_percentage: 100,
        amount: 500,
        distribution_status: "simulated",
        is_simulated: true,
        settlement_mode: "sandbox_simulation",
        simulation_reference: "SIM-SBX-20261216-REFUND01",
      },
    ],
  });

  // Partial refund ₹200 of ₹500 -> simulated amount adjusts to 300
  await processStripeWebhookEvent(
    {
      id: "evt_part_sim_1",
      type: "charge.refunded",
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: { object: { payment_intent: "pi_sbx_ok", amount_refunded: 20000 } },
    },
    { supabase: supa, stripe: null, emailHandlers: { sendPayRefunded: async () => {} } }
  );
  assert.equal(supa.db.charity_distributions[0].amount, 300);
  assert.equal(supa.db.charity_distributions[0].distribution_status, "simulated");

  // Full refund ₹500 -> simulated distribution is voided/cancelled cleanly
  await processStripeWebhookEvent(
    {
      id: "evt_full_sim_2",
      type: "charge.refunded",
      created: Math.floor(Date.now() / 1000) + 10,
      livemode: false,
      data: { object: { payment_intent: "pi_sbx_ok", amount_refunded: 50000 } },
    },
    { supabase: supa, stripe: null, emailHandlers: { sendPayRefunded: async () => {} } }
  );
  assert.equal(supa.db.charity_distributions[0].distribution_status, "cancelled");
  assert.equal(supa.db.charity_distributions[0].is_simulated, true);
  console.log("PASS 6: Partial & full refunds cleanly reconcile simulated sandbox distributions.");
}

console.log("=== ALL SANDBOX SETTLEMENT SIMULATION TESTS PASSED (6/6) ===");
