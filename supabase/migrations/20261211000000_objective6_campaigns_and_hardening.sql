-- ============================================================
-- OBJECTIVE 6: FINITE-GOAL CAMPAIGNS, FINANCIAL HARDENING,
-- AND IMMUTABLE ML ASSESSMENT VERSIONING MIGRATION
--
-- Target: Fundora-Staging (wdaergsaridjapfqxrdh)
-- Safety: Strictly additive & idempotent. Preserves all
-- historical charities, payments, Impact Score ledgers, and
-- prior RF / XGBoost assessment rows untouched.
-- ============================================================

-- 1. Finite-Goal Fundraising Campaigns Table
CREATE TABLE IF NOT EXISTS public.campaigns (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  charity_id uuid REFERENCES public.charities(id) ON DELETE RESTRICT NOT NULL,
  title text NOT NULL CHECK (char_length(btrim(title)) >= 3),
  description text NOT NULL CHECK (char_length(btrim(description)) >= 10),
  category text NOT NULL DEFAULT 'Other',
  country text NOT NULL DEFAULT 'IN',
  image_url text NOT NULL DEFAULT '',
  num_body_photos integer NOT NULL DEFAULT 0 CHECK (num_body_photos >= 0),
  funding_goal numeric(12, 2) NOT NULL CHECK (funding_goal > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (upper(currency) IN ('INR', 'USD')),
  start_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  deadline_at timestamp with time zone NOT NULL,
  publication_status text NOT NULL DEFAULT 'draft'
    CHECK (publication_status IN ('draft', 'published', 'closed', 'cancelled')),
  closed_at timestamp with time zone,
  outcome_status text NOT NULL DEFAULT 'ongoing'
    CHECK (outcome_status IN ('ongoing', 'funded', 'underfunded', 'cancelled', 'outcome_unavailable')),
  outcome_recorded_at timestamp with time zone,
  outcome_net_raised numeric(12, 2) CHECK (outcome_net_raised IS NULL OR outcome_net_raised >= 0),
  outcome_notes text,
  is_research_fixture boolean NOT NULL DEFAULT false,
  fixture_kind text CHECK (fixture_kind IS NULL OR fixture_kind IN ('mdcc_historical', 'synthetic_test', 'sandbox_demo')),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  CONSTRAINT campaigns_deadline_after_start CHECK (deadline_at > start_at),
  CONSTRAINT campaigns_duration_bounds CHECK (
    (deadline_at - start_at) >= interval '48 hours'
    AND (deadline_at - start_at) <= interval '365 days'
  )
);

ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Published non-fixture campaigns are viewable publicly" ON public.campaigns;
CREATE POLICY "Published non-fixture campaigns are viewable publicly"
  ON public.campaigns FOR SELECT
  USING (
    (publication_status IN ('published', 'closed') AND is_research_fixture = false)
    OR public.is_admin(auth.uid())
  );

DROP POLICY IF EXISTS "Admins have full access on campaigns" ON public.campaigns;
CREATE POLICY "Admins have full access on campaigns"
  ON public.campaigns FOR ALL
  USING (public.is_admin(auth.uid()))
  WITH CHECK (public.is_admin(auth.uid()));

CREATE INDEX IF NOT EXISTS idx_campaigns_charity_id ON public.campaigns(charity_id);
CREATE INDEX IF NOT EXISTS idx_campaigns_pub_status ON public.campaigns(publication_status);
CREATE INDEX IF NOT EXISTS idx_campaigns_deadline_at ON public.campaigns(deadline_at);
CREATE INDEX IF NOT EXISTS idx_campaigns_start_at ON public.campaigns(start_at);
CREATE INDEX IF NOT EXISTS idx_campaigns_outcome_status ON public.campaigns(outcome_status);

DROP TRIGGER IF EXISTS update_campaigns_updated_at ON public.campaigns;
CREATE TRIGGER update_campaigns_updated_at
  BEFORE UPDATE ON public.campaigns
  FOR EACH ROW EXECUTE PROCEDURE public.update_updated_at_column();

-- 2. Extend public.payments for campaign-specific donations & authoritative event timestamps
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS campaign_id uuid REFERENCES public.campaigns(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS event_occurred_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS billing_period_start timestamp with time zone,
  ADD COLUMN IF NOT EXISTS billing_period_end timestamp with time zone,
  ADD COLUMN IF NOT EXISTS settled_after_deadline boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_payments_campaign_id ON public.payments(campaign_id);
CREATE INDEX IF NOT EXISTS idx_payments_event_occurred_at ON public.payments(event_occurred_at);

-- Extend charity_distributions with optional campaign reference (prevents ambiguity between charity & campaign)
ALTER TABLE public.charity_distributions
  ADD COLUMN IF NOT EXISTS campaign_id uuid REFERENCES public.campaigns(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_charity_distributions_campaign_id ON public.charity_distributions(campaign_id);

-- 3. Privacy-safe aggregated campaign funding progress RPC (returns NO user IDs or payment tokens)
CREATE OR REPLACE FUNCTION public.get_campaign_funding_progress(p_campaign_id uuid)
RETURNS TABLE (
  campaign_id uuid,
  net_raised_total numeric(12, 2),
  live_net_raised numeric(12, 2),
  sandbox_net_raised numeric(12, 2),
  unclassified_net_raised numeric(12, 2),
  verified_payment_count integer,
  verified_donor_count integer
) AS $$
BEGIN
  -- Enforce identical visibility boundary as public.campaigns RLS for anonymous & non-admin callers
  IF NOT EXISTS (
    SELECT 1
    FROM public.campaigns c
    WHERE c.id = p_campaign_id
      AND (
        (c.publication_status IN ('published', 'closed') AND c.is_research_fixture = false)
        OR public.is_admin(auth.uid())
        OR auth.role() = 'service_role'
      )
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    p_campaign_id AS campaign_id,
    COALESCE(SUM(GREATEST(0, p.amount - COALESCE(p.refunded_amount, 0))), 0)::numeric(12, 2) AS net_raised_total,
    COALESCE(SUM(CASE WHEN p.stripe_livemode IS TRUE THEN GREATEST(0, p.amount - COALESCE(p.refunded_amount, 0)) ELSE 0 END), 0)::numeric(12, 2) AS live_net_raised,
    COALESCE(SUM(CASE WHEN p.stripe_livemode IS FALSE THEN GREATEST(0, p.amount - COALESCE(p.refunded_amount, 0)) ELSE 0 END), 0)::numeric(12, 2) AS sandbox_net_raised,
    COALESCE(SUM(CASE WHEN p.stripe_livemode IS NULL THEN GREATEST(0, p.amount - COALESCE(p.refunded_amount, 0)) ELSE 0 END), 0)::numeric(12, 2) AS unclassified_net_raised,
    COUNT(*)::integer AS verified_payment_count,
    COUNT(DISTINCT p.user_id)::integer AS verified_donor_count
  FROM public.payments p
  WHERE p.campaign_id = p_campaign_id
    AND p.is_mock = false
    AND COALESCE(p.verified_source, '') <> 'mock_test'
    AND p.status IN ('succeeded', 'partially_refunded')
    AND GREATEST(0, p.amount - COALESCE(p.refunded_amount, 0)) > 0;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.get_campaign_funding_progress(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_campaign_funding_progress(uuid) TO anon, authenticated, service_role;

-- 4. Atomic payment refund & distribution reconciliation RPC (prevents partial refund state / out-of-order regressions)
CREATE OR REPLACE FUNCTION public.reconcile_payment_refund_tx(
  p_payment_id uuid,
  p_refunded_amount numeric,
  p_refunded_at timestamp with time zone DEFAULT timezone('utc'::text, now()),
  p_notes text DEFAULT NULL
)
RETURNS TABLE (
  payment_id uuid,
  previous_status text,
  next_status text,
  effective_refunded_amount numeric(10, 2),
  net_remaining numeric(10, 2),
  adjusted_distributions_count integer
) AS $$
DECLARE
  v_pay public.payments%ROWTYPE;
  v_effective_refund numeric(10, 2);
  v_net numeric(10, 2);
  v_next_status text;
  v_dist_count integer := 0;
  v_note text;
BEGIN
  IF p_refunded_amount IS NULL OR p_refunded_amount < 0 THEN
    RAISE EXCEPTION 'Refund amount must be a non-negative number (received %)', p_refunded_amount
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_pay
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment % not found during refund reconciliation', p_payment_id
      USING ERRCODE = 'P0002';
  END IF;

  IF p_refunded_amount > COALESCE(v_pay.amount, 0) THEN
    RAISE EXCEPTION 'Refund amount % exceeds original payment amount %', p_refunded_amount, v_pay.amount
      USING ERRCODE = '22023';
  END IF;

  -- Monotonic refund clamping so out-of-order older partial refund events cannot reduce prior refunded amount
  v_effective_refund := ROUND(
    LEAST(
      GREATEST(COALESCE(v_pay.amount, 0), 0),
      GREATEST(COALESCE(v_pay.refunded_amount, 0), p_refunded_amount, 0)
    ),
    2
  );
  v_net := GREATEST(0, ROUND(COALESCE(v_pay.amount, 0) - v_effective_refund, 2));

  IF v_effective_refund <= 0 THEN
    v_next_status := v_pay.status;
  ELSIF v_net <= 0 THEN
    v_next_status := 'refunded';
  ELSE
    v_next_status := 'partially_refunded';
  END IF;

  IF v_next_status = 'refunded' THEN
    v_note := COALESCE(p_notes, 'Cancelled due to full payment refund.');
    UPDATE public.charity_distributions
    SET distribution_status = 'cancelled',
        notes = v_note
    WHERE charity_distributions.payment_id = p_payment_id
      AND distribution_status IN ('planned', 'pending_settlement');
    GET DIAGNOSTICS v_dist_count = ROW_COUNT;
  ELSIF v_next_status = 'partially_refunded' THEN
    v_note := COALESCE(p_notes, 'Adjusted after partial refund.');
    UPDATE public.charity_distributions
    SET amount = ROUND(((v_net * allocated_percentage) / 100.0), 2),
        notes = v_note
    WHERE charity_distributions.payment_id = p_payment_id
      AND distribution_status IN ('planned', 'pending_settlement');
    GET DIAGNOSTICS v_dist_count = ROW_COUNT;
  END IF;

  UPDATE public.payments
  SET status = v_next_status,
      refunded_amount = v_effective_refund,
      refunded_at = CASE
        WHEN v_effective_refund > COALESCE(v_pay.refunded_amount, 0)
          THEN COALESCE(p_refunded_at, timezone('utc'::text, now()))
        ELSE COALESCE(v_pay.refunded_at, p_refunded_at)
      END
  WHERE id = p_payment_id;

  RETURN QUERY SELECT
    p_payment_id,
    v_pay.status,
    v_next_status,
    v_effective_refund,
    v_net,
    v_dist_count;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.reconcile_payment_refund_tx(uuid, numeric, timestamp with time zone, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_payment_refund_tx(uuid, numeric, timestamp with time zone, text) TO service_role;

-- 5. Extend public.campaign_viability_assessments for finite campaigns + versioned provenance
ALTER TABLE public.campaign_viability_assessments
  DROP CONSTRAINT IF EXISTS campaign_viability_assessments_campaign_id_fkey;

ALTER TABLE public.campaign_viability_assessments
  ADD COLUMN IF NOT EXISTS funding_campaign_id uuid REFERENCES public.campaigns(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS charity_id uuid REFERENCES public.charities(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS entity_kind text NOT NULL DEFAULT 'charity_benchmark'
    CHECK (entity_kind IN ('campaign', 'charity_benchmark', 'research_fixture')),
  ADD COLUMN IF NOT EXISTS model_version text NOT NULL DEFAULT '1.0.0',
  ADD COLUMN IF NOT EXISTS feature_schema_version text NOT NULL DEFAULT 'mdcc_48h_56_v1',
  ADD COLUMN IF NOT EXISTS explanation_output_type text NOT NULL DEFAULT 'raw_probability_rf',
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'completed'
    CHECK (status IN ('completed', 'ineligible', 'insufficient_data', 'unsupported_currency', 'failed')),
  ADD COLUMN IF NOT EXISTS observation_cutoff_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS feature_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS data_quality_warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS research_benchmark_status text NOT NULL DEFAULT 'External Crowdfunding Viability Benchmark (GoFundMe Reference)',
  ADD COLUMN IF NOT EXISTS attribution_audit jsonb;

-- Backfill charity_id on existing historical benchmark rows without altering scores or model fields
UPDATE public.campaign_viability_assessments a
SET charity_id = a.campaign_id
WHERE a.entity_kind = 'charity_benchmark'
  AND a.charity_id IS NULL
  AND EXISTS (SELECT 1 FROM public.charities c WHERE c.id = a.campaign_id);

ALTER TABLE public.campaign_viability_assessments
  DROP CONSTRAINT IF EXISTS chk_assessments_model_version_nonempty,
  ADD CONSTRAINT chk_assessments_model_version_nonempty
    CHECK (char_length(btrim(model_version)) > 0);

ALTER TABLE public.campaign_viability_assessments
  DROP CONSTRAINT IF EXISTS chk_assessments_entity_refs,
  ADD CONSTRAINT chk_assessments_entity_refs CHECK (
    (entity_kind IN ('campaign', 'research_fixture') AND funding_campaign_id IS NOT NULL AND funding_campaign_id = campaign_id)
    OR (entity_kind = 'charity_benchmark' AND funding_campaign_id IS NULL AND charity_id IS NOT NULL AND charity_id = campaign_id)
  );

CREATE INDEX IF NOT EXISTS idx_assessments_funding_campaign_id
  ON public.campaign_viability_assessments(funding_campaign_id);
CREATE INDEX IF NOT EXISTS idx_assessments_charity_id
  ON public.campaign_viability_assessments(charity_id);
CREATE INDEX IF NOT EXISTS idx_assessments_model_version
  ON public.campaign_viability_assessments(model_version);

-- Preserve immutable historical assessments while allowing separate versioned initial_48h research runs
DROP INDEX IF EXISTS public.idx_unique_campaign_initial_48h_assessment;
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_campaign_initial_48h_assessment
  ON public.campaign_viability_assessments (campaign_id, model_version)
  WHERE (assessment_type = 'initial_48h');
