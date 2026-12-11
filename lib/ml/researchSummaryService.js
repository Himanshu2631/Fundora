import fs from "node:fs/promises";
import path from "node:path";
import { getFastApiStatus } from "./fastapi.js";

/**
 * Strict allowlist of publication-ready Objective 4 & Objective 5 PNG figures
 * served exclusively through authenticated admin routes.
 */
export const ALLOWED_RESEARCH_FIGURES = {
  "01_calibration_reliability_xgboost.png": {
    folder: "objective5",
    title: "XGBoost Probability Calibration Reliability Diagram (Test n = 2,230)",
  },
  "02_shap_global_importance_bar.png": {
    folder: "objective5",
    title: "Global Top-15 Mean |SHAP| Feature Importance (Raw Margin Log-Odds)",
  },
  "03_shap_beeswarm_summary.png": {
    folder: "objective5",
    title: "Global SHAP Summary Beeswarm Plot (Test n = 2,230)",
  },
  "04_shap_feature_group_importance.png": {
    folder: "objective5",
    title: "Global SHAP Attribution Share by Feature Group",
  },
  "05_shap_dependence_plots.png": {
    folder: "objective5",
    title: "Key SHAP Dependence Plots (Goal & First-48h Raised Amount)",
  },
  "waterfall_01_low_risk.png": {
    folder: "objective5",
    title: "MDCC Individual Explanation — Low Risk Funded Example",
  },
  "waterfall_02_medium_risk.png": {
    folder: "objective5",
    title: "MDCC Individual Explanation — Medium Risk Boundary Example",
  },
  "waterfall_03_high_risk.png": {
    folder: "objective5",
    title: "MDCC Individual Explanation — High Risk Underfunded Example",
  },
  "waterfall_04_correct_underfunded.png": {
    folder: "objective5",
    title: "MDCC Individual Explanation — Correctly Predicted Underfunded",
  },
  "waterfall_05_incorrect.png": {
    folder: "objective5",
    title: "MDCC Individual Explanation — Misclassified False Negative Analysis",
  },
  "02_model_performance_comparison.png": {
    folder: "objective4",
    title: "Four-Model Benchmark Comparison (LR, RF, SVM, XGBoost)",
  },
  "03_roc_curves.png": {
    folder: "objective4",
    title: "Held-Out Test ROC Curves Across Four Algorithms",
  },
  "04_precision_recall_curves.png": {
    folder: "objective4",
    title: "Held-Out Test Precision-Recall Curves",
  },
  "06_feature_ablation_comparison.png": {
    folder: "objective4",
    title: "Feature Group & Top-K Ablation Study",
  },
};

async function readJsonSafe(relativeSegments) {
  try {
    const filePath = path.join(process.cwd(), "ml", "research_outputs", ...relativeSegments);
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Loads verified Objective 4 & Objective 5 evaluation summaries, live FastAPI predictor state,
 * and eligible charities for protected admin research views.
 */
export async function getObjective5ResearchSummary(supabaseClient = null) {
  const [summary, calComp, globalShap, indPreds, obj4Comp, obj4Ablation, predictorStatus] =
    await Promise.all([
      readJsonSafe(["objective5", "objective5_summary.json"]),
      readJsonSafe(["objective5", "calibration_comparison.json"]),
      readJsonSafe(["objective5", "global_shap_importance.json"]),
      readJsonSafe(["objective5", "individual_predictions.json"]),
      readJsonSafe(["objective4", "model_comparison.json"]),
      readJsonSafe(["objective4", "ablation_results.json"]),
      getFastApiStatus({ timeoutMs: 2500 }),
    ]);

  let activeCharities = [];
  let activeCampaigns = [];
  if (supabaseClient) {
    const [{ data: charities }, { data: campaigns }] = await Promise.all([
      supabaseClient
        .from("charities")
        .select("id, name, category, created_at, status")
        .in("status", ["Active", "active"])
        .order("created_at", { ascending: false })
        .limit(20),
      supabaseClient
        .from("campaigns")
        .select("id, charity_id, title, category, funding_goal, currency, start_at, deadline_at, publication_status, is_research_fixture")
        .in("publication_status", ["published", "closed"])
        .order("start_at", { ascending: false })
        .limit(30),
    ]);
    if (Array.isArray(charities)) activeCharities = charities;
    if (Array.isArray(campaigns)) activeCampaigns = campaigns;
  }

  const formattedTopShap = (globalShap?.top_15_features || []).slice(0, 15).map((item) => ({
    rank: item.rank,
    feature: item.feature_name,
    title: item.title,
    group: item.group,
    mean_abs_shap_log_odds: item.mean_abs_shap,
    share_pct: item.relative_importance_pct,
  }));

  const groupPctMap = globalShap?.group_importance?.group_importance_percentages || {};
  const formattedGroupImportance = Object.fromEntries(
    Object.entries(groupPctMap).map(([grp, pct]) => [grp, { share_pct: pct }])
  );

  const formattedObj4Models = Array.isArray(obj4Comp?.models)
    ? obj4Comp.models.map((m) => ({
        model: m.model_family,
        roc_auc: m.test_metrics?.roc_auc,
        average_precision: m.test_metrics?.average_precision ?? m.test_metrics?.pr_auc_trapezoidal,
        accuracy: m.test_metrics_platt_calibrated?.accuracy ?? m.test_metrics?.accuracy,
        precision: m.test_metrics_platt_calibrated?.precision ?? m.test_metrics?.precision,
        recall: m.test_metrics_platt_calibrated?.recall ?? m.test_metrics?.recall,
        f1_score: m.test_metrics_platt_calibrated?.f1_score ?? m.test_metrics?.f1_score,
      }))
    : [];

  const formattedExamples = Array.isArray(indPreds)
    ? indPreds.map((ex, idx) => ({
        case_id: ex.case_type || `case_${idx}`,
        case_label: ex.case_label,
        mdcc_campaign_id: ex.mdcc_campaign_id,
        category: ex.category,
        actual_label: ex.actual_outcome_y,
        actual_outcome: ex.actual_outcome_label,
        raw_margin_log_odds: ex.raw_model_margin_log_odds,
        raw_probability: ex.raw_model_probability,
        calibrated_probability: ex.calibrated_underfunding_probability,
        viability_score: ex.viability_score,
        risk_level: ex.risk_tier,
        figure_file: ex.waterfall_figure ? path.basename(ex.waterfall_figure) : null,
      }))
    : [];

  return {
    research_label: "External Crowdfunding Viability Benchmark (GoFundMe Reference)",
    active_bundle: summary?.active_model_bundle || "xgboost_mdcc_48h_v1",
    rollback_bundle: summary?.rollback_bundle || "random_forest_mdcc_48h_v1",
    compact_alternative_bundle: summary?.compact_alternative_bundle || "xgboost_compact_25_v1",
    dataset_summary: summary?.dataset_summary || null,
    active_manifest: summary?.active_manifest || null,
    calibration_comparison: calComp?.test_comparison_table || summary?.calibration_summary?.test_comparison_table || [],
    global_shap_top15: formattedTopShap,
    feature_group_importance: formattedGroupImportance,
    shap_additivity_max_gap: globalShap?.max_additivity_gap_margin ?? null,
    explanation_output_type: globalShap?.explanation_output_type || "raw_margin_log_odds",
    individual_examples: formattedExamples,
    objective4_models: formattedObj4Models,
    objective4_ablation: Array.isArray(obj4Ablation?.experiments) ? obj4Ablation.experiments : [],
    predictor_status: predictorStatus,
    active_charities: activeCharities,
    active_campaigns: activeCampaigns,
  };
}
