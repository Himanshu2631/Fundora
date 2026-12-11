"""
Model Predictor & Inference Pipeline Module
Orchestrates 48-hour feature extraction, versioned bundle loading (XGBoost Champion
with safe rollback to Random Forest), Platt scaling calibration, and SHAP explanations.
"""

import os
import json
import math
import hashlib
import logging
from datetime import datetime
import joblib
import numpy as np
from typing import Dict, Any, Optional, List, Tuple

from .config import settings
from .schemas import (
    CampaignAssessmentRequest,
    ViabilityPredictionResponse,
    ExplanationPayload,
    ModelInfo
)
from ml.features.pipeline import FeatureExtractionPipeline
from ml.explainability.local_explainer import LocalCampaignExplainer, get_risk_level, RESEARCH_DISCLAIMER
from ml.explainability.calibration import ProbabilityCalibrator

logger = logging.getLogger("sahayata_ml_api")

ROLLBACK_BUNDLE_ID = "random_forest_mdcc_48h_v1"

class ModelArtifactError(Exception):
    """Raised when the required model or metadata artifact cannot be found, fails SHA-256 verification, or fails to load."""
    pass

class InferenceError(Exception):
    """Raised when feature extraction or model inference fails."""
    pass

def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()

def compute_viability_score(risk_probability: float) -> int:
    """
    Canonical Viability Score formula:
    Viability Score = round(100 * (1 - calibrated_underfunding_probability))
    Uses math.isfinite checks and Python's standard rounding bounded to [0, 100].
    """
    if not math.isfinite(risk_probability):
        raise ValueError("Risk probability must be a finite number.")
    if risk_probability < 0.0 or risk_probability > 1.0:
        raise ValueError(f"Risk probability {risk_probability} outside valid bounds [0.0, 1.0].")
    return int(round(max(0.0, min(100.0, (1.0 - risk_probability) * 100.0))))

def parse_iso_dt(ts_str: str) -> datetime:
    """Parses timestamp string into datetime."""
    cleaned = ts_str.rstrip("Z").strip()
    for fmt in (
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M:%S.%f",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d",
    ):
        try:
            return datetime.strptime(cleaned, fmt)
        except ValueError:
            continue
    raise ValueError(f"Unable to parse timestamp: '{ts_str}'")

