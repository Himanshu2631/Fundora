# Fundora — Final Setup & Deployment Checklist

Use this checklist to complete manual database, payment, ML service, and hosting setup before live testing or deployment. **Never commit real secret values to Git.**

---

## 1. Apply Supabase Migrations (In Chronological Order)

Ensure all baseline migrations (`20260620000000_init.sql` through `20260922000000_assessment_history_index.sql`) are already applied, then execute the Objective 1–2 migrations in order via Supabase CLI (`--skip-vault`) or SQL Editor.  
*(Note: All **22/22** migrations are already applied and verified on **Fundora-Staging** (`wdaergsaridjapfqxrdh`). Do not touch the original production database without explicit cutover approval.)*

1. **Objective 1 hardening migration**:
   - File: `supabase/migrations/20261207000000_objective1_complete.sql`
   - Adds profile role/status protection trigger (`guard_profile_privileged_columns`), payment types/refund/mock flags (`is_mock`, `verified_source`), `stripe_webhook_events`, `charity_distributions`, and restricts `campaign_viability_assessments` SELECT RLS to admins.
2. **Objective 2 Impact Score migration**:
   - File: `supabase/migrations/20261208000000_objective2_impact_score.sql`
   - Upgrades `public.scores` into an immutable ledger (`idempotency_key`, triggers, user SELECT-only RLS), creates `impact_monthly_summaries`, `volunteer_submissions`, `referrals`, `campaign_shares`, and installs concurrency-safe PL/pgSQL RPCs (`award_impact_points`, `reverse_impact_points`, `recalculate_user_impact_totals`).
3. **Subscription RLS hardening migration**:
   - File: `supabase/migrations/20261209000000_subscriptions_rls_hardening.sql`
   - Drops legacy permissive client `INSERT`/`UPDATE` policies on `public.subscriptions` so only trusted server routes (`cancel`/`reactivate`) and webhooks mutate billing records.
4. **Stripe Livemode classification migration**:
   - File: `supabase/migrations/20261210000000_payments_stripe_livemode.sql`
   - Adds nullable `stripe_livemode boolean` on `public.payments` (`true` = verified live Stripe, `false` = sandbox, `NULL` = unclassified historical record).
5. Verify schema & RPCs in Supabase SQL Editor:
   - Confirm `award_impact_points` and `reverse_impact_points` exist under `public` functions.
   - Verify a regular authenticated user cannot directly insert into `public.scores`, insert into `public.subscriptions`, or update `profiles.role`.

---

## 2. Configure Environment Variables

### A. Next.js Application (`.env.local` locally & Vercel Project Settings in production)

| Variable | Purpose | Scope |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL | Client + Server |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase anon/publishable key | Client + Server |
| `SUPABASE_SERVICE_ROLE_KEY` | Trusted server-side Supabase key (required for webhooks, cron, public assessment read-then-redact, and atomic RPC calls) | **Server only** |
| `STRIPE_SECRET_KEY` | Stripe Test/Live secret key (`sk_test_...` for test mode) | **Server only** |
| `STRIPE_WEBHOOK_SECRET` | Stripe signing secret (`whsec_...`) | **Server only** |
| `RESEND_API_KEY` | Resend email dispatch API key (`re_...`); keep `EMAIL_MOCK_MODE=true` for automated tests | **Server only** |
| `EMAIL_FROM` | Verified sender address (e.g., `Sahayata <noreply@yourdomain.com>`) | **Server only** |
| `ML_API_URL` | FastAPI base URL (`http://127.0.0.1:8000` locally, or hosted HTTPS URL in Vercel) | **Server only** |
| `ML_API_KEY` | Strong shared secret forwarded via `X-ML-API-Key` header to FastAPI (**required / fails closed in production**) | **Server only** |
| `CRON_SECRET` | Secret token protecting `/api/cron/viability-assessment` | **Server only** |
| `ML_ASSESSMENT_BATCH_SIZE` | Scheduled batch limit (default `25`) | **Server only** |
| `ML_ASSESSMENT_MAX_RETRIES` | Retry bound for transient FastAPI/DB failures (default `2`) | **Server only** |
| `IMPACT_FX_RATES_JSON` | Optional JSON map overriding INR conversion rates (e.g., `{"usd":83.5}`) | **Server only** |

### B. FastAPI ML Service (`ml/api/main.py` host environment)

| Variable | Purpose |
|---|---|
| `PYTHONPATH` | Set to `.` (repository root) |
| `HOST` | `127.0.0.1` locally or `0.0.0.0` in cloud containers |
| `PORT` | `8000` locally or platform-assigned `$PORT` |
| `ALLOWED_ORIGINS` | Comma-separated origin list (e.g., `https://your-app.vercel.app,http://localhost:3000`) |
| `ML_API_KEY` | Strong shared secret matching Vercel's `ML_API_KEY` env var (**required / fails closed `503` in production**) |

---

## 3. Create / Verify an Administrator Account

