"""
Objective 5 Master Reproducible Pipeline:
1. Build versioned XGBoost serving bundle (xgboost_mdcc_48h_v1) + immutable RF rollback manifest
2. Archive compact 25-feature XGBoost alternative (xgboost_compact_25_v1)
3. Evaluate Validation-fitted Platt calibration on raw margins vs Isotonic & constant baselines
4. Compute exact Tree SHAP global attributions across 2,230 held-out MDCC Test campaigns
5. Extract 5 representative individual held-out MDCC examples with SHAP waterfall plots
6. Generate publication-quality figures & consolidated JSON/CSV summaries under ml/research_outputs/objective5/
"""

import csv
import json
import os
import platform
import sys
from datetime import datetime, timezone
from typing import Any, Dict, List

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import shap
import sklearn
import xgboost as xgb
from sklearn.isotonic import IsotonicRegression

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

from ml.explainability.calibration import evaluate_calibration
from ml.explainability.local_explainer import LocalCampaignExplainer, get_risk_level
from ml.explainability.tree_explainer import SHAPTreeExplainer
from ml.experiments.objective4.common import (
    SEED,
    evaluate_predictions,
    fit_platt_on_scores_val_only,
    get_feature_group_indices,
    load_and_prepare_chronological_splits,
    sha256_file,
)
from ml.features.metadata_features import CATEGORIES, COUNTRIES
from ml.features.text_features import DEFAULT_CHAMPION_VOCAB, DEFAULT_IDF_WEIGHTS

OUT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../research_outputs/objective5"))
FIG_DIR = os.path.join(OUT_DIR, "figures")
BUNDLES_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../models/artifacts/bundles"))
OBJ4_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../research_outputs/objective4"))


def save_json(path: str, payload: Any) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)


def save_csv(path: str, rows: List[Dict[str, Any]], fieldnames: List[str]) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for r in rows:
            writer.writerow({k: r.get(k, "") for k in fieldnames})


