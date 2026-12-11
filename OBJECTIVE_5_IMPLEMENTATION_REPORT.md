# Fundora / Sahayata — Objective 5 Complete Implementation Report
## Calibrated and Explainable Early Funding Viability Prediction (`xgboost_mdcc_48h_v1` Integration)

**Objective Status**: **COMPLETE** (Bundle Packaging, Margin Platt Calibration, Tree SHAP in `raw_margin_log_odds` Space, FastAPI Serving + Rollback, Next.js Admin UI + Research Console, Live Fundora-Staging E2E & Playwright Browser Verification)  
**Target Staging Environment**: `Fundora-Staging` (`wdaergsaridjapfqxrdh`) — zero production changes or deployments  
**Active Default Model Bundle**: `xgboost_mdcc_48h_v1` (`XGBClassifier`, 56 Multimodal Features, `mdcc_48h_56_v1`)  
**Immutable Rollback Bundle**: `random_forest_mdcc_48h_v1` (`RandomForestClassifier`, legacy `.joblib` files untouched)  
**Research Provenance Label**: `External Crowdfunding Viability Benchmark (GoFundMe Reference)`

---

## 1. Objective 4 Baseline Audit & Compatibility Preservation

1. **Preserved Immutable Rollback Artifacts**:
   - [`ml/models/artifacts/random_forest_champion.joblib`](ml/models/artifacts/random_forest_champion.joblib) (SHA-256: `3f20d79e038bc77d35730abee608176d4071b51fb352c4d339c8ef3e82b3dc16`)
   - [`ml/models/artifacts/platt_calibrator.joblib`](ml/models/artifacts/platt_calibrator.joblib) (SHA-256: `0bb1e5c2ac1d4106324d9a126833a605372c7e3e25db4f99b969b544f61bdf3a`)
   - [`ml/models/artifacts/champion_metadata.joblib`](ml/models/artifacts/champion_metadata.joblib) (SHA-256: `78db27ea6b77d29f415135cfd61f3bc3cc3bf792ab3cb91010c842f77c713826`)
2. **Dataset & Split Provenance** (`ml/data/raw_data.csv`, SHA-256 `28656b9827076b7780f00f7edb4b0ba9ab6f4f4a9d09ed7fc25c03557a5d310b`):
   - Raw campaigns: `14,961` (`102` duplicate `campaign_id` removed -> `14,859` clean campaigns: `3,291` Funded, `11,568` Underfunded).
   - Chronological 70/15/15 splits: Train `10,401` (`a62e5658...`), Validation `2,228` (`3f9ae617...`), Retrospective Test Holdout `2,230` (`013f90b5...`).
3. **Baseline Reporting Correction**: Explicitly separated **Hard-Label Majority ($p = 1.0$, Test Brier = `0.2372`)** from **Constant Train-Prevalence ($p = 0.7798$, Test Brier = `0.1812`)** inside `calibration_comparison.json`, UI tables, and [`ML_RESEARCH_DISCREPANCY_REPORT.md`](ML_RESEARCH_DISCREPANCY_REPORT.md).

---

## 2. Versioned Serving Bundles Created

| Bundle ID | Location | Role | Key Files & Verified SHA-256 Digests |
| :--- | :--- | :--- | :--- |
| **`xgboost_mdcc_48h_v1`** | [`ml/models/artifacts/bundles/xgboost_mdcc_48h_v1/`](ml/models/artifacts/bundles/xgboost_mdcc_48h_v1/manifest.json) | **Active Default Champion** | `model.ubj` (`2ad4aad583d8...`), `model.joblib` (`1e9ee6419fb6...`), `calibrator.joblib` (`60122a9340cd...`), `preprocessing_config.json` (`bbacb7ac0f46...`) |
| **`random_forest_mdcc_48h_v1`** | [`ml/models/artifacts/bundles/random_forest_mdcc_48h_v1/`](ml/models/artifacts/bundles/random_forest_mdcc_48h_v1/manifest.json) | **Immutable Rollback Bundle** | Manifest pointing strictly to untouched legacy `../../` RF `.joblib` artifacts (`is_rollback_bundle: true`) |
| **`xgboost_compact_25_v1`** | [`ml/models/artifacts/bundles/xgboost_compact_25_v1/`](ml/models/artifacts/bundles/xgboost_compact_25_v1/manifest.json) | **Inactive Research Alternative** (`25` Metadata + Early features) | `model.ubj` (`fcf06aa195da...`), `calibrator.joblib` (`06cabc2cd170...`), `preprocessing_config.json` (`48b92b9939eb...`), `active_in_serving: false` |

