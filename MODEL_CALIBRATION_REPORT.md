# Fundora / Sahayata — Probability Calibration Report (Objective 5)

**Active Champion Model**: `XGBClassifier` (`xgboost_mdcc_48h_v1`)  
**Positive Class**: $y = 1$ (**Underfunded**, $\text{final raised} < \text{goal}$)  
**Platt Calibration Fit Split**: Validation ($n = 2{,}228$; chronological `2022-11-08 17:48:41` to `2022-11-14 10:22:08`; $y=1$ prevalence = `78.82%`)  
**Evaluation Holdout Split**: Retrospective Chronological Test ($n = 2{,}230$; `2022-11-14 10:22:32` to `2022-11-20 12:30:52`; $y=1$ prevalence = `76.28%`)  
**Note on Holdout Nature**: The held-out split ($n = 2{,}230$) is a retrospective historical MDCC GoFundMe holdout used strictly once for evaluation after validation calibration fitting; it is **not** a prospective external Fundora deployment study.

---

## 1. Why Weighted XGBoost Requires Post-Hoc Calibration

During Objective 4 training on the chronological Train partition ($n = 10{,}401$, where $2{,}290$ campaigns are Funded $y=0$ and $8{,}111$ are Underfunded $y=1$), class imbalance was counteracted using:

$$\text{scale\_pos\_weight} = \frac{2{,}290}{8{,}111} = 0.2823$$

Downweighting the majority underfunded class (`0.2823`) produces strong ranking discrimination (`Val ROC-AUC = 0.9118`, `Test ROC-AUC = 0.9274`), **but it intentionally shifts raw model logits downward toward a balanced prior near 50% instead of the empirical ~78% underfunding base rate**. Consequently, raw weighted XGBoost probabilities systematically under-predict actual underfunding risk (`Raw Test ECE = 0.1346`, `Raw Test MCE = 0.3766`), making uncalibrated probabilities unsuitable for the risk-calibrated Viability Score formula.

---

## 2. Calibration Method & Representation Consistency

1. **Fitted Representation (`raw_margin_log_odds`)**: Validation predictions were extracted using `xgb_model.predict(X_val, output_margin=True)` and verified numerically equal to $\text{logit}(\text{predict\_proba}_{[:, 1]})$ within $7.63 \times 10^{-6}$.
2. **Platt Scaling (Validation-Only Sigmoid Logistic Regression)**:
   * Intercept $b = 1.1325016021728516$
   * Margin Coefficient $w = 1.152053952217102$
   * Transformation: $P_{\text{cal}}(y=1 \mid z) = \sigma(1.152054 \cdot z + 1.132502)$ where $z$ is XGBoost `output_margin=True`.
3. **Production Serving Alignment**: [`ViabilityPredictor._calibrate_probability`](ml/api/predictor.py) computes `raw_margin = model.predict(x_arr, output_margin=True)[0]` and passes `[[raw_margin]]` to [`calibrator.joblib`](ml/models/artifacts/bundles/xgboost_mdcc_48h_v1/calibrator.joblib), guaranteeing zero mismatch between validation fitting and live FastAPI inference.
4. **Isotonic Sensitivity Check**: Validation-fitted `IsotonicRegression(out_of_bounds="clip")` was also evaluated strictly for sensitivity comparison (`ECE = 0.0090`, `Brier = 0.0789`), but monotonic parametric Platt scaling was retained for serving because it guarantees strictly smooth probabilities without step-function plateaus (`Log Loss = 0.2681` vs `0.3015`, `MCE = 0.1303` vs `0.4171`).

---

## 3. Validation vs. Retrospective Test Holdout Comparison

### 3.1 Baseline Distinction & Proper Scoring Rules

Following Objective 4 audit review, two separate naive baselines are reported explicitly:
* **Hard-Label Majority Baseline ($p = 1.0$)**: Always assigns $P(y=1) = 1.0$. Achieves Test Accuracy `0.7628`, F1 `0.8654`, **Test Brier Score `0.2372`**, **ECE `0.2372`**.
* **Constant Train-Prevalence Probabilistic Baseline ($p = 0.7798$)**: Assigns the training positive-class base rate ($8{,}111 / 10{,}401 = 0.7798$) to every campaign. Achieves **Test Brier Score `0.1812`**, **Log Loss `0.5487`**, **ECE `0.0170`**, and `ROC-AUC = 0.5000` (zero ranking skill).

### 3.2 Full Calibration & Threshold `0.50` Behavior (Test Holdout $n = 2{,}230$)

