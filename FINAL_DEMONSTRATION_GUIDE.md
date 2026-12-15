# Fundora (Sahayata) — Final Project Demonstration Guide

This guide provides exact instructions to run, demonstrate, and verify all three project objectives locally against **Fundora-Staging** (`wdaergsaridjapfqxrdh`) and **Stripe Sandbox Mode**, plus an offline backup plan if external services are unavailable during presentation.

---

## 1. Prerequisites

1. **Software Tools**:
   - **Node.js `20+`** (verified on `v24.12.0`) and **npm** (`11+`).
   - **Python `3.10+`** (verified on `.venv` Python `3.13`) with dependencies from `ml/requirements.txt`.
   - **Stripe CLI** (installed on Windows, authenticated to Stripe Sandbox).
   - **Supabase CLI** (already applied `23/23` migrations to `Fundora-Staging`, ref `wdaergsaridjapfqxrdh`).
   - Modern Web Browser (Google Chrome or Microsoft Edge).
2. **Database Readiness**:
   - `Fundora-Staging` (`wdaergsaridjapfqxrdh`) holds all `20` tables, `4` active demo charities (`Acres of Green`, `Apex Water Initiative`, `Empower Global Edu`, `BioGen Health Corps`), `6` subscription plans, and hardened PostgreSQL RLS + Impact Score RPCs.
   - **Safety Rule:** Never point local `.env.local` at the original production project during viva/demo rehearsals, and never run real live-mode Stripe transactions (`sk_live_`).

---

## 2. Required Environment Variable Names

Never expose actual values or commit `.env.local` to Git. Confirm these variable **names** are configured before starting:

### Next.js Application (`.env.local` / Vercel Settings)
- `NEXT_PUBLIC_SUPABASE_URL` (Staging project URL ending `.supabase.co`)
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (**Server-only**)
- `STRIPE_SECRET_KEY` (`sk_test_...` Stripe Sandbox key; **Server-only**)
- `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (`pk_test_...` Stripe Sandbox publishable key)
- `STRIPE_WEBHOOK_SECRET` (`whsec_...` from `stripe listen`; **Server-only**)
- `STRIPE_PRICE_SCOUT_MONTHLY` (`price_1...` for ₹499/mo)
- `STRIPE_PRICE_ADVOCATE_MONTHLY` (`price_1...` for ₹1,299/mo)
- `STRIPE_PRICE_BUILDER_MONTHLY` (`price_1...` for ₹4,999/mo)
- `EMAIL_MOCK_MODE` (`true` during demonstration to avoid sending real Resend emails)
- `RESEND_API_KEY` (`re_...`, server-only; bypassed safely when `EMAIL_MOCK_MODE=true`)
- `EMAIL_FROM`
- `ML_API_URL` (`http://127.0.0.1:8000` locally, or hosted HTTPS URL)
- `ML_API_KEY` (Strong random shared secret forwarded as `X-ML-API-Key`; **Server-only**)
- `CRON_SECRET` (**Server-only**)

### FastAPI ML Inference Service (`ml/api/main.py`)
- `PYTHONPATH=.`
- `ML_API_KEY` (Must match Next.js `ML_API_KEY`; loaded automatically from shell env or local `.env.local` during local Uvicorn startup; production fails closed with HTTP `503` if missing)
- `ALLOWED_ORIGINS` (`http://127.0.0.1:3000,http://localhost:3000` locally)
- `ENVIRONMENT` (`development` / `staging` locally, `production` in cloud deployment)

---

## 3. Server Startup Commands (3 Terminals)

Run each terminal from the repository root (`c:\Users\himan\OneDrive\Desktop\Fundora`):

### Terminal 1 — FastAPI ML Microservice (`127.0.0.1:8000`)
```powershell
.\.venv\Scripts\python.exe -m uvicorn ml.api.main:app --host 127.0.0.1 --port 8000
```
**Expected Output:**
- Logs `Initialized ViabilityPredictor bundle='xgboost_mdcc_48h_v1' (XGBClassifier), features=56`.
- `Invoke-RestMethod http://127.0.0.1:8000/health` returns `{"status": "ok"}`, and `/status` reports `active_bundle: "xgboost_mdcc_48h_v1"`.