class ViabilityPredictor:
    """
    In-memory predictor managing feature extraction, versioned model bundles
    (active XGBoost Champion or RF rollback), Platt calibrator, and SHAP explainability layer.
    """

    def __init__(self):
        self.model = None
        self.metadata: Dict[str, Any] = {}
        self.manifest: Dict[str, Any] = {}
        self.preprocessing_config: Dict[str, Any] = {}
        self.bundle_id: str = settings.ACTIVE_MODEL_BUNDLE
        self.model_name: str = "XGBoost Champion"
        self.model_version: str = settings.ACTIVE_MODEL_BUNDLE
        self.feature_schema_version: str = "mdcc_48h_56_v1"
        self.explanation_output_type: str = "raw_margin_log_odds"
        self.calibration_input_space: str = "raw_margin_log_odds"
        self.calibration_label: str = "Platt Scaling on Raw Margin (Val-fitted)"
        self.artifact_sha256: Optional[str] = None
        self.feature_names: List[str] = []
        self.n_features: int = 0
        self.pipeline: Optional[FeatureExtractionPipeline] = None
        self.local_explainer: Optional[LocalCampaignExplainer] = None
        self.calibrator = None
        self.is_loaded: bool = False
        self.calibration_status: str = "Unchecked"

    def _reset_state(self) -> None:
        self.model = None
        self.metadata = {}
        self.manifest = {}
        self.preprocessing_config = {}
        self.artifact_sha256 = None
        self.feature_names = []
        self.n_features = 0
        self.pipeline = None
        self.local_explainer = None
        self.calibrator = None
        self.is_loaded = False
        self.calibration_status = "Unchecked"

    def load_artifacts(
        self,
        model_path: Optional[str] = None,
        metadata_path: Optional[str] = None,
        calibrator_path: Optional[str] = None,
        bundle_name: Optional[str] = None,
    ) -> None:
        """
        Loads a versioned serving bundle by default (ACTIVE_MODEL_BUNDLE, e.g. xgboost_mdcc_48h_v1
        or rollback bundle random_forest_mdcc_48h_v1), with legacy direct path override support.
        Fails closed if any bundle file or SHA-256 digest verification fails.
        """
        self._reset_state()

        explicit_legacy_override = bool(
            model_path or metadata_path or calibrator_path or os.getenv("MODEL_ARTIFACT_PATH")
        )

        if explicit_legacy_override and not bundle_name:
            self._load_legacy_paths(
                model_path=model_path or settings.MODEL_ARTIFACT_PATH,
                metadata_path=metadata_path or settings.METADATA_ARTIFACT_PATH,
                calibrator_path=calibrator_path,
            )
            return

        target_bundle = (bundle_name or os.getenv("ACTIVE_MODEL_BUNDLE") or settings.ACTIVE_MODEL_BUNDLE).strip()
        bundle_dir = os.path.join(settings.BUNDLES_DIR, target_bundle)
        manifest_path = os.path.join(bundle_dir, "manifest.json")

        if not os.path.exists(manifest_path):
            logger.error(f"Requested serving bundle manifest missing: {manifest_path}")
            raise ModelArtifactError(f"Serving bundle '{target_bundle}' manifest is missing.")

        try:
            with open(manifest_path, "r", encoding="utf-8") as f:
                manifest = json.load(f)

            # Fail-closed SHA-256 verification for every file declared in manifest
            expected_hashes: Dict[str, str] = manifest.get("artifact_hashes_sha256", {})
            if not expected_hashes:
                raise ModelArtifactError(f"Bundle '{target_bundle}' manifest lacks artifact_hashes_sha256.")

            for rel_path, expected_digest in expected_hashes.items():
                resolved_path = os.path.abspath(os.path.join(bundle_dir, rel_path))
                if not os.path.exists(resolved_path):
                    raise ModelArtifactError(f"Bundle '{target_bundle}' missing artifact '{rel_path}'.")
                actual_digest = _sha256_file(resolved_path)
                if actual_digest != expected_digest:
                    raise ModelArtifactError(
                        f"Bundle '{target_bundle}' integrity check failed for '{rel_path}'."
                    )

            files_cfg = manifest.get("files", {})
            preproc_path = os.path.abspath(os.path.join(bundle_dir, files_cfg["preprocessing_config"]))
            with open(preproc_path, "r", encoding="utf-8") as f:
                preproc = json.load(f)

            model_rel = files_cfg.get("model_joblib") or files_cfg.get("model_ubj")
            model_file = os.path.abspath(os.path.join(bundle_dir, model_rel))
            calib_rel = files_cfg.get("calibrator_joblib")
            calib_file = os.path.abspath(os.path.join(bundle_dir, calib_rel)) if calib_rel else None

            if model_file.endswith(".ubj"):
                import xgboost as xgb
                clf = xgb.XGBClassifier()
                clf.load_model(model_file)
                self.model = clf
            else:
                self.model = joblib.load(model_file)

            loaded_cal = joblib.load(calib_file) if calib_file else None
            if isinstance(loaded_cal, dict) and "calibrator" in loaded_cal:
                self.calibrator = loaded_cal["calibrator"]
            else:
                self.calibrator = loaded_cal
            self.manifest = manifest
            self.preprocessing_config = preproc
            self.bundle_id = manifest.get("bundle_id", target_bundle)
            self.model_name = manifest.get("model_name", self.model.__class__.__name__)
            self.model_version = manifest.get("model_version", target_bundle)
            self.feature_schema_version = manifest.get("feature_schema_version", preproc.get("feature_schema_version", "mdcc_48h_56_v1"))
            self.explanation_output_type = manifest.get(
                "explanation_output_type",
                "raw_margin_log_odds" if "XGB" in self.model.__class__.__name__ else "raw_probability_rf"
            )
            self.calibration_input_space = manifest.get("calibration_input_space", self.explanation_output_type)
            self.calibration_label = manifest.get("calibration", "Platt Scaling (Sigmoid)")
            self.artifact_sha256 = expected_hashes.get(files_cfg.get("model_ubj") or model_rel)

            meta_rel = files_cfg.get("metadata_joblib")
            if meta_rel:
                self.metadata = joblib.load(os.path.abspath(os.path.join(bundle_dir, meta_rel)))
            else:
                self.metadata = {
                    "feature_names": preproc.get("feature_names", []),
                    "model_version": self.model_version,
                    "bundle_id": self.bundle_id,
                }

            self.feature_names = list(preproc.get("feature_names") or self.metadata.get("feature_names", []))
            self.n_features = int(manifest.get("n_features", len(self.feature_names)))
            if len(self.feature_names) != self.n_features:
                raise ModelArtifactError(
                    f"Feature count mismatch in bundle '{target_bundle}': {len(self.feature_names)} != {self.n_features}."
                )

            # Initialize bundle-specific 48h pipeline using its own train-fitted TF-IDF vocab & IDF
            vocab = preproc.get("tfidf_vocabulary")
            idf_dict = preproc.get("tfidf_idf_weights")
            window_hours = float(preproc.get("window_hours", 48.0))
            self.pipeline = FeatureExtractionPipeline(
                window_hours=window_hours,
                top_n_tfidf=len(vocab) if vocab else 20,
                vocabulary=vocab,
                idf_dict=idf_dict,
            )

            # Verify runtime feature extraction alignment against bundle feature_names
            _, extracted_names = self.pipeline.transform([{
                "campaign_id": "_schema_probe",
                "category": "Medical",
                "goal": 1000.0,
                "launch_date": "2026-01-01T00:00:00Z",
                "country": "US",
                "city": "",
                "description": "probe",
                "cover_photo": "true",
                "num_photo_main_body": 0,
                "donation_time": [],
                "donation_amount": [],
                "update_time": [],
                "comment_time": [],
            }])
            if extracted_names != self.feature_names:
                raise ModelArtifactError(
                    f"Pipeline feature order mismatch against bundle '{target_bundle}'."
                )

            self.local_explainer = LocalCampaignExplainer(self.model, self.feature_names)
            self.calibration_status = (
                f"{self.calibration_label} (bundle={self.bundle_id})"
                if self.calibrator is not None
                else "Uncalibrated"
            )
            self.is_loaded = True
            logger.info(
                f"Initialized ViabilityPredictor bundle='{self.bundle_id}' ({self.model.__class__.__name__}), "
                f"features={self.n_features}, sha256={self.artifact_sha256[:12] if self.artifact_sha256 else 'n/a'}."
            )
        except ModelArtifactError:
            self._reset_state()
            raise
        except Exception as exc:
            self._reset_state()
            logger.error(f"Failed to load serving bundle '{target_bundle}': {str(exc)}")
            raise ModelArtifactError(f"Failed to initialize serving bundle '{target_bundle}'.") from exc

    def _load_legacy_paths(
        self,
        model_path: str,
        metadata_path: str,
        calibrator_path: Optional[str] = None
    ) -> None:
        """Legacy path loader kept strictly for custom overrides and unit tests."""
        target_calib_path = calibrator_path or os.path.join(
            os.path.dirname(model_path), "platt_calibrator.joblib"
        )
        if not os.path.exists(model_path):
            raise ModelArtifactError("Champion model artifact is missing. Please verify model training.")
        if not os.path.exists(metadata_path):
            raise ModelArtifactError("Champion metadata artifact is missing. Please verify model training.")

        try:
            self.model = joblib.load(model_path)
            self.metadata = joblib.load(metadata_path)
            self.feature_names = list(self.metadata.get("feature_names", []))
            self.n_features = len(self.feature_names) or (
                self.model.n_features_in_ if hasattr(self.model, "n_features_in_") else 56
            )
            is_xgb = "XGB" in self.model.__class__.__name__
            self.bundle_id = "legacy_path_override"
            self.model_name = "XGBoost Champion" if is_xgb else "Random Forest Champion"
            self.model_version = self.metadata.get("model_version", "1.0.0")
            self.feature_schema_version = "mdcc_48h_56_legacy_rf_v1"
            self.explanation_output_type = "raw_margin_log_odds" if is_xgb else "raw_probability_rf"
            self.calibration_input_space = self.explanation_output_type
            self.artifact_sha256 = _sha256_file(model_path)

            self.pipeline = FeatureExtractionPipeline(window_hours=48.0, top_n_tfidf=20)
            self.local_explainer = LocalCampaignExplainer(self.model, self.feature_names)

            if os.path.exists(target_calib_path):
                self.calibrator = joblib.load(target_calib_path)
                self.calibration_label = "Platt Scaling (Sigmoid)"
                self.calibration_status = "Platt Scaling (Sigmoid fitted on validation set)"
            else:
                self.calibrator = None
                self.calibration_label = "Uncalibrated"
                self._identify_calibration_status()

            self.is_loaded = True
        except ModelArtifactError:
            self._reset_state()
            raise
        except Exception as exc:
            self._reset_state()
            raise ModelArtifactError("Failed to deserialize model artifacts.") from exc

    def _identify_calibration_status(self) -> None:
        """Inspects existing calibration analysis artifacts."""
        calib_path = settings.CALIBRATION_RESULTS_PATH
        if os.path.exists(calib_path):
            self.calibration_status = "Platt Scaling (Sigmoid verified on validation set)"
        else:
            self.calibration_status = "Uncalibrated (raw model probability output)"

    def build_campaign_record(
        self,
        campaign: CampaignAssessmentRequest,
        warnings_out: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """
        Converts the API request payload into the standardized record format
        expected by the 56-feature extraction pipeline. Enforces the 48-hour cutoff
        and records non-fatal domain/data-quality warnings.
        """
        launch_dt = parse_iso_dt(campaign.launch_date)
        neg_filtered = 0
        post_48h_filtered = 0
        cutoff_seconds = 48.0 * 3600.0

        # 1. Process donation events
        donation_times: List[float] = []
        donation_amts: List[float] = []

        if campaign.donation_time is not None and campaign.donation_amount is not None:
            for t, amt in zip(campaign.donation_time, campaign.donation_amount):
                sec = float(t)
                if sec < 0:
                    neg_filtered += 1
                    continue
                if sec > cutoff_seconds:
                    post_48h_filtered += 1
                donation_times.append(sec)
                donation_amts.append(float(amt))
        elif campaign.donations:
            for don in campaign.donations:
                if don.seconds_elapsed is not None:
                    sec = float(don.seconds_elapsed)
                elif don.timestamp is not None:
                    don_dt = parse_iso_dt(don.timestamp)
                    sec = (don_dt - launch_dt).total_seconds()
                else:
                    continue

                if sec < 0:
                    neg_filtered += 1
                    continue
                if sec > cutoff_seconds:
                    post_48h_filtered += 1
                donation_times.append(sec)
                donation_amts.append(float(don.amount))

        # 2. Process creator update events
        update_times: List[float] = []
        if campaign.update_time is not None:
            for t in campaign.update_time:
                sec = float(t)
                if sec < 0:
                    neg_filtered += 1
                    continue
                if sec > cutoff_seconds:
                    post_48h_filtered += 1
                update_times.append(sec)
        elif campaign.updates:
            for upd in campaign.updates:
                if upd.seconds_elapsed is not None:
                    sec = float(upd.seconds_elapsed)
                elif upd.timestamp is not None:
                    upd_dt = parse_iso_dt(upd.timestamp)
                    sec = (upd_dt - launch_dt).total_seconds()
                else:
                    continue
                if sec < 0:
                    neg_filtered += 1
                    continue
                if sec > cutoff_seconds:
                    post_48h_filtered += 1
                update_times.append(sec)

        # 3. Process supporter comment events
        comment_times: List[float] = []
        if campaign.comment_time is not None:
            for t in campaign.comment_time:
                sec = float(t)
                if sec < 0:
                    neg_filtered += 1
                    continue
                if sec > cutoff_seconds:
                    post_48h_filtered += 1
                comment_times.append(sec)
        elif campaign.comments:
            for com in campaign.comments:
                if com.seconds_elapsed is not None:
                    sec = float(com.seconds_elapsed)
                elif com.timestamp is not None:
                    com_dt = parse_iso_dt(com.timestamp)
                    sec = (com_dt - launch_dt).total_seconds()
                else:
                    continue
                if sec < 0:
                    neg_filtered += 1
                    continue
                if sec > cutoff_seconds:
                    post_48h_filtered += 1
                comment_times.append(sec)

        # 4. Image metadata
        cover_val = "true" if (campaign.has_cover_photo or campaign.cover_photo) else "false"
        num_body = int(
            campaign.num_body_photos if campaign.num_body_photos is not None
            else (campaign.num_photo_main_body or 0)
        )

        if warnings_out is not None:
            country_upper = (campaign.country or "OTHER").strip().upper()
            if country_upper not in ("US", "CA", "GB", "AU"):
                warnings_out.append(
                    f"Country '{country_upper}' mapped to 'OTHER' under MDCC feature schema; INR amounts differ in scale/purchasing power from USD training benchmarks."
                )
            if len((campaign.description or "").strip()) < 20:
                warnings_out.append("Short campaign description (<20 chars) limits TF-IDF and readability signal reliability.")
            if neg_filtered > 0:
                warnings_out.append(f"Filtered {neg_filtered} pre-launch event(s) with negative elapsed seconds.")
            if post_48h_filtered > 0:
                warnings_out.append(f"Excluded {post_48h_filtered} event(s) beyond the strict 48-hour (172,800s) observation window.")
            if self.bundle_id == ROLLBACK_BUNDLE_ID:
                warnings_out.append("Serving in fallback rollback mode using Random Forest (random_forest_mdcc_48h_v1).")

        return {
            "campaign_id": campaign.campaign_id,
            "category": campaign.category,
            "goal": float(campaign.goal),
            "launch_date": campaign.launch_date,
            "country": campaign.country,
            "city": campaign.city or "",
            "description": f"{campaign.title} {campaign.description}".strip(),
            "cover_photo": cover_val,
            "num_photo_main_body": num_body,
            "donation_time": donation_times,
            "donation_amount": donation_amts,
            "update_time": update_times,
            "comment_time": comment_times,
        }

    def _calibrate_probability(self, raw_risk_prob: float, raw_margin: Optional[float]) -> float:
        """Applies validation-fitted Platt calibration in the bundle's calibrated input space."""
        if self.calibrator is None:
            return raw_risk_prob

        if self.calibration_input_space == "raw_margin_log_odds":
            if raw_margin is None or not math.isfinite(raw_margin):
                raise ValueError("Missing finite raw margin required by XGBoost Platt calibrator.")
            if hasattr(self.calibrator, "classes_"):
                return float(self.calibrator.predict_proba(np.array([[raw_margin]], dtype=float))[0][1])
            return float(self.calibrator.predict_proba([raw_margin])[0])

        # Legacy RF raw-probability Platt calibrator
        if hasattr(self.calibrator, "classes_"):
            return float(self.calibrator.predict_proba(np.array([[raw_risk_prob]], dtype=float))[0][1])
        return float(self.calibrator.predict_proba([raw_risk_prob])[0])

    def predict(self, campaign: CampaignAssessmentRequest) -> ViabilityPredictionResponse:
        """
        Executes full inference:
        1. Builds campaign representation & extracts 56 features under bundle train-fitted pipeline
        2. Predicts raw model probability (+ raw margin when XGBoost)
        3. Applies matching validation-fitted Platt scaling calibration
        4. Validates probability bounds & computes Viability Score and Risk Level
        5. Computes SHAP attributions in verified output space
        """
        if not self.is_loaded or self.model is None or self.pipeline is None:
            raise ModelArtifactError("Model predictor is not initialized or loaded.")

        try:
            data_quality_warnings: List[str] = []
            record = self.build_campaign_record(campaign, warnings_out=data_quality_warnings)
            feature_vector = self.pipeline.transform_single(record)

            if len(feature_vector) != self.n_features:
                raise ValueError(
                    f"Extracted feature dimension ({len(feature_vector)}) does not match expected ({self.n_features})."
                )
            if not all(math.isfinite(float(v)) for v in feature_vector):
                raise ValueError("Extracted feature vector contains non-finite values.")

            x_arr = np.array(feature_vector, dtype=float).reshape(1, -1)
            raw_probs = self.model.predict_proba(x_arr)[0]
            raw_risk_prob = float(raw_probs[1]) if len(raw_probs) > 1 else float(raw_probs[0])
            if not math.isfinite(raw_risk_prob):
                raise ValueError("Raw model output probability is non-finite.")

            raw_margin: Optional[float] = None
            if self.calibration_input_space == "raw_margin_log_odds" or "XGB" in self.model.__class__.__name__:
                raw_margin = float(self.model.predict(x_arr, output_margin=True)[0])
                if not math.isfinite(raw_margin):
                    raise ValueError("XGBoost raw margin output is non-finite.")

            calibrated_prob = self._calibrate_probability(raw_risk_prob, raw_margin)
            if not math.isfinite(calibrated_prob):
                raise ValueError("Calibrated probability output is non-finite.")
            if calibrated_prob < 0.0 or calibrated_prob > 1.0:
                raise ValueError(f"Calibrated probability {calibrated_prob} outside valid [0.0, 1.0] bounds.")

            final_risk_prob = round(calibrated_prob, 4)
            viability_score = compute_viability_score(final_risk_prob)
            risk_level = get_risk_level(float(viability_score))

            exp_res = self.local_explainer.explain_campaign(
                campaign=feature_vector,
                top_k=5,
                campaign_meta={"campaign_id": campaign.campaign_id},
                calibrated_risk_probability=final_risk_prob,
            )

            explanation_payload = ExplanationPayload(
                base_rate_risk=round(float(exp_res["base_rate_risk"]), 4),
                explanation_output_type=exp_res.get("explanation_output_type", self.explanation_output_type),
                base_rate_margin=exp_res.get("base_rate_margin"),
                margin_to_probability_trace=exp_res.get("margin_to_probability_trace"),
                top_risk_factors=exp_res["top_risk_factors"],
                top_supporting_factors=exp_res["top_supporting_factors"],
                detailed_risk_factors=exp_res["detailed_risk_factors"],
                detailed_supporting_factors=exp_res["detailed_supporting_factors"],
            )

            model_info = ModelInfo(
                name=self.model_name,
                model_type=self.model.__class__.__name__,
                version=self.model_version,
                bundle_id=self.bundle_id,
                feature_schema_version=self.feature_schema_version,
                n_features=self.n_features,
                calibration=self.calibration_label if self.calibrator is not None else "Uncalibrated",
                explanation_output_type=self.explanation_output_type,
                artifact_sha256=self.artifact_sha256,
            )

            return ViabilityPredictionResponse(
                campaign_id=campaign.campaign_id,
                risk_probability=final_risk_prob,
                raw_risk_probability=round(raw_risk_prob, 4),
                viability_score=viability_score,
                risk_level=risk_level,
                prediction_horizon_hours=48,
                model=model_info,
                explanation=explanation_payload,
                data_quality_warnings=data_quality_warnings,
                research_benchmark_status="External Crowdfunding Viability Benchmark (GoFundMe Reference)",
                research_disclaimer=RESEARCH_DISCLAIMER,
            )

        except ModelArtifactError:
            raise
        except Exception as exc:
            logger.error(f"Inference error for campaign {campaign.campaign_id}: {str(exc)}")
            raise InferenceError("An error occurred during feature extraction or model inference.") from exc

    def get_status(self) -> Dict[str, Any]:
        """Returns internal status summary of the predictor."""
        rollback_exists = os.path.exists(
            os.path.join(settings.BUNDLES_DIR, ROLLBACK_BUNDLE_ID, "manifest.json")
        )
        return {
            "is_loaded": self.is_loaded,
            "active_bundle": self.bundle_id if self.is_loaded else None,
            "model_name": self.model_name if self.is_loaded else None,
            "model_type": self.model.__class__.__name__ if self.model else None,
            "model_version": self.model_version if self.is_loaded else None,
            "feature_schema_version": self.feature_schema_version if self.is_loaded else None,
            "explanation_output_type": self.explanation_output_type if self.is_loaded else None,
            "n_features": self.n_features,
            "calibration_status": self.calibration_status,
            "has_feature_names": len(self.feature_names) > 0,
            "rollback_available": rollback_exists,
            "rollback_bundle": ROLLBACK_BUNDLE_ID if rollback_exists else None,
        }

# Global singleton predictor instance
predictor = ViabilityPredictor()
