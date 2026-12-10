# Fundora — Stripe Sandbox Integration & Final Payment Verification Report

**Staging Project Reference:** `wdaergsaridjapfqxrdh` (`wdaergsaridjapfqxrdh.supabase.co`)  
**Stripe Environment:** Stripe Test Mode / Sandbox (`livemode: false`, account country `AU`)  
**Local Services:** Next.js `http://localhost:3000`, Stripe CLI `stripe listen --forward-to http://localhost:3000/api/stripe/webhook --all-snapshot`  
**Verification Date:** 2026-12-10  

---

## 1. Stripe Sandbox Configuration Status

| Setting | Expected | Actual Verified State | Mode |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Targets `wdaergsaridjapfqxrdh` | Verified `wdaergsaridjapfqxrdh.supabase.co` (staging only) | Real Staging |
| `EMAIL_MOCK_MODE` | `true` (zero real notification emails) | Set to `true` in `.env.local` and enforced in automated suites | Real Staging |
| `STRIPE_SECRET_KEY` | Test mode (`sk_test_...`) | Present (`sk_test_...` prefix verified; zero `sk_live_` keys) | Stripe Sandbox |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Test mode (`pk_test_...`) | Present (`pk_test_...` prefix verified; zero `pk_live_` keys) | Stripe Sandbox |
| `STRIPE_WEBHOOK_SECRET` | Stripe CLI signing secret (`whsec_...`) | Present (`whsec_...` prefix verified) | Stripe Sandbox |
| `/api/stripe/config` | Reports `{ isMock: false }` | Returned HTTP `200 {"isMock":false}` | Real Next.js + Stripe |
| Stripe CLI Webhook Forwarding | Active forwarding with `--all-snapshot` | Forwarded live Stripe Sandbox Checkout, Invoice, PaymentIntent, Subscription & Refund events to `/api/stripe/webhook` | Stripe CLI + Staging |

### Distinction: Stripe Sandbox vs. Application-Generated Mock Transactions

| Transaction Origin | `payments.is_mock` | `payments.verified_source` | `payments.stripe_livemode` | Real Live Financial Reporting (`verifiedCollectedInr`) | Staging Impact Score Eligible? | Production Impact Score Eligible? |
|---|---|---|---|---|---|---|
| **App Mock Endpoints** (`/api/stripe/mock-complete`) | `true` | `mock_test` | `NULL` / N/A | Excluded | **No (0 points)** | **No (0 points, route returns `403`)** |
| **Stripe Sandbox Webhooks** (`sk_test_` / `whsec_`) | `false` | `stripe_webhook` | **`false`** | **Excluded** (`sandboxCollectedInr` reported separately) | **Yes (Staging verification)** | **No (`sandbox_payment_in_live_environment`)** |
| **Future Stripe Live Webhooks** (`sk_live_`) | `false` | `stripe_webhook` | **`true`** | Included (net of refunds) | N/A | **Yes** |

---

## 2. Products and INR Price Configuration

Created idempotently in Stripe Sandbox (previously empty `[]`) with zero duplicates and mapped into `.env.local`:

| Plan Tier | Stripe Product ID | Stripe Recurring INR Price ID | Configured Billing | Env Variable | Status |
|---|---|---|---|---|---|
| **Eco Scout** | `prod_VmgprxWZiak9jN` | `price_1Ul7RzEP92smXCwYp04O9Xkg` | ₹499 / month (`49900` paise INR) | `STRIPE_PRICE_SCOUT_MONTHLY` | **PASS** |
| **Global Advocate** | `prod_VmgpBsgWOLKjoV` | `price_1Ul7S0EP92smXCwY4XChH4us` | ₹1,299 / month (`129900` paise INR) | `STRIPE_PRICE_ADVOCATE_MONTHLY` | **PASS** |
| **Legacy Builder** | `prod_VmgpZFo7Sng3EE` | `price_1Ul7S1EP92smXCwYNBwEYO4K` | ₹4,999 / month (`499900` paise INR) | `STRIPE_PRICE_BUILDER_MONTHLY` | **PASS** |

- Server checkout security (`lib/plans.js` `resolveStripeCheckoutPriceId` + `app/api/stripe/checkout/route.js`) maps frontend plan keys strictly to server-approved `STRIPE_PRICE_*` environment variables and rejects arbitrary client-supplied price IDs (`price_hacker_1_rupee` -> HTTP `400`).

---

## 3. Webhook Delivery and Signature Verification