### Terminal 2 — Next.js Full-Stack Server (`http://localhost:3000`)
```powershell
npm run dev
```
*(Or `npm run build; npm run start` for production-mode demo.)*  
**Expected Output:** Ready on `http://localhost:3000`. `/api/stripe/config` returns `{"isMock": false}`.

### Terminal 3 — Stripe Sandbox Webhook Forwarding
```powershell
stripe listen --forward-to http://localhost:3000/api/stripe/webhook --all-snapshot
```
**Expected Output:** Displays `whsec_...` (matching `.env.local` `STRIPE_WEBHOOK_SECRET`) and `Ready!`.

---

## 4. Test Donor & Administrator Setup

Staging includes dedicated isolated accounts on `Fundora-Staging`:
- **Administrator Account:** `admin.staging@fundora-staging.test` (`profiles.role = 'admin'`) — logs in via **`http://localhost:3000/admin-login`**.
- **Primary Donor Account:** `donor.staging@fundora-staging.test` (`profiles.role = 'user'`) — logs in via **`http://localhost:3000/login`**.
- **Secondary Donor Account (Referrals / Privacy Checks):** `donor2.staging@fundora-staging.test` (`profiles.role = 'user'`).

To promote any newly registered test account to admin in Supabase SQL Editor:
```sql
UPDATE public.profiles
SET role = 'admin'
WHERE email = 'your-test-admin@example.com';
```

---

## 5. Live Demonstration Sequence

### Objective 1 — Integrated Digital Philanthropy Platform
1. **Donor Registration & Auth**: Open `/signup` or sign in as `donor.staging@fundora-staging.test` at `/login`. Verify redirect to `/dashboard`.
2. **Charity Browsing & Allocation Validation**:
   - Open `/dashboard/charity`, filter by category, open a charity detail modal.
   - Set allocation percentages (`10–100`, total `<= 100%`), attempt `> 100%` to show server validation rejection, save valid split, reload page to prove persistence in `public.user_charity_selections`.
3. **Recurring Membership & Stripe Sandbox Checkout**:
   - Visit `/pricing` or `/dashboard/subscription` showing `Eco Scout (₹499)`, `Global Advocate (₹1,299)`, and `Legacy Builder (₹4,999)`.
   - Complete Stripe Sandbox Checkout with test card `4242 4242 4242 4242` (`MM/YY`, any future CVC). Show webhook receipt in Terminal 3 (`stripe listen`).
   - Show subscription `Cancel` and `Reactivate` actions and confirm `/dashboard/billing` distinguishes subscription cycles, one-time donations, and `pending_settlement` tracking (not marked completed transfer).
4. **Admin Governance & RBAC**:
   - Show that a logged-in donor visiting `/admin/dashboard` redirects cleanly (`403` on `/api/admin/*`).
   - Log in at `/admin-login` -> inspect `/admin/users`, `/admin/charities`, `/admin/subscriptions`, `/admin/payments` (with Sandbox badge / `verifiedCollectedInr = ₹0` isolation), and `/admin/allocations` (demonstrate manual settlement reference guard & net cap).

### Objective 2 — Impact Score Engine & Participation Workflows
1. **Scores Dashboard & Methodology (`/dashboard/scores`)**:
   - Show `Asia/Kolkata` period month, 100-pt cap progress bar, 5 category caps (`30 / 25 / 20 / 15 / 10`), immutable ledger history, and absence of any manual client-side point form.
2. **Donations & Refund Reversals**:
   - Point out verified donation (`1 pt / ₹100`, net after refund), recurring cycle awards (`5 pts / settled invoice`), and auditable negative reversal entries without mutating/deleting original rows.
3. **Volunteering Workflow (`0 -> +10 -> 0`)**:
   - Submit a 2-hour volunteering log as donor on `/dashboard/scores` (`status = Pending`, `0` points).
   - Switch to `/admin/participation` as admin -> approve (`+10` points credited via PostgreSQL `award_impact_points` RPC) -> test `Revoke` (reverses `-10` points cleanly via `reverse_impact_points` RPC).
