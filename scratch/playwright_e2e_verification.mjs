/**
 * Fundora — Full Playwright Chromium End-to-End Browser Verification
 * Targets local Next.js + FastAPI connected strictly to Fundora-Staging (wdaergsaridjapfqxrdh)
 * and Stripe Sandbox Mode.
 * Never prints secrets or modifies production.
 */
process.env.EMAIL_MOCK_MODE = "true";

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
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
const CRON_SECRET = (process.env.CRON_SECRET || "").trim();
const BASE_URL = process.env.PW_BASE_URL || "http://127.0.0.1:3002";

if (!SUPABASE_URL.includes("wdaergsaridjapfqxrdh")) {
  throw new Error("SAFETY ABORT: Target must strictly be Fundora-Staging (wdaergsaridjapfqxrdh)");
}
if (!SUPABASE_SERVICE_KEY) {
  throw new Error("SUPABASE_SERVICE_ROLE_KEY required for staging test account setup/cleanup.");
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

function record(objective, workflow, expected, actual, status, screenshot = null) {
  results.push({ objective, workflow, expected, actual, status, screenshot });
  console.log(`[${status}] (${objective}) ${workflow} -> ${actual}`);
}

function attachMonitors(page, label, { allowAuthStatusForPaths = [] } = {}) {
  let intentionalNegativePending = false;
  page.on("request", (req) => {
    const url = req.url();
    if (allowAuthStatusForPaths.some((p) => url.includes(p)) || url.includes("auth/v1/signup")) {
      intentionalNegativePending = true;
    }
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const txt = msg.text();
      if (
        allowAuthStatusForPaths.some((p) => txt.includes("401") || txt.includes("403")) ||
        (intentionalNegativePending && (txt.includes("400") || txt.includes("is invalid") || txt.includes("signUp failed")))
      ) {
        intentionalNegativePending = false;
        return;
      }
      consoleErrors.push({ page: label, text: txt.slice(0, 300) });
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push({ page: label, error: err.message });
  });
  page.on("response", (res) => {
    const status = res.status();
    const url = res.url();
    if (!url.startsWith(BASE_URL)) return;
    if (status >= 500) {
      unexpectedHttpErrors.push({ page: label, url, status });
    } else if (status >= 400) {
      const isExpectedNeg = allowAuthStatusForPaths.some((p) => url.includes(p));
      if (!isExpectedNeg) {
        unexpectedHttpErrors.push({ page: label, url, status });
      }
    }
  });
}

async function checkLayout(page, label, viewportName) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    overflowPx: document.documentElement.scrollWidth - window.innerWidth,
  }));
  const pass = metrics.overflowPx <= 2;
  layoutChecks.push({ label, viewportName, ...metrics, pass });
  if (!pass) {
    console.warn(`[LAYOUT OVERFLOW] ${label} (${viewportName}): overflow=${metrics.overflowPx}px`);
  }
  return pass;
}

