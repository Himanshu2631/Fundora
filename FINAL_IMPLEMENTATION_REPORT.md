# Fundora (Sahayata) — Final Implementation & Verification Report

## 1. Project Overview

**Fundora (Sahayata)** is a final-year integrated digital philanthropy platform built with Next.js 16.2.9 (React + Tailwind CSS), Supabase (Authentication + PostgreSQL with Row-Level Security), Stripe Billing & Webhooks, Resend email notifications, and an Explainable AI Early Campaign Viability microservice built with Python, FastAPI, XGBoost (`xgboost_mdcc_48h_v1`), Platt Scaling on raw margins, and Tree SHAP (`raw_margin_log_odds`).

Across all six project objectives:
- **Objective 1**: Integrated digital philanthropy platform (authentication, recurring memberships, one-time donations, charity directory, allocation preferences, manual settlement ledger, notifications, and admin console).
- **Objective 2**: Audited, rule-based 100-point/month Impact Score engine across five verified participation workflows, atomic concurrency locking, monthly/all-time leaderboards, and admin verification tools.
- **Objective 3**: Early 48-hour crowdfunding campaign viability risk estimation and SHAP explainability benchmarked on the MDCC (GoFundMe) dataset, strictly research-gated to administrators.
- **Objective 4**: Leakage-audited 4-model comparative benchmark (Logistic Regression, Random Forest, SVM, XGBoost) & feature ablation study across `14,859` MDCC campaigns (`10,401` Train / `2,228` Val / `2,230` Test), promoting XGBoost on validation performance ([OBJECTIVE_4_IMPLEMENTATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/OBJECTIVE_4_IMPLEMENTATION_REPORT.md)).
- **Objective 5**: Versioned `xgboost_mdcc_48h_v1` serving bundle with train-fitted TF-IDF isolation, validation-fitted Platt scaling on raw margins (Test ROC-AUC `0.9274`, AP `0.9717`, Brier `0.0797`, ECE `0.0216`), Tree SHAP `raw_margin_log_odds` explanations, and immutable rollback bundle `random_forest_mdcc_48h_v1` ([OBJECTIVE_5_IMPLEMENTATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/OBJECTIVE_5_IMPLEMENTATION_REPORT.md)).
- **Objective 6**: Finite-goal fundraising campaigns (`public.campaigns`), campaign-specific Stripe Checkout & webhook funding progress (`get_campaign_funding_progress`), atomic transactional refund RPC (`reconcile_payment_refund_tx`), authoritative billing period attribution, explicit INR->USD FX policy (`0.0118` / `strict_usd_only`), 56-feature sufficiency gating, hosted-sandbox runtime isolation, and slim Docker cloud packaging ([OBJECTIVE_6_INTEGRATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/OBJECTIVE_6_INTEGRATION_REPORT.md)).

---

## 2. Objective 1 Implementation Status

- **Code Implemented**: Complete across donor auth (`/login`, `/signup`, `/forgot`, `/reset-password`), subscriptions (`/pricing`, `/dashboard/subscription`, `/api/stripe/*`), webhooks (`services/webhookService.js`), one-time donations, charity allocation preferences (`/dashboard/charity`, `/api/allocations`), payment history & net refund accounting (`lib/payments.js`), admin dashboards (`/admin/*`), distribution manual settlement guards (`PATCH /api/admin/distributions/[id]`), fail-closed Stripe configuration (`lib/stripe.js`), mock-safe email helpers (`lib/email.js`), finite-goal campaigns (`/admin/campaigns`, `/campaigns/[id]`), and transactional `reconcile_payment_refund_tx`.
- **Automated Tests Passed (Objectives 1–6 Latest Sign-Off)**:
  - Objective 6 Staging Database Security (`node scratch/verify_objective6_staging_security.mjs`): **13 / 13 PASS**
  - Objective 6 Real Stripe Sandbox Campaign Checkout, Partial/Full Refunds & Reversals (`node scratch/verify_objective6_stripe_campaign_staging.mjs`): **10 / 10 PASS**
  - Objective 6 XGBoost ML Viability & 48h Window (`node scratch/verify_objective6_ml_viability_staging.mjs`): **8 / 8 PASS**
  - Objective 6 Playwright Desktop & Mobile E2E (`node scratch/verify_objective6_playwright_e2e.mjs`): **6 / 6 PASS** (`0` console/page/HTTP/layout errors)
  - Objective 6 Local Policy & Runtime Suite (`node scratch/test_objective6_local.mjs`): **6 / 6 PASS**
  - Python FastAPI + Objective 5 Integration (`python -m unittest ml.api.test_api ml.experiments.objective5.test_objective5 -v`): **32 / 32 PASS**
  - Local Regression Suites (`test_objective1_suite.mjs` `14/14`, `test_objective2_impact_engine.mjs` `11/11`, `test_subscriptions_rls_regression.mjs` `3/3`, `test_phase4_11_step4a_financial_mapping.js` `8/8`, `test_runner.js` `6/6`, `test_scheduler.js` `7/7`, `test_retries.js` `8/8`, `test_phase4_6_step4_reliability.js` `38/38`, `test_admin_viability_table.js` `40/40`, `test_admin_viability_detail.js` `31/31`, `test_phase4_11_step2a_auth.js` `28/28`, `test_phase4_11_step5_gating.js` `71/71`, `test_admin_assessment_service.js` `52/52`, `test_eligibility.js` passed).
