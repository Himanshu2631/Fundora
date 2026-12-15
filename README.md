# Fundora / Sahayata — Integrated Digital Philanthropy, Impact Score & Explainable ML Platform

An integrated digital philanthropy web platform built with **Next.js 16.2.9**, **Supabase (Auth, PostgreSQL, RLS)**, **Stripe Billing & Webhooks**, **Resend**, and a **FastAPI + XGBoost + Tree SHAP** microservice for early 48-hour crowdfunding campaign viability research.

- **Hosted Academic Demo (Sandbox Mode):** `https://fundoraa.vercel.app`
- **Hosted ML Inference API (Render Docker):** `https://fundora-ml-api.onrender.com`
- **Release Branch:** `release/academic-demo` (`Fundora-Staging` database `wdaergsaridjapfqxrdh`, `EMAIL_MOCK_MODE=true`)

---

## Core Objectives Implemented

1. **Objective 1 — Integrated Digital Philanthropy Platform:** Donor registration/login/profile management, three recurring monthly memberships (`₹499` Eco Scout, `₹1,299` Global Advocate, `₹4,999` Legacy Builder), verified one-time donations via Stripe Checkout & idempotent webhooks, charity onboarding & filtering, donor allocation preferences (`10–100%`), explicit separation of planned splits vs verified funds vs manual admin settlement (`charity_distributions`), and transactional notifications.
2. **Objective 2 — Audited Impact Score Engine & Leaderboards:** Rule-based 100-pt/month (`Asia/Kolkata`) participation ledger (`public.scores`) across one-time donations (`1 pt / ₹100`, max `30`), settled recurring billing cycles (`5 pts / cycle`, max `25`), admin-verified volunteering (`5 pts / hour`, max `20`), payment-qualified referrals (`10 pts`, max `15`), and tracked campaign link sharing (`1 pt / campaign`, max `10`), with atomic `FOR UPDATE` RPCs, proportional refund reversals, and privacy-safe monthly/all-time leaderboards.
3. **Objective 3 — Early Campaign Viability Research & Gating:** Server-side ML viability pipeline strictly gated to verified administrators (`profiles.role = 'admin'` and RLS on `campaign_viability_assessments`), keeping public/donor endpoints redacted (`research_restricted`).
4. **Objective 4 — Comparative ML Benchmark & Ablation Study:** Leakage-audited chronological evaluation across `14,859` MDCC GoFundMe campaigns (`10,401` Train / `2,228` Val / `2,230` Test; 56 first-48h features) comparing Logistic Regression, Random Forest, SVM, and XGBoost across 12 feature ablation configurations.
5. **Objective 5 — Calibrated & Explainable Serving (`xgboost_mdcc_48h_v1`):** Validation-fitted Platt scaling on XGBoost raw margins (**Test ROC-AUC `0.9274`**, **AP `0.9717`**, **Brier `0.0797`**, **ECE `0.0216`**, **F1 `0.9325`**), Tree SHAP explanations in `raw_margin_log_odds`, fail-closed SHA-256 bundle verification, and zero-code rollback to `random_forest_mdcc_48h_v1`.
6. **Objective 6 — Finite-Goal Campaigns, FX Compatibility & Cloud Readiness:** Dedicated time-bounded `public.campaigns`, campaign-specific Stripe payments & `get_campaign_funding_progress()`, atomic PostgreSQL refund RPC (`reconcile_payment_refund_tx`), unsupported-feature fail-closed gating (`422 insufficient_data`), explicit `0.0118` INR→USD sandbox/demo policy disclosure, and slim Docker packaging ([Dockerfile.ml](file:///c:/Users/himan/OneDrive/Desktop/Fundora/Dockerfile.ml)).

---

## Documentation Index

- [FINAL_PROJECT_COMPLETION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/FINAL_PROJECT_COMPLETION_REPORT.md) — Consolidated Objectives 1–6 sign-off
- [FINAL_HOSTED_VERIFICATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/FINAL_HOSTED_VERIFICATION_REPORT.md) — Live Vercel, Render, Stripe Sandbox & Playwright verification
- [FINAL_DEMONSTRATION_GUIDE.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/FINAL_DEMONSTRATION_GUIDE.md) — Step-by-step live demo & local startup instructions
- [OBJECTIVE_4_IMPLEMENTATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/OBJECTIVE_4_IMPLEMENTATION_REPORT.md) — Comparative benchmark & 12-configuration ablation results
- [OBJECTIVE_5_IMPLEMENTATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/OBJECTIVE_5_IMPLEMENTATION_REPORT.md) — XGBoost calibration, SHAP explainability & bundle rollback
- [OBJECTIVE_6_INTEGRATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/OBJECTIVE_6_INTEGRATION_REPORT.md) — Finite campaigns, transactional refunds & cloud readiness
- [HOSTED_ENVIRONMENT_CONFIGURATION_MATRIX.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/HOSTED_ENVIRONMENT_CONFIGURATION_MATRIX.md) — Complete environment variable & credential audit
