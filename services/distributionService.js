import crypto from "node:crypto";
import {
  getNetPaymentAmount,
  isMockPaymentRecord,
  isSandboxStripePayment,
  isVerifiedRealPayment,
} from "../lib/payments.js";
import { getRuntimeSecurityPolicy, getStripeSecretPrefix, RUNTIME_MODES } from "../lib/runtimeMode.js";

/**
 * Classifies a distribution row + its linked payment into one of 5 explicit categories:
 *   - pending_real_settlement
 *   - completed_real_distribution
 *   - pending_sandbox_settlement
 *   - simulated_sandbox_distribution
 *   - cancelled
 */
export function classifyDistributionCategory(dist, payment = null) {
  if (!dist) return "unknown";
  if (dist.distribution_status === "cancelled") {
    return "cancelled";
  }
  if (
    dist.distribution_status === "simulated" ||
    dist.is_simulated === true ||
    dist.settlement_mode === "sandbox_simulation"
  ) {
    return "simulated_sandbox_distribution";
  }
  if (dist.distribution_status === "completed") {
    return "completed_real_distribution";
  }
  if (payment && isSandboxStripePayment(payment)) {
    return "pending_sandbox_settlement";
  }
  return "pending_real_settlement";
}

/**
 * Generates an unambiguous server-side sandbox simulation reference ID.
 * Prefixed strictly with SIM-SBX- so it can never masquerade as a UTR or bank transfer reference.
 */
export function generateSandboxSimulationReference(now = new Date()) {
  const isoDate = now.toISOString().slice(0, 10).replace(/-/g, "");
  const suffix = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `SIM-SBX-${isoDate}-${suffix}`;
}

export class DistributionSimulationError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "DistributionSimulationError";
    this.statusCode = statusCode;
  }
}

/**
 * Executes secure admin-only sandbox settlement simulation for a pending Stripe Sandbox distribution.
 * Never permitted in real_production mode or for live/mock/refunded/already-settled payments.
 */