- **Database Verified**: **23 / 23 migrations** (`20260620000000`–`20261211000000`) synchronized on **Fundora-Staging** (`wdaergsaridjapfqxrdh`). Original production Supabase database remains untouched pending explicit cutover approval.
- **Container & Build Verification**:
  - `npm run lint`: **0 errors** (14 warnings)
  - `npm run build`: **Passed (exit 0)**
  - Lean ML container footprint (`ml/experiments/objective6_footprint_benchmark.py`): `2,037,363` bytes (`~1.94 MB`), startup `861.21 ms`, single inference + SHAP `64.36 ms` mean, peak traced RAM delta `4.70 MB`.
- **Browser Workflows Verified**: Playwright Chromium end-to-end verification **PASSED (`11/11` workflows, `10/10` desktop & mobile layout checks `0px` overflow, `0` JS errors)** across `/signup?ref=`, `/register-subscriber/login`, `/dashboard`, `/dashboard/charity` (filter/search/allocation persistence), `/pricing` -> `checkout.stripe.com` (`₹499` Scout & `₹500` one-time donation), `/dashboard/billing`, `/admin-login`, `/admin/dashboard`, and `/admin/allocations`. *(Resolved stale `/dashboard` `+25` score display and `signOut({ scope: "local" })` on `/admin-login`.)*
- **External Integrations Verified**: Real **Stripe Sandbox** Checkout UI & webhooks, Scout ₹499 subscription, cancel/reactivate, Test Clock renewals (`3` cycles = `15` pts), declined card (`pm_card_chargeDeclined`), one-time ₹500 donation, ₹200 partial refund & ₹300 full refund, and Stripe CLI webhooks verified live against `Fundora-Staging`. Resend stays isolated under `EMAIL_MOCK_MODE=true`.
- **Remaining Blockers**: Cutover migrations to original production when explicitly approved; configure live Stripe keys & deployed FastAPI HTTPS URL in Vercel.

---

## 3. Objective 2 Implementation Status

- **Code Implemented**: Complete across `lib/impact/scoringConfig.js`, `services/impactEngineService.js`, webhook award/reversal hooks in `services/webhookService.js`, protected RPCs/triggers in `supabase/migrations/20261208000000_objective2_impact_score.sql`, user & admin APIs (`/api/impact/summary`, `/api/impact/leaderboard`, `/api/impact/volunteering`, `/api/impact/referrals`, `/api/impact/shares`, `/api/impact/shares/verify`, `/api/admin/volunteering/[id]`, `/api/admin/participation`), public cause landing page (`/causes/[id]`, `/api/charities/public/[id]`), Impact Score dashboard (`/dashboard/scores`), charity participation modals (`/dashboard/charity`), signup referral prefill (`/signup`), and admin governance UI (`/admin/participation`). Legacy untrusted browser point mutations were disabled (`services/impactScoreService.js`, `services/impactService.js`).
- **Automated Tests Passed**: `test_objective2_impact_engine.mjs` (`11/11` passed), `test_objective3_ui_and_flows.mjs` (`6/6` passed), plus live `Fundora-Staging` E2E verification across volunteering (`0 -> 0 -> +10 -> +10 -> 0`), PostgreSQL `award_impact_points`/`reverse_impact_points`/`recalculate_user_impact_totals` concurrency locking (`Promise.all`), paid referral qualification & full-refund reversal (`+10 -> 0`), and public `/causes/[id]` share tracking (`+1`).
- **Database Verified**: `20261208000000_objective2_impact_score.sql` applied on **Fundora-Staging** (`wdaergsaridjapfqxrdh`). Live Postgres concurrency, ledger immutability triggers, category/100-pt monthly caps, and fixed `search_path` RPC security all verified against real database sessions.
- **Browser Workflows Verified**: Playwright Chromium verification **PASSED** across `/dashboard/scores` (5-category progress, Monthly/All-Time leaderboards with 0 email leaks, 2h volunteering submission), `/causes/[id]?share=` (0 self-click, `+1 pt` incognito anonymous verification), and `/admin/participation` (approve `+10` -> revoke `-10` ledger reversal synced to donor UI).
- **External Integrations Verified**: Real Stripe Sandbox payment, recurring cycle, partial/full refund reversal, and paid referral qualification webhooks verified live against `Fundora-Staging`.
- **Remaining Blockers**: Production DB cutover when explicitly approved.

