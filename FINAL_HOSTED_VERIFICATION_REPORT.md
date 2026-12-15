# Fundora / Sahayata — Final Hosted Verification Report

**Audit & Verification Date:** 2026-12-16 (IST)  
**Hosted Web Application:** `https://fundoraa.vercel.app` (Vercel, deployed from `release/academic-demo`)  
**Hosted ML Microservice:** `https://fundora-ml-api.onrender.com` (Render Docker container via [Dockerfile.ml](file:///c:/Users/himan/OneDrive/Desktop/Fundora/Dockerfile.ml))  
**Staging Database:** `Fundora-Staging` (`wdaergsaridjapfqxrdh`, `23/23` migrations synchronized; original production untouched)  
**Payment Environment:** Stripe Sandbox (`sk_test_...`, hosted webhook `we_1UmYb9EP92smXCwYBX4G2AUd`, `livemode: false`)  
**Email Isolation:** `EMAIL_MOCK_MODE=true` (`hosted_sandbox` runtime mode)  
**Localhost Independence Verified:** Local ports `3000` (Next.js) and `8000` (FastAPI) stopped during all final hosted verification runs.

---

## 1. Root Causes Diagnosed & Resolved During Cloud Activation

1. **Hosted Supabase Publishable Key Conflict (`f221f35` -> `b6e0b4e`):**
   - **Cause:** Vercel's stale `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` shadowed the newly updated `NEXT_PUBLIC_SUPABASE_ANON_KEY`, causing `/admin-login` (`401 Invalid API key`) and server routes (`500`). Similarly, stale integration secret fallbacks affected server admin writes (`createAdminClient`).
   - **Fix:** Added centralized credential resolver [lib/supabase-credentials.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase-credentials.js) prioritizing matching `Fundora-Staging` credentials and validating JWT `ref` claims; removed exposed placeholder `"Reviewer Access"` UI credentials from [app/admin-login/page.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/app/admin-login/page.js); banned/suspended legacy demo admin `admin@sahayata.demo` in `Fundora-Staging`; hardened [lib/supabase-admin.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase-admin.js) and [lib/supabase-middleware.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase-middleware.js).
2. **Duplicate `subscriptions` Rows & `invoice.finalized` vs `invoice.payment_succeeded` Race (`b33b18e`):**
   - **Cause:** Concurrent Stripe webhook events inserted multiple `subscriptions` rows for the same `user_id`, causing `getUserImpactSummary()` (`services/impactEngineService.js`) to throw PostgREST `PGRST116` (`multiple rows returned`), failing `/api/impact/summary` (`500`) so donor dashboards displayed `0 / 0 pts` & `Plan Status: Inactive` while `/api/impact/leaderboard` rendered true ranks. Separately, when `invoice.finalized` inserted a `pending` row first on `stripe_invoice_id`, `invoice.payment_succeeded` exited early on unique constraint `23505`.
   - **Fix:** Hardened [services/subscriptionService.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/services/subscriptionService.js), [services/webhookService.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/services/webhookService.js), [services/impactEngineService.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/services/impactEngineService.js), [hooks/useImpactScores.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/hooks/useImpactScores.js), and [app/dashboard/charity/page.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/app/dashboard/charity/page.js); deduplicated existing staging subscriptions and reconciled `in_1UmoN0EP92smXCwYhwwvBlXj`.
3. **Render Linux Bundle Hash Mismatch (`1f5f3ae`):**
   - **Cause:** `preprocessing_config.json` files inside `ml/models/artifacts/bundles/` were committed on Windows with CRLF SHA-256 checksums in `manifest.json`, whereas Render's Linux clone checked out LF-normalized bytes (`fef9635c303b...`), causing `ViabilityPredictor.load_artifacts()` SHA-256 verification to fail closed on Render (`model_loaded: false`).
   - **Fix:** Added [`.gitattributes`](file:///c:/Users/himan/OneDrive/Desktop/Fundora/.gitattributes) enforcing `text eol=lf` on bundle JSONs and `-text`/`binary` on `.joblib`/`.ubj`, canonicalized all three bundle `preprocessing_config.json` + `manifest.json` files to LF, and updated manifest checksums cleanly without altering model weights or logic.

---

## 2. Live Cloud Service Verification Results (Executed Against Commit `1f5f3ae`)

### A. Render ML Inference Microservice (`https://fundora-ml-api.onrender.com`)
| Check | Endpoint / Method | Observed Result | Status |
|---|---|---|---|
| Service health | `GET /health` | `{"status": "ok"}` | **PASS** |
| Champion bundle load & schema | `GET /status` | `status: "ready"`, `model_loaded: true`, `active_bundle: "xgboost_mdcc_48h_v1"`, `model_type: "XGBClassifier"`, `n_features: 56`, `explanation_output_type: "raw_margin_log_odds"`, `calibration_status: "Platt Scaling on Raw Margin (Val-fitted) (bundle=xgboost_mdcc_48h_v1)"`, `rollback_available: true`, `rollback_bundle: "random_forest_mdcc_48h_v1"` | **PASS** |
| Missing `X-ML-API-Key` rejected | `POST /predict/viability` | HTTP `401` (`"Invalid or missing X-ML-API-Key credential."`) | **PASS** |
| Invalid `X-ML-API-Key` rejected | `POST /predict/viability` | HTTP `401` (`"Invalid or missing X-ML-API-Key credential."`) | **PASS** |
| Vercel -> Render authenticated XGBoost prediction + SHAP | `POST https://fundoraa.vercel.app/api/ml/viability` (Admin Playwright session) | HTTP `200` (`2618 ms`), `XGBClassifier`, `xgboost_mdcc_48h_v1`, `calibrated_probability: 0.7786`, `viability_score: 22`, `HIGH RISK`, `efficiency_gap: 5.4e-7`, full Tree SHAP risk & supporting factors | **PASS** |
| Hosted UI ML Runner — Unsupported Features Honesty Guard | `POST /api/admin/assessments/run` on live INR campaign `fcf0b568-...` | HTTP `422` (`errorCategory: "insufficient_data"`: `"Missing 48h supporter comments and creator update logs (4 unsupported MDCC features). Non-fixture inference is withheld so uncollected signals are not treated as zeros."`) | **PASS** |
| Hosted UI ML Runner — Benchmark Assessment & Detail Page | `/admin/assessments` -> `Zero Hunger Initiative` benchmark -> `/admin/assessments/[id]` | HTTP `201`, `xgboost_mdcc_48h_v1`, `viability_score: 27` (`HIGH RISK`), GoFundMe benchmark disclaimer & SHAP rendered cleanly | **PASS** |
| Protected Empirical Research Charts | `GET /api/admin/assessments/research-figure/01_calibration_reliability_xgboost.png` | Admin HTTP `200` (`image/png`); Donor HTTP `403` | **PASS** |
| Donor ML Access Restriction | `/api/ml/viability`, `/api/admin/assessments/run`, research figure (Donor Playwright session) | `403` / `403` / `403` | **PASS** |

### B. Hosted Stripe Sandbox, Impact Score & Webhook Deduplication (`https://fundoraa.vercel.app`)
Executed live in Playwright Chromium against `checkout.stripe.com` and webhook `we_1UmYb9EP92smXCwYBX4G2AUd`:
- **Public Share Link Verification (`/causes/[id]?share=`):** Anonymous visit verified `+1` pt cleanly -> **PASS**
- **Referral Attribution Before Payment (`POST /api/impact/referrals`):** Claimed cleanly (`0` pts pre-payment) -> **PASS**
- **Advocate Membership Checkout (₹1,299) & Concurrent Webhook Deduplication:** Activated exact **1** `subscriptions` row (`plan_type = 'advocate'`, `status = 'active'`, `0` duplicates across all staging users) -> **PASS**
- **Live Impact Score & Dashboard Recovery (`/dashboard/scores`, `/dashboard`):** UI displayed **`5 / 100 pts`**, **`Plan Status: Active`**, and **`CURRENT IMPACT SCORE: 5 pts`** (`0` occurrences of `0 / 0 pts`), plus **`+10` referral points** credited to referrer -> **PASS**
- **Campaign Donation Checkout (₹500):** Webhook updated `payments` (`campaign_id`, `stripe_livemode = false`, `is_mock = false`) and `/dashboard/scores` UI to **`10 / 100 pts`** -> **PASS**
- **Partial (₹200) & Full (₹300) Sandbox Refunds:** Stripe refunds adjusted `payments` (`partially_refunded` -> `refunded`), reversed Impact Score **`10 -> 8 -> 5 pts`** -> **PASS**

### C. Hosted Admin CRUD, Volunteering, Allocations & Responsive Layouts (`https://fundoraa.vercel.app`)
Executed live in Playwright Chromium (`1280×800` desktop and `390×844` mobile) after commit `1f5f3ae`:
- **Admin Sign-In, Charity Create & Verify, Campaign Create & Publish, Cancel/FK-Protection/Delete:** `adminLogin: PASS`, `charityCreateAndVerify: PASS`, `campaignCreateAndPublish: PASS`, `campaignCancelAndCharityDelete: PASS (PATCH 200, FK-409, DELETE 200)`
- **Volunteering End-to-End (`/api/impact/volunteering` -> `/api/admin/volunteering/[id]`):** `0 -> 10 -> 0` points on approve & revoke -> **PASS**
- **Allocations Validation (`/api/allocations`):** `50%` saved (`200`), `110%` total rejected (`400`), deleted (`200`) -> **PASS**
- **Desktop (`1280×800`) & Mobile (`390×844`) Zero-Overflow Checks:** **`28 / 28` route checks PASS** across `/`, `/pricing`, `/dashboard*`, and `/admin/*` with **`0` page errors** and **`0` HTTP 500s**.
- **Public Bundle Secret Hygiene Check (`https://fundoraa.vercel.app/admin-login`):** Across all `14` served JS chunks, only `Fundora-Staging` publishable key `sb_publishable_x..D521b3` is present; zero plaintext passwords or `"Reviewer Access"` strings exist.

---

## 3. Local Automated Verification Re-Run After Final Commit (`1f5f3ae`)

| Suite / Command | Observed Result |
|---|---|
| `python -m unittest ml.api.test_api ml.experiments.objective5.test_objective5 -v` | **32 / 32 PASSED** (`1.320s`) |
| `node --import ./scratch/alias-loader.mjs scratch/test_objective1_suite.mjs` | **14 / 14 PASSED** |
| `node --import ./scratch/alias-loader.mjs scratch/test_objective2_impact_engine.mjs` | **11 / 11 PASSED** |
| `node --import ./scratch/alias-loader.mjs scratch/test_objective3_ui_and_flows.mjs` | **6 / 6 PASSED** |
| `node scratch/test_objective6_local.mjs` | **6 / 6 PASSED** |
| `node scratch/test_subscriptions_rls_regression.mjs` | **PASSED** (`Pass 1` & `Pass 2`) |
| `node --import ./scratch/alias-loader.mjs scratch/test_supabase_credentials.mjs` | **6 / 6 PASSED** |
| `node scratch/test_phase4_11_step2a_auth.js` & `test_phase4_11_step5_gating.js` | **28 / 28** & **71 / 71 PASSED** |
| `node scratch/test_eligibility.js` & `test_phase4_6_step4_reliability.js` | **7 / 7** & **38 / 38 PASSED** |
| `node scratch/test_admin_assessment_service.js`, `test_admin_viability_table.js`, `test_admin_viability_detail.js`, `test_admin_viability_summary.js`, `test_admin_assessment_api.js` | **52/52**, **40/40**, **31/31**, **29/29**, **59/59 PASSED** |
| `node scratch/test_user_viability_data_access.js` & `test_user_viability_transparency.js` | **35 / 35** & **15 / 15 PASSED** |
| `npm run lint` | **PASSED (`0` errors, `14` warnings)** |
| `npm run build` | **PASSED (`exit 0`, `34/34` pages built cleanly)** |

---

## 4. Operational Note: Render Free-Tier Cold Start
- `https://fundora-ml-api.onrender.com` runs on Render Free Web Service, which spins down after **15 minutes** of inactivity.
- When asleep, the initial SSR `/status` probe on `/admin/assessments` (`4s` timeout in `lib/ml/fastapi.js`) can briefly show `FastAPI: Offline`; however, `predictCampaignViability()` enforces up to `65s` HTTPS timeout (`maxDuration = 120` in Next.js routes), so refreshing `/admin/assessments` or triggering a live inference request wakes the Render container cleanly in `~25–45s`.
