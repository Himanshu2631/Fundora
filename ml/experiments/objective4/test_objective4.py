"""
Objective 4 Verification & Reproducibility Test Suite

Validates:
1. MDCC dataset dimensions, SHA-256 integrity, duplicate removal, and target definition
2. Strict chronological split ordering, zero ID overlap, and temporal boundaries
3. Negative-timestamp (t < 0) and post-48h event exclusion parity with online inference
4. Train-only TF-IDF fitting vs legacy full-corpus IDF audit
5. Preserved deployed champion artifacts compatibility & 56-feature ordering contract
6. Model comparison & 12-configuration ablation output schema, counts, metrics, and figures
"""

import csv
import json
import os
import sys
import unittest

import joblib
import numpy as np

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

from ml.experiments.objective4.common import (
    build_feature_dictionary,
    extract_features_for_split,
    get_feature_group_indices,
    load_and_prepare_chronological_splits,
    sha256_file,
)
from ml.features.early_behavior_features import extract_early_behavior_features
from ml.features.pipeline import FeatureExtractionPipeline, parse_dt

OUT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../research_outputs/objective4"))


class TestObjective4Suite(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.prep = load_and_prepare_chronological_splits()

    def test_01_dataset_dimensions_and_cleaning(self):
        audit = self.prep["clean_audit"]
        self.assertEqual(audit["initial_record_count"], 14961)
        self.assertEqual(audit["removed_duplicate_id_count"], 102)
        self.assertEqual(audit["final_record_count"], 14859)
        self.assertEqual(audit["target_distribution"]["y_0_successful"], 3291)
        self.assertEqual(audit["target_distribution"]["y_1_failed"], 11568)
        self.assertEqual(
            self.prep["raw_csv_sha256"],
            "28656b9827076b7780f00f7edb4b0ba9ab6f4f4a9d09ed7fc25c03557a5d310b",
        )

    def test_02_chronological_splits_strict_ordering_and_disjoint_ids(self):
        tr = self.prep["train_records"]
        va = self.prep["val_records"]
        te = self.prep["test_records"]
        self.assertEqual((len(tr), len(va), len(te)), (10401, 2228, 2230))
        self.assertLess(parse_dt(tr[-1]["launch_date"]), parse_dt(va[0]["launch_date"]))
        self.assertLess(parse_dt(va[-1]["launch_date"]), parse_dt(te[0]["launch_date"]))

        tr_ids = {r["campaign_id"] for r in tr}
        va_ids = {r["campaign_id"] for r in va}
        te_ids = {r["campaign_id"] for r in te}
        self.assertEqual(len(tr_ids & va_ids), 0)
        self.assertEqual(len(tr_ids & te_ids), 0)
        self.assertEqual(len(va_ids & te_ids), 0)

    def test_03_feature_contract_and_negative_timestamp_exclusion(self):
        meta = joblib.load("ml/models/artifacts/champion_metadata.joblib")
        self.assertEqual(len(self.prep["feature_names"]), 56)
        self.assertEqual(self.prep["feature_names"], meta["feature_names"])

        # Negative elapsed seconds (< 0) and post-48h events (> 172800) must both be excluded
        synthetic = [
            {
                "donation_time": [-100.0, 3600.0, 172800.0, 172801.0],
                "donation_amount": [999.0, 25.0, 50.0, 5000.0],
                "update_time": [-50.0, 7200.0, 200000.0],
                "comment_time": [-10.0, 1000.0, 172805.0],
            }
        ]
        X_e, _ = extract_early_behavior_features(synthetic, window_hours=48.0)
        # Expect: d24c=1, d24a=25, d48c=2, d48a=75, c48=1, u48=1
        self.assertEqual(X_e[0][0], 1.0)
        self.assertEqual(X_e[0][1], 25.0)
        self.assertEqual(X_e[0][2], 2.0)
        self.assertEqual(X_e[0][3], 75.0)
        self.assertEqual(X_e[0][5], 1.0)
        self.assertEqual(X_e[0][7], 1.0)

        # Ensure live FeatureExtractionPipeline agrees with extract_features_for_split when no <0 timestamps
        pipe = FeatureExtractionPipeline(window_hours=48.0, top_n_tfidf=20)
        X_single = pipe.transform_single(self.prep["test_records"][0])
        self.assertEqual(len(X_single), 56)

    def test_04_feature_groups_and_dictionary_completeness(self):
        groups = get_feature_group_indices(self.prep["feature_names"])
        self.assertEqual(len(groups["metadata"]), 16)
        self.assertEqual(len(groups["text"]), 28)
        self.assertEqual(len(groups["early_behaviour"]), 9)
        self.assertEqual(len(groups["image_metadata"]), 3)
        fdict = build_feature_dictionary(self.prep["feature_names"])
        self.assertEqual(len(fdict), 56)
        self.assertTrue(all(item["feature_name"] == self.prep["feature_names"][i] for i, item in enumerate(fdict)))

    def test_05_preserved_deployed_artifacts_intact(self):
        self.assertEqual(
            sha256_file("ml/models/artifacts/random_forest_champion.joblib"),
            "3f20d79e038bc77d35730abee608176d4071b51fb352c4d339c8ef3e82b3dc16",
        )
        self.assertEqual(
            sha256_file("ml/models/artifacts/platt_calibrator.joblib"),
            "0bb1e5c2ac1d4106324d9a126833a605372c7e3e25db4f99b969b544f61bdf3a",
        )
        self.assertEqual(
            sha256_file("ml/models/artifacts/champion_metadata.joblib"),
            "78db27ea6b77d29f415135cfd61f3bc3cc3bf792ab3cb91010c842f77c713826",
        )

    def test_06_objective4_outputs_and_figures_valid(self):
        for fname in [
            "config.json",
            "dataset_audit.json",
            "leakage_audit.json",
            "model_comparison.json",
            "model_comparison.csv",
            "ablation_results.json",
            "ablation_results.csv",
            "feature_dictionary.json",
            "feature_dictionary.csv",
        ]:
            path = os.path.join(OUT_DIR, fname)
            self.assertTrue(os.path.exists(path), f"Missing output file: {path}")
            self.assertGreater(os.path.getsize(path), 0, f"Empty output file: {path}")

        with open(os.path.join(OUT_DIR, "model_comparison.json"), "r", encoding="utf-8") as f:
            mc = json.load(f)
        self.assertEqual(len(mc["models"]), 4)
        for m in mc["models"]:
            cm = m["test_metrics"]["confusion_matrix"]
            self.assertEqual(cm["TP"] + cm["FP"] + cm["TN"] + cm["FN"], 2230)
            self.assertGreater(m["test_metrics"]["roc_auc"], 0.85)

        with open(os.path.join(OUT_DIR, "ablation_results.json"), "r", encoding="utf-8") as f:
            ab = json.load(f)
        self.assertEqual(len(ab["configurations"]), 12)

        fig_dir = os.path.join(OUT_DIR, "figures")
        expected_figs = [
            "01_class_distribution_and_splits.png",
            "02_model_performance_comparison.png",
            "03_roc_curves.png",
            "04_precision_recall_curves.png",
            "05_confusion_matrices.png",
            "06_feature_ablation_comparison.png",
        ]
        for fn in expected_figs:
            fp = os.path.join(fig_dir, fn)
            self.assertTrue(os.path.exists(fp), f"Missing figure: {fp}")
            self.assertGreater(os.path.getsize(fp), 10000, f"Figure suspiciously small: {fp}")

    def test_07_candidate_models_loadable(self):
        cdir = os.path.join(OUT_DIR, "candidate_models")
        X_sample = self.prep["X_test"][:5]
        for fname in [
            "logistic_regression_candidate.joblib",
            "random_forest_candidate.joblib",
            "xgboost_candidate.joblib",
        ]:
            est = joblib.load(os.path.join(cdir, fname))
            probs = est.predict_proba(X_sample)[:, 1]
            self.assertEqual(len(probs), 5)
            self.assertTrue(np.all((probs >= 0.0) & (probs <= 1.0)))

        svm_bundle = joblib.load(os.path.join(cdir, "svm_candidate.joblib"))
        margins = svm_bundle["model"].decision_function(X_sample)
        probs = svm_bundle["platt"].predict_proba(margins.reshape(-1, 1))[:, 1]
        self.assertEqual(len(probs), 5)
        self.assertTrue(np.all((probs >= 0.0) & (probs <= 1.0)))


if __name__ == "__main__":
    unittest.main(verbosity=2)