---

## 4. Objective 3 Implementation Status

- **Code Implemented**: Complete across Python ML preprocessing/feature pipeline (`ml/data/loader.py`, `ml/preprocessing/cleaner.py`, `ml/features/*.py`), trained Random Forest + Platt calibrator artifacts (`ml/models/artifacts/`), SHAP explainability (`ml/explainability/*.py`), FastAPI inference server (`ml/api/main.py`, `predictor.py`, `schemas.py`, `dependencies.py` with optional `X-ML-API-Key`), server-side JS orchestration (`lib/ml/payloadMapper.js`, `eligibilityService.js`, `assessmentService.js`, `assessmentRunner.js`, `assessmentScheduler.js`, `adminAssessmentService.js`, `fastapi.js`), cron endpoint (`/api/cron/viability-assessment`), public research-gating APIs (`/api/campaigns/[id]/viability*`, `/api/charities/[id]/viability*`), and admin assessment pages (`/admin/dashboard`, `/admin/assessments/[id]`).
- **Automated Tests Passed**: `ml/api/test_api.py` (`22/22` passed including fail-closed `ML_API_KEY` production test), live `uvicorn` probes (`/health`, `/status`, `/predict/viability` `200`/`401`/`422`), `test_phase4_11_step4a_financial_mapping.js` (`8/8` against live FastAPI), `test_runner.js` (`6/6`), `test_scheduler.js` (`7/7`), `test_retries.js` (`8/8`), `test_phase4_6_step4_reliability.js` (`38/38`), `test_eligibility.js` (`7/7`), `test_phase4_11_step2a_auth.js` (`28/28`), `test_phase4_11_step5_gating.js` (`71/71`), `test_admin_assessment_api.js` (`59/59`), `test_user_viability_data_access.js` (`35/35`).
- **Database Verified**: Verified MDCC CSV counts (`14,961` raw → `14,859` clean) and 56-feature artifact consistency on disk; `campaign_viability_assessments` persistence, partial unique 48h guard, admin-only SELECT RLS (`0` rows leaked to direct donor Supabase query), and `ML_API_KEY` authenticated bridge (`Unauth=401`, `Donor=403`, `Admin=200`) verified live on `Fundora-Staging`.
- **Browser Workflows Verified**: Playwright Chromium verification **PASSED** across unauthorized donor redirect/API gating (`403`/`research_restricted`), Admin ML overview on `/admin/dashboard` & newly added `/admin/assessments`, detail view `/admin/assessments/[id]` (`GoFundMe Reference` label, research disclaimer, calibrated score/tier, SHAP supporting/risk factors, history, `0px` mobile overflow).
- **External Integrations Verified**: Local FastAPI service verified live with `ML_API_KEY` enforced (`401` missing/wrong, `200` valid). Cloud FastAPI hosting (`Render` / `Railway` / `Cloud Run`) remains undeployed per scope rules (`ML_API_URL=http://127.0.0.1:8000` locally).
- **Remaining Blockers**: Deploy FastAPI microservice externally prior to cloud Vercel launch.

---

## 5. System Architecture

1. **Client & SSR Layer (Next.js 16.2.9 App Router + Turbopack)**:
   - Public routes (`/`, `/login`, `/signup`, `/pricing`, `/causes/[id]`), donor portal (`/dashboard/*`), and admin portal (`/admin/*`) enforced by `proxy.js` → `lib/supabase-middleware.js` session inspection and server-side DB role guards (`requireAdmin`, `verifyAdminUser`).
2. **Application API Layer (`app/api/*`)**:
   - Stripe checkout, portal, cancellation, reactivation, and idempotent webhooks (`/api/stripe/*`).
   - Impact Score ledger summary, competition-ranked paginated leaderboard, and verified participation endpoints (`/api/impact/*`).
   - Admin governance routes (`/api/admin/*`) protected by trusted `public.profiles.role = 'admin'` lookup.
   - Server-side ML bridge & scheduled Vercel Cron trigger (`/api/ml/viability`, `/api/cron/viability-assessment`).
3. **Database Layer (Supabase PostgreSQL + RLS)**:
   - Strict row-level security, column-guard triggers, immutable score ledger triggers, partial unique constraints (`stripe_webhook_events`, `charity_distributions`, `campaign_viability_assessments`, `scores`), and `FOR UPDATE` PL/pgSQL RPCs.
4. **ML Inference Microservice (`ml/api/main.py`)**:
   - Stateless FastAPI container loading `random_forest_champion.joblib`, `platt_calibrator.joblib`, and `champion_metadata.joblib`, computing 56 strictly pre-48h features, calibrated risk probability, and Tree SHAP local explanations on demand.

---

## 6. Technology Stack

