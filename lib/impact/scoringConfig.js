/**
 * Centralized Impact Score Policy Configuration & Pure Calculation Helpers
 *
 * Calendar-Month Timezone Decision:
 * - Standardizes all monthly caps (100 pts/month total across 5 categories) to `Asia/Kolkata` (IST, UTC+05:30),
 *   matching Fundora's primary INR philanthropic operations.
 *
 * Theoretical vs Practical Cap Documentation:
 * - donation (max 30): 1 pt per ₹100 net verified one-time donation (achievable via ₹3,000+ net donations/month).
 * - recurring_giving (max 25): 5 pts per successful recurring billing cycle (theoretical cap 25 requires 5 cycles;
 *   a standard user with 1 active monthly plan completes 1 cycle/month = 5 pts realistically without artificial events).
 * - volunteering (max 20): 5 pts per admin/charity-verified volunteer hour (achievable via 4 verified hours/month).
 * - referral (max 15): 10 pts per qualifying referral; 1st awards 10 pts, 2nd receives 5 pts (partial cap), >=3rd awards 0 pts.
 * - sharing (max 10): 1 pt per unique verified campaign share link engagement/approval per month (max 10/month).
 */

export const SCORING_TIMEZONE = "Asia/Kolkata";
export const MONTHLY_TOTAL_CAP = 100;

export const IMPACT_CATEGORIES = {
  donation: {
    key: "donation",
    label: "Verified One-Time Donations",
    summaryColumn: "donation_points",
    inrPerPoint: 100,
    monthlyCap: 30,
    achievableMaxNote: "30/30 achievable via >= ₹3,000 net verified one-time donations.",
  },
  recurring_giving: {
    key: "recurring_giving",
    label: "Recurring Billing Cycles",
    summaryColumn: "recurring_points",
    pointsPerCycle: 5,
    monthlyCap: 25,
    achievableMaxNote: "Theoretical cap is 25 (5 cycles); single monthly plan realistically achieves 5 pts/month.",
  },
  volunteering: {
    key: "volunteering",
    label: "Verified Volunteering",
    summaryColumn: "volunteering_points",
    pointsPerHour: 5,
    minHours: 0.5,
    maxHoursPerSubmission: 12,
    monthlyCap: 20,
    achievableMaxNote: "20/20 achievable via 4 verified volunteer hours/month.",
  },
  referral: {
    key: "referral",
    label: "Qualifying Referrals",
    summaryColumn: "referral_points",
    pointsPerReferral: 10,
    monthlyCap: 15,
    achievableMaxNote: "1st referral = 10 pts, 2nd referral = 5 pts (partial cap) to hit 15/15.",
  },
  sharing: {
    key: "sharing",
    label: "Verified Campaign Sharing",
    summaryColumn: "sharing_points",
    pointsPerShare: 1,
    cooldownSeconds: 60,
    monthlyCap: 10,
    achievableMaxNote: "10/10 achievable via 10 unique verified campaign share engagements/month.",
  },
};

const DEFAULT_CURRENCY_TO_INR = {
  inr: 1,
  usd: 83.5,
  eur: 90.0,
  gbp: 105.0,
  sgd: 62.0,
  aud: 55.0,
  cad: 61.0,
};

export function getCurrencyToInrRates() {
  try {
    if (process.env.IMPACT_FX_RATES_JSON) {
      const parsed = JSON.parse(process.env.IMPACT_FX_RATES_JSON);
      if (parsed && typeof parsed === "object") {
        return { ...DEFAULT_CURRENCY_TO_INR, ...parsed };
      }
    }
  } catch {
    // Ignore malformed override and use defaults
  }
  return DEFAULT_CURRENCY_TO_INR;
}

export function convertToInr(amount, currency = "inr") {
  const numAmount = Number(amount);
  if (!Number.isFinite(numAmount) || numAmount < 0) {
    throw new Error(`Invalid payment amount for INR conversion: ${amount}`);
  }
  const normalizedCurrency = String(currency || "inr").trim().toLowerCase();
  const rates = getCurrencyToInrRates();
  const rate = rates[normalizedCurrency];

  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error(`Unsupported payment currency for Impact Score calculation: ${normalizedCurrency}`);
  }

  return Math.round(numAmount * rate * 100) / 100;
}

/**
 * Formats a timestamp or date into `YYYY-MM` using the Asia/Kolkata calendar timezone.
 */
export function getKolkataPeriodMonth(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid date for period_month calculation: ${dateInput}`);
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: SCORING_TIMEZONE,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(d);

  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  return `${year}-${month}`;
}

export function getKolkataDateString(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid date for Asia/Kolkata date string: ${dateInput}`);
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: SCORING_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);

  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  return `${year}-${month}-${day}`;
}

export function calculateOneTimeDonationPoints(amountInOriginCurrency, currency = "inr") {
  const amountInr = convertToInr(amountInOriginCurrency, currency);
  const rawPoints = Math.floor(amountInr / IMPACT_CATEGORIES.donation.inrPerPoint);
  return {
    amountInr,
    rawPoints: Math.max(0, rawPoints),
  };
}

export function calculateRecurringCyclePoints() {
  return IMPACT_CATEGORIES.recurring_giving.pointsPerCycle;
}

export function calculateVolunteerHoursPoints(hours) {
  const parsed = Number(hours);
  if (!Number.isFinite(parsed) || parsed < IMPACT_CATEGORIES.volunteering.minHours || parsed > IMPACT_CATEGORIES.volunteering.maxHoursPerSubmission) {
    throw new Error(
      `Volunteer hours must be between ${IMPACT_CATEGORIES.volunteering.minHours} and ${IMPACT_CATEGORIES.volunteering.maxHoursPerSubmission}.`
    );
  }
  return Math.floor(parsed * IMPACT_CATEGORIES.volunteering.pointsPerHour);
}

export function calculateReferralPoints() {
  return IMPACT_CATEGORIES.referral.pointsPerReferral;
}

export function calculateSharePoints() {
  return IMPACT_CATEGORIES.sharing.pointsPerShare;
}

export function applyMonthlyCap({ rawPoints, categoryUsed = 0, totalMonthUsed = 0, activityType }) {
  const catConfig = IMPACT_CATEGORIES[activityType];
  if (!catConfig) {
    throw new Error(`Unsupported Impact activityType: ${activityType}`);
  }
  const cleanRaw = Math.max(0, Math.floor(Number(rawPoints) || 0));
  const remainingCat = Math.max(0, catConfig.monthlyCap - Math.max(0, categoryUsed));
  const remainingTotal = Math.max(0, MONTHLY_TOTAL_CAP - Math.max(0, totalMonthUsed));
  const awarded = Math.min(cleanRaw, remainingCat, remainingTotal);

  return {
    awarded,
    rawPoints: cleanRaw,
    categoryCap: catConfig.monthlyCap,
    remainingCategoryAfter: Math.max(0, remainingCat - awarded),
    remainingMonthAfter: Math.max(0, remainingTotal - awarded),
    partialAward: awarded > 0 && awarded < cleanRaw,
    capReached: awarded === 0 && cleanRaw > 0,
  };
}
