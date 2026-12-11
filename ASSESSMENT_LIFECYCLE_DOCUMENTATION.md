# Assessment Lifecycle Documentation (`public.campaign_viability_assessments`)

**Modules:** [lib/ml/eligibilityService.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/ml/eligibilityService.js), [lib/ml/assessmentService.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/ml/assessmentService.js), [lib/ml/assessmentRunner.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/ml/assessmentRunner.js), [lib/ml/assessmentScheduler.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/ml/assessmentScheduler.js)

---

## 1. End-to-End Assessment States

1. **Ineligible (`status = 'ineligible'` / skipped pre-inference):**
   - Campaign `< 48 hours` (`< 172,800s`) since `start_at`, `publication_status` not `'published'`, or already closed/cancelled. Zero predictions generated and zero rows inserted.
2. **Insufficient Data / Unsupported Currency (`InsufficientCampaignDataError`):**
   - Evergreen `public.charities` without `funding_goal` or `deadline_at` rejected when `requireFiniteCampaign = true` (default for production campaign scheduler & admin campaign trigger). No arbitrary `₹10,000` default target is ever fabricated.
   - Unsupported currencies (`EUR`, or `INR` when `ML_CURRENCY_POLICY=strict_usd_only`) terminate cleanly prior to FastAPI calls.
3. **Completed (`status = 'completed'`):**
   - Exactly `52` mapped/converted features + `4` flagged unavailable social fields -> `xgboost_mdcc_48h_v1` FastAPI prediction -> Platt-calibrated probability $p \in [0, 1]$ on raw margins -> `viability_score = Math.round((1 - p) * 100)` -> `LOW RISK` (`70–100`), `MEDIUM RISK` (`40–69`), `HIGH RISK` (`0–39`) -> Tree SHAP `raw_margin_log_odds` explanations -> persisted with `feature_snapshot`, `attribution_audit`, `model_version`, and `observation_cutoff_at`.
4. **Already Assessed (`initial_48h` Idempotency):**
   - Partial unique index `idx_unique_campaign_initial_48h_assessment ON (campaign_id, model_version) WHERE (assessment_type = 'initial_48h')` prevents duplicate `initial_48h` runs even under concurrent requests while allowing separate versioned evaluations (`random_forest_mdcc_48h_v1` vs `xgboost_mdcc_48h_v1`) and explicit `reassessment` audit records.

---

## 2. Actual Observed Staging XGBoost Examples (`xgboost_mdcc_48h_v1`)

Measured live during `verify_objective6_ml_viability_staging.mjs` against FastAPI `:8010` + `Fundora-Staging`:

| Tier Profile | Funding Goal (USD) | First-48h Raised (USD) | Risk Probability $P(y=1)$ | Viability Score | Risk Tier | Explanation Space | Top Factor Highlight |
|---|---|---|---|---|---|---|---|
| Low-Risk Research Fixture | `$5,000` | `$4,200` | `0.1134` | `89` | `LOW RISK` | `raw_margin_log_odds` | Funding Goal `$5,000.00` (`-1.186` log-odds / `24.0%` share) |
| Medium-Risk Research Fixture | `$10,000` | `$6,100` | `0.5087` | `49` | `MEDIUM RISK` | `raw_margin_log_odds` | Funding Goal `$10,000.00` (`+0.423`) vs 48h Raised `$6,100.00` (`-1.162`) |
| High-Risk Research Fixture | `$50,000` | `$0` | `0.9829` | `2` | `HIGH RISK` | `raw_margin_log_odds` | Funding Goal `$50,000.00` (`+1.766` log-odds / `26.3%` share) |

---

## 3. Campaign Closure & Empirical Outcome Recording

When an administrator closes a campaign via `/admin/campaigns` (`PATCH /api/admin/campaigns/[id]` with `{ action: "close" }`), `closeAndRecordCampaignOutcome()` derives `outcome_net_raised` solely from verified non-mock `payments` (`get_campaign_funding_progress`), sets `outcome_status = 'funded'` if `net >= funding_goal` else `'underfunded'`, sets `publication_status = 'closed'`, and timestamps `closed_at` + `outcome_recorded_at` for retrospective comparison against the 48h prediction.