- **Frontend**: Next.js `16.2.9`, React, JavaScript, Tailwind CSS, Lucide Icons, Framer Motion.
- **Backend / Database**: Next.js Route Handlers, Supabase Auth, PostgreSQL + PL/pgSQL + RLS.
- **Payments & Messaging**: Stripe (`subscriptions`, `checkout`, `webhooks`, `refunds`), Resend (`lib/email.js` with `EMAIL_MOCK_MODE` test safeguard).
- **Machine Learning**: Python `3.13` (`ml/requirements.txt` supports Python `3.10+`), FastAPI `>=0.115.0`, Uvicorn `>=0.30.0`, scikit-learn `1.9.0`, SHAP `0.52.0`, XGBoost `3.4.1`, joblib `1.6.0`, pandas `3.0.5`, numpy `2.5.2`.
- **Hosting / Cron**: Vercel (Next.js frontend/APIs + `vercel.json` daily cron `0 0 * * *`) + Python container/PaaS (`ml/Dockerfile` / Render / Railway / Cloud Run) for FastAPI.

---

## 7. Database Schema & Relationships

- `public.profiles` (1:1 `auth.users`): role (`user` | `admin`), `account_status`, notification prefs, `stripe_customer_id`, `impact_score_all_time`, `referral_code`. Protected by `guard_profile_privileged_columns()` trigger.
- `public.subscriptions` (N:1 `profiles`): Stripe subscription ID, `plan_type` (`scout` | `advocate` | `builder`), `status`, `renewal_date`, card summary.
- `public.payments` (N:1 `profiles`, optional `charity_id`): verified payment records (`subscription` | `one_time_donation`), currency, `refunded_amount`, `is_mock`, `verified_source` (`stripe_webhook` | `mock_test` | `admin_manual`). Client INSERT/UPDATE RLS removed.
- `public.stripe_webhook_events`: unique `stripe_event_id` for atomic webhook idempotency & failure retries.
- `public.charities`: vetted causes with `status` (`Active` | `Pending Vetting` | `Suspended`), category, audit/registration metadata.
- `public.user_charity_selections` (N:1 `profiles`, N:1 `charities`): planned percentage split preferences (`10–100`, sum `<= 100`).
- `public.charity_distributions` (N:1 `profiles`, N:1 `charities`, N:1 `payments`): tracks `planned` / `pending_settlement` / `completed` / `cancelled` splits, unique `(payment_id, charity_id)`, `settlement_mode` (`manual_admin_record` | `external_verified`), `settlement_reference`, `settled_by`.
- `public.scores` (Auditable Impact Ledger, N:1 `profiles`, self-FK `reversal_of_id`): stores positive awards and negative reversals (`points_awarded` synced with `score`), unique `idempotency_key`, `source_reference`, `period_month` (`YYYY-MM` IST). Append-only trigger blocks user tampering/deletes.
- `public.impact_monthly_summaries` (PK `(user_id, period_month)`): row-locked monthly category & `total_points` (`<= 100`) enforcement.
- `public.volunteer_submissions`, `public.referrals`, `public.campaign_shares`: verified workflows for volunteering logs, single-referrer attribution (`referrer_id <> referred_user_id`), and unique monthly tracked share links.
- `public.campaign_viability_assessments` (N:1 `charities`): stores ML probability, `viability_score` (`0–100`), `risk_level`, SHAP factors, `assessment_type` (partial unique index on `initial_48h`), `status`, `model_version`; SELECT RLS restricted to `is_admin(auth.uid())`.

---

## 8. Payment and Allocation Workflows

- **Subscriptions**: Verified plans (`Eco Scout` ₹499/mo, `Global Advocate` ₹1,299/mo, `Legacy Builder` ₹4,999/mo + annual equivalents in `lib/plans.js`) route through Stripe Checkout; mock checkout is blocked in production or whenever Stripe keys exist.
- **One-Time Donations & Invoices**: Recorded exclusively from verified Stripe webhooks (`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.payment_succeeded`) with out-of-order protection and net partial/full refund adjustments.
- **Separation of Allocations vs Settlement**: User percentage splits (`user_charity_selections`) never prove bank transfer or earn donation points. Verified real collections generate `pending_settlement` records in `charity_distributions`; admins can record settlement (`PATCH /api/admin/distributions/[id]`) only with a `>= 4`-char reference, non-mock payment link, non-duplicate check (`409`), and total distributions capped at `getNetPaymentAmount(payment)`, explicitly labeled `Manual Admin Record`.

---

## 9. Impact Score Methodology

