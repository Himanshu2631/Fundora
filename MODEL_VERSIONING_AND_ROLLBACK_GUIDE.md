# Fundora / Sahayata — Model Versioning & Rollback Guide

This guide documents the Objective 5 versioned serving architecture under `ml/models/artifacts/bundles/`, cryptographic SHA-256 verification, legacy preservation policy, and instantaneous rollback back to the Objective 1–4 Random Forest model.

---

## 1. Versioned Bundle Directory Layout

```
ml/models/artifacts/
├── random_forest_champion.joblib          # UNTOUCHED legacy RF binary (SHA-256: 3f20d79e038bc77d...)
├── platt_calibrator.joblib                # UNTOUCHED legacy RF calibrator (SHA-256: 0bb1e5c2ac1d4106...)
├── champion_metadata.joblib               # UNTOUCHED legacy RF metadata (SHA-256: 78db27ea6b77d29f...)
└── bundles/
    ├── xgboost_mdcc_48h_v1/               # ACTIVE DEFAULT SERVING BUNDLE
    │   ├── model.ubj                      # Native XGBoost Universal Binary JSON
    │   ├── model.joblib                   # Scikit-learn wrapper XGBClassifier
    │   ├── calibrator.joblib              # Validation-fitted raw-margin Platt LogisticRegression
    │   ├── preprocessing_config.json      # Train-only TF-IDF vocab + IDF + 56 feature order
    │   └── manifest.json                  # Bundle metadata, hashes, split IDs, pinned deps
    ├── random_forest_mdcc_48h_v1/         # IMMUTABLE ROLLBACK BUNDLE
    │   ├── preprocessing_config.json      # Legacy feature schema config
    │   └── manifest.json                  # References immutable ../../ RF .joblib + SHA-256 digests
    └── xgboost_compact_25_v1/             # INACTIVE RESEARCH ARCHIVE (active_in_serving: false)
        ├── model.ubj
        ├── calibrator.joblib
        ├── preprocessing_config.json      # 25 Metadata + Early Behaviour features
        └── manifest.json
```

---

## 2. Fail-Closed Integrity & Compatibility Guarantees

1. **SHA-256 Verification on Startup**: [`ViabilityPredictor.load_artifacts`](ml/api/predictor.py) verifies every file listed in `manifest.json -> artifact_hashes_sha256` prior to loading. Any missing file or tampered byte causes `ModelArtifactError` and HTTP `503` on inference.
2. **Train-Only TF-IDF Isolation**: `xgboost_mdcc_48h_v1` explicitly constructs `FeatureExtractionPipeline(vocabulary=preproc["tfidf_vocabulary"], idf_dict=preproc["tfidf_idf_weights"])` from `tfidf_fitted_on: "train_split_10401_only"`, preventing accidental fallback to full-corpus legacy `DEFAULT_IDF_WEIGHTS`.
3. **Runtime Schema Verification**: On bundle startup, the predictor runs a schema probe to assert extracted feature names match `manifest["n_features"]` (`56`) in exact training order.
4. **Historical Database Record Preservation**: [`lib/ml/assessmentService.js`](lib/ml/assessmentService.js) and [`lib/ml/adminAssessmentService.js`](lib/ml/adminAssessmentService.js) store explicit `model_name`, `model_type`, and `model_version` per row and derive `is_historical_model` / `explanation_output_type` cleanly without altering prior Random Forest records (such as staging ID `402bcefb-5efa-48de-953d-2016a06db930`).

---

## 3. Instant Safe Rollback Procedure (XGBoost -> Random Forest)

### Option A — Environment Variable Rollback (Recommended, Zero Code Edit)
Set `ACTIVE_MODEL_BUNDLE=random_forest_mdcc_48h_v1` and restart FastAPI:

```powershell
$env:ACTIVE_MODEL_BUNDLE = "random_forest_mdcc_48h_v1"
python -m uvicorn ml.api.main:app --host 127.0.0.1 --port 8000
```

Verify rollback via `GET /status`:
- `active_bundle`: `"random_forest_mdcc_48h_v1"`
- `model_type`: `"RandomForestClassifier"`
- `explanation_output_type`: `"raw_probability_rf"`
- `calibration_status`: includes `"Platt Scaling (Sigmoid) (bundle=random_forest_mdcc_48h_v1)"`

### Option B — Direct Legacy Path Override
Set `MODEL_ARTIFACT_PATH=ml/models/artifacts/random_forest_champion.joblib` and `METADATA_ARTIFACT_PATH=ml/models/artifacts/champion_metadata.joblib`.

### Reverting Back to XGBoost Champion
Unset `ACTIVE_MODEL_BUNDLE` (or set `ACTIVE_MODEL_BUNDLE=xgboost_mdcc_48h_v1`) and restart FastAPI. Next.js (`app/api/admin/...`, `lib/ml/assessmentService.js`) requires zero code modifications during rollback because it persists whichever `prediction.model` metadata FastAPI returns.
