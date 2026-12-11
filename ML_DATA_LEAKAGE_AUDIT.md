# Sahayata / Fundora — ML Data Leakage & Temporal Integrity Audit (Objective 4)

**Audit Target**: MDCC GoFundMe Crowdfunding Dataset (`ml/data/raw_data.csv`) & 56-Feature Early-Viability Pipeline  
**Prediction Horizon**: Strictly First **48 Hours** Post-Launch ($t \in [0, 172800]$ seconds)  
**Target Definition**: $y = 1$ if $\text{raised} < \text{goal}$ (**Underfunded / Viability Risk**); $y = 0$ if $\text{raised} \ge \text{goal}$ (**Funded**)  
**Artifact Provenance**: Verified directly against [`ml/research_outputs/objective4/leakage_audit.json`](ml/research_outputs/objective4/leakage_audit.json) and [`ml/research_outputs/objective4/dataset_audit.json`](ml/research_outputs/objective4/dataset_audit.json).

---

## 1. Executive Summary of Audit Findings

We conducted a complete dataset, feature-by-feature, and pipeline temporal leakage audit on all **14,961 raw campaigns** (**14,859 clean unique campaigns** after removing **102** duplicate `campaign_id` rows).

| Audit Area | Status | Empirical Finding | Action Taken |
| :--- | :--- | :--- | :--- |
| **Target Variables (`raised`, final counts)** | **SAFE (Excluded from X)** | Final `raised` ($45–$199,516) and post-48h donation/update/comment counts (`528,353` post-48h donations excluded) are strictly omitted from `X`. | Verified & unit-tested |
| **Chronological Partitioning (70/15/15)** | **SAFE (Zero Boundary Ties)** | Sorted by `launch_date`: Train (`2022-10-16 00:15:16`..`2022-11-08 17:46:30`, $n=10{,}401$), Val (`2022-11-08 17:48:41`..`2022-11-14 10:22:08`, $n=2{,}228$), Test (`2022-11-14 10:22:32`..`2022-11-20 12:30:52`, $n=2{,}230$). Zero ID overlap or timestamp ties. | Verified with SHA-256 split hashes |
| **Pre-Launch / Negative Timestamps ($t < 0$)** | **DEFECT FOUND & FIXED** | `raw_data.csv` contains **452** donation events (`-386,156s` to `-143s`) and **19** comment events with $t < 0$. Legacy `ml/features/early_behavior_features.py` used `sec <= cutoff_48_sec`, admitting $t < 0$ events (while `ml/api/predictor.py` dropped them). | Patched [`ml/features/early_behavior_features.py`](ml/features/early_behavior_features.py) to enforce `0.0 <= sec <= cutoff` |
| **TF-IDF IDF Fit Scope (`DEFAULT_IDF_WEIGHTS`)** | **SUBTLE LEAKAGE FOUND & FIXED** | Legacy `DEFAULT_IDF_WEIGHTS` in `ml/features/text_features.py` matched all **14,859** campaigns (`max diff = 0.0`) rather than **Train-only (`10,401`)** (`max diff = 0.008002`), whereas the top-20 vocabulary itself happened to be identical on Train vs Full. | Fitted TF-IDF vocabulary & IDF strictly on `train` inside Objective 4 pipeline; legacy weights documented for deployed compatibility |
| **Scaling, Imputation & Platt Calibration** | **SAFE** | `SimpleImputer`, `StandardScaler`, and `LogisticRegression` Platt calibration (`platt_calibrator.joblib` & Objective 4 SVM/RF/XGB calibrators) are fitted strictly on Train (preprocessing) or Validation (Platt), never Test. | Verified in [`ml/experiments/objective4/run_objective4_pipeline.py`](ml/experiments/objective4/run_objective4_pipeline.py) |
| **Cross-Split Duplicate Narratives** | **LOW-RISK NATURAL REPEAT (1 pair)** | `14,843` unique descriptions across `14,859` campaigns. Exactly **1** narrative text appears in both Train (`yxse8-rescue-paws`, `2022-10-21`) and Test (`ewsqa-rescue-paws`, `2022-11-15`), `0` in Val&Test or Train&Val. They are distinct campaigns (`$528` vs `$1,359` raised) by a repeat animal-rescue fundraiser, not duplicate IDs. | Retained & documented |
| **Static Scrape Snapshot Assumptions** | **KNOWN DATASET LIMITATION** | `clean_description`, `cover_photo`, `num_photo_main_body`, and target `raised` come from the public archive snapshot (`0.07` to `217.74` days active; median `21.12` days, p90 `78.95` days). GoFundMe campaigns lack fixed deadlines or field edit logs, and outcomes of late-Train campaigns (`2022-11-08`) would not have settled in real time before Validation (`2022-11-08 17:48:41`). | Explicitly documented; 24h boundary-gap sensitivity verified |

---

## 2. Feature-by-Feature Temporal Leakage Audit (All 56 Features)

