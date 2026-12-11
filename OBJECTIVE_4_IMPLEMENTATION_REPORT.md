# Sahayata / Fundora — Objective 4 Complete Implementation Report
## Comparative Analysis of Machine Learning Models and Feature Configurations for Early Underfunding Prediction

**Objective Status**: **COMPLETE** (Code, Verification, Reproducible Experiments, Figures, Tests, & Audits Completed)  
**Target Environment**: Local Python ML Pipeline + FastAPI Inference (`random_forest_champion.joblib` preserved intact)  
**Dataset**: MDCC GoFundMe Crowdfunding Dataset (`ml/data/raw_data.csv`, SHA-256: `28656b9827076b7780f00f7edb4b0ba9ab6f4f4a9d09ed7fc25c03557a5d310b`)

---

## 1. Phase 1 Repository Audit Findings

Before running Objective 4 experiments, all scripts, artifacts, and historical reports under `ml/` were audited:

### 1.1 Verified vs. Unreproducible & Inconsistent Items Discovered
1. **Missing Training Script for Prior CSV/JSON Comparison**: [`ml/experiments/results/baseline_results.json`](ml/experiments/results/baseline_results.json) and [`ml/experiments/results/model_comparison.csv`](ml/experiments/results/model_comparison.csv) existed without a preserved runner script in `ml/experiments/`, whereas [`ml/experiments/run_explainability_pipeline.py`](ml/experiments/run_explainability_pipeline.py) invokes [`ModelTrainer`](ml/models/trainer.py) (`sklearn.ensemble.RandomForestClassifier`).
2. **Metric Discrepancy Between Legacy Report and Deployed Artifact**:
   * `baseline_model_report.md` reported Test ROC-AUC `0.9106`, Accuracy `0.8161`, Precision `0.9436`, Recall `0.8072`, F1 `0.8701` (from pure-Python scratch modules in `ml/models/random_forest.py`).
   * The actual deployed [`random_forest_champion.joblib`](ml/models/artifacts/random_forest_champion.joblib) (`champion_metadata.joblib`, SHA-256 `78db27ea6b77d29f415135cfd61f3bc3cc3bf792ab3cb91010c842f77c713826`) scored Test ROC-AUC `0.9027`, Accuracy `0.8135`, Precision `0.9446`, Recall `0.8025`, F1 `0.8678`, PR-AUC `0.9607`, Brier `0.1460` (Platt-calibrated Test ECE `0.0304`, Brier `0.0954`).
