import {
  IMPACT_ACTIONS,
  getUserImpactEvents,
  calculateTotalImpactScore,
  recordImpactEvent,
} from "./impactScoreService.js";

export { IMPACT_ACTIONS, getUserImpactEvents, calculateTotalImpactScore, recordImpactEvent };

export async function getUserImpactScores(userId, supabaseClient) {
  return getUserImpactEvents(userId, supabaseClient);
}

export async function addImpactScore() {
  throw new Error(
    "Manual client-side score creation is disabled. Submit a verifiable activity (donation, volunteering, referral, or share) instead."
  );
}

export async function deleteImpactScore() {
  throw new Error(
    "Impact ledger entries are immutable and cannot be deleted. Reversals are recorded automatically by administrators or refunds."
  );
}

export async function updateImpactScore() {
  throw new Error(
    "Impact ledger entries are immutable and cannot be modified by users."
  );
}

// Backward-compatibility exports
export const getUserScores = getUserImpactScores;
export const addScore = addImpactScore;
export const deleteScore = deleteImpactScore;
export const updateScore = updateImpactScore;