4. **Referrals & Tracked Campaign Sharing**:
   - Copy `/signup?ref=FDR-...` referral link on `/dashboard/scores` (self-referral blocked; qualification occurs only after referred user completes a verified non-mock payment).
   - Copy `/causes/<charityId>?share=<token>` from `/dashboard/charity`. Open in incognito without logging in -> verify page loads cleanly, self-clicks award `0`, distinct visitor verification awards `+1 pt`, and refreshes replay `0`.
5. **Privacy-Safe Leaderboards (`/dashboard/scores`)**:
   - Toggle Monthly & All-Time tabs, show competition tie-ranking (`1, 1, 3`), pagination, and zero exposed emails/payments.

### Objective 3–6 — Finite-Goal Campaigns, XGBoost + Tree SHAP & Research Gating
1. **Finite-Goal Campaign Lifecycle (`/admin/campaigns` & `/campaigns/[id]`)**:
   - Sign in as Admin (`admin.staging@fundora-staging.test`) at `/admin-login` -> open `/admin/campaigns`.
   - Create a time-bounded campaign linked to an active charity with explicit goal (`INR` or `USD`), `start_at`, and `deadline_at` (`>= 48h`), publish it, open `/dashboard/charity` or `/campaigns/<id>` as a Donor, and trigger Stripe Sandbox Checkout.
   - Show partial/full refund handling automatically adjusting `get_campaign_funding_progress` and `charity_distributions`, and demonstrate closing a campaign to record empirical `outcome_status` (`funded` / `underfunded`).
2. **Public Research Gating Proof**:
   - Open `/dashboard/charity` as a public user/donor and query `/api/charities/<id>/viability` or `/api/campaigns/<id>/viability` -> shows `"research_restricted"` with zero ML scores or SHAP weights; hidden `is_research_fixture = true` campaigns remain invisible to donors.
3. **Admin ML Assessment & SHAP Explanations**:
   - As Admin, trigger/open an eligible `>= 48h` fixture assessment on `/admin/campaigns` -> open `/admin/assessments/[id]` or `/admin/assessments`.
   - Point out **`External Crowdfunding Viability Benchmark (GoFundMe Reference)`**, `xgboost_mdcc_48h_v1`, Platt-calibrated underfunding probability, Viability Score (`0–100`), Risk Tier, Tree SHAP `raw_margin_log_odds` factors, explicit FX disclosure (`INR->USD @ 0.0118` when INR), and `4` uncollected social feature flags.
4. **API Key Protection & Verification Commands**:
   - Show `/predict/viability` rejecting unauthenticated requests (`401` without `X-ML-API-Key`) while Next.js `/api/ml/viability` authorizes Admins (`200`) and rejects Donors (`403`).
   - Optionally re-run Objective 6 verification suites: `node scratch/test_objective6_local.mjs` (`6/6`), `node scratch/verify_objective6_staging_security.mjs` (`13/13`), `node scratch/verify_objective6_stripe_campaign_staging.mjs` (`10/10`), `node scratch/verify_objective6_ml_viability_staging.mjs` (`8/8`), and `node scratch/verify_objective6_playwright_e2e.mjs` (`6/6`).

---

## 6. Expected Demo Outputs Summary

- Charity allocation updates persist across reloads and block totals `> 100%`.
- Stripe Sandbox webhooks populate `payments` with `stripe_livemode = false`, keeping `verifiedCollectedInr = 0` in production reporting while verifying real webhook receipts and refunds.
- Impact Score awards increment strictly per category rule/cap (`max 100/mo`) and reverse proportionally on refunds/revocations.
- Leaderboards rank active donors accurately with privacy-safe display names only.
- Admin ML dashboard displays `External Crowdfunding Viability Benchmark (GoFundMe Reference)` with calibrated probabilities and SHAP factors; non-admin views stay redacted.

---

## 7. Backup Demonstration Approach (Offline / Service Outage)