- **Calendar Timezone**: Fixed to **`Asia/Kolkata`** (`IST`, UTC+05:30). Monthly total cap: **100 points/month**.
- **Category Rules (Existing Policy Preserved)**:
  - **Verified One-Time Donations (`donation`)**: `1 pt per ₹100` net verified real INR payment (FX-converted via `convertToInr()`), cap **30/mo**. Mock, failed, pending, refunded, and allocation preferences earn `0`.
  - **Recurring Billing Cycles (`recurring_giving`)**: `5 pts per settled cycle` (`invoice.payment_succeeded`), cap **25/mo** (note: single monthly subscribers realistically earn `5/25` without artificial billing events).
  - **Verified Volunteering (`volunteering`)**: `5 pts per admin-verified hour` (`0.5–12` hrs/log), cap **20/mo**.
  - **Qualifying Referrals (`referral`)**: `10 pts per referred user` after their first verified real payment, cap **15/mo** (`10` on 1st + partial `5` on 2nd).
  - **Verified Campaign Sharing (`sharing`)**: `1 pt per unique verified campaign link engagement/month`, cap **10/mo** (`60s` cooldown, self-clicks rejected, engagement-only proof).
- **Concurrency & Reversals**: `award_impact_points` and `reverse_impact_points` lock `(user_id, period_month)` `FOR UPDATE`, insert immutable positive/negative ledger entries via unique `idempotency_key`, and recalculate `impact_monthly_summaries` + `profiles.impact_score_all_time`. Partial and full refunds reduce or reverse points (and full refund of a qualifying referral payment reverses the referral bonus).

---

## 10. Leaderboard Methodology

- **Privacy-Safe Backend Endpoint (`GET /api/impact/leaderboard`)**: Requires authentication and returns only `{ rank, displayName, score, isCurrentUser }` (`topThree`, paginated `entries`, `currentUserEntry`, `pagination`). Never exposes donor emails, payment totals, or raw activity logs.
- **Scopes & Tie Ranking**: Supports `monthly` (scoped to `periodMonth` in `Asia/Kolkata`, max `100`) and `all_time` (`profiles.impact_score_all_time`), using standard competition ranking (`1, 1, 3` for tied scores) with deterministic sorting.

---

## 11. ML Dataset and Methodology

- **Dataset**: **MDCC** (Multimodal Dynamic Dataset for Donation-based Crowdfunding Campaigns, CIKM 2023 — GoFundMe, `ml/data/raw_data.csv`, 75.08 MB).
- **Live Verification Against Disk Files**:
  - Raw records loaded by `MDCCDataLoader.load_csv()`: **14,961**.
  - `MDCCDataCleaner.clean_and_build_target()` removed **102 duplicate IDs** (`0` missing essentials, `0` invalid goals/raised/timestamps/empty text) → **14,859 clean campaigns**.
  - Ground-truth target: $y = 1$ if `raised < goal` (**11,568** / `77.85%` underfunded/high risk); $y = 0$ if `raised >= goal` (**3,291** / `22.15%` funded/low risk).
- **Leakage Prevention & Temporal Split**: `raised` is excluded from $X$; dynamic events (`donations`, `comments`, `updates`) are truncated strictly at `seconds <= 172,800` (48 hours). Campaigns sorted chronologically by `launch_date`: **10,401 Train (70%)**, **2,228 Validation (15%)**, **2,230 Test (15%)**.
- **56 Multimodal Features**: Metadata (`16`), Text narrative + top-20 TF-IDF (`28`), Early 24h/48h behavior (`9`), Image metadata (`3`). Disk check confirmed `FeatureExtractionPipeline` feature names match `champion_metadata.joblib` (`META_FEATURE_MATCH: True`, `56` features).

---

## 12. Actual Model Evaluation Results

From `ml/experiments/results/baseline_results.json`, `model_comparison.csv`, `calibration_analysis.json`, `explainability_report.md`, and `shap_feature_importance.csv` on the **2,230 unseen Test Set campaigns** (**Exp E — All 56 Features**):

| Model | Features | Accuracy | Precision | Recall | F1-Score | ROC-AUC | PR-AUC | Brier Score | Log Loss | Confusion Matrix (TP / FP / TN / FN) |
|---|---|---|---|---|---|---|---|---|---|---|
| Logistic Regression | 56 | 0.7161 | 0.9334 | 0.6761 | 0.7842 | 0.8481 | 0.9428 | 0.2026 | 0.5958 | 1150 / 82 / 447 / 551 |
| **Random Forest (Champion)** | **56** | **0.8161** | **0.9436** | **0.8072** | **0.8701** | **0.9106** | **0.9644** | **0.1374** | **0.4398** | **1373 / 82 / 447 / 328** |
| XGBoost | 56 | 0.7726 | 0.9482 | 0.7425 | 0.8328 | 0.8965 | 0.9586 | 0.2159 | 0.6238 | 1263 / 69 / 460 / 438 |
| SVM | 56 | 0.7767 | 0.8061 | 0.9312 | 0.8642 | 0.7596 | 0.8983 | 0.1784 | 0.5432 | 1584 / 381 / 148 / 117 |

- **Probability Calibration (Validation-fitted Platt Scaling evaluated on Test 2,230 samples, `calibration_analysis.json`)**:
  - Raw Random Forest Validation ECE: `0.2013` (Brier `0.1466`) → **Platt Test Calibration ECE: `0.0304`, Brier Score: `0.0954`, Log Loss: `0.3172`**.
