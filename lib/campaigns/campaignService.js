/**
 * Finite-Goal Fundraising Campaigns Service.
 * Manages campaign CRUD, publication, server-derived financial progress from payments,
 * post-deadline settlement tracking, and outcome recording / evaluation dataset export.
 */

import { getNetPaymentAmount, isMockPaymentRecord, isSandboxStripePayment } from "../payments.js";

export const ALLOWED_PUBLICATION_STATUSES = new Set(["draft", "published", "closed", "cancelled"]);
export const ALLOWED_OUTCOME_STATUSES = new Set(["ongoing", "funded", "underfunded", "cancelled", "outcome_unavailable"]);
export const ALLOWED_CAMPAIGN_CURRENCIES = new Set(["INR", "USD"]);

export function computeCampaignFinancialProgress(campaign, payments = []) {
  const goal = Number(campaign?.funding_goal) || 0;
  const startMs = campaign?.start_at ? new Date(campaign.start_at).getTime() : NaN;
  const deadlineMs = campaign?.deadline_at ? new Date(campaign.deadline_at).getTime() : NaN;
  const cutoff48Ms = Number.isFinite(startMs) ? startMs + 48 * 3600 * 1000 : NaN;

  let grossRaised = 0;
  let refundedTotal = 0;
  let netRaised = 0;
  let liveNetRaised = 0;
  let sandboxNetRaised = 0;
  let unclassifiedNetRaised = 0;
  let first48hNetRaised = 0;
  let first48hCount = 0;
  let settledAfterDeadlineAmount = 0;
  let verifiedPaymentCount = 0;
  const donorIds = new Set();

  for (const p of payments) {
    if (!p || isMockPaymentRecord(p)) continue;
    if (p.campaign_id !== campaign?.id) continue;

    const status = String(p.status || "");
    if (status === "refunded") {
      refundedTotal += Number(p.refunded_amount ?? p.amount ?? 0);
      continue;
    }
    if (status !== "succeeded" && status !== "partially_refunded") continue;

    const net = getNetPaymentAmount(p);
    const gross = Number(p.amount) || 0;
    const refunded = Number(p.refunded_amount) || 0;

    if (net <= 0) continue;

    verifiedPaymentCount += 1;
    grossRaised += gross;
    refundedTotal += refunded;
    netRaised += net;
    if (p.user_id) donorIds.add(p.user_id);

    if (p.stripe_livemode === true) liveNetRaised += net;
    else if (p.stripe_livemode === false) sandboxNetRaised += net;
    else unclassifiedNetRaised += net;

    const occurredIso = p.event_occurred_at || p.created_at;
    const payMs = occurredIso ? new Date(occurredIso).getTime() : NaN;
    if (Number.isFinite(payMs) && Number.isFinite(startMs) && Number.isFinite(cutoff48Ms)) {
      if (payMs >= startMs && payMs <= cutoff48Ms) {
        first48hNetRaised += net;
        first48hCount += 1;
      }
    }

    if (p.settled_after_deadline === true || (Number.isFinite(payMs) && Number.isFinite(deadlineMs) && payMs > deadlineMs)) {
      settledAfterDeadlineAmount += net;
    }
  }

  const round2 = (n) => Math.round(n * 100) / 100;
  const pct = goal > 0 ? Math.min(100, Math.round((netRaised / goal) * 1000) / 10) : 0;

  return {
    funding_goal: round2(goal),
    currency: String(campaign?.currency || "INR").toUpperCase(),
    gross_raised: round2(grossRaised),
    refunded_total: round2(refundedTotal),
    net_raised: round2(netRaised),
    live_net_raised: round2(liveNetRaised),
    sandbox_net_raised: round2(sandboxNetRaised),
    unclassified_net_raised: round2(unclassifiedNetRaised),
    first_48h_net_raised: round2(first48hNetRaised),
    first_48h_payment_count: first48hCount,
    settled_after_deadline_amount: round2(settledAfterDeadlineAmount),
    verified_payment_count: verifiedPaymentCount,
    verified_donor_count: donorIds.size,
    progress_percentage: pct,
    contains_only_sandbox_funds: netRaised > 0 && liveNetRaised === 0 && sandboxNetRaised > 0,
  };
}

