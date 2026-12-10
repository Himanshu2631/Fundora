-- ============================================================
-- OBJECTIVE 1: INTEGRATED DIGITAL PHILANTHROPY PLATFORM MIGRATION
-- Additive, idempotent, backward-compatible schema enhancements.
-- Never drops existing production tables or data.
-- ============================================================

-- 1. Extend public.profiles for account status and notification preferences
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS account_status text NOT NULL DEFAULT 'active'
    CHECK (account_status IN ('active', 'suspended', 'inactive')),
  ADD COLUMN IF NOT EXISTS pref_impact_milestones boolean NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS pref_charity_updates boolean NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_profiles_account_status ON public.profiles(account_status);

-- Prevent non-admin users from self-promoting role or bypassing account_status
CREATE OR REPLACE FUNCTION public.guard_profile_privileged_columns()
RETURNS trigger AS $$
BEGIN
  -- Allow trusted system/migration/service-role execution when auth.uid() is null
  IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.role IS DISTINCT FROM 'user' OR NEW.account_status IS DISTINCT FROM 'active' THEN
        RAISE EXCEPTION 'Only administrators can assign privileged role or account_status'
          USING ERRCODE = '42501';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.role IS DISTINCT FROM OLD.role OR NEW.account_status IS DISTINCT FROM OLD.account_status THEN
        RAISE EXCEPTION 'Only administrators can modify profile role or account_status'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_guard_profile_privileged_columns ON public.profiles;
CREATE TRIGGER trg_guard_profile_privileged_columns
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE PROCEDURE public.guard_profile_privileged_columns();

DROP POLICY IF EXISTS "Users can insert their own profile" ON public.profiles;
CREATE POLICY "Users can insert their own profile"
  ON public.profiles FOR INSERT
  WITH CHECK (auth.uid() = id AND role = 'user' AND account_status = 'active');

DROP POLICY IF EXISTS "Users can update their own profile" ON public.profiles;
CREATE POLICY "Users can update their own profile"
  ON public.profiles FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- 2. Extend public.charities with approval status and verification metadata
ALTER TABLE public.charities
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'Active'
    CHECK (status IN ('Active', 'Pending Vetting', 'Suspended')),
  ADD COLUMN IF NOT EXISTS verification_source text DEFAULT 'Independent ESG Registry',
  ADD COLUMN IF NOT EXISTS registration_number text DEFAULT '',
  ADD COLUMN IF NOT EXISTS verified_at timestamp with time zone;

CREATE INDEX IF NOT EXISTS idx_charities_status ON public.charities(status);

-- Allow public/authenticated users to only see Active charities, while Admins can see all
DROP POLICY IF EXISTS "Charities are viewable by everyone" ON public.charities;
CREATE POLICY "Charities are viewable by everyone"
  ON public.charities FOR SELECT
  USING (status = 'Active' OR public.is_admin(auth.uid()));

-- 3. Extend public.payments for one-time donations, partial/full refunds, mock isolation, and verified tracking
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.payments'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
  LOOP
    EXECUTE 'ALTER TABLE public.payments DROP CONSTRAINT ' || quote_ident(r.conname);
  END LOOP;