Each bundle verifies all SHA-256 digests fail-closed at FastAPI startup ([`ViabilityPredictor.load_artifacts`](ml/api/predictor.py)), binds its own train-split TF-IDF vocabulary & IDF weights (`tfidf_fitted_on: "train_split_10401_only"`), and validates runtime feature order against `preprocessing_config.json`.

---

## 3. Summary of Calibration & Explainability Metrics

*(Detailed tables, reliability bin counts, 10 PNG plots, and 5 individual MDCC case studies appear in [`MODEL_CALIBRATION_REPORT.md`](MODEL_CALIBRATION_REPORT.md) and [`SHAP_EXPLAINABILITY_REPORT.md`](SHAP_EXPLAINABILITY_REPORT.md).)*

* **Validation Platt Calibration (`n = 2,228`, Input Space: `raw_margin_log_odds`)**: `coef = 1.152054`, `intercept = 1.132502`.
* **Retrospective Test Holdout (`n = 2,230`, Positive Class $y=1$ Underfunded)**:
  * Raw Weighted XGBoost (`scale_pos_weight=0.2823`): `ROC-AUC = 0.9274`, `AP = 0.9717`, `Brier = 0.1064`, `Log Loss = 0.3412`, `ECE = 0.1346`.
  * **Platt-Calibrated XGBoost (`xgboost_mdcc_48h_v1`)**: `ROC-AUC = 0.9274`, `AP = 0.9717`, **`Brier = 0.0797`**, **`Log Loss = 0.2681`**, **`ECE = 0.0216`**, Accuracy `0.8951`, Precision `0.9156`, Recall `0.9500`, F1 `0.9325`, Specificity `0.7183`, Balanced Accuracy `0.8342` (`TP=1616, FP=149, TN=380, FN=85`).
* **SHAP Explainability (`shap.TreeExplainer`)**:
  * Verified output space: `raw_margin_log_odds` (additive over XGBoost raw margin; max gap across all `2,230` test rows = **`5.26e-06`**).
  * Group share: Metadata `40.85%`, Early Behaviour `36.76%`, Text `22.31%`, Image Metadata `0.08%`.
  * Top 3 global features: `goal` (`25.29%`), `donations_first_48h_amount` (`22.96%`), `log_goal` (`6.57%`).

---

## 4. Application Integration Summary

### 4.1 Python / FastAPI (`ml/`)
* [`ml/explainability/tree_explainer.py`](ml/explainability/tree_explainer.py) & [`ml/explainability/local_explainer.py`](ml/explainability/local_explainer.py): Added dual XGBoost (`raw_margin_log_odds`) + RF (`raw_probability_rf`) SHAP handling, margin-to-probability trace metadata, and bundle-first default explainer resolution.
* [`ml/api/config.py`](ml/api/config.py), [`ml/api/schemas.py`](ml/api/schemas.py), [`ml/api/predictor.py`](ml/api/predictor.py), [`ml/api/main.py`](ml/api/main.py): Added versioned bundle loader with fail-closed SHA-256 verification, raw-margin Platt calibration, non-finite probability rejection, non-US / short-description / rollback `data_quality_warnings`, enriched `/status` & `/predict/viability` metadata, and instant `ACTIVE_MODEL_BUNDLE=random_forest_mdcc_48h_v1` rollback.

### 4.2 Next.js Server & Protected Admin Research UI (`lib/ml/`, `app/`, `components/`)
* [`lib/ml/fastapi.js`](lib/ml/fastapi.js): Added strict response bounds checking (`0 <= risk_probability <= 1`, integer `0..100`, recognized `risk_level`) and `getFastApiStatus()`.
* [`lib/ml/assessmentService.js`](lib/ml/assessmentService.js) & [`lib/ml/adminAssessmentService.js`](lib/ml/adminAssessmentService.js): Added `deriveModelProvenance()` cleanly returning `model_version`, `explanation_output_type`, `feature_schema_version`, and `is_historical_model` **without mutating existing historical RF records**.
* [`lib/ml/researchSummaryService.js`](lib/ml/researchSummaryService.js), [`app/api/admin/assessments/research-figure/[name]/route.js`](app/api/admin/assessments/research-figure/[name]/route.js), [`app/api/admin/assessments/run/route.js`](app/api/admin/assessments/run/route.js): Created admin-only research artifact loaders, allowlisted PNG chart route, and live reassessment trigger.
* [`app/admin/assessments/page.js`](app/admin/assessments/page.js), [`components/admin/ResearchEvaluationSection.js`](components/admin/ResearchEvaluationSection.js), [`components/admin/CampaignViabilityTable.js`](components/admin/CampaignViabilityTable.js), [`app/admin/assessments/[id]/AssessmentDetailClient.js`](app/admin/assessments/[id]/AssessmentDetailClient.js), [`app/api/campaigns/[id]/viability/route.js`](app/api/campaigns/[id]/viability/route.js), [`app/api/charities/[id]/viability/route.js`](app/api/charities/[id]/viability/route.js): Added live FastAPI bundle status bar, interactive XGBoost reassessment runner, 4-tab empirical evaluation console (`Calibration & Reliability`, `Global SHAP`, `Individual MDCC Examples`, `4-Model & Ablation Study`), and provenance badges distinguishing active XGBoost rows from historical RF rows.

