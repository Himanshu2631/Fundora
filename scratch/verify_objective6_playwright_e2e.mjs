/**
 * Objective 6 Section 6: Real Chromium Playwright Desktop & Mobile Verification
 * Targets Next.js (127.0.0.1:3002) + FastAPI (127.0.0.1:8010) + Fundora-Staging.
 * Captures screenshots under docs/browser-verification-screenshots/obj6-*.png
 */
process.env.EMAIL_MOCK_MODE = "true";

import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { chromium } from "playwright";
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
const BASE_URL = process.env.PW_BASE_URL || "http://127.0.0.1:3002";

if (!SUPABASE_URL.includes("wdaergsaridjapfqxrdh")) {
  throw new Error("SAFETY ABORT: Must target Fundora-Staging (wdaergsaridjapfqxrdh)");
}

const adminService = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const SHOT_DIR = path.resolve("docs/browser-verification-screenshots");
fs.mkdirSync(SHOT_DIR, { recursive: true });

const results = [];
const consoleErrors = [];
const pageErrors = [];
const unexpectedHttpErrors = [];
const layoutChecks = [];

function record(group, workflow, expected, actual, status, screenshot = null) {
  results.push({ group, workflow, expected, actual, status, screenshot });
  console.log(`[${status}] (${group}) ${workflow} -> ${actual}`);
}

function attachMonitors(page, label, { expectedErrorSubstrings = [] } = {}) {
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const t = msg.text();
      if (expectedErrorSubstrings.some((s) => t.includes(s))) return;
      consoleErrors.push({ page: label, text: t.slice(0, 300) });
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push({ page: label, error: err.message });
  });
  page.on("response", (res) => {
    const status = res.status();
    const url = res.url();
    if (!url.startsWith(BASE_URL)) return;
    if (status >= 400) {
      if (expectedErrorSubstrings.some((s) => url.includes(s))) return;
      unexpectedHttpErrors.push({ page: label, url, status });
    }
  });
}

async function checkLayout(page, routeName, viewportName) {
  const m = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    overflowPx: document.documentElement.scrollWidth - window.innerWidth,
  }));
  const pass = m.overflowPx <= 2;
  layoutChecks.push({ routeName, viewportName, ...m, pass });
  if (!pass) {
    console.warn(`[LAYOUT OVERFLOW] ${routeName} (${viewportName}): ${m.overflowPx}px`);
  }
  return pass;
}

async function getBrowserCookiesForEmail(email, domain = "127.0.0.1") {
  const { data: linkData, error: linkErr } = await adminService.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (linkErr) throw linkErr;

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
  if (otpErr) throw otpErr;
  const cookies = Array.from(jar.entries()).map(([name, value]) => ({
    name,
    value,
    domain,
    path: "/",
  }));
  return { user: otpData.user, cookies };
}

