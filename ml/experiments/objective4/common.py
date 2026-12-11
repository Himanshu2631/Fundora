"""
Shared utilities for Objective 4 experiments:
- Dataset loading & cryptographic inventory
- Strict leak-free train-only TF-IDF fitting & 48-hour feature extraction
- 56-feature metadata dictionary
- Standardized metrics & calibration evaluation (positive class: y=1 Underfunded)
"""

import csv
import hashlib
import math
import os
import re
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from sklearn.linear_model import LogisticRegression as SkLogisticRegression
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    balanced_accuracy_score,
    brier_score_loss,
    confusion_matrix,
    f1_score,
    log_loss,
    precision_score,
    recall_score,
    roc_auc_score,
)

from ml.data.loader import MDCCDataLoader
from ml.evaluation.metrics import calculate_calibration_curve, calculate_pr_auc
from ml.features.early_behavior_features import extract_early_behavior_features
from ml.features.image_features import extract_image_features
from ml.features.metadata_features import extract_metadata_features
from ml.features.pipeline import parse_dt
from ml.features.text_features import (
    DEFAULT_CHAMPION_VOCAB,
    DEFAULT_IDF_WEIGHTS,
    extract_text_features,
)
from ml.preprocessing.cleaner import MDCCDataCleaner

SEED = 42


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_ids(campaign_ids: List[str]) -> str:
    h = hashlib.sha256()
    h.update("\n".join(campaign_ids).encode("utf-8"))
    return h.hexdigest()


def fit_tfidf_vocab_and_idf_on_train(
    train_records: List[Dict[str, Any]], top_n_tfidf: int = 20
) -> Tuple[List[str], Dict[str, float]]:
    """Fits TF-IDF vocabulary and smooth IDF weights strictly on the training set."""
    token_doc_counts: Dict[str, int] = {}
    for rec in train_records:
        text = str(rec.get("description", "")).lower()
        words = set(re.findall(r"\b[a-z]{3,}\b", text))
        for w in words:
            token_doc_counts[w] = token_doc_counts.get(w, 0) + 1

    sorted_vocab = sorted(token_doc_counts.items(), key=lambda x: (-x[1], x[0]))
    selected_vocab = [w for w, _ in sorted_vocab[:top_n_tfidf]]
    total_docs = len(train_records)
    idf_dict = {}
    for w in selected_vocab:
        df_val = token_doc_counts.get(w, 0)
        idf_dict[w] = math.log((1.0 + total_docs) / (1.0 + df_val)) + 1.0
    return selected_vocab, idf_dict


def extract_features_for_split(
    records: List[Dict[str, Any]],
    vocabulary: List[str],
    idf_dict: Dict[str, float],
    window_hours: float = 48.0,
    allow_negative_elapsed: bool = False,
) -> Tuple[np.ndarray, np.ndarray, List[str]]:
    """
    Extracts the 56 features for a partition without touching any other partition.
    When allow_negative_elapsed=False (default leak-free mode), only 0 <= t <= window_hours*3600
    events are included, matching live FastAPI predictor behavior.
    """
    meta_X, meta_names = extract_metadata_features(records)
    text_X, text_names = extract_text_features(
        records,
        top_n_tfidf=len(vocabulary),
        vocabulary=vocabulary,
        idf_dict=idf_dict,
    )
    if allow_negative_elapsed:
        early_X, early_names = _extract_early_legacy(records, window_hours=window_hours)
    else:
        early_X, early_names = extract_early_behavior_features(records, window_hours=window_hours)
    img_X, img_names = extract_image_features(records)

    feature_names = meta_names + text_names + early_names + img_names
    rows = [meta_X[i] + text_X[i] + early_X[i] + img_X[i] for i in range(len(records))]
    y = [
        int(rec.get("target_viability_risk", 1 if rec.get("raised", 0) < rec.get("goal", 1) else 0))
        for rec in records
    ]
    return np.asarray(rows, dtype=np.float64), np.asarray(y, dtype=np.int64), feature_names


