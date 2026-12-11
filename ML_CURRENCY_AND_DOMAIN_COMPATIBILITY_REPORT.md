# ML Currency and Domain Compatibility Report

**Currency Policy Module:** [lib/ml/currencyPolicy.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/ml/currencyPolicy.js)  
**Feature Compatibility Module:** [lib/ml/featureCompatibility.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/ml/featureCompatibility.js)

---

## 1. Empirical Scale Sensitivity Rationale

In the MDCC GoFundMe training benchmark (`14,859` cleaned campaigns), **98.04%** of campaigns originate in native US dollars (`country = 'US'`), and monetary scale features (`goal`, `log_goal`, `donations_first_48h_amount`, `early_donation_velocity`) account for a majority of global XGBoost Tree SHAP attribution magnitude. Submitting raw Indian Rupee values (e.g., `INR 50,000`) directly into a model fitted on USD inputs (`~USD 590`) causes severe false scale inflation (`HIGH RISK` goal penalty) and silently corrupts viability estimates.

---

## 2. Final Implemented INR / USD Compatibility Decision

Fundora enforces an explicit two-tier policy via `ML_CURRENCY_POLICY`:

1. **`fx_convert_with_disclosure` (Default Local/Staging Demonstration Policy)**:
   - Supported campaign currencies: **`USD`** (`1.0` factor, `fx_rate_source = "native_usd"`) and **`INR`** (`ML_INR_TO_USD_RATE = 0.0118`, `ML_FX_RATE_SOURCE = "static_academic_reference_inr_usd"`, `ML_FX_RATE_AS_OF = "2026-12-01"`).
   - **Symmetry:** The exact same exchange rate converts `campaigns.funding_goal` and every verified 48h net payment into USD before FastAPI inference, while native INR amounts and audit FX metadata (`fx_audit`) are preserved verbatim inside PostgreSQL `feature_snapshot`.
   - **Disclosure:** Emits an explicit warning inside `feature_snapshot.data_quality_warnings` stating the exact conversion rate and noting purchasing-power parity and donor behavior differences between Indian philanthropy and US GoFundMe crowdfunding.
2. **`strict_usd_only` (Strict Academic Domain Mode)**:
   - Setting `ML_CURRENCY_POLICY=strict_usd_only` rejects `INR` campaigns cleanly with `UNSUPPORTED_CURRENCY` (`status: 'unsupported_currency'`), restricting predictions solely to native `USD` records (`mdcc_historical` research fixtures).
3. **Other Currencies (`EUR`, unknown, etc.)**:
   - Always rejected fail-closed with `InsufficientCampaignDataError('UNSUPPORTED_CURRENCY')`. Verified cleanly in [verify_objective6_ml_viability_staging.mjs](file:///c:/Users/himan/OneDrive/Desktop/Fundora/scratch/verify_objective6_ml_viability_staging.mjs).

---

## 3. Domain Transfer Boundaries & Non-Validation Disclosure

- **External Benchmark Scope:** `xgboost_mdcc_48h_v1` achieves `ROC-AUC = 0.9274`, `Average Precision = 0.9717`, calibrated `Brier Score = 0.0797`, and `ECE = 0.0216` on retrospective US-heavy GoFundMe test campaigns (`2,230` rows).
- **Missing Social Dynamics:** Fundora does not collect supporter comments or creator update logs during the first 48 hours (`4` unsupported features flagged explicitly rather than treated as active creator silence).
- **Non-Validation Statement:** Fundora does **not** claim prospective statistical calibration on Indian INR nonprofit campaigns, subscription retention, or charity trustworthiness. All admin views retain the prominent **`External Crowdfunding Viability Benchmark (GoFundMe Reference)`** banner and disclaimer.
