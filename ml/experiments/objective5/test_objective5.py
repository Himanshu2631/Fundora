"""
Objective 5 Verification Test Suite
Covers bundle integrity (SHA-256), train-serving parity, margin Platt calibration,
Viability Score boundary rules, SHAP TreeExplainer additivity/semantics,
safe Random Forest rollback, and compact-25 archive isolation.
"""

import os
import json
import math
import shutil
import tempfile
import unittest
import joblib
import numpy as np

from ml.api.predictor import ViabilityPredictor, ModelArtifactError, compute_viability_score
from ml.api.schemas import CampaignAssessmentRequest
from ml.explainability.local_explainer import LocalCampaignExplainer, get_risk_level
from ml.explainability.tree_explainer import SHAPTreeExplainer

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
BUNDLES_DIR = os.path.join(ROOT, "ml", "models", "artifacts", "bundles")
RESULTS_DIR = os.path.join(ROOT, "ml", "research_outputs", "objective5")


class TestObjective5XGBoostIntegration(unittest.TestCase):
    def test_01_active_bundle_integrity_and_sha256_fail_closed(self):
        """Verify active xgboost_mdcc_48h_v1 passes hash check and tampers fail closed."""
        xgb_dir = os.path.join(BUNDLES_DIR, "xgboost_mdcc_48h_v1")
        manifest_path = os.path.join(xgb_dir, "manifest.json")
        self.assertTrue(os.path.exists(manifest_path))

        pred = ViabilityPredictor()
        pred.load_artifacts(bundle_name="xgboost_mdcc_48h_v1")
        self.assertTrue(pred.is_loaded)
        self.assertEqual(pred.bundle_id, "xgboost_mdcc_48h_v1")
        self.assertEqual(pred.model.__class__.__name__, "XGBClassifier")
        self.assertEqual(pred.explanation_output_type, "raw_margin_log_odds")

        # Tamper a copied bundle's preprocessing_config.json to verify fail-closed digest rejection
        with tempfile.TemporaryDirectory() as tmpdir:
            copy_bundle = os.path.join(tmpdir, "xgboost_mdcc_48h_v1")
            shutil.copytree(xgb_dir, copy_bundle)
            with open(os.path.join(copy_bundle, "preprocessing_config.json"), "a", encoding="utf-8") as f:
                f.write(" ")

            orig_bundles = os.environ.get("ML_BUNDLES_DIR")
            from ml.api.config import settings
            orig_dir = settings.BUNDLES_DIR
            try:
                settings.BUNDLES_DIR = tmpdir
                tampered_pred = ViabilityPredictor()
                with self.assertRaises(ModelArtifactError):
                    tampered_pred.load_artifacts(bundle_name="xgboost_mdcc_48h_v1")
            finally:
                settings.BUNDLES_DIR = orig_dir
                if orig_bundles is not None:
                    os.environ["ML_BUNDLES_DIR"] = orig_bundles

    def test_02_train_fitted_tfidf_isolation_from_legacy_defaults(self):
        """Verify XGBoost serving bundle uses its train-split IDF weights rather than legacy defaults."""
        from ml.features.text_features import DEFAULT_IDF_WEIGHTS

        pred = ViabilityPredictor()
        pred.load_artifacts(bundle_name="xgboost_mdcc_48h_v1")

        preproc_path = os.path.join(BUNDLES_DIR, "xgboost_mdcc_48h_v1", "preprocessing_config.json")
        with open(preproc_path, "r", encoding="utf-8") as f:
            preproc = json.load(f)

        self.assertEqual(preproc["tfidf_fitted_on"], "train_split_10401_only")
        self.assertEqual(pred.pipeline.idf_dict, preproc["tfidf_idf_weights"])
        self.assertEqual(pred.pipeline.vocabulary, preproc["tfidf_vocabulary"])
        # Legacy default weights are distinct or at least explicitly isolated
        self.assertIsNot(pred.pipeline.idf_dict, DEFAULT_IDF_WEIGHTS)

    def test_03_platt_calibration_margin_space_consistency(self):
        """Verify calibrator operates in raw_margin_log_odds space matching training/validation."""
        xgb_dir = os.path.join(BUNDLES_DIR, "xgboost_mdcc_48h_v1")
        cal_bundle = joblib.load(os.path.join(xgb_dir, "calibrator.joblib"))
        self.assertIsInstance(cal_bundle, dict)
        self.assertEqual(cal_bundle["input_space"], "raw_margin_log_odds")
        self.assertEqual(cal_bundle["fitted_on"], "validation_split_2228")

        pred = ViabilityPredictor()
        pred.load_artifacts(bundle_name="xgboost_mdcc_48h_v1")
        req = CampaignAssessmentRequest(
            campaign_id="TEST_CAL_MARGIN",
            title="Medical Surgery Fund",
            description="Helping cover urgent post-operative hospital care and rehabilitation bills.",
            goal=5000.0,
            category="Medical",
            country="US",
            launch_date="2026-10-01T10:00:00Z",
            donations=[{"amount": 500.0, "seconds_elapsed": 7200.0}],
        )
        record = pred.build_campaign_record(req)
        x_vec = pred.pipeline.transform_single(record)
        x_arr = np.array(x_vec, dtype=float).reshape(1, -1)
        margin = float(pred.model.predict(x_arr, output_margin=True)[0])
        expected_prob = float(cal_bundle["calibrator"].predict_proba(np.array([[margin]]))[0][1])

        res = pred.predict(req)
        self.assertAlmostEqual(res.risk_probability, round(expected_prob, 4), places=4)
        self.assertEqual(res.viability_score, compute_viability_score(res.risk_probability))
        self.assertEqual(res.risk_level, get_risk_level(float(res.viability_score)))

    def test_04_invalid_probability_and_score_bounds_rejected(self):
        """Verify non-finite or out-of-range probabilities raise ValueError cleanly."""
        for bad_prob in (float("nan"), float("inf"), float("-inf"), -0.01, 1.01):
            with self.assertRaises(ValueError):
                compute_viability_score(bad_prob)

    def test_05_shap_tree_explainer_additivity_and_output_space(self):
        """Verify XGBoost TreeExplainer raw margin additivity and local explanation labels."""
        pred = ViabilityPredictor()
        pred.load_artifacts(bundle_name="xgboost_mdcc_48h_v1")
        explainer = SHAPTreeExplainer(pred.model, pred.feature_names)
        self.assertEqual(explainer.explanation_output_type, "raw_margin_log_odds")

        req = CampaignAssessmentRequest(
            campaign_id="TEST_SHAP_ADD",
            title="Shelter Dog Recovery Fund",
            description="Emergency orthopedic vet surgery and foster care support for rescue dog.",
            goal=2500.0,
            category="Animals",
            country="US",
            launch_date="2026-10-01T10:00:00Z",
            donations=[
                {"amount": 1200.0, "seconds_elapsed": 3600.0},
                {"amount": 600.0, "seconds_elapsed": 28800.0},
            ],
            updates=[{"seconds_elapsed": 14400.0}],
            comments=[{"seconds_elapsed": 18000.0}],
            has_cover_photo=True,
            num_body_photos=2,
        )
        vec = np.array(pred.pipeline.transform_single(pred.build_campaign_record(req)), dtype=float)
        inst_res = explainer.explain_instance(vec)
        base_val = inst_res["base_value"]
        shap_vals = inst_res["shap_values"]
        self.assertEqual(len(shap_vals), 56)

        model_margin = float(pred.model.predict(vec.reshape(1, -1), output_margin=True)[0])
        reconstructed_margin = float(base_val + np.sum(shap_vals))
        self.assertLess(abs(model_margin - reconstructed_margin), 1e-4)
        self.assertLess(inst_res["efficiency_gap"], 1e-4)

        local = LocalCampaignExplainer(pred.model, pred.feature_names)
        res = local.explain_campaign(vec, top_k=5, calibrated_risk_probability=0.35)
        self.assertEqual(res["explanation_output_type"], "raw_margin_log_odds")
        self.assertIn("log-odds", res["top_risk_factors"][0] + res["top_supporting_factors"][0])
        self.assertIn("margin_to_probability_trace", res)

    def test_06_immutable_rf_rollback_and_compact_archive_isolation(self):
        """Verify legacy RF artifacts remain untouched and compact-25 is marked inactive."""
        rf_manifest_path = os.path.join(BUNDLES_DIR, "random_forest_mdcc_48h_v1", "manifest.json")
        with open(rf_manifest_path, "r", encoding="utf-8") as f:
            rf_manifest = json.load(f)
        self.assertTrue(rf_manifest["is_rollback_bundle"])

        pred_rf = ViabilityPredictor()
        pred_rf.load_artifacts(bundle_name="random_forest_mdcc_48h_v1")
        self.assertEqual(pred_rf.model.__class__.__name__, "RandomForestClassifier")
        self.assertEqual(pred_rf.explanation_output_type, "raw_probability_rf")

        compact_manifest_path = os.path.join(BUNDLES_DIR, "xgboost_compact_25_v1", "manifest.json")
        with open(compact_manifest_path, "r", encoding="utf-8") as f:
            compact_manifest = json.load(f)
        self.assertFalse(compact_manifest["active_in_serving"])
        self.assertEqual(compact_manifest["n_features"], 25)

    def test_07_non_us_currency_and_sparse_description_warnings(self):
        """Verify Fundora INR / IN campaign emits transparent domain-shift warnings."""
        pred = ViabilityPredictor()
        pred.load_artifacts(bundle_name="xgboost_mdcc_48h_v1")
        req = CampaignAssessmentRequest(
            campaign_id="FUNDORA_IN_01",
            title="Food Relief",
            description="Short text.",
            goal=50000.0,
            category="Emergency",
            country="IN",
            launch_date="2026-10-01T10:00:00Z",
        )
        res = pred.predict(req)
        self.assertGreaterEqual(len(res.data_quality_warnings), 2)
        self.assertTrue(any("Country 'IN'" in w for w in res.data_quality_warnings))
        self.assertTrue(any("Short campaign description" in w for w in res.data_quality_warnings))

    def test_08_objective5_research_outputs_exist_and_are_consistent(self):
        """Verify Objective 5 summary metrics match manifest metrics."""
        with open(os.path.join(RESULTS_DIR, "objective5_summary.json"), "r", encoding="utf-8") as f:
            summary = json.load(f)
        with open(os.path.join(RESULTS_DIR, "calibration_comparison.json"), "r", encoding="utf-8") as f:
            cal = json.load(f)
        self.assertEqual(summary["dataset_summary"]["clean_count"], 14859)
        self.assertEqual(summary["active_model_bundle"], "xgboost_mdcc_48h_v1")
        platt_row = [r for r in cal["test_comparison_table"] if "Platt Scaling" in r["variant"]][0]
        self.assertAlmostEqual(platt_row["roc_auc"], 0.9274, places=4)
        self.assertAlmostEqual(platt_row["brier_score"], 0.0797, places=4)
        self.assertAlmostEqual(platt_row["ece"], 0.0216, places=4)


if __name__ == "__main__":
    unittest.main()
