/**
 * Objective 6 Currency & FX Compatibility Policy for Early Funding Viability.
 *
 * MDCC Reference Dataset Reality:
 *   - 98.04% of MDCC campaigns are US GoFundMe campaigns in native USD without FX normalization.
 *   - `goal`, `log_goal`, and `donations_first_48h_amount` represent ~55% of XGBoost global SHAP magnitude.
 *   - Passing unscaled INR figures (e.g. INR 50,000) directly into a USD model (~USD 50,000) distorts predictions severely.
 *
 * Explicit Policy:
 *   - USD -> native 1.0 factor (still flagged with domain differences if platform != GoFundMe).
 *   - INR -> symmetrically converted using documented configured FX rate ONLY under explicit `fx_convert_with_disclosure`,
 *            preserving original INR values in PostgreSQL and emitting explicit domain-mismatch & FX warnings.
 *            Under `strict_usd_only`, INR is explicitly returned as `unsupported_currency`.
 *   - Other currencies -> rejected with `unsupported_currency`.
 */

import { getRuntimeSecurityPolicy, RUNTIME_MODES } from "../runtimeMode.js";

export const SUPPORTED_CAMPAIGN_CURRENCIES = new Set(["INR", "USD"]);

export function getCurrencyPolicyConfig() {
  const policyMode = String(process.env.ML_CURRENCY_POLICY || "fx_convert_with_disclosure").trim().toLowerCase();
  const hasExplicitRateEnv = Boolean(String(process.env.ML_INR_TO_USD_RATE || "").trim());
  const parsedRate = Number(process.env.ML_INR_TO_USD_RATE || 0.0118);
  const inrToUsdRate = Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : null;

  return {
    policyMode: policyMode === "strict_usd_only" ? "strict_usd_only" : "fx_convert_with_disclosure",
    hasExplicitRateEnv,
    inrToUsdRate,
    fxRateSource: String(
      process.env.ML_FX_RATE_SOURCE || "illustrative_academic_demo_inr_usd_fixed"
    ),
    fxRateAsOf: String(process.env.ML_FX_RATE_AS_OF || "2026-12-01"),
    isStaticIllustrativeRate: !hasExplicitRateEnv || Number(inrToUsdRate) === 0.0118,
  };
}

/**
 * Resolves currency conversion from a campaign's native currency into the MDCC model USD scale.
 * Note: The default static 0.0118 constant (~INR 84.75/USD as of 2026-12-01) is an illustrative
 * academic demonstration factor (not a live daily FX feed) and is restricted to sandbox or labeled
 * research demonstrations unless an explicit FX policy is configured.
 */