- **Top Global SHAP Drivers (`shap_feature_importance.csv`)**: `log_goal` (`16.87%`), `goal` (`15.72%`), `early_donation_velocity` (`12.96%`), `donations_first_48h_amount` (`12.82%`), `donations_first_24h_amount` (`6.93%`). Aggregate group contributions: Early Behavior `46.50%`, Metadata `38.84%`, Text `14.32%`, Image Metadata `0.34%`.

---

## 13. First-48-Hour Prediction Workflow

1. **Discovery & Eligibility (`assessmentScheduler.js`, `eligibilityService.js`)**: Vercel Cron (`GET /api/cron/viability-assessment`, Bearer `CRON_SECRET`) discovers active campaigns past `>= 48h` (`172,800s`) since `created_at` without an existing `initial_48h` row.
2. **Grounded Payload Mapping (`payloadMapper.js`)**: Aggregates strictly verified non-mock, non-refunded payments within `[0, 172,800]` seconds (`getNetPaymentAmount`, direct donations + pro-rated allocations), leaving synthetic arrays empty (`attribution_audit` recorded).
3. **FastAPI Inference & SHAP (`ml/api/predictor.py`)**: Extracts 56 features, computes raw RF probability → Platt calibrated probability $p$ → `viability_score = round((1 - p) * 100)` → threshold tier (`70–100`: `LOW RISK`, `40–69`: `MEDIUM RISK`, `0–39`: `HIGH RISK` matching Python, JS, SQL check, and UI) + top 5 Tree SHAP supporting/risk explanations.
4. **Idempotent Persistence (`assessmentRunner.js`, `assessmentService.js`)**: Stores immutable rows guarded by partial unique index `idx_unique_campaign_initial_48h_assessment`, retrying transient FastAPI/DB faults with capped exponential backoff while quarantining invalid payloads without blocking other campaigns.

---

## 14. API Documentation

- **Auth & Notifications**: `POST /api/notify`
- **Stripe & Billing**: `GET /api/stripe/config`, `POST /api/stripe/checkout`, `POST /api/stripe/cancel`, `POST /api/stripe/reactivate`, `POST /api/stripe/portal`, `POST /api/stripe/webhook`, `POST /api/stripe/mock-complete` (disabled in prod / when Stripe configured)
- **Allocations & Causes**: `POST /api/allocations`, `GET /api/charities/public/[id]` (public Active cause info)
- **Impact Score & Verification**: `GET /api/impact/summary`, `GET /api/impact/leaderboard` (`scope`, `periodMonth`, `page`, `pageSize`), `GET|POST /api/impact/volunteering`, `GET|POST /api/impact/referrals`, `GET|POST /api/impact/shares`, `POST /api/impact/shares/verify`
- **Admin Governance (`requireAdmin`)**: `GET /api/admin/stats`, `GET /api/admin/users`, `PATCH /api/admin/users/[id]`, `GET|POST /api/admin/charities`, `PATCH|DELETE /api/admin/charities/[id]`, `GET /api/admin/subscriptions`, `GET /api/admin/payments`, `GET /api/admin/allocations`, `PATCH /api/admin/distributions/[id]`, `GET /api/admin/participation`, `GET /api/admin/volunteering`, `PATCH /api/admin/volunteering/[id]`
- **ML Viability & Research**: `GET /api/campaigns/[id]/viability*`, `GET /api/charities/[id]/viability*` (research-gated for non-admins), `GET|POST /api/cron/viability-assessment`, `POST /api/ml/viability`, `GET /api/admin/assessments*`, `GET /api/admin/ml/assessments*`
- **FastAPI Microservice**: `GET /health`, `GET /status`, `POST /predict/viability` (`X-ML-API-Key` optional shared secret).

---

## 15. Security Architecture

- **Role Verification**: All admin endpoints verify `public.profiles.role === 'admin'` via `requireAdmin` / `verifyAdminUser` (never email matching). Database trigger `guard_profile_privileged_columns()` prevents non-admin `role`, `account_status`, and `impact_score_all_time` changes.
- **Financial & Scoring Integrity**: Client RLS writes dropped on `payments`, `charity_distributions`, and `scores`. Scoring engine uses `FOR UPDATE` row locks + unique `idempotency_key` + `SET search_path = public, pg_temp` triggers/RPCs and **fails closed** if atomic database RPCs are absent outside `NODE_ENV=test`.
- **ML Research Gating**: `campaign_viability_assessments` SELECT RLS restricted to admins (`20261207000000`); public viability APIs return `status: "research_restricted"` with zero scores/SHAP data unless verified admin.
- **Secrets Isolation**: Stripe secrets, Resend keys, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, `ML_API_URL`, and `ML_API_KEY` remain server-only.

---

## 16. Test Commands & Actual Results (Latest Final Run)

