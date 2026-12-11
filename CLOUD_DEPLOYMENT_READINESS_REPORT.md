# Cloud Deployment Readiness Report (Free-Tier Compatible)

**Container & Manifest Files:** [Dockerfile.ml](file:///c:/Users/himan/OneDrive/Desktop/Fundora/Dockerfile.ml), [ml/requirements-serving.txt](file:///c:/Users/himan/OneDrive/Desktop/Fundora/ml/requirements-serving.txt), [ml/.dockerignore](file:///c:/Users/himan/OneDrive/Desktop/Fundora/ml/.dockerignore), [deployment.manifest.json](file:///c:/Users/himan/OneDrive/Desktop/Fundora/deployment.manifest.json)

---

## 1. Runtime Separation Architecture ([lib/runtimeMode.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/runtimeMode.js))

Fundora explicitly separates three execution modes via `getRuntimeSecurityPolicy()`:
1. **`local_sandbox`**: Local development against Stripe Sandbox (`sk_test_`) + `Fundora-Staging`. Allows localhost origins, mock emails when `EMAIL_MOCK_MODE=true`, and optional mock Stripe checkout only if non-prod and unconfigured.
2. **`hosted_sandbox`** (`FUNDORA_RUNTIME_MODE=hosted_sandbox` or `FUNDORA_HOSTED_SANDBOX=true`): Vercel hosted preview/demo with Stripe Sandbox (`sk_test_` **required**; `sk_live_` **rejected**!), `EMAIL_MOCK_MODE=true`, mock Stripe checkout disabled, `ML_API_KEY` mandatory, and manual admin settlement blocked from claiming verified real payouts.
3. **`real_production`** (`NODE_ENV=production` without hosted-sandbox flag): Enforces `sk_live_`, `stripe_livemode === true`, `ML_API_KEY` mandatory, Resend live email mandatory, and fail-closed startup if secrets are omitted.

---

## 2. Measured Cloud Container Payload & Memory Benchmark

Executed via [ml/experiments/objective6_footprint_benchmark.py](file:///c:/Users/himan/OneDrive/Desktop/Fundora/ml/experiments/objective6_footprint_benchmark.py) ([ml/research_outputs/objective6/cloud_footprint.json](file:///c:/Users/himan/OneDrive/Desktop/Fundora/ml/research_outputs/objective6/cloud_footprint.json)):

| Measurement | Observed Value | Significance |
|---|---|---|
| Active XGBoost Bundle (`xgboost_mdcc_48h_v1`) | `823,749` bytes (`0.79 MB`) | Includes XGBoost model, Platt calibrator, train-fitted TF-IDF, manifest, SHA-256 checksum. |
| Rollback RF Bundle (`random_forest_mdcc_48h_v1`) | `827,691` bytes (`0.79 MB`) | Preserved for instant env-var rollback without rebuilding containers. |
| FastAPI Inference Python Package (`ml/api, features, explainability`) | `385,923` bytes (`0.37 MB`) | Raw 75 MB CSV (`raw_data.csv`), matplotlib, and experiment scripts excluded by `ml/.dockerignore`. |
| Total Container ML Payload (Runtime + Active + Rollback) | **`2,037,363` bytes (`~1.94 MB`)** | Well below Vercel / Render / Cloud Run free-tier container budgets. |
| Model Startup Load Latency | `861.21 ms` | Fast cold-start initialization on single-worker Uvicorn (`--workers 1`). |
| Mean / Max Single Prediction + Tree SHAP Latency | `64.36 ms` / `160.53 ms` | Sub-200 ms end-to-end prediction + Platt calibration + exact Tree SHAP explanation. |
| Python Traced Memory (`tracemalloc`) at Inference + SHAP | `2.15 MB` post-startup / **`4.70 MB` peak delta** | Fits comfortably inside `512 MB` free-tier container RAM limits alongside Python/FastAPI RSS. |

---

## 3. Cloud Deployment Prerequisites (Not Yet Deployed Per Scope Rules)

- **Web App (Vercel):** Connect repo, run `npm run build`, configure environment variables listed in [deployment.manifest.json](file:///c:/Users/himan/OneDrive/Desktop/Fundora/deployment.manifest.json), set `FUNDORA_RUNTIME_MODE=hosted_sandbox` (for public evaluator sandbox demo) or `real_production` (with live keys + Supabase cutover), and configure Vercel Cron secret `CRON_SECRET`.
- **ML Microservice (Render / Railway / Google Cloud Run Free Tier):** Build [Dockerfile.ml](file:///c:/Users/himan/OneDrive/Desktop/Fundora/Dockerfile.ml), expose port `8000`, set `ACTIVE_MODEL_BUNDLE=xgboost_mdcc_48h_v1`, `ML_API_KEY`, `ENVIRONMENT=production`, and `ALLOWED_ORIGINS=<vercel-origin>`, then point Next.js `ML_API_URL` to the HTTPS service URL.
- **Database Cutover:** Original production Supabase project remains untouched; apply pending Objective 1, 2, and 6 migrations only after explicit sign-off and verified backup.