| Test Case | Expected Behavior | Actual Verified Result | Status |
|---|---|---|---|
| Invalid `stripe-signature` header (`POST /api/stripe/webhook`) | Rejected with HTTP `400` | Returned HTTP `400` (`No signatures found matching the expected signature`) | **PASS** |
| Valid Stripe CLI signature probe (`evt_sig_probe_...`) | Accepted HTTP `200`, `livemode: false` | Returned HTTP `200 {"received":true,"duplicate":false}` persisted in `stripe_webhook_events` | **PASS** |
| Real Checkout / Invoice / PaymentIntent / Refund webhook delivery via `stripe listen` | Signed Stripe events persisted & reconciled | `25+` real Stripe events recorded in `stripe_webhook_events` (`livemode: false`) | **PASS** |
| Duplicate event idempotency (`evt_1Ul7qjEP92smXCwYZgaJYqVp`, `evt_1Ul7qkEP92smXCwYI9pHCjhR`, `evt_1Ul7sREP92smXCwYGAYeOQn1`, `charge.refunded`) | Ignored cleanly without double-writing payments or double-awarding/reversing points | All replays returned HTTP `200 {"received":true,"duplicate":true}`; 0 duplicate payments/points | **PASS** |
| Outdated API snapshot / FK bugs surfaced & fixed during first checkout pass | Subscription & invoice snapshot fields reconcile cleanly | Fixed 2 defects caught during Checkout 1 (`subscriptions_stripe_price_id_fkey` canonical mapping in `services/subscriptionService.js` + Stripe `--all-snapshot` invoice/sub extractors in `services/webhookService.js`), then replayed failed `evt_1Ul7qjEP92smXCwYZgaJYqVp` (`200`) to reconcile cleanly | **PASS** |

---

## 4. Subscription Testing Results (`donor.staging@fundora-staging.test`)

1. **Scout ₹499 Monthly Checkout (`cs_test_a02v9uoPNi3v2FZUrV5t5bj0hALFhSbb4f6eHJCMY8slOKlzIP4EcNHlIU`):**
   - Payment persisted: `0c17e5a7-b4e3-4ae7-995f-efddc1087e4d` (`amount: 499`, `currency: "inr"`, `payment_type: "subscription"`, `status: "succeeded"`, `is_mock: false`, `stripe_livemode: false`, `stripe_invoice_id: "in_1Ul7qgEP92smXCwYDyYo36zl"`, Stripe hosted invoice & PDF URLs stored). **PASS**
   - Subscription synced (`331c9768-48c9-4337-ad39-7ba3f2b7a595`): `plan_type: "scout"`, `status: "active"`, `card_brand: "visa"`, `card_last4: "4242"`, `stripe_subscription_id: "sub_1Ul7qgEP92smXCwY6pSHMeh6"`. **PASS**
2. **Cancel Subscription (`POST /api/stripe/cancel`):**
   - HTTP `200`; Stripe `sub_1Ul7qgEP92smXCwY6pSHMeh6` updated to `cancel_at_period_end: true`; staging DB `subscriptions.status = "canceled"`. **PASS**
3. **Reactivate Subscription (`POST /api/stripe/reactivate`):**
   - HTTP `200`; Stripe `sub_1Ul7qgEP92smXCwY6pSHMeh6` updated to `cancel_at_period_end: false`; staging DB `subscriptions.status = "active"`. **PASS**
4. **Renewal Processing (Real Stripe Test Clock +32 Days):**
   - Real cycle-2 renewal invoice `in_1Ul7yFEP92smXCwYnOH4Oxqq` automatically generated and paid (`status: "succeeded"`, `amount: 499`, `stripe_livemode: false`), awarding `+5` recurring Impact Score points per billing cycle. **PASS**
5. **Failed Payment Handling (`pm_card_chargeDeclined`):**
   - Declined card PaymentIntent `pi_3Ul7y1EP92smXCwY1gH9Bvvu` triggered Stripe webhook -> persisted `87dfe409-f5cd-44bf-91aa-00f18508b7f6` with `status: "failed"`, `stripe_livemode: false`, and **0 Impact Score points awarded**. **PASS**
6. **Billing History Retrieval:**
   - Authenticated `donor.staging` client read all 5 payment records (initial ₹499, refunded ₹500 donation, failed ₹500 attempt, Test Clock renewal ₹499 invoices) ordered descending with distinct `status`, `payment_type`, `stripe_livemode`, and hosted receipt URLs. **PASS**

---

## 5. One-Time Donation Results (`₹500` to Acres of Green)

