import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";

function loadEnvLocal() {
  const raw = fs.readFileSync(path.join(process.cwd(), ".env.local"), "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

loadEnvLocal();

const ML_BASE_URL = process.env.E2E_ML_URL || "http://127.0.0.1:8005";
const APP_BASE_URL = process.env.E2E_APP_URL || "http://127.0.0.1:3005";
const STAGING_REF = "wdaergsaridjapfqxrdh";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
if (!SUPABASE_URL.includes(STAGING_REF)) {
  throw new Error(`Safety stop: NEXT_PUBLIC_SUPABASE_URL does not target staging ref ${STAGING_REF}`);
}

const ADMIN_EMAIL = process.env.ADMIN_TEST_EMAIL || "admin@sahayata.demo";
const ADMIN_PASS = process.env.ADMIN_TEST_PASS || "Admin@123";
const DONOR_EMAIL = process.env.DONOR_TEST_EMAIL || "donor.e2e.staging@sahayata.demo";
const DONOR_PASS = process.env.DONOR_TEST_PASS || "DonorE2E@2026";
const HISTORICAL_RF_ID = "402bcefb-5efa-48de-953d-2016a06db930";
const TARGET_CHARITY_ID = "ba1a2c35-60da-46b7-9da9-297f56187b75";
const SCREENSHOT_DIR = path.join(process.cwd(), "ml", "research_outputs", "objective5", "screenshots");

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function main() {
  console.log("=== OBJECTIVE 5 LIVE STAGING & PLAYWRIGHT E2E VERIFICATION ===");
  const adminSupabase = createClient(SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 1. Check FastAPI /health & /status directly
  const healthRes = await fetch(`${ML_BASE_URL}/health`);
  assert.equal(healthRes.status, 200, "FastAPI /health must return 200");
  const statusRes = await fetch(`${ML_BASE_URL}/status`);
  assert.equal(statusRes.status, 200, "FastAPI /status must return 200");
  const statusJson = await statusRes.json();
  assert.equal(statusJson.active_bundle, "xgboost_mdcc_48h_v1", "Active bundle must be xgboost_mdcc_48h_v1");
  assert.equal(statusJson.model_type, "XGBClassifier", "Model type must be XGBClassifier");
  assert.equal(statusJson.rollback_available, true, "Rollback bundle must be available");
  console.log("[1/5] FastAPI /status verified:", statusJson.active_bundle, statusJson.model_type);

  // 2. Verify historical RF record is intact before & after
  const { data: rfBefore } = await adminSupabase
    .from("campaign_viability_assessments")
    .select("id, model_name, model_type, model_version, viability_score, risk_level")
    .eq("id", HISTORICAL_RF_ID)
    .single();
  assert.equal(rfBefore.model_name, "Random Forest Champion");
  assert.equal(rfBefore.model_type, "RandomForestClassifier");
  console.log("[2/5] Historical RF record preserved:", rfBefore.id, rfBefore.model_version);

  // 3. Browser E2E as Admin on /admin/assessments -> trigger live XGBoost reassessment & inspect
  const browser = await chromium.launch({ headless: true });
  const consoleErrors = [];
  const pageErrors = [];
  const failedNetwork = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await context.newPage();

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("response", (res) => {
      if (res.status() >= 500) {
        failedNetwork.push(`${res.status()} ${res.url()}`);
      }
    });

    // Sign in via /admin-login
    await page.goto(`${APP_BASE_URL}/admin-login`, { waitUntil: "networkidle" });
    await page.fill('input[type="email"]', ADMIN_EMAIL);
    await page.fill('input[type="password"]', ADMIN_PASS);
    await page.click('button[type="submit"]');
    await page.waitForURL(/\/admin\//, { timeout: 20000 });
    console.log("[3/5] Admin signed in cleanly ->", page.url());

    // Open /admin/assessments
    await page.goto(`${APP_BASE_URL}/admin/assessments`, { waitUntil: "networkidle" });
    await page.waitForSelector("text=Active Serving Model", { timeout: 15000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "01_admin_assessments_top.png"), fullPage: false });

    // Select mature active charity and trigger live XGBoost reassessment via UI button
    await page.locator("select").first().selectOption(TARGET_CHARITY_ID);
    const runBtn = page.getByRole("button", { name: /Run Live XGBoost Assessment/i });
    await runBtn.click();
    await page.waitForSelector("text=Completed live XGBoost", { timeout: 25000 });
    const inspectLink = page.getByRole("link", { name: /Inspect Stored Record/i });
    const detailHref = await inspectLink.getAttribute("href");
    assert.ok(detailHref && detailHref.startsWith("/admin/assessments/"), "Live reassessment detail link missing");
    console.log("[4/5] Live XGBoost reassessment persisted via Admin UI:", detailHref);

    // Cycle through Research Evaluation tabs and verify PNG figures render
    for (const tabLabel of [
      "Calibration & Reliability",
      "Global SHAP (Log-Odds)",
      "Individual MDCC Examples",
      "4-Model & Ablation Study",
    ]) {
      await page.getByRole("button", { name: tabLabel }).click();
      await page.waitForFunction(
        () => {
          const imgs = Array.from(document.querySelectorAll("img"));
          return imgs.length >= 1 && imgs.every((img) => img.complete && img.naturalWidth > 0);
        },
        null,
        { timeout: 10000 }
      );
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "02_admin_research_benchmarks.png"), fullPage: true });

    // Navigate to newly persisted XGBoost assessment detail page
    await page.goto(`${APP_BASE_URL}${detailHref}`, { waitUntil: "networkidle" });
    await page.waitForSelector("text=XGBoost Champion", { timeout: 20000 });
    await page.locator("text=raw_margin_log_odds").scrollIntoViewIfNeeded();
    await page.waitForSelector("text=raw_margin_log_odds", { timeout: 15000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "03_xgb_assessment_detail.png"), fullPage: true });

    // Navigate to historical RF assessment detail page and confirm it stayed RF
    await page.goto(`${APP_BASE_URL}/admin/assessments/${HISTORICAL_RF_ID}`, { waitUntil: "networkidle" });
    await page.waitForSelector("text=Historical RF Model Record", { timeout: 20000 });
    await page.waitForSelector("text=Random Forest Champion", { timeout: 15000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "04_historical_rf_detail.png"), fullPage: true });

    // Unauthenticated & Donor access restriction checks
    const anonCtx = await browser.newContext();
    const anonPage = await anonCtx.newPage();
    const anonFigResp = await anonPage.request.get(
      `${APP_BASE_URL}/api/admin/assessments/research-figure/01_calibration_reliability_xgboost.png`
    );
    assert.equal(anonFigResp.status(), 401, "Anonymous research figure request must return 401");
    await anonPage.goto(`${APP_BASE_URL}/admin/assessments`, { waitUntil: "networkidle" });
    assert.ok(
      anonPage.url().includes("/login") || anonPage.url().includes("/admin-login"),
      `Unauthenticated visitor must redirect to login (got ${anonPage.url()})`
    );
    await anonCtx.close();

    // Also test a regular Donor account is strictly blocked from admin API & pages (403/redirect)
    const tempDonorEmail = `obj5.donor.${Date.now()}@example.com`;
    const tempDonorPass = "DonorObj5Test@2026!";
    const { data: createdDonor, error: donorCreateErr } = await adminSupabase.auth.admin.createUser({
      email: tempDonorEmail,
      password: tempDonorPass,
      email_confirm: true,
    });
    assert.ok(!donorCreateErr && createdDonor?.user?.id, `Temp donor create failed: ${donorCreateErr?.message}`);
    const tempDonorId = createdDonor.user.id;
    const donorCtx = await browser.newContext();
    try {
      const donorPage = await donorCtx.newPage();
      await donorPage.goto(`${APP_BASE_URL}/register-subscriber/login`, { waitUntil: "networkidle" });
      await donorPage.fill("#subscriber-email", tempDonorEmail);
      await donorPage.fill('input[type="password"]', tempDonorPass);
      await donorPage.click('button[type="submit"]');
      await donorPage.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 20000 });
      const donorFigResp = await donorPage.request.get(
        `${APP_BASE_URL}/api/admin/assessments/research-figure/01_calibration_reliability_xgboost.png`
      );
      assert.equal(donorFigResp.status(), 403, "Donor request to admin research figure must return 403");
      const donorRunResp = await donorPage.request.post(`${APP_BASE_URL}/api/admin/assessments/run`, {
        data: { campaignId: TARGET_CHARITY_ID, assessmentType: "reassessment" },
      });
      assert.equal(donorRunResp.status(), 403, "Donor request to trigger ML assessment must return 403");
      const publicViabResp = await donorPage.request.get(
        `${APP_BASE_URL}/api/charities/${TARGET_CHARITY_ID}/viability`
      );
      assert.equal(publicViabResp.status(), 200);
      const publicViabJson = await publicViabResp.json();
      assert.equal(publicViabJson.data?.status, "research_restricted");
      assert.equal(publicViabJson.data?.viability_score, undefined);
      await donorPage.goto(`${APP_BASE_URL}/admin/assessments`, { waitUntil: "networkidle" });
      assert.ok(!donorPage.url().includes("/admin/assessments"), "Donor must not access /admin/assessments");
    } finally {
      await donorCtx.close();
      await adminSupabase.from("profiles").delete().eq("id", tempDonorId);
      await adminSupabase.auth.admin.deleteUser(tempDonorId);
    }

    assert.equal(consoleErrors.length, 0, `Browser console errors detected: ${consoleErrors.join(" | ")}`);
    assert.equal(pageErrors.length, 0, `Browser page errors detected: ${pageErrors.join(" | ")}`);
    assert.equal(failedNetwork.length, 0, `5xx responses detected: ${failedNetwork.join(" | ")}`);
    console.log("[5/5] All Playwright admin & security assertions passed with 0 console/page/5xx errors.");
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("OBJECTIVE 5 E2E VERIFICATION FAILED:", err);
  process.exit(1);
});
