# Fundora / Sahayata — Hosted Environment Configuration Matrix

**Audit Date:** 2026-12-14  
**Scope:** Complete inventory of every `process.env` variable referenced in the repository, plus Vercel Supabase integration variables.  
**Note:** No secret values are included; only sanitized fingerprints, key prefixes, and statuses are reported.

---

## 1. Supabase Variables

| Variable | Referenced In | Required | Side | Class | Expected Value (`hosted_sandbox`) | Local `.env.local` Status | Hosted / Conflict Audit | Action Required |
|---|---|---:|---|---|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `lib/supabase-credentials.js`, `lib/runtimeMode.js` | Required | Browser + Server | Config | `https://wdaergsaridjapfqxrdh.supabase.co` | Present (`wdaergsaridjapfqxrdh.supabase.co`) | Hosted chunk confirmed `wdaergsaridjapfqxrdh.supabase.co` | None |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `lib/supabase-credentials.js` | Optional (if Publishable valid) | Browser + Server | Config (Public Key) | `Fundora-Staging` anon/publishable key | Omitted locally | Hosted chunk confirmed `sb_publishable_x...D521b3` (`sha256_8=8c1eef25`, valid) | Keep; code now prioritizes this over stale Publishable |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | `lib/supabase-credentials.js`, `deployment.manifest.json` | Optional (if Anon valid) | Browser + Server | Config (Public Key) | `Fundora-Staging` publishable key | Present (`sb_publishable_x...D521b3`, HTTP `200`) | **CONFLICT:** Hosted chunk had stale `sb_publishable_n...6NWU6_` (`sha256_8=4290a03c`), causing HTTP `401 Invalid API key` | Update in Vercel to `Fundora-Staging` key (`sb_publishable_x...D521b3`) or remove stale key |
| `SUPABASE_SERVICE_ROLE_KEY` | `lib/supabase-admin.js`, `deployment.manifest.json` | Required | Server only | **Secret** | `Fundora-Staging` secret/service key | Present (`sb_secret_2eRW...USKK8n`, HTTP `200`) | Confirm matches `wdaergsaridjapfqxrdh` secret key in Vercel | Verify in Vercel |
| `SUPABASE_SECRET_KEY` | `lib/supabase-admin.js` (secondary fallback) | Optional | Server only | **Secret** | Same as service key or unset | Omitted | Could override if integration-managed — `SUPABASE_SERVICE_ROLE_KEY` takes precedence | Remove stale old-project value in Vercel if present |
| `SUPABASE_URL` | Not used in app runtime | Unused | N/A | Config | Unset or staging URL | Omitted | Integration-managed leftover if from old project | Remove or align with `wdaergsaridjapfqxrdh` in Vercel |
| `SUPABASE_ANON_KEY` | Not used in app runtime | Unused | N/A | Config | Unset or staging key | Omitted | Integration-managed leftover if from old project | Remove stale old-project value in Vercel |

## 2. Integration-Managed Database Variables

Searched entire codebase: **zero runtime JS or Python modules import or read any of these variables**. All DB access runs over Supabase HTTPS REST/Auth/RPC using `NEXT_PUBLIC_SUPABASE_URL`.

| Variable | Referenced In | Used At Runtime? | Conflict Risk | Action Required |
|---|---|---|---|---|
| `POSTGRES_URL`, `POSTGRES_PRISMA_URL`, `POSTGRES_URL_NON_POOLING`, `POSTGRES_PASSWORD`, `POSTGRES_USER`, `POSTGRES_HOST`, `POSTGRES_DATABASE`, `DATABASE_URL`, `DIRECT_URL` | None | **No** (`0` code references) | High operational confusion if still pointing to old production DB | Unlink old Supabase Vercel integration / remove stale `POSTGRES_*` vars after backing up |

## 3. Stripe Sandbox Variables

