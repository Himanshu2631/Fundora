import {
  IMPACT_CATEGORIES,
  MONTHLY_TOTAL_CAP,
  SCORING_TIMEZONE,
  applyMonthlyCap,
  calculateOneTimeDonationPoints,
  calculateRecurringCyclePoints,
  calculateReferralPoints,
  calculateSharePoints,
  calculateVolunteerHoursPoints,
  getKolkataDateString,
  getKolkataPeriodMonth,
} from "../lib/impact/scoringConfig.js";
import {
  getNetPaymentAmount,
  isMockPaymentRecord,
  isSandboxStripePayment,
  isVerifiedRealPayment,
} from "../lib/payments.js";
import { getRuntimeSecurityPolicy } from "../lib/runtimeMode.js";

/**
 * Per-(userId:periodMonth) in-process mutex map used when executing fallback
 * transactional scoring on mock/non-RPC Supabase clients (mirrors Postgres FOR UPDATE lock).
 */
const userMonthLocks = new Map();

async function withUserMonthLock(lockKey, fn) {
  const prior = userMonthLocks.get(lockKey) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prior.then(() => gate);
  userMonthLocks.set(lockKey, chained);

  await prior;
  try {
    return await fn();
  } finally {
    release();
    if (userMonthLocks.get(lockKey) === chained) {
      userMonthLocks.delete(lockKey);
    }
  }
}

async function resolveSupabase(supabaseOverride) {
  if (supabaseOverride) return supabaseOverride;
  const { createAdminClient } = await import("../lib/supabase-admin.js");
  return createAdminClient();
}

function getCategorySummaryKey(activityType) {
  return IMPACT_CATEGORIES[activityType]?.summaryColumn || null;
}

