# Fundora / Sahayata — Hosted Authentication Root Cause Report

**Audit Date:** 2026-12-14  
**Hosted Target:** `https://fundoraa.vercel.app`  
**Target Database:** `Fundora-Staging` (`wdaergsaridjapfqxrdh`, `https://wdaergsaridjapfqxrdh.supabase.co`)  
**Release Branch:** `release/academic-demo`

---

## 1. Summary of the Incident

Even after `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` were updated on Vercel and redeployed, sign-in attempts at `https://fundoraa.vercel.app/admin-login` failed immediately with:

> `Security Notification — Invalid API key`

Server-side database routes using `createServer()` (such as `GET /api/campaigns`) also failed with `HTTP 500`.

---

## 2. Runtime Evidence Collected

### A. Playwright Network Trace on `https://fundoraa.vercel.app/admin-login`
- **Target endpoint:** `POST https://wdaergsaridjapfqxrdh.supabase.co/auth/v1/token?grant_type=password`
- **HTTP Status:** `401 Unauthorized`
- **Response Body:**
  ```json
  {
    "message": "Invalid API key",
    "hint": "Double check the provided API key for typos. This API key might also be owned by another Supabase project."
  }
  ```
- **Sent `apikey` Header Fingerprint:** `sb_publishable_n...6NWU6_` (`length=46`, no whitespace)

### B. Hosted Production Bundle Inspection (`/_next/static/chunks/1bx0-yy63a3mg.js`)
Inspecting the deployed Next.js Turbopack client bundle revealed that **two different `sb_publishable_*` keys** were inlined side by side into `getSupabaseCredentials()`:
1. `NEXT_PUBLIC_SUPABASE_URL` -> `"https://wdaergsaridjapfqxrdh.supabase.co"` (correct `Fundora-Staging` project URL)
2. `NEXT_PUBLIC_SUPABASE_ANON_KEY` -> `sb_publishable_x...D521b3` (`len=46`, `sha256_8=8c1eef25` — **matches `.env.local` and returns HTTP `200` on `wdaergsaridjapfqxrdh/auth/v1/settings`**)
3. `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` -> `sb_publishable_n...6NWU6_` (`len=46`, `sha256_8=4290a03c` — **stale key belonging to the previous Supabase project**)

---

## 3. Exact Root Cause

1. In [lib/supabase.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase.js), [lib/supabase-middleware.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase-middleware.js), and [lib/supabase-server.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase-server.js), `getSupabaseCredentials()` checked `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` **before** `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
2. Vercel's older Supabase integration had populated `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_n...6NWU6_`). Updating only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in Vercel left the stale `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` intact, so all three Supabase clients (browser, Edge proxy, and SSR/API server) ignored the newly configured `NEXT_PUBLIC_SUPABASE_ANON_KEY` and sent the stale cross-project publishable key.
3. Because `sb_publishable_*` keys are opaque strings (unlike legacy JWTs with a `ref` claim), the client had no way to detect the project mismatch automatically.

---

## 4. Secondary Authentication & Security Findings

1. **Public Plaintext Admin Credentials Exposed:**
   - [app/admin-login/page.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/app/admin-login/page.js) contained a hardcoded `"Reviewer Access"` block displaying an administrator email and plaintext password, plus clipboard copy helpers and an input placeholder.
   - [lib/supabase.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase.js) also seeded that admin credential inside its client-side mock user helper (`getMockUsers()`).
   - Testing against `Fundora-Staging` confirmed the exposed account/password combination returned `HTTP 200` with `role = 'admin'`. That password must be rotated or disabled in Supabase Dashboard.
2. **Edge Middleware Mock Cookie Fallback:**
   - [lib/supabase-middleware.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase-middleware.js) previously fell back to parsing a `fundora-mock-session` cookie even when real/staging Supabase mode was active (`!isMock`) if `supabase.auth.getUser()` failed or timed out.

---

## 5. Corrective Changes Implemented

1. Created centralized Edge/Browser/Node helper [lib/supabase-credentials.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase-credentials.js):
   - Prioritizes `NEXT_PUBLIC_SUPABASE_ANON_KEY` over `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` when non-placeholder and URL-compatible, while keeping full compatibility for local `.env.local` setups where only `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` is defined.
   - Validates JWT `ref` claims against the Supabase URL hostname (`<ref>.supabase.co`) so mismatched cross-project JWTs are rejected automatically.
2. Updated [lib/supabase.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase.js), [lib/supabase-server.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase-server.js), [lib/supabase-middleware.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase-middleware.js), and [lib/supabase-admin.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase-admin.js) to use `lib/supabase-credentials.js` cleanly (and added `SUPABASE_SECRET_KEY` secondary fallback + JWT ref validation in `createAdminClient()`).
3. Removed the `fundora-mock-session` fallback inside the live/staging (`!isMock`) branch of [lib/supabase-middleware.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase-middleware.js).
4. Removed the hardcoded `"Reviewer Access"` credentials panel from [app/admin-login/page.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/app/admin-login/page.js) and scrubbed legacy admin mock credentials from [lib/supabase.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/supabase.js).

---

## 6. Remaining Manual Operator Actions Required

1. **Vercel Environment Variables (`fundoraa`):** Update `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` to match the `Fundora-Staging` publishable key (`sb_publishable_x...D521b3`) — or remove the stale integration-managed key so both `NEXT_PUBLIC_*` slots cannot conflict — and clean up unused legacy `POSTGRES_*` / `SUPABASE_URL` / `SUPABASE_ANON_KEY` integration variables.
2. **Supabase Staging Auth Security:** Rotate or disable the previously publicly displayed administrator account password in Supabase Dashboard (`wdaergsaridjapfqxrdh` -> Authentication -> Users).
3. **Deploy:** Push the updated `release/academic-demo` commit (after approval) and verify login at `https://fundoraa.vercel.app/admin-login` and `https://fundoraa.vercel.app/register-subscriber/login`.
