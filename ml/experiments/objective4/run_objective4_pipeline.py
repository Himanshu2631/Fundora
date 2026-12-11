"""
Master Reproducible Pipeline for Objective 4:
Comparative Analysis of ML Models & Feature Configurations for Early Underfunding Prediction.

Usage:
    python ml/experiments/objective4/run_objective4_pipeline.py
"""

import csv
import json
import os
import platform
import sys
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Tuple

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import shap
import sklearn
import xgboost as xgb
from sklearn.ensemble import RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import precision_recall_curve, roc_curve
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import LinearSVC, SVC

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

from ml.experiments.objective4.common import (
    SEED,
    build_feature_dictionary,
    evaluate_predictions,
    extract_features_for_split,
    fit_platt_on_scores_val_only,
    fit_tfidf_vocab_and_idf_on_train,
    get_feature_group_indices,
    load_and_prepare_chronological_splits,
)
from ml.features.pipeline import parse_dt
from ml.features.text_features import DEFAULT_CHAMPION_VOCAB, DEFAULT_IDF_WEIGHTS

OUT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../research_outputs/objective4"))
FIG_DIR = os.path.join(OUT_DIR, "figures")
CANDIDATE_DIR = os.path.join(OUT_DIR, "candidate_models")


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


def run_dataset_and_leakage_audit(prep: Dict[str, Any]) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    train_recs = prep["train_records"]
    val_recs = prep["val_records"]
    test_recs = prep["test_records"]
    all_recs = train_recs + val_recs + test_recs

    # Detailed dataset quality checks
    goals = [r["goal"] for r in all_recs]
    raiseds = [r["raised"] for r in all_recs]
    countries: Dict[str, int] = {}
    categories: Dict[str, int] = {}
    descs: Dict[str, int] = {}
    neg_don_events, don_0_48h, don_post48h, tot_don = 0, 0, 0, 0
    neg_upd_events, upd_0_48h, tot_upd = 0, 0, 0
    neg_cmt_events, cmt_0_48h, tot_cmt = 0, 0, 0
    spans_days = []

    for r in all_recs:
        c = r.get("country", "Unknown")
        countries[c] = countries.get(c, 0) + 1
        cat = r.get("category", "Unknown")
        categories[cat] = categories.get(cat, 0) + 1
        d = r.get("description", "")
        descs[d] = descs.get(d, 0) + 1
        max_t = 0.0
        for t in r.get("donation_time", []):
            try:
                s = float(t)
                tot_don += 1
                if s < 0:
                    neg_don_events += 1
                elif s <= 172800.0:
                    don_0_48h += 1
                else:
                    don_post48h += 1
                if s > max_t:
                    max_t = s
            except (ValueError, TypeError):
                pass
        for t in r.get("update_time", []):
            try:
                s = float(t)
                tot_upd += 1
                if s < 0:
                    neg_upd_events += 1
                elif s <= 172800.0:
                    upd_0_48h += 1
                if s > max_t:
                    max_t = s
            except (ValueError, TypeError):
                pass
        for t in r.get("comment_time", []):
            try:
                s = float(t)
                tot_cmt += 1
                if s < 0:
                    neg_cmt_events += 1
                elif s <= 172800.0:
                    cmt_0_48h += 1
                if s > max_t:
                    max_t = s
            except (ValueError, TypeError):
                pass
        spans_days.append(max_t / 86400.0)

    spans_sorted = sorted(spans_days)
    n_clean = len(all_recs)
    goals_sorted = sorted(goals)
    raised_sorted = sorted(raiseds)

    dataset_audit = {
        "raw_csv_path": prep["raw_csv_path"],
        "raw_csv_sha256": prep["raw_csv_sha256"],
        "cleaning_audit": prep["clean_audit"],
        "splits_metadata": prep["splits_metadata"],
        "summary_statistics": {
            "goal_min": float(goals_sorted[0]),
            "goal_median": float(goals_sorted[n_clean // 2]),
            "goal_max": float(goals_sorted[-1]),
            "raised_min": float(raised_sorted[0]),
            "raised_median": float(raised_sorted[n_clean // 2]),
            "raised_max": float(raised_sorted[-1]),
            "unique_descriptions": len(descs),
            "countries": dict(sorted(countries.items(), key=lambda x: -x[1])),
            "categories": dict(sorted(categories.items(), key=lambda x: -x[1])),
            "us_share_pct": round(countries.get("US", 0) / n_clean * 100.0, 2),
            "observed_span_days": {
                "min": round(spans_sorted[0], 2),
                "p25": round(spans_sorted[n_clean // 4], 2),
                "median": round(spans_sorted[n_clean // 2], 2),
                "p90": round(spans_sorted[int(n_clean * 0.9)], 2),
                "max": round(spans_sorted[-1], 2),
            },
        },
        "dynamic_event_coverage": {
            "donations_total": tot_don,
            "donations_negative_t": neg_don_events,
            "donations_0_to_48h": don_0_48h,
            "donations_post_48h_excluded": don_post48h,
            "updates_total": tot_upd,
            "updates_negative_t": neg_upd_events,
            "updates_0_to_48h": upd_0_48h,
            "comments_total": tot_cmt,
            "comments_negative_t": neg_cmt_events,
            "comments_0_to_48h": cmt_0_48h,
        },
    }

    # Quantify impact of fixing legacy negative timestamps & full-corpus IDF leakage
    X_val_leg, _, _ = extract_features_for_split(
        val_recs, DEFAULT_CHAMPION_VOCAB, DEFAULT_IDF_WEIGHTS, allow_negative_elapsed=True
    )
    X_test_leg, _, _ = extract_features_for_split(
        test_recs, DEFAULT_CHAMPION_VOCAB, DEFAULT_IDF_WEIGHTS, allow_negative_elapsed=True
    )

    deployed_rf = joblib.load("ml/models/artifacts/random_forest_champion.joblib")
    deployed_cal = joblib.load("ml/models/artifacts/platt_calibrator.joblib")

    p_test_leg = deployed_rf.predict_proba(X_test_leg)[:, 1]
    p_test_clean = deployed_rf.predict_proba(prep["X_test"])[:, 1]
    p_test_cal_clean = deployed_cal.predict_proba(p_test_clean)

    tr_descs = set(r["description"] for r in train_recs)
    val_descs = set(r["description"] for r in val_recs)
    te_descs = set(r["description"] for r in test_recs)

    # Boundary tie check
    t_tr_end = parse_dt(train_recs[-1]["launch_date"])
    t_val_start = parse_dt(val_recs[0]["launch_date"])
    t_val_end = parse_dt(val_recs[-1]["launch_date"])
    t_test_start = parse_dt(test_recs[0]["launch_date"])

    # Cross-partition campaign ID uniqueness check
    tr_ids = set(r["campaign_id"] for r in train_recs)
    va_ids = set(r["campaign_id"] for r in val_recs)
    te_ids = set(r["campaign_id"] for r in test_recs)

    # Check gap sensitivity (excluding 24h around train/val & val/test boundaries)
    gap_sec = 24 * 3600.0
    val_gap_mask = np.array(
        [(parse_dt(r["launch_date"]) - t_tr_end).total_seconds() >= gap_sec for r in val_recs],
        dtype=bool,
    )
    test_gap_mask = np.array(
        [(parse_dt(r["launch_date"]) - t_val_end).total_seconds() >= gap_sec for r in test_recs],
        dtype=bool,
    )

    leakage_audit = {
        "split_overlap": {
            "campaign_id_overlap_train_val": len(tr_ids & va_ids),
            "campaign_id_overlap_train_test": len(tr_ids & te_ids),
            "campaign_id_overlap_val_test": len(va_ids & te_ids),
            "timestamp_tie_train_val": t_tr_end >= t_val_start,
            "timestamp_tie_val_test": t_val_end >= t_test_start,
            "boundary_timestamps": {
                "train_end": str(t_tr_end),
                "val_start": str(t_val_start),
                "val_end": str(t_val_end),
                "test_start": str(t_test_start),
            },
            "shared_description_cross_split": {
                "train_val": len(tr_descs & val_descs),
                "train_test": len(tr_descs & te_descs),
                "val_test": len(val_descs & te_descs),
            },
        },
        "legacy_vs_leak_free_fixes": {
            "legacy_idf_leakage_detected": True,
            "legacy_idf_max_abs_diff_vs_train_only": prep["legacy_idf_max_diff"],
            "legacy_vocab_identical_to_train_only": prep["legacy_vocab_matches_train"],
            "negative_timestamp_donations_excluded": neg_don_events,
            "negative_timestamp_comments_excluded": neg_cmt_events,
            "test_rows_differing_matrix_count": int(np.sum(np.any(np.abs(X_test_leg - prep["X_test"]) > 1e-12, axis=1))),
            "val_rows_differing_matrix_count": int(np.sum(np.any(np.abs(X_val_leg - prep["X_val"]) > 1e-12, axis=1))),
            "deployed_rf_on_legacy_test": evaluate_predictions(prep["y_test"], p_test_leg),
            "deployed_rf_on_clean_test": evaluate_predictions(prep["y_test"], p_test_clean),
            "deployed_rf_platt_calibrated_on_clean_test": evaluate_predictions(prep["y_test"], p_test_cal_clean),
        },
        "temporal_gap_24h_sensitivity_deployed_rf": {
            "val_samples_after_24h_gap": int(np.sum(val_gap_mask)),
            "test_samples_after_24h_gap": int(np.sum(test_gap_mask)),
            "test_metrics_with_24h_gap": evaluate_predictions(
                prep["y_test"][test_gap_mask], p_test_clean[test_gap_mask]
            ),
        },
    }
    return dataset_audit, leakage_audit


def run_four_model_comparison(prep: Dict[str, Any]) -> Dict[str, Any]:
    X_train, y_train = prep["X_train"], prep["y_train"]
    X_val, y_val = prep["X_val"], prep["y_val"]
    X_test, y_test = prep["X_test"], prep["y_test"]

    n_pos = int(np.sum(y_train))
    n_neg = int(len(y_train) - n_pos)
    scale_pos_weight = float(n_neg / n_pos)

    # 1. Majority-Class Baseline (always predicts y=1 Underfunded)
    maj_val_probs = np.full_like(y_val, float(np.mean(y_train)), dtype=np.float64)
    maj_test_probs = np.full_like(y_test, float(np.mean(y_train)), dtype=np.float64)
    majority_result = {
        "model_family": "Majority-Class Baseline",
        "selected_config": {"constant_prob": round(float(np.mean(y_train)), 4), "always_predicts": 1},
        "val_metrics": evaluate_predictions(y_val, maj_val_probs),
        "test_metrics": evaluate_predictions(y_test, maj_test_probs),
        "train_time_sec": 0.0,
        "test_inference_time_ms": 0.0,
        "per_sample_inference_ms": 0.0,
    }

    # 2. Preserved Deployed RF Champion (without re-fitting)
    deployed_rf = joblib.load("ml/models/artifacts/random_forest_champion.joblib")
    deployed_cal = joblib.load("ml/models/artifacts/platt_calibrator.joblib")
    t0 = time.perf_counter()
    dep_val_raw = deployed_rf.predict_proba(X_val)[:, 1]
    t_inf0 = time.perf_counter()
    dep_test_raw = deployed_rf.predict_proba(X_test)[:, 1]
    dep_inf_ms = (time.perf_counter() - t_inf0) * 1000.0
    dep_val_cal = deployed_cal.predict_proba(dep_val_raw)
    dep_test_cal = deployed_cal.predict_proba(dep_test_raw)
    deployed_result = {
        "model_family": "Preserved Deployed RF (Raw)",
        "selected_config": {
            "artifact": "ml/models/artifacts/random_forest_champion.joblib",
            "n_estimators": 50,
            "max_depth": 7,
            "min_samples_split": 15,
            "class_weight": "balanced",
        },
        "val_metrics": evaluate_predictions(y_val, dep_val_raw),
        "test_metrics": evaluate_predictions(y_test, dep_test_raw),
        "test_metrics_platt_calibrated": evaluate_predictions(y_test, dep_test_cal),
        "val_metrics_platt_calibrated": evaluate_predictions(y_val, dep_val_cal),
        "train_time_sec": 0.0,
        "test_inference_time_ms": round(dep_inf_ms, 3),
        "per_sample_inference_ms": round(dep_inf_ms / len(y_test), 6),
    }

    # Tuning helper: tune strictly on Validation ROC-AUC (tie-break: val_average_precision, -val_brier)
    def select_best(candidates_logs: List[Dict[str, Any]]) -> Dict[str, Any]:
        return max(
            candidates_logs,
            key=lambda c: (
                c["val_metrics"]["roc_auc"],
                c["val_metrics"]["average_precision"],
                -c["val_metrics"]["brier_score"],
            ),
        )

    # --- Model A: Logistic Regression ---
    lr_logs = []
    for c_val in [0.01, 0.1, 1.0, 10.0]:
        pipe = Pipeline(
            [
                ("imputer", SimpleImputer(strategy="median")),
                ("scaler", StandardScaler()),
                (
                    "clf",
                    LogisticRegression(
                        C=c_val, class_weight="balanced", max_iter=1000, random_state=SEED
                    ),
                ),
            ]
        )
        t_s = time.perf_counter()
        pipe.fit(X_train, y_train)
        train_sec = time.perf_counter() - t_s
        val_p = pipe.predict_proba(X_val)[:, 1]
        lr_logs.append(
            {
                "config": {"C": c_val, "penalty": "l2", "class_weight": "balanced", "scaler": "StandardScaler"},
                "estimator": pipe,
                "train_time_sec": round(train_sec, 4),
                "val_metrics": evaluate_predictions(y_val, val_p),
                "val_probs": val_p,
            }
        )
    best_lr = select_best(lr_logs)
    t_s = time.perf_counter()
    lr_test_probs = best_lr["estimator"].predict_proba(X_test)[:, 1]
    lr_inf_ms = (time.perf_counter() - t_s) * 1000.0
    lr_platt = fit_platt_on_scores_val_only(
        best_lr["estimator"].decision_function(X_val), y_val
    )
    lr_val_cal = lr_platt.predict_proba(best_lr["estimator"].decision_function(X_val).reshape(-1, 1))[:, 1]
    lr_test_cal = lr_platt.predict_proba(best_lr["estimator"].decision_function(X_test).reshape(-1, 1))[:, 1]

    # --- Model B: Random Forest ---
    rf_grid = [
        {"n_estimators": 50, "max_depth": 7, "min_samples_split": 15},
        {"n_estimators": 150, "max_depth": 10, "min_samples_split": 10},
        {"n_estimators": 300, "max_depth": 12, "min_samples_split": 10},
        {"n_estimators": 300, "max_depth": 14, "min_samples_split": 15},
    ]
    rf_logs = []
    for cfg in rf_grid:
        pipe = Pipeline(
            [
                ("imputer", SimpleImputer(strategy="median")),
                (
                    "clf",
                    RandomForestClassifier(
                        n_estimators=cfg["n_estimators"],
                        max_depth=cfg["max_depth"],
                        min_samples_split=cfg["min_samples_split"],
                        class_weight="balanced",
                        random_state=SEED,
                        n_jobs=-1,
                    ),
                ),
            ]
        )
        t_s = time.perf_counter()
        pipe.fit(X_train, y_train)
        train_sec = time.perf_counter() - t_s
        val_p = pipe.predict_proba(X_val)[:, 1]
        rf_logs.append(
            {
                "config": {**cfg, "class_weight": "balanced"},
                "estimator": pipe,
                "train_time_sec": round(train_sec, 4),
                "val_metrics": evaluate_predictions(y_val, val_p),
                "val_probs": val_p,
            }
        )
    best_rf = select_best(rf_logs)
    t_s = time.perf_counter()
    rf_test_probs = best_rf["estimator"].predict_proba(X_test)[:, 1]
    rf_inf_ms = (time.perf_counter() - t_s) * 1000.0
    eps = 1e-6
    rf_val_logits = np.log(np.clip(best_rf["val_probs"], eps, 1 - eps) / (1 - np.clip(best_rf["val_probs"], eps, 1 - eps)))
    rf_test_logits = np.log(np.clip(rf_test_probs, eps, 1 - eps) / (1 - np.clip(rf_test_probs, eps, 1 - eps)))
    rf_platt = fit_platt_on_scores_val_only(rf_val_logits, y_val)
    rf_val_cal = rf_platt.predict_proba(rf_val_logits.reshape(-1, 1))[:, 1]
    rf_test_cal = rf_platt.predict_proba(rf_test_logits.reshape(-1, 1))[:, 1]

    # --- Model C: Support Vector Machine (LinearSVC & RBF SVC with Val-only Platt Calibration) ---
    svm_logs = []
    for c_val in [0.01, 0.1, 1.0]:
        pipe = Pipeline(
            [
                ("imputer", SimpleImputer(strategy="median")),
                ("scaler", StandardScaler()),
                (
                    "clf",
                    LinearSVC(
                        C=c_val, class_weight="balanced", max_iter=5000, dual="auto", random_state=SEED
                    ),
                ),
            ]
        )
        t_s = time.perf_counter()
        pipe.fit(X_train, y_train)
        train_sec = time.perf_counter() - t_s
        val_margins = pipe.decision_function(X_val)
        platt = fit_platt_on_scores_val_only(val_margins, y_val)
        val_p = platt.predict_proba(val_margins.reshape(-1, 1))[:, 1]
        svm_logs.append(
            {
                "config": {"kernel": "linear (LinearSVC)", "C": c_val, "class_weight": "balanced", "calibration": "Platt (Val-fitted)"},
                "estimator": pipe,
                "platt": platt,
                "train_time_sec": round(train_sec, 4),
                "val_metrics": evaluate_predictions(y_val, val_p),
                "val_probs": val_p,
            }
        )
    for c_val in [0.5, 1.0, 2.0]:
        pipe = Pipeline(
            [
                ("imputer", SimpleImputer(strategy="median")),
                ("scaler", StandardScaler()),
                (
                    "clf",
                    SVC(
                        kernel="rbf",
                        C=c_val,
                        gamma="scale",
                        class_weight="balanced",
                        random_state=SEED,
                    ),
                ),
            ]
        )
        t_s = time.perf_counter()
        pipe.fit(X_train, y_train)
        train_sec = time.perf_counter() - t_s
        val_margins = pipe.decision_function(X_val)
        platt = fit_platt_on_scores_val_only(val_margins, y_val)
        val_p = platt.predict_proba(val_margins.reshape(-1, 1))[:, 1]
        svm_logs.append(
            {
                "config": {"kernel": "rbf (SVC)", "C": c_val, "gamma": "scale", "class_weight": "balanced", "calibration": "Platt (Val-fitted)"},
                "estimator": pipe,
                "platt": platt,
                "train_time_sec": round(train_sec, 4),
                "val_metrics": evaluate_predictions(y_val, val_p),
                "val_probs": val_p,
            }
        )
    best_svm = select_best(svm_logs)
    t_s = time.perf_counter()
    svm_test_margins = best_svm["estimator"].decision_function(X_test)
    svm_test_probs = best_svm["platt"].predict_proba(svm_test_margins.reshape(-1, 1))[:, 1]
    svm_inf_ms = (time.perf_counter() - t_s) * 1000.0
    # Uncalibrated sign/sigmoid on raw margin vs Val-calibrated
    svm_raw_margin_preds_test = 1.0 / (1.0 + np.exp(-np.clip(svm_test_margins, -40, 40)))

    # --- Model D: XGBoost ---
    xgb_grid = [
        {"n_estimators": 150, "max_depth": 3, "learning_rate": 0.05, "subsample": 0.8, "colsample_bytree": 0.8},
        {"n_estimators": 250, "max_depth": 3, "learning_rate": 0.05, "subsample": 0.8, "colsample_bytree": 0.8},
        {"n_estimators": 150, "max_depth": 4, "learning_rate": 0.05, "subsample": 0.8, "colsample_bytree": 0.8},
        {"n_estimators": 250, "max_depth": 4, "learning_rate": 0.05, "subsample": 0.8, "colsample_bytree": 0.8},
        {"n_estimators": 200, "max_depth": 5, "learning_rate": 0.05, "subsample": 0.8, "colsample_bytree": 0.8},
        {"n_estimators": 200, "max_depth": 4, "learning_rate": 0.1, "subsample": 0.8, "colsample_bytree": 0.8},
    ]
    xgb_logs = []
    for cfg in xgb_grid:
        clf = xgb.XGBClassifier(
            objective="binary:logistic",
            eval_metric="logloss",
            n_estimators=cfg["n_estimators"],
            max_depth=cfg["max_depth"],
            learning_rate=cfg["learning_rate"],
            subsample=cfg["subsample"],
            colsample_bytree=cfg["colsample_bytree"],
            scale_pos_weight=scale_pos_weight,
            random_state=SEED,
            n_jobs=-1,
        )
        t_s = time.perf_counter()
        clf.fit(X_train, y_train)
        train_sec = time.perf_counter() - t_s
        val_p = clf.predict_proba(X_val)[:, 1]
        xgb_logs.append(
            {
                "config": {**cfg, "scale_pos_weight": round(scale_pos_weight, 4)},
                "estimator": clf,
                "train_time_sec": round(train_sec, 4),
                "val_metrics": evaluate_predictions(y_val, val_p),
                "val_probs": val_p,
            }
        )
    best_xgb = select_best(xgb_logs)
    t_s = time.perf_counter()
    xgb_test_probs = best_xgb["estimator"].predict_proba(X_test)[:, 1]
    xgb_inf_ms = (time.perf_counter() - t_s) * 1000.0
    xgb_val_logits = np.log(np.clip(best_xgb["val_probs"], eps, 1 - eps) / (1 - np.clip(best_xgb["val_probs"], eps, 1 - eps)))
    xgb_test_logits = np.log(np.clip(xgb_test_probs, eps, 1 - eps) / (1 - np.clip(xgb_test_probs, eps, 1 - eps)))
    xgb_platt = fit_platt_on_scores_val_only(xgb_val_logits, y_val)
    xgb_val_cal = xgb_platt.predict_proba(xgb_val_logits.reshape(-1, 1))[:, 1]
    xgb_test_cal = xgb_platt.predict_proba(xgb_test_logits.reshape(-1, 1))[:, 1]

    # Save candidate artifacts separately (never overwriting ml/models/artifacts/)
    os.makedirs(CANDIDATE_DIR, exist_ok=True)
    joblib.dump(best_lr["estimator"], os.path.join(CANDIDATE_DIR, "logistic_regression_candidate.joblib"))
    joblib.dump(best_rf["estimator"], os.path.join(CANDIDATE_DIR, "random_forest_candidate.joblib"))
    joblib.dump({"model": best_svm["estimator"], "platt": best_svm["platt"]}, os.path.join(CANDIDATE_DIR, "svm_candidate.joblib"))
    joblib.dump(best_xgb["estimator"], os.path.join(CANDIDATE_DIR, "xgboost_candidate.joblib"))

    models_summary = [
        {
            "model_family": "Logistic Regression",
            "selected_config": best_lr["config"],
            "tuning_trials": [{"config": x["config"], "val_roc_auc": x["val_metrics"]["roc_auc"], "val_pr_auc": x["val_metrics"]["average_precision"], "val_f1": x["val_metrics"]["f1_score"]} for x in lr_logs],
            "val_metrics": best_lr["val_metrics"],
            "test_metrics": evaluate_predictions(y_test, lr_test_probs),
            "val_metrics_platt_calibrated": evaluate_predictions(y_val, lr_val_cal),
            "test_metrics_platt_calibrated": evaluate_predictions(y_test, lr_test_cal),
            "train_time_sec": best_lr["train_time_sec"],
            "test_inference_time_ms": round(lr_inf_ms, 3),
            "per_sample_inference_ms": round(lr_inf_ms / len(y_test), 6),
            "_test_probs": lr_test_probs,
            "_val_probs": best_lr["val_probs"],
        },
        {
            "model_family": "Random Forest (Tuned)",
            "selected_config": best_rf["config"],
            "tuning_trials": [{"config": x["config"], "val_roc_auc": x["val_metrics"]["roc_auc"], "val_pr_auc": x["val_metrics"]["average_precision"], "val_f1": x["val_metrics"]["f1_score"]} for x in rf_logs],
            "val_metrics": best_rf["val_metrics"],
            "test_metrics": evaluate_predictions(y_test, rf_test_probs),
            "val_metrics_platt_calibrated": evaluate_predictions(y_val, rf_val_cal),
            "test_metrics_platt_calibrated": evaluate_predictions(y_test, rf_test_cal),
            "train_time_sec": best_rf["train_time_sec"],
            "test_inference_time_ms": round(rf_inf_ms, 3),
            "per_sample_inference_ms": round(rf_inf_ms / len(y_test), 6),
            "_test_probs": rf_test_probs,
            "_val_probs": best_rf["val_probs"],
        },
        {
            "model_family": "Support Vector Machine",
            "selected_config": best_svm["config"],
            "tuning_trials": [{"config": x["config"], "val_roc_auc": x["val_metrics"]["roc_auc"], "val_pr_auc": x["val_metrics"]["average_precision"], "val_f1": x["val_metrics"]["f1_score"]} for x in svm_logs],
            "val_metrics": best_svm["val_metrics"],
            "test_metrics": evaluate_predictions(y_test, svm_test_probs),
            "test_metrics_uncalibrated_margin_sigmoid": evaluate_predictions(y_test, svm_raw_margin_preds_test),
            "train_time_sec": best_svm["train_time_sec"],
            "test_inference_time_ms": round(svm_inf_ms, 3),
            "per_sample_inference_ms": round(svm_inf_ms / len(y_test), 6),
            "_test_probs": svm_test_probs,
            "_val_probs": best_svm["val_probs"],
        },
        {
            "model_family": "XGBoost",
            "selected_config": best_xgb["config"],
            "tuning_trials": [{"config": x["config"], "val_roc_auc": x["val_metrics"]["roc_auc"], "val_pr_auc": x["val_metrics"]["average_precision"], "val_f1": x["val_metrics"]["f1_score"]} for x in xgb_logs],
            "val_metrics": best_xgb["val_metrics"],
            "test_metrics": evaluate_predictions(y_test, xgb_test_probs),
            "val_metrics_platt_calibrated": evaluate_predictions(y_val, xgb_val_cal),
            "test_metrics_platt_calibrated": evaluate_predictions(y_test, xgb_test_cal),
            "train_time_sec": best_xgb["train_time_sec"],
            "test_inference_time_ms": round(xgb_inf_ms, 3),
            "per_sample_inference_ms": round(xgb_inf_ms / len(y_test), 6),
            "_test_probs": xgb_test_probs,
            "_val_probs": best_xgb["val_probs"],
        },
    ]

    # Select Objective 4 Champion strictly on Validation metrics
    o4_champion = max(
        models_summary,
        key=lambda m: (
            m["val_metrics"]["roc_auc"],
            m["val_metrics"]["average_precision"],
            -m["val_metrics"]["brier_score"],
        ),
    )

    return {
        "selection_criterion": "Primary: Validation ROC-AUC; Secondary: Validation Average Precision; Tertiary: Lower Validation Brier Score",
        "objective4_champion_family": o4_champion["model_family"],
        "objective4_champion_config": o4_champion["selected_config"],
        "majority_baseline": majority_result,
        "preserved_deployed_rf": deployed_result,
        "models": models_summary,
    }


def instantiate_model_for_ablation(champion_family: str, config: Dict[str, Any], scale_pos_weight: float):
    if champion_family == "XGBoost":
        return xgb.XGBClassifier(
            objective="binary:logistic",
            eval_metric="logloss",
            n_estimators=config["n_estimators"],
            max_depth=config["max_depth"],
            learning_rate=config["learning_rate"],
            subsample=config["subsample"],
            colsample_bytree=config["colsample_bytree"],
            scale_pos_weight=scale_pos_weight,
            random_state=SEED,
            n_jobs=-1,
        )
    if champion_family == "Random Forest (Tuned)":
        return Pipeline(
            [
                ("imputer", SimpleImputer(strategy="median")),
                (
                    "clf",
                    RandomForestClassifier(
                        n_estimators=config["n_estimators"],
                        max_depth=config["max_depth"],
                        min_samples_split=config["min_samples_split"],
                        class_weight="balanced",
                        random_state=SEED,
                        n_jobs=-1,
                    ),
                ),
            ]
        )
    if champion_family == "Logistic Regression":
        return Pipeline(
            [
                ("imputer", SimpleImputer(strategy="median")),
                ("scaler", StandardScaler()),
                ("clf", LogisticRegression(C=config["C"], class_weight="balanced", max_iter=1000, random_state=SEED)),
            ]
        )
    raise ValueError(f"Unsupported ablation champion family: {champion_family}")


def run_feature_ablation(prep: Dict[str, Any], comp: Dict[str, Any]) -> Dict[str, Any]:
    X_train, y_train = prep["X_train"], prep["y_train"]
    X_val, y_val = prep["X_val"], prep["y_val"]
    X_test, y_test = prep["X_test"], prep["y_test"]
    fnames = prep["feature_names"]
    groups = get_feature_group_indices(fnames)

    n_pos = int(np.sum(y_train))
    n_neg = int(len(y_train) - n_pos)
    spw = float(n_neg / n_pos)

    champ_family = comp["objective4_champion_family"]
    champ_cfg = comp["objective4_champion_config"]

    configs = [
        ("Metadata only", groups["metadata"]),
        ("Text only", groups["text"]),
        ("Early behaviour only", groups["early_behaviour"]),
        ("Image metadata only", groups["image_metadata"]),
        ("Metadata + Text", sorted(groups["metadata"] + groups["text"])),
        ("Metadata + Early behaviour", sorted(groups["metadata"] + groups["early_behaviour"])),
        ("Metadata + Text + Early behaviour", sorted(groups["metadata"] + groups["text"] + groups["early_behaviour"])),
        ("All feature groups", list(range(len(fnames)))),
        ("All excluding Metadata", sorted(groups["text"] + groups["early_behaviour"] + groups["image_metadata"])),
        ("All excluding Text", sorted(groups["metadata"] + groups["early_behaviour"] + groups["image_metadata"])),
        ("All excluding Early behaviour", sorted(groups["metadata"] + groups["text"] + groups["image_metadata"])),
        ("All excluding Image metadata", sorted(groups["metadata"] + groups["text"] + groups["early_behaviour"])),
    ]

    results = []
    for label, idxs in configs:
        est = instantiate_model_for_ablation(champ_family, champ_cfg, spw)
        t_s = time.perf_counter()
        est.fit(X_train[:, idxs], y_train)
        train_sec = time.perf_counter() - t_s
        val_p = est.predict_proba(X_val[:, idxs])[:, 1]
        test_p = est.predict_proba(X_test[:, idxs])[:, 1]
        val_m = evaluate_predictions(y_val, val_p)
        test_m = evaluate_predictions(y_test, test_p)
        results.append(
            {
                "configuration": label,
                "feature_count": len(idxs),
                "model_family": champ_family,
                "train_time_sec": round(train_sec, 4),
                "val_roc_auc": val_m["roc_auc"],
                "val_pr_auc": val_m["pr_auc_trapezoidal"],
                "val_average_precision": val_m["average_precision"],
                "val_f1": val_m["f1_score"],
                "test_accuracy": test_m["accuracy"],
                "test_balanced_accuracy": test_m["balanced_accuracy"],
                "test_precision": test_m["precision"],
                "test_recall": test_m["recall"],
                "test_specificity": test_m["specificity"],
                "test_f1": test_m["f1_score"],
                "test_roc_auc": test_m["roc_auc"],
                "test_pr_auc": test_m["pr_auc_trapezoidal"],
                "test_average_precision": test_m["average_precision"],
                "test_brier_score": test_m["brier_score"],
            }
        )

    full_row = next(r for r in results if r["configuration"] == "All feature groups")
    for r in results:
        r["delta_test_roc_auc_vs_full"] = round(r["test_roc_auc"] - full_row["test_roc_auc"], 4)
        r["delta_test_pr_auc_vs_full"] = round(r["test_pr_auc"] - full_row["test_pr_auc"], 4)
        r["delta_test_ap_vs_full"] = round(r["test_average_precision"] - full_row["test_average_precision"], 4)
        r["delta_test_f1_vs_full"] = round(r["test_f1"] - full_row["test_f1"], 4)

    return {
        "ablation_model_family": champ_family,
        "ablation_model_config": champ_cfg,
        "group_counts": {k: len(v) for k, v in groups.items()},
        "configurations": results,
    }


def generate_figures(dataset_audit: Dict[str, Any], comp: Dict[str, Any], ablation: Dict[str, Any], prep: Dict[str, Any]) -> List[str]:
    os.makedirs(FIG_DIR, exist_ok=True)
    plt.rcParams.update({"font.size": 10, "axes.edgecolor": "#CBD5E1", "axes.linewidth": 0.8})
    saved_paths = []
    y_test = prep["y_test"]

    # 1. Class distribution & chronological split figure
    fig, axes = plt.subplots(1, 2, figsize=(11, 4.5), dpi=300)
    sp = dataset_audit["splits_metadata"]
    names = ["Train (70%)", "Validation (15%)", "Test (15%)"]
    funded = [sp["train"]["y_0_funded"], sp["val"]["y_0_funded"], sp["test"]["y_0_funded"]]
    underfunded = [sp["train"]["y_1_underfunded"], sp["val"]["y_1_underfunded"], sp["test"]["y_1_underfunded"]]
    x = np.arange(len(names))
    axes[0].bar(x, underfunded, label="y=1 Underfunded (Positive)", color="#DC2626", alpha=0.88)
    axes[0].bar(x, funded, bottom=underfunded, label="y=0 Funded (Negative)", color="#059669", alpha=0.88)
    axes[0].set_xticks(x)
    axes[0].set_xticklabels(names)
    axes[0].set_ylabel("Number of Campaigns")
    axes[0].set_title("Chronological Partition Sizes (Total Clean = 14,859)")
    axes[0].legend(frameon=False, fontsize=8.5)
    for i in range(len(names)):
        tot = funded[i] + underfunded[i]
        axes[0].text(i, tot + 180, f"n={tot:,}", ha="center", fontsize=8.5, fontweight="bold")

    rates = [sp["train"]["prevalence_underfunded"] * 100, sp["val"]["prevalence_underfunded"] * 100, sp["test"]["prevalence_underfunded"] * 100]
    axes[1].bar(x, rates, color=["#2563EB", "#0EA5E9", "#1D4ED8"], width=0.5)
    axes[1].set_ylim(0, 100)
    axes[1].set_xticks(x)
    axes[1].set_xticklabels(["Train\n(Oct 16–Nov 08)", "Validation\n(Nov 08–Nov 14)", "Test\n(Nov 14–Nov 20)"])
    axes[1].set_ylabel("Underfunded Rate (%)")
    axes[1].set_title("Underfunding Prevalence Across Chronological Splits")
    for i, r in enumerate(rates):
        axes[1].text(i, r + 1.8, f"{r:.2f}%", ha="center", fontsize=9, fontweight="bold")
    fig.tight_layout()
    p1 = os.path.join(FIG_DIR, "01_class_distribution_and_splits.png")
    fig.savefig(p1, dpi=300)
    plt.close(fig)
    saved_paths.append(p1)

    # 2. Model Performance Comparison Chart
    fig, ax = plt.subplots(figsize=(11, 5.2), dpi=300)
    model_names = [m["model_family"] for m in comp["models"]] + ["Deployed RF\n(Preserved)"]
    metric_keys = [
        ("roc_auc", "ROC-AUC", "#2563EB"),
        ("average_precision", "PR-AUC (AP)", "#059669"),
        ("f1_score", "F1-Score (y=1)", "#D97706"),
        ("balanced_accuracy", "Balanced Acc.", "#7C3AED"),
        ("specificity", "Specificity (y=0)", "#0F766E"),
    ]
    all_entries = [m["test_metrics"] for m in comp["models"]] + [comp["preserved_deployed_rf"]["test_metrics"]]
    x = np.arange(len(model_names))
    w = 0.15
    for idx, (k, label, col) in enumerate(metric_keys):
        vals = [e[k] for e in all_entries]
        bars = ax.bar(x + (idx - 2) * w, vals, width=w, label=label, color=col, alpha=0.9)
        for b, v in zip(bars, vals):
            ax.text(b.get_x() + b.get_width() / 2, v + 0.012, f"{v:.2f}", ha="center", va="bottom", fontsize=7, rotation=90)
    ax.set_xticks(x)
    ax.set_xticklabels(model_names)
    ax.set_ylim(0, 1.12)
    ax.set_ylabel("Test Set Metric Score")
    ax.set_title("Objective 4 Test Set Comparison Across Model Families (n = 2,230)")
    ax.legend(ncol=5, loc="upper center", bbox_to_anchor=(0.5, -0.12), frameon=False)
    ax.grid(axis="y", linestyle="--", alpha=0.35)
    fig.tight_layout()
    p2 = os.path.join(FIG_DIR, "02_model_performance_comparison.png")
    fig.savefig(p2, dpi=300, bbox_inches="tight")
    plt.close(fig)
    saved_paths.append(p2)

    # 3. ROC Curves
    fig, ax = plt.subplots(figsize=(7.5, 6), dpi=300)
    colors = ["#64748B", "#2563EB", "#D97706", "#059669"]
    for m, col in zip(comp["models"], colors):
        fpr, tpr, _ = roc_curve(y_test, m["_test_probs"])
        ax.plot(fpr, tpr, lw=2, color=col, label=f"{m['model_family']} (AUC = {m['test_metrics']['roc_auc']:.4f})")
    ax.plot([0, 1], [0, 1], "k--", lw=1.2, label="Random Baseline (AUC = 0.5000)")
    ax.set_xlabel("False Positive Rate (1 - Specificity)")
    ax.set_ylabel("True Positive Rate (Recall for Underfunded)")
    ax.set_title("Test Set ROC Curves (Positive Class: y = 1 Underfunded)")
    ax.legend(loc="lower right", frameon=True, fontsize=8.5)
    ax.grid(alpha=0.3)
    fig.tight_layout()
    p3 = os.path.join(FIG_DIR, "03_roc_curves.png")
    fig.savefig(p3, dpi=300)
    plt.close(fig)
    saved_paths.append(p3)

    # 4. Precision-Recall Curves
    fig, ax = plt.subplots(figsize=(7.5, 6), dpi=300)
    prevalence = float(np.mean(y_test))
    for m, col in zip(comp["models"], colors):
        prec, rec, _ = precision_recall_curve(y_test, m["_test_probs"])
        ax.plot(rec, prec, lw=2, color=col, label=f"{m['model_family']} (AP = {m['test_metrics']['average_precision']:.4f})")
    ax.axhline(prevalence, color="black", linestyle="--", lw=1.2, label=f"No-Skill Prevalence Baseline ({prevalence:.4f})")
    ax.set_xlabel("Recall (Underfunded)")
    ax.set_ylabel("Precision (Underfunded)")
    ax.set_ylim(0.5, 1.02)
    ax.set_title("Test Set Precision-Recall Curves (Positive Class: y = 1 Underfunded)")
    ax.legend(loc="lower left", frameon=True, fontsize=8.5)
    ax.grid(alpha=0.3)
    fig.tight_layout()
    p4 = os.path.join(FIG_DIR, "04_precision_recall_curves.png")
    fig.savefig(p4, dpi=300)
    plt.close(fig)
    saved_paths.append(p4)

    # 5. Confusion Matrices (2x2 Grid)
    fig, axes = plt.subplots(2, 2, figsize=(10.5, 8.2), dpi=300)
    for ax, m in zip(axes.flat, comp["models"]):
        cm_d = m["test_metrics"]["confusion_matrix"]
        mat = np.array([[cm_d["TN"], cm_d["FP"]], [cm_d["FN"], cm_d["TP"]]])
        ax.imshow(mat, cmap="Blues", vmin=0, vmax=len(y_test))
        ax.set_xticks([0, 1])
        ax.set_yticks([0, 1])
        ax.set_xticklabels(["Pred Funded (0)", "Pred Underfunded (1)"], fontsize=8.5)
        ax.set_yticklabels(["Actual Funded (0)", "Actual\nUnderfunded (1)"], fontsize=8.5)
        ax.set_title(f"{m['model_family']}\nAcc={m['test_metrics']['accuracy']:.3f} | F1={m['test_metrics']['f1_score']:.3f}", fontsize=10)
        for i in range(2):
            for j in range(2):
                val = mat[i, j]
                txt_col = "white" if val > len(y_test) * 0.45 else "#0F172A"
                ax.text(j, i, f"{val:,}\n({val / len(y_test) * 100:.1f}%)", ha="center", va="center", color=txt_col, fontsize=9, fontweight="bold")
    fig.suptitle("Test Set Confusion Matrices Across Four Model Families (n = 2,230)", fontsize=12, fontweight="bold")
    fig.tight_layout(rect=[0.02, 0.0, 1.0, 0.96])
    p5 = os.path.join(FIG_DIR, "05_confusion_matrices.png")
    fig.savefig(p5, dpi=300, bbox_inches="tight")
    plt.close(fig)
    saved_paths.append(p5)

    # 6. Feature Ablation Comparison (12 Configurations)
    ab_rows = ablation["configurations"]
    labels = [f"{r['configuration']} ({r['feature_count']})" for r in ab_rows]
    rocs = [r["test_roc_auc"] for r in ab_rows]
    aps = [r["test_average_precision"] for r in ab_rows]
    f1s = [r["test_f1"] for r in ab_rows]

    fig, ax = plt.subplots(figsize=(11.5, 7.2), dpi=300)
    y_pos = np.arange(len(labels))
    h = 0.26
    ax.barh(y_pos + h, rocs, height=h, label="Test ROC-AUC", color="#2563EB")
    ax.barh(y_pos, aps, height=h, label="Test PR-AUC (AP)", color="#059669")
    ax.barh(y_pos - h, f1s, height=h, label="Test F1-Score (y=1)", color="#D97706")
    ax.set_yticks(y_pos)
    ax.set_yticklabels(labels, fontsize=8.5)
    ax.invert_yaxis()
    ax.set_xlim(0.0, 1.06)
    ax.set_xlabel("Test Score")
    ax.set_title(f"Objective 4 Feature Ablation Across 12 Configurations ({ablation['ablation_model_family']})")
    ax.legend(ncol=3, loc="upper center", bbox_to_anchor=(0.5, -0.09), frameon=False)
    ax.grid(axis="x", linestyle="--", alpha=0.35)
    for yp, r_v in zip(y_pos, rocs):
        ax.text(r_v + 0.006, yp + h, f"{r_v:.4f}", va="center", fontsize=7.5)
    fig.tight_layout()
    p6 = os.path.join(FIG_DIR, "06_feature_ablation_comparison.png")
    fig.savefig(p6, dpi=300, bbox_inches="tight")
    plt.close(fig)
    saved_paths.append(p6)

    return saved_paths


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(FIG_DIR, exist_ok=True)

    print("[1/5] Loading MDCC dataset & running chronological leak-free split (70/15/15)...")
    prep = load_and_prepare_chronological_splits()

    print("[2/5] Running dataset validation & temporal leakage audit...")
    dataset_audit, leakage_audit = run_dataset_and_leakage_audit(prep)
    save_json(os.path.join(OUT_DIR, "dataset_audit.json"), dataset_audit)
    save_json(os.path.join(OUT_DIR, "leakage_audit.json"), leakage_audit)

    print("[3/5] Running 4-model validation tuning & comparison...")
    comp = run_four_model_comparison(prep)

    # Build clean serializable model_comparison.json and CSV
    comp_export = {
        "selection_criterion": comp["selection_criterion"],
        "objective4_champion_family": comp["objective4_champion_family"],
        "objective4_champion_config": comp["objective4_champion_config"],
        "majority_baseline": comp["majority_baseline"],
        "preserved_deployed_rf": comp["preserved_deployed_rf"],
        "models": [{k: v for k, v in m.items() if not k.startswith("_")} for m in comp["models"]],
    }
    save_json(os.path.join(OUT_DIR, "model_comparison.json"), comp_export)

    csv_rows = []
    for entry in [comp["majority_baseline"], comp["preserved_deployed_rf"]] + comp_export["models"]:
        vm = entry["val_metrics"]
        tm = entry["test_metrics"]
        cm = tm["confusion_matrix"]
        csv_rows.append(
            {
                "model_family": entry["model_family"],
                "val_roc_auc": vm["roc_auc"],
                "val_pr_auc_trapezoidal": vm["pr_auc_trapezoidal"],
                "val_average_precision": vm["average_precision"],
                "val_f1": vm["f1_score"],
                "val_brier": vm["brier_score"],
                "test_accuracy": tm["accuracy"],
                "test_balanced_accuracy": tm["balanced_accuracy"],
                "test_precision": tm["precision"],
                "test_recall": tm["recall"],
                "test_specificity": tm["specificity"],
                "test_f1": tm["f1_score"],
                "test_roc_auc": tm["roc_auc"],
                "test_pr_auc_trapezoidal": tm["pr_auc_trapezoidal"],
                "test_average_precision": tm["average_precision"],
                "test_brier": tm["brier_score"],
                "test_log_loss": tm["log_loss"],
                "test_ece": tm["ece"],
                "test_TP": cm["TP"],
                "test_FP": cm["FP"],
                "test_TN": cm["TN"],
                "test_FN": cm["FN"],
                "train_time_sec": entry["train_time_sec"],
                "test_inference_time_ms": entry["test_inference_time_ms"],
                "per_sample_inference_ms": entry["per_sample_inference_ms"],
            }
        )
    save_csv(os.path.join(OUT_DIR, "model_comparison.csv"), csv_rows, list(csv_rows[0].keys()))

    print(f"[4/5] Running 12-configuration feature ablation using {comp['objective4_champion_family']}...")
    feature_dict = build_feature_dictionary(prep["feature_names"])
    save_json(os.path.join(OUT_DIR, "feature_dictionary.json"), feature_dict)
    save_csv(os.path.join(OUT_DIR, "feature_dictionary.csv"), feature_dict, list(feature_dict[0].keys()))

    ablation = run_feature_ablation(prep, comp)
    save_json(os.path.join(OUT_DIR, "ablation_results.json"), ablation)
    save_csv(
        os.path.join(OUT_DIR, "ablation_results.csv"),
        ablation["configurations"],
        list(ablation["configurations"][0].keys()),
    )

    print("[5/5] Generating publication-quality charts & reproducibility config...")
    fig_paths = generate_figures(dataset_audit, comp, ablation, prep)

    config_snapshot = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "random_seed": SEED,
        "prediction_window_hours": 48.0,
        "negative_elapsed_events_excluded": True,
        "tfidf_fitted_strictly_on_train": True,
        "train_tfidf_vocab": prep["train_tfidf_vocab"],
        "train_tfidf_idf": prep["train_tfidf_idf"],
        "split_ratios": {"train": 0.70, "val": 0.15, "test": 0.15},
        "splits_metadata": prep["splits_metadata"],
        "raw_csv_sha256": prep["raw_csv_sha256"],
        "environment": {
            "python": platform.python_version(),
            "scikit_learn": sklearn.__version__,
            "xgboost": xgb.__version__,
            "shap": shap.__version__,
            "pandas": pd.__version__,
            "numpy": np.__version__,
            "joblib": joblib.__version__,
        },
        "selected_model_configs": {m["model_family"]: m["selected_config"] for m in comp_export["models"]},
        "objective4_champion_family": comp_export["objective4_champion_family"],
        "preserved_deployed_artifacts": {
            "random_forest_champion": "ml/models/artifacts/random_forest_champion.joblib",
            "platt_calibrator": "ml/models/artifacts/platt_calibrator.joblib",
            "champion_metadata": "ml/models/artifacts/champion_metadata.joblib",
        },
        "generated_figures": [os.path.relpath(p, os.getcwd()).replace("\\", "/") for p in fig_paths],
    }
    save_json(os.path.join(OUT_DIR, "config.json"), config_snapshot)

    print("COMPLETED OBJECTIVE 4 PIPELINE.")
    print("Champion:", comp_export["objective4_champion_family"])
    for m in comp_export["models"]:
        tm = m["test_metrics"]
        vm = m["val_metrics"]
        print(
            f"  {m['model_family']:<22} | Val AUC={vm['roc_auc']:.4f} AP={vm['average_precision']:.4f} | "
            f"Test AUC={tm['roc_auc']:.4f} AP={tm['average_precision']:.4f} F1={tm['f1_score']:.4f} "
            f"BalAcc={tm['balanced_accuracy']:.4f} Spec={tm['specificity']:.4f} Brier={tm['brier_score']:.4f}"
        )


if __name__ == "__main__":
    main()