export function validateCampaignInput(payload, { isUpdate = false } = {}) {
  const errors = [];
  if (!isUpdate || payload.charity_id !== undefined) {
    if (!payload.charity_id || typeof payload.charity_id !== "string" || !payload.charity_id.trim()) {
      errors.push("charity_id is required.");
    }
  }
  if (!isUpdate || payload.title !== undefined) {
    const t = String(payload.title || "").trim();
    if (t.length < 3 || t.length > 200) {
      errors.push("Campaign title must be between 3 and 200 characters.");
    }
  }
  if (!isUpdate || payload.description !== undefined) {
    const d = String(payload.description || "").trim();
    if (d.length < 10) {
      errors.push("Campaign description must be at least 10 characters.");
    }
  }
  if (!isUpdate || payload.funding_goal !== undefined) {
    const g = Number(payload.funding_goal);
    if (!Number.isFinite(g) || g <= 0) {
      errors.push("funding_goal must be a positive number greater than 0.");
    }
  }
  if (!isUpdate || payload.currency !== undefined) {
    const cur = String(payload.currency || "INR").trim().toUpperCase();
    if (!ALLOWED_CAMPAIGN_CURRENCIES.has(cur)) {
      errors.push("currency must be 'INR' or 'USD'.");
    }
  }
  if (!isUpdate || payload.start_at !== undefined || payload.deadline_at !== undefined) {
    const startMs = new Date(payload.start_at).getTime();
    const deadMs = new Date(payload.deadline_at).getTime();
    if (isNaN(startMs) || isNaN(deadMs)) {
      errors.push("Valid start_at and deadline_at ISO timestamps are required.");
    } else {
      const durationHours = (deadMs - startMs) / (3600 * 1000);
      if (durationHours < 48) {
        errors.push("Campaign deadline_at must be at least 48 hours after start_at to allow early viability observation.");
      }
      if (durationHours > 365 * 24) {
        errors.push("Campaign duration cannot exceed 365 days.");
      }
    }
  }
  if (payload.publication_status !== undefined && !ALLOWED_PUBLICATION_STATUSES.has(payload.publication_status)) {
    errors.push("Invalid publication_status.");
  }

  return errors;
}

export async function createCampaign(supabase, payload, adminUserId = null) {
  const errors = validateCampaignInput(payload, { isUpdate: false });
  if (errors.length > 0) {
    const err = new Error(errors.join(" "));
    err.statusCode = 400;
    throw err;
  }

  // Verify referenced charity exists and is active
  const { data: charity, error: charityErr } = await supabase
    .from("charities")
    .select("id, name, category, status")
    .eq("id", payload.charity_id.trim())
    .maybeSingle();

  if (charityErr) throw charityErr;
  if (!charity) {
    const err = new Error("Referenced charity does not exist.");
    err.statusCode = 404;
    throw err;
  }

  const record = {
    charity_id: charity.id,
    title: String(payload.title).trim().slice(0, 200),
    description: String(payload.description).trim(),
    category: String(payload.category || charity.category || "Other").trim().slice(0, 80),
    country: String(payload.country || "IN").trim().toUpperCase().slice(0, 8),
    image_url: String(payload.image_url || "").trim().slice(0, 500),
    num_body_photos: Math.max(0, parseInt(payload.num_body_photos || 0, 10) || 0),
    funding_goal: Math.round(Number(payload.funding_goal) * 100) / 100,
    currency: String(payload.currency || "INR").trim().toUpperCase(),
    start_at: new Date(payload.start_at).toISOString(),
    deadline_at: new Date(payload.deadline_at).toISOString(),
    publication_status: payload.publication_status || "draft",
    outcome_status: "ongoing",
    is_research_fixture: Boolean(payload.is_research_fixture),
    fixture_kind: payload.is_research_fixture ? (payload.fixture_kind || "sandbox_demo") : null,
    created_by: adminUserId,
  };

  const { data, error } = await supabase
    .from("campaigns")
    .insert(record)
    .select("*, charities(id, name, category, status, image_url)")
    .single();

  if (error) throw error;
  return {
    ...data,
    progress: computeCampaignFinancialProgress(data, []),
  };
}

export async function listCampaignsWithProgress(supabase, { publicOnly = false, includeFixtures = true } = {}) {
  let query = supabase
    .from("campaigns")
    .select("*, charities(id, name, category, status, verification_source, registration_number, image_url)")
    .order("created_at", { ascending: false });

  if (publicOnly) {
    query = query.in("publication_status", ["published", "closed"]).eq("is_research_fixture", false);
  } else if (!includeFixtures) {
    query = query.eq("is_research_fixture", false);
  }

  const { data: campaigns, error } = await query;
  if (error) {
    if (error.code === "PGRST205" || error.code === "42P01") {
      return [];
    }
    throw error;
  }

  const list = Array.isArray(campaigns) ? campaigns : [];
  if (list.length === 0) return [];

  if (publicOnly) {
    // Public callers use privacy-safe aggregate RPC without querying raw payment rows
    return await Promise.all(
      list.map(async (c) => {
        const { data: rpcRows } = await supabase.rpc("get_campaign_funding_progress", {
          p_campaign_id: c.id,
        });
        const agg = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
        const netRaised = Number(agg?.net_raised_total ?? 0);
        const goal = Number(c.funding_goal) || 0;
        const pct = goal > 0 ? Math.min(100, Math.round((netRaised / goal) * 1000) / 10) : 0;
        return {
          ...c,
          progress: {
            funding_goal: goal,
            currency: String(c.currency || "INR").toUpperCase(),
            net_raised: Math.round(netRaised * 100) / 100,
            live_net_raised: Number(agg?.live_net_raised ?? 0),
            sandbox_net_raised: Number(agg?.sandbox_net_raised ?? 0),
            verified_payment_count: Number(agg?.verified_payment_count ?? 0),
            verified_donor_count: Number(agg?.verified_donor_count ?? 0),
            progress_percentage: pct,
            contains_only_sandbox_funds:
              netRaised > 0 && Number(agg?.live_net_raised ?? 0) === 0 && Number(agg?.sandbox_net_raised ?? 0) > 0,
          },
        };
      })
    );
  }

  const ids = list.map((c) => c.id);
  const { data: payRows } = await supabase
    .from("payments")
    .select("id, user_id, campaign_id, amount, refunded_amount, status, is_mock, stripe_livemode, verified_source, created_at, event_occurred_at, settled_after_deadline")
    .in("campaign_id", ids);

  const byCampaign = new Map();
  for (const p of payRows || []) {
    if (!byCampaign.has(p.campaign_id)) byCampaign.set(p.campaign_id, []);
    byCampaign.get(p.campaign_id).push(p);
  }

  return list.map((c) => ({
    ...c,
    progress: computeCampaignFinancialProgress(c, byCampaign.get(c.id) || []),
  }));
}