def _extract_early_legacy(
    records: List[Dict[str, Any]], window_hours: float = 48.0
) -> Tuple[List[List[float]], List[str]]:
    """Legacy pre-audit behavior (included negative t < 0 timestamps) used solely for diff auditing."""
    feature_names = [
        "donations_first_24h_count",
        "donations_first_24h_amount",
        "donations_first_48h_count",
        "donations_first_48h_amount",
        "early_donation_velocity",
        "early_comment_count",
        "early_comment_density",
        "early_update_count",
        "early_update_frequency",
    ]
    cutoff_24 = 24.0 * 3600.0
    cutoff_48 = window_hours * 3600.0
    matrix = []
    for rec in records:
        d_times = rec.get("donation_time", [])
        d_amts = rec.get("donation_amount", [])
        u_times = rec.get("update_time", [])
        c_times = rec.get("comment_time", [])
        d24c, d24a, d48c, d48a = 0, 0.0, 0, 0.0
        for idx, t in enumerate(d_times):
            try:
                sec = float(t)
                amt = float(d_amts[idx]) if idx < len(d_amts) else 0.0
                if sec <= cutoff_48:
                    d48c += 1
                    d48a += amt
                    if sec <= cutoff_24:
                        d24c += 1
                        d24a += amt
            except (ValueError, TypeError):
                continue
        u48 = sum(1 for t in u_times if _safe_le(t, cutoff_48))
        c48 = sum(1 for t in c_times if _safe_le(t, cutoff_48))
        matrix.append(
            [
                float(d24c),
                float(d24a),
                float(d48c),
                float(d48a),
                float(d48a / window_hours),
                float(c48),
                float(c48) / float(max(1, d48c)),
                float(u48),
                float(u48) / window_hours,
            ]
        )
    return matrix, feature_names


def _safe_le(val: Any, cutoff: float) -> bool:
    try:
        return float(val) <= cutoff
    except (ValueError, TypeError):
        return False


def load_and_prepare_chronological_splits(
    raw_csv_path: str = "ml/data/raw_data.csv",
    train_ratio: float = 0.70,
    val_ratio: float = 0.15,
) -> Dict[str, Any]:
    """Loads raw MDCC CSV, cleans records, splits chronologically 70/15/15, and extracts leak-free matrices."""
    loader = MDCCDataLoader()
    raw_records = loader.load_csv(raw_csv_path)

    cleaner = MDCCDataCleaner()
    cleaned_records, clean_audit = cleaner.clean_and_build_target(raw_records)

    sorted_records = sorted(cleaned_records, key=lambda r: parse_dt(r["launch_date"]))
    total_n = len(sorted_records)
    n_train = int(total_n * train_ratio)
    n_val = int(total_n * val_ratio)

    train_records = sorted_records[:n_train]
    val_records = sorted_records[n_train : n_train + n_val]
    test_records = sorted_records[n_train + n_val :]

    train_vocab, train_idf = fit_tfidf_vocab_and_idf_on_train(train_records, top_n_tfidf=20)

    X_train, y_train, feature_names = extract_features_for_split(
        train_records, vocabulary=train_vocab, idf_dict=train_idf, allow_negative_elapsed=False
    )
    X_val, y_val, _ = extract_features_for_split(
        val_records, vocabulary=train_vocab, idf_dict=train_idf, allow_negative_elapsed=False
    )
    X_test, y_test, _ = extract_features_for_split(
        test_records, vocabulary=train_vocab, idf_dict=train_idf, allow_negative_elapsed=False
    )

    def _split_meta(recs: List[Dict[str, Any]], y_arr: np.ndarray) -> Dict[str, Any]:
        cids = [r["campaign_id"] for r in recs]
        n = len(y_arr)
        n_pos = int(np.sum(y_arr))
        n_neg = int(n - n_pos)
        return {
            "count": n,
            "y_0_funded": n_neg,
            "y_1_underfunded": n_pos,
            "prevalence_underfunded": round(n_pos / n, 4) if n else 0.0,
            "funded_rate": round(n_neg / n, 4) if n else 0.0,
            "date_min": recs[0]["launch_date"] if recs else None,
            "date_max": recs[-1]["launch_date"] if recs else None,
            "campaign_ids_sha256": sha256_ids(cids),
        }

    return {
        "raw_csv_path": raw_csv_path,
        "raw_csv_sha256": sha256_file(raw_csv_path),
        "clean_audit": clean_audit,
        "train_records": train_records,
        "val_records": val_records,
        "test_records": test_records,
        "X_train": X_train,
        "y_train": y_train,
        "X_val": X_val,
        "y_val": y_val,
        "X_test": X_test,
        "y_test": y_test,
        "feature_names": feature_names,
        "train_tfidf_vocab": train_vocab,
        "train_tfidf_idf": {k: round(v, 6) for k, v in train_idf.items()},
        "legacy_vocab_matches_train": (train_vocab == DEFAULT_CHAMPION_VOCAB),
        "legacy_idf_max_diff": round(
            max(abs(train_idf[w] - DEFAULT_IDF_WEIGHTS[w]) for w in train_vocab), 6
        ),
        "splits_metadata": {
            "strategy": "Chronological sorted by launch_date (70% / 15% / 15%)",
            "train": _split_meta(train_records, y_train),
            "val": _split_meta(val_records, y_val),
            "test": _split_meta(test_records, y_test),
        },
    }


