"""
Local Explanation & Campaign Viability Score Module
Provides granular, instance-level explanations for individual crowdfunding campaigns
based on exact SHAP values from either XGBoost (raw margin / log-odds space)
or Random Forest (raw probability space).

Calculates:
  Viability Score = round(max(0, min(100, (1 - calibrated_underfunding_probability) * 100)))
  Risk Level (application-defined policy tiers):
    0-39   HIGH RISK
    40-69  MEDIUM RISK
    70-100 LOW RISK
"""

import os
from typing import Any, Dict, List, Optional, Union

import joblib
import numpy as np

from .feature_mappings import FEATURE_GROUPS, format_feature_value, get_feature_info
from .tree_explainer import SHAPTreeExplainer

RESEARCH_DISCLAIMER = (
    "Research Notice: This model estimates campaign funding viability risk and early momentum. "
    "The model provides decision support for campaign funding viability and does not determine "
    "whether a campaign is fraudulent or legitimate. A high-risk score indicates funding completion difficulty, "
    "NOT malicious intent."
)


def get_risk_level(viability_score: float) -> str:
    """
    Application-defined classification based on integer Viability Score (0-100):
      0-39:   HIGH RISK
      40-69:  MEDIUM RISK
      70-100: LOW RISK
    """
    if viability_score <= 39.0:
        return "HIGH RISK"
    elif viability_score <= 69.0:
        return "MEDIUM RISK"
    else:
        return "LOW RISK"


class LocalCampaignExplainer:
    """Instance-level explanation engine powered by SHAP TreeExplainer."""

    def __init__(self, model: Any, feature_names: List[str]):
        self.model = model
        self.feature_names = feature_names
        self.tree_explainer = SHAPTreeExplainer(model, feature_names)
        self.explanation_output_type = self.tree_explainer.explanation_output_type

    def explain_campaign(
        self,
        campaign: Union[List[float], np.ndarray, Dict[str, Any]],
        top_k: int = 5,
        campaign_meta: Optional[Dict[str, Any]] = None,
        calibrated_risk_probability: Optional[float] = None,
    ) -> Dict[str, Any]:
        """
        Generates transparent local explanation for a single campaign.
        Distinguishes raw margin (log-odds) SHAP attributions (XGBoost) from probability-space attributions (RF).
        """
        if isinstance(campaign, dict):
            vector = [float(campaign.get(fname, 0.0)) for fname in self.feature_names]
            meta = campaign_meta or {k: v for k, v in campaign.items() if k not in self.feature_names}
        else:
            vector = [float(v) for v in campaign]
            meta = campaign_meta or {}

        shap_res = self.tree_explainer.explain_instance(vector)
        shap_values = shap_res["shap_values"]
        base_value = shap_res["base_value"]
        raw_prob = shap_res["predicted_prob"]
        raw_margin = shap_res.get("raw_model_output", raw_prob)
        output_type = shap_res.get("explanation_output_type", self.explanation_output_type)
        is_log_odds = output_type == "raw_margin_log_odds"

        effective_prob = (
            float(np.clip(calibrated_risk_probability, 0.0, 1.0))
            if calibrated_risk_probability is not None
            else raw_prob
        )
        risk_probability = round(effective_prob, 4)
        viability_score_int = int(round(max(0.0, min(100.0, (1.0 - risk_probability) * 100.0))))
        viability_score_exact = round(max(0.0, min(100.0, (1.0 - risk_probability) * 100.0)), 1)
        risk_level = get_risk_level(float(viability_score_int))

        total_abs_shap = sum(abs(v) for v in shap_values) or 1e-12
        risk_increasing = []
        risk_reducing = []
        group_attributions = {g: 0.0 for g in FEATURE_GROUPS}

        for fname, s_val, f_val in zip(self.feature_names, shap_values, vector):
            info = get_feature_info(fname)
            grp = info.get("group", "Metadata")
            if grp in group_attributions:
                group_attributions[grp] += s_val

            val_str = format_feature_value(fname, f_val, info)
            abs_share_pct = round((abs(s_val) / total_abs_shap) * 100.0, 1)
            impact_pct = round(s_val * 100.0, 2)

            factor_item = {
                "feature_name": fname,
                "title": info["title"],
                "short_title": info.get("short_title", fname),
                "group": grp,
                "feature_value": f_val,
                "formatted_value": val_str,
                "shap_value": round(s_val, 6),
                "explanation_output_type": output_type,
                "attribution_unit": "log-odds margin" if is_log_odds else "probability",
                "relative_attribution_share_pct": abs_share_pct,
                "impact_percentage": impact_pct,
            }

            if s_val > 1e-5:
                if is_log_odds:
                    factor_item["explanation"] = (
                        f"{info['high_risk_desc']} ({info.get('short_title', fname)}: {val_str}, "
                        f"+{s_val:.3f} log-odds / {abs_share_pct:.1f}% share)"
                    )
                else:
                    factor_item["explanation"] = (
                        f"{info['high_risk_desc']} ({info.get('short_title', fname)}: {val_str}, "
                        f"+{impact_pct:.1f}% risk)"
                    )
                risk_increasing.append(factor_item)
            elif s_val < -1e-5:
                if is_log_odds:
                    factor_item["explanation"] = (
                        f"{info['low_risk_desc']} ({info.get('short_title', fname)}: {val_str}, "
                        f"{s_val:.3f} log-odds / {abs_share_pct:.1f}% share)"
                    )
                else:
                    factor_item["explanation"] = (
                        f"{info['low_risk_desc']} ({info.get('short_title', fname)}: {val_str}, "
                        f"{impact_pct:.1f}% risk)"
                    )
                risk_reducing.append(factor_item)

        risk_increasing.sort(key=lambda x: x["shap_value"], reverse=True)
        risk_reducing.sort(key=lambda x: x["shap_value"])

        # Map training baseline margin through sigmoid for base_rate_risk reporting in [0, 1]
        if is_log_odds:
            base_rate_prob = round(float(1.0 / (1.0 + np.exp(-np.clip(base_value, -40.0, 40.0)))), 4)
        else:
            base_rate_prob = round(float(np.clip(base_value, 0.0, 1.0)), 4)

        return {
            "campaign_id": meta.get("campaign_id", meta.get("id", "CAMPAIGN_SAMPLE")),
            "risk_probability": risk_probability,
            "raw_risk_probability": round(raw_prob, 4),
            "viability_score": viability_score_int,
            "viability_score_exact": viability_score_exact,
            "risk_level": risk_level,
            "base_rate_risk": base_rate_prob,
            "explanation_output_type": output_type,
            "margin_to_probability_trace": {
                "base_value": base_value,
                "shap_sum": shap_res["sum_shap"],
                "raw_model_output": raw_margin,
                "efficiency_gap": shap_res["efficiency_gap"],
                "raw_probability": round(raw_prob, 6),
                "calibrated_probability": risk_probability,
            },
            "top_risk_factors": [r["explanation"] for r in risk_increasing[:top_k]],
            "top_supporting_factors": [s["explanation"] for s in risk_reducing[:top_k]],
            "detailed_risk_factors": risk_increasing[:top_k],
            "detailed_supporting_factors": risk_reducing[:top_k],
            "feature_group_attributions": {g: round(val, 4) for g, val in group_attributions.items()},
            "research_disclaimer": RESEARCH_DISCLAIMER,
        }