---

## 5. Verification Matrix & Actual Observed Results

| Verification Check | Target / Mode | Actual Result |
| :--- | :--- | :--- |
| `python ml/experiments/objective5/run_objective5_pipeline.py` | Local MDCC (`14,859` campaigns) | **PASS** (Exit `0`; bundles, metrics & 10 PNGs exported) |
| `python -m unittest ml.api.test_api ml.experiments.objective5.test_objective5 -v` | FastAPI TestClient + Bundles | **32/32 PASSED** (`24` API + `8` Objective 5 integration/tamper/SHAP/bounds tests) |
| `node scratch/test_phase4_11_step2a_auth.js` | Admin auth unit suite | **28/28 PASSED** |
| `node scratch/test_phase4_11_step5_gating.js` | Public ML research gating | **71/71 PASSED** |
| `node scratch/test_admin_assessment_service.js` | Admin DAL unit suite | **52/52 PASSED** |
| `node scratch/test_admin_viability_summary.js` | Admin summary card suite | **PASSED** (all assertions green) |
| `node scratch/test_admin_viability_table.js` | Admin table/filter suite | **40/40 PASSED** |
| `node scratch/test_admin_viability_detail.js` | Admin detail view suite | **31/31 PASSED** |
| `node scratch/test_user_viability_data_access.js` & `test_user_viability_transparency.js` | Public isolation & terminology | **35/35** & **15/15 PASSED** |
| `node scratch/test_phase4_11_step4a_financial_mapping.js` | Live FastAPI (`XGBClassifier`) | **8/8 PASSED** (previously 6/8 offline; now 8/8 online) |
| `npm run lint` & `npm run build` | Static ESLint + Next 16.2.9 Turbopack | **PASS** (`0` lint errors; clean production build across all routes) |
| `node scratch/verify_objective5_e2e.mjs` (`Fundora-Staging` `wdaergsaridjapfqxrdh`) | Live FastAPI (`xgboost_mdcc_48h_v1`) + Next.js + Supabase Staging + Playwright | **5/5 STAGES PASSED** — Live XGBoost reassessment persisted (`28e11d84-4694-4796-aa08-10b83b2f18c5`); historical RF record preserved (`402bcefb-5efa-48de-953d-2016a06db930`, `1.0.0`, `raw_probability_rf`); 4 research chart tabs verified; 0 console/page/5xx errors; Anonymous (`401` + `/login` redirect) & Donor (`403` + `"research_restricted"`) strictly blocked |
| Live Rollback Server Test (`ACTIVE_MODEL_BUNDLE=random_forest_mdcc_48h_v1`) | Live HTTP `GET /status` & `POST /predict/viability` | **PASS** (`200`, `active_bundle: "random_forest_mdcc_48h_v1"`, `model_type: "RandomForestClassifier"`, `artifact_sha256: "3f20d79e038bc77d..."`) |

*(Note: Live E2E also created intermediate test reassessment rows on charity `ba1a2c35-60da-46b7-9da9-297f56187b75` in staging during iterative E2E debugging; historical `initial_48h` RF record `402bcefb-...` stayed untouched, and any temporary donor auth account created for the Playwright donor-restriction test was deleted cleanly inside `finally`.)*

---

## 6. Deliverables Index

1. [`OBJECTIVE_5_IMPLEMENTATION_REPORT.md`](OBJECTIVE_5_IMPLEMENTATION_REPORT.md) (this report)
2. [`MODEL_CALIBRATION_REPORT.md`](MODEL_CALIBRATION_REPORT.md)
3. [`SHAP_EXPLAINABILITY_REPORT.md`](SHAP_EXPLAINABILITY_REPORT.md)
4. [`VIABILITY_SCORE_SPECIFICATION.md`](VIABILITY_SCORE_SPECIFICATION.md)
5. [`MODEL_VERSIONING_AND_ROLLBACK_GUIDE.md`](MODEL_VERSIONING_AND_ROLLBACK_GUIDE.md)
6. [`ML_RESEARCH_DISCREPANCY_REPORT.md`](ML_RESEARCH_DISCREPANCY_REPORT.md)
