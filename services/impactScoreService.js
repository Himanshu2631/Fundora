import { createClient } from "@/lib/supabase";
import { IMPACT_CATEGORIES } from "@/lib/impact/scoringConfig";

/**
 * Policy action metadata aligned with the centralized Objective 2 Impact Score engine.
 */
export const IMPACT_ACTIONS = {
  DONATE_VERIFIED: {
    code: "verified_one_time_donation",
    label: "Verified One-Time Donation",
    points: 1,
    description: "1 point per ₹100 net verified donation (max 30/month)",
    isOneTime: false,
  },
  RECURRING_CYCLE: {
    code: "verified_recurring_cycle",
    label: "Recurring Billing Cycle",
    points: IMPACT_CATEGORIES.recurring_giving.pointsPerCycle,
    description: "5 points per successful recurring billing cycle (max 25/month)",
    isOneTime: false,
  },
  VOLUNTEER_CAMPAIGN: {
    code: "verified_volunteering",
    label: "Verified Volunteering",
    points: IMPACT_CATEGORIES.volunteering.pointsPerHour,
    description: "5 points per admin/charity-verified hour (max 20/month)",
    isOneTime: false,
  },
  INVITE_FRIEND: {
    code: "verified_referral",
    label: "Qualifying Referral",
    points: IMPACT_CATEGORIES.referral.pointsPerReferral,
    description: "10 points per qualifying referred donor payment (max 15/month)",
    isOneTime: false,
  },
  SHARE_CAMPAIGN: {
    code: "verified_campaign_share",
    label: "Verified Campaign Share",
    points: IMPACT_CATEGORIES.sharing.pointsPerShare,
    description: "1 point per unique verified campaign share engagement (max 10/month)",
    isOneTime: false,
  },
};

/**
 * Fetch audited impact ledger entries for a user, sorted reverse-chronologically.
 */
export async function getUserImpactEvents(userId, supabaseClient) {
  const supabase = supabaseClient || createClient();
  const { data, error } = await supabase
    .from("scores")
    .select("*")
    .eq("user_id", userId);

  if (error) {
    if (error.code === "PGRST205" || error.code === "42P01") return [];
    console.error("getUserImpactEvents error:", error.code, error.message);
    return [];
  }

  return (data || []).sort((a, b) => {
    const timeA = new Date(a.created_at || a.score_date).getTime();
    const timeB = new Date(b.created_at || b.score_date).getTime();
    return timeB - timeA;
  });
}

/**
 * Calculates total Impact Score from audited ledger entries (never below 0).
 */
export async function calculateTotalImpactScore(userId, supabaseClient) {
  const events = await getUserImpactEvents(userId, supabaseClient);
  if (!events || events.length === 0) return 0;
  const sum = events.reduce((acc, evt) => acc + (parseInt(evt.points_awarded ?? evt.score, 10) || 0), 0);
  return Math.max(0, sum);
}

/**
 * Disabled for untrusted browser/manual point awards.
 * Points are awarded exclusively via server-verified payment webhooks,
 * admin-verified volunteering logs, qualified referrals, and verified share visits.
 */
export async function recordImpactEvent() {
  throw new Error(
    "Direct client-side Impact Score awards are disabled. Points are calculated and awarded server-side only after activity verification."
  );
}

// Backward-compatibility aliases
export const getUserScores = getUserImpactEvents;
export const addImpactScore = recordImpactEvent;
