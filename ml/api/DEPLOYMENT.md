# Fundora ML Inference Service — Cloud Deployment Guide

This guide details the procedure for deploying the **Fundora FastAPI ML Viability Service** to cloud hosting and integrating the resulting HTTPS endpoint with the deployed Next.js application on **Vercel**.

---

## 1. Service Specifications

- **Framework**: FastAPI (Python 3.10+)
- **Server**: Uvicorn (`uvicorn ml.api.main:app`)
- **Memory Footprint**: ~180MB–250MB active RAM (fits within 512MB free/starter cloud tiers)
- **Model Artifact Size**: ~824 KB total (packaged directly in Git under `ml/models/artifacts/`)
- **Stateless Architecture**: Zero database connections required. All inference is in-memory.
- **Health Probe**: `GET /health` (returns `{"status":"ok"}`)
- **Readiness Probe**: `GET /status` (returns model and calibration readiness)

---

## 2. Production Startup Command

```bash
uvicorn ml.api.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1
```

- `--host 0.0.0.0`: Required so cloud ingress reverse proxies can route incoming requests to the container.
- `--port ${PORT:-8000}`: Binds dynamically to the port assigned by cloud platforms (Render, Railway, Cloud Run).
- `--workers 1`: Keeps memory footprint low and prevents duplicate in-memory Tree SHAP allocations.

---

## 3. Recommended Hosting Platforms

### Option A: Render (Recommended — Simplest & Free/Low Cost)
1. Log in to [Render](https://render.com) and click **New + > Web Service**.
2. Connect your GitHub repository (`Himanshu2631/Fundora`).
3. Configure settings:
   - **Name**: `fundora-ml`
   - **Region**: Closest to your users / Supabase (e.g., `Oregon (US West)` or `Frankfurt`)
   - **Branch**: `main`
   - **Root Directory**: `.` (leave as root)
   - **Runtime**: `Python 3` (or `Docker` using `ml/Dockerfile`)
   - **Build Command**: `pip install -r ml/requirements.txt`
   - **Start Command**: `uvicorn ml.api.main:app --host 0.0.0.0 --port $PORT --workers 1`
   - **Health Check Path**: `/health`
4. Set Environment Variables:
   - `PYTHONPATH`: `.`
   - `ALLOWED_ORIGINS`: `https://your-fundora-app.vercel.app,http://localhost:3000`
5. Click **Create Web Service**. Render will build and deploy an HTTPS endpoint (e.g., `https://fundora-ml.onrender.com`).

---

### Option B: Railway (Turnkey PaaS)
1. Log in to [Railway](https://railway.app) and click **New Project > Deploy from GitHub repo**.
2. Select `Fundora`.
3. In service settings:
   - **Custom Build Command**: `pip install -r ml/requirements.txt`
   - **Custom Start Command**: `uvicorn ml.api.main:app --host 0.0.0.0 --port $PORT --workers 1`
   - **Healthcheck Path**: `/health`
4. In **Variables**, add:
   - `PYTHONPATH`: `.`
   - `ALLOWED_ORIGINS`: `https://your-fundora-app.vercel.app,http://localhost:3000`
5. Generate domain: Railway provides `https://fundora-ml-production.up.railway.app`.

---

### Option C: Google Cloud Run (Containerized Serverless)
1. Build and push image:
   ```bash
   gcloud builds submit --tag gcr.io/[PROJECT_ID]/fundora-ml -f ml/Dockerfile
   ```
2. Deploy to Cloud Run:
   ```bash
   gcloud run deploy fundora-ml \
     --image gcr.io/[PROJECT_ID]/fundora-ml \
     --platform managed \
     --region us-central1 \
     --allow-unauthenticated \
     --memory 512Mi \
     --set-env-vars "ALLOWED_ORIGINS=https://your-fundora-app.vercel.app"
   ```

---

## 4. Required Environment Variables

### In the FastAPI Cloud Service (e.g. Render / Railway):
| Variable | Value / Description | Required |
| :--- | :--- | :---: |
| `PORT` | Set automatically by the cloud host (e.g. `10000`, `8080`) | Cloud auto-set |
| `HOST` | `0.0.0.0` (binds to all container network interfaces) | Cloud auto-set |
| `PYTHONPATH` | `.` (ensures `ml` package is importable) | **Yes** |
| `ALLOWED_ORIGINS` | Comma-separated list of allowed frontend origins (e.g., `https://fundora.vercel.app`) | **Yes** |
| `ML_API_KEY` | Optional shared secret (`X-ML-API-Key` header) matching Vercel env var | Recommended |

### In the Next.js Frontend (Vercel Project Dashboard):
| Variable | Production Value | Required |
| :--- | :--- | :---: |
| `ML_API_URL` | The deployed FastAPI HTTPS URL (e.g., `https://fundora-ml.onrender.com`) | **Yes** |
| `ML_API_KEY` | Shared secret matching the FastAPI `ML_API_KEY` environment variable | Recommended |
| `CRON_SECRET` | Secure random string (matching Vercel Cron Bearer header) | **Yes** |
| `ML_ASSESSMENT_BATCH_SIZE` | `25` (batch discovery limit per invocation) | Optional (defaults to 25) |
| `ML_ASSESSMENT_MAX_RETRIES` | `2` (retry limit for transient network errors) | Optional (defaults to 2) |

---

## 5. Verification After Deployment

Once the cloud endpoint is live (e.g., `https://fundora-ml.onrender.com`), verify it with the following requests:

### 1. Health Probe
```bash
curl -i https://fundora-ml.onrender.com/health
```
**Expected**: HTTP 200 `{"status":"ok"}`

### 2. Readiness Probe
```bash
curl -i https://fundora-ml.onrender.com/status
```
**Expected**: HTTP 200 `{"status":"ready","model_loaded":true,"n_features":56,...}`

### 3. Inference Test Probe
```bash
curl -i -X POST https://fundora-ml.onrender.com/predict/viability \
  -H "Content-Type: application/json" \
  -d '{
    "campaign_id": "test-verify-001",
    "title": "Clean Water Initiative",
    "description": "Providing clean sustainable drinking water to rural communities.",
    "category": "Environment",
    "country": "US",
    "goal": 10000,
    "currency": "USD",
    "launch_date": "2026-10-24T12:00:00Z",
    "donations": [
      { "amount": 100, "timestamp": "2026-10-24T14:00:00Z" }
    ]
  }'
```
**Expected**: HTTP 200 with `viability_score`, `risk_level`, `model`, and `explanation` top risk/supporting factors.

---

## 6. Vercel Configuration Procedure

1. Go to your **Vercel Dashboard > Fundora Project > Settings > Environment Variables**.
2. Add / Update:
   - Key: `ML_API_URL`
   - Value: `https://fundora-ml.onrender.com` (your deployed HTTPS URL without trailing slash)
   - Target Environments: `Production`, `Preview`
3. Trigger a redeploy of the Vercel project to load the new environment variable.
