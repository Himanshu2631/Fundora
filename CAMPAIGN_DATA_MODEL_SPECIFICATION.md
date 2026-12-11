# Campaign Data Model Specification (`public.campaigns` & Hardening Extensions)

**Migration:** [20261211000000_objective6_campaigns_and_hardening.sql](file:///c:/Users/himan/OneDrive/Desktop/Fundora/supabase/migrations/20261211000000_objective6_campaigns_and_hardening.sql)  
**Server Service:** [lib/campaigns/campaignService.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/campaigns/campaignService.js)

---

## 1. Separation Between Charities & Finite-Goal Campaigns

- **`public.charities` (Evergreen Partner NGOs):** Persistent verified philanthropic organizations accepting ongoing monthly membership splits (`user_charity_selections`) and general donations. They do **not** inherently possess finite funding deadlines or goal-failure outcomes.
- **`public.campaigns` (Finite-Goal Fundraising Campaigns):** Time-bounded projects linked to an active charity (`charity_id -> charities(id)`), defining explicit `funding_goal`, `currency`, `start_at`, `deadline_at`, and measurable final outcome (`outcome_status`).

---

## 2. `public.campaigns` Schema & Database Constraints

| Column | Type & Constraints | Purpose |
|---|---|---|
| `id` | `uuid PRIMARY KEY DEFAULT gen_random_uuid()` | Campaign identifier. |
| `charity_id` | `uuid NOT NULL REFERENCES public.charities(id) ON DELETE RESTRICT` | Parent vetted charity. |
| `title` | `text NOT NULL CHECK (char_length(btrim(title)) >= 3)` | Campaign title. |
| `description` | `text NOT NULL CHECK (char_length(btrim(description)) >= 10)` | Project narrative & budget breakdown. |
| `category`, `country` | `text NOT NULL DEFAULT 'Other'` / `'IN'` | Category & ISO country tag. |
| `image_url`, `num_body_photos` | `text DEFAULT ''`, `integer CHECK (>= 0)` | Media metadata. |
| `funding_goal` | `numeric(12,2) NOT NULL CHECK (funding_goal > 0)` | Explicit target (no default fallback allowed). |
| `currency` | `text NOT NULL DEFAULT 'INR' CHECK (upper(currency) IN ('INR', 'USD'))` | Supported campaign currency. |
| `start_at`, `deadline_at` | `timestamptz NOT NULL` | Launch and deadline boundaries (`deadline_at > start_at`, duration `48 hours` to `365 days`). |
| `publication_status` | `text NOT NULL DEFAULT 'draft' CHECK IN ('draft','published','closed','cancelled')` | Lifecycle state. |
| `outcome_status` | `text NOT NULL DEFAULT 'ongoing' CHECK IN ('ongoing','funded','underfunded','cancelled','outcome_unavailable')` | Post-deadline empirical outcome (`funded` if net raised >= goal, else `underfunded`). |
| `outcome_net_raised`, `outcome_recorded_at`, `closed_at`, `outcome_notes` | Nullable outcome audit columns | Immutable administrative outcome closure snapshot. |
| `is_research_fixture`, `fixture_kind` | `boolean DEFAULT false`, `CHECK IN ('mdcc_historical','synthetic_test','sandbox_demo')` | Separates hidden ML evaluation fixtures from donor-facing campaigns. |

---

## 3. Financial Extensions & Privacy-Safe Progress Derivation

- **`public.payments` Additions**:
  - `campaign_id uuid REFERENCES public.campaigns(id) ON DELETE SET NULL`
  - `event_occurred_at timestamptz` (Stripe charge/invoice creation timestamp)
  - `billing_period_start timestamptz`, `billing_period_end timestamptz`
  - `settled_after_deadline boolean NOT NULL DEFAULT false`
- **`public.charity_distributions` Addition**:
  - `campaign_id uuid REFERENCES public.campaigns(id) ON DELETE SET NULL`
- **No Mutable `total_raised` Column**: Donors cannot tamper with funding progress. Progress is derived strictly from verified non-mock `payments` (`is_mock = false`, `verified_source <> 'mock_test'`, `status IN ('succeeded', 'partially_refunded')`) via:
  - `public.get_campaign_funding_progress(p_campaign_id uuid)`: `SECURITY DEFINER`, `SET search_path = public, pg_temp`, enforces campaign visibility (`(publication_status IN ('published', 'closed') AND is_research_fixture = false) OR is_admin(auth.uid()) OR auth.role() = 'service_role'`), returns aggregate `net_raised_total`, `live_net_raised`, `sandbox_net_raised`, `unclassified_net_raised`, `verified_payment_count`, and `verified_donor_count` with zero donor PII or payment tokens.
  - Note: Direct campaign contributions (`payments.campaign_id = campaign.id`) are strictly separated from pooled monthly subscription allocations (`user_charity_selections`).
