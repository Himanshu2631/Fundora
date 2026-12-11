# Fundora / Sahayata — SHAP Explainability Report (Objective 5)

**Active Champion Model**: `XGBClassifier` (`xgboost_mdcc_48h_v1`, 250 trees, `max_depth=4`)  
**Explainer Engine**: `shap.TreeExplainer` (`shap 0.52.0`) inside [`SHAPTreeExplainer`](ml/explainability/tree_explainer.py) & [`LocalCampaignExplainer`](ml/explainability/local_explainer.py)  
**Verified Explanation Output Space**: `raw_margin_log_odds` (**Raw XGBoost Model Margin / Log-Odds**)  
**Evaluation Sample**: Retrospective Chronological Test Holdout ($n = 2{,}230$, `56` Multimodal Features)

---

## 1. Explanation Output Space & Numerical Additivity

For `XGBClassifier`, `shap.TreeExplainer(xgb_model)` decomposes the model's **raw margin output** ($z = \text{model.predict}(x, \text{output\_margin}=True)$) rather than final post-Platt calibrated probabilities:

$$z(x) = \phi_0 + \sum_{j=1}^{56} \phi_j(x)$$

* **Measured Expected Base Margin ($\phi_0$)**: `0.0000` (expected margin prior to post-hoc Platt shift)
* **Measured Additivity Verification across all `2,230` Test Campaigns**: Maximum absolute margin reconstruction gap $|z(x) - (\phi_0 + \sum_j \phi_j(x))| =$ **`5.26e-06`** (exact additivity up to float32 internal tree precision).
* **Mandatory Provenance Labeling**: Every attribution item, API payload, and admin detail card explicitly reports `"explanation_output_type": "raw_margin_log_odds"` and displays `+0.xxx log-odds / X.X% share` rather than falsely claiming raw feature attributions are direct additive percentages of the final calibrated probability.
* **Margin-to-Probability Transformation Trace**:
  $$z \xrightarrow{\sigma(z)} P_{\text{raw}}(y=1) \xrightarrow{\sigma(1.152054 z + 1.132502)} P_{\text{cal}}(y=1) \xrightarrow{\text{round}(100(1 - P_{\text{cal}}))} \text{Viability Score}$$

*(If rolled back to `random_forest_mdcc_48h_v1`, `SHAPTreeExplainer` automatically switches to `"explanation_output_type": "raw_probability_rf"` on class index `1`.)*

---

## 2. Global Mean $| \text{SHAP} |$ Feature & Group Importance ($n = 2{,}230$)

Artifact Figures:
* [`02_shap_global_importance_bar.png`](ml/research_outputs/objective5/figures/02_shap_global_importance_bar.png)
* [`03_shap_beeswarm_summary.png`](ml/research_outputs/objective5/figures/03_shap_beeswarm_summary.png)
* [`04_shap_feature_group_importance.png`](ml/research_outputs/objective5/figures/04_shap_feature_group_importance.png)
* [`05_shap_dependence_plots.png`](ml/research_outputs/objective5/figures/05_shap_dependence_plots.png)

### 2.1 Feature Group Attribution Share

| Feature Group | Sum of Mean $| \text{SHAP} |$ (Log-Odds) | Share of Total Attribution (%) |
| :--- | :---: | :---: |
| **Metadata** (`16` features) | `1.845689` | **`40.85%`** |
| **Early Behaviour** (`9` features) | `1.660897` | **`36.76%`** |
| **Text** (`28` features) | `1.007888` | **`22.31%`** |
| **Image Metadata** (`3` features) | `0.003448` | **`0.08%`** |

Consistent with the Objective 4 ablation study, **Metadata + Early Behaviour (`77.61%` combined SHAP share)** drives almost all early risk separation because the ratio and velocity of first-48h raised donations relative to the target `goal` determine whether initial peer traction can close the funding target.

### 2.2 Top 15 Global Features (`raw_margin_log_odds`)

