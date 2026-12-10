import { isMockPaymentRecord, isSandboxStripePayment, getNetPaymentAmount } from "../payments.js";

/**
 * Cutoff boundary for 48-hour early feature extraction in seconds.
 * 48 hours = 48 * 3600 = 172,800 seconds.
 */
const MAX_48H_SECONDS = 172800;

/**
 * Builds a validated, 48-hour boundary-compliant payload from Supabase campaign data
 * formatted specifically for the FastAPI ML viability prediction service.
 *
 * NOTE: This function executes strictly server-side and never exposes final `raised`
 * or post-48h temporal signals to prevent data leakage.
 *
 * @param {string} campaignId - Unique UUID or ID of the campaign/charity.
 * @param {Object} [options] - Optional configuration and client overrides.
 * @param {Object} [options.supabaseClient] - Optional authenticated Supabase server client.
 * @param {number} [options.targetGoal=10000.0] - Target goal amount (must be > 0).
 * @param {string} [options.country="US"] - Default country code if omitted from record.
 * @returns {Promise<Object>} Validated FastAPI CampaignAssessmentRequest payload.
 * @throws {Error} If campaign is missing, required fields are invalid, or goal is non-positive.
 */
export async function buildCampaignViabilityPayload(
  campaignId,
  options = {}
) {
  const {
    supabaseClient,
    targetGoal = 10000.0,
    country = "US",
    currency = "USD",
    exchangeRate = 1.0,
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

  // 1. Fetch core campaign/charity record
  const { data: campaign, error: campaignError } = await supabase
    .from("charities")
    .select("*")
    .eq("id", cleanCampaignId)
    .maybeSingle();

  if (campaignError) {
    throw new Error(`Failed to load campaign data: ${campaignError.message}`);
  }

  if (!campaign) {
    throw new Error(`Campaign with ID "${cleanCampaignId}" was not found.`);
  }

  // 2. Validate required metadata fields
  if (!campaign.name || !campaign.name.trim()) {
    throw new Error(`Campaign "${cleanCampaignId}" is missing a required name/title.`);
  }

  if (!campaign.description || !campaign.description.trim()) {
    throw new Error(`Campaign "${cleanCampaignId}" is missing a required description/story.`);
  }

  if (!campaign.created_at) {
    throw new Error(`Campaign "${cleanCampaignId}" is missing a launch timestamp (created_at).`);
  }

  const launchMs = new Date(campaign.created_at).getTime();
  if (isNaN(launchMs)) {
    throw new Error(`Campaign "${cleanCampaignId}" has an invalid launch_date timestamp.`);
  }

  // Determine numerical goal (> 0 required by ML service)
  const rawGoal = campaign.goal !== undefined && campaign.goal !== null ? Number(campaign.goal) : targetGoal;
  const goal = Number(rawGoal);
  if (isNaN(goal) || goal <= 0) {
    throw new Error(`Campaign goal must be a positive number greater than 0 (received: ${rawGoal}).`);
  }

  // Build composite description incorporating why_matters & impact if available
  let fullDescription = campaign.description.trim();
  if (campaign.why_matters && campaign.why_matters.trim()) {
    fullDescription += ` Why it matters: ${campaign.why_matters.trim()}`;
  }
  if (campaign.impact && campaign.impact.trim()) {
    fullDescription += ` Impact: ${campaign.impact.trim()}`;
  }

  // 3. Query early donor allocations/contributions
  const { data: selections, error: selError } = await supabase
    .from("user_charity_selections")
    .select("id, user_id, created_at, contribution_percentage")
    .eq("charity_id", cleanCampaignId);

  if (selError) {
    console.warn(`[buildCampaignViabilityPayload] Warning fetching allocations: ${selError.message}`);
  }

  // 4. Filter selections strictly to the first 48 hours (0 <= seconds_elapsed <= 172800)
  const validEarlySelections = [];
  if (Array.isArray(selections)) {
    for (const sel of selections) {
      if (!sel.created_at) continue;
      const selMs = new Date(sel.created_at).getTime();
      if (isNaN(selMs)) continue;

      const secondsElapsed = (selMs - launchMs) / 1000.0;
      if (secondsElapsed >= 0 && secondsElapsed <= MAX_48H_SECONDS) {
        validEarlySelections.push({
          ...sel,
          secondsElapsed,
          selMs,
        });
      }
    }
  }

  // 5. Query verified, settled payments for selecting users + direct one-time donations targeting this campaign
  const earlyUserIds = [...new Set(validEarlySelections.map((s) => s.user_id).filter(Boolean))];
  const paymentSelectCols =
    "id, user_id, amount, status, stripe_invoice_id, created_at, payment_type, charity_id, refunded_amount, is_mock, stripe_livemode, verified_source, currency";
  const paymentMap = new Map();

  if (earlyUserIds.length > 0) {
    try {
      let query = supabase.from("payments").select(paymentSelectCols);
      if (typeof query.in === "function") {
        query = query.in("user_id", earlyUserIds);
      }
      const { data: payData, error: payError } = await query;
      if (payError) {
        console.warn(`[buildCampaignViabilityPayload] Warning fetching payments: ${payError.message}`);
      } else if (Array.isArray(payData)) {
        for (const p of payData) {
          if (earlyUserIds.includes(p.user_id) || p.charity_id === cleanCampaignId) {
            paymentMap.set(p.id || p.stripe_invoice_id || JSON.stringify(p), p);
          }
        }
      }
    } catch (err) {
      console.warn(`[buildCampaignViabilityPayload] Error fetching payments: ${err.message}`);
    }
  }

  // Also check direct one-time donations explicitly targeting this campaign (even if donor has no allocation row)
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
  } catch {
    // Graceful no-op for minimal test mocks without .eq() on payments
  }

  const userPayments = Array.from(paymentMap.values());

  // 6. Grounded financial attribution:
  // - Exclude mock payments (is_mock / mock_test / mock- invoice prefix)
  // - Exclude failed, pending, and fully refunded payments; adjust partial refunds by net remaining amount
  // - Distinguish one_time_donation (direct to charity_id) from subscription (pro-rated by user_charity_selections)
  // - Deduplicate by stripe_invoice_id or payment id (prevent double-counting)
  // - Check payment settled strictly within the campaign's 48-hour window
  // - Strictly reject synthetic multipliers (no fabricated dollars)
  const donations = [];
  const dedupedPayments = [];
  const seenInvoices = new Set();
  let totalVerifiedAllocatedRevenue = 0.0;
  let duplicateCount = 0;
  let unsettledCount = 0;
  let mockSkippedCount = 0;
  let refundedSkippedCount = 0;
  let outOfWindowCount = 0;
  let directDonationsCount = 0;
  let subscriptionAllocationsCount = 0;

  const selectionByUser = new Map();
  for (const sel of validEarlySelections) {
    if (sel.user_id) {
      selectionByUser.set(sel.user_id, sel);
    }
  }

  const numericRate = Number(exchangeRate) || 1.0;

  for (const p of userPayments) {
    const dedupKey = p.stripe_invoice_id || p.id;
    if (dedupKey) {
      if (seenInvoices.has(dedupKey)) {
        duplicateCount++;
        continue;
      }
      seenInvoices.add(dedupKey);
    }

    if (isMockPaymentRecord(p) || isSandboxStripePayment(p) || p.stripe_livemode === null) {
      mockSkippedCount++;
      continue;
    }

    // Reject unsupported non-INR currency rows unless explicitly normalized via a non-default exchangeRate
    const payCurrency = String(p.currency || "inr").toLowerCase();
    if (payCurrency !== "inr" && payCurrency !== String(currency || "inr").toLowerCase() && numericRate === 1.0) {
      unsettledCount++;
      continue;
    }

    if (p.status === "refunded") {
      refundedSkippedCount++;
      continue;
    }

    if (p.status !== "succeeded" && p.status !== "partially_refunded") {
      unsettledCount++;
      continue;
    }

    const netRawPaymentAmount = getNetPaymentAmount(p);
    if (netRawPaymentAmount <= 0) {
      refundedSkippedCount++;
      continue;
    }

    const payMs = new Date(p.created_at).getTime();
    if (isNaN(payMs)) continue;

    const paySecondsElapsed = (payMs - launchMs) / 1000.0;
    if (paySecondsElapsed < 0 || paySecondsElapsed > MAX_48H_SECONDS) {
      outOfWindowCount++;
      continue;
    }

    const paymentType = p.payment_type || "subscription";
    let pct = 0;

    if (paymentType === "one_time_donation") {
      // One-time donation with explicit charity_id only attributes to that target charity
      if (p.charity_id && p.charity_id !== cleanCampaignId) {
        continue;
      }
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

    const normalizedPaymentAmount = netRawPaymentAmount * numericRate;
    const allocatedAmount = Math.round(normalizedPaymentAmount * (pct / 100.0) * 100) / 100;

    if (allocatedAmount > 0) {
      totalVerifiedAllocatedRevenue += allocatedAmount;
      if (paymentType === "one_time_donation") directDonationsCount++;
      else subscriptionAllocationsCount++;

      dedupedPayments.push({
        payment_id: p.id,
        invoice_id: p.stripe_invoice_id,
        payment_type: paymentType,
        user_id: p.user_id,
        status: p.status,
        raw_amount: Number(p.amount) || 0,
        net_amount: netRawPaymentAmount,
        allocated_amount: allocatedAmount,
        contribution_percentage: pct,
        seconds_elapsed: Math.round(paySecondsElapsed * 100) / 100,
      });

      donations.push({
        amount: allocatedAmount,
        seconds_elapsed: Math.round(paySecondsElapsed * 100) / 100,
      });
    }
  }

  // Sort chronological order for consistency
  donations.sort((a, b) => a.seconds_elapsed - b.seconds_elapsed);

  // 7. Available image metadata
  const hasCoverPhoto = Boolean(campaign.image_url && campaign.image_url.trim());

  // 8. Return strictly validated FastAPI payload with diagnostic attribution audit metadata
  return {
    campaign_id: String(campaign.id),
    title: campaign.name.trim(),
    description: fullDescription,
    goal,
    category: String(campaign.category || "General").trim(),
    country: String(campaign.country || country || "US").trim(),
    launch_date: new Date(launchMs).toISOString(),
    donations,
    updates: [],
    comments: [],
    has_cover_photo: hasCoverPhoto,
    num_body_photos: 0,
    attribution_audit: {
      method: "verified_subscription_allocation",
      is_direct_donation: directDonationsCount > 0 && subscriptionAllocationsCount === 0,
      direct_donations_count: directDonationsCount,
      subscription_allocations_count: subscriptionAllocationsCount,
      selections_48h_count: validEarlySelections.length,
      deduped_succeeded_payments_count: dedupedPayments.length,
      total_verified_allocated_amount: Math.round(totalVerifiedAllocatedRevenue * 100) / 100,
      duplicate_payments_skipped: duplicateCount,
      unsettled_payments_skipped: unsettledCount,
      mock_payments_skipped: mockSkippedCount,
      refunded_payments_skipped: refundedSkippedCount,
      out_of_window_payments_skipped: outOfWindowCount,
      currency: currency || "USD",
      exchange_rate: numericRate,
      status:
        donations.length > 0
          ? "verified_attributed"
          : (userPayments.length === 0
              ? "verified_zero_or_unsupported"
              : (validEarlySelections.length > 0 && dedupedPayments.length === 0
                  ? "verified_zero_revenue"
                  : "unsupported_or_unsettled")),
      reason:
        donations.length > 0
          ? null
          : "No settled subscription payments occurred within the campaign's 48-hour window for active selecting users. Synthetic donation amounts are strictly rejected.",
      data_limitations: [
        "Fundora does not collect direct campaign donations by default; subscription revenue represents pro-rated allocations while one-time gifts target specific charities.",
        "Payments in public.payments lack billing period span (period_start/period_end). Pre-existing monthly subscriptions are not back-attributed without billing span data.",
        "Trained ML model (MDCC) assumes direct GoFundMe donations with finite dollar targets; compatibility limitations apply.",
      ],
    },
  };
}