def build_serving_bundles(prep: Dict[str, Any]) -> Dict[str, Any]:
    """Creates versioned serving bundles without touching legacy RF artifacts."""
    os.makedirs(BUNDLES_DIR, exist_ok=True)
    X_train, y_train = prep["X_train"], prep["y_train"]
    X_val, y_val = prep["X_val"], prep["y_val"]
    X_test, y_test = prep["X_test"], prep["y_test"]
    fnames = prep["feature_names"]

    # Load verified Objective 4 XGBoost candidate
    cand_path = os.path.join(OBJ4_DIR, "candidate_models", "xgboost_candidate.joblib")
    xgb_model = joblib.load(cand_path)

    # Fit Platt calibrator strictly on Validation raw margins (output_margin=True)
    val_margins = xgb_model.predict(X_val, output_margin=True)
    platt_cal = fit_platt_on_scores_val_only(val_margins, y_val)

    # 1. Active Champion Bundle: xgboost_mdcc_48h_v1
    xgb_dir = os.path.join(BUNDLES_DIR, "xgboost_mdcc_48h_v1")
    os.makedirs(xgb_dir, exist_ok=True)
    ubj_path = os.path.join(xgb_dir, "model.ubj")
    jb_path = os.path.join(xgb_dir, "model.joblib")
    cal_path = os.path.join(xgb_dir, "calibrator.joblib")
    prep_path = os.path.join(xgb_dir, "preprocessing_config.json")
    manifest_path = os.path.join(xgb_dir, "manifest.json")

    xgb_model.get_booster().save_model(ubj_path)
    joblib.dump(xgb_model, jb_path)
    joblib.dump(
        {
            "method": "platt_sigmoid",
            "input_space": "raw_margin_log_odds",
            "fitted_on": "validation_split_2228",
            "calibrator": platt_cal,
            "coef": [float(x) for x in platt_cal.coef_.ravel()],
            "intercept": [float(x) for x in platt_cal.intercept_.ravel()],
        },
        cal_path,
    )

    prep_cfg = {
        "feature_schema_version": "mdcc_48h_56_v1",
        "window_hours": 48.0,
        "exclude_negative_elapsed": True,
        "n_features": len(fnames),
        "feature_names": fnames,
        "categories": list(CATEGORIES),
        "countries": list(COUNTRIES),
        "tfidf_fitted_on": "train_split_10401_only",
        "tfidf_vocabulary": prep["train_tfidf_vocab"],
        "tfidf_idf_weights": prep["train_tfidf_idf"],
        "positive_class": 1,
        "class_semantics": {
            "0": "Funded (raised >= goal)",
            "1": "Underfunded / High Viability Risk (raised < goal)",
        },
        "viability_score_formula": "round(100 * (1 - calibrated_underfunding_probability))",
        "risk_tiers": {
            "LOW RISK": "70-100",
            "MEDIUM RISK": "40-69",
            "HIGH RISK": "0-39",
        },
    }
    save_json(prep_path, prep_cfg)

    val_p_cal = platt_cal.predict_proba(val_margins.reshape(-1, 1))[:, 1]
    test_margins = xgb_model.predict(X_test, output_margin=True)
    test_p_cal = platt_cal.predict_proba(test_margins.reshape(-1, 1))[:, 1]

    xgb_manifest = {
        "bundle_id": "xgboost_mdcc_48h_v1",
        "model_id": "xgboost_mdcc_48h_v1",
        "model_name": "XGBoost Champion",
        "model_type": "XGBClassifier",
        "model_version": "xgboost_mdcc_48h_v1",
        "feature_schema_version": "mdcc_48h_56_v1",
        "n_features": len(fnames),
        "explanation_output_type": "raw_margin_log_odds",
        "calibration": "Platt Scaling on Raw Margin (Val-fitted)",
        "calibration_input_space": "raw_margin_log_odds",
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "raw_dataset_sha256": prep["raw_csv_sha256"],
        "splits_metadata": prep["splits_metadata"],
        "hyperparameters": {
            "n_estimators": 250,
            "max_depth": 4,
            "learning_rate": 0.05,
            "subsample": 0.8,
            "colsample_bytree": 0.8,
            "scale_pos_weight": round(float((len(y_train) - np.sum(y_train)) / np.sum(y_train)), 4),
            "random_state": SEED,
        },
        "dependencies": {
            "python": platform.python_version(),
            "xgboost": xgb.__version__,
            "scikit_learn": sklearn.__version__,
            "shap": shap.__version__,
            "joblib": joblib.__version__,
            "numpy": np.__version__,
        },
        "files": {
            "model_ubj": "model.ubj",
            "model_joblib": "model.joblib",
            "calibrator_joblib": "calibrator.joblib",
            "preprocessing_config": "preprocessing_config.json",
        },
        "artifact_hashes_sha256": {
            "model.ubj": sha256_file(ubj_path),
            "model.joblib": sha256_file(jb_path),
            "calibrator.joblib": sha256_file(cal_path),
            "preprocessing_config.json": sha256_file(prep_path),
        },
        "validation_metrics_calibrated": evaluate_predictions(y_val, val_p_cal),
        "test_metrics_calibrated": evaluate_predictions(y_test, test_p_cal),
    }
    save_json(manifest_path, xgb_manifest)

    # 2. Immutable Random Forest Rollback Bundle Manifest
    rf_dir = os.path.join(BUNDLES_DIR, "random_forest_mdcc_48h_v1")
    os.makedirs(rf_dir, exist_ok=True)
    rf_prep_path = os.path.join(rf_dir, "preprocessing_config.json")
    rf_manifest_path = os.path.join(rf_dir, "manifest.json")

    rf_model_abs = os.path.abspath(os.path.join(BUNDLES_DIR, "..", "random_forest_champion.joblib"))
    rf_cal_abs = os.path.abspath(os.path.join(BUNDLES_DIR, "..", "platt_calibrator.joblib"))
    rf_meta_abs = os.path.abspath(os.path.join(BUNDLES_DIR, "..", "champion_metadata.joblib"))
    rf_meta = joblib.load(rf_meta_abs)

    save_json(
        rf_prep_path,
        {
            "feature_schema_version": "mdcc_48h_56_legacy_rf_v1",
            "window_hours": 48.0,
            "exclude_negative_elapsed": True,
            "n_features": len(rf_meta.get("feature_names", fnames)),
            "feature_names": rf_meta.get("feature_names", fnames),
            "tfidf_vocabulary": list(DEFAULT_CHAMPION_VOCAB),
            "tfidf_idf_weights": dict(DEFAULT_IDF_WEIGHTS),
            "positive_class": 1,
        },
    )
    rf_manifest = {
        "bundle_id": "random_forest_mdcc_48h_v1",
        "model_id": "random_forest_mdcc_48h_v1",
        "model_name": "Random Forest Champion",
        "model_type": "RandomForestClassifier",
        "model_version": "1.0.0",
        "feature_schema_version": "mdcc_48h_56_legacy_rf_v1",
        "n_features": 56,
        "explanation_output_type": "raw_probability_rf",
        "calibration": "Platt Scaling (Sigmoid)",
        "calibration_input_space": "raw_probability_rf",
        "is_rollback_bundle": True,
        "files": {
            "model_joblib": "../../random_forest_champion.joblib",
            "calibrator_joblib": "../../platt_calibrator.joblib",
            "metadata_joblib": "../../champion_metadata.joblib",
            "preprocessing_config": "preprocessing_config.json",
        },
        "artifact_hashes_sha256": {
            "../../random_forest_champion.joblib": sha256_file(rf_model_abs),
            "../../platt_calibrator.joblib": sha256_file(rf_cal_abs),
            "../../champion_metadata.joblib": sha256_file(rf_meta_abs),
            "preprocessing_config.json": sha256_file(rf_prep_path),
        },
    }
    save_json(rf_manifest_path, rf_manifest)

    # 3. Archived Compact 25-Feature Alternative: xgboost_compact_25_v1
    groups = get_feature_group_indices(fnames)
    compact_idxs = sorted(groups["metadata"] + groups["early_behaviour"])
    compact_names = [fnames[i] for i in compact_idxs]

    compact_dir = os.path.join(BUNDLES_DIR, "xgboost_compact_25_v1")
    os.makedirs(compact_dir, exist_ok=True)
    spw = float((len(y_train) - np.sum(y_train)) / np.sum(y_train))
    compact_xgb = xgb.XGBClassifier(
        objective="binary:logistic",
        eval_metric="logloss",
        n_estimators=250,
        max_depth=4,
        learning_rate=0.05,
        subsample=0.8,
        colsample_bytree=0.8,
        scale_pos_weight=spw,
        random_state=SEED,
        n_jobs=-1,
    )
    compact_xgb.fit(X_train[:, compact_idxs], y_train)
    c_val_m = compact_xgb.predict(X_val[:, compact_idxs], output_margin=True)
    c_test_m = compact_xgb.predict(X_test[:, compact_idxs], output_margin=True)
    c_platt = fit_platt_on_scores_val_only(c_val_m, y_val)

    c_ubj = os.path.join(compact_dir, "model.ubj")
    c_cal = os.path.join(compact_dir, "calibrator.joblib")
    c_prep = os.path.join(compact_dir, "preprocessing_config.json")
    compact_xgb.get_booster().save_model(c_ubj)
    joblib.dump({"method": "platt_sigmoid", "input_space": "raw_margin_log_odds", "calibrator": c_platt}, c_cal)
    save_json(
        c_prep,
        {
            "feature_schema_version": "mdcc_48h_25_compact_v1",
            "n_features": len(compact_names),
            "feature_names": compact_names,
            "feature_indices_in_56": compact_idxs,
            "excluded_groups": ["Text (28)", "Image Metadata (3)"],
        },
    )
    c_manifest = {
        "bundle_id": "xgboost_compact_25_v1",
        "model_name": "XGBoost Compact Alternative (25 Features)",
        "model_type": "XGBClassifier",
        "model_version": "xgboost_compact_25_v1",
        "feature_schema_version": "mdcc_48h_25_compact_v1",
        "status": "archived_experimental_alternative",
        "active_in_serving": False,
        "n_features": len(compact_names),
        "val_metrics_raw": evaluate_predictions(y_val, compact_xgb.predict_proba(X_val[:, compact_idxs])[:, 1]),
        "val_metrics_calibrated": evaluate_predictions(y_val, c_platt.predict_proba(c_val_m.reshape(-1, 1))[:, 1]),
        "test_metrics_raw": evaluate_predictions(y_test, compact_xgb.predict_proba(X_test[:, compact_idxs])[:, 1]),
        "test_metrics_calibrated": evaluate_predictions(y_test, c_platt.predict_proba(c_test_m.reshape(-1, 1))[:, 1]),
        "artifact_hashes_sha256": {
            "model.ubj": sha256_file(c_ubj),
            "calibrator.joblib": sha256_file(c_cal),
            "preprocessing_config.json": sha256_file(c_prep),
        },
    }
    save_json(os.path.join(compact_dir, "manifest.json"), c_manifest)

    return {
        "xgb_model": xgb_model,
        "platt_cal": platt_cal,
        "xgb_manifest": xgb_manifest,
        "rf_manifest": rf_manifest,
        "compact_manifest": c_manifest,
    }


