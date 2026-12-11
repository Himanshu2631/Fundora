# Fundora / Sahayata — ML Research Discrepancy & Limitation Report

This report reconciles every historical report claim, baseline definition mismatch, and methodological boundary discovered across Objectives 4 and 5 so no ambiguity remains between code, database records, and documentation.

---

## 1. Historical vs. Verified Empirical Numbers

| Item | Previously Reported Claim | Verified Repository Reality | Resolution in Objective 4 / 5 |
| :--- | :--- | :--- | :--- |
| **Dataset Size & Duplicates** | Draft `dataset_verification_report.md` line 95 listed `45% / 55%` class split and `0` duplicates | Raw CSV (`ml/data/raw_data.csv`) = **`14,961`** rows; `102` duplicate `campaign_id` removed -> **`14,859`** unique campaigns; **`3,291`** Funded (`22.15%`), **`11,568`** Underfunded (`77.85%`) | Corrected in `OBJECTIVE_4_IMPLEMENTATION_REPORT.md` & verified via SHA-256 dataset audit (`test_objective5.py`). |
| **Image Feature Type** | Draft doc line 80 mentioned CNN / ResNet visual embeddings | Pipeline uses **3 numeric image metadata fields only** (`has_cover_photo`, `num_body_photos`, `total_photo_count`); `0` pixel/CNN features; `99.97%` of campaigns have a cover photo | Explicitly documented across feature dictionary & group SHAP (`0.08%` share). |
| **Random Forest Benchmark** | `baseline_model_report.md` cited Test ROC-AUC `0.9106`, Acc `0.8161`, Prec `0.9436`, Rec `0.8072`, F1 `0.8701` | Preserved `random_forest_champion.joblib` measured at Test ROC-AUC `0.9027` (legacy features) / **`0.9008`** (leak-free), Raw Acc `0.8130`, Prec `0.9440`, Rec `0.8025`, F1 `0.8675`; Platt-cal. ECE `0.0304` (legacy) / `0.0295` | Preserved intact as immutable rollback bundle `random_forest_mdcc_48h_v1`. |
| **Majority Baseline Brier Score** | `OBJECTIVE_4_IMPLEMENTATION_REPORT.md` Table 4.2 paired Hard-Label Acc (`0.7628`) with Brier `0.1812` under one "Majority Baseline" row | **Hard-label majority (`p = 1.0`)** gives Test Brier = **`0.2372`** (`Log Loss = 8.1935`, `ECE = 0.2372`); **Constant Train-prevalence (`p = 0.7798`)** gives Test Brier = **`0.1812`** (`Log Loss = 0.5487`, `ECE = 0.0170`) | Separated explicitly into two baseline rows in `calibration_comparison.json` & `MODEL_CALIBRATION_REPORT.md`. |
| **Calibration Space** | Potential ambiguity between Platt scaling on raw probabilities `[0, 1]` vs XGBoost `output_margin` | Verified `xgboost_mdcc_48h_v1/calibrator.joblib` is fitted strictly on Validation ($n=2{,}228$) **raw model margins** (`coef = 1.152054`, `intercept = 1.132502`); serving calls `predict(..., output_margin=True)` | Hard-enforced in `ViabilityPredictor._calibrate_probability` and verified in `test_03_platt_calibration_margin_space_consistency`. |
| **SHAP Explanation Space** | Legacy UI rendered SHAP items generically alongside probability risk statements | `shap.TreeExplainer` for XGBoost decomposes **raw model margin (`raw_margin_log_odds`)**, NOT calibrated probability percentages | Explicitly annotated `raw_margin_log_odds` in Python explainers, FastAPI schema, Admin UI, and `SHAP_EXPLAINABILITY_REPORT.md`. |

---

## 2. Preserved Methodological & Platform Domain Limitations

1. **Archive-Snapshot Training Label Observability**: GoFundMe campaigns lack standardized fixed end dates; final `raised` reflects a single post-campaign archive scrape (`0.07` to `217.74` days active, median `21.12` days, p90 `78.95` days). A `24h` boundary gap check (`1,718` test campaigns) confirms no boundary leakage inflates scores, **but a 24h gap alone does not prove every Train label would have been historically settled at validation start**. Live production retraining requires waiting an explicit outcome maturity horizon (e.g., 60–90 days).
2. **Static Story & Cover Photo Snapshots**: `clean_description`, `cover_photo`, and `num_photo_main_body` lack per-edit timestamps in MDCC; post-48h text or photo edits cannot be isolated historically.
3. **Lack of Cross-Currency FX Normalization**: MDCC amounts (`98.04%` US) are platform-native without FX normalization; `Fundora` operates in Indian Rupees (`INR`) where purchasing power, goal distributions, and recurring subscription structure differ sharply from USD GoFundMe crowdfunding. `payloadMapper.js` and FastAPI emit explicit warnings rather than pretending exact equivalence.
4. **Retrospective Holdout vs. Prospective Fundora Validation**: `Test ROC-AUC = 0.9274` and `Calibrated ECE = 0.0216` were verified on a retrospective chronological MDCC holdout (`n = 2,230`). The model is **not** prospectively validated for Fundora donor retention, subscription churn, or charity trustworthiness/fraud detection (`External Crowdfunding Viability Benchmark (GoFundMe Reference)`).
5. **Text Group Labeling Consistency**: Fixed legacy placeholder labels in `FEATURE_GROUPS["Text"]` so global and local SHAP groupings match all 20 actual train-fitted `tfidf_*` terms.