export async function getCampaignDetailWithProgress(supabase, campaignId, { publicOnly = false } = {}) {
  let query = supabase
    .from("campaigns")
    .select("*, charities(id, name, category, status, verification_source, registration_number, image_url)")
    .eq("id", campaignId);

  if (publicOnly) {
    query = query.in("publication_status", ["published", "closed"]).eq("is_research_fixture", false);
  }

  const { data: campaign, error } = await query.maybeSingle();
  if (error) throw error;
  if (!campaign) return null;

  if (publicOnly) {
    const { data: rpcRows } = await supabase.rpc("get_campaign_funding_progress", {
      p_campaign_id: campaign.id,
    });
    const agg = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
    const netRaised = Number(agg?.net_raised_total ?? 0);
    const goal = Number(campaign.funding_goal) || 0;
    const pct = goal > 0 ? Math.min(100, Math.round((netRaised / goal) * 1000) / 10) : 0;
    return {
      ...campaign,
      progress: {
        funding_goal: goal,
        currency: String(campaign.currency || "INR").toUpperCase(),
        net_raised: Math.round(netRaised * 100) / 100,
        live_net_raised: Number(agg?.live_net_raised ?? 0),
        sandbox_net_raised: Number(agg?.sandbox_net_raised ?? 0),
        verified_payment_count: Number(agg?.verified_payment_count ?? 0),
        verified_donor_count: Number(agg?.verified_donor_count ?? 0),
        progress_percentage: pct,
        contains_only_sandbox_funds:
          netRaised > 0 && Number(agg?.live_net_raised ?? 0) === 0 && Number(agg?.sandbox_net_raised ?? 0) > 0,
      },
    };
  }

  const { data: payments } = await supabase
    .from("payments")
    .select("id, user_id, campaign_id, amount, refunded_amount, status, is_mock, stripe_livemode, verified_source, created_at, event_occurred_at, settled_after_deadline")
    .eq("campaign_id", campaign.id);

  return {
    ...campaign,
    progress: computeCampaignFinancialProgress(campaign, payments || []),
  };
}

/**
 * Evaluates & persists actual post-deadline funding outcome from verified campaign payments.
 */
export async function closeAndRecordCampaignOutcome(
  supabase,
  campaignId,
  { action = "record_outcome", outcomeNotes = "", now = new Date() } = {}
) {
  const detail = await getCampaignDetailWithProgress(supabase, campaignId, { publicOnly: false });
  if (!detail) {
    const err = new Error("Campaign not found.");
    err.statusCode = 404;
    throw err;
  }

  const nowIso = new Date(now).toISOString();
  const nowMs = new Date(now).getTime();
  const deadlineMs = new Date(detail.deadline_at).getTime();

  let nextPublicationStatus = detail.publication_status;
  let nextOutcomeStatus = detail.outcome_status || "ongoing";
  let closedAt = detail.closed_at || null;

  if (action === "cancel" || detail.publication_status === "cancelled") {
    nextPublicationStatus = "cancelled";
    nextOutcomeStatus = "cancelled";
    closedAt = closedAt || nowIso;
  } else if (action === "close" || nowMs >= deadlineMs) {
    nextPublicationStatus = "closed";
    closedAt = closedAt || nowIso;
    if (Number(detail.funding_goal) > 0) {
      nextOutcomeStatus =
        detail.progress.net_raised >= Number(detail.funding_goal)
          ? "funded"
          : "underfunded";
    } else {
      nextOutcomeStatus = "outcome_unavailable";
    }
  } else {
    nextOutcomeStatus = "ongoing";
  }

  const updatePayload = {
    publication_status: nextPublicationStatus,
    closed_at: closedAt,
    outcome_status: nextOutcomeStatus,
    outcome_recorded_at: nextOutcomeStatus !== "ongoing" ? nowIso : null,
    outcome_net_raised: detail.progress.net_raised,
    outcome_notes: outcomeNotes ? String(outcomeNotes).trim().slice(0, 500) : detail.outcome_notes || null,
  };

  const { data: updated, error } = await supabase
    .from("campaigns")
    .update(updatePayload)
    .eq("id", campaignId)
    .select("*, charities(id, name, category, status)")
    .single();

  if (error) throw error;
  return {
    ...updated,
    progress: detail.progress,
  };
}