If internet, Stripe Checkout, or hosted services are unavailable during the demonstration:
1. **Local FastAPI + Offline Regression Suites**:
   - Start local Uvicorn (`.\.venv\Scripts\python.exe -m uvicorn ml.api.main:app --host 127.0.0.1 --port 8000`).
   - Run full automated verification commands live in terminal:
     - `.\.venv\Scripts\python.exe -m unittest ml/api/test_api.py -v` (`22/22` tests including 48h cutoff, SHAP, Platt scaling, `X-ML-API-Key`, fail-closed prod guard)
     - `$env:EMAIL_MOCK_MODE="true"; $env:NODE_ENV="test"; node --import ./scratch/alias-loader.mjs scratch/test_objective1_suite.mjs` (`14/14`)
     - `$env:EMAIL_MOCK_MODE="true"; $env:NODE_ENV="test"; node --import ./scratch/alias-loader.mjs scratch/test_objective2_impact_engine.mjs` (`11/11`)
     - `$env:EMAIL_MOCK_MODE="true"; $env:NODE_ENV="test"; node --import ./scratch/alias-loader.mjs scratch/test_objective3_ui_and_flows.mjs` (`6/6`)
     - `node scratch/test_phase4_11_step4a_financial_mapping.js` (`8/8` against live FastAPI)
     - `node scratch/test_phase4_11_step2a_auth.js` (`28/28`) & `node scratch/test_phase4_11_step5_gating.js` (`71/71`)
2. **Saved Verification Logs & ML Reports**:
   - Reference `stripe_sandbox_e2e_results.json`, `staging_e2e_results.json`, `ml/experiments/results/baseline_results.json`, `calibration_analysis.json`, and `shap_feature_importance.csv` to show verified empirical figures.

---

## 8. Known Research & Platform Limitations

1. **GoFundMe Domain Mismatch**: The active calibrated XGBoost champion model (`xgboost_mdcc_48h_v1`, `ROC-AUC = 0.9274`, `AP = 0.9717`, `Brier = 0.0797`, `ECE = 0.0216` on `2,230` MDCC test campaigns; rollback `random_forest_mdcc_48h_v1`) estimates early 48h underfunding probability on US/crowdfunding campaigns and is **not** calibrated or validated for Fundora subscription retention, charity legitimacy, or fraud detection.
2. **Scoring Policy Caps Under Current Rules**: Under the preserved `30 / 25 / 20 / 15 / 10` policy, a single monthly subscriber earns `5/25` recurring points per cycle, and only `4` seed charities exist vs a `10`-point sharing cap.
3. **Sharing Verification Boundary**: Tracked share URLs (`/causes/[id]?share=`) verify unique external link engagement (anti-self-click, `60s` cooldown, 1 point/campaign/month), not third-party social network post publication.
4. **Settlement Mode Separation**: Charity distribution tracking records `pending_settlement` and `manual_admin_record` UTR references with net fund caps; automated bank payouts (Stripe Connect / NEFT) are out of scope.
5. **Infrastructure Isolation**: Verified database migrations (`20260620000000`–`20261211000000`, `23/23`) are applied exclusively on **Fundora-Staging** (`wdaergsaridjapfqxrdh`).

---

## 9. Live Hosted Academic Demonstration (Zero Localhost Required)

For live evaluation directly over HTTPS:
- **Website (Vercel):** `https://fundoraa.vercel.app` (`FUNDORA_RUNTIME_MODE=hosted_sandbox`, Stripe Sandbox webhook `we_1UmYb9EP92smXCwYBX4G2AUd`, `EMAIL_MOCK_MODE=true`)
- **ML API (Render Docker):** `https://fundora-ml-api.onrender.com` (`GET /health`, `GET /status` -> `xgboost_mdcc_48h_v1`)
- **Render Free-Tier Cold Start Note:** After 15 minutes of inactivity, Render spins down cleanly; allow `~25–45s` on the first request (`https://fundora-ml-api.onrender.com/health` or `/admin/assessments` assessment trigger) before `FastAPI: Ready` updates on SSR reload.
- **Seeded Staging Data (`Fundora-Staging`):** `6` active charities, `3` visible demo campaigns (`Solar Micro-Filtration Stations — Early Window Demo`, `Rural Digital Literacy Labs — Active Demo`, `Primary Cold-Chain Vaccine Carrier Drive — Completed Demo`), and `3` private draft research fixtures visible exclusively inside `/admin/*`. See [FINAL_HOSTED_VERIFICATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/FINAL_HOSTED_VERIFICATION_REPORT.md).
