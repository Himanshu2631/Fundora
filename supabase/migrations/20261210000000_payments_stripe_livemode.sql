-- ============================================================
-- PHASE 8 ISOLATION MIGRATION: STRIPE LIVEMODE DISTINCTION
-- Records whether a Stripe webhook payment originated in Stripe
-- Sandbox/Test Mode (stripe_livemode = false) or Live Mode (true).
-- Additive & idempotent. Does not alter existing historical rows.
-- ============================================================

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS stripe_livemode boolean;

CREATE INDEX IF NOT EXISTS idx_payments_stripe_livemode
  ON public.payments(stripe_livemode);
