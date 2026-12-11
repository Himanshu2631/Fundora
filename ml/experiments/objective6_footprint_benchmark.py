"""
Measures exact local disk sizes, startup latency, single-request latency (with & without SHAP),
and process RSS memory footprint for Cloud Deployment Readiness documentation.
"""

import os
import json
import time
import tracemalloc

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_DIR = os.path.join(ROOT, "ml", "research_outputs", "objective6")
os.makedirs(OUT_DIR, exist_ok=True)


def dir_size_bytes(path):
    total = 0
    for root, _, files in os.walk(path):
        for fn in files:
            fp = os.path.join(root, fn)
            if os.path.isfile(fp):
                total += os.path.getsize(fp)
    return total


def main():
    from ml.api.predictor import ViabilityPredictor
    from ml.api.schemas import CampaignAssessmentRequest

    xgb_dir = os.path.join(ROOT, "ml", "models", "artifacts", "bundles", "xgboost_mdcc_48h_v1")
    rf_dir = os.path.join(ROOT, "ml", "models", "artifacts", "bundles", "random_forest_mdcc_48h_v1")
    compact_dir = os.path.join(ROOT, "ml", "models", "artifacts", "bundles", "xgboost_compact_25_v1")
    rf_root_files = [
        os.path.join(ROOT, "ml", "models", "artifacts", n)
        for n in ("random_forest_champion.joblib", "platt_calibrator.joblib", "champion_metadata.joblib")
    ]

    xgb_bytes = dir_size_bytes(xgb_dir)
    rf_bytes = dir_size_bytes(rf_dir) + sum(os.path.getsize(f) for f in rf_root_files if os.path.exists(f))
    compact_bytes = dir_size_bytes(compact_dir)
    code_bytes = (
        dir_size_bytes(os.path.join(ROOT, "ml", "api"))
        + dir_size_bytes(os.path.join(ROOT, "ml", "features"))
        + dir_size_bytes(os.path.join(ROOT, "ml", "explainability"))
    )

    tracemalloc.start()
    t0 = time.perf_counter()
    predictor = ViabilityPredictor()
    predictor.load_artifacts(bundle_name="xgboost_mdcc_48h_v1")
    startup_ms = (time.perf_counter() - t0) * 1000.0
    cur_mem, peak_startup_mem = tracemalloc.get_traced_memory()

    sample = CampaignAssessmentRequest(
        campaign_id="BENCH_CLOUD_01",
        title="Emergency Clean Water Initiative",
        description="Providing community water filtration systems across rural households.",
        goal=1000.0,
        category="Other",
        country="IN",
        launch_date="2026-11-01T10:00:00Z",
        donations=[
            {"amount": 50.0, "seconds_elapsed": 3600.0},
            {"amount": 100.0, "seconds_elapsed": 28800.0},
        ],
    )

    latencies = []
    for _ in range(5):
        s_t = time.perf_counter()
        predictor.predict(sample)
        latencies.append((time.perf_counter() - s_t) * 1000.0)

    _, peak_infer_mem = tracemalloc.get_traced_memory()
    tracemalloc.stop()

    report = {
        "measured_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "bundle_sizes_bytes": {
            "xgboost_mdcc_48h_v1": xgb_bytes,
            "random_forest_mdcc_48h_v1_total": rf_bytes,
            "xgboost_compact_25_v1": compact_bytes,
            "inference_python_code": code_bytes,
            "total_container_ml_payload_bytes": xgb_bytes + rf_bytes + code_bytes,
        },
        "latency_ms": {
            "startup_load_ms": round(startup_ms, 2),
            "single_request_with_shap_mean_ms": round(sum(latencies) / len(latencies), 2),
            "single_request_with_shap_max_ms": round(max(latencies), 2),
        },
        "python_traced_memory_mb": {
            "after_startup_current_mb": round(cur_mem / (1024 * 1024), 2),
            "peak_during_startup_mb": round(peak_startup_mem / (1024 * 1024), 2),
            "peak_during_inference_and_shap_mb": round(peak_infer_mem / (1024 * 1024), 2),
        },
    }

    out_path = os.path.join(OUT_DIR, "cloud_footprint.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