| # | Feature Group | Count | Inputs Audited | Excluded Future Information | Cutoff & Snapshot Notes |
| :---: | :--- | :---: | :--- | :--- | :--- |
| 1 | **A. Campaign Metadata** | 16 | `goal`, `log_goal`, `launch_day`, `launch_hour`, `is_weekend`, 6 `cat_*`, 5 `country_*` | `raised`, final status, final duration | `goal` and `category` are set at launch ($t=0$). Minor caveat: MDCC lacks edit timestamps if a creator revised a goal after launch; currency is platform-native without FX normalization (`98.04%` US). |
| 2 | **B. Campaign Textual** | 28 | `description_length`, `description_word_count`, `sentence_count`, `avg_word_length`, `readability_score`, 3 sentiment ratios, 20 `tfidf_*` | `comment_text`, `update_text` (excluded from text features completely), target labels | Extracted from `clean_description` / `raw_description`. Snapshot caveat: late edits to story text cannot be rolled back in MDCC because edit timestamps are absent. TF-IDF vocabulary/IDF fitted on **Train only** in Objective 4. |
| 3 | **C. Early Behavioural** | 9 | `donations_first_24h_count`, `donations_first_24h_amount`, `donations_first_48h_count`, `donations_first_48h_amount`, `early_donation_velocity`, `early_comment_count`, `early_comment_density`, `early_update_count`, `early_update_frequency` | `528,353` post-48h donations, post-48h comments (`26,067`), post-48h updates (`13,414`), and `452` negative-elapsed donations / `19` negative-elapsed comments | Strictly bounded to $0 \le t \le 86{,}400\text{s}$ (24h) and $0 \le t \le 172{,}800\text{s}$ (48h) in both [`ml/features/early_behavior_features.py`](ml/features/early_behavior_features.py) and [`ml/api/predictor.py`](ml/api/predictor.py). |
| 4 | **D. Image Metadata** | 3 | `has_cover_photo`, `num_body_photos`, `total_photo_count` | Visual CNN embeddings (none computed), post-48h photo edit history (not available in MDCC) | Metadata presence/counts only (not computer-vision embeddings). Same static-snapshot edit caveat as story descriptions. |

---

## 3. Empirical Impact of Leakage Remediation

To measure whether the two discovered pipeline issues (full-corpus `DEFAULT_IDF_WEIGHTS` with max abs diff `0.008002` + `452` negative donation timestamps / `19` negative comments) inflated previously reported metrics, we evaluated the **exact preserved deployed model** ([`ml/models/artifacts/random_forest_champion.joblib`](ml/models/artifacts/random_forest_champion.joblib)) on both the legacy feature matrix and the leak-free feature matrix on the unseen Test set ($n = 2{,}230$):

| Evaluation Matrix (`random_forest_champion.joblib`, Test $n=2{,}230$) | Test Accuracy | Test Precision | Test Recall | Test F1 | Test ROC-AUC | Test PR-AUC (AP) | Test Brier |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Legacy Feature Pipeline** (`sec <= 172800`, full-corpus IDF) | `0.8135` | `0.9446` | `0.8025` | `0.8678` | `0.9027` | `0.9607` | `0.1460` |
| **Clean Leak-Free Pipeline** (`0 <= sec <= 172800`, train-only IDF) | `0.8130` | `0.9440` | `0.8025` | `0.8675` | `0.9008` | `0.9589` | `0.1463` |
| **Clean Pipeline + Preserved Platt Calibrator** | `0.8740` | `0.8949` | `0.9459` | `0.9197` | `0.9008` | `0.9589` | `0.0960` |

**Impact Magnitude**: Fixing negative timestamps and train-only IDF affects `2,200 / 2,230` test rows at tiny TF-IDF decimal precision (`<= 0.008`), shifting Test ROC-AUC by only `-0.0019` (`0.9027 -> 0.9008`). Thus, the platform's predictive signal is **genuine** and not an artifact of leakage.

---

## 4. Temporal Gap & Outcome Observability Verification

* **24-Hour Split Buffer Sensitivity**: Filtering Test campaigns launched at least 24 hours after `val_end` (`2022-11-14 10:22:08`, yielding $n = 1{,}718$ campaigns) yields Test ROC-AUC `0.9152` and Test F1 `0.8733` on the preserved Random Forest, confirming boundary proximity does not inflate results.
* **Outcome Observability Caveat (Archive Snapshot Design)**: Every campaign's `raised` amount matches `sum(donation_amount)` within `$1` (`14,859 / 14,859`). Observed campaign activity spans `0.07` to `217.74` days (median `21.12` days, p90 `78.95` days). Because GoFundMe campaigns do not enforce fixed closing deadlines and MDCC was scraped at a single post-campaign archive date, partitioning strictly by `launch_date` prevents future-launch leakage while assuming final goal status from the archive snapshot. In a strict live-deployment retraining loop, training labels for recent campaigns must wait until an outcome maturity horizon (e.g. 60–90 days post-launch) has elapsed.
