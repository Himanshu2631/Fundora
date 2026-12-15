-- Additive Migration: Secure Sandbox Settlement Simulation Separation & Refund Reconciliation
-- Preserves all existing real distribution records and strictly separates simulated sandbox rows
-- from completed real charity transfers.

ALTER TABLE public.charity_distributions
  ADD COLUMN IF NOT EXISTS is_simulated boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS simulation_reference text,
  ADD COLUMN IF NOT EXISTS simulated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS simulated_at timestamp with time zone;

-- Replace status/mode CHECK constraints safely so 'simulated' & 'sandbox_simulation' are enforced cleanly
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.charity_distributions'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) ILIKE '%distribution_status%'
        OR pg_get_constraintdef(oid) ILIKE '%settlement_mode%'
        OR conname = 'charity_distributions_simulation_consistency_check'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.charity_distributions DROP CONSTRAINT IF EXISTS %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.charity_distributions
  ADD CONSTRAINT charity_distributions_distribution_status_check
    CHECK (distribution_status IN ('planned', 'pending_settlement', 'simulated', 'completed', 'cancelled')),
  ADD CONSTRAINT charity_distributions_settlement_mode_check
    CHECK (settlement_mode IN ('manual_admin_record', 'external_verified', 'sandbox_simulation')),
  ADD CONSTRAINT charity_distributions_simulation_consistency_check
    CHECK (
      (
        distribution_status = 'simulated'
        AND is_simulated = true
        AND settlement_mode = 'sandbox_simulation'
        AND simulation_reference IS NOT NULL
        AND length(btrim(simulation_reference)) >= 4
        AND simulated_at IS NOT NULL
        AND simulated_by IS NOT NULL
        AND settlement_reference IS NULL
        AND settled_at IS NULL
        AND settled_by IS NULL
      )
      OR (
        distribution_status = 'completed'
        AND is_simulated = false
        AND settlement_mode IN ('manual_admin_record', 'external_verified')
        AND simulation_reference IS NULL
        AND simulated_at IS NULL
        AND simulated_by IS NULL
      )
      OR (
        distribution_status IN ('planned', 'pending_settlement')
        AND is_simulated = false
        AND settlement_mode IN ('manual_admin_record', 'external_verified')
        AND simulation_reference IS NULL
        AND simulated_at IS NULL
        AND simulated_by IS NULL
      )
      OR (
        distribution_status = 'cancelled'
        AND (
          (
            is_simulated = true
            AND settlement_mode = 'sandbox_simulation'
            AND settlement_reference IS NULL
            AND settled_at IS NULL
            AND settled_by IS NULL
          )
          OR (
            is_simulated = false
            AND settlement_mode IN ('manual_admin_record', 'external_verified')
            AND simulation_reference IS NULL
            AND simulated_at IS NULL
            AND simulated_by IS NULL
          )
        )
      )
    );

CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_charity_distribution_simulation_reference
  ON public.charity_distributions(simulation_reference)
  WHERE (simulation_reference IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_charity_distributions_is_simulated
  ON public.charity_distributions(is_simulated);

-- Extend atomic refund reconciliation RPC so partial/full refunds also reconcile simulated sandbox distributions
-- without touching completed real distributions.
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

  -- Monotonic refund clamping so out-of-order older partial refund events never reduce already-recorded refund totals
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
        notes = CASE
          WHEN is_simulated THEN COALESCE(p_notes, 'Cancelled due to full payment refund (prior sandbox simulation voided).')
          ELSE v_note
        END
    WHERE charity_distributions.payment_id = p_payment_id
      AND distribution_status IN ('planned', 'pending_settlement', 'simulated');
    GET DIAGNOSTICS v_dist_count = ROW_COUNT;
  ELSIF v_next_status = 'partially_refunded' THEN
    v_note := COALESCE(p_notes, 'Adjusted after partial refund.');
    UPDATE public.charity_distributions
    SET amount = ROUND(((v_net * allocated_percentage) / 100.0), 2),
        notes = CASE
          WHEN is_simulated THEN COALESCE(p_notes, 'Simulated distribution amount adjusted after partial refund.')
          ELSE v_note
        END
    WHERE charity_distributions.payment_id = p_payment_id
      AND distribution_status IN ('planned', 'pending_settlement', 'simulated');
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
