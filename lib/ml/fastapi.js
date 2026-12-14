/**
 * Server-side client for communicating with the FastAPI ML service.
 */

import { getRuntimeSecurityPolicy } from "../runtimeMode.js";

/**
 * Predicts campaign viability by sending campaign metadata and activity metrics
 * to the FastAPI ML prediction service.
 *
 * @param {Object} payload - Campaign payload matching the FastAPI ViabilityPredictionRequest schema.
 * @returns {Promise<Object>} Parsed JSON response containing prediction results.
 * @throws {Error} If ML_API_URL is missing or the request returns a non-2xx status.
 */
export async function predictCampaignViability(payload) {
  const mlApiUrl = (process.env.ML_API_URL || "").trim();

  if (!mlApiUrl) {
    throw new Error("ML_API_URL environment variable is not configured.");
  }

  const policy = getRuntimeSecurityPolicy();
  const mlApiKey = (process.env.ML_API_KEY || "").trim();
  const requireMlApiKey = policy.requireMlApiKey;

  if (requireMlApiKey && !mlApiKey) {
    throw new Error("ML_API_KEY environment variable must be configured in production mode.");
  }

  const endpoint = `${mlApiUrl.replace(/\/+$/, "")}/predict/viability`;
  const isHttps = mlApiUrl.trim().toLowerCase().startsWith("https://");
  const defaultTimeout = isHttps ? "65000" : "15000";
  const parsedTimeout = parseInt(process.env.ML_REQUEST_TIMEOUT_MS || defaultTimeout, 10);
  const timeoutMs = Number.isFinite(parsedTimeout)
    ? Math.min(Math.max(parsedTimeout, 5000), 90000)
    : 65000;
  const headers = {
    "Content-Type": "application/json",
  };
  if (mlApiKey) {
    headers["X-ML-API-Key"] = mlApiKey;
  }

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (fetchErr) {
    if (fetchErr?.name === "TimeoutError" || fetchErr?.name === "AbortError") {
      throw new Error(
        `ML inference request timed out after ${Math.round(timeoutMs / 1000)}s (free-tier cold starts can take 30-60s). Please retry shortly.`
      );
    }
    throw fetchErr;
  }

  if (!response.ok) {
    let errorMessage = `ML service request failed with status ${response.status}`;
    try {
      const errorData = await response.json();
      if (errorData && typeof errorData === "object") {
        if (typeof errorData.detail === "string") {
          errorMessage = `ML service error: ${errorData.detail}`;
        } else if (Array.isArray(errorData.detail) && errorData.detail.length > 0) {
          const validationDetails = errorData.detail
            .map((err) => (err && err.msg ? `${err.loc ? err.loc.join(".") + ": " : ""}${err.msg}` : JSON.stringify(err)))
            .join("; ");
          errorMessage = `ML service validation error: ${validationDetails}`;
        } else if (errorData.message) {
          errorMessage = `ML service error: ${errorData.message}`;
        }
      }
    } catch {
      try {
        const textBody = await response.text();
        if (textBody) {
          errorMessage = `ML service error: ${textBody.slice(0, 200)}`;
        }
      } catch {
        // Fall back to default status-based error message
      }
    }

    throw new Error(errorMessage);
  }

  const data = await response.json();

  const prob = Number(data?.risk_probability);
  const score = Number(data?.viability_score);
  const allowedLevels = new Set(["LOW RISK", "MEDIUM RISK", "HIGH RISK"]);
  if (!Number.isFinite(prob) || prob < 0 || prob > 1) {
    throw new Error("ML service returned invalid out-of-bounds risk_probability.");
  }
  if (!Number.isInteger(score) || score < 0 || score > 100) {
    throw new Error("ML service returned invalid viability_score.");
  }
  if (!allowedLevels.has(String(data?.risk_level || ""))) {
    throw new Error("ML service returned unrecognized risk_level.");
  }

  return data;
}

/**
 * Queries the FastAPI /status endpoint to retrieve active model bundle metadata
 * and rollback readiness without blocking if the service is offline.
 */
export async function getFastApiStatus(options = {}) {
  const mlApiUrl = (process.env.ML_API_URL || "").trim();
  if (!mlApiUrl) {
    return { ready: false, error: "ML_API_URL environment variable is not configured." };
  }

  const endpoint = `${mlApiUrl.replace(/\/+$/, "")}/status`;
  const timeoutMs = options.timeoutMs || 4000;

  try {
    const res = await fetch(endpoint, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return { ready: false, error: `Status probe returned HTTP ${res.status}` };
    }
    const data = await res.json();
    return {
      ready: data?.status === "ready" && Boolean(data?.model_loaded),
      ...data,
    };
  } catch (err) {
    return { ready: false, error: err.message || "Failed to reach FastAPI /status." };
  }
}

/**
 * Checks the operational liveness and readiness of the FastAPI ML inference service.
 * Performs a safe, read-only GET /health probe.
 *
 * @param {Object} [options]
 * @param {number} [options.timeoutMs=5000] - Probe timeout in milliseconds.
 * @returns {Promise<{ healthy: boolean, status?: string, error?: string }>}
 */
export async function checkFastApiHealth(options = {}) {
  const mlApiUrl = (process.env.ML_API_URL || "").trim();
  if (!mlApiUrl) {
    return { healthy: false, error: "ML_API_URL environment variable is not configured." };
  }

  const endpoint = `${mlApiUrl.replace(/\/+$/, "")}/health`;
  const timeoutMs = options.timeoutMs || 5000;

  try {
    const res = await fetch(endpoint, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      return { healthy: false, error: `Health probe returned HTTP ${res.status}` };
    }

    const data = await res.json();
    return { healthy: data?.status === "ok", status: data?.status || "unknown" };
  } catch (err) {
    return { healthy: false, error: err.message || "Failed to reach FastAPI ML service." };
  }
}
