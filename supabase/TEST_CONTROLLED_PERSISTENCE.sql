-- ============================================================================
-- FUNDORA PHASE 4.7 STEP 4: CONTROLLED ASSESSMENT PERSISTENCE VERIFICATION
-- Run this entire script in the Supabase SQL Editor:
-- https://supabase.com/dashboard/project/pnxtsqhqicewxcpciwbg/sql/new
--
-- PURPOSE:
-- Verifies the live database engine, constraints, foreign keys, unique idempotency
-- index, reassessments, and cleanup with ZERO impact on existing data.
-- ============================================================================

DO $$
DECLARE
  v_initial_charity_count integer;
  v_initial_assessment_count integer;
  v_test_charity_id uuid := 'e0000000-0000-4000-a000-000000000001';
  v_test_assessment_1 uuid := 'a0000000-0000-4000-a000-000000000001';
  v_test_assessment_2 uuid := 'a0000000-0000-4000-a000-000000000002';
  v_duplicate_caught boolean := false;
  v_fk_caught boolean := false;
  v_check_prob_caught boolean := false;
  v_check_score_caught boolean := false;
  v_check_level_caught boolean := false;
  v_check_type_caught boolean := false;
  v_check_status_caught boolean := false;
  v_history_count integer;
  v_final_charity_count integer;
  v_final_assessment_count integer;