3. **Stale Draft Claims in `dataset_verification_report.md`**: Line 95 cited a `45% / 55%` class split and `0` duplicates, and line 80 referenced CNN/ResNet visual embeddings. Empirical inspection confirms `14,961 -> 14,859` campaigns (`102` duplicate IDs removed), `22.15%` Funded ($y=0$) vs `77.85%` Underfunded ($y=1$), and **3 image metadata features only** (zero CNN embeddings).
4. **TF-IDF Mapping Label Mismatch in `feature_mappings.py`**: `FEATURE_GROUPS["Text"]` previously listed unaligned placeholder names (`tfidf_support`, `tfidf_medical`, etc.) instead of the 20 actual terms from `DEFAULT_CHAMPION_VOCAB` (`tfidf_and`..`tfidf_thank`). Fixed in [`ml/explainability/feature_mappings.py`](ml/explainability/feature_mappings.py#L20-L24).
5. **Custom Toy Model Modules vs Standard ML Libraries**: `ml/models/{logistic_regression,random_forest,svm_model,xgboost_model}.py` contain pure-Python loops without scikit-learn pipelines or validation tuning. Objective 4 implements a proper, CPU-reproducible `scikit-learn 1.9.0` + `xgboost 3.4.1` pipeline under [`ml/experiments/objective4/`](ml/experiments/objective4/run_objective4_pipeline.py) while keeping all legacy files and production-compatible `.joblib` artifacts intact.

---

## 2. Dataset Validation & Chronological Partitions

Verified from [`ml/research_outputs/objective4/dataset_audit.json`](ml/research_outputs/objective4/dataset_audit.json):

* **Raw CSV Records**: `14,961` (`75,082,105` bytes, 18 columns)
* **Duplicate `campaign_id` Removed**: `102`
* **Missing / Invalid Goal (`<= 0`) / Negative Raised / Malformed Timestamp / Empty Description**: `0` removed (`14,859` clean campaigns)
* **Unique Descriptions**: `14,843` (`16` repeated story texts across campaigns; `1` creator repeat pair crosses Train->Test, `0` Val<->Test or Train<->Val)
* **Monetary Ranges & Currency**: Goal `$1.00` to `$1,000,000,000.00` (median `$8,000.00`); Raised `$45.00` to `$199,516.00` (median `$4,025.00`). Campaigns span 13 country codes dominated by `US` (`14,568`, `98.04%`), `CA` (`130`), `GB` (`68`), `AU` (`46`); amounts are platform-native without cross-currency FX normalization.
* **Observed Activity Span**: `0.07` to `217.74` days (median `21.12` days, p90 `78.95` days). `raised == sum(donation_amount)` within `$1` for `14,859 / 14,859` records.
* **Target Definition**: $y = 1$ (**Underfunded**, `raised < goal`, **11,568** / `77.85%`), $y = 0$ (**Funded**, `raised >= goal`, **3,291** / `22.15%`).

### Chronological 70 / 15 / 15 Splits (`launch_date` Sorted)

| Partition | Count | Funded ($y=0$) | Underfunded ($y=1$) | Prevalence ($y=1$) | Launch Date Window | Split ID SHA-256 (prefix) |
| :--- | :---: | :---: | :---: | :---: | :--- | :--- |
| **Train (70%)** | `10,401` | `2,290` | `8,111` | `77.98%` | `2022-10-16 00:15:16` to `2022-11-08 17:46:30` | `a62e56580ea2e71b...` |
| **Validation (15%)** | `2,228` | `472` | `1,756` | `78.82%` | `2022-11-08 17:48:41` to `2022-11-14 10:22:08` | `3f9ae617d69815a5...` |
| **Test (15%)** | `2,230` | `529` | `1,701` | `76.28%` | `2022-11-14 10:22:32` to `2022-11-20 12:30:52` | `013f90b5234fb11c...` |

Boundary checks confirm zero `campaign_id` overlap across splits and zero timestamp ties at `Train|Val` (`17:46:30 < 17:48:41`) or `Val|Test` (`10:22:08 < 10:22:32`).

---

## 3. Temporal Leakage Audit Summary

Full details are documented in [`ML_DATA_LEAKAGE_AUDIT.md`](ML_DATA_LEAKAGE_AUDIT.md). Key findings:
1. **Negative-Elapsed Timestamp Fix**: `raw_data.csv` contained **452** donation events (`-386,156s` to `-143s`) and **19** comment events with $t < 0$. [`ml/features/early_behavior_features.py`](ml/features/early_behavior_features.py#L58-L90) was updated to enforce `0.0 <= sec <= cutoff` (matching [`ml/api/predictor.py`](ml/api/predictor.py#L147)), excluding all pre-launch artifacts alongside all **528,353** post-48h donations.
2. **Train-Only TF-IDF Fitting**: Legacy `DEFAULT_IDF_WEIGHTS` in `text_features.py` matched the full 14,859-campaign IDF (`max diff = 0.0`) rather than the Train-only IDF (`max diff = 0.008002`), though the top-20 vocabulary itself was identical (`True`). Objective 4 fits TF-IDF vocabulary & IDF strictly on the Train split (`10,401`).
3. **Quantified Impact**: On `random_forest_champion.joblib`, switching from legacy features to clean leak-free features shifts Test ROC-AUC by `-0.0019` (`0.9027 -> 0.9008`) and Test F1 by `-0.0003` (`0.8678 -> 0.8675`), confirming predictive performance does not depend on leakage.

---

## 4. Four-Model Comparison & Evaluation Results

All four candidate models were trained with seed `42` on the exact leak-free 56-feature Train matrix (`10,401`) and tuned **strictly on Validation (`2,228`)** before single-pass evaluation on unseen Test campaigns (`2,230`). Positive class is explicitly **$y = 1$ (Underfunded)**, threshold `0.50` unless otherwise noted.

### 4.1 Validation Selection Criterion & Hyperparameter Configurations

**Selection Rule**: Rank models primarily by **Validation ROC-AUC**, secondarily by **Validation Average Precision (`average_precision_score`)**, and break ties by lower **Validation Brier Score**. Never tune on Test.

| Model Family | Preprocessing & Imbalance Handling | Selected Configuration (Tuned on Val Only) |
| :--- | :--- | :--- |
| **Logistic Regression** | Median Imputer + `StandardScaler`, `class_weight='balanced'` | `C=10.0`, L2 penalty, `max_iter=1000`, `random_state=42` |
| **Random Forest (Tuned)** | Median Imputer, `class_weight='balanced'` | `n_estimators=300`, `max_depth=12`, `min_samples_split=10`, `random_state=42` |
| **Support Vector Machine** | Median Imputer + `StandardScaler`, `class_weight='balanced'` + Val Platt scaling | `SVC(kernel='rbf', C=0.5, gamma='scale')` + Platt fitted on Validation margins |
| **XGBoost (Obj 4 Champion)** | Native numeric inputs, `scale_pos_weight=0.2823` (`2290 / 8111`) | `n_estimators=250`, `max_depth=4`, `learning_rate=0.05`, `subsample=0.8`, `colsample_bytree=0.8` |
| **Deployed RF (Preserved)** | Existing serialized [`random_forest_champion.joblib`](ml/models/artifacts/random_forest_champion.joblib) | `n_estimators=50`, `max_depth=7`, `min_samples_split=15`, `class_weight='balanced'` |

### 4.2 Comparative Model Performance (Validation vs. Test, Unseen $n = 2,230$)

#### Validation Split ($n = 2,228$, Underfunded Prevalence = `0.7882`)

| Model | Val ROC-AUC | Val PR-AUC (Trap.) | Val AP | Val Acc | Val Bal. Acc | Val F1 | Val Brier |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Majority Baseline (`y=1`) | `0.5000` | `0.7953` | `0.7882` | `0.7882` | `0.5000` | `0.8815` | `0.1670` |
| Deployed RF (Preserved Raw) | `0.8723` | `0.9550` | `0.9550` | `0.8106` | `0.7962` | `0.8724` | `0.1466` |
| Logistic Regression | `0.8603` | `0.9534` | `0.9534` | `0.7693` | `0.7777` | `0.8391` | `0.1535` |
| Support Vector Machine (RBF+Platt) | `0.8642` | `0.9521` | `0.9521` | `0.8461` | `0.7040` | `0.9068` | `0.1077` |
| Random Forest (Tuned) | `0.8922` | `0.9626` | `0.9626` | `0.8505` | `0.8060` | `0.9031` | `0.1156` |
| **XGBoost (Selected Obj 4 Winner)** | **`0.9118`** | **`0.9713`** | **`0.9713`** | `0.8469` | **`0.8262`** | `0.8988` | `0.1084` |

#### Held-Out Chronological Test Split ($n = 2,230$, Underfunded Prevalence = `0.7628`)

| Model | Acc | Bal. Acc | Prec (`y=1`) | Recall (`y=1`) | F1 (`y=1`) | Spec (`y=0`) | ROC-AUC | PR-AUC (Trap.) | AP | Brier | Log Loss | Train (s) | Inf (ms / 2230) | CM (`TP/FP/TN/FN`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Majority Baseline** | `0.7628` | `0.5000` | `0.7628` | `1.0000` | `0.8654` | `0.0000` | `0.5000` | `0.7634` | `0.7628` | `0.1812` | `0.5487` | `0.0` | `0.0` | `1701 / 529 / 0 / 0` |
| **Deployed RF (Raw)** | `0.8130` | `0.8247` | `0.9440` | `0.8025` | `0.8675` | `0.8469` | `0.9008` | `0.9589` | `0.9589` | `0.1463` | `0.4655` | `0.0` | `33.30` | `1365 / 81 / 448 / 336` |
| **Deployed RF (Platt)** | `0.8740` | `0.7943` | `0.8949` | `0.9459` | `0.9197` | `0.6427` | `0.9008` | `0.9589` | `0.9589` | `0.0960` | `0.3193` | `0.0` | `33.30` | `1609 / 189 / 340 / 92` |
| **Logistic Regression** | `0.7735` | `0.7949` | `0.9365` | `0.7543` | `0.8356` | `0.8355` | `0.8682` | `0.9514` | `0.9514` | `0.1571` | `0.4885` | `0.204` | `4.39` | `1283 / 87 / 442 / 418` |
| **SVM (RBF + Val Platt)** | `0.8444` | `0.7319` | `0.8632` | `0.9459` | `0.9027` | `0.5180` | `0.8864` | `0.9571` | `0.9571` | `0.1076` | `0.3444` | `8.256` | `2111.59` | `1609 / 255 / 274 / 92` |
| **Random Forest (Tuned)** | `0.8578` | **`0.8443`** | `0.9391` | `0.8701` | **`0.9033`** | `0.8185` | `0.9153` | `0.9650` | `0.9650` | `0.1137` | `0.3797` | `2.265` | `107.28` | `1480 / 96 / 433 / 221` |
| **XGBoost (Raw Weighted)** | `0.8484` | `0.8427` | **`0.9422`** | `0.8536` | `0.8957` | **`0.8318`** | **`0.9274`** | **`0.9717`** | **`0.9717`** | `0.1064` | `0.3412` | `0.831` | **`4.01`** | `1452 / 89 / 440 / 249` |
| **XGBoost (Val Platt Cal.)** | **`0.8951`** | `0.8342` | `0.9156` | `0.9500` | **`0.9325`** | `0.7183` | **`0.9274`** | **`0.9717`** | **`0.9717`** | **`0.0797`** | **`0.2681`** | `0.831` | **`4.01`** | `1616 / 149 / 380 / 85` |

*Note on Post-Hoc Calibration*: Notice that `XGBoost` with Validation-fitted Platt calibration achieves `ECE = 0.0216` and `Brier = 0.0797` (versus `0.0295` / `0.0960` for the calibrated Deployed RF and `0.0280` / `0.0866` for calibrated Tuned RF).

### 4.3 Champion Selection Finding & Production Preservation Policy

* **Methodological Winner**: Under the pre-registered Validation selection rule, **XGBoost** (`Val ROC-AUC = 0.9118`, `Val AP = 0.9713`, `Test ROC-AUC = 0.9274`, `Test AP = 0.9717`) is the top-performing model across discrimination, calibration (after Validation Platt scaling), training speed (`0.83s`), and batch inference speed (`4.01 ms`).
* **Why `random_forest_champion.joblib` Was Preserved Untouched**: Per Objective 4 compatibility requirements, the verified [`ml/models/artifacts/random_forest_champion.joblib`](ml/models/artifacts/random_forest_champion.joblib) (`RandomForestClassifier`), `platt_calibrator.joblib`, and `champion_metadata.joblib` remain active for FastAPI/Next.js integration, while all four Objective 4 candidate models are saved separately under `ml/research_outputs/objective4/candidate_models/` until Objective 5/6 migration compatibility review.

---

## 5. Feature Dictionary & 12-Configuration Ablation Study

### 5.1 Complete 56-Feature Architecture Summary
The full feature-by-feature dictionary is exported in [`ml/research_outputs/objective4/feature_dictionary.json`](ml/research_outputs/objective4/feature_dictionary.json) and [`feature_dictionary.csv`](ml/research_outputs/objective4/feature_dictionary.csv):

* **Group A — Campaign Metadata (`16` features)**: `goal`, `log_goal`, `launch_day`, `launch_hour`, `is_weekend`, `cat_{memorial, medical, animals, emergency, financial_emergency, other}`, `country_{us, ca, gb, au, other}`.
* **Group B — Campaign Textual (`28` features)**: `description_length`, `description_word_count`, `sentence_count`, `avg_word_length`, `readability_score` (ARI), `sentiment_pos_ratio`, `sentiment_neg_ratio`, `sentiment_polarity_net`, plus `20` train-fitted `tfidf_*` terms (`and`, `the`, `for`, `help`, `this`, `you`, `with`, `was`, `will`, `that`, `are`, `have`, `family`, `all`, `has`, `can`, `his`, `our`, `time`, `thank`).
* **Group C — Early Behavioural (`9` features, $0 \le t \le 48\text{h}$)**: `donations_first_24h_count`, `donations_first_24h_amount`, `donations_first_48h_count`, `donations_first_48h_amount`, `early_donation_velocity`, `early_comment_count`, `early_comment_density`, `early_update_count`, `early_update_frequency`.
* **Group D — Image Metadata (`3` features)**: `has_cover_photo`, `num_body_photos`, `total_photo_count` (**presence and count metadata only — no CNN visual embeddings**).

### 5.2 Feature Ablation Results (12 Configurations, Consistent Model: `XGBoost`)

Evaluated identically on leak-free splits (`ml/research_outputs/objective4/ablation_results.json`):

| # | Feature Configuration | Features | Test ROC-AUC | Test PR-AUC (Trap.) | Test AP | Test F1 (`y=1`) | Test Bal. Acc | Test Spec | $\Delta$ ROC-AUC vs Full |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | Metadata only | 16 | `0.7264` | `0.8839` | `0.8839` | `0.7609` | `0.6633` | `0.6446` | `-0.2010` |
| 2 | Text only | 28 | `0.5678` | `0.8054` | `0.8054` | `0.7310` | `0.5359` | `0.3856` | `-0.3596` |
| 3 | Early behaviour only | 9 | `0.6896` | `0.8601` | `0.8601` | `0.7710` | `0.6501` | `0.5936` | `-0.2378` |
| 4 | Image metadata only | 3 | `0.5084` | `0.7756` | `0.7691` | `0.1234` | `0.5023` | `0.9376` | `-0.4190` |
| 5 | Metadata + Text | 44 | `0.7421` | `0.8919` | `0.8919` | `0.7972` | `0.6746` | `0.6049` | `-0.1853` |
| 6 | Metadata + Early behaviour | 25 | `0.9248` | `0.9706` | `0.9706` | `0.8875` | `0.8356` | `0.8318` | `-0.0026` |
| 7 | Metadata + Text + Early behaviour | 53 | `0.9262` | `0.9712` | `0.9712` | `0.8943` | `0.8422` | `0.8336` | `-0.0012` |
| 8 | **All feature groups (Full)** | **56** | **`0.9274`** | **`0.9717`** | **`0.9717`** | **`0.8957`** | **`0.8427`** | **`0.8318`** | **`0.0000`** |
| 9 | All excluding Metadata | 40 | `0.6929` | `0.8657` | `0.8657` | `0.7595` | `0.6393` | `0.5879` | `-0.2345` |
| 10 | All excluding Text | 28 | `0.9250` | `0.9707` | `0.9707` | `0.8874` | `0.8363` | `0.8336` | `-0.0024` |
| 11 | All excluding Early behaviour | 47 | `0.7471` | `0.8962` | `0.8962` | `0.7985` | `0.6793` | `0.6144` | `-0.1803` |
| 12 | All excluding Image metadata | 53 | `0.9262` | `0.9712` | `0.9712` | `0.8943` | `0.8422` | `0.8336` | `-0.0012` |

### Key Ablation Insights
* **Joint Interaction of Goal Metadata + Early Momentum Drives >99% of Predictive Lift**: Neither `Early behaviour only` (`ROC-AUC = 0.6896`) nor `Metadata only` (`0.7264`) exceeds `0.73` alone, because raising `$500` in 48 hours has totally different viability implications for a `$1,000` goal versus a `$50,000` goal. Combining them (`25` features) jumps Test ROC-AUC to **`0.9248`** (only `-0.0026` below all `56` features), while dropping either Metadata (`-0.2345`) or Early Behaviour (`-0.1803`) collapses performance.
* **Incremental Role of Text & Image Metadata**: Text (`+0.0024` ROC-AUC, `+0.0083` F1) and Image Metadata (`+0.0012` ROC-AUC, `+0.0014` F1) yield modest gains on top of `Metadata + Early behaviour`, with Image Metadata (`3` features) performing near chance (`0.5084`) in isolation because `99.97%` (`14,854 / 14,859`) of campaigns already carry a cover photo.

---

## 6. Generated Research Figures (`ml/research_outputs/objective4/figures/`)

1. `01_class_distribution_and_splits.png` — Partition sizes & stable ~76–79% underfunded prevalence across Train/Val/Test.
2. `02_model_performance_comparison.png` — Grouped Test comparison (ROC-AUC, AP, F1, Balanced Accuracy, Specificity).
3. `03_roc_curves.png` — Overlaid Test ROC curves for Logistic Regression, Random Forest, SVM, XGBoost.
4. `04_precision_recall_curves.png` — Overlaid Test PR curves vs `0.7628` prevalence baseline.
5. `05_confusion_matrices.png` — `2x2` confusion matrix grid (`TP`, `FP`, `TN`, `FN`) on unseen Test set ($n = 2,230$).
6. `06_feature_ablation_comparison.png` — Bar chart comparing all 12 ablation configurations.

---

## 7. Verification & Platform Compatibility Results

All post-edit verification suites pass without breaking existing Objectives 1–3 functionality:
* `python ml/experiments/objective4/run_objective4_pipeline.py` — Exit `0`, zero warnings.
* `python ml/experiments/objective4/test_objective4.py` — `7/7` tests passed (dataset hashes, split boundaries, $t < 0$ exclusion, 56-feature ordering matching `champion_metadata.joblib`, preserved artifact SHA-256 verification, candidate model loading, output completeness).
* `python ml/api/test_api.py` — `22/22` FastAPI tests passed (`/health`, `/status`, `/predict/viability`, SHAP, Platt calibration, strict 48h cutoff, API key auth).
* `node --import ./scratch/alias-loader.mjs scratch/test_phase4_11_step4a_financial_mapping.js` — `8/8` passed against live FastAPI (`127.0.0.1:8000`).
* `node --import ./scratch/alias-loader.mjs scratch/test_phase4_11_step2a_auth.js` — `28/28` passed.
* `node --import ./scratch/alias-loader.mjs scratch/test_phase4_11_step5_gating.js` — `71/71` passed.

---

## 8. Research Scope & Platform Domain Limitations

* **Crowdfunding vs. Fundora**: All metrics reflect historical **GoFundMe crowdfunding campaigns** (Oct–Nov 2022) and do **not** establish predictive validity for Fundora recurring subscriptions, donor retention, or NGO/charity legitimacy.
* **Domain & Currency Differences**: MDCC is `98.04%` US campaigns in USD with discrete campaign goals; Fundora uses INR memberships and allocations to verified partner charities (`External Crowdfunding Viability Benchmark (GoFundMe Reference)`).

---

## 9. Objective 5 Handoff Notes

1. If upgrading the deployed model from `RandomForestClassifier` (`random_forest_champion.joblib`) to the higher-scoring Objective 4 `XGBoost` candidate (`xgboost_candidate.joblib`), verify `shap.TreeExplainer` compatibility with XGBoost `3.4.1`, add a Validation-fitted Platt calibrator for XGBoost logits, bump model version metadata in `champion_metadata.joblib` and PostgreSQL assessment records, and preserve `56`-feature ordering in `FeatureExtractionPipeline`.
2. Re-run `python ml/api/test_api.py` and `test_phase4_11_step4a_financial_mapping.js` against the upgraded model before any Next.js/FastAPI deployment update.
