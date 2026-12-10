/**
 * Shared payment verification & net-amount accounting helpers.
 * Used across billing summaries, admin stats, ML payload mapping, and settlement guards.
 */

export function isMockPaymentRecord(payment) {
  if (!payment) return false;
  if (payment.is_mock === true) return true;
  if (payment.verified_source === "mock_test") return true;
  const inv = String(payment.stripe_invoice_id || "").toLowerCase();
  const pi = String(payment.stripe_payment_intent_id || "").toLowerCase();
  const cs = String(payment.stripe_checkout_session_id || "").toLowerCase();
  return inv.startsWith("mock-") || pi.startsWith("mock-") || cs.startsWith("mock-");
}

export function getNetPaymentAmount(payment) {
  if (!payment) return 0;
  if (payment.status !== "succeeded" && payment.status !== "partially_refunded") {
    return 0;
  }
  const gross = Number(payment.amount) || 0;
  const refunded = Number(payment.refunded_amount) || 0;
  return Math.max(0, Math.round((gross - refunded) * 100) / 100);
}

export function isSandboxStripePayment(payment) {
  return Boolean(payment && payment.stripe_livemode === false);
}

export function isUnclassifiedHistoricalPayment(payment) {
  if (!payment || isMockPaymentRecord(payment)) return false;
  return payment.stripe_livemode === null || payment.stripe_livemode === undefined;
}

export function isVerifiedRealPayment(payment) {
  if (!payment) return false;
  if (isMockPaymentRecord(payment)) return false;
  return getNetPaymentAmount(payment) > 0;
}

/**
 * Requires explicit Stripe live-mode confirmation (stripe_livemode === true)
 * alongside a positive net non-mock payment amount. Excludes application mocks,
 * Stripe sandbox rows (stripe_livemode === false), and unclassified historical NULL rows.
 */
export function isVerifiedLiveFinancialContribution(payment) {
  if (!isVerifiedRealPayment(payment)) return false;
  return payment.stripe_livemode === true;
}