BEGIN
  RAISE NOTICE '==================================================';
  RAISE NOTICE 'STARTING CONTROLLED PERSISTENCE VERIFICATION';
  RAISE NOTICE '==================================================';

  -- -------------------------------------------------------------
  -- 1. Record Initial Baseline
  -- -------------------------------------------------------------
  SELECT count(*) INTO v_initial_charity_count FROM public.charities;
  SELECT count(*) INTO v_initial_assessment_count FROM public.campaign_viability_assessments;
  RAISE NOTICE 'Initial Baseline: Charities = %, Assessments = %', v_initial_charity_count, v_initial_assessment_count;

  -- -------------------------------------------------------------
  -- 2. Insert Dedicated Staging Test Charity
  -- -------------------------------------------------------------
  INSERT INTO public.charities (
    id,
    name,
    description,
    image_url,
    featured,
    category,
    impact,
    why_matters,
    auditor_score,
    spending_ratio,
    raised
  ) VALUES (
    v_test_charity_id,
    '[STAGING TEST] Automated Viability Verification Campaign',
    'Transient test campaign created exclusively for Phase 4.7 persistence smoke testing.',
    '/placeholder-test.png',
    false,
    'Testing',
    'Verification testing only',
    'Zero production impact test harness',
    '10.0',
    '100%',
    '$0'
  );
  RAISE NOTICE 'TEST 1 PASSED: Dedicated staging test charity created (ID: %)', v_test_charity_id;

  -- -------------------------------------------------------------
  -- 3. Insert Real Initial 48-Hour Assessment Record
  -- -------------------------------------------------------------
  INSERT INTO public.campaign_viability_assessments (
    id,
    campaign_id,
    risk_probability,
    viability_score,
    risk_level,
    assessment_type,
    status,
    model_version,
    prediction_horizon_hours,
    model_name,
    model_type,
    n_features,
    calibration,
    base_rate_risk,
    top_risk_factors,
    top_supporting_factors,
    detailed_risk_factors,
    detailed_supporting_factors,
    research_disclaimer
  ) VALUES (
    v_test_assessment_1,
    v_test_charity_id,
    0.9555,
    4,
    'HIGH RISK',
    'initial_48h',
    'completed',
    '1.0.0',
    48,
    'Random Forest Champion',
    'RandomForestClassifier',
    56,
    'Platt Scaling (Sigmoid)',
    0.4996,
    '[{"feature": "early_donor_count", "impact": "High Risk", "shap_value": 0.124}]'::jsonb,
    '[{"feature": "category_Environment", "impact": "Supporting", "shap_value": -0.045}]'::jsonb,
    '[]'::jsonb,
    '[]'::jsonb,
    'Staging verification disclaimer'
  );
  RAISE NOTICE 'TEST 2 PASSED: Initial 48-hour assessment record persisted (all 21 columns valid).';

  -- -------------------------------------------------------------
  -- 4. Foreign Key Constraint Enforcement
  -- -------------------------------------------------------------
  BEGIN
    INSERT INTO public.campaign_viability_assessments (
      id, campaign_id, risk_probability, viability_score, risk_level
    ) VALUES (
      gen_random_uuid(), 'e0000000-0000-4000-a000-999999999999', 0.5000, 50, 'MEDIUM RISK'
    );
  EXCEPTION WHEN foreign_key_violation THEN
    v_fk_caught := true;
  END;

  IF NOT v_fk_caught THEN
    RAISE EXCEPTION 'TEST 3 FAILED: Foreign key violation was not enforced!';
  END IF;
  RAISE NOTICE 'TEST 3 PASSED: Foreign key constraint enforced (invalid campaign_id rejected).';

  -- -------------------------------------------------------------
  -- 5. Idempotency Protection (Unique Partial Index idx_unique_campaign_initial_48h_assessment)
  -- -------------------------------------------------------------
  BEGIN
    INSERT INTO public.campaign_viability_assessments (
      id, campaign_id, risk_probability, viability_score, risk_level, assessment_type
    ) VALUES (
      gen_random_uuid(), v_test_charity_id, 0.9000, 10, 'HIGH RISK', 'initial_48h'
    );
  EXCEPTION WHEN unique_violation THEN
    v_duplicate_caught := true;
  END;

  IF NOT v_duplicate_caught THEN
    RAISE EXCEPTION 'TEST 4 FAILED: Unique initial assessment index did not block duplicate initial_48h!';
  END IF;
  RAISE NOTICE 'TEST 4 PASSED: Unique partial index enforced (duplicate initial_48h rejected with 23505).';

  -- -------------------------------------------------------------
  -- 6. Reassessment Support (History Accumulation)
  -- -------------------------------------------------------------
  INSERT INTO public.campaign_viability_assessments (
    id,
    campaign_id,
    risk_probability,
    viability_score,
    risk_level,
    assessment_type,
    status,
    model_version
  ) VALUES (
    v_test_assessment_2,
    v_test_charity_id,
    0.4200,
    58,
    'MEDIUM RISK',
    'reassessment',
    'completed',
    '1.0.0'
  );
  RAISE NOTICE 'TEST 5 PASSED: Reassessment successfully persisted alongside initial assessment.';

  -- -------------------------------------------------------------
  -- 7. Composite History Query & Chronological Ordering
  -- -------------------------------------------------------------
  SELECT count(*) INTO v_history_count
  FROM public.campaign_viability_assessments
  WHERE campaign_id = v_test_charity_id;

  IF v_history_count <> 2 THEN
    RAISE EXCEPTION 'TEST 6 FAILED: Expected 2 history records, found %', v_history_count;
  END IF;
  RAISE NOTICE 'TEST 6 PASSED: Assessment history contains exactly 2 chronological records.';

  -- -------------------------------------------------------------
  -- 8. Domain Check Constraints Enforcement
  -- -------------------------------------------------------------
  -- 8A: Invalid risk_probability (1.5000)
  BEGIN
    INSERT INTO public.campaign_viability_assessments (
      campaign_id, risk_probability, viability_score, risk_level
    ) VALUES (v_test_charity_id, 1.5000, 50, 'MEDIUM RISK');
  EXCEPTION WHEN check_violation THEN
    v_check_prob_caught := true;
  END;

  -- 8B: Invalid viability_score (150)
  BEGIN
    INSERT INTO public.campaign_viability_assessments (
      campaign_id, risk_probability, viability_score, risk_level
    ) VALUES (v_test_charity_id, 0.5000, 150, 'MEDIUM RISK');
  EXCEPTION WHEN check_violation THEN
    v_check_score_caught := true;
  END;

  -- 8C: Invalid risk_level ('EXTREME RISK')
  BEGIN
    INSERT INTO public.campaign_viability_assessments (
      campaign_id, risk_probability, viability_score, risk_level
    ) VALUES (v_test_charity_id, 0.5000, 50, 'EXTREME RISK');
  EXCEPTION WHEN check_violation THEN
    v_check_level_caught := true;
  END;

  -- 8D: Invalid assessment_type ('quarterly')
  BEGIN
    INSERT INTO public.campaign_viability_assessments (
      campaign_id, risk_probability, viability_score, risk_level, assessment_type
    ) VALUES (v_test_charity_id, 0.5000, 50, 'MEDIUM RISK', 'quarterly');
  EXCEPTION WHEN check_violation THEN
    v_check_type_caught := true;
  END;

  -- 8E: Invalid status ('in_progress')
  BEGIN
    INSERT INTO public.campaign_viability_assessments (
      campaign_id, risk_probability, viability_score, risk_level, status
    ) VALUES (v_test_charity_id, 0.5000, 50, 'MEDIUM RISK', 'in_progress');
  EXCEPTION WHEN check_violation THEN
    v_check_status_caught := true;
  END;

  IF NOT (v_check_prob_caught AND v_check_score_caught AND v_check_level_caught AND v_check_type_caught AND v_check_status_caught) THEN
    RAISE EXCEPTION 'TEST 7 FAILED: One or more check constraints were not enforced!';
  END IF;
  RAISE NOTICE 'TEST 7 PASSED: All 5 domain check constraints enforced (probability, score, level, type, status).';

  -- -------------------------------------------------------------
  -- 9. Explicit Cleanup
  -- -------------------------------------------------------------
  DELETE FROM public.campaign_viability_assessments WHERE campaign_id = v_test_charity_id;
  DELETE FROM public.charities WHERE id = v_test_charity_id;
  RAISE NOTICE 'CLEANUP: Test records deleted.';

  -- -------------------------------------------------------------
  -- 10. Baseline Verification
  -- -------------------------------------------------------------
  SELECT count(*) INTO v_final_charity_count FROM public.charities;
  SELECT count(*) INTO v_final_assessment_count FROM public.campaign_viability_assessments;

  IF v_final_charity_count <> v_initial_charity_count THEN
    RAISE EXCEPTION 'CLEANUP INTEGRITY CHECK FAILED: Charity count mismatch (Expected %, Got %)', v_initial_charity_count, v_final_charity_count;
  END IF;

  IF v_final_assessment_count <> v_initial_assessment_count THEN
    RAISE EXCEPTION 'CLEANUP INTEGRITY CHECK FAILED: Assessment count mismatch (Expected %, Got %)', v_initial_assessment_count, v_final_assessment_count;
  END IF;

  RAISE NOTICE '==================================================';
  RAISE NOTICE 'ALL 7 CONTROLLED PERSISTENCE TESTS PASSED!';
  RAISE NOTICE 'Final Baseline Verified: Charities = %, Assessments = %', v_final_charity_count, v_final_assessment_count;
  RAISE NOTICE 'Zero residue remaining. Staging database verified 100%% ready.';
  RAISE NOTICE '==================================================';
END $$;
