# Sahayata / Fundora — ML Research Reproducibility Guide (Objective 4)

This guide documents the exact dependencies, cryptographic hashes, commands, configuration snapshots, and safety boundaries required to reproduce all Objective 4 experiments from scratch without overwriting the active FastAPI production-compatible artifacts.

---

## 1. Environment & Dependency Versions

Verified local Python environment (matching [`ml/requirements.txt`](ml/requirements.txt)):

| Package | Version | Role |
| :--- | :--- | :--- |
| **Python** | `3.13.15` | Runtime |
| **scikit-learn** | `1.9.0` | Logistic Regression, Random Forest, SVM (`LinearSVC`/`SVC`), imputation, scaling, metrics |
| **xgboost** | `3.4.1` | Gradient boosted trees (`XGBClassifier`) |
| **shap** | `0.52.0` | Tree SHAP explanations (`ml/explainability/`) |
| **pandas** | `3.0.5` | Tabular manipulation |
| **numpy** | `2.5.2` | Matrix operations |
| **joblib** | `1.6.0` | Model serialization |
| **matplotlib** | `3.11.1` | 300-DPI research figures |

Install dependencies in a clean virtual environment:

```bash
pip install -r ml/requirements.txt
```

---

## 2. Dataset & Artifact Cryptographic Inventory

* **Dataset Source**: MDCC (Multimodal Dynamic Dataset for Donation-based Crowdfunding Campaigns; GoFundMe, CIKM 2023; Zenodo DOI: `10.5281/zenodo.8287320`).
* **Raw File**: `ml/data/raw_data.csv` (`75,082,105` bytes — excluded from Git via `.gitignore`; must be obtained under MDCC academic terms).
* **Raw Dataset SHA-256**: `28656b9827076b7780f00f7edb4b0ba9ab6f4f4a9d09ed7fc25c03557a5d310b`
* **Fixed Random Seed**: `42` across all models, samplers, and calibrators.
* **Chronological Split ID Hashes** (`campaign_ids_sha256` from [`ml/research_outputs/objective4/config.json`](ml/research_outputs/objective4/config.json)):
  * **Train (`n = 10,401`, 70%)**: `a62e56580ea2e71b72e6303a09b8ea29eaf8856a53171aa125cf61c6989fbd72` (`2022-10-16 00:15:16` to `2022-11-08 17:46:30`)
  * **Validation (`n = 2,228`, 15%)**: `3f9ae617d69815a558c6cd3daadef64a85964c3b9c52ef677ded49b50973154a` (`2022-11-08 17:48:41` to `2022-11-14 10:22:08`)
  * **Test (`n = 2,230`, 15%)**: `013f90b5234fb11c31d82b790ee679ae68804d45bd9c45b453d9cb192e8c9c9f` (`2022-11-14 10:22:32` to `2022-11-20 12:30:52`)

### Preserved FastAPI Champion Artifacts (Untouched)

| Artifact Path | Size (bytes) | SHA-256 | Status |
| :--- | :---: | :--- | :--- |
| [`ml/models/artifacts/random_forest_champion.joblib`](ml/models/artifacts/random_forest_champion.joblib) | `821,993` | `3f20d79e038bc77d35730abee608176d4071b51fb352c4d339c8ef3e82b3dc16` | Preserved intact |
| [`ml/models/artifacts/platt_calibrator.joblib`](ml/models/artifacts/platt_calibrator.joblib) | `974` | `0bb1e5c2ac1d4106324d9a126833a605372c7e3e25db4f99b969b544f61bdf3a` | Preserved intact |
| [`ml/models/artifacts/champion_metadata.joblib`](ml/models/artifacts/champion_metadata.joblib) | `1,314` | `78db27ea6b77d29f415135cfd61f3bc3cc3bf792ab3cb91010c842f77c713826` | Preserved intact |

Candidate Objective 4 models (`logistic_regression_candidate.joblib`, `random_forest_candidate.joblib`, `svm_candidate.joblib`, `xgboost_candidate.joblib`) are saved separately in `ml/research_outputs/objective4/candidate_models/` (gitignored) so the active 56-feature Random Forest inference service remains unaffected.

---

## 3. Exact Reproduction Commands

All commands run from the repository root (`Fundora/`):

### 3.1 Preprocessing & Feature Extraction Verification
```bash
python ml/experiments/run_preprocessing_pipeline.py
```

### 3.2 Complete Objective 4 Pipeline (Audit + 4-Model Tuning + 12-Config Ablation + 6 Figures)
```bash
python ml/experiments/objective4/run_objective4_pipeline.py
```
Outputs written to `ml/research_outputs/objective4/`:
* `config.json` — Seed, split hashes, train-only TF-IDF vocabulary/IDF dictionary, model hyperparameters, environment versions
* `dataset_audit.json` — Raw/clean counts, category/country/goal/raised stats, 48h dynamic event counts
* `leakage_audit.json` — Split boundary checks, legacy vs leak-free metric comparison, 24h boundary-gap sensitivity
* `feature_dictionary.json` & `feature_dictionary.csv` — Complete 56-feature dictionary
* `model_comparison.json` & `model_comparison.csv` — Majority baseline, preserved RF, Logistic Regression, Random Forest, SVM, XGBoost (Val & Test metrics)
* `ablation_results.json` & `ablation_results.csv` — All 12 required feature-group ablation configurations
* `figures/01_*.png` through `figures/06_*.png` — 300-DPI research charts

### 3.3 Automated ML & Platform Compatibility Tests
```bash
# 1. Objective 4 integrity, leakage, contract & output tests
python ml/experiments/objective4/test_objective4.py

# 2. FastAPI live endpoint & 56-feature contract tests
python ml/api/test_api.py

# 3. JavaScript financial payload mapper (with FastAPI running on 127.0.0.1:8000)
node --import ./scratch/alias-loader.mjs scratch/test_phase4_11_step4a_financial_mapping.js

# 4. ML admin authorization & public research gating suites
node --import ./scratch/alias-loader.mjs scratch/test_phase4_11_step2a_auth.js
node --import ./scratch/alias-loader.mjs scratch/test_phase4_11_step5_gating.js
```

---

## 4. Redistribution & Git Hygiene Notes

* **Raw Dataset (`ml/data/*.csv`, `*.json`, `*.pickle`, `*.pkl`)**: Ignored in `.gitignore`; do not redistribute raw scraped GoFundMe records in public repositories.
* **Candidate Model Binaries (`ml/research_outputs/objective4/candidate_models/`)**: Ignored in `.gitignore` to keep large trained binaries out of version control while preserving lightweight JSON/CSV/PNG research outputs and scripts.