async function recomputeFallbackTotals(supabase, userId, periodMonth) {
  const { data: allScores } = await supabase
    .from("scores")
    .select("*")
    .eq("user_id", userId);

  const validRows = (allScores || []).filter(
    (r) =>
      (r.activity_status === "active" || r.activity_status === "reversed" || !r.activity_status) &&
      (r.verification_status === "verified" || r.verification_status === "reversed" || !r.verification_status)
  );

  // Build map from ledger id -> original category so reversal rows reduce the right category
  const rowCategoryById = new Map();
  for (const r of validRows) {
    if (r.id && r.activity_type && r.activity_type !== "reversal") {
      rowCategoryById.set(r.id, r.activity_type);
    }
  }

  const sums = {
    donation_points: 0,
    recurring_points: 0,
    volunteering_points: 0,
    referral_points: 0,
    sharing_points: 0,
  };

  let allTimeTotal = 0;

  for (const r of validRows) {
    const pts = Number(r.points_awarded ?? r.score) || 0;
    allTimeTotal += pts;

    const rMonth = r.period_month || getKolkataPeriodMonth(r.created_at || r.score_date || new Date());
    if (rMonth !== periodMonth) continue;

    const cat = r.activity_type === "reversal"
      ? (rowCategoryById.get(r.reversal_of_id) || r.metadata?.original_activity_type)
      : r.activity_type;
    const col = getCategorySummaryKey(cat);
    if (col) {
      sums[col] += pts;
    }
  }

  sums.donation_points = Math.max(0, Math.min(30, sums.donation_points));
  sums.recurring_points = Math.max(0, Math.min(25, sums.recurring_points));
  sums.volunteering_points = Math.max(0, Math.min(20, sums.volunteering_points));
  sums.referral_points = Math.max(0, Math.min(15, sums.referral_points));
  sums.sharing_points = Math.max(0, Math.min(10, sums.sharing_points));
  const totalPoints = Math.min(
    MONTHLY_TOTAL_CAP,
    sums.donation_points +
    sums.recurring_points +
    sums.volunteering_points +
    sums.referral_points +
    sums.sharing_points
  );
  const clampedAllTime = Math.max(0, allTimeTotal);

  if (supabase.db?.impact_monthly_summaries || supabase._supportsMonthlySummaries !== false) {
    try {
      await supabase
        .from("impact_monthly_summaries")
        .upsert(
          {
            user_id: userId,
            period_month: periodMonth,
            ...sums,
            total_points: totalPoints,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id,period_month" }
        );
    } catch {
      // No-op if minimal test mock omits impact_monthly_summaries
    }
  }

  try {
    await supabase
      .from("profiles")
      .update({ impact_score_all_time: clampedAllTime })
      .eq("id", userId);
  } catch {
    // Graceful no-op
  }

  return {
    ...sums,
    total_points: totalPoints,
    all_time_total: clampedAllTime,
  };
}

/**
 * Core atomic award dispatcher.
 * Uses PostgreSQL `award_impact_points` RPC when available (atomic FOR UPDATE lock + idempotency_key),
 * and falls back cleanly with an in-process mutex when executing against in-memory test mocks.
 */
export async function awardImpactPoints(
  {
    userId,
    activityType,
    sourceReference,
    idempotencyKey,
    rawPoints,
    periodMonth,
    action,
    description,
    metadata = {},
  },
  { supabase: supabaseOverride } = {}
) {
  if (!userId) throw new Error("userId is required to award Impact Score points.");
  if (!IMPACT_CATEGORIES[activityType]) {
    throw new Error(`Invalid activityType: ${activityType}`);
  }
  if (!sourceReference || !String(sourceReference).trim()) {
    throw new Error("sourceReference is required for every Impact Score entry.");
  }

  const supabase = await resolveSupabase(supabaseOverride);
  const targetMonth = periodMonth || getKolkataPeriodMonth(new Date());
  const idemKey = idempotencyKey || `award:${sourceReference}`;
  const cleanRaw = Math.max(0, Math.floor(Number(rawPoints) || 0));

  if (typeof supabase.rpc === "function") {
    const { data, error } = await supabase.rpc("award_impact_points", {
      p_user_id: userId,
      p_activity_type: activityType,
      p_source_reference: sourceReference,
      p_idempotency_key: idemKey,
      p_raw_points: cleanRaw,
      p_period_month: targetMonth,
      p_action: action || activityType,
      p_description: description || IMPACT_CATEGORIES[activityType].label,
      p_metadata: metadata,
    });
    if (error) throw error;
    return data;
  }

  // In-memory fallback is strictly restricted to automated test environments.
  if (process.env.NODE_ENV !== "test") {
    throw new Error(
      "Impact scoring unavailable: atomic database scoring RPCs are required in non-test environments."
    );
  }

  // Fallback path for non-RPC test clients
  return withUserMonthLock(`${userId}:${targetMonth}`, async () => {
    const { data: existing } = await supabase
      .from("scores")
      .select("*")
      .eq("idempotency_key", idemKey)
      .maybeSingle();

    if (existing) {
      return {
        already_awarded: true,
        ledger_id: existing.id,
        points_awarded: existing.points_awarded ?? existing.score ?? 0,
        period_month: existing.period_month || targetMonth,
      };
    }

    const totals = await recomputeFallbackTotals(supabase, userId, targetMonth);
    const colKey = getCategorySummaryKey(activityType);
    const capEval = applyMonthlyCap({
      rawPoints: cleanRaw,
      categoryUsed: totals[colKey] || 0,
      totalMonthUsed: totals.total_points || 0,
      activityType,
    });

    const { data: inserted, error: insError } = await supabase
      .from("scores")
      .insert({
        user_id: userId,
        score: capEval.awarded,
        points_awarded: capEval.awarded,
        raw_points: cleanRaw,
        score_date: getKolkataDateString(new Date()),
        action: action || activityType,
        description: description || IMPACT_CATEGORIES[activityType].label,
        activity_type: activityType,
        source_reference: sourceReference,
        idempotency_key: idemKey,
        activity_status: "active",
        verification_status: "verified",
        period_month: targetMonth,
        metadata: {
          ...metadata,
          category_cap: capEval.categoryCap,
          partial_cap_applied: capEval.partialAward,
        },
        verified_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (insError) {
      if (insError.code === "23505" || String(insError.message || "").includes("duplicate key")) {
        const { data: dupRow } = await supabase
          .from("scores")
          .select("*")
          .eq("idempotency_key", idemKey)
          .maybeSingle();
        return {
          already_awarded: true,
          ledger_id: dupRow?.id || null,
          points_awarded: dupRow?.points_awarded ?? dupRow?.score ?? 0,
          period_month: targetMonth,
        };
      }
      throw insError;
    }

    const updatedTotals = await recomputeFallbackTotals(supabase, userId, targetMonth);
    return {
      already_awarded: false,
      ledger_id: inserted?.id || null,
      points_awarded: capEval.awarded,
      raw_points: cleanRaw,
      cap_reached: capEval.capReached,
      partial_award: capEval.partialAward,
      period_month: targetMonth,
      monthly_total: updatedTotals.total_points,
      all_time_total: updatedTotals.all_time_total,
    };
  });
}

/**
 * Core atomic reversal dispatcher (supports full and partial reversals idempotently).
 */
export async function reverseImpactPoints(
  {
    sourceReference,
    reversalIdempotencyKey,
    targetRemainingPoints = 0,
    reason = "Activity reversed or refunded",
    metadata = {},
  },
  { supabase: supabaseOverride } = {}
) {
  if (!sourceReference) throw new Error("sourceReference is required for reversal.");
  const supabase = await resolveSupabase(supabaseOverride);
  const revIdemKey = reversalIdempotencyKey || `rev:${sourceReference}:${targetRemainingPoints}`;

  if (typeof supabase.rpc === "function") {
    const { data, error } = await supabase.rpc("reverse_impact_points", {
      p_source_reference: sourceReference,
      p_reversal_idempotency_key: revIdemKey,
      p_target_remaining_points: Math.max(0, Math.floor(Number(targetRemainingPoints) || 0)),
      p_reason: reason,
      p_metadata: metadata,
    });
    if (error) throw error;
    return data;
  }

  // In-memory fallback is strictly restricted to automated test environments.
  if (process.env.NODE_ENV !== "test") {
    throw new Error(
      "Impact reversal unavailable: atomic database scoring RPCs are required in non-test environments."
    );
  }

  // Fallback path for non-RPC test clients
  const { data: existingRev } = await supabase
    .from("scores")
    .select("*")
    .eq("idempotency_key", revIdemKey)
    .maybeSingle();

  if (existingRev) {
    return {
      already_reversed: true,
      ledger_id: existingRev.id,
      points_reversed: Math.abs(existingRev.points_awarded ?? existingRev.score ?? 0),
      period_month: existingRev.period_month,
    };
  }

  const { data: sourceRows } = await supabase
    .from("scores")
    .select("*")
    .eq("source_reference", sourceReference);

  const orig = (sourceRows || []).find(
    (r) => r.activity_type !== "reversal" && (Number(r.points_awarded ?? r.score) || 0) > 0
  );

  if (!orig) {
    return { already_reversed: false, not_found: true, points_reversed: 0 };
  }

  const periodMonth = orig.period_month || getKolkataPeriodMonth(orig.created_at || new Date());

  return withUserMonthLock(`${orig.user_id}:${periodMonth}`, async () => {
    const { data: revRows } = await supabase
      .from("scores")
      .select("*")
      .eq("reversal_of_id", orig.id);

    const prevReversed = (revRows || []).reduce((sum, r) => {
      const val = Number(r.points_awarded ?? r.score) || 0;
      return val < 0 ? sum + Math.abs(val) : sum;
    }, 0);

    const origPts = Number(orig.points_awarded ?? orig.score) || 0;
    const currentNet = Math.max(0, origPts - prevReversed);
    const clampedTarget = Math.max(0, Math.min(origPts, Math.floor(Number(targetRemainingPoints) || 0)));
    const delta = Math.max(0, currentNet - clampedTarget);

    if (delta === 0) {
      return {
        already_reversed: false,
        no_op: true,
        points_reversed: 0,
        period_month: periodMonth,
      };
    }

    const { data: insertedRev, error: revErr } = await supabase
      .from("scores")
      .insert({
        user_id: orig.user_id,
        score: -delta,
        points_awarded: -delta,
        raw_points: 0,
        score_date: getKolkataDateString(new Date()),
        action: `reversal_${orig.activity_type}`,
        description: reason,
        activity_type: "reversal",
        source_reference: sourceReference,
        idempotency_key: revIdemKey,
        activity_status: "active",
        verification_status: "verified",
        period_month: periodMonth,
        reversal_of_id: orig.id,
        metadata: {
          ...metadata,
          original_activity_type: orig.activity_type,
          original_points_awarded: origPts,
          target_remaining_points: clampedTarget,
        },
        verified_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (revErr) throw revErr;

    if (clampedTarget === 0) {
      await supabase
        .from("scores")
        .update({ activity_status: "reversed", verification_status: "reversed" })
        .eq("id", orig.id);
    }

    const updatedTotals = await recomputeFallbackTotals(supabase, orig.user_id, periodMonth);
    return {
      already_reversed: false,
      ledger_id: insertedRev?.id || null,
      points_reversed: delta,
      remaining_source_points: clampedTarget,
      period_month: periodMonth,
      monthly_total: updatedTotals.total_points,
      all_time_total: updatedTotals.all_time_total,
    };
  });
}

/**
 * Awards Impact Score points for a verified real payment (one_time_donation or subscription).
 * Enforces all Objective 1 financial safety rules:
 * - Mock payments earn ZERO points.
 * - Failed, pending, and fully refunded payments earn ZERO points.
 * - Uses net payment amount converted explicitly to INR.
 * - Uses canonical `payment:<id>` source_reference and idempotency_key so a payment cannot
 *   be double-counted as both a one-time donation and a recurring cycle.
 */
export async function awardPaymentImpactPoints(payment, { supabase: supabaseOverride } = {}) {
  if (!payment || !payment.id || !payment.user_id) {
    return { eligible: false, points_awarded: 0, reason: "missing_payment" };
  }

  if (isMockPaymentRecord(payment)) {
    return { eligible: false, points_awarded: 0, reason: "mock_payment_excluded" };
  }

  const policy = getRuntimeSecurityPolicy();
  if (!policy.allowSandboxImpactPoints && isSandboxStripePayment(payment)) {
    return { eligible: false, points_awarded: 0, reason: "sandbox_payment_in_live_environment" };
  }

  if (!isVerifiedRealPayment(payment)) {
    return { eligible: false, points_awarded: 0, reason: "unverified_or_non_succeeded_payment" };
  }

  const netAmount = getNetPaymentAmount(payment);
  if (netAmount <= 0) {
    return { eligible: false, points_awarded: 0, reason: "zero_net_amount" };
  }

  const paymentType = payment.payment_type || "subscription";
  // Use authoritative billing/event timestamp before DB insertion created_at so delayed month-end webhooks credit the right Asia/Kolkata period
  const authoritativeTimestamp =
    payment.event_occurred_at || payment.billing_period_start || payment.created_at || new Date();
  const periodMonth = getKolkataPeriodMonth(authoritativeTimestamp);
  const sourceReference = `payment:${payment.id}`;
  const idempotencyKey = `award:payment:${payment.id}`;

  if (paymentType === "one_time_donation") {
    const { amountInr, rawPoints } = calculateOneTimeDonationPoints(netAmount, payment.currency || "inr");
    if (rawPoints <= 0) {
      return { eligible: false, points_awarded: 0, reason: "below_100_inr_threshold", amountInr };
    }

    const res = await awardImpactPoints(
      {
        userId: payment.user_id,
        activityType: "donation",
        sourceReference,
        idempotencyKey,
        rawPoints,
        periodMonth,
        action: "verified_one_time_donation",
        description: `Verified One-Time Donation (₹${amountInr.toFixed(0)} net)`,
        metadata: {
          payment_id: payment.id,
          stripe_invoice_id: payment.stripe_invoice_id || null,
          currency: payment.currency || "inr",
          net_amount: netAmount,
          converted_inr: amountInr,
        },
      },
      { supabase: supabaseOverride }
    );
    return { eligible: true, ...res };
  }

  if (paymentType === "subscription") {
    const rawPoints = calculateRecurringCyclePoints();
    const res = await awardImpactPoints(
      {
        userId: payment.user_id,
        activityType: "recurring_giving",
        sourceReference,
        idempotencyKey,
        rawPoints,
        periodMonth,
        action: "verified_recurring_cycle",
        description: "Verified Recurring Membership Billing Cycle",
        metadata: {
          payment_id: payment.id,
          stripe_invoice_id: payment.stripe_invoice_id || null,
          stripe_subscription_id: payment.stripe_subscription_id || null,
          currency: payment.currency || "inr",
          net_amount: netAmount,
        },
      },
      { supabase: supabaseOverride }
    );
    return { eligible: true, ...res };
  }

  return { eligible: false, points_awarded: 0, reason: `unsupported_payment_type:${paymentType}` };
}

/**
 * Reconciles refunds against previously awarded payment Impact Score points AND
 * reverses any referral reward triggered by a fully refunded qualifying payment.
 */
export async function reconcilePaymentRefundImpact(payment, { supabase: supabaseOverride } = {}) {
  if (!payment || !payment.id || isMockPaymentRecord(payment)) {
    return { reconciled: false, points_reversed: 0 };
  }

  const supabase = await resolveSupabase(supabaseOverride);
  const sourceReference = `payment:${payment.id}`;
  const grossAmount = Number(payment.amount) || 0;
  const refundedAmount = Number(payment.refunded_amount) || 0;
  const netRemaining = getNetPaymentAmount(payment);

  let targetRemainingPoints = 0;

  if (payment.status !== "refunded" && netRemaining > 0 && grossAmount > 0) {
    if ((payment.payment_type || "subscription") === "one_time_donation") {
      const { rawPoints } = calculateOneTimeDonationPoints(netRemaining, payment.currency || "inr");
      targetRemainingPoints = rawPoints;
    } else {
      // Proportional adjustment on partial refund for recurring cycle
      const { data: origRows } = await supabase
        .from("scores")
        .select("*")
        .eq("source_reference", sourceReference);
      const orig = (origRows || []).find((r) => r.activity_type !== "reversal" && (r.points_awarded ?? r.score) > 0);
      const origPts = orig ? Number(orig.points_awarded ?? orig.score) : calculateRecurringCyclePoints();
      targetRemainingPoints = Math.floor(origPts * (netRemaining / grossAmount));
    }
  }

  const reversalResult = await reverseImpactPoints(
    {
      sourceReference,
      reversalIdempotencyKey: `rev:payment:${payment.id}:${Math.round(refundedAmount * 100)}`,
      targetRemainingPoints,
      reason:
        targetRemainingPoints === 0
          ? `Full refund reversal for payment ${payment.stripe_invoice_id || payment.id}`
          : `Partial refund adjustment (-₹${refundedAmount}) for payment ${payment.stripe_invoice_id || payment.id}`,
      metadata: {
        payment_id: payment.id,
        refunded_amount: refundedAmount,
        net_remaining: netRemaining,
      },
    },
    { supabase }
  );

  // If payment was fully refunded and triggered a referral award, reverse referral points too
  let referralReversal = null;
  if (payment.status === "refunded" || netRemaining <= 0) {
    const { data: linkedReferrals } = await supabase
      .from("referrals")
      .select("*")
      .eq("qualifying_payment_id", payment.id);

    const ref = (linkedReferrals || []).find((r) => r.status === "rewarded" || r.status === "qualified");
    if (ref) {
      referralReversal = await reverseImpactPoints(
        {
          sourceReference: `referral:${ref.id}`,
          reversalIdempotencyKey: `rev:referral:${ref.id}:payment:${payment.id}`,
          targetRemainingPoints: 0,
          reason: "Qualifying referral payment was fully refunded",
          metadata: { referral_id: ref.id, payment_id: payment.id },
        },
        { supabase }
      );
      await supabase
        .from("referrals")
        .update({ status: "reversed", rejection_reason: "Qualifying payment refunded" })
        .eq("id", ref.id);
    }
  }

  return {
    reconciled: true,
    ...reversalResult,
    referralReversal,
  };
}

/**
 * Qualifies and awards referral points when a referred user completes their FIRST
 * verified real payment (non-mock, succeeded, net > 0).
 */
export async function qualifyAndRewardReferralForPayment(payment, { supabase: supabaseOverride } = {}) {
  if (!payment || !payment.id || !payment.user_id) return null;
  if (!isVerifiedRealPayment(payment)) return null;

  const refPolicy = getRuntimeSecurityPolicy();
  if (!refPolicy.allowSandboxImpactPoints && isSandboxStripePayment(payment)) {
    return null;
  }

  const supabase = await resolveSupabase(supabaseOverride);
  const { data: referral } = await supabase
    .from("referrals")
    .select("*")
    .eq("referred_user_id", payment.user_id)
    .maybeSingle();

  if (!referral || referral.status !== "pending") {
    return null;
  }

  if (referral.referrer_id === referral.referred_user_id) {
    await supabase
      .from("referrals")
      .update({ status: "rejected", rejection_reason: "Self-referral is prohibited" })
      .eq("id", referral.id);
    return { rejected: true, reason: "self_referral" };
  }

  // Verify email mismatch as well to block basic multi-account same-email bypass
  const [{ data: referrerProfile }, { data: referredProfile }] = await Promise.all([
    supabase.from("profiles").select("id, email").eq("id", referral.referrer_id).maybeSingle(),
    supabase.from("profiles").select("id, email").eq("id", referral.referred_user_id).maybeSingle(),
  ]);

  if (
    referrerProfile?.email &&
    referredProfile?.email &&
    referrerProfile.email.trim().toLowerCase() === referredProfile.email.trim().toLowerCase()
  ) {
    await supabase
      .from("referrals")
      .update({ status: "rejected", rejection_reason: "Matching account email" })
      .eq("id", referral.id);
    return { rejected: true, reason: "matching_email" };
  }

  const nowIso = new Date().toISOString();
  const periodMonth = getKolkataPeriodMonth(
    payment.event_occurred_at || payment.billing_period_start || payment.created_at || nowIso
  );

  const awardRes = await awardImpactPoints(
    {
      userId: referral.referrer_id,
      activityType: "referral",
      sourceReference: `referral:${referral.id}`,
      idempotencyKey: `award:referral:${referral.id}`,
      rawPoints: calculateReferralPoints(),
      periodMonth,
      action: "verified_referral",
      description: "Qualifying Referred Donor Verified Payment",
      metadata: {
        referral_id: referral.id,
        referred_user_id: referral.referred_user_id,
        qualifying_payment_id: payment.id,
      },
    },
    { supabase }
  );

  await supabase
    .from("referrals")
    .update({
      status: "rewarded",
      qualifying_payment_id: payment.id,
      qualified_at: nowIso,
      rewarded_at: nowIso,
    })
    .eq("id", referral.id);

  return { rewarded: true, referralId: referral.id, ...awardRes };
}

/**
 * Admin/authorized-verifier approval or revocation of volunteering submission.
 */
export async function reviewVolunteerSubmission(
  submissionId,
  reviewerId,
  { action, approvedHours, reviewNotes } = {},
  { supabase: supabaseOverride } = {}
) {
  if (!submissionId || !reviewerId) {
    throw new Error("submissionId and reviewerId are required.");
  }
  const supabase = await resolveSupabase(supabaseOverride);

  const { data: sub, error: fetchErr } = await supabase
    .from("volunteer_submissions")
    .select("*")
    .eq("id", submissionId)
    .maybeSingle();

  if (fetchErr) throw fetchErr;
  if (!sub) {
    const err = new Error("Volunteer submission not found.");
    err.statusCode = 404;
    throw err;
  }

  if (action === "approve") {
    if (sub.status === "approved") {
      const err = new Error("Submission is already approved.");
      err.statusCode = 409;
      throw err;
    }
    const finalHours = approvedHours !== undefined && approvedHours !== null ? Number(approvedHours) : Number(sub.hours);
    const rawPoints = calculateVolunteerHoursPoints(finalHours);
    const nowIso = new Date().toISOString();

    const { data: updated, error: updErr } = await supabase
      .from("volunteer_submissions")
      .update({
        status: "approved",
        approved_hours: finalHours,
        reviewed_by: reviewerId,
        review_notes: reviewNotes ? String(reviewNotes).trim().slice(0, 500) : null,
        verified_at: nowIso,
      })
      .eq("id", sub.id)
      .select()
      .single();

    if (updErr) throw updErr;

    const awardResult = await awardImpactPoints(
      {
        userId: sub.user_id,
        activityType: "volunteering",
        sourceReference: `volunteer:${sub.id}`,
        idempotencyKey: `award:volunteer:${sub.id}`,
        rawPoints,
        periodMonth: sub.period_month || getKolkataPeriodMonth(sub.activity_date || nowIso),
        action: "verified_volunteering",
        description: `Verified Volunteering (${finalHours} hr${finalHours === 1 ? "" : "s"})`,
        metadata: {
          submission_id: sub.id,
          charity_id: sub.charity_id,
          approved_hours: finalHours,
          reviewed_by: reviewerId,
        },
      },
      { supabase }
    );

    return { submission: updated, awardResult };
  }

  if (action === "reject") {
    if (sub.status === "approved") {
      const err = new Error("Use 'revoke' to invalidate an already-approved submission.");
      err.statusCode = 400;
      throw err;
    }
    const { data: updated, error: updErr } = await supabase
      .from("volunteer_submissions")
      .update({
        status: "rejected",
        reviewed_by: reviewerId,
        review_notes: reviewNotes ? String(reviewNotes).trim().slice(0, 500) : "Rejected during verification.",
        verified_at: new Date().toISOString(),
      })
      .eq("id", sub.id)
      .select()
      .single();
    if (updErr) throw updErr;
    return { submission: updated };
  }

  if (action === "revoke") {
    if (sub.status !== "approved") {
      const err = new Error("Only approved volunteer submissions can be revoked.");
      err.statusCode = 400;
      throw err;
    }
    const { data: updated, error: updErr } = await supabase
      .from("volunteer_submissions")
      .update({
        status: "revoked",
        reviewed_by: reviewerId,
        review_notes: reviewNotes ? String(reviewNotes).trim().slice(0, 500) : "Approval revoked by administrator.",
      })
      .eq("id", sub.id)
      .select()
      .single();
    if (updErr) throw updErr;

    const reversalResult = await reverseImpactPoints(
      {
        sourceReference: `volunteer:${sub.id}`,
        reversalIdempotencyKey: `rev:volunteer:${sub.id}`,
        targetRemainingPoints: 0,
        reason: "Volunteering verification revoked by administrator",
        metadata: { submission_id: sub.id, reviewed_by: reviewerId },
      },
      { supabase }
    );

    return { submission: updated, reversalResult };
  }

  const err = new Error("Invalid volunteer review action. Expected approve, reject, or revoke.");
  err.statusCode = 400;
  throw err;
}

/**
 * Verifies a tracked campaign share engagement from an external distinct visitor
 * (never self-click, strictly 1 verified share per user + campaign + Asia/Kolkata calendar month).
 */
export async function verifyCampaignShareVisit(
  { shareToken, visitorUserId = null, visitorFingerprint = null, ipHash = null },
  { supabase: supabaseOverride } = {}
) {
  if (!shareToken || typeof shareToken !== "string") {
    const err = new Error("shareToken is required.");
    err.statusCode = 400;
    throw err;
  }

  const supabase = await resolveSupabase(supabaseOverride);
  const { data: share, error: shareErr } = await supabase
    .from("campaign_shares")
    .select("*")
    .eq("share_token", shareToken.trim())
    .maybeSingle();

  if (shareErr) throw shareErr;
  if (!share) {
    const err = new Error("Share tracking link not found.");
    err.statusCode = 404;
    throw err;
  }

  if (visitorUserId && visitorUserId === share.user_id) {
    const err = new Error("Self-clicks on your own share link do not qualify for sharing verification.");
    err.statusCode = 400;
    throw err;
  }

  if (!visitorFingerprint && !ipHash && !visitorUserId) {
    const err = new Error("External visitor verification signal is required.");
    err.statusCode = 400;
    throw err;
  }

  if (share.status === "verified") {
    await supabase
      .from("campaign_shares")
      .update({ click_count: (Number(share.click_count) || 0) + 1 })
      .eq("id", share.id);
    return { share, alreadyVerified: true, awardResult: null };
  }

  if (share.status === "rejected") {
    const err = new Error("Share record was rejected.");
    err.statusCode = 400;
    throw err;
  }

  // Cooldown enforcement across user's verified shares (minimum 60s between verified share awards)
  const { data: userShares } = await supabase
    .from("campaign_shares")
    .select("id, verified_at, status")
    .eq("user_id", share.user_id);

  const nowMs = Date.now();
  const cooldownMs = IMPACT_CATEGORIES.sharing.cooldownSeconds * 1000;
  const recentVerified = (userShares || []).find(
    (s) => s.status === "verified" && s.verified_at && nowMs - new Date(s.verified_at).getTime() < cooldownMs
  );

  if (recentVerified) {
    const err = new Error("Share verification cooldown active. Please wait before verifying another campaign share.");
    err.statusCode = 429;
    throw err;
  }

  const nowIso = new Date().toISOString();
  const { data: updatedShare, error: updErr } = await supabase
    .from("campaign_shares")
    .update({
      status: "verified",
      visitor_fingerprint: visitorFingerprint || null,
      ip_hash: ipHash || null,
      click_count: (Number(share.click_count) || 0) + 1,
      verified_at: nowIso,
    })
    .eq("id", share.id)
    .select()
    .single();

  if (updErr) throw updErr;

  const awardResult = await awardImpactPoints(
    {
      userId: share.user_id,
      activityType: "sharing",
      sourceReference: `share:${share.id}`,
      idempotencyKey: `award:share:${share.user_id}:${share.charity_id}:${share.period_month}`,
      rawPoints: calculateSharePoints(),
      periodMonth: share.period_month,
      action: "verified_campaign_share",
      description: "Verified Unique Campaign Share Engagement",
      metadata: {
        share_id: share.id,
        charity_id: share.charity_id,
        channel: share.channel,
      },
    },
    { supabase }
  );

  return { share: updatedShare, alreadyVerified: false, awardResult };
}

/**
 * Fetches user's monthly breakdown, remaining category allowances, all-time total, and activity ledger.
 */
export async function getUserImpactSummary(
  userId,
  periodMonth = getKolkataPeriodMonth(new Date()),
  { supabase: supabaseOverride } = {}
) {
  const supabase = await resolveSupabase(supabaseOverride);

  const [scoresRes, summaryRes, profileRes, volRes, refRes, shareRes, subRes, payRes] = await Promise.all([
    supabase.from("scores").select("*").eq("user_id", userId).order("created_at", { ascending: false }),
    supabase.from("impact_monthly_summaries").select("*").eq("user_id", userId).eq("period_month", periodMonth).maybeSingle(),
    supabase.from("profiles").select("id, impact_score_all_time, referral_code").eq("id", userId).maybeSingle(),
    supabase.from("volunteer_submissions").select("*").eq("user_id", userId).order("created_at", { ascending: false }),
    supabase.from("referrals").select("id, status, referral_code, qualified_at, rewarded_at, rejection_reason, created_at").eq("referrer_id", userId).order("created_at", { ascending: false }),
    supabase.from("campaign_shares").select("id, charity_id, channel, status, period_month, click_count, verified_at, created_at").eq("user_id", userId).order("created_at", { ascending: false }),
    supabase
      .from("subscriptions")
      .select("plan_type, status, renewal_date, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase.from("payments").select("id, amount, refunded_amount, currency, status, payment_type, is_mock, verified_source, stripe_invoice_id, created_at").eq("user_id", userId).order("created_at", { ascending: false }),
  ]);

  const firstErr =
    scoresRes?.error ||
    summaryRes?.error ||
    profileRes?.error ||
    volRes?.error ||
    refRes?.error ||
    shareRes?.error ||
    subRes?.error ||
    payRes?.error;
  if (firstErr) {
    throw firstErr;
  }

  const ledger = scoresRes.data || [];
  let summary = summaryRes.data;

  if (!summary) {
    if (typeof supabase.rpc === "function") {
      // Production DB without a summary row yet for this month reads cleanly as zero (no client-side synthetic write)
      summary = {
        user_id: userId,
        period_month: periodMonth,
        donation_points: 0,
        recurring_points: 0,
        volunteering_points: 0,
        referral_points: 0,
        sharing_points: 0,
        total_points: 0,
      };
    } else {
      const computed = await recomputeFallbackTotals(supabase, userId, periodMonth);
      summary = {
        user_id: userId,
        period_month: periodMonth,
        donation_points: computed.donation_points,
        recurring_points: computed.recurring_points,
        volunteering_points: computed.volunteering_points,
        referral_points: computed.referral_points,
        sharing_points: computed.sharing_points,
        total_points: computed.total_points,
      };
    }
  }

  const allTimeTotal =
    profileRes.data?.impact_score_all_time ??
    Math.max(
      0,
      ledger.reduce((sum, r) => sum + (Number(r.points_awarded ?? r.score) || 0), 0)
    );

  const breakdown = {
    donation: {
      points: summary.donation_points || 0,
      cap: IMPACT_CATEGORIES.donation.monthlyCap,
      remaining: Math.max(0, IMPACT_CATEGORIES.donation.monthlyCap - (summary.donation_points || 0)),
    },
    recurring_giving: {
      points: summary.recurring_points || 0,
      cap: IMPACT_CATEGORIES.recurring_giving.monthlyCap,
      remaining: Math.max(0, IMPACT_CATEGORIES.recurring_giving.monthlyCap - (summary.recurring_points || 0)),
    },
    volunteering: {
      points: summary.volunteering_points || 0,
      cap: IMPACT_CATEGORIES.volunteering.monthlyCap,
      remaining: Math.max(0, IMPACT_CATEGORIES.volunteering.monthlyCap - (summary.volunteering_points || 0)),
    },
    referral: {
      points: summary.referral_points || 0,
      cap: IMPACT_CATEGORIES.referral.monthlyCap,
      remaining: Math.max(0, IMPACT_CATEGORIES.referral.monthlyCap - (summary.referral_points || 0)),
    },
    sharing: {
      points: summary.sharing_points || 0,
      cap: IMPACT_CATEGORIES.sharing.monthlyCap,
      remaining: Math.max(0, IMPACT_CATEGORIES.sharing.monthlyCap - (summary.sharing_points || 0)),
    },
  };

  const payments = payRes.data || [];
  const qualifyingCyclesCount = payments.filter(
    (p) => (p.payment_type || "subscription") === "subscription" && isVerifiedRealPayment(p)
  ).length;

  return {
    timezone: SCORING_TIMEZONE,
    periodMonth,
    monthlyCap: MONTHLY_TOTAL_CAP,
    monthlyTotal: summary.total_points || 0,
    monthlyRemaining: Math.max(0, MONTHLY_TOTAL_CAP - (summary.total_points || 0)),
    allTimeTotal,
    referralCode: profileRes.data?.referral_code || null,
    breakdown,
    policy: {
      timezone: SCORING_TIMEZONE,
      monthlyTotalCap: MONTHLY_TOTAL_CAP,
      categories: IMPACT_CATEGORIES,
    },
    subscriptionSummary: {
      planType: subRes.data?.plan_type || null,
      status: subRes.data?.status || "inactive",
      renewalDate: subRes.data?.renewal_date || null,
      qualifyingCyclesCount,
    },
    volunteeringSubmissions: volRes.data || [],
    referralsSent: refRes.data || [],
    campaignShares: shareRes.data || [],
    ledger,
  };
}

/**
 * Privacy-safe leaderboard aggregation with competition tie-ranking (1, 1, 3) and pagination.
 * NEVER exposes emails, private ledger entries, or financial amounts.
 */
export async function getLeaderboardData(
  {
    scope = "monthly",
    periodMonth = getKolkataPeriodMonth(new Date()),
    viewerUserId = null,
    page = 1,
    pageSize = 20,
    limit,
  } = {},
  { supabase: supabaseOverride } = {}
) {
  const supabase = await resolveSupabase(supabaseOverride);
  const safePageSize = Math.min(100, Math.max(1, Number(limit || pageSize) || 20));
  const safePage = Math.max(1, Number(page) || 1);

  const { data: profiles, error: profError } = await supabase
    .from("profiles")
    .select("id, full_name, impact_score_all_time, account_status");
  if (profError) throw profError;

  const activeProfiles = (profiles || []).filter((p) => (p.account_status || "active") === "active");

  let rawScored = [];
  if (scope === "all_time") {
    rawScored = activeProfiles.map((p) => ({
      id: p.id,
      displayName: p.full_name?.trim() || "Fundora Member",
      score: Math.max(0, Number(p.impact_score_all_time) || 0),
      isCurrentUser: p.id === viewerUserId,
    }));
  } else {
    const { data: summaries, error: sumError } = await supabase
      .from("impact_monthly_summaries")
      .select("user_id, total_points")
      .eq("period_month", periodMonth);
    if (sumError) throw sumError;

    const summaryMap = new Map((summaries || []).map((s) => [s.user_id, Number(s.total_points) || 0]));

    rawScored = activeProfiles.map((p) => ({
      id: p.id,
      displayName: p.full_name?.trim() || "Fundora Member",
      score: Math.max(0, Math.min(MONTHLY_TOTAL_CAP, summaryMap.get(p.id) || 0)),
      isCurrentUser: p.id === viewerUserId,
    }));
  }

  // Deterministic tie-preserving sort: score DESC, displayName ASC, id ASC
  rawScored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const nameCmp = a.displayName.localeCompare(b.displayName);
    if (nameCmp !== 0) return nameCmp;
    return String(a.id).localeCompare(String(b.id));
  });

  // Standard competition ranking (ties share identical rank, next rank skips accordingly: 1, 1, 3)
  let prevScore = null;
  let currentRank = 0;
  const rankedAll = rawScored.map((item, idx) => {
    if (prevScore === null || item.score !== prevScore) {
      currentRank = idx + 1;
      prevScore = item.score;
    }
    return {
      userId: item.isCurrentUser ? item.id : undefined,
      displayName: item.displayName,
      score: item.score,
      rank: currentRank,
      isCurrentUser: item.isCurrentUser,
    };
  });

  const totalCount = rankedAll.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / safePageSize));
  const clampedPage = Math.min(safePage, totalPages);
  const startIdx = (clampedPage - 1) * safePageSize;
  const entries = rankedAll.slice(startIdx, startIdx + safePageSize);
  const topThree = rankedAll.slice(0, 3);
  const currentUserEntry = rankedAll.find((e) => e.isCurrentUser) || null;

  return {
    scope: scope === "all_time" ? "all_time" : "monthly",
    periodMonth: scope === "all_time" ? null : periodMonth,
    timezone: SCORING_TIMEZONE,
    entries,
    topThree,
    currentUserEntry,
    pagination: {
      page: clampedPage,
      pageSize: safePageSize,
      totalCount,
      totalPages,
      hasNextPage: clampedPage < totalPages,
      hasPreviousPage: clampedPage > 1,
    },
  };
}