- **Checkout Session:** `cs_test_a0DnSQepPLa53StFVFftLplpCTzaPZx1Tk7Q30btRUpdxinRWbHZKmGcIy` (`pi_3Ul7rlEP92smXCwY0tqGnUVM`)
- **Persisted Payment Record (`68853c01-fc79-4e3e-9fd7-a042bbb60f37`):**
  - `amount: 500`, `currency: "inr"`, `payment_type: "one_time_donation"`, `charity_id: "ba1a2c35-60da-46b7-9da9-297f56187b75"` (`Acres of Green`), `status: "succeeded"`, `verified_source: "stripe_webhook"`, `is_mock: false`, `stripe_livemode: false`, receipt link `/dashboard/billing/invoice?payment_id=donation_cs_test_...`. **PASS**
- **Distribution Tracking (`937cc991-95ef-45b3-a75e-6bc723a42400`):**
  - Created transparently with `distribution_status: "pending_settlement"`, `settlement_mode: "manual_admin_record"`, `amount: 500`, `allocated_percentage: 100` (not falsely marked completed/transferred). **PASS**
- **Impact Score:** Awarded **`+5` donation points** in `scores` (`source_reference: "payment:68853c01-..."`). **PASS**

---

## 6. Impact Score Awards & Partial / Full Refund Results

| Step | Action / Stripe Event | Payment State | Ledger & Score Impact | Distribution State | Result |
|---|---|---|---|---|---|
| 1 | Scout recurring cycle 1 paid | `amount: 499`, `succeeded` | `recurring_points: 0 -> 5` | Pending / deferred | **PASS** |
| 2 | Test Clock Scout cycles (2 invoices) | `499` x 2 `succeeded` | `recurring_points: 5 -> 15` | N/A | **PASS** |
| 3 | ₹500 one-time donation settled | `amount: 500`, `succeeded` | `donation_points: 0 -> 5` | `pending_settlement` (`₹500`) | **PASS** |
| 4 | **₹200 Partial Refund** (`re_3Ul7rlEP92smXCwY004a8FX2` + Sign-off rerun `re_3Ul8PbEP92smXCwY0EJKMduD`) | `status: partially_refunded`, `refunded_amount: 200`, **net `₹300`** | `donation_points: 5 -> 3` (reversal row `-2`), duplicate `charge.refunded` replay ignored (`dup=true`, stayed `3`) | Adjusted proportionally to **`₹300`** *(Root cause resolved in `services/webhookService.js`: Impact reversal & `charity_distributions` update now execute before `payments.status` flips to `partially_refunded`; sign-off rerun passed immediately with `distAmt=300` on first read)* | **PASS** |
| 5 | **₹300 Remaining Full Refund** (`re_3Ul7rlEP92smXCwY0uYfHX9K`) | `status: refunded`, `refunded_amount: 500`, **net `₹0`** | Original `+5` row marked `activity_status='reversed'`, auditable `-2` and `-3` reversal entries preserved (`sum=-5`), `donation_points: 3 -> 0` | `distribution_status: "cancelled"` (`Notes: Cancelled due to full payment refund.`) | **PASS** |
| 6 | **Donor Final Summary (`2026-12`)** | Exact net reconciliation | `{ donation_points: 0, recurring_points: 15, volunteering_points: 0, referral_points: 0, sharing_points: 2, total_points: 17 }` (`14` immutable ledger rows) | Accurate | **PASS** |

---

### Recurring Billing Cycle Audit (`donor.staging` — Period `2026-12`)

Verified directly against `public.payments` and `public.scores` (`activity_type = 'recurring_giving'`):
- Exact qualifying cycles settled: **3** (`15` total points; `25`-pt cap enforced cleanly at `15/25`).
  1. Payment `0c17e5a7-b4e3-4ae7-995f-efddc1087e4d` / Invoice `in_1Ul7qgEP92smXCwYDyYo36zl` -> Ledger `808c837e-e428-4d09-b44e-3314c6285e50` (`+5`, `stripe_livemode: false`, `period_month: "2026-12"`).
  2. Payment `98ff42a7-c460-4f50-a966-5b8ed9493542` / Invoice `in_1Ul7y6EP92smXCwYC0HeyDsU` (Test Clock cycle 1) -> Ledger `7857bccd-78f1-48c2-abaf-a05de1c9b3a6` (`+5`, `stripe_livemode: false`, `period_month: "2026-12"`).
  3. Payment `4cdc0c33-7dcd-4fd0-b9dd-1aed32b6f22e` / Invoice `in_1Ul7yFEP92smXCwYnOH4Oxqq` (Test Clock cycle 2, +32 days) -> Ledger `ecfc4b54-c561-4ae9-b102-b21538e6c8e5` (`+5`, `stripe_livemode: false`, `period_month: "2026-12"`).
