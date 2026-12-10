/**
 * Centralized subscription plan definitions (INR).
 * Single source of truth across checkout, webhook, billing, and admin analytics.
 */
export const SUBSCRIPTION_PLANS = {
  scout: {
    key: "scout",
    name: "Eco Scout",
    monthlyPrice: 499,
    yearlyPrice: 4788,
    yearlyMonthlyEquivalent: 399,
    scoreBonus: 10,
    multiplier: 1,
    monthlyPriceId: "price_scout_monthly",
    yearlyPriceId: "price_scout_yearly",
  },
  advocate: {
    key: "advocate",
    name: "Global Advocate",
    monthlyPrice: 1299,
    yearlyPrice: 11988,
    yearlyMonthlyEquivalent: 999,
    scoreBonus: 30,
    multiplier: 3,
    monthlyPriceId: "price_advocate_monthly",
    yearlyPriceId: "price_advocate_yearly",
  },
  builder: {
    key: "builder",
    name: "Legacy Builder",
    monthlyPrice: 4999,
    yearlyPrice: 47988,
    yearlyMonthlyEquivalent: 3999,
    scoreBonus: 150,
    multiplier: 10,
    monthlyPriceId: "price_builder_monthly",
    yearlyPriceId: "price_builder_yearly",
  },
};

export const PRICE_ID_MAP = {
  price_scout_monthly: { planKey: "scout", billingCycle: "monthly", amount: 499, name: "Eco Scout" },
  price_scout_yearly: { planKey: "scout", billingCycle: "yearly", amount: 4788, name: "Eco Scout" },
  price_advocate_monthly: { planKey: "advocate", billingCycle: "monthly", amount: 1299, name: "Global Advocate" },
  price_advocate_yearly: { planKey: "advocate", billingCycle: "yearly", amount: 11988, name: "Global Advocate" },
  price_builder_monthly: { planKey: "builder", billingCycle: "monthly", amount: 4999, name: "Legacy Builder" },
  price_builder_yearly: { planKey: "builder", billingCycle: "yearly", amount: 47988, name: "Legacy Builder" },
};

export const PLAN_MONTHLY_PRICES = {
  scout: 499,
  advocate: 1299,
  builder: 4999,
};

export const PLAN_LABELS = {
  scout: "Eco Scout",
  advocate: "Global Advocate",
  builder: "Legacy Builder",
};

/**
 * Resolves a Stripe or mock price ID into plan metadata.
 */
export function resolvePlanFromPriceId(priceId = "") {
  if (!priceId || typeof priceId !== "string") return null;
  if (PRICE_ID_MAP[priceId]) return PRICE_ID_MAP[priceId];

  // Support custom Stripe Price IDs configured via env if present
  const envMap = {};
  if (process.env.STRIPE_PRICE_SCOUT_MONTHLY) envMap[process.env.STRIPE_PRICE_SCOUT_MONTHLY] = PRICE_ID_MAP.price_scout_monthly;
  if (process.env.STRIPE_PRICE_SCOUT_YEARLY) envMap[process.env.STRIPE_PRICE_SCOUT_YEARLY] = PRICE_ID_MAP.price_scout_yearly;
  if (process.env.STRIPE_PRICE_ADVOCATE_MONTHLY) envMap[process.env.STRIPE_PRICE_ADVOCATE_MONTHLY] = PRICE_ID_MAP.price_advocate_monthly;
  if (process.env.STRIPE_PRICE_ADVOCATE_YEARLY) envMap[process.env.STRIPE_PRICE_ADVOCATE_YEARLY] = PRICE_ID_MAP.price_advocate_yearly;
  if (process.env.STRIPE_PRICE_BUILDER_MONTHLY) envMap[process.env.STRIPE_PRICE_BUILDER_MONTHLY] = PRICE_ID_MAP.price_builder_monthly;
  if (process.env.STRIPE_PRICE_BUILDER_YEARLY) envMap[process.env.STRIPE_PRICE_BUILDER_YEARLY] = PRICE_ID_MAP.price_builder_yearly;
  if (envMap[priceId]) return envMap[priceId];

  const lower = priceId.toLowerCase();
  const billingCycle = lower.includes("yearly") || lower.includes("annual") ? "yearly" : "monthly";
  if (lower.includes("builder")) {
    return {
      planKey: "builder",
      billingCycle,
      amount: billingCycle === "yearly" ? 47988 : 4999,
      name: "Legacy Builder",
    };
  }
  if (lower.includes("advocate")) {
    return {
      planKey: "advocate",
      billingCycle,
      amount: billingCycle === "yearly" ? 11988 : 1299,
      name: "Global Advocate",
    };
  }
  if (lower.includes("scout")) {
    return {
      planKey: "scout",
      billingCycle,
      amount: billingCycle === "yearly" ? 4788 : 499,
      name: "Eco Scout",
    };
  }
  return null;
}

/**
 * Resolves an incoming plan/price identifier strictly to a server-approved
 * Stripe Price ID configured via environment variables.
 * Prevents the browser from supplying arbitrary Stripe Price IDs.
 */
export function resolveStripeCheckoutPriceId(requestedPriceId = "") {
  const plan = resolvePlanFromPriceId(requestedPriceId);
  if (!plan) return null;

  const envVarByPlanCycle = {
    "scout:monthly": process.env.STRIPE_PRICE_SCOUT_MONTHLY,
    "scout:yearly": process.env.STRIPE_PRICE_SCOUT_YEARLY,
    "advocate:monthly": process.env.STRIPE_PRICE_ADVOCATE_MONTHLY,
    "advocate:yearly": process.env.STRIPE_PRICE_ADVOCATE_YEARLY,
    "builder:monthly": process.env.STRIPE_PRICE_BUILDER_MONTHLY,
    "builder:yearly": process.env.STRIPE_PRICE_BUILDER_YEARLY,
  };

  const configured = (envVarByPlanCycle[`${plan.planKey}:${plan.billingCycle}`] || "").trim();
  if (!configured || !configured.startsWith("price_")) {
    return null;
  }

  return {
    stripePriceId: configured,
    plan,
  };
}