def run_calibration_study(prep: Dict[str, Any], xgb_model: Any, platt_cal: Any) -> Dict[str, Any]:
    X_val, y_val = prep["X_val"], prep["y_val"]
    X_test, y_test = prep["X_test"], prep["y_test"]
    y_train = prep["y_train"]

    val_margins = xgb_model.predict(X_val, output_margin=True)
    test_margins = xgb_model.predict(X_test, output_margin=True)
    val_raw_probs = xgb_model.predict_proba(X_val)[:, 1]
    test_raw_probs = xgb_model.predict_proba(X_test)[:, 1]

    val_platt_probs = platt_cal.predict_proba(val_margins.reshape(-1, 1))[:, 1]
    test_platt_probs = platt_cal.predict_proba(test_margins.reshape(-1, 1))[:, 1]

    # Isotonic regression sensitivity fitted strictly on Validation raw probabilities
    iso = IsotonicRegression(out_of_bounds="clip", y_min=0.0, y_max=1.0)
    iso.fit(val_raw_probs, y_val)
    test_iso_probs = iso.predict(test_raw_probs)

    # Constant baselines (Explicitly distinguish Hard Majority vs Constant Prevalence)
    p_train_prev = float(np.mean(y_train))
    const_prev_test = np.full_like(y_test, p_train_prev, dtype=np.float64)
    hard_maj_test = np.ones_like(y_test, dtype=np.float64)

    cal_raw_diag = evaluate_calibration(y_test, test_raw_probs, n_bins=10)
    cal_platt_diag = evaluate_calibration(y_test, test_platt_probs, n_bins=10)
    cal_iso_diag = evaluate_calibration(y_test, test_iso_probs, n_bins=10)

    comparison_rows = [
        {
            "variant": "Hard-Label Majority Baseline (p=1.0)",
            "calibration_fit_split": "None",
            **evaluate_predictions(y_test, hard_maj_test),
            "mce": evaluate_calibration(y_test, hard_maj_test, n_bins=10)["maximum_calibration_error"],
        },
        {
            "variant": f"Constant Train-Prevalence Baseline (p={p_train_prev:.4f})",
            "calibration_fit_split": "Train Prevalence",
            **evaluate_predictions(y_test, const_prev_test),
            "mce": evaluate_calibration(y_test, const_prev_test, n_bins=10)["maximum_calibration_error"],
        },
        {
            "variant": "XGBoost Raw (Weighted scale_pos_weight=0.2823)",
            "calibration_fit_split": "None (Raw)",
            **evaluate_predictions(y_test, test_raw_probs),
            "mce": cal_raw_diag["maximum_calibration_error"],
        },
        {
            "variant": "XGBoost + Platt Scaling (Raw Margin)",
            "calibration_fit_split": "Validation (n=2,228)",
            **evaluate_predictions(y_test, test_platt_probs),
            "mce": cal_platt_diag["maximum_calibration_error"],
        },
        {
            "variant": "XGBoost + Isotonic Sensitivity",
            "calibration_fit_split": "Validation (n=2,228)",
            **evaluate_predictions(y_test, test_iso_probs),
            "mce": cal_iso_diag["maximum_calibration_error"],
        },
    ]

    # Reliability diagram + bin histogram figure
    os.makedirs(FIG_DIR, exist_ok=True)
    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(8.5, 8.2), gridspec_kw={"height_ratios": [2.2, 1]}, dpi=300)
    ax1.plot([0, 1], [0, 1], "k--", lw=1.4, label="Perfect Calibration")
    for diag, name, marker, col in [
        (cal_raw_diag, f"Raw Weighted XGBoost (ECE={cal_raw_diag['expected_calibration_error']:.4f}, Brier={cal_raw_diag['brier_score']:.4f})", "s-", "#DC2626"),
        (cal_platt_diag, f"Platt Calibrated XGBoost (ECE={cal_platt_diag['expected_calibration_error']:.4f}, Brier={cal_platt_diag['brier_score']:.4f})", "o-", "#059669"),
        (cal_iso_diag, f"Isotonic Sensitivity (ECE={cal_iso_diag['expected_calibration_error']:.4f}, Brier={cal_iso_diag['brier_score']:.4f})", "^:", "#2563EB"),
    ]:
        xs = [r["mean_predicted_prob"] for r in diag["reliability_table"] if r["sample_count"] > 0]
        ys = [r["observed_frequency"] for r in diag["reliability_table"] if r["sample_count"] > 0]
        ax1.plot(xs, ys, marker, color=col, lw=2, markersize=6, label=name)
    ax1.set_xlim(0, 1)
    ax1.set_ylim(0, 1.02)
    ax1.set_ylabel("Empirical Underfunded Frequency")
    ax1.set_title("XGBoost Probability Calibration Reliability Diagram (Test n=2,230)", fontweight="bold", fontsize=11)
    ax1.legend(loc="upper left", fontsize=8.5, frameon=True)
    ax1.grid(alpha=0.3)

    bins_centers = np.linspace(0.05, 0.95, 10)
    raw_counts = [r["sample_count"] for r in cal_raw_diag["reliability_table"]]
    platt_counts = [r["sample_count"] for r in cal_platt_diag["reliability_table"]]
    w = 0.036
    ax2.bar(bins_centers - w / 2, raw_counts, width=w, color="#DC2626", alpha=0.65, label="Raw Bin Counts")
    ax2.bar(bins_centers + w / 2, platt_counts, width=w, color="#059669", alpha=0.8, label="Platt-Calibrated Bin Counts")
    ax2.set_xlim(0, 1)
    ax2.set_xticks(np.linspace(0, 1, 11))
    ax2.set_xlabel("Predicted Underfunding Probability Bin")
    ax2.set_ylabel("Campaign Count")
    ax2.legend(fontsize=8.5, frameon=False)
    ax2.grid(axis="y", alpha=0.3)
    fig.tight_layout()
    rel_path = os.path.join(FIG_DIR, "01_calibration_reliability_xgboost.png")
    fig.savefig(rel_path, dpi=300, bbox_inches="tight")
    plt.close(fig)

    summary = {
        "note": "Test holdout (n=2,230, 2022-11-14 to 2022-11-20) is a retrospective research partition; Platt calibrator fitted strictly on Validation (n=2,228).",
        "platt_coefficients": {
            "input_space": "raw_margin_log_odds",
            "coef": float(platt_cal.coef_[0][0]),
            "intercept": float(platt_cal.intercept_[0]),
        },
        "validation_metrics_platt": evaluate_predictions(y_val, val_platt_probs),
        "test_comparison_table": comparison_rows,
        "test_reliability_bins_raw": cal_raw_diag,
        "test_reliability_bins_platt": cal_platt_diag,
        "test_reliability_bins_isotonic": cal_iso_diag,
        "figure_path": rel_path,
    }
    save_json(os.path.join(OUT_DIR, "calibration_comparison.json"), summary)

    csv_fields = [
        "variant", "calibration_fit_split", "accuracy", "balanced_accuracy", "precision",
        "recall", "f1_score", "specificity", "roc_auc", "pr_auc_trapezoidal",
        "average_precision", "brier_score", "log_loss", "ece", "mce",
    ]
    save_csv(os.path.join(OUT_DIR, "calibration_comparison.csv"), comparison_rows, csv_fields)
    return {
        "summary": summary,
        "test_raw_probs": test_raw_probs,
        "test_platt_probs": test_platt_probs,
    }


