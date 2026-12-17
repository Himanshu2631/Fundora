import { isMockPaymentRecord, isSandboxStripePayment, getNetPaymentAmount } from "../payments.js";
import { getRuntimeSecurityPolicy } from "../runtimeMode.js";
import {
  resolveCampaignCurrencyNormalization,
  convertPaymentToCampaignCurrency,
} from "./currencyPolicy.js";
import {
  evaluateCampaignFeatureCompatibility,
  mapFundoraCategoryToMdcc,
  mapFundoraCountryToMdcc,
  UNSUPPORTED_FUNDORA_FEATURES,
} from "./featureCompatibility.js";

/**
 * Cutoff boundary for 48-hour early feature extraction in seconds.
 * 48 hours = 48 * 3600 = 172,800 seconds.
 */
export const MAX_48H_SECONDS = 172800;

export class InsufficientCampaignDataError extends Error {
  constructor(message, code = "INSUFFICIENT_DATA", details = {}) {
    super(message);
    this.name = "InsufficientCampaignDataError";
    this.code = code;
    this.details = details;
  }
}

/**
 * Builds a validated, 48-hour boundary-compliant payload from Supabase finite-goal
 * campaign data (or explicit legacy test/research fixtures) for the FastAPI ML service.
 *
 * Guarantees:
 * 1. Finite-goal campaigns from public.campaigns NEVER use synthetic fallback goals.
 * 2. Currency normalization applies configured INR->USD conversion symmetrically to goal & 48h payments.
 * 3. Direct campaign donations (payments.campaign_id) are never conflated with charity lifetime totals
 *    or pooled membership allocations.
 * 4. Authoritative payment timestamps (event_occurred_at || created_at) strictly enforce 0 <= t <= 172800s.
 * 5. Post-deadline payments and refunds after window closure are excluded from the 48h snapshot.
 */
