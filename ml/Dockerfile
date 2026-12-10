# ==============================================================================
# Fundora ML Inference Service — Production Dockerfile
# Optimized for Python 3.11 Slim, minimal memory footprint (<250MB RAM),
# and cloud container runtime (Render, Railway, Cloud Run, AWS App Runner).
# ==============================================================================

FROM python:3.11-slim

# Prevent Python from writing .pyc files and buffer stdout/stderr
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app

WORKDIR /app

# Install minimal OS dependencies for scikit-learn, joblib, and C-extensions
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Copy dependency specification and install Python packages
COPY ml/requirements.txt /app/ml/requirements.txt
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r /app/ml/requirements.txt

# Copy ML application code and trained artifacts (<1MB)
COPY ml/ /app/ml/

# Default container listening port (overridden by platform's $PORT at runtime)
ENV PORT=8000 \
    HOST=0.0.0.0

EXPOSE 8000

# Health check probe using the /health endpoint
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -f http://127.0.0.1:${PORT:-8000}/health || exit 1

# Production startup command using Uvicorn
CMD ["sh", "-c", "uvicorn ml.api.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1"]
