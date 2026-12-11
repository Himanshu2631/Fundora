# Fundora / Sahayata — Viability Score & Risk Categorization Specification

**Document Scope**: Canonical formula, threshold contract, validation rules, and parity guarantees between Python FastAPI (`ml/api/`), Next.js (`lib/ml/`), and PostgreSQL (`public.campaign_viability_assessments`).  
**Research Provenance Label**: `External Crowdfunding Viability Benchmark (GoFundMe Reference)`

---

## 1. Mathematical Formula & Probability Semantics

* **Target Definition**: Binary underfunding indicator at final archive snapshot:
  * $y = 1$: **Underfunded** ($\text{final raised} < \text{goal}$)
  * $y = 0$: **Funded** ($\text{final raised} \ge \text{goal}$)
* **Calibrated Risk Probability**:
  $$p = P_{\text{cal}}(y = 1 \mid x_{48h}) \in [0.0, 1.0]$$
  Rounded to 4 decimal places (`round(p, 4)`) prior to persistence.
* **Viability Score Formula**:
  $$\text{Viability Score} = \text{round}\Big(\max\big(0, \min(100, (1 - p) \times 100)\big)\Big) \in \{0, 1, \dots, 100\}$$

Implemented identically across:
* Python FastAPI: [`compute_viability_score(risk_probability)`](ml/api/predictor.py)
* Python Explainability: [`get_risk_level(viability_score)`](ml/explainability/local_explainer.py)
* Next.js Client Validation & Persistence: [`predictCampaignViability`](lib/ml/fastapi.js) & [`storeViabilityAssessment`](lib/ml/assessmentService.js)

---

## 2. Application-Defined Risk Tier Boundaries

| Viability Score Range | Calibrated Underfunding Prob $p$ (approx.) | Stored Risk Tier (`risk_level`) | Operational Interpretation |
| :---: | :---: | :--- | :--- |
| **`70 – 100`** | $p \le 0.30$ | **`LOW RISK`** | Strong early 48h momentum relative to target scale. |
| **`40 – 69`** | $0.30 < p \le 0.60$ | **`MEDIUM RISK`** | Mixed early trajectory; creator engagement recommended. |
| **`0 – 39`** | $p > 0.60$ | **`HIGH RISK`** | High statistical probability of goal shortfall under 48h benchmark. |

### Application Tier vs. Statistical Threshold Distinction
The `0–39 / 40–69 / 70–100` tiers are **application-defined administrative triage bands** designed for human prioritization—they are **not** statistically optimized decision cutoffs or clinical guarantees of campaign outcome. Similarly, the `0.50` binary probability cutoff used in holdout evaluation tables is separate from the `70` and `40` display bands.

---

## 3. Input Validation & Fail-Closed Guarantees

1. **Finite Bounds**: `NaN`, `+Inf`, `-Inf`, values `< 0.0`, or values `> 1.0` are rejected with `ValueError` in FastAPI (`InferenceError` -> HTTP 500) and fail-closed validation inside Next.js `lib/ml/fastapi.js`.
2. **Boundary Parity Verification** (`test_24_viability_score_boundary_consistency` in [`ml/api/test_api.py`](ml/api/test_api.py)):
   * `p = 0.00 -> score = 100 ("LOW RISK")`
   * `p = 0.30 -> score = 70 ("LOW RISK")`
   * `p = 0.31 -> score = 69 ("MEDIUM RISK")`
   * `p = 0.60 -> score = 40 ("MEDIUM RISK")`
   * `p = 0.61 -> score = 39 ("HIGH RISK")`
   * `p = 1.00 -> score = 0 ("HIGH RISK")`
3. **Domain Warnings Without Fabrication**: Non-US Fundora campaigns (`country = "IN"`) and short descriptions emit non-fatal `data_quality_warnings` on the API response without fabricating synthetic USD donation counts or bypassing 48h event filtering.
4. **Access Control Boundary**: Numerical viability scores, probabilities, and SHAP factors are strictly omitted from public/donor responses (`status: "research_restricted"`) and exposed solely through verified administrator routes.