def run_shap_and_examples(prep: Dict[str, Any], xgb_model: Any, platt_cal: Any, test_raw_probs: np.ndarray, test_platt_probs: np.ndarray) -> Dict[str, Any]:
    X_test, y_test = prep["X_test"], prep["y_test"]
    test_recs = prep["test_records"]
    fnames = prep["feature_names"]

    explainer = SHAPTreeExplainer(xgb_model, fnames)
    shap_matrix, base_val = explainer.explain_dataset(X_test)
    test_margins = xgb_model.predict(X_test, output_margin=True)
    recon_margins = base_val + np.sum(shap_matrix, axis=1)
    max_additivity_gap = float(np.max(np.abs(test_margins - recon_margins)))

    global_imp = explainer.compute_global_importance(X_test, shap_matrix)
    global_imp["max_additivity_gap_margin"] = round(max_additivity_gap, 8)
    save_json(os.path.join(OUT_DIR, "global_shap_importance.json"), global_imp)
    explainer.save_feature_importance_csv(global_imp, os.path.join(OUT_DIR, "global_shap_importance.csv"))

    # Global bar + beeswarm figures
    df_test = pd.DataFrame(X_test, columns=fnames)
    plt.figure(figsize=(10, 7.5), dpi=300)
    shap.summary_plot(shap_matrix, df_test, plot_type="bar", max_display=15, show=False)
    plt.title("Top 15 Global SHAP Features — XGBoost Champion (Test n = 2,230)", fontweight="bold")
    plt.xlabel("Mean |SHAP Value| (raw model margin / log-odds for y=1 Underfunded)")
    plt.tight_layout()
    plt.savefig(os.path.join(FIG_DIR, "02_shap_global_importance_bar.png"), dpi=300, bbox_inches="tight")
    plt.close()

    plt.figure(figsize=(10, 7.5), dpi=300)
    shap.summary_plot(shap_matrix, df_test, max_display=15, show=False)
    plt.title("SHAP Summary Beeswarm Plot — XGBoost Raw Margin Space (Test n = 2,230)", fontweight="bold")
    plt.tight_layout()
    plt.savefig(os.path.join(FIG_DIR, "03_shap_beeswarm_summary.png"), dpi=300, bbox_inches="tight")
    plt.close()

    # Feature-group importance plot (SHAP % vs Objective 4 Ablation Drop)
    grp_pcts = global_imp["group_importance"]["group_importance_percentages"]
    grp_names = list(grp_pcts.keys())
    grp_vals = [grp_pcts[g] for g in grp_names]
    fig, ax = plt.subplots(figsize=(8.2, 4.6), dpi=300)
    cols = ["#2563EB", "#D97706", "#059669", "#7C3AED"]
    bars = ax.bar(grp_names, grp_vals, color=cols, width=0.55)
    for b, v in zip(bars, grp_vals):
        ax.text(b.get_x() + b.get_width() / 2, v + 1.0, f"{v:.2f}%", ha="center", fontweight="bold", fontsize=9.5)
    ax.set_ylim(0, max(grp_vals) * 1.18)
    ax.set_ylabel("Share of Total Mean |SHAP| (%)")
    ax.set_title("Global SHAP Attribution Share by Feature Group (XGBoost, Test n = 2,230)", fontweight="bold")
    ax.grid(axis="y", alpha=0.3)
    fig.tight_layout()
    plt.savefig(os.path.join(FIG_DIR, "04_shap_feature_group_importance.png"), dpi=300)
    plt.close(fig)

    # Dependence plots (log_goal & donations_first_48h_amount with interaction)
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12, 4.8), dpi=300)
    idx_lg = fnames.index("log_goal")
    idx_d48 = fnames.index("donations_first_48h_amount")
    idx_cnt = fnames.index("donations_first_48h_count")
    sc1 = ax1.scatter(X_test[:, idx_lg], shap_matrix[:, idx_lg], c=np.log1p(X_test[:, idx_d48]), cmap="viridis", s=14, alpha=0.7)
    ax1.axhline(0, color="gray", linestyle="--", lw=1)
    ax1.set_xlabel("log_goal = log(1 + goal)")
    ax1.set_ylabel("SHAP Value (log-odds)")
    ax1.set_title("SHAP Dependence: log_goal\n(color = log(1 + 48h Raised))", fontweight="bold")
    fig.colorbar(sc1, ax=ax1, label="log(1 + 48h_amount)")

    sc2 = ax2.scatter(np.log1p(X_test[:, idx_d48]), shap_matrix[:, idx_d48], c=X_test[:, idx_lg], cmap="plasma", s=14, alpha=0.7)
    ax2.axhline(0, color="gray", linestyle="--", lw=1)
    ax2.set_xlabel("log(1 + donations_first_48h_amount)")
    ax2.set_ylabel("SHAP Value (log-odds)")
    ax2.set_title("SHAP Dependence: 48h Donation Amount\n(color = log_goal)", fontweight="bold")
    fig.colorbar(sc2, ax=ax2, label="log_goal")
    fig.tight_layout()
    plt.savefig(os.path.join(FIG_DIR, "05_shap_dependence_plots.png"), dpi=300)
    plt.close(fig)

    # Interaction check via SHAP interaction values on deterministic subset of 300 test campaigns
    inter_vals = shap.TreeExplainer(xgb_model).shap_interaction_values(X_test[:300])
    mean_abs_inter = np.mean(np.abs(inter_vals), axis=0)
    np.fill_diagonal(mean_abs_inter, 0.0)
    flat_top = np.argsort(mean_abs_inter.ravel())[::-1][:10]
    seen_pairs = set()
    top_interactions = []
    for flat_i in flat_top:
        i, j = divmod(int(flat_i), len(fnames))
        pair_key = tuple(sorted((i, j)))
        if pair_key in seen_pairs:
            continue
        seen_pairs.add(pair_key)
        top_interactions.append(
            {
                "feature_a": fnames[pair_key[0]],
                "feature_b": fnames[pair_key[1]],
                "mean_abs_interaction_log_odds": round(float(mean_abs_inter[i, j]), 6),
            }
        )
        if len(top_interactions) >= 5:
            break

    # Representative Individual Predictions (5 held-out MDCC research examples)
    scores_cal = np.round((1.0 - test_platt_probs) * 100.0).astype(int)
    low_cands = np.where((scores_cal >= 75) & (y_test == 0))[0]
    med_cands = np.where((scores_cal >= 45) & (scores_cal <= 65))[0]
    high_cands = np.where((scores_cal <= 25) & (y_test == 1))[0]
    correct_under_cands = np.where((scores_cal <= 35) & (scores_cal > 15) & (y_test == 1))[0]
    incorrect_cands = np.where(((scores_cal >= 70) & (y_test == 1)) | ((scores_cal <= 30) & (y_test == 0)))[0]

    picks = [
        ("low_risk_correct_funded", "Low Risk (Correctly Predicted Funded)", int(low_cands[0]), "waterfall_01_low_risk.png"),
        ("medium_risk_borderline", "Medium Risk (Moderate Momentum)", int(med_cands[len(med_cands) // 2]), "waterfall_02_medium_risk.png"),
        ("high_risk_correct_underfunded", "High Risk (Correctly Predicted Underfunded)", int(high_cands[0]), "waterfall_03_high_risk.png"),
        ("correct_underfunded_example", "Correct Underfunding Prediction (Typical Goal Shortfall)", int(correct_under_cands[0]), "waterfall_04_correct_underfunded.png"),
        ("incorrect_prediction_error_case", "Incorrect Prediction (Research Error Analysis)", int(incorrect_cands[0]), "waterfall_05_incorrect.png"),
    ]

    local_exp = LocalCampaignExplainer(xgb_model, fnames)
    sv_obj = shap.TreeExplainer(xgb_model)(X_test)
    examples_out = []

    for slug, label, idx, wfile in picks:
        rec = test_recs[idx]
        p_raw = float(test_raw_probs[idx])
        p_cal = float(test_platt_probs[idx])
        exp_res = local_exp.explain_campaign(
            X_test[idx],
            top_k=5,
            campaign_meta={"campaign_id": rec["campaign_id"]},
            calibrated_risk_probability=p_cal,
        )
        # Anonymized / explicit MDCC research label
        examples_out.append(
            {
                "case_type": slug,
                "case_label": label,
                "dataset_source": "MDCC GoFundMe Retrospective Test Holdout (Research Example Only — Not Fundora Live Data)",
                "mdcc_campaign_id": rec["campaign_id"],
                "category": rec["category"],
                "goal_usd_native": rec["goal"],
                "final_raised_mdcc_snapshot": rec["raised"],
                "actual_outcome_y": int(y_test[idx]),
                "actual_outcome_label": "Underfunded (y=1)" if int(y_test[idx]) == 1 else "Funded (y=0)",
                "raw_model_margin_log_odds": round(float(test_margins[idx]), 6),
                "raw_model_probability": round(p_raw, 4),
                "calibrated_underfunding_probability": round(p_cal, 4),
                "viability_score": exp_res["viability_score"],
                "risk_tier": exp_res["risk_level"],
                "predicted_underfunded_at_0_50": int(p_cal >= 0.50),
                "prediction_correct": int(p_cal >= 0.50) == int(y_test[idx]),
                "explanation_output_type": "raw_margin_log_odds",
                "model_version": "xgboost_mdcc_48h_v1",
                "top_risk_increasing_features": exp_res["detailed_risk_factors"],
                "top_risk_decreasing_features": exp_res["detailed_supporting_factors"],
                "waterfall_figure": f"ml/research_outputs/objective5/figures/{wfile}",
            }
        )

        plt.figure(figsize=(9.5, 5.2), dpi=300)
        ex = shap.Explanation(
            values=sv_obj.values[idx],
            base_values=float(sv_obj.base_values[idx]),
            data=X_test[idx],
            feature_names=fnames,
        )
        shap.plots.waterfall(ex, max_display=10, show=False)
        plt.title(
            f"MDCC Test Example ({rec['campaign_id']}): Score {exp_res['viability_score']}/100 ({exp_res['risk_level']}) | Actual: {'Underfunded' if y_test[idx] == 1 else 'Funded'}",
            fontsize=10,
            fontweight="bold",
        )
        plt.tight_layout()
        plt.savefig(os.path.join(FIG_DIR, wfile), dpi=300, bbox_inches="tight")
        plt.close()

    save_json(os.path.join(OUT_DIR, "individual_predictions.json"), examples_out)
    return {
        "global_importance": global_imp,
        "top_interactions_sample300": top_interactions,
        "individual_examples": examples_out,
    }


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(FIG_DIR, exist_ok=True)

    print("[1/4] Preparing verified Objective 4 splits & dataset hashes...")
    prep = load_and_prepare_chronological_splits()

    print("[2/4] Packaging versioned XGBoost bundle, RF rollback manifest & compact alternative...")
    bundles = build_serving_bundles(prep)

    print("[3/4] Running Validation-fitted Platt calibration audit on Held-Out Test...")
    cal_out = run_calibration_study(prep, bundles["xgb_model"], bundles["platt_cal"])

    print("[4/4] Computing XGBoost Tree SHAP global & individual explanations (n=2,230)...")
    shap_out = run_shap_and_examples(
        prep,
        bundles["xgb_model"],
        bundles["platt_cal"],
        cal_out["test_raw_probs"],
        cal_out["test_platt_probs"],
    )

    consolidated = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "active_model_bundle": "xgboost_mdcc_48h_v1",
        "rollback_bundle": "random_forest_mdcc_48h_v1",
        "compact_alternative_bundle": "xgboost_compact_25_v1",
        "dataset_summary": {
            "raw_count": prep["clean_audit"]["initial_record_count"],
            "duplicates_removed": prep["clean_audit"]["removed_duplicate_id_count"],
            "clean_count": prep["clean_audit"]["final_record_count"],
            "funded_count": prep["clean_audit"]["target_distribution"]["y_0_successful"],
            "underfunded_count": prep["clean_audit"]["target_distribution"]["y_1_failed"],
            "n_features": len(prep["feature_names"]),
            "splits": prep["splits_metadata"],
            "raw_csv_sha256": prep["raw_csv_sha256"],
        },
        "active_manifest": bundles["xgb_manifest"],
        "compact_alternative_manifest": bundles["compact_manifest"],
        "calibration_summary": cal_out["summary"],
        "global_shap_summary": {
            "explanation_output_type": shap_out["global_importance"]["explanation_output_type"],
            "base_expected_value_margin": shap_out["global_importance"]["base_expected_value"],
            "max_additivity_gap_margin": shap_out["global_importance"]["max_additivity_gap_margin"],
            "top_15_features": shap_out["global_importance"]["top_15_features"],
            "group_importance": shap_out["global_importance"]["group_importance"],
            "top_interactions_sample300": shap_out["top_interactions_sample300"],
        },
        "individual_examples": shap_out["individual_examples"],
    }
    save_json(os.path.join(OUT_DIR, "objective5_summary.json"), consolidated)
    print("COMPLETED OBJECTIVE 5 PIPELINE.")
    print("Additivity max gap (margin):", shap_out["global_importance"]["max_additivity_gap_margin"])
    print("Test Calibrated ROC-AUC:", bundles["xgb_manifest"]["test_metrics_calibrated"]["roc_auc"])
    print("Test Calibrated Brier:", bundles["xgb_manifest"]["test_metrics_calibrated"]["brier_score"])
    print("Test Calibrated ECE:", bundles["xgb_manifest"]["test_metrics_calibrated"]["ece"])


if __name__ == "__main__":
    main()
