-- ============================================================
-- CORRECTIVE MIGRATION: HARDEN SUBSCRIPTIONS RLS POLICIES
-- Discovered during Fundora-Staging Phase 5 security testing.
-- Drops legacy permissive user write policies added by
-- 20260623030000_billing_rls_policies.sql so donors cannot forge
-- active subscriptions or upgrade plan tiers directly via client
-- Supabase access. Reads remain scoped to own rows / admins, and
-- server-side Stripe routes/webhooks write via service_role.
-- ============================================================

ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can insert their own subscriptions" ON public.subscriptions;
DROP POLICY IF EXISTS "Users can update their own subscriptions" ON public.subscriptions;
