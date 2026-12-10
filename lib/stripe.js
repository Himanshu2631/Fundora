import Stripe from "stripe";

const secretKey = (process.env.STRIPE_SECRET_KEY || "").trim();
const isPlaceholder =
  !secretKey ||
  secretKey === "sk_test_placeholder" ||
  secretKey.includes("placeholder") ||
  secretKey.startsWith("sk_test_...") ||
  secretKey.startsWith("sk_...");

export const isProductionRuntime =
  process.env.VERCEL_ENV === "production" ||
  (process.env.NODE_ENV === "production" && process.env.ALLOW_STRIPE_MOCK !== "true");

export const isStripeConfigured = !isPlaceholder;

// Mock billing is strictly restricted to non-production dev/test environments.
// Missing Stripe keys in production fail closed rather than enabling mock mode.
export const isStripeMock =
  isPlaceholder &&
  !isProductionRuntime &&
  (process.env.NODE_ENV === "development" ||
    process.env.NODE_ENV === "test" ||
    process.env.ALLOW_STRIPE_MOCK === "true");

let stripeInstance = null;

if (isStripeConfigured) {
  stripeInstance = new Stripe(secretKey, {
    apiVersion: "2023-10-16",
    typescript: false,
  });
} else if (isStripeMock) {
  console.warn("⚠️ Stripe: Secret key missing/placeholder in dev/test. Running in Mock billing mode.");
} else {
  console.error("❌ Stripe: Secret key missing in production runtime. Billing endpoints will fail closed.");
}

export const stripe = stripeInstance;
