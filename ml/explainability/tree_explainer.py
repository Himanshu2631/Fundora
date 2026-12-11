"""
SHAP TreeExplainer Module (Random Forest & XGBoost Compatible)
Computes exact Shapley Additive Explanations (Tree SHAP) using shap.TreeExplainer.
Explicitly tracks output explanation space:
- XGBClassifier (binary:logistic): 'raw_margin_log_odds' (f(x) = raw model margin / log-odds)
- RandomForestClassifier: 'raw_probability_rf' (f(x) = uncalibrated class-1 probability)
"""

import csv
import json
import os
from typing import Any, Dict, List, Optional, Tuple, Union

import numpy as np
import shap

from .feature_mappings import FEATURE_GROUPS, get_feature_info


def _is_xgboost_model(model: Any) -> bool:
    cls_name = model.__class__.__name__.lower()
    mod_name = getattr(model.__class__, "__module__", "").lower()
    return "xgb" in cls_name or "xgboost" in mod_name


class SHAPTreeExplainer:
    """
    Wraps shap.TreeExplainer for both Random Forest and XGBoost binary classifiers,
    tracking output explanation space and verifying Shapley additivity.
    """

    def __init__(self, model: Any, feature_names: List[str]):
        self.model = model
        self.feature_names = feature_names
        self.n_features = len(feature_names)
        self.is_xgboost = _is_xgboost_model(model)
        self.explanation_output_type = (
            "raw_margin_log_odds" if self.is_xgboost else "raw_probability_rf"
        )
        self.explainer = shap.TreeExplainer(model)
        self._extract_base_value()

    def _extract_base_value(self):
        """Extracts expected base value E[f(x)] for positive class (y=1)."""
        ev = self.explainer.expected_value
        if isinstance(ev, (list, np.ndarray)):
            self.base_value = float(ev[1]) if len(ev) > 1 else float(ev[0])
        else:
            self.base_value = float(ev)

    def _raw_model_output(self, x_arr: np.ndarray) -> np.ndarray:
        if self.is_xgboost and hasattr(self.model, "predict"):
            try:
                return np.asarray(self.model.predict(x_arr, output_margin=True), dtype=np.float64)
            except TypeError:
                pass
        if hasattr(self.model, "predict_proba"):
            probs = np.asarray(self.model.predict_proba(x_arr), dtype=np.float64)
            return probs[:, 1] if probs.ndim == 2 and probs.shape[1] > 1 else probs.ravel()
        return np.zeros(x_arr.shape[0], dtype=np.float64)

    def explain_instance(self, feature_vector: Union[List[float], np.ndarray]) -> Dict[str, Any]:
        """
        Computes exact Tree SHAP attributions for a single campaign feature vector.
        Target: y = 1 (Campaign Viability Risk / Underfunded).
        """
        x_arr = np.asarray(feature_vector, dtype=np.float64).reshape(1, -1)
        sv = self.explainer(x_arr)

        if len(sv.shape) == 3 and sv.shape[2] == 2:
            shap_vals = sv.values[0, :, 1]
            base_val = float(sv.base_values[0, 1]) if hasattr(sv, "base_values") else self.base_value
        elif len(sv.shape) == 2:
            shap_vals = sv.values[0, :]
            base_val = float(sv.base_values[0]) if hasattr(sv, "base_values") else self.base_value
        else:
            shap_vals = sv.values[0]
            base_val = self.base_value

        raw_output = float(self._raw_model_output(x_arr)[0])
        if hasattr(self.model, "predict_proba"):
            probs = self.model.predict_proba(x_arr)[0]
            risk_prob = float(probs[1]) if len(probs) > 1 else float(probs[0])
        else:
            risk_prob = float(1.0 / (1.0 + np.exp(-np.clip(raw_output, -40.0, 40.0))))

        sum_shap = float(np.sum(shap_vals))
        reconstructed_output = base_val + sum_shap
        efficiency_gap = abs(raw_output - reconstructed_output)

        return {
            "shap_values": [float(v) for v in shap_vals],
            "base_value": round(base_val, 6),
            "raw_model_output": round(raw_output, 6),
            "reconstructed_output": round(reconstructed_output, 6),
            "predicted_prob": round(risk_prob, 6),
            "sum_shap": round(sum_shap, 6),
            "efficiency_gap": round(efficiency_gap, 8),
            "explanation_output_type": self.explanation_output_type,
            "feature_names": self.feature_names,
        }

    def explain_dataset(self, X: Union[List[List[float]], np.ndarray]) -> Tuple[np.ndarray, float]:
        """
        Computes SHAP values matrix for a dataset.
        Returns (shap_matrix for class 1 with shape (N, n_features), base_value).
        """
        x_arr = np.asarray(X, dtype=np.float64)
        sv = self.explainer(x_arr)

        if len(sv.shape) == 3 and sv.shape[2] == 2:
            shap_matrix = sv.values[:, :, 1]
            base_val = float(np.mean(sv.base_values[:, 1])) if hasattr(sv, "base_values") else self.base_value
        elif len(sv.shape) == 2:
            shap_matrix = sv.values
            base_val = float(np.mean(sv.base_values)) if hasattr(sv, "base_values") else self.base_value
        else:
            shap_matrix = sv.values
            base_val = self.base_value

        return np.asarray(shap_matrix, dtype=np.float64), base_val

    def compute_global_importance(
        self,
        X: Union[List[List[float]], np.ndarray],
        shap_matrix: Optional[np.ndarray] = None,
    ) -> Dict[str, Any]:
        """
        Computes comprehensive global SHAP analysis:
        - Mean absolute SHAP per feature: (1/N) * sum(|phi_i|)
        - Correlation of feature value with SHAP attribution
        - Aggregate feature-group importance & percentages
        """
        x_arr = np.asarray(X, dtype=np.float64)
        if shap_matrix is None:
            shap_matrix, _ = self.explain_dataset(x_arr)

        n_samples, n_feats = shap_matrix.shape
        mean_abs_shap = np.mean(np.abs(shap_matrix), axis=0)
        mean_signed_shap = np.mean(shap_matrix, axis=0)
        total_importance = float(np.sum(mean_abs_shap)) or 1e-12

        rankings = []
        for j in range(n_feats):
            fname = self.feature_names[j] if j < len(self.feature_names) else f"feature_{j}"
            info = get_feature_info(fname)
            rel_pct = (float(mean_abs_shap[j]) / total_importance) * 100.0

            feat_col = x_arr[:, j]
            shap_col = shap_matrix[:, j]
            std_feat = np.std(feat_col)
            std_shap = np.std(shap_col)
            if std_feat > 1e-12 and std_shap > 1e-12:
                corr = float(np.corrcoef(feat_col, shap_col)[0, 1])
            else:
                corr = 0.0

            if corr > 0.05:
                direction = "Higher values INCREASE risk"
            elif corr < -0.05:
                direction = "Higher values DECREASE risk"
            else:
                direction = "Non-linear / Context-dependent"

            pos_pct = float(np.mean(shap_col > 1e-5) * 100.0)
            neg_pct = float(np.mean(shap_col < -1e-5) * 100.0)

            rankings.append(
                {
                    "rank": 0,
                    "feature_index": j,
                    "feature_name": fname,
                    "title": info["title"],
                    "short_title": info.get("short_title", fname),
                    "group": info["group"],
                    "mean_abs_shap": round(float(mean_abs_shap[j]), 6),
                    "relative_importance_pct": round(rel_pct, 4),
                    "mean_signed_shap": round(float(mean_signed_shap[j]), 6),
                    "feature_correlation_with_risk": round(corr, 4),
                    "direction": direction,
                    "risk_increasing_pct": round(pos_pct, 2),
                    "risk_reducing_pct": round(neg_pct, 2),
                }
            )

        rankings.sort(key=lambda item: item["mean_abs_shap"], reverse=True)
        for rank_idx, item in enumerate(rankings, 1):
            item["rank"] = rank_idx

        group_sums = {g: 0.0 for g in FEATURE_GROUPS}
        for item in rankings:
            grp = item["group"]
            if grp in group_sums:
                group_sums[grp] += item["mean_abs_shap"]
            else:
                group_sums["Metadata"] += item["mean_abs_shap"]

        group_pcts = {g: round((val / total_importance) * 100.0, 2) for g, val in group_sums.items()}

        return {
            "explanation_output_type": self.explanation_output_type,
            "base_expected_value": round(self.base_value, 6),
            "total_evaluated_samples": int(n_samples),
            "total_features": int(n_feats),
            "feature_rankings": rankings,
            "top_10_features": rankings[:10],
            "top_15_features": rankings[:15],
            "group_importance": {
                "group_absolute_importance": {g: round(v, 6) for g, v in group_sums.items()},
                "group_importance_percentages": group_pcts,
            },
        }

    def save_feature_importance_csv(self, global_importance: Dict[str, Any], file_path: str):
        """Saves machine-readable CSV of SHAP feature importance rankings."""
        os.makedirs(os.path.dirname(os.path.abspath(file_path)), exist_ok=True)
        with open(file_path, "w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            writer.writerow(
                [
                    "Rank",
                    "Feature Name",
                    "Human Readable Description",
                    "Feature Group",
                    "Explanation Output Space",
                    "Mean |SHAP|",
                    "Relative Importance (%)",
                    "Mean Signed SHAP",
                    "Correlation with Risk",
                    "Directional Impact",
                ]
            )
            space = global_importance.get("explanation_output_type", self.explanation_output_type)
            for r in global_importance["feature_rankings"]:
                writer.writerow(
                    [
                        r["rank"],
                        r["feature_name"],
                        r["title"],
                        r["group"],
                        space,
                        f"{r['mean_abs_shap']:.6f}",
                        f"{r['relative_importance_pct']:.4f}",
                        f"{r['mean_signed_shap']:.6f}",
                        f"{r['feature_correlation_with_risk']:.4f}",
                        r["direction"],
                    ]
                )

    def save_plots(
        self,
        X: Union[List[List[float]], np.ndarray],
        shap_matrix: np.ndarray,
        output_dir: str,
        top_k: int = 20,
    ):
        """
        Generates and saves:
        1. shap_bar.png (Feature importance bar plot)
        2. shap_summary.png (SHAP beeswarm / distribution plot)
        """
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        import pandas as pd

        os.makedirs(output_dir, exist_ok=True)
        x_arr = np.asarray(X, dtype=np.float64)
        df_x = pd.DataFrame(x_arr, columns=self.feature_names)
        unit_label = (
            "Mean |SHAP Value| (raw model margin / log-odds)"
            if self.is_xgboost
            else "Mean |SHAP Value| (probability scale)"
        )

        plt.figure(figsize=(10, 8), dpi=300)
        shap.summary_plot(shap_matrix, df_x, plot_type="bar", max_display=top_k, show=False)
        plt.title(f"Top {top_k} Global SHAP Feature Importance ({self.model.__class__.__name__})", fontsize=12, fontweight="bold")
        plt.xlabel(unit_label)
        plt.tight_layout()
        bar_path = os.path.join(output_dir, "shap_bar.png")
        plt.savefig(bar_path, dpi=300, bbox_inches="tight")
        plt.close()

        plt.figure(figsize=(10, 8), dpi=300)
        shap.summary_plot(shap_matrix, df_x, max_display=top_k, show=False)
        plt.title(f"SHAP Summary Beeswarm Plot (Top {top_k} Features — {self.explanation_output_type})", fontsize=12, fontweight="bold")
        plt.tight_layout()
        summary_path = os.path.join(output_dir, "shap_summary.png")
        plt.savefig(summary_path, dpi=300, bbox_inches="tight")
        plt.close()

        return {"shap_bar_path": bar_path, "shap_summary_path": summary_path}