| Variant / Baseline | Fit Split | ROC-AUC | AP | Brier $\downarrow$ | Log Loss $\downarrow$ | ECE $\downarrow$ | MCE $\downarrow$ | Acc (`0.50`) | Prec (`y=1`) | Rec (`y=1`) | F1 (`y=1`) | Spec (`y=0`) | Bal. Acc | CM (`TP / FP / TN / FN`) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| Hard-Label Majority ($p=1.0$) | None | `0.5000` | `0.7628` | `0.2372` | `8.1935` | `0.2372` | `0.2372` | `0.7628` | `0.7628` | `1.0000` | `0.8654` | `0.0000` | `0.5000` | `1701 / 529 / 0 / 0` |
| Constant Train-Prevalence ($p=0.7798$) | Train Prev. | `0.5000` | `0.7628` | `0.1812` | `0.5487` | `0.0170` | `0.0170` | `0.7628` | `0.7628` | `1.0000` | `0.8654` | `0.0000` | `0.5000` | `1701 / 529 / 0 / 0` |
| **XGBoost Raw (`scale_pos_weight=0.2823`)** | None (Raw) | `0.9274` | `0.9717` | `0.1064` | `0.3412` | `0.1346` | `0.3766` | `0.8484` | `0.9422` | `0.8536` | `0.8957` | `0.8318` | `0.8427` | `1452 / 89 / 440 / 249` |
| **XGBoost + Platt Scaling (Validation)** | Val ($2{,}228$) | `0.9274` | `0.9717` | **`0.0797`** | **`0.2681`** | **`0.0216`** | **`0.1303`** | `0.8951` | `0.9156` | `0.9500` | `0.9325` | `0.7183` | `0.8342` | `1616 / 149 / 380 / 85` |
| **XGBoost + Isotonic Sensitivity** | Val ($2{,}228$) | `0.9263` | `0.9683` | `0.0789` | `0.3015` | `0.0090` | `0.4171` | `0.8955` | `0.9037` | `0.9659` | `0.9338` | `0.6692` | `0.8175` | `1643 / 175 / 354 / 58` |

*Validation Split Metrics (Platt-Calibrated XGBoost, $n=2{,}228$)*: `ROC-AUC = 0.9118`, `AP = 0.9713`, `Brier = 0.0848`, `Log Loss = 0.2812`, `ECE = 0.0175`, `Accuracy = 0.8829`, `Precision = 0.9065`, `Recall = 0.9493`, `F1 = 0.9274`, `Specificity = 0.6356`, `Balanced Accuracy = 0.7925` (`TP=1667, FP=172, TN=300, FN=89`).

### Threshold `0.50` Trade-Off Analysis
Applying Platt scaling restores probabilities to true empirical prevalence (~`78%` prior vs synthetic `50%` weighted prior). At a fixed `0.50` decision boundary, true positives increase (`1452 -> 1616`), accuracy rises (`0.8484 -> 0.8951`), and F1 rises (`0.8957 -> 0.9325`), while specificity drops (`0.8318 -> 0.7183`, `TN: 440 -> 380`). Calibration does **not** automatically improve every classification metric at a fixed cutoff; it aligns predicted probabilities with observed frequencies so decision thresholds and viability scores reflect actual risk probabilities.

---

## 4. Reliability Bins (10 Equal-Width Bins on $[0, 1]$, Test $n = 2{,}230$)

Artifact: [`ml/research_outputs/objective5/figures/01_calibration_reliability_xgboost.png`](ml/research_outputs/objective5/figures/01_calibration_reliability_xgboost.png)

| Bin Range | Raw Count (%) | Raw Mean Pred | Raw Obs. Freq | Raw Gap | Platt Count (%) | Platt Mean Pred | Platt Obs. Freq | Platt Gap |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `[0.0, 0.1)` | `249` (`11.17%`) | `0.0449` | `0.0120` | `0.0329` | `160` (`7.17%`) | `0.0517` | `0.0000` | `0.0517` |
| `[0.1, 0.2)` | `123` (`5.52%`) | `0.1488` | `0.3008` | `0.1521` | `92` (`4.13%`) | `0.1465` | `0.0435` | `0.1030` |
| `[0.2, 0.3)` | `121` (`5.43%`) | `0.2496` | `0.5289` | `0.2793` | `64` (`2.87%`) | `0.2475` | `0.2188` | `0.0288` |
| `[0.3, 0.4)` | `103` (`4.62%`) | `0.3515` | `0.7282` | `0.3766` | `68` (`3.05%`) | `0.3563` | `0.3971` | `0.0408` |
| `[0.4, 0.5)` | `93` (`4.17%`) | `0.4455` | `0.7527` | `0.3072` | `81` (`3.63%`) | `0.4548` | `0.4938` | `0.0390` |
| `[0.5, 0.6)` | `126` (`5.65%`) | `0.5481` | `0.8016` | `0.2535` | `73` (`3.27%`) | `0.5546` | `0.6849` | `0.1303` |
| `[0.6, 0.7)` | `148` (`6.64%`) | `0.6542` | `0.8581` | `0.2039` | `98` (`4.39%`) | `0.6492` | `0.7143` | `0.0651` |
| `[0.7, 0.8)` | `258` (`11.57%`) | `0.7528` | `0.9147` | `0.1619` | `125` (`5.61%`) | `0.7563` | `0.7760` | `0.0197` |
| `[0.8, 0.9)` | `387` (`17.35%`) | `0.8563` | `0.9742` | `0.1179` | `247` (`11.08%`) | `0.8600` | `0.8704` | `0.0104` |
| `[0.9, 1.0]` | `622` (`27.89%`) | `0.9460` | `0.9823` | `0.0363` | `1,222` (`54.80%`) | `0.9676` | `0.9689` | `0.0013` |
