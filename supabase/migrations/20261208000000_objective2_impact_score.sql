-- ============================================================
-- OBJECTIVE 2: IMPACT SCORE ENGINE & ACTIVITY VERIFICATION MIGRATION
-- Additive, idempotent, backward-compatible with Objective 1.
-- Depends on: 20261207000000_objective1_complete.sql
-- Timezone standard for calendar-month scoring caps: Asia/Kolkata
-- ============================================================

-- 1. Extend public.profiles with read-only aggregate Impact Score & referral code
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS impact_score_all_time integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS referral_code text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_referral_code
  ON public.profiles(referral_code)
  WHERE (referral_code IS NOT NULL);

-- Generate deterministic non-guessable referral code for new profiles if missing
CREATE OR REPLACE FUNCTION public.assign_default_referral_code()
RETURNS trigger AS $$
BEGIN
  IF NEW.referral_code IS NULL OR btrim(NEW.referral_code) = '' THEN
    NEW.referral_code := 'FDR-' || upper(substr(replace(NEW.id::text, '-', ''), 1, 8));
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_assign_default_referral_code ON public.profiles;
CREATE TRIGGER trg_assign_default_referral_code
  BEFORE INSERT ON public.profiles
  FOR EACH ROW EXECUTE PROCEDURE public.assign_default_referral_code();

-- Backfill referral codes safely for existing profiles missing one
UPDATE public.profiles
SET referral_code = 'FDR-' || upper(substr(replace(id::text, '-', ''), 1, 8))
WHERE referral_code IS NULL OR btrim(referral_code) = '';

-- Harden profile guard trigger so non-admin users cannot alter impact_score_all_time
CREATE OR REPLACE FUNCTION public.guard_profile_privileged_columns()
RETURNS trigger AS $$
BEGIN
  -- Allow trusted server-side engine writes and service-role calls
  IF current_setting('app.impact_engine_write', true) = 'true' THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.role IS DISTINCT FROM 'user'
         OR NEW.account_status IS DISTINCT FROM 'active'
         OR COALESCE(NEW.impact_score_all_time, 0) <> 0 THEN
        RAISE EXCEPTION 'Only system processes or administrators can set privileged profile fields'
          USING ERRCODE = '42501';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.role IS DISTINCT FROM OLD.role
         OR NEW.account_status IS DISTINCT FROM OLD.account_status
         OR NEW.impact_score_all_time IS DISTINCT FROM OLD.impact_score_all_time THEN
        RAISE EXCEPTION 'Only system processes or administrators can modify privileged profile fields'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 2. Upgrade public.scores into the Auditable Impact Activity Ledger