1. Register a standard account via `/signup` (or create a user in Supabase Auth Dashboard).
2. Promote that user to `admin` directly in the **Supabase SQL Editor** (browser/client APIs block self-promotion):
   ```sql
   UPDATE public.profiles
   SET role = 'admin'
   WHERE email = 'your-admin@example.com';
   ```
3. Log in at `/admin-login` and verify `/admin/dashboard`, `/admin/participation`, `/admin/allocations`, and `/admin/payments` load without `403`.

---

## 4. Configure Stripe Test Mode & Webhooks

1. In Stripe Dashboard (**Test mode**):
   - Create recurring prices matching `lib/plans.js`:
     - Eco Scout: ₹499/mo (`price_scout_monthly` or set `STRIPE_PRICE_SCOUT_MONTHLY`), ₹4,788/yr
     - Global Advocate: ₹1,299/mo (`price_advocate_monthly` or `STRIPE_PRICE_ADVOCATE_MONTHLY`), ₹11,988/yr
     - Legacy Builder: ₹4,999/mo (`price_builder_monthly` or `STRIPE_PRICE_BUILDER_MONTHLY`), ₹47,988/yr
2. Register webhook endpoint URL:
   - Local testing via Stripe CLI: `stripe listen --forward-to http://127.0.0.1:3000/api/stripe/webhook`
   - Hosted production/staging: `https://your-app.vercel.app/api/stripe/webhook`
3. Subscribe the webhook endpoint to:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded`
   - `checkout.session.async_payment_failed`
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
   - `invoice.payment_succeeded`
   - `invoice.payment_failed`
   - `invoice.finalized`
   - `charge.refunded`

---

## 5. Start Local FastAPI & Next.js Services

1. **Install Python dependencies & start FastAPI** (requires Python 3.10+ and ~250 MB RAM; model artifacts reside in `ml/models/artifacts/`):
   ```bash
   pip install -r ml/requirements.txt
   python -m uvicorn ml.api.main:app --host 127.0.0.1 --port 8000
   ```
2. Verify FastAPI health & readiness:
   ```bash
   curl http://127.0.0.1:8000/health
   curl http://127.0.0.1:8000/status
   ```
3. **Start Next.js application**:
   ```bash
   npm install
   npm run dev
   ```

---

## 6. Manual End-to-End Verification Flows

1. **Five Participation Workflows**:
   - **One-Time Donation**: Donate via `/dashboard/charity` with Stripe Test Mode card (`4242...`) → verify ledger `+1 pt / ₹100` (cap `30/mo`) on `/dashboard/scores`. Issue test refund in Stripe → verify reversal entry deducts points cleanly. Confirm mock test payments earn `0` pts.
   - **Recurring Giving**: Subscribe via `/pricing` or `/dashboard/subscription` → verify `+5 pts` on settled `invoice.payment_succeeded` (`max 25/mo`; holding active plan without invoice earns `0`).
   - **Volunteering**: Submit hours at `/dashboard/scores` (`Pending`, `0` pts) → sign in at `/admin/participation` → approve (`+5 pts/hr`, cap `20/mo`) → test `Revoke Points` to verify negative reversal row.
   - **Referrals**: Copy personal `/signup?ref=FDR-...` link → register second account with a distinct email → complete verified payment → verify referrer earns `+10` on 1st referral and `+5` partial cap on 2nd referral (`max 15/mo`).
   - **Sharing**: Generate tracked link (`/causes/<charityId>?share=<token>`) on `/dashboard/charity` → verify opening while logged in as sharer does not award points → open in an incognito browser → verify `+1 pt` (max `10/mo`) credits once and refreshes/replays award `0`.
2. **ML Viability Predictions & Research Gating**:
   - As an unauthenticated user or standard donor, view `/dashboard/charity` → confirm zero experimental viability scores, risk probabilities, or SHAP factors are displayed.
   - As Admin, open `/admin/dashboard` or `/admin/assessments/[id]` (or trigger `POST /api/ml/viability` / `/api/cron/viability-assessment` with `Authorization: Bearer <CRON_SECRET>`) → confirm calibrated score (`0–100`), risk level, top SHAP factors, `"External Crowdfunding Viability Benchmark (GoFundMe Reference)"` label, and `attribution_audit` appear cleanly.

---

## 7. Prepare Vercel & FastAPI Production Deployment

1. **Deploy FastAPI first** (Render, Railway, or Google Cloud Run using `ml/Dockerfile` or `uvicorn ml.api.main:app --host 0.0.0.0 --port $PORT --workers 1`, keeping `ml/models/artifacts/*.joblib` bundled).
2. Copy the FastAPI HTTPS URL and shared `ML_API_KEY` (generated randomly and never stored in Git) into **Vercel Project Settings > Environment Variables**.
3. Verify `vercel.json` cron (`0 0 * * *` -> `/api/cron/viability-assessment`) has matching `CRON_SECRET` set in Vercel.
4. Set all Stripe, Supabase, and Resend keys in Vercel (`Production` / `Preview`), confirm `ML_API_KEY` and live Stripe keys (`sk_live_` / `whsec_`) are configured before production cutover, run `npm run build`, and verify health probes after deploy.
