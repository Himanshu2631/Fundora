# ML Security, RLS & Financial Reconciliation Verification Report

**Target Database:** `Fundora-Staging` (`wdaergsaridjapfqxrdh`)  
**Security Suites Executed:**
- [scratch/verify_objective6_staging_security.mjs](file:///c:/Users/himan/OneDrive/Desktop/Fundora/scratch/verify_objective6_staging_security.mjs) (**13 / 13 PASS**)
- [scratch/verify_objective6_stripe_campaign_staging.mjs](file:///c:/Users/himan/OneDrive/Desktop/Fundora/scratch/verify_objective6_stripe_campaign_staging.mjs) (**10 / 10 PASS**)
- [scratch/verify_objective6_ml_viability_staging.mjs](file:///c:/Users/himan/OneDrive/Desktop/Fundora/scratch/verify_objective6_ml_viability_staging.mjs) (**8 / 8 PASS**)

---

## 1. PostgreSQL RLS & Constraint Verification (Real JWT Sessions)

Using real Supabase anonymous, donor (`donor.staging@fundora-staging.test`), administrator (`admin.staging@fundora-staging.test`), and `service_role` sessions against `Fundora-Staging`:

| Check | Outcome | Verified Database Evidence |
|---|---|---|
| Published non-fixture campaign & RPC visibility (`anon`) | **PASS** | `anonClient` sees published non-fixture campaign (`rows=1`) and `get_campaign_funding_progress` aggregate totals (`campaign_id, net_raised_total, live_net_raised, sandbox_net_raised, unclassified_net_raised, verified_payment_count, verified_donor_count`) with zero user/payment PII. |
| Draft & `is_research_fixture = true` isolation (`anon` & donor) | **PASS** | `draftTable=0`, `fixTable=0`, `draftRpc=0`, `fixRpc=0`, `donorDraft=0`, `donorFix=0` (RPC enforces `is_admin` / `service_role` before querying `payments`). |
| Unauthorized donor campaign INSERT | **PASS** | Rejected by Postgres RLS (`new row violates row-level security policy for table "campaigns"`). |
| Unauthorized `funding_goal`, `deadline_at` & `outcome_status` UPDATE | **PASS** | Zero rows modified; independent `service_role` read confirmed original values unchanged. |
| Unauthorized `payments` forging & `campaign_id` tampering | **PASS** | Client INSERT rejected (`42501`); UPDATE on existing payment affected zero rows; `get_campaign_funding_progress` stayed `0`. |
| `reconcile_payment_refund_tx()` privilege & bounds lock | **PASS** | Executed as `anon` -> `42501`, `donor` -> `42501`; negative refund -> `22023`; over-payment refund -> `22023`. |
| Unauthorized `campaign_viability_assessments` read/write | **PASS** | `anonRows=0`, `donorRows=0`, donor INSERT rejected (`42501`). |
| Concurrent `initial_48h` uniqueness `(campaign_id, model_version)` | **PASS** | Parallel inserts (`Promise.all`) produced `successes=1`, `conflicts=1` (`23505`), while different `model_version` (`random_forest_mdcc_48h_v1` vs `xgboost_mdcc_48h_v1`) cleanly coexisted. |
| Referential integrity & non-empty `model_version` checks | **PASS** | Orphaned `campaign` FK (`23503`), orphaned `charity_benchmark` FK (`23503`), mismatched `entity_kind` (`23514`), and blank `model_version` (`23514`) rejected at DB level. |

---

## 2. Transactional Refund & Impact Score Consistency Scope

- **Inside `reconcile_payment_refund_tx()` (Single PostgreSQL Transaction):** Locks `public.payments` row (`FOR UPDATE`), clamps refunds monotonically (`GREATEST(existing, incoming)` up to `payment.amount`), refuses negative/over-payment values, adjusts open `charity_distributions` (`pending_settlement`/`planned`), and sets `payments.status` (`partially_refunded` / `refunded`) atomically.
- **Cross-System Recovery Boundary:** `reconcilePaymentRefundImpact()` (`reverse_impact_points` RPC) runs immediately after `reconcile_payment_refund_tx()` inside `services/webhookService.js`. Because webhook delivery marks `stripe_webhook_events` as `'failed'` if step 2 fails, Stripe/worker retry re-executes `handleChargeRefunded`: `reconcile_payment_refund_tx()` remains idempotent while `reconcilePaymentRefundImpact()` recovers missing Impact Score & referral reversals.

---

## 3. FastAPI & Admin Endpoint Authentication

- **`POST /predict/viability` (`ml/api/dependencies.py`)**: Missing `X-ML-API-Key` -> HTTP `401`; wrong key -> HTTP `401`; valid shared secret -> HTTP `200`; `ENVIRONMENT=production` without `ML_API_KEY` -> fail-closed HTTP `503`.
- **Admin Next.js Endpoints (`/api/admin/campaigns*`, `/api/admin/assessments/run`, `/api/ml/viability`)**: Donor session receives HTTP `403`; unauthenticated caller receives HTTP `401`.
