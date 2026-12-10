/**
 * Fundora Phase 4.11 — Step 2A: Admin Authorization Verification Suite
 *
 * Verifies all 6 authorization requirements:
 * 1. Authenticated user with database profile role 'admin' — allowed.
 * 2. Authenticated regular user with email 'badadmin@example.com' — denied.
 * 3. Authenticated regular user with email 'admin@example.com' — denied.
 * 4. User without a profile — denied.
 * 5. Unauthenticated request — denied.
 * 6. Regular user attempting to read another user's restricted assessment data — denied.
 */

import {
  verifyAdminUser,
  getCampaignViabilityAssessments,
  getCampaignViabilityAssessmentById,
  getCampaignViabilitySummary,
  getAdminCampaignAssessmentHistory,
} from "../lib/ml/adminAssessmentService.js";

// Mock Supabase client generator
function createMockSupabaseClient({
  currentUser = null,
  profile = null,
  assessments = [],
  charities = [],
} = {}) {
  const store = {
    assessments: JSON.parse(JSON.stringify(assessments)),
    charities: JSON.parse(JSON.stringify(charities)),
  };

  return {
    auth: {
      getUser: async () => ({
        data: { user: currentUser },
        error: currentUser ? null : { message: "No active session" },
      }),
    },
    from: (table) => {
      const makeChain = (data) => {
        let currentData = [...data];

        const chain = {
          select: () => chain,
          eq: (field, value) => {
            currentData = currentData.filter((item) => item[field] === value);
            return chain;
          },
          order: () => chain,
          range: (from, to) => {
            const sliced = currentData.slice(from, to + 1);
            const totalCount = currentData.length;
            const subChain = makeChain(sliced);
            subChain.then = async (resolve) => resolve({ data: sliced, count: totalCount, error: null });
            return subChain;
          },
          limit: (n) => {
            currentData = currentData.slice(0, n);
            return chain;
          },
          maybeSingle: async () => ({
            data: currentData[0] || null,
            error: null,
          }),
          single: async () => ({
            data: currentData[0] || null,
            error: currentData[0] ? null : { message: "Row not found" },
          }),
          then: async (resolve) =>
            resolve({
              data: currentData,
              count: currentData.length,
              error: null,
            }),
        };
        return chain;
      };

      if (table === "profiles") {
        return makeChain(profile ? [profile] : []);
      }

      if (table === "campaign_viability_assessments") {
        return makeChain(store.assessments);
      }

      if (table === "charities") {
        return makeChain(store.charities);
      }

      return makeChain([]);
    },
  };
}

const SAMPLE_ASSESSMENTS = [
  {
    id: "assess-001",
    campaign_id: "charity-001",
    viability_score: 85,
    risk_probability: 0.15,
    risk_level: "LOW RISK",
    assessment_type: "initial_48h",
    prediction_horizon_hours: 48,
    model_name: "Random Forest Champion",
    model_type: "RandomForestClassifier",
    n_features: 56,
    calibration: "Platt Scaling (Sigmoid)",
    base_rate_risk: 0.4996,
    created_at: "2026-09-01T12:00:00Z",
    updated_at: "2026-09-01T12:00:00Z",
  },
];