async function run() {
  console.log("=== OBJECTIVE 6 SECTION 6: PLAYWRIGHT DESKTOP & MOBILE E2E ===");
  const ts = Date.now();
  const donorEmail = `pw.obj6.donor.${ts}@fundora-staging.test`;
  const tempPw = `PwObj6#${ts}`;

  let donorUserId = null;
  const createdCampaignIds = [];
  const createdAssessmentIds = [];
  const createdPaymentIds = [];

  const browser = await chromium.launch({ headless: true });

  try {
    const { data: donorCreated, error: dErr } = await adminService.auth.admin.createUser({
      email: donorEmail,
      password: tempPw,
      email_confirm: true,
      user_metadata: { full_name: "Obj6 Browser Donor" },
    });
    if (dErr) throw dErr;
    donorUserId = donorCreated.user.id;
    await adminService.from("profiles").upsert({
      id: donorUserId,
      email: donorEmail,
      full_name: "Obj6 Browser Donor",
      role: "user",
    });

    const adminAuth = await getBrowserCookiesForEmail("admin.staging@fundora-staging.test");
    const donorAuth = await getBrowserCookiesForEmail(donorEmail);

    const { data: charities } = await adminService
      .from("charities")
      .select("id, name")
      .in("status", ["Active", "active"])
      .limit(1);
    const charityId = charities[0].id;

    // Seed an eligible >=48h research fixture so Admin can inspect & trigger XGBoost in browser
    const fixStart = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
    const fixDeadline = new Date(Date.now() + 20 * 86400 * 1000).toISOString();
    const { data: uiFixture, error: fxErr } = await adminService
      .from("campaigns")
      .insert({
        charity_id: charityId,
        title: `UI ML Research Fixture ${ts}`,
        description:
          "Verified medical outreach fixture for Objective 6 browser XGBoost SHAP explanation check.",
        category: "Medical",
        country: "USD" === "INR" ? "IN" : "US",
        image_url: "https://example.org/fixture.jpg",
        funding_goal: 8000,
        currency: "USD",
        start_at: fixStart,
        deadline_at: fixDeadline,
        publication_status: "published",
        is_research_fixture: true,
        fixture_kind: "mdcc_historical",
      })
      .select()
      .single();
    if (fxErr) throw fxErr;
    createdCampaignIds.push(uiFixture.id);

    // =========================================================================
    // ADMIN DESKTOP & MOBILE WORKFLOWS
    // =========================================================================
    const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await adminCtx.addCookies(adminAuth.cookies);
    const aPage = await adminCtx.newPage();
    attachMonitors(aPage, "admin", {
      // Allow intentional 400 when testing invalid <48h duration validation in the UI modal
      expectedErrorSubstrings: ["/api/admin/campaigns", "400"],
    });

    await aPage.goto(`${BASE_URL}/admin/campaigns`, { waitUntil: "networkidle", timeout: 45000 });
    await aPage.waitForSelector('button:has-text("New Finite-Goal Campaign")', { timeout: 20000 });

    // A1. Test deadline validation (<48h duration rejected cleanly in modal)
    await aPage.locator('button:has-text("New Finite-Goal Campaign")').click();
    await aPage.locator('input[placeholder="Emergency Water Filters for 200 Rural Homes"]').fill(`PW Validation Test ${ts}`);
    await aPage.locator('textarea').fill("Testing invalid <48h deadline validation through admin campaign creation modal.");
    const shortStart = new Date(Date.now() - 2 * 3600 * 1000).toISOString().slice(0, 16);
    const shortEnd = new Date(Date.now() + 10 * 3600 * 1000).toISOString().slice(0, 16);
    const dateInputs = aPage.locator('input[type="datetime-local"]');
    await dateInputs.nth(0).fill(shortStart);
    await dateInputs.nth(1).fill(shortEnd);
    await aPage.locator('button:has-text("Create Campaign")').click();
    await aPage.waitForTimeout(1200);
    const modalTextAfterBad = await aPage.innerText("body");
    const badDurationBlocked = /48 hours|duration|deadline/i.test(modalTextAfterBad);

    // A2. Create valid draft campaign via UI modal, then Publish in UI
    const validTitle = `Clean Water Wells PW ${ts}`;
    await aPage.locator('input[placeholder="Emergency Water Filters for 200 Rural Homes"]').fill(validTitle);
    const validStart = new Date(Date.now() - 60 * 3600 * 1000).toISOString().slice(0, 16);
    const validDeadline = new Date(Date.now() + 25 * 86400 * 1000).toISOString().slice(0, 16);
    await dateInputs.nth(0).fill(validStart);
    await dateInputs.nth(1).fill(validDeadline);
    await aPage.locator('form select').nth(2).selectOption("draft");
    await aPage.locator('button:has-text("Create Campaign")').click();

    await aPage.waitForSelector(`text=${validTitle}`, { timeout: 15000 });
    const { data: createdCampDb } = await adminService
      .from("campaigns")
      .select("id, publication_status")
      .eq("title", validTitle)
      .single();
    if (createdCampDb?.id) createdCampaignIds.push(createdCampDb.id);

    // Publish the draft campaign using the Publish button in UI
    const campCard = aPage.locator("div.space-y-4 > div").filter({ hasText: validTitle }).first();
    await campCard.locator('button:has-text("Publish")').click();
    await aPage.waitForSelector('button:has-text("Close & Record Outcome")', { timeout: 15000 });

    const desktopAdminOk = await checkLayout(aPage, "/admin/campaigns", "desktop");
    await aPage.screenshot({ path: path.join(SHOT_DIR, "obj6-01-admin-campaigns-desktop.png"), fullPage: false });

    record(
      "Admin",
      "Campaign creation, goal/deadline validation, publication & funding progress (/admin/campaigns)",
      "Rejects <48h deadline; creates draft; publishes via UI; zero overflow",
      `badDurationBlocked=${badDurationBlocked}, draftCreated=${createdCampDb?.publication_status === "draft"}, layoutOk=${desktopAdminOk}`,
      badDurationBlocked && createdCampDb?.publication_status === "draft" && desktopAdminOk ? "PASS" : "FAIL",
      "obj6-01-admin-campaigns-desktop.png"
    );

    // A3. Run XGBoost 48h assessment on eligible research fixture from Admin UI
    const fixtureCard = aPage.locator("div.space-y-4 > div").filter({ hasText: uiFixture.title }).first();
    await fixtureCard.locator('button:has-text("Run 48h ML Assessment")').click();
    await aPage.waitForSelector(`text=XGBoost Viability Assessment completed`, { timeout: 25000 });

    const { data: fxAssess } = await adminService
      .from("campaign_viability_assessments")
      .select("id")
      .eq("campaign_id", uiFixture.id)
      .single();
    if (fxAssess?.id) createdAssessmentIds.push(fxAssess.id);

    // Navigate to Assessment Detail page (/admin/assessments/[id])
    await fixtureCard.locator(`a[href*="/admin/assessments/"]`).click();
    await aPage.waitForURL((u) => u.pathname.includes("/admin/assessments/"), { timeout: 15000 });
    await aPage.waitForTimeout(1500);
    const detailText = await aPage.innerText("body");
    const detailHasMetrics =
      /Viability|Benchmark Score/i.test(detailText) &&
      /(LOW|MEDIUM|HIGH) RISK/i.test(detailText) &&
      /raw_margin_log_odds|XGBoost/i.test(detailText) &&
      /Risk Factors|Supporting/i.test(detailText);
    const desktopDetailOk = await checkLayout(aPage, "/admin/assessments/[id]", "desktop");
    await aPage.screenshot({ path: path.join(SHOT_DIR, "obj6-02-admin-assessment-detail.png"), fullPage: true });

    // Mobile check on Assessment Detail
    await aPage.setViewportSize({ width: 390, height: 844 });
    await aPage.waitForTimeout(300);
    const mobileDetailOk = await checkLayout(aPage, "/admin/assessments/[id]", "mobile");

    record(
      "Admin ML",
      "Trigger XGBoost assessment, inspect probability/score/tier, raw_margin_log_odds SHAP & history",
      "Assessment completes via UI; detail shows probability, score, tier, SHAP & disclaimer",
      `metrics=${detailHasMetrics}, deskOk=${desktopDetailOk}, mobOk=${mobileDetailOk}`,
      detailHasMetrics && desktopDetailOk && mobileDetailOk ? "PASS" : "FAIL",
      "obj6-02-admin-assessment-detail.png"
    );

    // A4. Verify Research Evaluation Charts & Close Campaign Outcome in UI
    await aPage.setViewportSize({ width: 1280, height: 800 });
    await aPage.goto(`${BASE_URL}/admin/assessments`, { waitUntil: "networkidle", timeout: 45000 });
    await aPage.waitForTimeout(1200);
    const researchText = await aPage.innerText("body");
    const hasCharts = /ROC|Calibration|XGBoost|Model Comparison/i.test(researchText);
    await aPage.screenshot({ path: path.join(SHOT_DIR, "obj6-03-admin-research-charts.png"), fullPage: false });

    await aPage.goto(`${BASE_URL}/admin/campaigns`, { waitUntil: "networkidle", timeout: 45000 });
    const closeCard = aPage.locator("div.space-y-4 > div").filter({ hasText: validTitle }).first();
    await closeCard.locator('button:has-text("Close & Record Outcome")').click();
    await aPage.waitForSelector(`text=Outcome: underfunded`, { timeout: 15000 });
    const { data: closedDb } = await adminService
      .from("campaigns")
      .select("publication_status, outcome_status")
      .eq("id", createdCampDb.id)
      .single();

    // Mobile check on /admin/campaigns
    await aPage.setViewportSize({ width: 390, height: 844 });
    await aPage.waitForTimeout(300);
    const mobileAdminCampOk = await checkLayout(aPage, "/admin/campaigns", "mobile");
    await aPage.screenshot({ path: path.join(SHOT_DIR, "obj6-04-admin-campaigns-mobile.png"), fullPage: false });

    record(
      "Admin",
      "Close campaign outcome & verify research charts (/admin/assessments & /admin/campaigns)",
      "Campaign closes with outcome_status='underfunded'; research charts present; mobile clean",
      `closed=${closedDb?.publication_status}/${closedDb?.outcome_status}, charts=${hasCharts}, mobOk=${mobileAdminCampOk}`,
      closedDb?.publication_status === "closed" && closedDb?.outcome_status === "underfunded" && hasCharts && mobileAdminCampOk
        ? "PASS"
        : "FAIL",
      "obj6-04-admin-campaigns-mobile.png"
    );
    await adminCtx.close();

    // Create a second published campaign for Donor UI browsing + Stripe checkout initiation
    const { data: donorCamp, error: dcErr } = await adminService
      .from("campaigns")
      .insert({
        charity_id: charityId,
        title: `Rural Solar Clinics ${ts}`,
        description: "Published donor-facing campaign verifying browsing, progress bar, and Stripe Checkout initiation.",
        category: "Clean Energy",
        country: "IN",
        funding_goal: 20000,
        currency: "INR",
        start_at: fixStart,
        deadline_at: fixDeadline,
        publication_status: "published",
        is_research_fixture: false,
      })
      .select()
      .single();
    if (dcErr) throw dcErr;
    createdCampaignIds.push(donorCamp.id);

    // =========================================================================
    // DONOR DESKTOP & MOBILE WORKFLOWS + REGRESSION PAGES
    // =========================================================================
    const donorCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await donorCtx.addCookies(donorAuth.cookies);
    const dPage = await donorCtx.newPage();
    attachMonitors(dPage, "donor", {
      expectedErrorSubstrings: ["/api/admin/", "/api/ml/viability", "403"],
    });

    // D1. Donor browsing published campaigns on /dashboard/charity -> navigate to /campaigns/[id]
    await dPage.goto(`${BASE_URL}/dashboard/charity`, { waitUntil: "networkidle", timeout: 45000 });
    await dPage.waitForSelector(`text=${donorCamp.title}`, { timeout: 15000 });
    const charityHtml = await dPage.innerText("body");
    const fixtureLeaked = charityHtml.includes(uiFixture.title);
    await dPage.screenshot({ path: path.join(SHOT_DIR, "obj6-05-donor-causes-campaigns.png"), fullPage: false });

    const campTile = dPage.locator("div").filter({ hasText: donorCamp.title }).first();
    await campTile.locator(`a[href="/campaigns/${donorCamp.id}"]`).first().click();
    await dPage.waitForURL((u) => u.pathname === `/campaigns/${donorCamp.id}`, { timeout: 15000 });
    await dPage.waitForSelector('button:has-text("Donate to Campaign")', { timeout: 15000 });
    const detailDeskOk = await checkLayout(dPage, `/campaigns/[id]`, "desktop");
    await dPage.screenshot({ path: path.join(SHOT_DIR, "obj6-06-donor-campaign-detail.png"), fullPage: false });

    // Mobile viewport check on /campaigns/[id]
    await dPage.setViewportSize({ width: 390, height: 844 });
    await dPage.waitForTimeout(300);
    const detailMobOk = await checkLayout(dPage, `/campaigns/[id]`, "mobile");
    await dPage.setViewportSize({ width: 1280, height: 800 });

    // Initiate Stripe Sandbox Checkout from /campaigns/[id]
    const ckRespProm = dPage.waitForResponse((r) => r.url().includes("/api/stripe/checkout"));
    await dPage.locator('button:has-text("Donate to Campaign")').click();
    const ckResp = await ckRespProm;
    await dPage.waitForURL((u) => u.hostname.includes("stripe.com"), { timeout: 20000 }).catch(() => {});
    const redirectedToStripe = dPage.url().includes("checkout.stripe.com");

    record(
      "Donor",
      "Browse published campaign, inspect progress, exclude research fixtures, & launch Stripe Checkout",
      "Shows published campaign, hides fixtures, opens checkout.stripe.com cleanly",
      `fixtureHidden=${!fixtureLeaked}, checkoutHttp=${ckResp.status()}, stripeHosted=${redirectedToStripe}, deskOk=${detailDeskOk}, mobOk=${detailMobOk}`,
      !fixtureLeaked && ckResp.status() === 200 && redirectedToStripe && detailDeskOk && detailMobOk ? "PASS" : "FAIL",
      "obj6-06-donor-campaign-detail.png"
    );

    // D2. Regression pages: /dashboard/subscription, /dashboard/billing, /dashboard/scores
    await dPage.goto(`${BASE_URL}/dashboard/subscription`, { waitUntil: "networkidle", timeout: 45000 });
    const subMobOk = await (async () => {
      await dPage.setViewportSize({ width: 390, height: 844 });
      await dPage.waitForTimeout(200);
      return checkLayout(dPage, "/dashboard/subscription", "mobile");
    })();
    await dPage.setViewportSize({ width: 1280, height: 800 });

    await dPage.goto(`${BASE_URL}/dashboard/billing`, { waitUntil: "networkidle", timeout: 45000 });
    const billingOk = /Billing|Payment/i.test(await dPage.innerText("body"));

    await dPage.goto(`${BASE_URL}/dashboard/scores`, { waitUntil: "networkidle", timeout: 45000 });
    await dPage.waitForTimeout(1000);
    const scoresText = await dPage.innerText("body");
    const scoresOk = /Impact Score/i.test(scoresText) && /Leaderboard/i.test(scoresText) && /Referral/i.test(scoresText);
    await dPage.screenshot({ path: path.join(SHOT_DIR, "obj6-07-donor-scores-leaderboard.png"), fullPage: false });

    record(
      "Regression",
      "Membership plans, billing history & Impact Score / Volunteering / Referral / Leaderboard UI",
      "All regression pages load cleanly with zero unexpected errors",
      `subMobOk=${subMobOk}, billingOk=${billingOk}, scoresOk=${scoresOk}`,
      subMobOk && billingOk && scoresOk ? "PASS" : "FAIL",
      "obj6-07-donor-scores-leaderboard.png"
    );

    // D3. Unauthorized donor access prevention on Admin campaigns, Admin ML assessments & ML prediction API
    await dPage.goto(`${BASE_URL}/admin/campaigns`, { waitUntil: "domcontentloaded", timeout: 25000 });
    await dPage.waitForTimeout(1500);
    const blockedAdminUi = !dPage.url().endsWith("/admin/campaigns") || !(await dPage.locator('button:has-text("New Finite-Goal Campaign")').isVisible().catch(() => false));
    const apiStatuses = await dPage.evaluate(async (campId) => {
      const r1 = await fetch("/api/admin/campaigns");
      const r2 = await fetch("/api/admin/assessments");
      const r3 = await fetch("/api/ml/viability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaign_id: campId }),
      });
      return { adminCamp: r1.status, adminAssess: r2.status, mlApi: r3.status };
    }, donorCamp.id);
    record(
      "Security",
      "Donor blocked from /admin/campaigns & restricted ML/admin APIs (403/redirect)",
      "Donor denied admin UI & 403 on protected APIs",
      `blockedUi=${blockedAdminUi}, statuses=${JSON.stringify(apiStatuses)}`,
      blockedAdminUi && apiStatuses.adminCamp === 403 && apiStatuses.adminAssess === 403 && apiStatuses.mlApi === 403 ? "PASS" : "FAIL"
    );

    await donorCtx.close();
  } finally {
    await browser.close();
    if (createdAssessmentIds.length > 0) {
      await adminService.from("campaign_viability_assessments").delete().in("id", createdAssessmentIds);
    }
    if (createdPaymentIds.length > 0) {
      await adminService.from("payments").delete().in("id", createdPaymentIds);
    }
    if (createdCampaignIds.length > 0) {
      await adminService.from("campaigns").delete().in("id", createdCampaignIds);
    }
    if (donorUserId) {
      await adminService.auth.admin.deleteUser(donorUserId).catch(() => {});
    }
  }

  console.log("\n=== RUNTIME QUALITY SUMMARY ===");
  console.log("Console Errors:", consoleErrors.length, consoleErrors);
  console.log("Page Errors:", pageErrors.length, pageErrors);
  console.log("Unexpected HTTP Errors:", unexpectedHttpErrors.length, unexpectedHttpErrors);
  const failedLayout = layoutChecks.filter((l) => !l.pass);
  console.log("Layout Overflows:", failedLayout.length, failedLayout);

  const passedWorkflows = results.filter((r) => r.status === "PASS").length;
  console.log(`\nSECTION 6 PLAYWRIGHT SUMMARY: ${passedWorkflows}/${results.length} WORKFLOWS PASSED`);
  fs.writeFileSync(
    "scratch/objective6_playwright_results.json",
    JSON.stringify({ results, consoleErrors, pageErrors, unexpectedHttpErrors, layoutChecks }, null, 2)
  );
  if (
    passedWorkflows !== results.length ||
    consoleErrors.length > 0 ||
    pageErrors.length > 0 ||
    unexpectedHttpErrors.length > 0 ||
    failedLayout.length > 0
  ) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("Fatal Playwright E2E error:", err);
  process.exit(1);
});