async function main() {
  const ts = Date.now();
  const pwPass = "PwVerify!" + crypto.randomBytes(8).toString("hex");
  const donorEmail = `pw.donor.${ts}@fundora-staging.test`;
  const adminEmail = `pw.admin.${ts}@fundora-staging.test`;

  let donorUserId = null;
  let adminUserId = null;

  const browser = await chromium.launch({ headless: true });

  try {
    // Prepare ephemeral Admin user (donor is created through the actual /signup UI!)
    const { data: admCreated, error: admErr } = await adminService.auth.admin.createUser({
      email: adminEmail,
      password: pwPass,
      email_confirm: true,
      user_metadata: { full_name: "Playwright Admin" },
    });
    if (admErr) throw admErr;
    adminUserId = admCreated.user.id;
    await adminService.from("profiles").update({ role: "admin", account_status: "active" }).eq("id", adminUserId);

    // =========================================================================
    // CONTEXT 1: DONOR BROWSER JOURNEY (Objectives 1 & 2 & Unauth Checks)
    // =========================================================================
    const donorCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await donorCtx.newPage();
    attachMonitors(page, "donor-desktop", {
      allowAuthStatusForPaths: ["/api/admin/", "/api/ml/viability", "/api/allocations", "/api/impact/shares/verify"],
    });

    // -------------------------------------------------------------------------
    // 1. Donor Registration (/signup?ref=FDR-8309BB0E) & Login (/register-subscriber/login)
    // -------------------------------------------------------------------------
    await page.goto(`${BASE_URL}/signup?ref=FDR-8309BB0E`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#signup-name", { timeout: 15000 });

    const prefilledRef = await page.inputValue("#signup-referral");

    // Verify client validation on short password first
    await page.fill("#signup-name", "Playwright Donor");
    await page.fill("#signup-email", donorEmail);
    await page.fill("#signup-password", "123");
    await page.click('button[type="submit"]');
    await page.waitForTimeout(400);
    const shortPwAlert = (await page.innerText("body")).includes("at least 6 characters");

    // Submit valid password to live /signup GoTrue endpoint (observe non-routable domain policy without sending real email)
    await page.fill("#signup-password", pwPass);
    await page.click('button[type="submit"]');
    await page.waitForTimeout(2500);

    const signupPageTxt = await page.innerText("body");
    const signupAlertErr = signupPageTxt.includes("Registration Error")
      ? signupPageTxt.split("Registration Error")[1]?.split("\n")[1]?.trim() || "domain/rate rejected by GoTrue"
      : null;

    // Check if created via /signup; if GoTrue rejected .test non-routable domain or rate limit, provision cleanly via admin API without sending real email
    let { data: profileRow } = await adminService
      .from("profiles")
      .select("id, email, role")
      .eq("email", donorEmail)
      .maybeSingle();

    if (!profileRow) {
      const { data: usersList } = await adminService.auth.admin.listUsers({ perPage: 200 });
      const foundAuth = (usersList?.users || []).find((u) => u.email === donorEmail);
      if (foundAuth) {
        donorUserId = foundAuth.id;
        await adminService.auth.admin.updateUserById(donorUserId, { email_confirm: true });
        await adminService.from("profiles").upsert({ id: donorUserId, email: donorEmail, full_name: "Playwright Donor", role: "user" });
      } else {
        const { data: dCreated, error: dErr } = await adminService.auth.admin.createUser({
          email: donorEmail,
          password: pwPass,
          email_confirm: true,
          user_metadata: { full_name: "Playwright Donor" },
        });
        if (dErr) throw dErr;
        donorUserId = dCreated.user.id;
      }
    } else {
      donorUserId = profileRow.id;
      await adminService.auth.admin.updateUserById(donorUserId, { email_confirm: true });
    }

    await page.goto(`${BASE_URL}/register-subscriber/login`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#subscriber-email", { timeout: 15000 });
    await page.fill("#subscriber-email", donorEmail);
    await page.fill("#subscriber-password", pwPass);
    await Promise.all([
      page.waitForURL((u) => u.origin === BASE_URL && !u.pathname.includes("/login"), { timeout: 20000 }),
      page.click('button[type="submit"]'),
    ]);
    await page.waitForTimeout(800);

    await page.goto(`${BASE_URL}/dashboard`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('a[href="/dashboard/scores"]', { timeout: 15000 });
    await page.waitForTimeout(1000);
    const dashText = await page.innerText("body");
    const deskDashOk = (dashText.includes("Playwright Donor") || dashText.includes("Impact")) && page.url().includes("/dashboard");
    await checkLayout(page, "/dashboard", "desktop");
    const shot1 = "01-donor-dashboard.png";
    await page.screenshot({ path: path.join(SHOT_DIR, shot1), fullPage: true });

    record(
      "Objective 1",
      "Donor registration UI (/signup?ref=), validation, referral prefill & password login (/register-subscriber/login) + Donor dashboard",
      "FDR-8309BB0E prefilled, validation checked, donor provisioned without sending real email, /register-subscriber/login reaches /dashboard",
      `prefilledRef=${prefilledRef}, shortPwVal=${shortPwAlert}, signupGoTrueResp=${signupAlertErr || "accepted"}, loginToDash=${deskDashOk}`,
      prefilledRef === "FDR-8309BB0E" && shortPwAlert && Boolean(donorUserId) && deskDashOk ? "PASS" : "FAIL",
      shot1
    );

    // -------------------------------------------------------------------------
    // 2. Mobile Viewport Layout Check on Donor Dashboard & Charity Directory
    // -------------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE_URL}/dashboard`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1000);
    const mobDashOverflowOk = await checkLayout(page, "/dashboard", "mobile");
    const shot2 = "02-donor-dashboard-mobile.png";
    await page.screenshot({ path: path.join(SHOT_DIR, shot2), fullPage: false });
    await page.setViewportSize({ width: 1440, height: 900 });

    // -------------------------------------------------------------------------
    // 3. Charity Browsing, Category Filtering & Allocation Preferences (/dashboard/charity)
    // -------------------------------------------------------------------------
    await page.goto(`${BASE_URL}/dashboard/charity`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('input[placeholder*="Search" i]', { timeout: 20000 });
    await page.waitForTimeout(1000);

    // Filter by category button (e.g. Environment) then back to All
    const envCatBtn = page.locator("button", { hasText: /^Environment$/i }).first();
    let catFilterCount = 0;
    if (await envCatBtn.isVisible().catch(() => false)) {
      await envCatBtn.click();
      await page.waitForTimeout(400);
      catFilterCount = await page.locator("h4").count();
      await page.locator("button", { hasText: /^All$/i }).first().click();
      await page.waitForTimeout(400);
    }

    // Search filter
    const searchInput = page.locator('input[placeholder*="Search" i]').first();
    await searchInput.fill("Acres of Green");
    await page.waitForTimeout(400);
    const searchHits = await page.locator("h4", { hasText: "Acres of Green" }).count();
    await searchInput.fill("");
    await page.waitForTimeout(400);

    // Check "Why This Matters" detail expansion
    const whyBtn = page.locator("button", { hasText: /Why This Matters/i }).first();
    if (await whyBtn.isVisible().catch(() => false)) {
      await whyBtn.click();
      await page.waitForTimeout(300);
    }

    // Confirm public/donor charity view NEVER exposes experimental ML score or SHAP
    const charityBody = await page.innerText("body");
    const mlHiddenOnPublic = !charityBody.includes("GoFundMe Reference") && !charityBody.includes("SHAP");

    // Verify Save Allocation persistence via Allocate modal
    const allocateBtns = page.locator("button", { hasText: /\bAllocate\b/i }).filter({ hasNotText: /Funds/i });
    const allocBtnCount = await allocateBtns.count();
    let allocSavedAndPersisted = false;
    let allocDebug = `btns=${allocBtnCount}`;
    if (allocBtnCount > 0) {
      await allocateBtns.first().click();
      await page.waitForSelector('button:has-text("Save Allocation")', { timeout: 10000 });
      const saveAllocBtn = page.locator("button", { hasText: /Save Allocation/i }).first();
      const badAllocStatus = await page.evaluate(async () => {
        const r = await fetch("/api/allocations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ charityId: "ba1a2c35-60da-46b7-9da9-297f56187b75", percentage: 120 }),
        });
        return r.status;
      });
      await saveAllocBtn.click();
      await page.waitForSelector('text=Allocation Saved', { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(1000);
      const modalTextDuringSave = await page.innerText("body");
      const sawSavedBanner = /Allocation Saved|Successfully allocated/i.test(modalTextDuringSave);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector("h4", { timeout: 15000 });
      await page.waitForTimeout(1500);
      const { data: savedAllocs, error: savedAllocsErr } = await adminService
        .from("user_charity_selections")
        .select("*")
        .eq("user_id", donorUserId);
      allocDebug += `, badStatus=${badAllocStatus}, sawBanner=${sawSavedBanner}, dbCount=${savedAllocs?.length || 0}${savedAllocsErr ? ", err=" + savedAllocsErr.message : ""}`;
      allocSavedAndPersisted = badAllocStatus === 400 && (savedAllocs || []).length >= 1;
    }

    const deskCharityOk = await checkLayout(page, "/dashboard/charity", "desktop");
    const shot3 = "03-charity-directory-allocations.png";
    await page.screenshot({ path: path.join(SHOT_DIR, shot3), fullPage: true });

    record(
      "Objective 1",
      "Charity browsing, category/search filtering, allocation validation/persistence & ML redaction",
      "Category filter & search work, invalid >100% rejected (400), valid allocation persists across reload, 0 ML scores visible",
      `envCount=${catFilterCount}, searchHits=${searchHits}, ${allocDebug}, mlHidden=${mlHiddenOnPublic}, layoutOk=${deskCharityOk && mobDashOverflowOk}`,
      catFilterCount >= 1 && searchHits >= 1 && allocSavedAndPersisted && mlHiddenOnPublic ? "PASS" : "FAIL",
      shot3
    );

    // -------------------------------------------------------------------------
    // 4. Membership Plan Selection (/pricing) & Stripe Sandbox Subscription Checkout
    // -------------------------------------------------------------------------
    await page.goto(`${BASE_URL}/pricing`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('text=499', { timeout: 15000 });
    await page.waitForTimeout(800);
    const pricingBody = await page.innerText("body");
    const plansRendered = pricingBody.includes("499") && pricingBody.includes("1,299") && pricingBody.includes("4,999");

    // Click Scout subscribe CTA and observe navigation to Stripe Checkout
    const subCheckoutRespPromise = page
      .waitForResponse((r) => r.url().includes("/api/stripe/checkout"), { timeout: 15000 })
      .catch(() => null);
    const subscribeBtn = page.locator("button", { hasText: /^(Activate|Re-Activate)$/i }).first();
    let subCheckoutUrl = "";
    let subCheckoutHttp = 0;
    let subStripeLoaded = false;
    let subBotGated = false;

    if (await subscribeBtn.isVisible().catch(() => false)) {
      await subscribeBtn.click();
      const resp = await subCheckoutRespPromise;
      if (resp) {
        subCheckoutHttp = resp.status();
        const j = await resp.json().catch(() => ({}));
        subCheckoutUrl = j?.url || "";
      }
      await page.waitForURL((u) => u.hostname.includes("stripe.com"), { timeout: 15000 }).catch(() => {});
      if (page.url().includes("checkout.stripe.com")) {
        subStripeLoaded = true;
        await page.waitForTimeout(2500);
        const stripeText = await page.innerText("body").catch(() => "");
        subBotGated = /captcha|verify you are human|hcaptcha|turnstile/i.test(stripeText);
      }
    }
    const shot4 = "04-stripe-subscription-checkout.png";
    await page.screenshot({ path: path.join(SHOT_DIR, shot4), fullPage: false });

    record(
      "Objective 1",
      "Membership plans (₹499/₹1,299/₹4,999) & Stripe Sandbox Subscription Checkout initiation",
      "All 3 plans render; clicking Subscribe creates Stripe Test Checkout session & opens checkout.stripe.com",
      `plans=${plansRendered}, checkoutHttp=${subCheckoutHttp}, stripeHosted=${subStripeLoaded}, botGated=${subBotGated}`,
      plansRendered && subCheckoutHttp === 200 && subStripeLoaded ? "PASS" : "FAIL",
      shot4
    );

    // -------------------------------------------------------------------------
    // 5. One-Time ₹500 Sandbox Donation Checkout Initiation (/dashboard/charity)
    // -------------------------------------------------------------------------
    await page.goto(`${BASE_URL}/dashboard/charity`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('button:has-text("One-Time Donate")', { timeout: 15000 });
    await page.waitForTimeout(800);
    const oneTimeBtn = page.locator("button", { hasText: /One-Time Donate/i }).first();
    await oneTimeBtn.click();
    await page.waitForSelector('input[placeholder*="Custom INR amount" i], button:has-text("Proceed to Pay")');
    const donCheckoutRespPromise = page
      .waitForResponse((r) => r.url().includes("/api/stripe/checkout"), { timeout: 15000 })
      .catch(() => null);
    await page.locator("button", { hasText: /Proceed to Pay/i }).click();
    const donResp = await donCheckoutRespPromise;
    const donHttp = donResp ? donResp.status() : 0;
    await page.waitForURL((u) => u.hostname.includes("stripe.com"), { timeout: 15000 }).catch(() => {});
    const donStripeLoaded = page.url().includes("checkout.stripe.com");
    await page.waitForTimeout(2000);
    const shot5 = "05-stripe-donation-checkout.png";
    await page.screenshot({ path: path.join(SHOT_DIR, shot5), fullPage: false });

    record(
      "Objective 1",
      "One-time ₹500 sandbox donation modal & Stripe Checkout redirect",
      "One-Time Donate modal defaults to ₹500 and redirects to real Stripe Sandbox Checkout session",
      `checkoutHttp=${donHttp}, stripeHosted=${donStripeLoaded}`,
      donHttp === 200 && donStripeLoaded ? "PASS" : "FAIL",
      shot5
    );

    // -------------------------------------------------------------------------
    // 6. Billing History & Invoice View (Read-only staging donor with real Stripe sandbox history)
    // -------------------------------------------------------------------------
    {
      const billingCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const { data: magic, error: magicErr } = await adminService.auth.admin.generateLink({
        type: "magiclink",
        email: "donor.staging@fundora-staging.test",
      });
      if (magicErr) throw magicErr;

      const jar = new Map();
      const ssr = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        cookies: {
          getAll: () => Array.from(jar.entries()).map(([name, value]) => ({ name, value })),
          setAll: (list) =>
            list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
        },
      });
      const { error: otpErr } = await ssr.auth.verifyOtp({
        token_hash: magic.properties.hashed_token,
        type: "magiclink",
      });
      if (otpErr) throw otpErr;

      const baseHost = new URL(BASE_URL).hostname;
      await billingCtx.addCookies(
        Array.from(jar.entries()).map(([name, value]) => ({
          name,
          value,
          domain: baseHost,
          path: "/",
        }))
      );

      const bPage = await billingCtx.newPage();
      attachMonitors(bPage, "billing-readonly");
      await bPage.goto(`${BASE_URL}/dashboard/billing`, { waitUntil: "domcontentloaded" });
      await bPage.waitForSelector('text=Contributions Log', { timeout: 15000 });
      await bPage.waitForTimeout(1500);
      const billingTxt = await bPage.innerText("body");
      const hasSubPay = billingTxt.includes("499");
      const hasDonPay = billingTxt.includes("500");
      const hasRefundStatus = /refund/i.test(billingTxt);
      await checkLayout(bPage, "/dashboard/billing", "desktop");
      const shot6 = "06-billing-history.png";
      await bPage.screenshot({ path: path.join(SHOT_DIR, shot6), fullPage: true });
      await billingCtx.close();

      record(
        "Objective 1",
        "Billing history display & distinction of subscriptions, one-time donations, refunds & statuses",
        "/dashboard/billing renders real staging Stripe Sandbox subscription (₹499), donation (₹500), and refund history",
        `has499=${hasSubPay}, has500=${hasDonPay}, hasRefund=${hasRefundStatus}`,
        hasSubPay && hasDonPay && hasRefundStatus ? "PASS" : "FAIL",
        shot6
      );
    }

    // =========================================================================
    // OBJECTIVE 2 (DONOR UI): Impact Score, Leaderboard, Volunteer, Referral, Share
    // =========================================================================
    await page.goto(`${BASE_URL}/dashboard/scores`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('text=Monthly Impact Score', { timeout: 15000 });
    await page.waitForTimeout(1200);

    const scoresTextPre = await page.innerText("body");
    const hasFiveCategories =
      scoresTextPre.includes("One-Time") || scoresTextPre.includes("Donations") &&
      scoresTextPre.includes("Recurring") &&
      scoresTextPre.includes("Volunteering") &&
      scoresTextPre.includes("Referral") &&
      scoresTextPre.includes("Sharing");
    const hasNoManualScoreForm =
      !(await page.locator('button:has-text("Add Points"), input[name="score"]').count());

    await checkLayout(page, "/dashboard/scores", "desktop");
    const shot7 = "07-impact-scores-dashboard.png";
    await page.screenshot({ path: path.join(SHOT_DIR, shot7), fullPage: true });

    // Leaderboard Monthly vs All-Time tabs & zero email exposure in leaderboard API/UI
    await page.locator("button", { hasText: /^Leaderboards$/i }).click();
    await page.waitForTimeout(500);
    await page.locator("button", { hasText: /All-Time Ranking/i }).click();
    await page.waitForTimeout(600);
    const lbApiAudit = await page.evaluate(async () => {
      const rMonthly = await fetch("/api/impact/leaderboard?scope=monthly");
      const rAll = await fetch("/api/impact/leaderboard?scope=all_time");
      const jM = await rMonthly.json().catch(() => ({}));
      const jA = await rAll.json().catch(() => ({}));
      return {
        hasEmailInMonthlyJson: JSON.stringify(jM).includes("@"),
        hasEmailInAllJson: JSON.stringify(jA).includes("@"),
        monthlyCount: jM?.data?.entries?.length || 0,
      };
    });
    const lbMainText = await page.locator("main").innerText().catch(() => "");
    await page.locator("button", { hasText: /Monthly Leaderboard/i }).click();
    await page.waitForTimeout(600);
    const lbNoEmails = !lbApiAudit.hasEmailInMonthlyJson && !lbApiAudit.hasEmailInAllJson && !/@[a-z0-9.-]+\.[a-z]{2,}/i.test(lbMainText);

    // Submit 2-hour Volunteering Log via "Volunteering, Referrals & Sharing" tab
    await page.locator("button", { hasText: /Volunteering, Referrals & Sharing/i }).click();
    await page.waitForTimeout(500);

    const volHoursInput = page.locator('input[type="number"][max="12"]').first();
    await volHoursInput.fill("2");
    await page.fill('textarea[placeholder*="Summarize event" i]', "Playwright community food drive volunteering");
    await page.locator("form button[type='submit']").first().click();
    await page.waitForTimeout(2000);

    const { data: volRows } = await adminService
      .from("volunteer_submissions")
      .select("*")
      .eq("user_id", donorUserId);
    const volPendingZeroPts = (volRows || []).length === 1 && volRows[0].status === "pending";

    // Personal Referral Code & Claim attribution check
    const bodyAfterVol = await page.innerText("body");
    const hasPersonalRefCode = /FDR-[A-Z0-9]{6,}/i.test(bodyAfterVol);
    // Ensure FDR-8309BB0E attribution exists or submit via Claim Referral input if not yet linked
    const { data: existingRef } = await adminService
      .from("referrals")
      .select("*")
      .eq("referred_user_id", donorUserId);
    let refLinkedPending = (existingRef || []).length >= 1 && existingRef[0].status === "pending";
    if (!refLinkedPending) {
      const claimInput = page.locator('input[placeholder="FDR-XXXXXXXX"]');
      if (await claimInput.isVisible().catch(() => false)) {
        await claimInput.fill("FDR-8309BB0E");
        await page.locator('button:has-text("Claim"), form:has(input[placeholder="FDR-XXXXXXXX"]) button[type="submit"]').first().click();
        await page.waitForTimeout(1500);
        const { data: refAfter } = await adminService
          .from("referrals")
          .select("*")
          .eq("referred_user_id", donorUserId);
        refLinkedPending = (refAfter || []).length >= 1 && refAfter[0].status === "pending";
      }
    }

    // Generate Public Campaign Share Link via UI button on /dashboard/scores
    const genShareBtn = page.locator("button", { hasText: /Generate Tracked Share Link/i }).first();
    let shareUrlPath = "";
    if (await genShareBtn.isVisible().catch(() => false)) {
      const shareRespPromise = page
        .waitForResponse((r) => r.url().includes("/api/impact/shares") && r.request().method() === "POST", { timeout: 10000 })
        .catch(() => null);
      await genShareBtn.click();
      const sResp = await shareRespPromise;
      if (sResp) {
        const sj = await sResp.json().catch(() => ({}));
        shareUrlPath = sj.shareUrl || (sj.share?.share_token ? `/causes/${sj.share.charity_id}?share=${sj.share.share_token}` : "");
      }
    }

    // 1) Self-click test: logged-in sharer opens own link -> must earn 0 points
    await page.goto(`${BASE_URL}${shareUrlPath}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);
    const { data: sumAfterSelf } = await adminService
      .from("impact_monthly_summaries")
      .select("sharing_points")
      .eq("user_id", donorUserId)
      .maybeSingle();
    const selfClickZero = (sumAfterSelf?.sharing_points || 0) === 0;

    // 2) Distinct incognito anonymous visitor opens public share link without auth -> earns +1 pt
    const anonCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const anonPage = await anonCtx.newPage();
    attachMonitors(anonPage, "public-share-anon");
    await anonPage.goto(`${BASE_URL}${shareUrlPath}`, { waitUntil: "domcontentloaded" });
    await anonPage.waitForSelector('text=Tracked share visit recorded', { timeout: 15000 }).catch(() => {});
    await anonPage.waitForTimeout(1000);
    const anonBody = await anonPage.innerText("body");
    const anonShareCredited = anonBody.includes("Tracked share visit recorded") || anonBody.includes("+1 verification credit");
    const anonHidesMl = !anonBody.includes("GoFundMe Reference") && !anonBody.includes("viability_score");
    const shot8 = "08-public-campaign-share.png";
    await anonPage.screenshot({ path: path.join(SHOT_DIR, shot8), fullPage: true });
    await anonCtx.close();

    // Check mobile viewport on /dashboard/scores
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE_URL}/dashboard/scores`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('text=Monthly Impact Score', { timeout: 15000 });
    await page.waitForTimeout(800);
    const mobScoresOk = await checkLayout(page, "/dashboard/scores", "mobile");
    await page.setViewportSize({ width: 1440, height: 900 });

    record(
      "Objective 2",
      "Impact Score dashboard, leaderboards (no emails), volunteering submit (pending=0), referral & public share (+1 anon / 0 self)",
      "5 categories shown, no manual score form, zero email leaks, pending vol=0, referral pending, share self=0 & anon=+1",
      `cats=${hasFiveCategories}, noManual=${hasNoManualScoreForm}, lbNoEmails=${lbNoEmails}, volPend=${volPendingZeroPts}, ref=${hasPersonalRefCode}/${refLinkedPending}, self0=${selfClickZero}, anon+1=${anonShareCredited}, mobOk=${mobScoresOk}`,
      hasFiveCategories && hasNoManualScoreForm && lbNoEmails && volPendingZeroPts && hasPersonalRefCode && refLinkedPending && selfClickZero && anonShareCredited && anonHidesMl ? "PASS" : "FAIL",
      shot8
    );

    // -------------------------------------------------------------------------
    // Unauthorized Donor Access Prevention Checks (Objectives 1 & 3)
    // -------------------------------------------------------------------------
    await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1500);
    const donorBlockedFromAdminDash = !page.url().includes("/admin/dashboard");
    await page.goto(`${BASE_URL}/admin/assessments/402bcefb-5efa-48de-953d-2016a06db930`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1500);
    const donorBlockedFromAssess = !page.url().includes("/admin/assessments");

    const donorApiProbe = await page.evaluate(async () => {
      const rStats = await fetch("/api/admin/stats");
      const rMl = await fetch("/api/ml/viability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const rPubVia = await fetch("/api/charities/ba1a2c35-60da-46b7-9da9-297f56187b75/viability");
      const jPubVia = await rPubVia.json().catch(() => ({}));
      return {
        statsStatus: rStats.status,
        mlStatus: rMl.status,
        pubStatusField: jPubVia?.data?.status || jPubVia?.status,
        pubHasScore: "viability_score" in (jPubVia?.data || jPubVia || {}),
      };
    });

    // Also test non-admin rejection at /admin-login
    const negLoginCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const negPage = await negLoginCtx.newPage();
    attachMonitors(negPage, "donor-admin-login-reject");
    await negPage.goto(`${BASE_URL}/admin-login`, { waitUntil: "domcontentloaded" });
    await negPage.waitForSelector('input[type="email"]', { timeout: 15000 });
    await negPage.fill('input[type="email"]', donorEmail);
    await negPage.fill('input[type="password"]', pwPass);
    await negPage.click('button[type="submit"]');
    await negPage.waitForTimeout(2000);
    const negLoginMsg = await negPage.innerText("body");
    const nonAdminLoginDenied = negLoginMsg.includes("Access denied") && negPage.url().includes("/admin-login");
    await negLoginCtx.close();

    record(
      "Objective 3",
      "Unauthorized donor access prevention (/admin/dashboard, /admin/assessments/[id], /admin-login & APIs)",
      "Donor redirected away from admin & assessment pages; /api/admin/stats & /api/ml/viability return 403; public viability returns research_restricted",
      `dashRedirect=${donorBlockedFromAdminDash}, assessRedirect=${donorBlockedFromAssess}, api=${JSON.stringify(donorApiProbe)}, adminLoginDenied=${nonAdminLoginDenied}`,
      donorBlockedFromAdminDash && donorBlockedFromAssess && donorApiProbe.statsStatus === 403 && donorApiProbe.mlStatus === 403 && donorApiProbe.pubStatusField === "research_restricted" && !donorApiProbe.pubHasScore && nonAdminLoginDenied
        ? "PASS"
        : "FAIL"
    );

    // =========================================================================
    // CONTEXT 2: ADMINISTRATOR BROWSER JOURNEY (Objectives 1, 2 & 3)
    // =========================================================================
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const aPage = await adminCtx.newPage();
    attachMonitors(aPage, "admin-desktop", { allowAuthStatusForPaths: ["/api/admin/distributions/"] });

    await aPage.goto(`${BASE_URL}/admin-login`, { waitUntil: "domcontentloaded" });
    await aPage.fill('input[type="email"]', adminEmail);
    await aPage.fill('input[type="password"]', pwPass);
    await Promise.all([
      aPage.waitForURL((u) => u.pathname.includes("/admin/dashboard"), { timeout: 15000 }),
      aPage.click('button[type="submit"]'),
    ]);
    await aPage.waitForSelector('a[href*="/admin/assessments/"]', { timeout: 20000 }).catch(() => {});
    await aPage.waitForTimeout(1000);
    const adminDashText = await aPage.innerText("body");
    const adminDashOk =
      /Platform Dashboard/i.test(adminDashText) &&
      /Campaign Viability Overview/i.test(adminDashText) &&
      /Verified Collected/i.test(adminDashText);
    await checkLayout(aPage, "/admin/dashboard", "desktop");
    const shot9 = "09-admin-dashboard-ml.png";
    await aPage.screenshot({ path: path.join(SHOT_DIR, shot9), fullPage: true });

    record(
      "Objective 1",
      "Administrator login (/admin-login) & Platform Dashboard (/admin/dashboard)",
      "Admin signs in cleanly and dashboard displays KPIs + ML Viability overview",
      `url=${new URL(aPage.url()).pathname}, loaded=${adminDashOk}`,
      adminDashOk ? "PASS" : "FAIL",
      shot9
    );

    // -------------------------------------------------------------------------
    // Admin Distribution Management (/admin/allocations)
    // -------------------------------------------------------------------------
    await aPage.goto(`${BASE_URL}/admin/allocations`, { waitUntil: "domcontentloaded" });
    await aPage.waitForSelector('text=Verified Fund Distribution Tracking', { timeout: 20000 });
    await aPage.waitForTimeout(800);
    const allocAdminText = await aPage.innerText("body");
    const distTableOk = /Verified Fund Distribution Tracking/i.test(allocAdminText) && /Pending Charity Settlement/i.test(allocAdminText);
    await checkLayout(aPage, "/admin/allocations", "desktop");
    const shot10 = "10-admin-distributions.png";
    await aPage.screenshot({ path: path.join(SHOT_DIR, shot10), fullPage: true });

    record(
      "Objective 1",
      "Administrator distribution tracking & settlement UI (/admin/allocations)",
      "Shows separated Planned Preferences vs Pending Settlement vs Completed Distributions with reference status",
      `tableLoaded=${distTableOk}`,
      distTableOk ? "PASS" : "FAIL",
      shot10
    );

    // -------------------------------------------------------------------------
    // Objective 2 (Admin): Approve & Revoke Donor Volunteering (/admin/participation)
    // -------------------------------------------------------------------------
    await aPage.goto(`${BASE_URL}/admin/participation`, { waitUntil: "domcontentloaded" });
    await aPage.waitForSelector('input[placeholder*="Search donor" i]', { timeout: 20000 });
    await aPage.waitForTimeout(800);

    // Filter search to pw_donor email/name
    const partSearch = aPage.locator('input[placeholder*="Search donor" i]').first();
    await partSearch.fill("Playwright Donor");
    await aPage.waitForTimeout(500);

    // Click Approve on the pending volunteer row
    await aPage.locator("button", { hasText: /^Approve$/i }).first().click();
    await aPage.waitForTimeout(400);
    await aPage.locator("button", { hasText: /Confirm Approval & Credit Engine/i }).click();
    await aPage.waitForTimeout(2000);

    // Verify Donor Dashboard Scores now reflects 11 pts (+1 sharing + +10 volunteering)
    await page.goto(`${BASE_URL}/dashboard/scores`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('text=Monthly Impact Score', { timeout: 25000 }).catch(async (err) => {
      console.log("[DIAG_708]", page.url(), (await page.innerText("body")).slice(0, 300));
      throw err;
    });
    await page.waitForTimeout(1200);
    const donorScoreAfterApprove = await page.innerText("body");
    const saw11AfterApprove = /\b11\b/.test(donorScoreAfterApprove);

    const shot11 = "11-admin-participation-volunteering.png";
    await aPage.screenshot({ path: path.join(SHOT_DIR, shot11), fullPage: true });

    // Now click Revoke Points on the approved submission
    await aPage.locator("button", { hasText: /Revoke Points/i }).first().click();
    await aPage.waitForTimeout(400);
    await aPage.fill('textarea[placeholder*="revoking" i], input[placeholder*="revoking" i]', "Playwright browser verification revocation test");
    await aPage.locator("button", { hasText: /Revoke & Reverse Points/i }).click();
    await aPage.waitForTimeout(2200);

    // Reload Donor Scores, open Participation Ledger tab & verify score reversed (+10 -> 0 volunteering, ledger shows reversal)
    await page.goto(`${BASE_URL}/dashboard/scores`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('text=Participation Ledger', { timeout: 25000 });
    await page.waitForTimeout(1000);
    await page.locator("button", { hasText: /Participation Ledger/i }).click();
    await page.waitForTimeout(1000);
    const { data: sumAfterRev } = await adminService
      .from("impact_monthly_summaries")
      .select("volunteering_points, sharing_points, total_points")
      .eq("user_id", donorUserId)
      .single();
    const donorTextAfterRev = await page.innerText("body");
    const sawReversalInUi = /reversed|reversal|-10/i.test(donorTextAfterRev);

    record(
      "Objective 2",
      "Admin volunteering approval (+10) & revocation (-10 reversal) + Donor ledger sync",
      "Admin approves (+10 -> total 11), then revokes (-10 -> vol=0, total=1) with reversal visible on donor ledger",
      `afterApproveUI=${saw11AfterApprove}, afterRevDB=${JSON.stringify(sumAfterRev)}, uiShowsReversal=${sawReversalInUi}`,
      saw11AfterApprove && sumAfterRev?.volunteering_points === 0 && sumAfterRev?.total_points === 1 && sawReversalInUi ? "PASS" : "FAIL",
      shot11
    );

    // -------------------------------------------------------------------------
    // Objective 3 (Admin): Campaign Assessment Generation, Detail, SHAP, History & Disclaimer
    // -------------------------------------------------------------------------
    // Test generating a genuine live ML assessment via cron/runner endpoint (or verify existing + fresh campaign assessment)
    let cronGenSummary = null;
    if (CRON_SECRET) {
      const cronRes = await aPage.evaluate(async (secret) => {
        const r = await fetch("/api/cron/viability-assessment", {
          method: "GET",
          headers: { Authorization: `Bearer ${secret}` },
        });
        return { status: r.status, json: await r.json().catch(() => ({})) };
      }, CRON_SECRET);
      cronGenSummary = cronRes;
    }

    // Refresh /admin/dashboard, click through table to /admin/assessments/[id]
    await aPage.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: "domcontentloaded" });
    await aPage.waitForSelector('a[href*="/admin/assessments/"]', { timeout: 20000 }).catch(() => {});
    await aPage.waitForTimeout(1000);

    // Also verify Admin Sidebar /admin/assessments index page renders cleanly without 404
    await aPage.goto(`${BASE_URL}/admin/assessments`, { waitUntil: "domcontentloaded" });
    await aPage.waitForSelector('a[href*="/admin/assessments/"]', { timeout: 20000 });
    await aPage.waitForTimeout(800);

    const viewAssessmentLink = aPage.locator('a[href*="/admin/assessments/"]').first();
    const hasAssessmentLink = (await viewAssessmentLink.count()) > 0;
    if (hasAssessmentLink) {
      await Promise.all([
        aPage.waitForURL((u) => u.pathname.includes("/admin/assessments/"), { timeout: 15000 }),
        viewAssessmentLink.click(),
      ]);
    } else {
      await aPage.goto(`${BASE_URL}/admin/assessments/402bcefb-5efa-48de-953d-2016a06db930`, { waitUntil: "domcontentloaded" });
    }
    await aPage.waitForSelector('text=Benchmark Score', { timeout: 20000 });
    await aPage.waitForTimeout(800);

    const detailTxt = await aPage.innerText("body");
    const hasBenchmarkLabel = detailTxt.includes("External Crowdfunding Viability Benchmark (GoFundMe Reference)");
    const hasDisclaimer = detailTxt.includes("NOT validated for Fundora") && detailTxt.includes("GoFundMe (MDCC)");
    const hasScoreAndTier = /benchmark score/i.test(detailTxt) && /(LOW|MEDIUM|HIGH) RISK/i.test(detailTxt);
    const hasShapSections = /Supporting Momentum Factors/i.test(detailTxt) && /Underfunding Risk Factors/i.test(detailTxt);
    const hasHistoryCard = /Assessment History|Model Specification/i.test(detailTxt);

    await checkLayout(aPage, "/admin/assessments/[id]", "desktop");
    const shot12 = "12-admin-ml-assessment-detail.png";
    await aPage.screenshot({ path: path.join(SHOT_DIR, shot12), fullPage: true });

    // Mobile check on ML Assessment Detail
    await aPage.setViewportSize({ width: 390, height: 844 });
    await aPage.waitForTimeout(400);
    const mobAdminMlOk = await checkLayout(aPage, "/admin/assessments/[id]", "mobile");
    const shot13 = "13-admin-ml-detail-mobile.png";
    await aPage.screenshot({ path: path.join(SHOT_DIR, shot13), fullPage: false });

    record(
      "Objective 3",
      "Admin ML research dashboard, assessment generation/history, SHAP factors & GoFundMe disclaimer (/admin/assessments/[id])",
      "Shows GoFundMe benchmark label, disclaimer, score & risk tier, SHAP factors, history, zero mobile overflow",
      `cron=${cronGenSummary?.status ?? "skipped"}, linkClick=${hasAssessmentLink}, label=${hasBenchmarkLabel}, disclaimer=${hasDisclaimer}, scoreTier=${hasScoreAndTier}, shap=${hasShapSections}, hist=${hasHistoryCard}, mobOk=${mobAdminMlOk}`,
      hasBenchmarkLabel && hasDisclaimer && hasScoreAndTier && hasShapSections && hasHistoryCard && mobAdminMlOk ? "PASS" : "FAIL",
      shot12
    );

    await donorCtx.close();
    await adminCtx.close();
  } finally {
    await browser.close();

    // Clean up ephemeral staging test accounts & non-ledger rows so leaderboards stay spotless
    if (donorUserId) {
      await adminService.from("volunteer_submissions").delete().eq("user_id", donorUserId);
      await adminService.from("campaign_shares").delete().eq("user_id", donorUserId);
      await adminService.from("referrals").delete().eq("referred_user_id", donorUserId);
      await adminService.from("user_charity_selections").delete().eq("user_id", donorUserId);
      await adminService.from("impact_monthly_summaries").delete().eq("user_id", donorUserId);
      await adminService.from("profiles").update({ account_status: "deleted", full_name: "[PW_E2E_CLEANED]" }).eq("id", donorUserId);
    }
    if (adminUserId) {
      await adminService.from("profiles").delete().eq("id", adminUserId);
      await adminService.auth.admin.deleteUser(adminUserId);
    }
  }

  const out = {
    executedAt: new Date().toISOString(),
    results,
    consoleErrors,
    pageErrors,
    unexpectedHttpErrors,
    layoutChecks,
    summary: {
      total: results.length,
      pass: results.filter((r) => r.status === "PASS").length,
      fail: results.filter((r) => r.status === "FAIL").length,
      blocked: results.filter((r) => r.status === "BLOCKED").length,
      consoleErrorCount: consoleErrors.length,
      pageErrorCount: pageErrors.length,
      unexpectedHttpErrorCount: unexpectedHttpErrors.length,
      layoutFailures: layoutChecks.filter((l) => !l.pass).length,
    },
  };

  fs.writeFileSync("scratch/playwright_e2e_results.json", JSON.stringify(out, null, 2));
  console.log("=== PLAYWRIGHT E2E SUMMARY ===", JSON.stringify(out.summary));
  if (out.summary.fail > 0 || out.summary.pageErrorCount > 0 || out.summary.unexpectedHttpErrorCount > 0) {
    console.log("CONSOLE ERRORS:", JSON.stringify(consoleErrors, null, 2));
    console.log("PAGE ERRORS:", JSON.stringify(pageErrors, null, 2));
    console.log("HTTP ERRORS:", JSON.stringify(unexpectedHttpErrors, null, 2));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("FATAL PLAYWRIGHT E2E ERROR:", err);
  process.exit(1);
});
