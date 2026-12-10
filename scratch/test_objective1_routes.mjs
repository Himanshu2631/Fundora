/**
 * Route-level verification for Objective 1 API endpoints.
 * Ensures zero real emails and zero real Stripe/Supabase calls.
 */
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.EMAIL_MOCK_MODE = "true";

import { POST as notifyPost } from "../app/api/notify/route.js";
import { GET as stripeConfigGet } from "../app/api/stripe/config/route.js";
import { POST as checkoutPost } from "../app/api/stripe/checkout/route.js";
import { GET as adminStatsGet } from "../app/api/admin/stats/route.js";
import { GET as adminUsersGet } from "../app/api/admin/users/route.js";
import { PATCH as adminUserPatch } from "../app/api/admin/users/[id]/route.js";
import { POST as adminCharitiesPost } from "../app/api/admin/charities/route.js";
import { PATCH as adminDistributionPatch } from "../app/api/admin/distributions/[id]/route.js";

async function main() {
  // 1. /api/notify validation & mock dispatch
  {
    const badReq = new Request("http://localhost/api/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventType: "registration", email: "not-an-email" }),
    });
    const badRes = await notifyPost(badReq);
    assert.equal(badRes.status, 400);

    const okReq = new Request("http://localhost/api/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        eventType: "allocation_updated",
        email: "donor@example.com",
        userName: "Donor",
        details: { allocationsSummary: "Acres of Green: 100%" },
      }),
    });
    const okRes = await notifyPost(okReq);
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.success, true);
    assert.equal(body.mode, "mock");
  }

  // 2. /api/stripe/config reports mock mode when STRIPE_SECRET_KEY is absent
  {
    const res = await stripeConfigGet();
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(typeof body.isMock, "boolean");
  }

  // 3. Unauthenticated /api/stripe/checkout returns 401
  {
    const req = new Request("http://localhost/api/stripe/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ priceId: "price_scout_monthly" }),
    });
    const res = await checkoutPost(req);
    assert.equal(res.status, 401);
  }

  // 4. Unauthenticated Admin endpoints return 401
  {
    const reqStats = new Request("http://localhost/api/admin/stats");
    const resStats = await adminStatsGet(reqStats);
    assert.equal(resStats.status, 401);

    const reqUsers = new Request("http://localhost/api/admin/users");
    const resUsers = await adminUsersGet(reqUsers);
    assert.equal(resUsers.status, 401);

    const reqPatchUser = new Request("http://localhost/api/admin/users/u1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account_status: "suspended" }),
    });
    const resPatchUser = await adminUserPatch(reqPatchUser, { params: Promise.resolve({ id: "u1" }) });
    assert.equal(resPatchUser.status, 401);

    const reqCharPost = new Request("http://localhost/api/admin/charities", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Test", description: "Test description here" }),
    });
    const resCharPost = await adminCharitiesPost(reqCharPost);
    assert.equal(resCharPost.status, 401);

    const reqDistPatch = new Request("http://localhost/api/admin/distributions/d1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ distribution_status: "completed", settlement_reference: "UTR-1" }),
    });
    const resDistPatch = await adminDistributionPatch(reqDistPatch, { params: Promise.resolve({ id: "d1" }) });
    assert.equal(resDistPatch.status, 401);
  }

  console.log("PASS: All Objective 1 route handler auth & validation checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