| Rank | Feature Name | Group | Mean $| \text{SHAP} |$ | Share (%) | Empirical Direction ($y=1$ Underfunded) |
| :---: | :--- | :--- | :---: | :---: | :--- |
| 1 | `goal` | Metadata | `1.142385` | `25.29%` | Higher values INCREASE risk |
| 2 | `donations_first_48h_amount` | Early Behaviour | `1.037503` | `22.96%` | Higher values DECREASE risk |
| 3 | `log_goal` | Metadata | `0.296975` | `6.57%` | Higher values INCREASE risk |
| 4 | `early_donation_velocity` | Early Behaviour | `0.259828` | `5.75%` | Higher values DECREASE risk |
| 5 | `cat_animals` | Metadata | `0.203809` | `4.51%` | Higher values INCREASE risk |
| 6 | `donations_first_24h_count` | Early Behaviour | `0.162770` | `3.60%` | Higher values INCREASE risk (conditional on 48h sum) |
| 7 | `avg_word_length` | Text | `0.134784` | `2.98%` | Higher values DECREASE risk |
| 8 | `tfidf_the` | Text | `0.115856` | `2.56%` | Higher values DECREASE risk |
| 9 | `cat_medical` | Metadata | `0.101634` | `2.25%` | Higher values DECREASE risk |
| 10 | `tfidf_this` | Text | `0.076232` | `1.69%` | Higher values DECREASE risk |
| 11 | `donations_first_48h_count` | Early Behaviour | `0.064892` | `1.44%` | Higher values DECREASE risk |
| 12 | `tfidf_have` | Text | `0.063717` | `1.41%` | Higher values DECREASE risk |
| 13 | `donations_first_24h_amount` | Early Behaviour | `0.060382` | `1.34%` | Conditional front-loading interaction |
| 14 | `readability_score` | Text | `0.049760` | `1.10%` | Higher values DECREASE risk |
| 15 | `tfidf_help` | Text | `0.049077` | `1.09%` | Higher values INCREASE risk |

---

## 3. Five Retrospective Individual MDCC Campaign Explanations

All 5 examples are drawn directly from `ml/research_outputs/objective5/individual_predictions.json` (not synthetic Fundora records) with waterfall plots exported to `ml/research_outputs/objective5/figures/waterfall_*.png`:

| Case Label | MDCC ID | Category | Goal | Final Raised | Actual $y$ | Raw Margin | Raw $P$ | Calibrated $P$ | Viability Score & Tier | Top Drivers (Log-Odds) |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Low Risk (Correct Funded)** | `234kvh-for-my-brothers-funeral-expenses` | Memorial | `$2,500` | `$3,000` | `0` (Funded) | `-2.0089` | `0.1183` | `0.2347` | **`77` (`LOW RISK`)** | Supporting: `goal` (`-1.450`), `log_goal` (`-0.430`). Risk: `avg_word_length` (`+0.192`). |
| **Medium Risk (Boundary Case)** | `amys-family-with-funeral-costs` | Memorial | `$6,000` | `$4,660` | `1` (Underfunded) | `-1.0334` | `0.2624` | `0.4855` | **`51` (`MEDIUM RISK`)** | Supporting: `goal` (`-0.704`), `donations_first_48h_amount` (`$3,740`, `-0.307`). Risk: `donations_first_24h_count` (`63`, `+0.300`). |
| **High Risk (Correct Underfunded)** | `support-for-krissy-small-and-her-son` | Emergency | `$25,000` | `$7,270` | `1` (Underfunded) | `+2.0916` | `0.8901` | `0.9719` | **`3` (`HIGH RISK`)** | Risk: `goal` (`$25,000`, `+1.802`), `log_goal` (`+0.455`). Supporting: `donations_first_48h_amount` (`$5,560`, `-0.447`). |
| **Correct Underfunded Example** | `ra65h3-judy-limosnero` | Memorial | `$5,000` | `$3,332` | `1` (Underfunded) | `-0.3235` | `0.4198` | `0.6813` | **`32` (`HIGH RISK`)** | Risk: `donations_first_48h_amount` (`$2,565`, `+0.387`), `avg_word_length` (`+0.164`). Supporting: `tfidf_family` (`-0.261`), `goal` (`-0.216`). *(Note how Platt shifts raw `0.4198` above `0.50` to `0.6813`!)* |
| **False Negative Error Case** | `help-bring-arianna-home-to-her-brand-new-baby-boy` | Medical | `$5,000` | **`$4,975`** | `1` (Underfunded) | `-1.9024` | `0.1298` | `0.2575` | **`74` (`LOW RISK`)** | Supporting: `goal` (`-0.854`), `donations_first_48h_amount` (`$3,315`, `-0.237`). Risk: `donations_first_24h_count` (`49`, `+0.296`). **Missed by only `$25` (`99.5%` of `$5,000` goal)** despite strong first-48h funding! |