- **Period Consistency**: `awardPaymentImpactPoints` assigns `period_month` using `payments.created_at` (actual UTC webhook insertion timestamp converted to `Asia/Kolkata`) rather than Stripe Test Clock's simulated invoice timestamp, ensuring zero future-month ledger corruption and zero duplicate invoice awards (`uniqueSources.size === 3`).

---

## 7. Paid Referral Qualification Results (`donor2` -> `donor1`)

| Step | Expected Behavior | Actual Verified Result | Status |
|---|---|---|---|
| Pre-payment state (`referrals: bb31685f-...`) | `status='pending'`, `donor1 referral_points=0` | Confirmed `status='pending'`, `referral_points=0` | **PASS** |
| `donor2` completes qualifying ₹500 Checkout (`cs_test_a08dMTUFd3eBJOqxiFTkGnafCfI5kxjiByQD0OulHm0W5xd4xpwmJb9doO`) | `referrals` updates to `'rewarded'`; `donor1` receives `+10` referral pts | `status='rewarded'`, `qualifying_payment_id='d32b5177-...'`, `donor1 referral_points: 0 -> 10` (`78ae9abb-...`), `donor2 donation_points: 0 -> 5` | **PASS** |
| Replay `evt_1Ul7sREP92smXCwYGAYeOQn1` | Blocked as duplicate (`0` extra points) | Returned `duplicate: true`; `donor1 referral_points` stayed `10` | **PASS** |
| Full ₹500 refund on `donor2` qualifying payment (`re_3Ul7sPEP92smXCwY1uKixoJI`) | `donor2` payment `refunded`, `donor2 donation_points: 5 -> 0`, `referrals.status='reversed'`, `donor1 referral_points: 10 -> 0` | `referrals.status='reversed'`, `donor1 referral_points=0`, `donor2 donation_points=0` | **PASS** |

---

## 8. Database Migration & Payment Security Verification

- **Migration `20261210000000_payments_stripe_livemode.sql`:**
  - Verified non-destructive (`ADD COLUMN IF NOT EXISTS stripe_livemode boolean`), dry-ran with `--skip-vault`, applied strictly to `Fundora-Staging` (`wdaergsaridjapfqxrdh`), and verified all **22/22** migrations synchronized via `supabase migration list --remote`.
- **Payment Security & Sandbox Isolation Checks:**
  - Client price tampering (`price_hacker_1_rupee`) and below-minimum amount tampering (`amount: 1`): both blocked HTTP `400`.
  - `/api/stripe/mock-complete` while Stripe keys active: blocked HTTP `403`.
  - Authenticated donor `subscriptions` tampering on live Scout subscription: `UPDATE` (`plan_type: 'builder'`) returned `0` rows; `INSERT` blocked with `42501` RLS violation.
  - Admin stats isolation (`GET /api/admin/stats`): **`verifiedCollectedInr === 0`** (all 6 sandbox payments `stripe_livemode === false` excluded from real collected money; reported separately under `sandboxCollectedInr: 1497`, `sandboxPaymentsCount: 6`).
  - ML PayloadMapper (`lib/ml/payloadMapper.js`): excluded all `stripe_livemode: false` payments (`donations: []`, `0` fabricated inputs).
  - Live-mode Impact Score guard (`awardPaymentImpactPoints` with `VERCEL_ENV="production"`): rejected `stripe_livemode: false` payment (`eligible: false`, `reason: "sandbox_payment_in_live_environment"`).

---

## 9. Files Created / Modified