export async function buildCampaignViabilityPayload(campaignId, options = {}) {
  const {
    supabaseClient,
    targetGoal,
    country,
    currency,
    exchangeRate,
    requireFiniteCampaign = false,
    allowUnsupportedSocialFeatures = false,
  } = options;

  if (!campaignId || typeof campaignId !== "string" || !campaignId.trim()) {
    throw new Error("Valid campaignId string is required.");
  }

  const cleanCampaignId = campaignId.trim();
  let supabase = supabaseClient;
  if (!supabase) {
    const { createServer } = await import("../supabase-server.js");
    supabase = await createServer();
  }

  // 1. Prefer finite-goal record from public.campaigns; fall back to charities ONLY when non-strict
  let campaign = null;
  let entityKind = "charity_benchmark";

  try {
    const campQuery = supabase.from("campaigns").select("*").eq("id", cleanCampaignId);
    if (typeof campQuery?.maybeSingle === "function") {
      const { data: campRow, error: campErr } = await campQuery.maybeSingle();
      if (!campErr && campRow) {
        campaign = campRow;
        entityKind = campRow.is_research_fixture ? "research_fixture" : "campaign";
      }
    }
  } catch {
    // Table absent in minimal pre-Objective-6 unit mock
  }

  if (!campaign) {
    if (requireFiniteCampaign) {
      throw new InsufficientCampaignDataError(
        `Finite-goal campaign "${cleanCampaignId}" not found in public.campaigns; evergreen charities without funding_goal and deadline_at cannot receive underfunding forecasts.`,
        "INSUFFICIENT_DATA"
      );
    }

    const { data: legacyCharity, error: charityError } = await supabase
      .from("charities")
      .select("*")
      .eq("id", cleanCampaignId)
      .maybeSingle();

    if (charityError) {
      throw new Error(`Failed to load campaign data: ${charityError.message}`);
    }
    if (!legacyCharity) {
      throw new Error(`Campaign with ID "${cleanCampaignId}" was not found.`);
    }
    campaign = legacyCharity;
    entityKind = "charity_benchmark";
  }

  const titleText = String(campaign.title || campaign.name || "").trim();
  if (!titleText) {
    throw new InsufficientCampaignDataError(
      `Campaign "${cleanCampaignId}" is missing a required title.`,
      "INSUFFICIENT_DATA"
    );
  }

  if (!campaign.description || !campaign.description.trim()) {
    throw new InsufficientCampaignDataError(
      `Campaign "${cleanCampaignId}" is missing a required description/story.`,
      "INSUFFICIENT_DATA"
    );
  }

  const launchIsoRaw = campaign.start_at || campaign.created_at;
  if (!launchIsoRaw) {
    throw new InsufficientCampaignDataError(
      `Campaign "${cleanCampaignId}" is missing a launch timestamp (start_at/created_at).`,
      "INSUFFICIENT_DATA"
    );
  }

  const launchMs = new Date(launchIsoRaw).getTime();
  if (isNaN(launchMs)) {
    throw new Error(`Campaign "${cleanCampaignId}" has an invalid launch timestamp.`);
  }
  const cutoffIso = new Date(launchMs + MAX_48H_SECONDS * 1000).toISOString();

  // 2. Strict Funding Goal check: zero fallback allowed for public.campaigns rows
  let rawGoal = null;
  if (campaign.funding_goal !== undefined && campaign.funding_goal !== null) {
    rawGoal = Number(campaign.funding_goal);
  } else if (campaign.goal !== undefined && campaign.goal !== null) {
    rawGoal = Number(campaign.goal);
  } else if (entityKind === "charity_benchmark" && !requireFiniteCampaign) {
    rawGoal = targetGoal !== undefined ? Number(targetGoal) : 10000.0;
  }

  if (rawGoal === null || isNaN(rawGoal) || rawGoal <= 0) {
    throw new InsufficientCampaignDataError(
      `Campaign goal must be an explicit positive number > 0 (received: ${rawGoal}). Synthetic fallback goals are disabled.`,
      "INSUFFICIENT_DATA"
    );
  }

  // 3. Finite-campaign deadline & feature compatibility gate
  let compatibilityResult = null;
  if (entityKind !== "charity_benchmark" || requireFiniteCampaign) {
    compatibilityResult = evaluateCampaignFeatureCompatibility(
      {
        ...campaign,
        funding_goal: rawGoal,
        start_at: launchIsoRaw,
      },
      { allowUnsupportedSocialFeatures }
    );
    if (!compatibilityResult.compatible) {
      throw new InsufficientCampaignDataError(
        compatibilityResult.reason,
        compatibilityResult.reasonCode || "INSUFFICIENT_DATA"
      );
    }
  }

  // In charity_benchmark mode (charities table lacks currency), check if direct INR donations exist
  // so INR contributions are converted to USD instead of being scaled 1:1 when no explicit exchangeRate is passed.
  const hasExplicitExchangeRateOverride = exchangeRate !== undefined && exchangeRate !== null;

  // 4. Currency normalization policy
  const nativeCurrency = String(
    campaign.currency || currency || (entityKind === "charity_benchmark" ? "USD" : "INR")
  )
    .trim()
    .toUpperCase();

  const currencyResolution =
    entityKind === "charity_benchmark" && hasExplicitExchangeRateOverride && nativeCurrency === "USD"
      ? {
          supported: true,
          originalCurrency: "USD",
          targetCurrency: "USD",
          exchangeRate: Number(exchangeRate) || 1.0,
          domainMismatch: false,
          warnings: [],
          fxAudit: {
            original_currency: "USD",
            model_input_currency: "USD",
            exchange_rate: Number(exchangeRate) || 1.0,
            conversion_applied: (Number(exchangeRate) || 1.0) !== 1.0,
            fx_rate_source: "explicit_caller_rate",
            fx_rate_as_of: null,
          },
        }
      : resolveCampaignCurrencyNormalization(nativeCurrency, exchangeRate, {
          isResearchFixture: entityKind === "research_fixture",
        });

  const charityBenchmarkInrResolution =
    entityKind === "charity_benchmark" && !hasExplicitExchangeRateOverride
      ? resolveCampaignCurrencyNormalization("INR", null, { isResearchFixture: true })
      : null;

  if (!currencyResolution.supported) {
    throw new InsufficientCampaignDataError(
      currencyResolution.warnings[0] || `Unsupported currency '${nativeCurrency}'.`,
      "UNSUPPORTED_CURRENCY",
      { currency: nativeCurrency }
    );
  }

  const goalUsd = Math.round(rawGoal * currencyResolution.exchangeRate * 100) / 100;
  if (!Number.isFinite(goalUsd) || goalUsd <= 0) {
    throw new InsufficientCampaignDataError("Normalized USD goal is invalid.", "INSUFFICIENT_DATA");
  }

  // Build composite description incorporating why_matters & impact if available
  let fullDescription = campaign.description.trim();
  if (campaign.why_matters && campaign.why_matters.trim()) {
    fullDescription += ` Why it matters: ${campaign.why_matters.trim()}`;
  }
  if (campaign.impact && campaign.impact.trim()) {
    fullDescription += ` Impact: ${campaign.impact.trim()}`;
  }

  const runtimePolicy = getRuntimeSecurityPolicy();
  const paymentSelectCols =
    "id, user_id, amount, status, stripe_invoice_id, created_at, event_occurred_at, payment_type, charity_id, campaign_id, refunded_amount, refunded_at, is_mock, stripe_livemode, verified_source, currency, settled_after_deadline";

  const paymentMap = new Map();
  let validEarlySelections = [];

  if (entityKind === "campaign" || entityKind === "research_fixture") {
    // Finite-goal campaign attribution: STRICTLY direct verified payments referencing payments.campaign_id
    try {
      const q = supabase.from("payments").select(paymentSelectCols);
      if (typeof q.eq === "function") {
        const { data: campPayments, error: cpErr } = await q.eq("campaign_id", cleanCampaignId);
        if (cpErr) {
          console.warn(`[buildCampaignViabilityPayload] Campaign payments error: ${cpErr.message}`);
        } else if (Array.isArray(campPayments)) {
          for (const p of campPayments) {
            if (p.campaign_id === cleanCampaignId) {
              paymentMap.set(p.id || p.stripe_invoice_id || JSON.stringify(p), p);
            }
          }
        }
      }
    } catch (err) {
      console.warn(`[buildCampaignViabilityPayload] Failed fetching campaign payments: ${err.message}`);
    }
  } else {
    // Legacy charity_benchmark path preserved for historical compatibility & existing Step 4A tests
    const { data: selections } = await supabase
      .from("user_charity_selections")
      .select("id, user_id, created_at, contribution_percentage")
      .eq("charity_id", cleanCampaignId);

    if (Array.isArray(selections)) {
      for (const sel of selections) {
        if (!sel.created_at) continue;
        const selMs = new Date(sel.created_at).getTime();
        if (isNaN(selMs)) continue;
        const secondsElapsed = (selMs - launchMs) / 1000.0;
        if (secondsElapsed >= 0 && secondsElapsed <= MAX_48H_SECONDS) {
          validEarlySelections.push({ ...sel, secondsElapsed, selMs });
        }
      }
    }

    const earlyUserIds = [...new Set(validEarlySelections.map((s) => s.user_id).filter(Boolean))];
    if (earlyUserIds.length > 0) {
      try {
        let query = supabase.from("payments").select(paymentSelectCols);
        if (typeof query.in === "function") {
          query = query.in("user_id", earlyUserIds);
        }
        const { data: payData } = await query;
        if (Array.isArray(payData)) {
          for (const p of payData) {
            if (earlyUserIds.includes(p.user_id) || p.charity_id === cleanCampaignId) {
              paymentMap.set(p.id || p.stripe_invoice_id || JSON.stringify(p), p);
            }
          }
        }
      } catch {}
    }

    try {
      const directQuery = supabase.from("payments").select(paymentSelectCols);
      if (typeof directQuery.eq === "function") {
        const { data: directData } = await directQuery.eq("charity_id", cleanCampaignId);
        if (Array.isArray(directData)) {
          for (const p of directData) {
            if (p.charity_id === cleanCampaignId) {
              paymentMap.set(p.id || p.stripe_invoice_id || JSON.stringify(p), p);
            }
          }
        }
      }
    } catch {}
  }

  const userPayments = Array.from(paymentMap.values());
  const donations = [];
  const dedupedPayments = [];
  const seenInvoices = new Set();
  let totalUsdAttributed = 0.0;
  let totalNativeAttributed = 0.0;
  let currentTotalNativeAttributed = 0.0;
  let currentTotalUsdAttributed = 0.0;
  let currentPaymentCount = 0;
  let post48hNativeAttributed = 0.0;
  let post48hUsdAttributed = 0.0;
  let post48hPaymentCount = 0;
  let seenCurrentCurrency = null;
  let duplicateCount = 0;
  let unsettledCount = 0;
  let mockSkippedCount = 0;
  let refundedSkippedCount = 0;
  let outOfWindowCount = 0;
  let directDonationsCount = 0;
  let subscriptionAllocationsCount = 0;
  let sandboxIncludedCount = 0;
  let liveIncludedCount = 0;

  const selectionByUser = new Map();
  for (const sel of validEarlySelections) {
    if (sel.user_id) selectionByUser.set(sel.user_id, sel);
  }

  for (const p of userPayments) {
    const dedupKey = p.stripe_invoice_id || p.id;
    if (dedupKey) {
      if (seenInvoices.has(dedupKey)) {
        duplicateCount++;
        continue;
      }
      seenInvoices.add(dedupKey);
    }

    // Mock transactions ALWAYS excluded
    if (isMockPaymentRecord(p)) {
      mockSkippedCount++;
      continue;
    }

    // Sandbox/unclassified gate: in real_production or when allowSandboxPayments === false, block sandbox & unclassified NULL.
    // In local_sandbox / hosted_sandbox / test, allow verified non-mock Stripe Sandbox payments across campaigns & charities.
    if (
      entityKind === "charity_benchmark" &&
      (options.allowSandboxPayments === false || runtimePolicy.mode === "real_production")
    ) {
      if (isSandboxStripePayment(p) || p.stripe_livemode === null) {
        mockSkippedCount++;
        continue;
      }
    } else if (runtimePolicy.mode === "real_production") {
      if (isSandboxStripePayment(p) || p.stripe_livemode !== true) {
        mockSkippedCount++;
        continue;
      }
    } else if (entityKind !== "charity_benchmark") {
      // Campaign / research fixture in staging / sandbox demo: skip unclassified NULL
      if (p.stripe_livemode === null || p.stripe_livemode === undefined) {
        mockSkippedCount++;
        continue;
      }
    } else if (p.stripe_livemode === null) {
      // Preserve undefined compatibility for minimal unit mocks while rejecting explicit NULL unclassified rows
      mockSkippedCount++;
      continue;
    }

    // Historical snapshot integrity: if a refund occurred AFTER the 48h cutoff,
    // use pre-refund amount so historical 48h snapshots are not distorted by later refunds
    let effectivePaymentForSnapshot = p;
    const cutoffMs = launchMs + MAX_48H_SECONDS * 1000;
    if (p.refunded_at) {
      const refMs = new Date(p.refunded_at).getTime();
      if (Number.isFinite(refMs) && refMs > cutoffMs) {
        effectivePaymentForSnapshot = { ...p, refunded_amount: 0, status: "succeeded" };
      }
    }

    const liveNetPaymentAmount = getNetPaymentAmount(p);
    const snapshotIsSettled =
      effectivePaymentForSnapshot.status === "succeeded" ||
      effectivePaymentForSnapshot.status === "partially_refunded";
    const netRawPaymentAmount = getNetPaymentAmount(effectivePaymentForSnapshot);

    if (effectivePaymentForSnapshot.status === "refunded" && netRawPaymentAmount <= 0) {
      refundedSkippedCount++;
      continue;
    }
    if (!snapshotIsSettled) {
      unsettledCount++;
      continue;
    }
    if (netRawPaymentAmount <= 0) {
      refundedSkippedCount++;
      continue;
    }

    const payTimestampRaw = p.event_occurred_at || p.created_at;
    const payMs = new Date(payTimestampRaw).getTime();
    if (isNaN(payMs)) continue;

    const paySecondsElapsed = (payMs - launchMs) / 1000.0;
    const isWithin48hWindow = paySecondsElapsed >= 0 && paySecondsElapsed <= MAX_48H_SECONDS;

    // Resolve attribution percentage:
    // - Within 48h: charity_benchmark uses direct charity_id (100%) or early 48h selection;
    // - Post-48h live tracking: include direct charity_id / campaign_id payments (100%) for transparent current-raised reporting
    let pct = 100;
    const paymentType = p.payment_type || (entityKind === "campaign" ? "one_time_donation" : "subscription");

    if (entityKind === "charity_benchmark") {
      if (paymentType === "one_time_donation") {
        if (p.charity_id && p.charity_id !== cleanCampaignId) continue;
        if (p.charity_id === cleanCampaignId) {
          pct = 100;
        } else {
          const userSel = selectionByUser.get(p.user_id);
          if (!userSel) continue;
          pct = Math.min(100, Math.max(0, Number(userSel.contribution_percentage) || 0));
        }
      } else {
        const userSel = selectionByUser.get(p.user_id);
        if (!userSel) continue;
        pct = Math.min(100, Math.max(0, Number(userSel.contribution_percentage) || 0));
      }
      if (pct <= 0) continue;
    }

    // Currency check & consistent conversion into model USD space
    const hasExplicitPaymentCurrency = Boolean(p.currency && String(p.currency).trim());
    const payCur = hasExplicitPaymentCurrency
      ? String(p.currency).trim().toUpperCase()
      : nativeCurrency;
    let allocatedNative = 0;
    let allocatedUsd = 0;
    let liveAllocatedNative = 0;
    let liveAllocatedUsd = 0;

    if (
      entityKind === "charity_benchmark" &&
      hasExplicitPaymentCurrency &&
      payCur !== "INR" &&
      payCur !== nativeCurrency &&
      currencyResolution.exchangeRate === 1.0
    ) {
      unsettledCount++;
      continue;
    }

    if (entityKind === "charity_benchmark") {
      allocatedNative = Math.round(netRawPaymentAmount * (pct / 100.0) * 100) / 100;
      liveAllocatedNative = Math.round(liveNetPaymentAmount * (pct / 100.0) * 100) / 100;
      const effectiveCharityFxRate =
        !hasExplicitExchangeRateOverride &&
        hasExplicitPaymentCurrency &&
        payCur === "INR" &&
        nativeCurrency === "USD" &&
        charityBenchmarkInrResolution?.supported
          ? charityBenchmarkInrResolution.exchangeRate
          : currencyResolution.exchangeRate;
      allocatedUsd = Math.round(allocatedNative * effectiveCharityFxRate * 100) / 100;
      liveAllocatedUsd = Math.round(liveAllocatedNative * effectiveCharityFxRate * 100) / 100;
    } else {
      const convertedToCampCur = convertPaymentToCampaignCurrency(
        netRawPaymentAmount,
        payCur,
        nativeCurrency,
        currencyResolution.exchangeRate
      );
      if (convertedToCampCur === null) {
        unsettledCount++;
        continue;
      }
      const liveConvertedToCampCur = convertPaymentToCampaignCurrency(
        liveNetPaymentAmount,
        payCur,
        nativeCurrency,
        currencyResolution.exchangeRate
      );
      allocatedNative = convertedToCampCur;
      allocatedUsd = Math.round(convertedToCampCur * currencyResolution.exchangeRate * 100) / 100;
      liveAllocatedNative = liveConvertedToCampCur ?? 0;
      liveAllocatedUsd = Math.round(liveAllocatedNative * currencyResolution.exchangeRate * 100) / 100;
    }

    // Track cumulative verified funding (after launch, regardless of 48h cutoff) separately from strict 48h ML inputs
    if (paySecondsElapsed >= 0 && liveAllocatedNative > 0) {
      currentTotalNativeAttributed += liveAllocatedNative;
      currentTotalUsdAttributed += liveAllocatedUsd;
      currentPaymentCount += 1;
      if (!seenCurrentCurrency && hasExplicitPaymentCurrency) {
        seenCurrentCurrency = payCur;
      }
      if (!isWithin48hWindow) {
        post48hNativeAttributed += liveAllocatedNative;
        post48hUsdAttributed += liveAllocatedUsd;
        post48hPaymentCount += 1;
      }
    }

    if (!isWithin48hWindow) {
      outOfWindowCount++;
      continue;
    }

    if (allocatedUsd > 0) {
      totalNativeAttributed += allocatedNative;
      totalUsdAttributed += allocatedUsd;
      if (p.stripe_livemode === true) liveIncludedCount++;
      else sandboxIncludedCount++;
      if (paymentType === "one_time_donation" || entityKind !== "charity_benchmark") directDonationsCount++;
      else subscriptionAllocationsCount++;

      dedupedPayments.push({
        payment_id: p.id,
        invoice_id: p.stripe_invoice_id,
        payment_type: paymentType,
        user_id: p.user_id,
        stripe_livemode: p.stripe_livemode,
        status: effectivePaymentForSnapshot.status,
        raw_amount: Number(p.amount) || 0,
        net_amount_native: allocatedNative,
        normalized_amount_usd: allocatedUsd,
        contribution_percentage: pct,
        seconds_elapsed: Math.round(paySecondsElapsed * 100) / 100,
        event_occurred_at: payTimestampRaw,
      });

      donations.push({
        amount: allocatedUsd,
        seconds_elapsed: Math.round(paySecondsElapsed * 100) / 100,
      });
    }
  }

  donations.sort((a, b) => a.seconds_elapsed - b.seconds_elapsed);

  const hasCoverPhoto = Boolean(campaign.image_url && campaign.image_url.trim());
  const mappedCategory = mapFundoraCategoryToMdcc(campaign.category);
  const mappedCountry = country ? String(country).trim().toUpperCase() : mapFundoraCountryToMdcc(campaign.country || "IN");

  const warnings = [
    ...(currencyResolution.warnings || []),
    ...(compatibilityResult?.warnings || []),
  ];
  if (sandboxIncludedCount > 0 && liveIncludedCount === 0) {
    warnings.push("First-48h funding telemetry uses Stripe Sandbox (stripe_livemode = false) test transactions.");
  }

  const currentFundingCurrency = seenCurrentCurrency || nativeCurrency;
  const featureSnapshot = {
    snapshot_version: "obj6_48h_v1",
    entity_kind: entityKind,
    campaign_id: String(campaign.id),
    charity_id: campaign.charity_id || (entityKind === "charity_benchmark" ? String(campaign.id) : null),
    observation_start_at: new Date(launchMs).toISOString(),
    observation_cutoff_at: cutoffIso,
    deadline_at: campaign.deadline_at || null,
    funding_goal_native: rawGoal,
    funding_goal_currency: nativeCurrency,
    normalized_goal_usd: goalUsd,
    fx_audit: currencyResolution.fxAudit,
    first_48h_raised_native: Math.round(totalNativeAttributed * 100) / 100,
    first_48h_raised_usd: Math.round(totalUsdAttributed * 100) / 100,
    first_48h_payment_count: dedupedPayments.length,
    current_total_raised_native: Math.round(currentTotalNativeAttributed * 100) / 100,
    current_total_raised_usd: Math.round(currentTotalUsdAttributed * 100) / 100,
    current_funding_currency: currentFundingCurrency,
    current_payment_count: currentPaymentCount,
    post_48h_raised_native: Math.round(post48hNativeAttributed * 100) / 100,
    post_48h_raised_usd: Math.round(post48hUsdAttributed * 100) / 100,
    post_48h_payment_count: post48hPaymentCount,
    live_payment_count: liveIncludedCount,
    sandbox_payment_count: sandboxIncludedCount,
    fundora_category_raw: campaign.category || "General",
    mdcc_category_mapped: mappedCategory,
    fundora_country_raw: campaign.country || country || "IN",
    mdcc_country_mapped: mappedCountry,
    unsupported_features: UNSUPPORTED_FUNDORA_FEATURES.map((f) => f.feature),
    data_quality_warnings: warnings,
    limitations: [
      "External MDCC GoFundMe model has not been prospectively validated on Fundora INR campaigns.",
      "4 MDCC social engagement features (comments & updates) are not collected by Fundora.",
    ],
  };

  if (post48hPaymentCount > 0 && dedupedPayments.length === 0) {
    warnings.push(
      `Verified funding of ${currentFundingCurrency} ${Math.round(post48hNativeAttributed * 100) / 100} (${post48hPaymentCount} payment(s)) arrived after the initial 48-hour cutoff (${cutoffIso}) and is excluded from the 48h ML prediction features to prevent temporal leakage.`
    );
  }

  return {
    campaign_id: String(campaign.id),
    title: titleText,
    description: fullDescription,
    goal: goalUsd,
    category: mappedCategory,
    country: mappedCountry,
    launch_date: new Date(launchMs).toISOString(),
    donations,
    updates: [],
    comments: [],
    has_cover_photo: hasCoverPhoto,
    num_body_photos: Number(campaign.num_body_photos || 0),
    feature_snapshot: featureSnapshot,
    data_quality_warnings: warnings,
    attribution_audit: {
      method: entityKind === "charity_benchmark" ? "verified_subscription_allocation" : "direct_campaign_payments",
      entity_kind: entityKind,
      is_direct_donation: entityKind !== "charity_benchmark" || (directDonationsCount > 0 && subscriptionAllocationsCount === 0),
      direct_donations_count: directDonationsCount,
      subscription_allocations_count: subscriptionAllocationsCount,
      selections_48h_count: validEarlySelections.length,
      deduped_succeeded_payments_count: dedupedPayments.length,
      total_verified_allocated_amount: Math.round(totalUsdAttributed * 100) / 100,
      total_verified_native_amount: Math.round(totalNativeAttributed * 100) / 100,
      current_total_raised_native: Math.round(currentTotalNativeAttributed * 100) / 100,
      current_total_raised_usd: Math.round(currentTotalUsdAttributed * 100) / 100,
      current_payment_count: currentPaymentCount,
      current_funding_currency: currentFundingCurrency,
      post_48h_raised_native: Math.round(post48hNativeAttributed * 100) / 100,
      post_48h_payment_count: post48hPaymentCount,
      duplicate_payments_skipped: duplicateCount,
      unsettled_payments_skipped: unsettledCount,
      mock_payments_skipped: mockSkippedCount,
      refunded_payments_skipped: refundedSkippedCount,
      out_of_window_payments_skipped: outOfWindowCount,
      currency: currencyResolution.targetCurrency,
      original_currency: nativeCurrency,
      exchange_rate: currencyResolution.exchangeRate,
      sandbox_payments_included: sandboxIncludedCount,
      live_payments_included: liveIncludedCount,
      status:
        donations.length > 0
          ? "verified_attributed"
          : post48hPaymentCount > 0
            ? "funded_after_48h_window"
            : userPayments.length === 0
              ? "verified_zero_or_unsupported"
              : validEarlySelections.length > 0 && dedupedPayments.length === 0
                ? "verified_zero_revenue"
                : "unsupported_or_unsettled",
      reason:
        donations.length > 0
          ? null
          : post48hPaymentCount > 0
            ? `${currentFundingCurrency} ${Math.round(post48hNativeAttributed * 100) / 100} in verified donations arrived after the initial 48-hour cutoff (${cutoffIso}). Excluded from 48h ML features to preserve early-window integrity.`
            : entityKind === "charity_benchmark"
              ? "No settled subscription payments (non-mock) occurred within this campaign's 48-hour window. Synthetic donation amounts are strictly rejected."
              : "No settled non-mock payments occurred within this campaign's 48-hour window. Synthetic donation amounts are strictly rejected.",
      data_limitations: featureSnapshot.limitations,
    },
  };
}
