# Fundora / Sahayata — Final Project Completion Report (Objectives 1–6)

**Project Status:** **COMPLETE & VERIFIED IN HOSTED SANDBOX CLOUD DEPLOYMENT**  
**Hosted Web App:** `https://fundoraa.vercel.app` (Vercel — `release/academic-demo`)  
**Hosted ML Service:** `https://fundora-ml-api.onrender.com` (Render Free Docker Container)  
**Target Database:** `Fundora-Staging` (`wdaergsaridjapfqxrdh`, `23 / 23` migrations applied)  
**Protected Production Assets:** Original `main` branch (`2ca5b1f`), rollback branch `checkpoint/pre-cloud-deploy`, and original Supabase production database remain untouched.

---

## 1. Executive Summary Across All Six Project Objectives

| Objective | Scope Delivered | Key Verified Artifacts & Metrics | Verification Status |
|---|---|---|---|
| **Objective 1 — Integrated Digital Philanthropy Platform** | Donor auth, recurring memberships (`₹499` / `₹1,299` / `₹4,999`), one-time donations, Stripe Checkout & idempotent webhooks, charity onboarding & filtering, allocation preferences (`10–100%`), manual settlement tracking, notifications (`EMAIL_MOCK_MODE`), admin dashboard | Hardened RLS + triggers (`20261207000000`, `20261209000000`, `20261210000000`), `stripe_livemode` isolation, `reconcile_payment_refund_tx`, race-safe webhook & subscription sync | **COMPLETE (Local + Hosted Verified)** |
| **Objective 2 — Audited Impact Score Engine & Leaderboards** | Rule-based 100-pt/month IST scoring (`30` one-time donations, `25` recurring cycles, `20` volunteering, `15` referrals, `10` sharing), atomic `FOR UPDATE` RPCs, append-only ledger reversals, volunteering approval/revocation, referral attribution, tracked `/causes/[id]?share=`, privacy-safe monthly/all-time leaderboards | Immutable `public.scores`, `impact_monthly_summaries`, `volunteer_submissions`, `referrals`, `campaign_shares`; `0` email/payment leakage; partial/full refund proportional reversals (`10 -> 8 -> 5 pts`) | **COMPLETE (Local + Hosted Verified)** |
| **Objective 3 — Early Campaign Viability Estimation & Research Gating** | 48-hour viability prediction & Tree SHAP explanation integrated into FastAPI + Next.js, strict admin-only research gating (`campaign_viability_assessments` RLS + API redaction), Vercel Cron scheduler | Public `/api/campaigns/[id]/viability` & `/api/charities/[id]/viability` return `"research_restricted"` (`0` scores/SHAP); admin UI & APIs protected via DB `profiles.role = 'admin'` | **COMPLETE (Local + Hosted Verified)** |
| **Objective 4 — Comparative ML Benchmark & Feature Ablation Study** | Leakage-audited benchmark across `14,961 -> 14,859` MDCC GoFundMe campaigns (`10,401` Train / `2,228` Val / `2,230` Test, 56 features, first-48h window) comparing Logistic Regression, Random Forest, SVM, and XGBoost + 12-configuration ablation study | XGBoost promoted strictly on Validation (`Val ROC-AUC 0.9118`); eliminated pre-launch `<0s` leakage & documented Train-only TF-IDF / GoFundMe domain caveats ([OBJECTIVE_4_IMPLEMENTATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/OBJECTIVE_4_IMPLEMENTATION_REPORT.md)) | **COMPLETE (Audited & Reproducible)** |
| **Objective 5 — Calibrated & Explainable Serving (`xgboost_mdcc_48h_v1`)** | Versioned XGBoost serving bundle with Validation Platt scaling in raw margin space, Tree SHAP (`raw_margin_log_odds`), fail-closed SHA-256 verification, cross-platform `.gitattributes` LF normalization, and immutable `random_forest_mdcc_48h_v1` rollback bundle | Retrospective Test (`n=2,230`): **`ROC-AUC = 0.9274`**, **`AP = 0.9717`**, **`Accuracy = 89.51%`**, **`Precision = 91.56%`**, **`Recall = 95.00%`**, **`F1 = 93.25%`**, **`Brier = 0.0797`**, **`ECE = 0.0216`** ([OBJECTIVE_5_IMPLEMENTATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/OBJECTIVE_5_IMPLEMENTATION_REPORT.md)) | **COMPLETE (Live on Render + Vercel)** |
| **Objective 6 — Finite-Goal Campaigns, FX Compatibility & Cloud Readiness** | Time-bounded finite campaigns (`public.campaigns`), campaign-specific donations & `get_campaign_funding_progress()`, unsupported social-feature honesty guard (`422 insufficient_data`), explicit INR->USD FX policy (`0.0118` sandbox/demo vs `strict_usd_only`), hosted-sandbox mode, Docker container | Migration `20261211000000`, `3` demo campaigns + `3` private research fixtures seeded in `Fundora-Staging`, slim [Dockerfile.ml](file:///c:/Users/himan/OneDrive/Desktop/Fundora/Dockerfile.ml), live hosted Vercel + Render integration | **COMPLETE (Live on Cloud)** |

---

## 2. Deployed Architecture & Credential Boundaries

1. **Vercel Full-Stack App (`https://fundoraa.vercel.app`):** Runs Next.js `16.2.9` under `FUNDORA_RUNTIME_MODE=hosted_sandbox` targeting `Fundora-Staging` (`wdaergsaridjapfqxrdh`), Stripe Sandbox (`sk_test_...`), and `EMAIL_MOCK_MODE=true`. Server-only `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `CRON_SECRET`, and `ML_API_KEY` are excluded from client bundles.
2. **Render ML Inference Service (`https://fundora-ml-api.onrender.com`):** Dockerized FastAPI service ([Dockerfile.ml](file:///c:/Users/himan/OneDrive/Desktop/Fundora/Dockerfile.ml), [ml/requirements-serving.txt](file:///c:/Users/himan/OneDrive/Desktop/Fundora/ml/requirements-serving.txt)) enforcing `ML_REQUIRE_API_KEY=true`, `ALLOWED_ORIGINS=https://fundoraa.vercel.app`, and fail-closed SHA-256 verification on `xgboost_mdcc_48h_v1` (with `random_forest_mdcc_48h_v1` bundled for zero-code rollback).
3. **Database & Migrations (`Fundora-Staging`):** All `23` migrations synchronized (`20260620000000`–`20261211000000`) cleanly. Live table state verified post-audit with zero duplicate subscriptions (`subscriptions = 4`, `charities = 6`, `campaigns = 6`, `campaign_viability_assessments = 7`).

---

## 3. Consolidated Verification Summary

Detailed hosted checks and exact command outputs are recorded in [FINAL_HOSTED_VERIFICATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/FINAL_HOSTED_VERIFICATION_REPORT.md) and linked reports:
- **Live Cloud End-to-End Verification (`1f5f3ae`, zero local processes running):** Passed across hosted Supabase Auth, Stripe Sandbox subscription & campaign donation checkout, hosted webhook `we_1UmYb9EP92smXCwYBX4G2AUd` deduplication, partial/full refunds + Impact Score reversals, volunteering `0 -> 10 -> 0`, allocations, Render XGBoost + SHAP `200`/`201`, unsupported-feature `422` honesty guard, research figures (`200`), donor RBAC denials (`403`), and `28/28` desktop/mobile responsive checks (`0` page/HTTP-500 errors).
- **Local Automated Verification (Run Post-`1f5f3ae`):** Python (`32/32 OK`), Objectives 1–3 & 6 (`14/14`, `11/11`, `6/6`, `6/6`), Credential & Subscription Hardening (`6/6`, `Pass 1 & 2`), ML Auth/Gating/DAL/UI (`28/28`, `71/71`, `52/52`, `40/40`, `31/31`, `29/29`, `59/59`, `38/38`, `35/35`, `15/15`, `7/7`), `npm run lint` (`0` errors, `14` warnings), `npm run build` (`exit 0`).

---

## 4. Known Research & Operational Disclaimers

1. **External Research Benchmark Boundary:** `xgboost_mdcc_48h_v1` evaluates underfunding risk against the retrospective MDCC GoFundMe benchmark (`2,230` USD test campaigns) and is explicitly gated to administrators (`External Crowdfunding Viability Benchmark`). Non-fixture Indian campaigns without 48h comment/update logs fail closed (`422 insufficient_data`), and INR demo runs disclose the illustrative `0.0118` FX conversion.
2. **Free-Tier Idle Wake-Up:** Render Free tier sleeps after 15 minutes idle and requires `~25–45s` cold start on the first ML request.
3. **Production Isolation:** Original production Supabase data, Stripe live billing, and the `main` branch were never altered. Any future cutover to live production payments requires separate production DB migration approval, live Stripe/Resend credentials, and unsetting `hosted_sandbox` flags.