All Node suites ran hermetically with `NODE_ENV=test` and `EMAIL_MOCK_MODE=true` against in-memory Supabase/Stripe/Email mocks (`test_*` scripts), while Python and Step 4A/Runner/Scheduler/Retries suites executed against live `uvicorn ml.api.main:app`:

| Command | Result | Scope |
|---|---|---|
| `ml/api/test_api.py` | **22 / 22 passed (exit 0)** | FastAPI `/health`, `/status`, `/predict/viability`, 48h cutoff, calibration, SHAP, validation errors, `503` missing artifact, `X-ML-API-Key` `401`/`200`, production fail-closed `503`. |
| `node --import ./scratch/alias-loader.mjs scratch/verify_signoff_fixes.mjs` | **5 / 5 passed (exit 0)** | Refund ordering & interrupted retry consistency, `stripe_livemode === true` vs `NULL`/sandbox classification, ML filtering, prod settlement block, fail-closed `ML_API_KEY` client. |
| `node --import ./scratch/alias-loader.mjs scratch/verify_stripe_refund_race_staging.mjs` | **5 / 5 passed (exit 0)** | Real `Fundora-Staging` + Stripe Sandbox API: 3 recurring cycles (`15` pts), immediate partial refund `distAmt=300`, full refund `cancelled`, admin stats `verifiedCollectedInr=0`, Next.js `/api/ml/viability` `401`/`403`/`200` with `ML_API_KEY`. |
| Live FastAPI `X-ML-API-Key` HTTP Probe (`uvicorn` `:8000`) | **3 / 3 passed** (`401`/`401`/`200`) | Real HTTP requests with missing key (`401`), invalid key (`401`), and matching `.env.local` key (`200`). |
| `node scratch/test_phase4_11_step4a_financial_mapping.js` (live FastAPI) | **8 / 8 passed (exit 0)** | 48h payment mapping, deduplication, pro-rata allocations, currency conversion, live FastAPI inference with donations & 0 donations. |
| `node scratch/test_eligibility.js` | **7 / 7 passed (exit 0)** | 48h eligibility boundaries & status gating. |
| `node scratch/test_runner.js` (live FastAPI) | **6 / 6 passed (exit 0)** | Runner pipeline, 48h skip, FastAPI outage handling, idempotency. |
| `node scratch/test_scheduler.js` (live FastAPI) | **7 / 7 passed (exit 0)** | Candidate discovery, batch execution, error isolation. |
| `node scratch/test_retries.js` (live FastAPI) | **8 / 8 passed (exit 0)** | Bounded exponential backoff, transient recovery, permanent `validation_error` stop. |
| `node scratch/test_phase4_6_step4_reliability.js` | **38 / 38 passed (exit 0)** | Concurrency uniqueness, history preservation, tie-breaking, authorization. |
| `node scratch/test_phase4_11_step2a_auth.js` | **28 / 28 passed (exit 0)** | Admin authorization (`401`/`403`/`200`) & profile DB role verification. |
| `node scratch/test_phase4_11_step5_gating.js` | **71 / 71 passed (exit 0)** | Public redaction, admin full view, attribution audit, UI/SSR gating. |
| `node scratch/test_admin_assessment_api.js` | **59 / 59 passed (exit 0)** | Admin assessment `401`/`403`/`200`, pagination, leak audit. |
| `node scratch/test_user_viability_data_access.js` | **35 / 35 passed (exit 0)** | User viability reads, ordering, privacy audit. |
| `node scratch/test_subscriptions_rls_regression.mjs` | **3 / 3 passed (exit 0)** | Subscription RLS hardening & server cancel/reactivate scope regression. |
| `node --import ./scratch/alias-loader.mjs scratch/test_objective1_suite.mjs` | **14 / 14 passed (exit 0)** | Auth/email mock safety, plans, webhooks, idempotency, lifecycle, charities, allocations, RBAC, mock isolation, refunds, settlement caps. |
| `node --import ./scratch/alias-loader.mjs scratch/test_objective2_impact_engine.mjs` | **11 / 11 passed (exit 0)** | Scoring policy, IST month boundaries, FX conversion, mock/allocation exclusion, webhook refund reversals, referral/volunteer/share verification, concurrent caps, ledger immutability. |
| `node --import ./scratch/alias-loader.mjs scratch/test_objective3_ui_and_flows.mjs` | **6 / 6 passed (exit 0)** | Competition ties (`1,1,3`), leaderboard pagination, public cause endpoint, production fail-closed RPC guard, webhook retry healing, admin participation RBAC, SQL `search_path` check. |
| `node scratch/playwright_e2e_verification.mjs` *(Chromium + FastAPI + Next.js)* | **11 / 11 passed (exit 0)** | Full Desktop & Mobile UI verification across Objectives 1–3, Stripe Checkout navigation, volunteering approval/revocation, public share flow, ML detail/SHAP, RBAC (`0` page/HTTP errors, `0px` layout overflow). See [FINAL_BROWSER_VERIFICATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/FINAL_BROWSER_VERIFICATION_REPORT.md). |
| `npm run lint` | **Passed (exit 0)** | `0 errors, 8 warnings` (`@next/next/no-img-element` & `react-hooks/exhaustive-deps`). |
| `npm run build` | **Passed (exit 0)** | `next build` (`Turbopack`) compiled in `16.7s`, TS check `489ms`, `33/33` pages + `/admin/assessments`. |