| Variable | Referenced In | Required | Side | Class | Expected Value (`hosted_sandbox`) | Local `.env.local` Status | Hosted / Conflict Audit | Action Required |
|---|---|---|---|---|---|---|---|---|
| `STRIPE_SECRET_KEY` | `lib/stripe.js`, `lib/runtimeMode.js` | Required | Server only | **Secret** | `sk_test_*` (`Sahayata sandbox`, `acct_1Ul7GYEP92smXCwY`) | Present (`sk_test_51Ul7G...TbcXHx`) | Hosted `/api/stripe/config` returned `{"isMock":false}` | Ensure matches `sk_test_51Ul7G...` in Vercel |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Client checkout config / manifest | Required | Browser + Server | Config | `pk_test_*` (`Sahayata sandbox`) | Present (`pk_test_51Ul7G...YvcR7p`) | Must belong to `acct_1Ul7GYEP92smXCwY` | Verify in Vercel |
| `STRIPE_WEBHOOK_SECRET` | `app/api/stripe/webhook/route.js` | Required | Server only | **Secret** | Signing secret of **`we_1UmYb9EP92smXCwYBX4G2AUd`** (`https://fundoraa.vercel.app/api/stripe/webhook`), NOT local CLI secret | Present (CLI secret; had outer whitespace, fixed `.trim()` in route) | Webhook `we_1UmYb9EP92smXCwYBX4G2AUd` exists on `acct_1Ul7GYEP92smXCwY` **but is missing 9 required events** | Update webhook events + confirm Vercel holds hosted `whsec_*` secret |
| `STRIPE_PRICE_SCOUT_MONTHLY` | `lib/plans.js` | Required | Server only | Config | `price_1Ul7RzEP92smXCwYp04O9Xkg` (₹499/mo INR) | Verified active (`49900` INR) | Verify identical in Vercel | Verify in Vercel |
| `STRIPE_PRICE_ADVOCATE_MONTHLY` | `lib/plans.js` | Required | Server only | Config | `price_1Ul7S0EP92smXCwY4XChH4us` (₹1,299/mo INR) | Verified active (`129900` INR) | Verify identical in Vercel | Verify in Vercel |
| `STRIPE_PRICE_BUILDER_MONTHLY` | `lib/plans.js` | Required | Server only | Config | `price_1Ul7S1EP92smXCwYNBwEYO4K` (₹4,999/mo INR) | Verified active (`499900` INR) | Verify identical in Vercel | Verify in Vercel |
| `STRIPE_PRICE_*_YEARLY` | `lib/plans.js` | Optional | Server only | Config | Optional yearly test price IDs | Omitted | Monthly plans active and sufficient | Optional |

## 4. Machine Learning (Next.js Server + Render FastAPI) Variables

| Variable | Referenced In | Required | Side | Class | Expected Value | Local Status | Hosted Audit | Action Required |
|---|---|---|---|---|---|---|---|---|
| `ML_API_URL` | `lib/ml/fastapi.js` | Required | Server only | Config | HTTPS Render service URL (`https://<service>.onrender.com`) | `http://127.0.0.1:8000` | Unknown from repo; must be set on Vercel | Set to live Render HTTPS URL on Vercel & verify |
| `ML_API_KEY` | `lib/ml/fastapi.js`, `ml/api/dependencies.py` | Required (`hosted_sandbox`) | Server only (Vercel + Render) | **Secret** | Shared strong random secret matching Render `ML_API_KEY` | Present (`len=64`, `sha256_8=240955c6`) | Must match identically between Vercel and Render | Confirm identical value on Vercel & Render |
| `ML_REQUIRE_API_KEY` | `lib/runtimeMode.js`, `ml/api/dependencies.py` | Required on Render (`true`) | Server only | Config | `true` | Implicit via `ENVIRONMENT=production` in Dockerfile.ml | Forced `true` in `Dockerfile.ml` and `hosted_sandbox` | Keep `true` |
| `ML_REQUEST_TIMEOUT_MS` | `lib/ml/fastapi.js` | Optional | Server only | Config | Default `65000` ms for HTTPS (range `5000..90000`) | Default | Supports Render cold start within `maxDuration=120` | Measure cold start on Render |
| `ACTIVE_MODEL_BUNDLE` | `ml/api/config.py`, `Dockerfile.ml` | Required (Render) | Render server only | Config | `xgboost_mdcc_48h_v1` | `xgboost_mdcc_48h_v1` | Default in `Dockerfile.ml` | Confirm `/status` on Render reports `xgboost_mdcc_48h_v1` |
| `ENVIRONMENT` | `ml/api/dependencies.py`, `Dockerfile.ml` | Required (Render) | Render server only | Config | `production` | Local tests override | Default `production` in `Dockerfile.ml` | Keep `production` on Render |
| `ALLOWED_ORIGINS` | `ml/api/config.py`, `ml/api/main.py` | Required (Render) | Render server only | Config | `https://fundoraa.vercel.app` | Default local | Prevents unintended browser CORS origins | Set `ALLOWED_ORIGINS=https://fundoraa.vercel.app` on Render |
| `HOST` / `PORT` | `ml/api/config.py`, `Dockerfile.ml` | Render managed | Render server only | Config | `0.0.0.0` / Render `$PORT` (default `8000`) | `127.0.0.1` / `8000` | `Dockerfile.ml` binds `0.0.0.0 --port ${PORT:-8000}` | Managed automatically by Render |
| `ML_CURRENCY_POLICY` | `lib/ml/currencyPolicy.js` | Optional | Server only | Config | `fx_convert_with_disclosure` (default) or `strict_usd_only` | Default | Explicit research demo INR FX vs strict USD | Verify intended demo policy on Vercel |
| `ML_INR_TO_USD_RATE` | `lib/ml/currencyPolicy.js` | Optional | Server only | Config | `0.0118` (sandbox/research ref `2026-12-01`) | Default `0.0118` | Restricted to sandbox/research fixtures | Keep default or omit in non-fixture prod |
| `ML_FX_RATE_SOURCE`, `ML_FX_RATE_AS_OF` | `lib/ml/currencyPolicy.js` | Optional | Server only | Config | `illustrative_academic_demo_inr_usd_fixed` / `2026-12-01` | Defaults | Emits transparent attribution warnings | Defaults accurate |
| `ML_ALLOW_STATIC_INR_RATE_IN_PRODUCTION` | `lib/ml/currencyPolicy.js` | Optional (keep unset/`false`) | Server only | Config | `false` / unset | Unset | Guards real production INR from static rate | Keep unset |
| `ML_ASSESSMENT_BATCH_SIZE`, `ML_ASSESSMENT_MAX_RETRIES` | `lib/ml/assessmentScheduler.js` | Optional | Server only | Config | `25` / `2` | `25` / `2` | Bounded execution under Vercel Cron timeout | Set or use defaults |