async function runStep2aTests() {
  console.log("===============================================================");
  console.log("PHASE 4.11 — STEP 2A: ADMIN AUTHORIZATION VERIFICATION SUITE");
  console.log("===============================================================\n");

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✓ ${message}`);
      passed++;
    } else {
      console.error(`  ✗ FAIL: ${message}`);
      failed++;
    }
  }

  // -------------------------------------------------------------------------
  // CASE 1: Authenticated user with database profile role 'admin' — ALLOWED
  // -------------------------------------------------------------------------
  console.log("CASE 1: Authenticated user with database profile role 'admin' (allowed)");
  try {
    const adminUser = { id: "usr-admin-1", email: "genuine_admin@fundora.org" };
    const adminProfile = { id: "usr-admin-1", email: "genuine_admin@fundora.org", role: "admin", full_name: "Verified Admin" };
    const client = createMockSupabaseClient({
      currentUser: adminUser,
      profile: adminProfile,
      assessments: SAMPLE_ASSESSMENTS,
    });

    const authResult = await verifyAdminUser(client);
    assert(authResult?.user?.id === "usr-admin-1", "Authenticated user ID verified");
    assert(authResult?.profile?.role === "admin", "Admin role strictly verified from database profile");

    const listResult = await getCampaignViabilityAssessments({ supabaseClient: client });
    assert(Array.isArray(listResult?.assessments) && listResult.assessments.length === 1, "Admin successfully reads assessments list");

    const detailResult = await getCampaignViabilityAssessmentById("assess-001", { supabaseClient: client });
    assert(detailResult?.id === "assess-001", "Admin successfully reads assessment detail");

    const summaryResult = await getCampaignViabilitySummary({ supabaseClient: client });
    assert(summaryResult?.totalAssessed === 1, "Admin successfully reads viability summary");
  } catch (err) {
    assert(false, `Case 1 threw unexpected error: ${err.message}`);
  }

  // -------------------------------------------------------------------------
  // CASE 2: Authenticated regular user with email 'badadmin@example.com' — DENIED
  // -------------------------------------------------------------------------
  console.log("\nCASE 2: Authenticated regular user with email 'badadmin@example.com' (denied)");
  try {
    const badAdminUser = { id: "usr-badadmin-2", email: "badadmin@example.com" };
    const badAdminProfile = { id: "usr-badadmin-2", email: "badadmin@example.com", role: "user", full_name: "Attacker BadAdmin" };
    const client = createMockSupabaseClient({
      currentUser: badAdminUser,
      profile: badAdminProfile,
      assessments: SAMPLE_ASSESSMENTS,
    });

    let verifyError = null;
    try {
      await verifyAdminUser(client);
    } catch (err) {
      verifyError = err;
    }
    assert(verifyError !== null, "verifyAdminUser rejected user with email containing 'admin'");
    assert(verifyError?.statusCode === 403, "Returned HTTP 403 status code");
    assert(verifyError?.code === "FORBIDDEN", "Error code is FORBIDDEN");
    assert(verifyError?.message.includes("Administrator privileges required"), "Sanitized forbidden error message returned");

    let listError = null;
    try {
      await getCampaignViabilityAssessments({ supabaseClient: client });
    } catch (err) {
      listError = err;
    }
    assert(listError?.statusCode === 403, "getCampaignViabilityAssessments rejected badadmin@ with 403");

    let detailError = null;
    try {
      await getCampaignViabilityAssessmentById("assess-001", { supabaseClient: client });
    } catch (err) {
      detailError = err;
    }
    assert(detailError?.statusCode === 403, "getCampaignViabilityAssessmentById rejected badadmin@ with 403");
  } catch (err) {
    assert(false, `Case 2 threw unexpected error: ${err.message}`);
  }

  // -------------------------------------------------------------------------
  // CASE 3: Authenticated regular user with email 'admin@example.com' — DENIED
  // -------------------------------------------------------------------------
  console.log("\nCASE 3: Authenticated regular user with email 'admin@example.com' (denied)");
  try {
    const adminPrefixUser = { id: "usr-adminprefix-3", email: "admin@example.com" };
    const adminPrefixProfile = { id: "usr-adminprefix-3", email: "admin@example.com", role: "user", full_name: "Regular User AdminPrefix" };
    const client = createMockSupabaseClient({
      currentUser: adminPrefixUser,
      profile: adminPrefixProfile,
      assessments: SAMPLE_ASSESSMENTS,
    });

    let verifyError = null;
    try {
      await verifyAdminUser(client);
    } catch (err) {
      verifyError = err;
    }
    assert(verifyError !== null, "verifyAdminUser rejected user with email starting with 'admin@'");
    assert(verifyError?.statusCode === 403, "Returned HTTP 403 status code");
    assert(verifyError?.code === "FORBIDDEN", "Error code is FORBIDDEN");

    let summaryError = null;
    try {
      await getCampaignViabilitySummary({ supabaseClient: client });
    } catch (err) {
      summaryError = err;
    }
    assert(summaryError?.statusCode === 403, "getCampaignViabilitySummary rejected admin@ with 403");
  } catch (err) {
    assert(false, `Case 3 threw unexpected error: ${err.message}`);
  }

  // -------------------------------------------------------------------------
  // CASE 4: User without a profile — DENIED
  // -------------------------------------------------------------------------
  console.log("\nCASE 4: User without a profile in the database (denied)");
  try {
    const noProfileUser = { id: "usr-noprofile-4", email: "noprofile@example.com" };
    const client = createMockSupabaseClient({
      currentUser: noProfileUser,
      profile: null, // Profile row does not exist in public.profiles
      assessments: SAMPLE_ASSESSMENTS,
    });

    let verifyError = null;
    try {
      await verifyAdminUser(client);
    } catch (err) {
      verifyError = err;
    }
    assert(verifyError !== null, "verifyAdminUser rejected user missing database profile");
    assert(verifyError?.statusCode === 403, "Returned HTTP 403 Forbidden for missing profile");
    assert(verifyError?.code === "FORBIDDEN", "Error code is FORBIDDEN");

    let listError = null;
    try {
      await getCampaignViabilityAssessments({ supabaseClient: client });
    } catch (err) {
      listError = err;
    }
    assert(listError?.statusCode === 403, "getCampaignViabilityAssessments rejected missing profile with 403");
  } catch (err) {
    assert(false, `Case 4 threw unexpected error: ${err.message}`);
  }

  // -------------------------------------------------------------------------
  // CASE 5: Unauthenticated request — DENIED
  // -------------------------------------------------------------------------
  console.log("\nCASE 5: Unauthenticated request (denied with 401)");
  try {
    const client = createMockSupabaseClient({
      currentUser: null,
      profile: null,
      assessments: SAMPLE_ASSESSMENTS,
    });

    let verifyError = null;
    try {
      await verifyAdminUser(client);
    } catch (err) {
      verifyError = err;
    }
    assert(verifyError !== null, "verifyAdminUser rejected unauthenticated request");
    assert(verifyError?.statusCode === 401, "Returned HTTP 401 Unauthorized");
    assert(verifyError?.code === "UNAUTHORIZED", "Error code is UNAUTHORIZED");
    assert(verifyError?.message.includes("Authentication required"), "Sanitized unauthorized message returned");

    let detailError = null;
    try {
      await getCampaignViabilityAssessmentById("assess-001", { supabaseClient: client });
    } catch (err) {
      detailError = err;
    }
    assert(detailError?.statusCode === 401, "getCampaignViabilityAssessmentById rejected unauthenticated with 401");
  } catch (err) {
    assert(false, `Case 5 threw unexpected error: ${err.message}`);
  }

  // -------------------------------------------------------------------------
  // CASE 6: Regular user attempting to read restricted assessment data — DENIED
  // -------------------------------------------------------------------------
  console.log("\nCASE 6: Regular user attempting to read restricted assessment data (denied)");
  try {
    const regularUser = { id: "usr-regular-6", email: "donor_jane@gmail.com" };
    const regularProfile = { id: "usr-regular-6", email: "donor_jane@gmail.com", role: "user", full_name: "Jane Donor" };
    const client = createMockSupabaseClient({
      currentUser: regularUser,
      profile: regularProfile,
      assessments: SAMPLE_ASSESSMENTS,
    });

    // 1. List query
    let listErr = null;
    try {
      await getCampaignViabilityAssessments({ supabaseClient: client });
    } catch (e) {
      listErr = e;
    }
    assert(listErr?.statusCode === 403, "Regular user denied access to system assessment list (403)");

    // 2. Single assessment detail query
    let detailErr = null;
    try {
      await getCampaignViabilityAssessmentById("assess-001", { supabaseClient: client });
    } catch (e) {
      detailErr = e;
    }
    assert(detailErr?.statusCode === 403, "Regular user denied access to restricted assessment detail (403)");

    // 3. Aggregate summary query
    let summaryErr = null;
    try {
      await getCampaignViabilitySummary({ supabaseClient: client });
    } catch (e) {
      summaryErr = e;
    }
    assert(summaryErr?.statusCode === 403, "Regular user denied access to restricted assessment summary (403)");

    // 4. Admin assessment history query
    let historyErr = null;
    try {
      await getAdminCampaignAssessmentHistory("charity-001", { supabaseClient: client });
    } catch (e) {
      historyErr = e;
    }
    assert(historyErr?.statusCode === 403, "Regular user denied access to admin assessment history (403)");
  } catch (err) {
    assert(false, `Case 6 threw unexpected error: ${err.message}`);
  }

  console.log("\n===============================================================");
  console.log(`TOTAL CHECKS: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log("===============================================================");

  if (failed > 0) {
    process.exit(1);
  }
}

runStep2aTests().catch((err) => {
  console.error("Unhandled test runner exception:", err);
  process.exit(1);
});
