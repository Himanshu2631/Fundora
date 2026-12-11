# Minimal Cloud Serving Container for Fundora / Sahayata ML Inference Service
# Packages ONLY inference runtime code and versioned serving bundles (excludes raw MDCC data & research outputs).

FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app \
    PORT=8000 \
    HOST=0.0.0.0 \
    ACTIVE_MODEL_BUNDLE=xgboost_mdcc_48h_v1 \
    ML_REQUIRE_API_KEY=true \
    ENVIRONMENT=production \
    OMP_NUM_THREADS=1 \
    OPENBLAS_NUM_THREADS=1 \
    NUMBA_NUM_THREADS=1 \
    MALLOC_ARENA_MAX=2

WORKDIR /app

# Install lean runtime dependencies
COPY ml/requirements-serving.txt /app/ml/requirements-serving.txt
RUN pip install --no-cache-dir -r /app/ml/requirements-serving.txt

# Copy inference packages and feature extraction code only
COPY ml/__init__.py /app/ml/__init__.py
COPY ml/api /app/ml/api
COPY ml/features /app/ml/features
COPY ml/explainability /app/ml/explainability

# Copy active XGBoost bundle and immutable RF rollback bundle (exclude heavy experiments & raw CSV)
COPY ml/models/__init__.py /app/ml/models/__init__.py
COPY ml/models/artifacts/random_forest_champion.joblib /app/ml/models/artifacts/random_forest_champion.joblib
COPY ml/models/artifacts/platt_calibrator.joblib /app/ml/models/artifacts/platt_calibrator.joblib
COPY ml/models/artifacts/champion_metadata.joblib /app/ml/models/artifacts/champion_metadata.joblib
COPY ml/models/artifacts/bundles/xgboost_mdcc_48h_v1 /app/ml/models/artifacts/bundles/xgboost_mdcc_48h_v1
COPY ml/models/artifacts/bundles/random_forest_mdcc_48h_v1 /app/ml/models/artifacts/bundles/random_forest_mdcc_48h_v1

EXPOSE 8000

CMD ["sh", "-c", "uvicorn ml.api.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