## 5. Application, Runtime Mode, Email & Scheduler Variables

| Variable | Referenced In | Required | Side | Class | Expected Value (`hosted_sandbox`) | Local `.env.local` Status | Hosted Audit | Action Required |
|---|---|---|---|---|---|---|---|---|
| `FUNDORA_RUNTIME_MODE` | `lib/runtimeMode.js` | **Required on Vercel** | Server only | Config | **`hosted_sandbox`** (MUST NOT default to `real_production` on `VERCEL_ENV=production`) | Omitted (`local_sandbox`) | **CRITICAL:** If omitted on Vercel, `VERCEL_ENV === "production"` selects `real_production`, which rejects `sk_test_` Stripe keys! | Confirm `FUNDORA_RUNTIME_MODE=hosted_sandbox` (and/or `FUNDORA_HOSTED_SANDBOX=true`) on Vercel |
| `FUNDORA_HOSTED_SANDBOX` | `lib/runtimeMode.js` | Optional (`true`) | Server only | Config | `true` | Omitted | Redundant safety flag alongside `FUNDORA_RUNTIME_MODE` | Recommended `true` on Vercel |
| `EMAIL_MOCK_MODE` | `lib/email.js`, `lib/runtimeMode.js` | **Required (`true`)** | Server only | Config | `true` | `true` | Also forced `true` by `hosted_sandbox` policy | Confirm `EMAIL_MOCK_MODE=true` on Vercel |
| `RESEND_API_KEY`, `EMAIL_FROM` | `lib/email.js` | Optional when `EMAIL_MOCK_MODE=true` | Server only | **Secret** / Config | Sandbox/mock or valid Resend key | Present (`re_HNU9...`) / `Sahayata <noreply@sahayata.com>` | Real emails blocked in mock/hosted_sandbox mode | Keep `EMAIL_MOCK_MODE=true` |
| `CRON_SECRET` | `lib/ml/assessmentScheduler.js`, `app/api/cron/viability-assessment/route.js` | Required | Server only | **Secret** | Strong random secret (not local dev string) | `test_cron_secr...al_dev` | Hosted `GET /api/cron/viability-assessment` returned `401`, proving `CRON_SECRET` is set | Rotate to strong random secret on Vercel if still dev string |
| `NEXT_PUBLIC_APP_URL` | `lib/email.js` | Optional | Browser + Server | Config | `https://fundoraa.vercel.app` | Omitted | Falls back to `VERCEL_URL` | Recommend setting `https://fundoraa.vercel.app` on Vercel |
| `IMPACT_FX_RATES_JSON` | `lib/impact/scoringConfig.js` | Optional | Server only | Config | Omitted (built-in table) | Omitted | Built-in currency table active | None |
| `ALLOW_STRIPE_MOCK` | `lib/runtimeMode.js` | Must be unset/`false` | Server only | Config | Omitted / `false` | Omitted | Ignored in `hosted_sandbox` / `VERCEL_ENV=production` | Never set in hosted Vercel |