END $$;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_status_check
  CHECK (status IN ('succeeded', 'partially_refunded', 'failed', 'pending', 'refunded'));

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS payment_type text NOT NULL DEFAULT 'subscription'
    CHECK (payment_type IN ('subscription', 'one_time_donation')),
  ADD COLUMN IF NOT EXISTS charity_id uuid REFERENCES public.charities(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'inr',
  ADD COLUMN IF NOT EXISTS stripe_payment_intent_id text,
  ADD COLUMN IF NOT EXISTS stripe_checkout_session_id text,
  ADD COLUMN IF NOT EXISTS stripe_subscription_id text,
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS refunded_amount numeric(10, 2) DEFAULT 0 CHECK (refunded_amount >= 0),
  ADD COLUMN IF NOT EXISTS refunded_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS is_mock boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS verified_source text NOT NULL DEFAULT 'stripe_webhook'
    CHECK (verified_source IN ('stripe_webhook', 'mock_test', 'admin_manual'));

CREATE INDEX IF NOT EXISTS idx_payments_status ON public.payments(status);
CREATE INDEX IF NOT EXISTS idx_payments_payment_type ON public.payments(payment_type);
CREATE INDEX IF NOT EXISTS idx_payments_is_mock ON public.payments(is_mock);
CREATE INDEX IF NOT EXISTS idx_payments_payment_intent_id ON public.payments(stripe_payment_intent_id);
CREATE INDEX IF NOT EXISTS idx_payments_checkout_session_id ON public.payments(stripe_checkout_session_id);

-- Prevent users from forging or altering payment records directly via client Supabase access
DROP POLICY IF EXISTS "Users can insert their own payments" ON public.payments;
DROP POLICY IF EXISTS "Users can update their own payments" ON public.payments;

-- 4. Stripe Webhook Events table for atomic cross-event idempotency
CREATE TABLE IF NOT EXISTS public.stripe_webhook_events (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  stripe_event_id text NOT NULL UNIQUE,
  event_type text NOT NULL,
  status text NOT NULL DEFAULT 'processed',
  payload_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE public.stripe_webhook_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view webhook events" ON public.stripe_webhook_events;
CREATE POLICY "Admins can view webhook events"
  ON public.stripe_webhook_events FOR ALL
  USING (public.is_admin(auth.uid()))
  WITH CHECK (public.is_admin(auth.uid()));

CREATE INDEX IF NOT EXISTS idx_stripe_webhook_events_event_id ON public.stripe_webhook_events(stripe_event_id);

-- 5. Charity Distributions table (separates allocation preference from verified collection & settlement)
CREATE TABLE IF NOT EXISTS public.charity_distributions (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
  charity_id uuid REFERENCES public.charities(id) ON DELETE CASCADE NOT NULL,
  payment_id uuid REFERENCES public.payments(id) ON DELETE SET NULL,
  allocated_percentage integer NOT NULL CHECK (allocated_percentage >= 0 AND allocated_percentage <= 100),
  amount numeric(10, 2) NOT NULL CHECK (amount >= 0),
  currency text NOT NULL DEFAULT 'inr',
  distribution_status text NOT NULL DEFAULT 'planned'
    CHECK (distribution_status IN ('planned', 'pending_settlement', 'completed', 'cancelled')),
  settlement_mode text NOT NULL DEFAULT 'manual_admin_record'
    CHECK (settlement_mode IN ('manual_admin_record', 'external_verified')),
  settlement_reference text,
  settled_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  notes text,
  settled_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE public.charity_distributions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own charity distributions" ON public.charity_distributions;
CREATE POLICY "Users can view their own charity distributions"
  ON public.charity_distributions FOR SELECT
  USING (auth.uid() = user_id);

-- Drop unsafe user INSERT policy: only trusted server processes (service_role) and admins may create/modify distributions
DROP POLICY IF EXISTS "Users can insert their own pending distributions" ON public.charity_distributions;

DROP POLICY IF EXISTS "Admins have full access on charity distributions" ON public.charity_distributions;
CREATE POLICY "Admins have full access on charity distributions"
  ON public.charity_distributions FOR ALL
  USING (public.is_admin(auth.uid()))
  WITH CHECK (public.is_admin(auth.uid()));

CREATE INDEX IF NOT EXISTS idx_charity_distributions_user_id ON public.charity_distributions(user_id);
CREATE INDEX IF NOT EXISTS idx_charity_distributions_charity_id ON public.charity_distributions(charity_id);
CREATE INDEX IF NOT EXISTS idx_charity_distributions_payment_id ON public.charity_distributions(payment_id);
CREATE INDEX IF NOT EXISTS idx_charity_distributions_status ON public.charity_distributions(distribution_status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_distribution_payment_charity
  ON public.charity_distributions(payment_id, charity_id)
  WHERE (payment_id IS NOT NULL);

DROP TRIGGER IF EXISTS update_charity_distributions_updated_at ON public.charity_distributions;
CREATE TRIGGER update_charity_distributions_updated_at
  BEFORE UPDATE ON public.charity_distributions
  FOR EACH ROW EXECUTE PROCEDURE public.update_updated_at_column();

-- 6. Restrict direct Supabase SELECT access on ML campaign viability assessments to admins
DROP POLICY IF EXISTS "Assessments are viewable by everyone" ON public.campaign_viability_assessments;
DROP POLICY IF EXISTS "Admins can view all assessments" ON public.campaign_viability_assessments;
CREATE POLICY "Admins can view all assessments"
  ON public.campaign_viability_assessments FOR SELECT
  USING (public.is_admin(auth.uid()));
