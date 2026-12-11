/**
 * Centralized Runtime Mode Classifier & Guard Policy.
 * Explicitly separates:
 *   1. local_sandbox     — local dev/test against Fundora-Staging + Stripe test/mock
 *   2. hosted_sandbox    — deployed Vercel academic showcase against Fundora-Staging + Stripe Sandbox ONLY
 *   3. real_production   — real-money production requiring sk_live_ & stripe_livemode === true
 */

export const RUNTIME_MODES = {
  LOCAL_SANDBOX: "local_sandbox",
  HOSTED_SANDBOX: "hosted_sandbox",
  REAL_PRODUCTION: "real_production",
};

export function getStripeSecretPrefix() {
  const key = String(process.env.STRIPE_SECRET_KEY || "").trim();
  if (!key || key === "sk_test_placeholder" || key.includes("placeholder") || key.startsWith("sk_test_...")) {
    return "missing";
  }
  if (key.startsWith("sk_live_")) return "sk_live_";
  if (key.startsWith("sk_test_")) return "sk_test_";
  return "other";
}

export function getFundoraRuntimeMode() {
  const explicitMode = String(process.env.FUNDORA_RUNTIME_MODE || "").trim().toLowerCase();
  const isHostedFlag = String(process.env.FUNDORA_HOSTED_SANDBOX || "").trim().toLowerCase() === "true";

  if (explicitMode === RUNTIME_MODES.HOSTED_SANDBOX || isHostedFlag) {
    return RUNTIME_MODES.HOSTED_SANDBOX;
  }
  if (explicitMode === RUNTIME_MODES.REAL_PRODUCTION) {
    return RUNTIME_MODES.REAL_PRODUCTION;
  }
  if (explicitMode === RUNTIME_MODES.LOCAL_SANDBOX) {
    return RUNTIME_MODES.LOCAL_SANDBOX;
  }

  const keyType = getStripeSecretPrefix();
  if (keyType === "sk_live_") {
    return RUNTIME_MODES.REAL_PRODUCTION;
  }

  if (process.env.VERCEL_ENV === "production") {
    return RUNTIME_MODES.REAL_PRODUCTION;
  }

  return RUNTIME_MODES.LOCAL_SANDBOX;
}

export function getRuntimeSecurityPolicy() {
  const mode = getFundoraRuntimeMode();
  const keyType = getStripeSecretPrefix();
  const supabaseUrl = String(process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const isStagingDb = supabaseUrl.includes("wdaergsaridjapfqxrdh");

  if (mode === RUNTIME_MODES.REAL_PRODUCTION) {
    const valid = keyType === "sk_live_";
    return {
      mode,
      valid,
      validationError: valid ? null : "Real production requires an sk_live_ Stripe key.",
      allowMockBilling: false,
      allowSandboxWebhooks: false,
      allowLiveWebhooks: true,
      allowSandboxImpactPoints: false,
      allowRealFinancialSettlement: true,
      requireStripeLivemodeForFinancialTotals: true,
      requireMlApiKey: true,
      forceMockEmail: false,
      isStagingDb,
    };
  }

  if (mode === RUNTIME_MODES.HOSTED_SANDBOX) {
    // Hosted academic sandbox MUST NEVER accept live Stripe keys or live money events.
    const valid = keyType === "sk_test_";
    return {
      mode,
      valid,
      validationError: valid
        ? null
        : "Hosted sandbox mode requires Stripe test credentials (sk_test_*) and rejects sk_live_* keys.",
      allowMockBilling: false,
      allowSandboxWebhooks: true,
      allowLiveWebhooks: false,
      allowSandboxImpactPoints: true,
      allowRealFinancialSettlement: false,
      requireStripeLivemodeForFinancialTotals: true,
      requireMlApiKey: true,
      forceMockEmail: true,
      isStagingDb,
    };
  }

  // local_sandbox
  const allowMock =
    keyType === "missing" &&
    process.env.VERCEL_ENV !== "production" &&
    (process.env.NODE_ENV === "development" ||
      process.env.NODE_ENV === "test" ||
      process.env.ALLOW_STRIPE_MOCK === "true");

  return {
    mode: RUNTIME_MODES.LOCAL_SANDBOX,
    valid: keyType !== "sk_live_",
    validationError: keyType === "sk_live_" ? "Live Stripe key is forbidden in local_sandbox mode." : null,
    allowMockBilling: allowMock,
    allowSandboxWebhooks: true,
    allowLiveWebhooks: false,
    allowSandboxImpactPoints: true,
    allowRealFinancialSettlement: false,
    requireStripeLivemodeForFinancialTotals: false,
    requireMlApiKey: String(process.env.ML_REQUIRE_API_KEY || "").toLowerCase() === "true",
    forceMockEmail: String(process.env.EMAIL_MOCK_MODE || "").toLowerCase() === "true" || process.env.NODE_ENV === "test",
    isStagingDb,
  };
}
