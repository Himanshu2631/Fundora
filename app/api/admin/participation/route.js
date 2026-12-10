import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";
import { IMPACT_CATEGORIES, MONTHLY_TOTAL_CAP, SCORING_TIMEZONE } from "@/lib/impact/scoringConfig";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { supabase } = await requireAdmin(request, request?.supabaseClient || null);

    const [
      scoresRes,
      drawPartRes,
      drawEntriesRes,
      drawsRes,
      profilesRes,
      charitiesRes,
      volRes,
      refRes,
      shareRes,
      summaryRes,
    ] = await Promise.all([
      supabase.from("scores").select("*").order("created_at", { ascending: false }),
      supabase.from("draw_participation").select("*").order("created_at", { ascending: false }),
      supabase.from("draw_entries").select("*").order("created_at", { ascending: false }),
      supabase.from("draws").select("id, title, month, status"),
      supabase.from("profiles").select("id, email, full_name"),
      supabase.from("charities").select("id, name"),
      supabase.from("volunteer_submissions").select("*").order("created_at", { ascending: false }),
      supabase.from("referrals").select("*").order("created_at", { ascending: false }),
      supabase.from("campaign_shares").select("*").order("created_at", { ascending: false }),
      supabase.from("impact_monthly_summaries").select("*").order("total_points", { ascending: false }),
    ]);

    const profilesMap = new Map((profilesRes.data || []).map((p) => [p.id, p]));
    const drawsMap = new Map((drawsRes.data || []).map((d) => [d.id, d]));
    const charitiesMap = new Map((charitiesRes.data || []).map((c) => [c.id, c]));

    // Track duplicate source references or shared share IP hashes to surface suspicious signals
    const sourceRefCounts = new Map();
    for (const s of scoresRes.data || []) {
      if (s.source_reference && s.activity_type !== "reversal") {
        sourceRefCounts.set(s.source_reference, (sourceRefCounts.get(s.source_reference) || 0) + 1);
      }
    }

    const ipHashUsers = new Map();
    for (const sh of shareRes.data || []) {
      if (sh.ip_hash) {
        if (!ipHashUsers.has(sh.ip_hash)) ipHashUsers.set(sh.ip_hash, new Set());
        ipHashUsers.get(sh.ip_hash).add(sh.user_id);
      }
    }

    const impactEvents = (scoresRes.data || []).map((s) => ({
      ...s,
      points_effective: Number(s.points_awarded ?? s.score) || 0,
      user_email: profilesMap.get(s.user_id)?.email || "Unknown",
      user_name: profilesMap.get(s.user_id)?.full_name || "Member",
      is_suspicious: Boolean(
        s.source_reference && s.activity_type !== "reversal" && (sourceRefCounts.get(s.source_reference) || 0) > 1
      ),
    }));

    const drawParticipations = (drawPartRes.data || []).map((dp) => ({
      ...dp,
      user_email: profilesMap.get(dp.user_id)?.email || "Unknown",
      user_name: profilesMap.get(dp.user_id)?.full_name || "Member",
      draw_title: drawsMap.get(dp.draw_id)?.title || "Community Draw",
    }));

    const drawEntries = (drawEntriesRes.data || []).map((de) => ({
      ...de,
      user_email: profilesMap.get(de.user_id)?.email || "Unknown",
      user_name: profilesMap.get(de.user_id)?.full_name || "Member",
      draw_title: drawsMap.get(de.draw_id)?.title || "Community Draw",
    }));

    const volunteerSubmissions = (volRes.data || []).map((v) => ({
      ...v,
      user_email: profilesMap.get(v.user_id)?.email || "Unknown",
      user_name: profilesMap.get(v.user_id)?.full_name || "Member",
      charity_name: charitiesMap.get(v.charity_id)?.name || "Verified Cause",
    }));

    const referrals = (refRes.data || []).map((r) => ({
      ...r,
      referrer_email: profilesMap.get(r.referrer_id)?.email || "Unknown",
      referrer_name: profilesMap.get(r.referrer_id)?.full_name || "Member",
      referred_email: profilesMap.get(r.referred_user_id)?.email || "Unknown",
      referred_name: profilesMap.get(r.referred_user_id)?.full_name || "Member",
      is_suspicious:
        r.status === "rejected" ||
        (profilesMap.get(r.referrer_id)?.email || "").toLowerCase() ===
          (profilesMap.get(r.referred_user_id)?.email || "none").toLowerCase(),
    }));

    const campaignShares = (shareRes.data || []).map((sh) => ({
      ...sh,
      user_email: profilesMap.get(sh.user_id)?.email || "Unknown",
      user_name: profilesMap.get(sh.user_id)?.full_name || "Member",
      charity_name: charitiesMap.get(sh.charity_id)?.name || "Verified Cause",
      is_suspicious: Boolean(
        sh.ip_hash && ipHashUsers.get(sh.ip_hash) && ipHashUsers.get(sh.ip_hash).size > 2
      ),
    }));

    const categoryBreakdown = {
      donation: 0,
      recurring_giving: 0,
      volunteering: 0,
      referral: 0,
      sharing: 0,
      reversal: 0,
      legacy_manual: 0,
    };

    let totalPoints = 0;
    const activeParticipantIds = new Set();

    for (const ev of impactEvents) {
      const pts = ev.points_effective;
      totalPoints += pts;
      if (ev.user_id) activeParticipantIds.add(ev.user_id);
      const cat = ev.activity_type || "legacy_manual";
      if (categoryBreakdown[cat] !== undefined) {
        categoryBreakdown[cat] += pts;
      } else {
        categoryBreakdown.legacy_manual += pts;
      }
    }

    return NextResponse.json({
      success: true,
      summaryStats: {
        totalPoints: Math.max(0, totalPoints),
        activeParticipants: activeParticipantIds.size,
        pendingVolunteers: volunteerSubmissions.filter((v) => v.status === "pending").length,
        suspiciousSignals:
          impactEvents.filter((e) => e.is_suspicious).length +
          referrals.filter((r) => r.is_suspicious).length +
          campaignShares.filter((c) => c.is_suspicious).length,
        categoryBreakdown,
        policy: {
          timezone: SCORING_TIMEZONE,
          monthlyTotalCap: MONTHLY_TOTAL_CAP,
          categories: IMPACT_CATEGORIES,
        },
      },
      impactEvents,
      drawParticipations,
      drawEntries,
      volunteerSubmissions,
      referrals,
      campaignShares,
      monthlySummaries: summaryRes.data || [],
    });
  } catch (err) {
    return handleAdminApiError(err, "Failed to fetch participation records.");
  }
}