def evaluate_predictions(
    y_true: np.ndarray,
    y_prob: np.ndarray,
    threshold: float = 0.5,
) -> Dict[str, Any]:
    """
    Computes all required classification & probabilistic metrics.
    Positive class: y = 1 (Underfunded / High Viability Risk).
    """
    y_true_i = np.asarray(y_true, dtype=np.int64)
    y_prob_f = np.clip(np.asarray(y_prob, dtype=np.float64), 0.0, 1.0)
    y_pred = (y_prob_f >= threshold).astype(np.int64)

    tn, fp, fn, tp = confusion_matrix(y_true_i, y_pred, labels=[0, 1]).ravel()
    specificity = float(tn / (tn + fp)) if (tn + fp) > 0 else 0.0
    ece = calculate_calibration_curve(y_true_i.tolist(), y_prob_f.tolist(), n_bins=10)[
        "expected_calibration_error"
    ]

    return {
        "positive_class": "1 (Underfunded: raised < goal)",
        "threshold": threshold,
        "prevalence": round(float(np.mean(y_true_i)), 4),
        "accuracy": round(float(accuracy_score(y_true_i, y_pred)), 4),
        "balanced_accuracy": round(float(balanced_accuracy_score(y_true_i, y_pred)), 4),
        "precision": round(float(precision_score(y_true_i, y_pred, zero_division=0)), 4),
        "recall": round(float(recall_score(y_true_i, y_pred, zero_division=0)), 4),
        "f1_score": round(float(f1_score(y_true_i, y_pred, zero_division=0)), 4),
        "specificity": round(specificity, 4),
        "roc_auc": round(float(roc_auc_score(y_true_i, y_prob_f)), 4),
        "pr_auc_trapezoidal": round(float(calculate_pr_auc(y_true_i.tolist(), y_prob_f.tolist())), 4),
        "average_precision": round(float(average_precision_score(y_true_i, y_prob_f)), 4),
        "brier_score": round(float(brier_score_loss(y_true_i, y_prob_f)), 4),
        "log_loss": round(float(log_loss(y_true_i, np.clip(y_prob_f, 1e-15, 1.0 - 1e-15))), 4),
        "ece": round(float(ece), 4),
        "confusion_matrix": {"TP": int(tp), "FP": int(fp), "TN": int(tn), "FN": int(fn)},
    }


def fit_platt_on_scores_val_only(scores_val: np.ndarray, y_val: np.ndarray) -> SkLogisticRegression:
    """Fits a sigmoid Platt scaler strictly on validation scores/margins (zero test leakage)."""
    lr = SkLogisticRegression(C=1.0, solver="lbfgs", random_state=SEED)
    lr.fit(np.asarray(scores_val).reshape(-1, 1), np.asarray(y_val, dtype=np.int64))
    return lr