-- Reuses existing public.scores table without creating a duplicate activity table.
ALTER TABLE public.scores
  ADD COLUMN IF NOT EXISTS activity_type text NOT NULL DEFAULT 'legacy_manual'
    CHECK (activity_type IN ('donation', 'recurring_giving', 'volunteering', 'referral', 'sharing', 'reversal', 'legacy_manual')),
  ADD COLUMN IF NOT EXISTS source_reference text,
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS points_awarded integer,
  ADD COLUMN IF NOT EXISTS raw_points integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS activity_status text NOT NULL DEFAULT 'active'
    CHECK (activity_status IN ('pending', 'active', 'reversed', 'cancelled')),
  ADD COLUMN IF NOT EXISTS verification_status text NOT NULL DEFAULT 'verified'
    CHECK (verification_status IN ('pending', 'verified', 'rejected', 'reversed')),
  ADD COLUMN IF NOT EXISTS period_month text,
  ADD COLUMN IF NOT EXISTS reversal_of_id uuid REFERENCES public.scores(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS verified_at timestamp with time zone;

-- Backfill new ledger columns on pre-existing rows
UPDATE public.scores
SET
  points_awarded = COALESCE(points_awarded, score),
  raw_points = CASE WHEN raw_points = 0 THEN GREATEST(0, COALESCE(score, 0)) ELSE raw_points END,
  period_month = COALESCE(
    period_month,
    to_char(COALESCE(created_at, (score_date::text || 'T00:00:00Z')::timestamptz) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')
  ),
  verified_at = COALESCE(verified_at, created_at)
WHERE points_awarded IS NULL OR period_month IS NULL OR verified_at IS NULL;

-- Unique database-level constraint on idempotency_key (prevents concurrent double-awards/double-reversals)
CREATE UNIQUE INDEX IF NOT EXISTS idx_scores_idempotency_key
  ON public.scores(idempotency_key)
  WHERE (idempotency_key IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_scores_user_period_type
  ON public.scores(user_id, period_month, activity_type);

CREATE INDEX IF NOT EXISTS idx_scores_source_reference
  ON public.scores(source_reference)
  WHERE (source_reference IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_scores_period_month
  ON public.scores(period_month);

CREATE INDEX IF NOT EXISTS idx_scores_reversal_of_id
  ON public.scores(reversal_of_id)
  WHERE (reversal_of_id IS NOT NULL);

-- Keep legacy `score` column synchronized with `points_awarded` and protect ledger immutability
CREATE OR REPLACE FUNCTION public.guard_scores_ledger_mutations()
RETURNS trigger AS $$
BEGIN
  IF NEW.points_awarded IS NOT NULL THEN
    NEW.score := NEW.points_awarded;
  ELSIF NEW.score IS NOT NULL THEN
    NEW.points_awarded := NEW.score;
  END IF;

  IF NEW.period_month IS NULL THEN
    NEW.period_month := to_char(COALESCE(NEW.created_at, timezone('utc'::text, now())) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM');
  END IF;

  -- Block direct client mutations from authenticated non-admin users
  IF current_setting('app.impact_engine_write', true) <> 'true'
     AND auth.uid() IS NOT NULL
     AND NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Impact ledger entries cannot be directly created or modified by users'
      USING ERRCODE = '42501';
  END IF;

  -- Enforce append-only audit integrity on existing ledger entries (even for admins)
  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.score IS DISTINCT FROM OLD.score
       OR NEW.points_awarded IS DISTINCT FROM OLD.points_awarded
       OR NEW.activity_type IS DISTINCT FROM OLD.activity_type
       OR NEW.source_reference IS DISTINCT FROM OLD.source_reference
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
       OR NEW.period_month IS DISTINCT FROM OLD.period_month THEN
      RAISE EXCEPTION 'Ledger financial/point fields are immutable; record a reversal entry instead'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_guard_scores_ledger_mutations ON public.scores;
CREATE TRIGGER trg_guard_scores_ledger_mutations
  BEFORE INSERT OR UPDATE ON public.scores
  FOR EACH ROW EXECUTE PROCEDURE public.guard_scores_ledger_mutations();

-- Prevent direct DELETE of audited ledger entries unless explicitly run by privileged migration/service_role without user auth
CREATE OR REPLACE FUNCTION public.prevent_scores_ledger_delete()
RETURNS trigger AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Audited impact ledger records cannot be deleted; use reversal entries instead'
      USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_prevent_scores_ledger_delete ON public.scores;
CREATE TRIGGER trg_prevent_scores_ledger_delete
  BEFORE DELETE ON public.scores
  FOR EACH ROW EXECUTE PROCEDURE public.prevent_scores_ledger_delete();

-- Lock down RLS on public.scores: drop legacy permissive user write & public read policies
ALTER TABLE public.scores ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Scores are viewable by authenticated users" ON public.scores;
DROP POLICY IF EXISTS "Users can manage their own scores" ON public.scores;
DROP POLICY IF EXISTS "Users can insert their own scores" ON public.scores;
DROP POLICY IF EXISTS "Users can update their own scores" ON public.scores;
DROP POLICY IF EXISTS "Users can delete their own scores" ON public.scores;
DROP POLICY IF EXISTS "Users can view their own scores" ON public.scores;
DROP POLICY IF EXISTS "Admins have full access on scores" ON public.scores;

CREATE POLICY "Users can view their own scores"
  ON public.scores FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Admins have full access on scores"
  ON public.scores FOR ALL
  USING (public.is_admin(auth.uid()))
  WITH CHECK (public.is_admin(auth.uid()));

-- 3. Monthly Impact Summary & Concurrency Cap Lock Table (100 pts/month max)
CREATE TABLE IF NOT EXISTS public.impact_monthly_summaries (
  user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
  period_month text NOT NULL CHECK (period_month ~ '^\d{4}-\d{2}$'),
  donation_points integer NOT NULL DEFAULT 0 CHECK (donation_points >= 0 AND donation_points <= 30),
  recurring_points integer NOT NULL DEFAULT 0 CHECK (recurring_points >= 0 AND recurring_points <= 25),
  volunteering_points integer NOT NULL DEFAULT 0 CHECK (volunteering_points >= 0 AND volunteering_points <= 20),
  referral_points integer NOT NULL DEFAULT 0 CHECK (referral_points >= 0 AND referral_points <= 15),
  sharing_points integer NOT NULL DEFAULT 0 CHECK (sharing_points >= 0 AND sharing_points <= 10),
  total_points integer NOT NULL DEFAULT 0 CHECK (total_points >= 0 AND total_points <= 100),
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  PRIMARY KEY (user_id, period_month)
);

ALTER TABLE public.impact_monthly_summaries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own monthly impact summaries" ON public.impact_monthly_summaries;
CREATE POLICY "Users can view their own monthly impact summaries"
  ON public.impact_monthly_summaries FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Admins have full access on monthly impact summaries" ON public.impact_monthly_summaries;
CREATE POLICY "Admins have full access on monthly impact summaries"
  ON public.impact_monthly_summaries FOR ALL
  USING (public.is_admin(auth.uid()))
  WITH CHECK (public.is_admin(auth.uid()));

CREATE INDEX IF NOT EXISTS idx_impact_monthly_summaries_period_total
  ON public.impact_monthly_summaries(period_month, total_points DESC);

-- 4. Volunteering Submissions & Admin/Charity Verification Table
CREATE TABLE IF NOT EXISTS public.volunteer_submissions (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
  charity_id uuid REFERENCES public.charities(id) ON DELETE CASCADE NOT NULL,
  activity_date date NOT NULL,
  hours numeric(4, 2) NOT NULL CHECK (hours >= 0.5 AND hours <= 12),
  approved_hours numeric(4, 2) CHECK (approved_hours IS NULL OR (approved_hours >= 0.5 AND approved_hours <= 12)),
  description text NOT NULL,
  proof_url text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'revoked')),
  reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  review_notes text,
  verified_at timestamp with time zone,
  period_month text NOT NULL CHECK (period_month ~ '^\d{4}-\d{2}$'),
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_volunteer_submission
  ON public.volunteer_submissions(user_id, charity_id, activity_date)
  WHERE (status IN ('pending', 'approved'));

CREATE INDEX IF NOT EXISTS idx_volunteer_submissions_user_status
  ON public.volunteer_submissions(user_id, status);

ALTER TABLE public.volunteer_submissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own volunteer submissions" ON public.volunteer_submissions;
CREATE POLICY "Users can view their own volunteer submissions"
  ON public.volunteer_submissions FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can submit pending volunteer logs" ON public.volunteer_submissions;
CREATE POLICY "Users can submit pending volunteer logs"
  ON public.volunteer_submissions FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND status = 'pending'
    AND reviewed_by IS NULL
    AND approved_hours IS NULL
    AND verified_at IS NULL
  );

DROP POLICY IF EXISTS "Admins have full access on volunteer submissions" ON public.volunteer_submissions;
CREATE POLICY "Admins have full access on volunteer submissions"
  ON public.volunteer_submissions FOR ALL
  USING (public.is_admin(auth.uid()))
  WITH CHECK (public.is_admin(auth.uid()));

DROP TRIGGER IF EXISTS update_volunteer_submissions_updated_at ON public.volunteer_submissions;
CREATE TRIGGER update_volunteer_submissions_updated_at
  BEFORE UPDATE ON public.volunteer_submissions
  FOR EACH ROW EXECUTE PROCEDURE public.update_updated_at_column();

-- 5. Referral Tracking & Qualification Table
CREATE TABLE IF NOT EXISTS public.referrals (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  referrer_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
  referred_user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL UNIQUE,
  referral_code text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'qualified', 'rewarded', 'rejected', 'reversed')),
  qualifying_payment_id uuid REFERENCES public.payments(id) ON DELETE SET NULL,
  qualified_at timestamp with time zone,
  rewarded_at timestamp with time zone,
  rejection_reason text,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  CONSTRAINT chk_no_self_referral CHECK (referrer_id <> referred_user_id)
);

CREATE INDEX IF NOT EXISTS idx_referrals_referrer_status ON public.referrals(referrer_id, status);

ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own referrals" ON public.referrals;
CREATE POLICY "Users can view their own referrals"
  ON public.referrals FOR SELECT
  USING (auth.uid() = referrer_id OR auth.uid() = referred_user_id);

DROP POLICY IF EXISTS "Admins have full access on referrals" ON public.referrals;
CREATE POLICY "Admins have full access on referrals"
  ON public.referrals FOR ALL
  USING (public.is_admin(auth.uid()))
  WITH CHECK (public.is_admin(auth.uid()));

DROP TRIGGER IF EXISTS update_referrals_updated_at ON public.referrals;
CREATE TRIGGER update_referrals_updated_at
  BEFORE UPDATE ON public.referrals
  FOR EACH ROW EXECUTE PROCEDURE public.update_updated_at_column();

-- 6. Campaign Share Attribution Table (Tracked external link visits & monthly uniqueness)
CREATE TABLE IF NOT EXISTS public.campaign_shares (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
  charity_id uuid REFERENCES public.charities(id) ON DELETE CASCADE NOT NULL,
  share_token text NOT NULL UNIQUE,
  channel text NOT NULL DEFAULT 'link',
  status text NOT NULL DEFAULT 'pending_verification'
    CHECK (status IN ('pending_verification', 'verified', 'rejected')),
  period_month text NOT NULL CHECK (period_month ~ '^\d{4}-\d{2}$'),
  visitor_fingerprint text,
  ip_hash text,
  click_count integer NOT NULL DEFAULT 0,
  verified_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- At most one active/pending/verified share link per user + campaign + month
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_share_user_charity_month
  ON public.campaign_shares(user_id, charity_id, period_month);

-- Extra safeguard: at most one verified share reward per user + campaign + month
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_verified_share_user_charity_month
  ON public.campaign_shares(user_id, charity_id, period_month)
  WHERE (status = 'verified');

CREATE INDEX IF NOT EXISTS idx_campaign_shares_user_period
  ON public.campaign_shares(user_id, period_month);

ALTER TABLE public.campaign_shares ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own campaign shares" ON public.campaign_shares;
CREATE POLICY "Users can view their own campaign shares"
  ON public.campaign_shares FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Admins have full access on campaign shares" ON public.campaign_shares;
CREATE POLICY "Admins have full access on campaign shares"
  ON public.campaign_shares FOR ALL
  USING (public.is_admin(auth.uid()))
  WITH CHECK (public.is_admin(auth.uid()));

DROP TRIGGER IF EXISTS update_campaign_shares_updated_at ON public.campaign_shares;
CREATE TRIGGER update_campaign_shares_updated_at
  BEFORE UPDATE ON public.campaign_shares
  FOR EACH ROW EXECUTE PROCEDURE public.update_updated_at_column();

-- 7. Atomic Concurrency-Safe Award & Reversal Functions (PL/pgSQL)
CREATE OR REPLACE FUNCTION public.recalculate_user_impact_totals(
  p_user_id uuid,
  p_period_month text
)
RETURNS TABLE(
  donation_points integer,
  recurring_points integer,
  volunteering_points integer,
  referral_points integer,
  sharing_points integer,
  total_points integer,
  all_time_points integer
) AS $$
DECLARE
  v_don integer := 0;
  v_rec integer := 0;
  v_vol integer := 0;
  v_ref integer := 0;
  v_shr integer := 0;
  v_tot integer := 0;
  v_all integer := 0;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Forbidden: recalculation restricted to trusted server or admin execution' USING ERRCODE = '42501';
  END IF;

  -- Sum net points per category in the specified calendar month (original + associated reversals)
  WITH month_rows AS (
    SELECT
      s.id,
      s.activity_type,
      s.points_awarded,
      COALESCE(orig.activity_type, s.activity_type) AS effective_category
    FROM public.scores s
    LEFT JOIN public.scores orig ON orig.id = s.reversal_of_id
    WHERE s.user_id = p_user_id
      AND s.period_month = p_period_month
      AND s.activity_status IN ('active', 'reversed')
      AND s.verification_status IN ('verified', 'reversed')
  )
  SELECT
    GREATEST(0, LEAST(30, COALESCE(SUM(CASE WHEN effective_category = 'donation' THEN points_awarded ELSE 0 END), 0))),
    GREATEST(0, LEAST(25, COALESCE(SUM(CASE WHEN effective_category = 'recurring_giving' THEN points_awarded ELSE 0 END), 0))),
    GREATEST(0, LEAST(20, COALESCE(SUM(CASE WHEN effective_category = 'volunteering' THEN points_awarded ELSE 0 END), 0))),
    GREATEST(0, LEAST(15, COALESCE(SUM(CASE WHEN effective_category = 'referral' THEN points_awarded ELSE 0 END), 0))),
    GREATEST(0, LEAST(10, COALESCE(SUM(CASE WHEN effective_category = 'sharing' THEN points_awarded ELSE 0 END), 0)))
  INTO v_don, v_rec, v_vol, v_ref, v_shr
  FROM month_rows;

  v_tot := LEAST(100, v_don + v_rec + v_vol + v_ref + v_shr);

  INSERT INTO public.impact_monthly_summaries (
    user_id, period_month,
    donation_points, recurring_points, volunteering_points, referral_points, sharing_points, total_points
  ) VALUES (
    p_user_id, p_period_month, v_don, v_rec, v_vol, v_ref, v_shr, v_tot
  )
  ON CONFLICT (user_id, period_month) DO UPDATE SET
    donation_points = EXCLUDED.donation_points,
    recurring_points = EXCLUDED.recurring_points,
    volunteering_points = EXCLUDED.volunteering_points,
    referral_points = EXCLUDED.referral_points,
    sharing_points = EXCLUDED.sharing_points,
    total_points = EXCLUDED.total_points,
    updated_at = timezone('utc'::text, now());

  SELECT GREATEST(0, COALESCE(SUM(points_awarded), 0))
  INTO v_all
  FROM public.scores
  WHERE user_id = p_user_id
    AND activity_status IN ('active', 'reversed')
    AND verification_status IN ('verified', 'reversed');

  PERFORM set_config('app.impact_engine_write', 'true', true);
  UPDATE public.profiles
  SET impact_score_all_time = v_all
  WHERE id = p_user_id;

  RETURN QUERY SELECT v_don, v_rec, v_vol, v_ref, v_shr, v_tot, v_all;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.award_impact_points(
  p_user_id uuid,
  p_activity_type text,
  p_source_reference text,
  p_idempotency_key text,
  p_raw_points integer,
  p_period_month text,
  p_action text,
  p_description text,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb AS $$
DECLARE
  v_existing record;
  v_summary record;
  v_cap integer;
  v_used integer;
  v_remaining_cat integer;
  v_remaining_month integer;
  v_awarded integer;
  v_new_id uuid;
  v_totals record;
  v_score_date date;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Forbidden: scoring RPC restricted to trusted server or admin execution' USING ERRCODE = '42501';
  END IF;

  IF p_activity_type NOT IN ('donation', 'recurring_giving', 'volunteering', 'referral', 'sharing') THEN
    RAISE EXCEPTION 'Invalid activity_type: %', p_activity_type USING ERRCODE = '22023';
  END IF;

  IF p_raw_points < 0 THEN
    RAISE EXCEPTION 'p_raw_points must be non-negative' USING ERRCODE = '22023';
  END IF;

  -- Idempotency check
  SELECT id, points_awarded, period_month, activity_type
  INTO v_existing
  FROM public.scores
  WHERE idempotency_key = p_idempotency_key
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'already_awarded', true,
      'ledger_id', v_existing.id,
      'points_awarded', v_existing.points_awarded,
      'period_month', v_existing.period_month
    );
  END IF;

  -- Lock (user_id, period_month) row so concurrent requests cannot exceed monthly caps
  INSERT INTO public.impact_monthly_summaries (user_id, period_month)
  VALUES (p_user_id, p_period_month)
  ON CONFLICT (user_id, period_month) DO NOTHING;

  SELECT * INTO v_summary
  FROM public.impact_monthly_summaries
  WHERE user_id = p_user_id AND period_month = p_period_month
  FOR UPDATE;

  v_cap := CASE p_activity_type
    WHEN 'donation' THEN 30
    WHEN 'recurring_giving' THEN 25
    WHEN 'volunteering' THEN 20
    WHEN 'referral' THEN 15
    WHEN 'sharing' THEN 10
  END;

  v_used := CASE p_activity_type
    WHEN 'donation' THEN v_summary.donation_points
    WHEN 'recurring_giving' THEN v_summary.recurring_points
    WHEN 'volunteering' THEN v_summary.volunteering_points
    WHEN 'referral' THEN v_summary.referral_points
    WHEN 'sharing' THEN v_summary.sharing_points
  END;

  v_remaining_cat := GREATEST(0, v_cap - v_used);
  v_remaining_month := GREATEST(0, 100 - v_summary.total_points);
  v_awarded := LEAST(p_raw_points, v_remaining_cat, v_remaining_month);
  v_score_date := (timezone('Asia/Kolkata', now()))::date;

  PERFORM set_config('app.impact_engine_write', 'true', true);

  INSERT INTO public.scores (
    user_id,
    score,
    points_awarded,
    raw_points,
    score_date,
    action,
    description,
    activity_type,
    source_reference,
    idempotency_key,
    activity_status,
    verification_status,
    period_month,
    metadata,
    verified_at
  ) VALUES (
    p_user_id,
    v_awarded,
    v_awarded,
    p_raw_points,
    v_score_date,
    p_action,
    p_description,
    p_activity_type,
    p_source_reference,
    p_idempotency_key,
    'active',
    'verified',
    p_period_month,
    COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
      'category_cap', v_cap,
      'category_used_before', v_used,
      'partial_cap_applied', (v_awarded < p_raw_points)
    ),
    timezone('utc'::text, now())
  )
  ON CONFLICT (idempotency_key) WHERE (idempotency_key IS NOT NULL) DO NOTHING
  RETURNING id INTO v_new_id;

  IF v_new_id IS NULL THEN
    SELECT id, points_awarded, period_month INTO v_existing
    FROM public.scores WHERE idempotency_key = p_idempotency_key LIMIT 1;

    RETURN jsonb_build_object(
      'already_awarded', true,
      'ledger_id', v_existing.id,
      'points_awarded', v_existing.points_awarded,
      'period_month', v_existing.period_month
    );
  END IF;

  SELECT * INTO v_totals FROM public.recalculate_user_impact_totals(p_user_id, p_period_month);

  RETURN jsonb_build_object(
    'already_awarded', false,
    'ledger_id', v_new_id,
    'points_awarded', v_awarded,
    'raw_points', p_raw_points,
    'cap_reached', (v_awarded = 0 AND p_raw_points > 0),
    'partial_award', (v_awarded > 0 AND v_awarded < p_raw_points),
    'period_month', p_period_month,
    'monthly_total', v_totals.total_points,
    'all_time_total', v_totals.all_time_points
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.reverse_impact_points(
  p_source_reference text,
  p_reversal_idempotency_key text,
  p_target_remaining_points integer,
  p_reason text DEFAULT 'Activity reversed or refunded',
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb AS $$
DECLARE
  v_existing record;
  v_orig record;
  v_prev_reversed integer := 0;
  v_current_net integer := 0;
  v_target integer;
  v_delta integer;
  v_new_id uuid;
  v_totals record;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Forbidden: reversal RPC restricted to trusted server or admin execution' USING ERRCODE = '42501';
  END IF;

  SELECT id, points_awarded, period_month
  INTO v_existing
  FROM public.scores
  WHERE idempotency_key = p_reversal_idempotency_key
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'already_reversed', true,
      'ledger_id', v_existing.id,
      'points_reversed', ABS(v_existing.points_awarded),
      'period_month', v_existing.period_month
    );
  END IF;

  SELECT *
  INTO v_orig
  FROM public.scores
  WHERE source_reference = p_source_reference
    AND activity_type <> 'reversal'
    AND points_awarded > 0
  ORDER BY created_at ASC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'already_reversed', false,
      'not_found', true,
      'points_reversed', 0
    );
  END IF;

  -- Lock monthly summary row for concurrency safety
  INSERT INTO public.impact_monthly_summaries (user_id, period_month)
  VALUES (v_orig.user_id, v_orig.period_month)
  ON CONFLICT (user_id, period_month) DO NOTHING;

  PERFORM 1
  FROM public.impact_monthly_summaries
  WHERE user_id = v_orig.user_id AND period_month = v_orig.period_month
  FOR UPDATE;

  SELECT COALESCE(SUM(ABS(points_awarded)), 0)
  INTO v_prev_reversed
  FROM public.scores
  WHERE reversal_of_id = v_orig.id
    AND points_awarded < 0;

  v_current_net := GREATEST(0, v_orig.points_awarded - v_prev_reversed);
  v_target := GREATEST(0, LEAST(v_orig.points_awarded, COALESCE(p_target_remaining_points, 0)));
  v_delta := GREATEST(0, v_current_net - v_target);

  IF v_delta = 0 THEN
    RETURN jsonb_build_object(
      'already_reversed', false,
      'no_op', true,
      'points_reversed', 0,
      'period_month', v_orig.period_month
    );
  END IF;

  PERFORM set_config('app.impact_engine_write', 'true', true);

  INSERT INTO public.scores (
    user_id,
    score,
    points_awarded,
    raw_points,
    score_date,
    action,
    description,
    activity_type,
    source_reference,
    idempotency_key,
    activity_status,
    verification_status,
    period_month,
    reversal_of_id,
    metadata,
    verified_at
  ) VALUES (
    v_orig.user_id,
    -v_delta,
    -v_delta,
    0,
    (timezone('Asia/Kolkata', now()))::date,
    'reversal_' || v_orig.activity_type,
    p_reason,
    'reversal',
    p_source_reference,
    p_reversal_idempotency_key,
    'active',
    'verified',
    v_orig.period_month,
    v_orig.id,
    COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
      'original_activity_type', v_orig.activity_type,
      'original_points_awarded', v_orig.points_awarded,
      'target_remaining_points', v_target
    ),
    timezone('utc'::text, now())
  )
  RETURNING id INTO v_new_id;

  IF v_target = 0 THEN
    UPDATE public.scores
    SET activity_status = 'reversed',
        verification_status = 'reversed'
    WHERE id = v_orig.id;
  END IF;

  SELECT * INTO v_totals FROM public.recalculate_user_impact_totals(v_orig.user_id, v_orig.period_month);

  RETURN jsonb_build_object(
    'already_reversed', false,
    'ledger_id', v_new_id,
    'points_reversed', v_delta,
    'remaining_source_points', v_target,
    'period_month', v_orig.period_month,
    'monthly_total', v_totals.total_points,
    'all_time_total', v_totals.all_time_points
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- Restrict RPC execute permissions: anon and public have zero access; internal is_admin/service_role guard blocks non-admin users
REVOKE ALL ON FUNCTION public.recalculate_user_impact_totals(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.award_impact_points(uuid, text, text, text, integer, text, text, text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reverse_impact_points(text, text, integer, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recalculate_user_impact_totals(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.award_impact_points(uuid, text, text, text, integer, text, text, text, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reverse_impact_points(text, text, integer, text, jsonb) TO authenticated, service_role;
