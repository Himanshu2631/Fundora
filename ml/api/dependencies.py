"""
FastAPI Dependencies for Sahayata ML API
Provides dependency injection providers for settings, predictor instances, and optional API key auth.
"""

import hmac
import os
import sys
from typing import Optional
from fastapi import Header, HTTPException, status
from .config import settings, Settings
from .predictor import predictor, ViabilityPredictor


def _is_test_runner() -> bool:
    if os.getenv("ENVIRONMENT", "").strip().lower() == "test":
        return True
    argv_joined = " ".join(sys.argv).lower()
    if "test_api" in argv_joined or "pytest" in argv_joined:
        return True
    main_mod = sys.modules.get("__main__")
    main_file = str(getattr(main_mod, "__file__", "") or "").lower()
    return "unittest" in main_file or "test_api" in main_file or "pytest" in main_file


def _load_local_env_fallback() -> None:
    """Populate ML_API_KEY from .env.local for local uvicorn runs when not in test runner."""
    if _is_test_runner() or settings.ML_API_KEY:
        return
    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    env_local = os.path.join(repo_root, ".env.local")
    if not os.path.isfile(env_local):
        return
    try:
        with open(env_local, "r", encoding="utf-8") as f:
            for line in f:
                s = line.strip()
                if s.startswith("ML_API_KEY="):
                    val = s.split("=", 1)[1].strip().strip('"').strip("'")
                    if val:
                        settings.ML_API_KEY = val
                    break
    except OSError:
        pass


_load_local_env_fallback()


def get_settings() -> Settings:
    """Dependency provider for application settings."""
    return settings

def get_predictor() -> ViabilityPredictor:
    """Dependency provider for the initialized model predictor."""
    return predictor


def _is_production_security_mode() -> bool:
    """
    Fail-closed production check: hosted/production deployments require ML_API_KEY
    even if misconfigured, while local/test runs allow explicit opt-in or configured keys.
    """
    for env_name in ("ENVIRONMENT", "APP_ENV", "VERCEL_ENV", "NODE_ENV"):
        if os.getenv(env_name, "").strip().lower() == "production":
            return True
    if os.getenv("ML_REQUIRE_API_KEY", "").strip().lower() in ("1", "true", "yes"):
        return True
    return False


def verify_ml_api_key(
    x_ml_api_key: Optional[str] = Header(default=None, alias="X-ML-API-Key")
) -> None:
    """
    Verifies the shared secret header against ML_API_KEY.
    Fails closed when running in production/strict mode without ML_API_KEY configured.
    """
    expected = (settings.ML_API_KEY or "").strip()
    if not expected:
        if _is_production_security_mode():
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="ML_API_KEY is not configured; prediction endpoint failed closed.",
            )
        return
    if not x_ml_api_key or not hmac.compare_digest(x_ml_api_key.strip(), expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing X-ML-API-Key credential.",
        )