_DEFAULT_LOCAL_EXPLAINER: Optional[LocalCampaignExplainer] = None


def get_default_explainer() -> LocalCampaignExplainer:
    """Lazily loads or initializes the default explainer (XGBoost bundle if present, else RF fallback)."""
    global _DEFAULT_LOCAL_EXPLAINER
    if _DEFAULT_LOCAL_EXPLAINER is None:
        art_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "../models/artifacts"))
        xgb_bundle = os.path.join(art_dir, "bundles", "xgboost_mdcc_48h_v1")
        xgb_meta = os.path.join(xgb_bundle, "preprocessing_config.json")
        xgb_joblib = os.path.join(xgb_bundle, "model.joblib")
        if os.path.exists(xgb_joblib) and os.path.exists(xgb_meta):
            import json

            model = joblib.load(xgb_joblib)
            with open(xgb_meta, "r", encoding="utf-8") as f:
                feature_names = json.load(f).get("feature_names", [])
            _DEFAULT_LOCAL_EXPLAINER = LocalCampaignExplainer(model, feature_names)
        else:
            model_path = os.path.join(art_dir, "random_forest_champion.joblib")
            meta_path = os.path.join(art_dir, "champion_metadata.joblib")
            if os.path.exists(model_path) and os.path.exists(meta_path):
                model = joblib.load(model_path)
                meta = joblib.load(meta_path)
                _DEFAULT_LOCAL_EXPLAINER = LocalCampaignExplainer(model, meta.get("feature_names", []))
            else:
                raise FileNotFoundError("Champion model artifact not yet trained. Run training pipeline first.")
    return _DEFAULT_LOCAL_EXPLAINER


def explain_campaign(campaign: Union[List[float], np.ndarray, Dict[str, Any]], top_k: int = 5) -> Dict[str, Any]:
    explainer = get_default_explainer()
    return explainer.explain_campaign(campaign, top_k=top_k)