| File | Change | Summary |
|---|---|---|
| `supabase/migrations/20261210000000_payments_stripe_livemode.sql` | Created & Applied to Staging | Adds nullable `stripe_livemode boolean` + index on `public.payments` |
| `lib/plans.js` | Modified | Added `resolveStripeCheckoutPriceId()` for server-approved `STRIPE_PRICE_*` enforcement |
| `app/api/stripe/checkout/route.js` | Modified | Enforces `resolveStripeCheckoutPriceId()` so browser never passes arbitrary Stripe price IDs |
| `services/subscriptionService.js` | Modified | Resolves real Stripe `price_1...` IDs to canonical `subscription_plans` keys (`subscriptions_stripe_price_id_fkey`) |
| `services/webhookService.js` | Modified | Persists `stripe_livemode: Boolean(event.livemode)` and adds Stripe `--all-snapshot` invoice/sub field extractors |
| `lib/payments.js` | Modified | Strictly requires `stripe_livemode === true` in `isVerifiedLiveFinancialContribution()` and adds `isUnclassifiedHistoricalPayment()` |
| `services/webhookService.js` | Modified | Reorders `charge.refunded` to reconcile Impact Score & `charity_distributions` before finalizing `payments` (with error throws for safe retry), and blocks live-prod distribution creation for sandbox events |
| `app/api/admin/distributions/[id]/route.js` | Modified | Selects `stripe_livemode` and rejects sandbox/unclassified payments from manual settlement in live production |
| `lib/ml/payloadMapper.js` | Modified | Excludes `stripe_livemode === false`, explicit `null` historical records, and unnormalized foreign-currency payments from ML features |
| `scratch/verify_signoff_fixes.mjs` | Created | Hermetic sign-off test (`5/5 PASS`: refund ordering/retry, NULL/sandbox classification, prod settlement guard, fail-closed `ML_API_KEY`) |
| `scratch/verify_stripe_refund_race_staging.mjs` | Created | Live Stripe Sandbox + `Fundora-Staging` verification for Tasks 1–4 (`re_3Ul8PbEP92smXCwY0EJKMduD` / `re_3Ul8PbEP92smXCwY0uy4XS9S` passed) |
| `app/api/admin/stats/route.js` | Modified | Excludes `stripe_livemode === false` from `verifiedCollectedInr`; reports `sandboxCollectedInr` / `sandboxPaymentsCount` |
| `lib/ml/payloadMapper.js` | Modified | Excludes `stripe_livemode === false` sandbox payments from ML campaign revenue features |
| `services/impactEngineService.js` | Modified | Prevents `stripe_livemode === false` payments from awarding points in production/live Stripe mode |
| `scratch/run_stripe_sandbox_e2e.mjs` | Created | Live Stripe Sandbox E2E verification script (subscription, cancel/reactivate, renewal, decline, partial/full refunds, referral reversal, sandbox isolation) |
| `scratch/stripe_sandbox_e2e_results.json` | Created | JSON verification output log |
| `STRIPE_STAGING_VERIFICATION_REPORT.md` | Created | This verification report |

---

## 10. Regression, Lint & Build Results

| Suite / Command | Result | Scope / Mode |
|---|---|---|
| Initial Stripe Sandbox E2E Run (`scratch/run_stripe_sandbox_e2e.mjs`) | **10 PASS, 1 pre-fix polling race (`distAmt`)** | Real Stripe Sandbox + `stripe listen` + `Fundora-Staging` |
| **Post-Fix Live Staging & Sandbox Sign-off (`scratch/verify_stripe_refund_race_staging.mjs`)** | **5/5 PASS** (Tasks 1–4: recurring 3 cycles, partial refund immediate `distAmt=300`, full refund `cancelled`, stats `0` live INR, `/api/ml/viability` `401/403/200`) | Real Stripe Sandbox API + `Fundora-Staging` + Live Next.js & FastAPI |
| **Sign-Off Fix Unit Contracts (`scratch/verify_signoff_fixes.mjs`)** | **5/5 PASS** (Classification, ML filter, prod settlement block, interrupted webhook retry, fail-closed `ML_API_KEY`) | Hermetic Mocks |
| Python FastAPI Hardened Suite (`ml/api/test_api.py`) | **22/22 PASS** (including `test_21` API key & `test_22` production `503` fail-closed) | FastAPI `TestClient` + 56-Feature Model |
| `npm run lint` | **PASS** (`0` errors, `8` existing warnings) | Workspace ESLint |
| `npm run build` | **PASS** (compiled in `12.1s`, `33/33` pages generated) | Next.js 16.2.9 Turbopack production build |

*(Note: An initial `npm run build` failed transiently on `next/font/google` due to concurrent `.next` activity; the clean rerun passed with exit code `0`.)*

---

## 11. Remaining Blockers & Demonstration Readiness

- **Remaining Before Production Deployment (Not Blocking Local/Staging Viva Demo):**
  1. Original production Supabase database still requires controlled promotion of pending migrations (`20261207000000`, `20261208000000`, `20261209000000`, `20261210000000`) when explicitly approved for production cutover.
  2. Configure real Stripe Live/Test endpoint secrets, `ML_API_KEY`, and hosted FastAPI URL in Vercel environment variables prior to cloud deployment.
  3. Complete manual interactive Chrome walkthrough across UI tabs if Chrome remote debugging was unavailable.
- **Final Demonstration Readiness:** **Ready for Complete Staging & Stripe Sandbox Demonstration.** All Objective 1 billing/subscription/allocation/donation flows, Objective 2 Impact Score rules/caps/concurrency/reversals/referrals/sharing, and Objective 3 FastAPI 56-feature ML viability & research gating are implemented and verified end-to-end against `Fundora-Staging` and live Stripe Sandbox webhooks.
