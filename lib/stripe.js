import Stripe from "stripe";
import { getRuntimeSecurityPolicy, getStripeSecretPrefix } from "./runtimeMode.js";

const secretKey = (process.env.STRIPE_SECRET_KEY || "").trim();
const keyPrefix = getStripeSecretPrefix();
const policy = getRuntimeSecurityPolicy();

export const isProductionRuntime = policy.mode === "real_production";

export const isStripeConfigured = keyPrefix !== "missing" && policy.valid;

// Mock billing is strictly restricted to local dev/test environments when Stripe key is missing.
// Never enabled in real_production or hosted_sandbox.
export const isStripeMock = policy.allowMockBilling;

let stripeInstance = null;

if (isStripeConfigured) {
  stripeInstance = new Stripe(secretKey, {
    apiVersion: "2023-10-16",
    typescript: false,
  });
} else if (!policy.valid && policy.validationError) {
  console.error(`❌ Stripe Runtime Guard Failed [${policy.mode}]: ${policy.validationError}`);
} else if (isStripeMock) {
  console.warn("⚠️ Stripe: Secret key missing/placeholder in local dev/test. Running in Mock billing mode.");
} else {
  console.error(`❌ Stripe: Secret key missing in ${policy.mode} runtime. Billing endpoints will fail closed.`);
}

export const stripe = stripeInstance;