def build_feature_dictionary(feature_names: List[str]) -> List[Dict[str, Any]]:
    """Constructs the complete 56-feature audit dictionary with data sources and 48h availability."""
    meta_specs = {
        "goal": ("Campaign Metadata", "raw_data.csv: goal", "float64", "Direct campaign funding target (>0)", "Launch t=0", "Rejected in cleaning if null or <=0; median-imputed if needed in pipeline"),
        "log_goal": ("Campaign Metadata", "raw_data.csv: goal", "float64", "log(1 + goal)", "Launch t=0", "Derived from positive goal"),
        "launch_day": ("Campaign Metadata", "raw_data.csv: launch_date", "float64 (0-6)", "dt.weekday() from launch_date", "Launch t=0", "Malformed dates rejected in cleaning"),
        "launch_hour": ("Campaign Metadata", "raw_data.csv: launch_date", "float64 (0-23)", "dt.hour from launch_date", "Launch t=0", "Malformed dates rejected in cleaning"),
        "is_weekend": ("Campaign Metadata", "raw_data.csv: launch_date", "binary (0/1)", "1.0 if weekday in {5,6} else 0.0", "Launch t=0", "Derived from launch_date"),
    }
    text_specs = {
        "description_length": ("Campaign Textual", "raw_data.csv: clean_description / raw_description", "float64", "len(description) in characters", "Available at launch (caveat: MDCC scrape reflects snapshot copy; edit timestamps unavailable)", "Empty string -> 0.0"),
        "description_word_count": ("Campaign Textual", "raw_data.csv: clean_description / raw_description", "float64", "Count of regex word tokens [a-z]+", "Available at launch (same snapshot caveat)", "Empty string -> 0.0"),
        "sentence_count": ("Campaign Textual", "raw_data.csv: clean_description / raw_description", "float64", "Non-empty [.!?]+ split count (min 1)", "Available at launch (same snapshot caveat)", "Minimum 1 sentence"),
        "avg_word_length": ("Campaign Textual", "raw_data.csv: clean_description / raw_description", "float64", "sum(len(w)) / word_count", "Available at launch (same snapshot caveat)", "0.0 if 0 words"),
        "readability_score": ("Campaign Textual", "raw_data.csv: clean_description / raw_description", "float64", "Clamped Automated Readability Index [0, 100]", "Available at launch (same snapshot caveat)", "0.0 if 0 words"),
        "sentiment_pos_ratio": ("Campaign Textual", "raw_data.csv: clean_description / raw_description", "float64", "Count(positive lexicon hits) / word_count", "Available at launch (same snapshot caveat)", "0.0 if 0 words"),
        "sentiment_neg_ratio": ("Campaign Textual", "raw_data.csv: clean_description / raw_description", "float64", "Count(crisis/urgency lexicon hits) / word_count", "Available at launch (same snapshot caveat)", "0.0 if 0 words"),
        "sentiment_polarity_net": ("Campaign Textual", "raw_data.csv: clean_description / raw_description", "float64", "sentiment_pos_ratio - sentiment_neg_ratio", "Available at launch (same snapshot caveat)", "0.0 if 0 words"),
    }
    early_specs = {
        "donations_first_24h_count": ("Early Behavioural", "raw_data.csv: donation_time", "float64", "Count of donation events with 0 <= t <= 86,400s", "Strictly <= 24h (<= 48h cutoff)", "Empty/missing sequence -> 0.0; negative t excluded"),
        "donations_first_24h_amount": ("Early Behavioural", "raw_data.csv: donation_time, donation_amount", "float64", "Sum(donation_amount) for 0 <= t <= 86,400s", "Strictly <= 24h (<= 48h cutoff)", "Empty/missing sequence -> 0.0; negative t excluded"),
        "donations_first_48h_count": ("Early Behavioural", "raw_data.csv: donation_time", "float64", "Count of donation events with 0 <= t <= 172,800s", "Strictly <= 48h cutoff", "Empty/missing sequence -> 0.0; negative t excluded"),
        "donations_first_48h_amount": ("Early Behavioural", "raw_data.csv: donation_time, donation_amount", "float64", "Sum(donation_amount) for 0 <= t <= 172,800s", "Strictly <= 48h cutoff", "Empty/missing sequence -> 0.0; negative t excluded"),
        "early_donation_velocity": ("Early Behavioural", "raw_data.csv: donation_time, donation_amount", "float64", "donations_first_48h_amount / 48.0 ($/hr)", "Strictly <= 48h cutoff", "0.0 if no <=48h donations"),
        "early_comment_count": ("Early Behavioural", "raw_data.csv: comment_time", "float64", "Count of comments with 0 <= t <= 172,800s", "Strictly <= 48h cutoff", "Empty/missing sequence -> 0.0; negative t excluded"),
        "early_comment_density": ("Early Behavioural", "raw_data.csv: comment_time, donation_time", "float64", "early_comment_count / max(1, donations_first_48h_count)", "Strictly <= 48h cutoff", "0.0 denominator guarded via max(1, count)"),
        "early_update_count": ("Early Behavioural", "raw_data.csv: update_time", "float64", "Count of creator updates with 0 <= t <= 172,800s", "Strictly <= 48h cutoff", "Empty/missing sequence -> 0.0; negative t excluded"),
        "early_update_frequency": ("Early Behavioural", "raw_data.csv: update_time", "float64", "early_update_count / 48.0 (updates/hr)", "Strictly <= 48h cutoff", "0.0 if no <=48h updates"),
    }
    img_specs = {
        "has_cover_photo": ("Image Metadata", "raw_data.csv: cover_photo (boolean/filename metadata)", "binary (0/1)", "1.0 if cover_photo indicates image presence else 0.0 (metadata only, no CNN)", "Launch/snapshot metadata (edit timestamp unavailable)", "Missing/empty -> 0.0"),
        "num_body_photos": ("Image Metadata", "raw_data.csv: num_photo_main_body (count metadata)", "float64", "Count of inline body photos (metadata only, no CNN)", "Launch/snapshot metadata (edit timestamp unavailable)", "Missing/null -> 0.0"),
        "total_photo_count": ("Image Metadata", "raw_data.csv: cover_photo + num_photo_main_body", "float64", "has_cover_photo + num_body_photos", "Launch/snapshot metadata (edit timestamp unavailable)", "Derived sum"),
    }

    rows = []
    for idx, fname in enumerate(feature_names):
        if fname in meta_specs:
            grp, src, dtype, calc, avail, mv = meta_specs[fname]
        elif fname.startswith("cat_"):
            grp = "Campaign Metadata"
            src = "raw_data.csv: category"
            dtype = "binary (0/1)"
            calc = f"One-hot indicator for {fname}"
            avail = "Launch t=0"
            mv = "Unrecognized/missing mapped to cat_other"
        elif fname.startswith("country_"):
            grp = "Campaign Metadata"
            src = "raw_data.csv: country"
            dtype = "binary (0/1)"
            calc = f"One-hot indicator for {fname}"
            avail = "Launch t=0"
            mv = "Unrecognized/missing mapped to country_other"
        elif fname in text_specs:
            grp, src, dtype, calc, avail, mv = text_specs[fname]
        elif fname.startswith("tfidf_"):
            term = fname.replace("tfidf_", "", 1)
            grp = "Campaign Textual"
            src = "raw_data.csv: clean_description / raw_description"
            dtype = "float64"
            calc = f"TF(term='{term}') * train_IDF(term) over train top-20 vocabulary"
            avail = "Available at launch (IDF fitted on train split only; same snapshot caveat)"
            mv = "0.0 if word count is 0 or term absent"
        elif fname in early_specs:
            grp, src, dtype, calc, avail, mv = early_specs[fname]
        elif fname in img_specs:
            grp, src, dtype, calc, avail, mv = img_specs[fname]
        else:
            grp, src, dtype, calc, avail, mv = ("Other", "unknown", "float64", fname, "unknown", "0.0")

        rows.append(
            {
                "index": idx,
                "feature_name": fname,
                "feature_group": grp,
                "data_source": src,
                "data_type": dtype,
                "calculation_method": calc,
                "available_within_48h": avail,
                "missing_value_handling": mv,
            }
        )
    return rows


def get_feature_group_indices(feature_names: List[str]) -> Dict[str, List[int]]:
    """Returns sorted column indices for the four canonical feature groups."""
    groups: Dict[str, List[int]] = {
        "metadata": [],
        "text": [],
        "early_behaviour": [],
        "image_metadata": [],
    }
    early_set = {
        "donations_first_24h_count",
        "donations_first_24h_amount",
        "donations_first_48h_count",
        "donations_first_48h_amount",
        "early_donation_velocity",
        "early_comment_count",
        "early_comment_density",
        "early_update_count",
        "early_update_frequency",
    }
    img_set = {"has_cover_photo", "num_body_photos", "total_photo_count"}
    text_base = {
        "description_length",
        "description_word_count",
        "sentence_count",
        "avg_word_length",
        "readability_score",
        "sentiment_pos_ratio",
        "sentiment_neg_ratio",
        "sentiment_polarity_net",
    }
    for i, name in enumerate(feature_names):
        if name in early_set:
            groups["early_behaviour"].append(i)
        elif name in img_set:
            groups["image_metadata"].append(i)
        elif name in text_base or name.startswith("tfidf_"):
            groups["text"].append(i)
        else:
            groups["metadata"].append(i)
    return groups