export async function simulateSandboxDistribution({
  supabase,
  distributionId,
  adminUserId,
  notes = "",
  runtimePolicy = null,
  stripeKeyPrefix = null,
}) {
  if (!distributionId || !String(distributionId).trim()) {
    throw new DistributionSimulationError("Distribution ID is required.", 400);
  }
  if (!adminUserId) {
    throw new DistributionSimulationError("Authenticated administrator ID is required.", 401);
  }

  const policy = runtimePolicy || getRuntimeSecurityPolicy();
  const keyPrefix = stripeKeyPrefix || getStripeSecretPrefix();

  const isSandboxModeAllowed =
    policy.mode === RUNTIME_MODES.HOSTED_SANDBOX || policy.mode === RUNTIME_MODES.LOCAL_SANDBOX;
  if (!isSandboxModeAllowed || policy.mode === RUNTIME_MODES.REAL_PRODUCTION || keyPrefix === "sk_live_") {
    throw new DistributionSimulationError(
      "Sandbox settlement simulation is prohibited in production or live-payment environments.",
      403
    );
  }

  const { data: existingDist, error: fetchDistError } = await supabase
    .from("charity_distributions")
    .select("id, user_id, charity_id, payment_id, allocated_percentage, amount, distribution_status, is_simulated, settlement_mode, simulation_reference")
    .eq("id", String(distributionId).trim())
    .maybeSingle();

  if (fetchDistError) throw fetchDistError;
  if (!existingDist) {
    throw new DistributionSimulationError("Distribution record not found.", 404);
  }

  if (existingDist.distribution_status === "completed") {
    throw new DistributionSimulationError(
      "Distribution is already marked as a completed real settlement and cannot be simulated.",
      409
    );
  }

  if (
    existingDist.distribution_status === "simulated" ||
    existingDist.is_simulated === true ||
    existingDist.settlement_mode === "sandbox_simulation"
  ) {
    throw new DistributionSimulationError(
      "Sandbox settlement has already been simulated for this distribution. Duplicate simulation is not permitted.",
      409
    );
  }

  if (existingDist.distribution_status === "cancelled") {
    throw new DistributionSimulationError("Cannot simulate a cancelled distribution record.", 400);
  }

  if (existingDist.distribution_status !== "pending_settlement" && existingDist.distribution_status !== "planned") {
    throw new DistributionSimulationError("Distribution record is not in a pending state.", 400);
  }

  if (!existingDist.payment_id) {
    throw new DistributionSimulationError(
      "Distribution must reference a verified Stripe Sandbox payment before simulation.",
      400
    );
  }

  const { data: payment, error: paymentError } = await supabase
    .from("payments")
    .select("id, amount, refunded_amount, status, is_mock, verified_source, stripe_invoice_id, stripe_payment_intent_id, stripe_checkout_session_id, stripe_livemode")
    .eq("id", existingDist.payment_id)
    .maybeSingle();

  if (paymentError) throw paymentError;
  if (!payment) {
    throw new DistributionSimulationError("Linked payment record could not be found.", 404);
  }

  if (isMockPaymentRecord(payment) || payment.verified_source !== "stripe_webhook") {
    throw new DistributionSimulationError(
      "Only verified Stripe webhook sandbox payments can be simulated; application mock records are excluded.",
      400
    );
  }

  if (payment.stripe_livemode === true) {
    throw new DistributionSimulationError(
      "Live Stripe payments cannot be settled via sandbox simulation; use verified real settlement instead.",
      400
    );
  }

  if (!isSandboxStripePayment(payment)) {
    throw new DistributionSimulationError(
      "Unclassified historical payments lacking Stripe Sandbox confirmation (stripe_livemode = false) cannot be simulated.",
      400
    );
  }

  if (payment.status !== "succeeded" && payment.status !== "partially_refunded") {
    throw new DistributionSimulationError(
      `Payments with status '${payment.status || "unknown"}' cannot be simulated.`,
      400
    );
  }

  const netEligibleAmount = getNetPaymentAmount(payment);
  if (!isVerifiedRealPayment(payment) || netEligibleAmount <= 0) {
    throw new DistributionSimulationError(
      "Refunded or zero-net payments cannot be simulated.",
      400
    );
  }

  const distAmount = Number(existingDist.amount) || 0;
  if (distAmount <= 0 || distAmount > netEligibleAmount + 0.01) {
    throw new DistributionSimulationError(
      `Distribution amount (₹${distAmount.toFixed(2)}) exceeds refund-adjusted eligible sandbox balance (₹${netEligibleAmount.toFixed(2)}).`,
      400
    );
  }

  const { data: siblingDists, error: siblingError } = await supabase
    .from("charity_distributions")
    .select("id, amount, distribution_status")
    .eq("payment_id", existingDist.payment_id);

  if (siblingError) throw siblingError;

  const totalAllocated = (siblingDists || [])
    .filter((d) => d.distribution_status !== "cancelled")
    .reduce((sum, d) => sum + (Number(d.amount) || 0), 0);

  if (totalAllocated > netEligibleAmount + 0.01) {
    throw new DistributionSimulationError(
      `Refund-adjusted distribution total (₹${totalAllocated.toFixed(2)}) exceeds eligible net sandbox amount (₹${netEligibleAmount.toFixed(2)}).`,
      400
    );
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const simulationRef = generateSandboxSimulationReference(now);
  const cleanedUserNote = notes ? String(notes).trim().slice(0, 420) : "";
  const auditNotes = cleanedUserNote
    ? `[SANDBOX SIMULATION - NO FUNDS TRANSFERRED] ${cleanedUserNote}`
    : "[SANDBOX SIMULATION - NO FUNDS TRANSFERRED] Admin-verified sandbox settlement simulation.";

  const updates = {
    distribution_status: "simulated",
    is_simulated: true,
    settlement_mode: "sandbox_simulation",
    simulation_reference: simulationRef,
    simulated_at: nowIso,
    simulated_by: adminUserId,
    settlement_reference: null,
    settled_at: null,
    settled_by: null,
    notes: auditNotes.slice(0, 500),
  };

  const { data: updatedRows, error: updateError } = await supabase
    .from("charity_distributions")
    .update(updates)
    .eq("id", existingDist.id)
    .in("distribution_status", ["planned", "pending_settlement"])
    .select();

  if (updateError) throw updateError;
  const updated = Array.isArray(updatedRows) ? updatedRows[0] : updatedRows;
  if (!updated) {
    throw new DistributionSimulationError(
      "Distribution state changed concurrently or has already been simulated.",
      409
    );
  }

  return {
    distribution: updated,
    simulationReference: simulationRef,
    netEligibleAmount,
  };
}