export function resolveCampaignCurrencyNormalization(
  campaignCurrency,
  explicitOverrideRate = null,
  options = {}
) {
  const { isResearchFixture = false } = options || {};
  const normalized = String(campaignCurrency || "").trim().toUpperCase();
  if (!normalized || !SUPPORTED_CAMPAIGN_CURRENCIES.has(normalized)) {
    return {
      supported: false,
      reasonCode: "unsupported_currency",
      originalCurrency: normalized || "MISSING",
      targetCurrency: "USD",
      exchangeRate: null,
      domainMismatch: true,
      warnings: [
        `Currency '${normalized || "MISSING"}' is unsupported by the MDCC USD benchmark schema.`,
      ],
      fxAudit: null,
    };
  }

  if (normalized === "USD") {
    return {
      supported: true,
      reasonCode: null,
      originalCurrency: "USD",
      targetCurrency: "USD",
      exchangeRate: 1.0,
      domainMismatch: false,
      warnings: [],
      fxAudit: {
        original_currency: "USD",
        model_input_currency: "USD",
        exchange_rate: 1.0,
        conversion_applied: false,
        fx_rate_source: "native_usd",
        fx_rate_as_of: null,
        is_demonstration_rate: false,
      },
    };
  }

  // INR campaign
  const cfg = getCurrencyPolicyConfig();
  const runtimePolicy = getRuntimeSecurityPolicy();
  const inDemoOrSandbox =
    Boolean(isResearchFixture) ||
    runtimePolicy.mode === RUNTIME_MODES.LOCAL_SANDBOX ||
    runtimePolicy.mode === RUNTIME_MODES.HOSTED_SANDBOX;
  const allowStaticProd =
    String(process.env.ML_ALLOW_STATIC_INR_RATE_IN_PRODUCTION || "").toLowerCase() === "true";

  if (cfg.policyMode === "strict_usd_only" && !explicitOverrideRate) {
    return {
      supported: false,
      reasonCode: "unsupported_currency",
      originalCurrency: "INR",
      targetCurrency: "USD",
      exchangeRate: null,
      domainMismatch: true,
      warnings: [
        "INR campaign rejected under strict_usd_only currency policy because MDCC training campaigns were predominantly USD.",
      ],
      fxAudit: null,
    };
  }

  if (!inDemoOrSandbox && !explicitOverrideRate && !allowStaticProd) {
    return {
      supported: false,
      reasonCode: "unsupported_currency",
      originalCurrency: "INR",
      targetCurrency: "USD",
      exchangeRate: null,
      domainMismatch: true,
      warnings: [
        "Illustrative INR->USD rate (0.0118 ref 2026-12-01) is restricted to sandbox & labeled research demonstrations; real production non-fixture INR campaigns fail closed.",
      ],
      fxAudit: null,
    };
  }

  const effectiveRate =
    explicitOverrideRate !== null && explicitOverrideRate !== undefined
      ? Number(explicitOverrideRate)
      : cfg.inrToUsdRate;

  if (!Number.isFinite(effectiveRate) || effectiveRate <= 0) {
    return {
      supported: false,
      reasonCode: "unsupported_currency",
      originalCurrency: "INR",
      targetCurrency: "USD",
      exchangeRate: null,
      domainMismatch: true,
      warnings: ["No valid positive INR-to-USD conversion rate configured; refusing to pass raw INR into USD model."],
      fxAudit: null,
    };
  }

  const sourceLabel = explicitOverrideRate
    ? "explicit_caller_rate"
    : cfg.fxRateSource;

  return {
    supported: true,
    reasonCode: null,
    originalCurrency: "INR",
    targetCurrency: "USD",
    exchangeRate: effectiveRate,
    domainMismatch: true,
    warnings: [
      `Applied illustrative academic INR->USD reference factor (${effectiveRate} via ${sourceLabel}, ref date ${cfg.fxRateAsOf}; NOT a live FX market feed) symmetrically to funding_goal and 48h donations for research benchmark compatibility. Purchasing-power parity and Indian vs. US donor differences remain.`,
    ],
    fxAudit: {
      original_currency: "INR",
      model_input_currency: "USD",
      exchange_rate: effectiveRate,
      conversion_applied: true,
      fx_rate_source: sourceLabel,
      fx_rate_as_of: cfg.fxRateAsOf,
      is_demonstration_rate: true,
    },
  };
}

/**
 * Converts a single payment net amount from its payment currency into the campaign's native currency,
 * before symmetrical campaign->USD FX normalization. Returns null if currencies conflict incompatibly.
 */
export function convertPaymentToCampaignCurrency(netAmount, paymentCurrency, campaignCurrency, inrToUsdRate = 0.0118) {
  const payCur = String(paymentCurrency || "INR").trim().toUpperCase();
  const campCur = String(campaignCurrency || "INR").trim().toUpperCase();
  const amt = Number(netAmount) || 0;
  if (amt <= 0) return 0;

  if (payCur === campCur) return amt;

  if (!Number.isFinite(inrToUsdRate) || inrToUsdRate <= 0) return null;

  if (payCur === "INR" && campCur === "USD") {
    return Math.round(amt * inrToUsdRate * 100) / 100;
  }
  if (payCur === "USD" && campCur === "INR") {
    return Math.round((amt / inrToUsdRate) * 100) / 100;
  }
  return null;
}