---

## 17. Production Build Status

- `npm run build` completed with exit code `0` (`Next.js 16.2.9 Turbopack`). In production runtime during build, `lib/stripe.js` intentionally logs missing `STRIPE_SECRET_KEY` and keeps billing endpoints in fail-closed mode until Stripe credentials are provisioned.

---

## 18. Known Limitations

1. **Domain Mismatch (MDCC GoFundMe vs. Fundora)**: The ML model is trained on historical GoFundMe crowdfunding campaigns (~78% underfunded) using USD and does **not** predict Fundora subscription retention, charity legitimacy, or fraud.
2. **Scoring Policy Cap Constraint**: Under the preserved Objective 2 policy (`25` max recurring points at `5` pts/cycle), a single monthly subscriber can reach only `5/25` recurring points per month unless policy caps are updated via an explicit future migration. Meanwhile only 4 seed charities exist in `20260623020000_seed_demo_data.sql` vs. a sharing cap of `10`.
3. **Share Verification Scope**: Tracked share link clicks verify external link engagement (`?share=`) rather than external social-network post publication.
4. **Pending Production Cutover & External ML Hosting**: Staging (`Fundora-Staging`, `23/23` migrations), Stripe Sandbox, local FastAPI + `xgboost_mdcc_48h_v1` + `ML_API_KEY`, and Playwright Chromium browser verification are complete and passing; original production DB cutover and cloud FastAPI/Vercel deployment remain pending explicit deployment approval.

---

## 19. Deployment Requirements

1. **Supabase**: Apply `20261207000000_objective1_complete.sql` and `20261208000000_objective2_impact_score.sql` in order; promote admin user via SQL.
2. **FastAPI Cloud Service**: Deploy `ml/` (using `ml/Dockerfile` or `uvicorn ml.api.main:app --host 0.0.0.0 --port $PORT --workers 1`, bundling `ml/models/artifacts/*.joblib`), setting `PYTHONPATH=.`, `ALLOWED_ORIGINS`, and optional `ML_API_KEY`.
3. **Vercel Next.js App**: Configure `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM`, `ML_API_URL`, `ML_API_KEY`, and `CRON_SECRET`. Verify Stripe webhook delivery and daily Vercel Cron (`vercel.json`).

---

## 20. Final-Year Project Demonstration Sequence

1. **Architecture & Security Overview**: Show database RLS boundaries, Objective 1 mock isolation (`is_mock`), and fail-closed production guards.
2. **Donor Lifecycle (Objective 1)**: Register via `/signup`, complete Stripe Test Checkout, configure charity percentage splits on `/dashboard/charity`, inspect `/dashboard/billing` (showing `Pending Settlement` separation), and demonstrate admin manual settlement (`PATCH /api/admin/distributions/[id]`).
3. **Impact Score & Leaderboards (Objective 2)**: Show `/dashboard/scores` dynamic monthly caps (`Asia/Kolkata`), trigger verified one-time donation/recurring payment + partial refund reversal, submit volunteering → approve/revoke in `/admin/participation`, claim referral code → qualify via payment, generate `/causes/[id]?share=` link and verify click in incognito, and show tie-ranked paginated leaderboards.
4. **Early Viability AI & Research Gating (Objective 3)**: Show public `/dashboard/charity` hides experimental ML scores; log in as Admin on `/admin/dashboard` & `/admin/assessments/[id]` to inspect the GoFundMe reference benchmark banner, Platt-calibrated score (`0–100`), Tree SHAP risk/supporting factors, `attribution_audit`, and live FastAPI `/status` & `/docs`.

---

## 21. Hosted Cloud Deployment & Final Sign-Off Update

Objectives 1–6 are now deployed and verified end-to-end on cloud infrastructure (independent of localhost) on branch `release/academic-demo` (`https://fundoraa.vercel.app` + `https://fundora-ml-api.onrender.com` + `Fundora-Staging` `wdaergsaridjapfqxrdh` with `23/23` synchronized migrations and Stripe Sandbox webhook `we_1UmYb9EP92smXCwYBX4G2AUd`). Refer to:
- [FINAL_PROJECT_COMPLETION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/FINAL_PROJECT_COMPLETION_REPORT.md)
- [FINAL_HOSTED_VERIFICATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/FINAL_HOSTED_VERIFICATION_REPORT.md)
