# Objective 6 — Integrated Campaign, Financial Hardening & ML Viability Report

**Project:** Fundora (Sahayata)  
**Target Environment Verified:** `Fundora-Staging` (`wdaergsaridjapfqxrdh`), Stripe Sandbox (`sk_test_...`), Next.js `16.2.9`, FastAPI + XGBoost (`xgboost_mdcc_48h_v1`)  
**Status:** Complete & Verified Locally / Against Staging (Original production DB untouched; no cloud deploy executed)

---

## 1. Executive Summary

Objective 6 resolves the architectural gap between Fundora's evergreen **partner charities** (`public.charities`) and true **time-bounded, finite-goal fundraising campaigns** required by the Objective 3–5 early underfunding model (`xgboost_mdcc_48h_v1`), while closing transactional refund race conditions, enforcing authoritative Stripe payment timestamps, formalizing INR-to-USD domain/currency handling, and packaging lean cloud deployment manifests.

All 23 database migrations (including `20261211000000_objective6_campaigns_and_hardening.sql`) are synchronized cleanly on **Fundora-Staging** (`wdaergsaridjapfqxrdh`).

---

## 2. Database Migration & Historical Record Preservation

- **Migration File:** [supabase/migrations/20261211000000_objective6_campaigns_and_hardening.sql](file:///c:/Users/himan/OneDrive/Desktop/Fundora/supabase/migrations/20261211000000_objective6_campaigns_and_hardening.sql)
- **Migration Count:** **23 / 23 synchronized** (`20260620000000` through `20261211000000`) on `Fundora-Staging` (`wdaergsaridjapfqxrdh`).
- **Pre-Migration & Post-Migration Assessment Preservation:**
  - All **7** existing rows in `public.campaign_viability_assessments` (`1` historical Random Forest `initial_48h` assessment `402bcefb-5efa-48de-953d-2016a06db930`, `viability_score = 4`, `risk_probability = 0.9555`, plus `6` XGBoost `reassessment` rows on `ba1a2c35-60da-46b7-9da9-297f56187b75`) remain completely intact with `charity_id` backfilled and `entity_kind = 'charity_benchmark'`.

---

## 3. Campaign Architecture & Financial Consistency

1. **Finite-Goal Campaigns (`public.campaigns`)**: Linked via `charity_id -> public.charities(id)` (`ON DELETE RESTRICT`), requiring positive `funding_goal`, `currency IN ('INR', 'USD')`, `deadline_at > start_at`, 48h–365d duration bounds, lifecycle status (`draft`, `published`, `closed`, `cancelled`), and measurable outcome tracking (`ongoing`, `funded`, `underfunded`, `cancelled`, `outcome_unavailable`).
2. **Authoritative Campaign Donations**: `public.payments` adds nullable `campaign_id`, `event_occurred_at`, `billing_period_start`, `billing_period_end`, and `settled_after_deadline`. Server checkout (`/api/stripe/checkout`) validates campaign status and deadline before constructing Stripe Checkout metadata; membership allocations are never double-counted as direct campaign contributions.
3. **Atomic Refund & Distribution RPC (`reconcile_payment_refund_tx`)**: Uses PostgreSQL `SELECT ... FOR UPDATE`, input validation (`0 <= p_refunded_amount <= payment.amount`), monotonic refund clamping, and simultaneous adjustment/cancellation of open `charity_distributions` in a single transaction, followed by idempotent webhook Impact Score & referral reversal (`reconcilePaymentRefundImpact`).
4. **Authoritative IST Period Attribution**: `services/impactEngineService.js` resolves `Asia/Kolkata` calendar month from `payment.event_occurred_at || payment.billing_period_start || payment.created_at` so delayed month-end webhooks credit the cycle in which the charge actually occurred.

---

## 4. End-to-End Staging Verification Results

| Verification Suite | Command / Target | Result |
|---|---|---|
| PostgreSQL Security & Constraints | `node scratch/verify_objective6_staging_security.mjs` | **13 / 13 PASS** |
| Stripe Sandbox Campaign Payments & Refunds | `node scratch/verify_objective6_stripe_campaign_staging.mjs` | **10 / 10 PASS** |
| XGBoost ML Viability & 48h Feature Verification | `node scratch/verify_objective6_ml_viability_staging.mjs` (`:3002` + `:8010`) | **8 / 8 PASS** |
| Playwright Desktop & Mobile Browser E2E | `node scratch/verify_objective6_playwright_e2e.mjs` (`:3002` + `:8010`) | **6 / 6 PASS** (`0` console/page/HTTP/layout errors) |
| Objective 6 Local Policy & Runtime Tests | `node scratch/test_objective6_local.mjs` | **6 / 6 PASS** |

---

## 5. Companion Specifications Created

- [CAMPAIGN_DATA_MODEL_SPECIFICATION.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/CAMPAIGN_DATA_MODEL_SPECIFICATION.md)
- [ML_FEATURE_MAPPING_SPECIFICATION.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/ML_FEATURE_MAPPING_SPECIFICATION.md)
- [ML_CURRENCY_AND_DOMAIN_COMPATIBILITY_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/ML_CURRENCY_AND_DOMAIN_COMPATIBILITY_REPORT.md)
- [ML_SECURITY_VERIFICATION_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/ML_SECURITY_VERIFICATION_REPORT.md)
- [ASSESSMENT_LIFECYCLE_DOCUMENTATION.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/ASSESSMENT_LIFECYCLE_DOCUMENTATION.md)
- [CLOUD_DEPLOYMENT_READINESS_REPORT.md](file:///c:/Users/himan/OneDrive/Desktop/Fundora/CLOUD_DEPLOYMENT_READINESS_REPORT.md)
