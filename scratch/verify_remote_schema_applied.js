const https = require("https");
const dotenv = require("dotenv");

dotenv.config({ path: ".env.local" });

const url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

function queryEndpoint(path) {
  return new Promise((resolve) => {
    const req = https.get(
      {
        hostname: url.hostname,
        path: path,
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          Prefer: "count=exact",
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode,
            contentRange: res.headers["content-range"] || null,
            body: data,
          });
        });
      }
    );
    req.on("error", (err) => resolve({ error: err.message }));
  });
}

async function verifyAppliedSchema() {
  console.log("==================================================");
  console.log("POST-MIGRATION REMOTE SUPABASE SCHEMA VERIFICATION");
  console.log("==================================================\n");

  const results = {
    assessmentsTable: null,
    columnCheck: null,
    preservedTables: {},
  };

  // 1. Check campaign_viability_assessments table presence
  console.log("--- 1. Checking campaign_viability_assessments Table ---");
  const tCheck = await queryEndpoint("/rest/v1/campaign_viability_assessments?select=count&limit=1");
  results.assessmentsTable = {
    status: tCheck.statusCode,
    contentRange: tCheck.contentRange,
    raw: tCheck.body.slice(0, 200),
  };

  if (tCheck.statusCode === 200 || tCheck.statusCode === 206) {
    console.log(`✓ [PASS] campaign_viability_assessments table exists! (HTTP ${tCheck.statusCode}, count: ${tCheck.contentRange || "0"})`);
  } else {
    console.log(`✗ [FAIL] campaign_viability_assessments table returned HTTP ${tCheck.statusCode}: ${tCheck.body}`);
  }

  // 2. Check full column projection (verifying all columns exist in schema cache)
  console.log("\n--- 2. Verifying Column Projection in PostgREST Schema Cache ---");
  const fullCols = [
    "id",
    "campaign_id",
    "risk_probability",
    "viability_score",
    "risk_level",
    "assessment_type",
    "status",
    "model_version",
    "prediction_horizon_hours",
    "model_name",
    "model_type",
    "n_features",
    "calibration",
    "base_rate_risk",
    "top_risk_factors",
    "top_supporting_factors",
    "detailed_risk_factors",
    "detailed_supporting_factors",
    "research_disclaimer",
    "created_at",
    "updated_at",
  ].join(",");

  const colCheck = await queryEndpoint(`/rest/v1/campaign_viability_assessments?select=${encodeURIComponent(fullCols)}&limit=1`);
  results.columnCheck = {
    status: colCheck.statusCode,
    raw: colCheck.body.slice(0, 200),
  };

  if (colCheck.statusCode === 200 || colCheck.statusCode === 206) {
    console.log(`✓ [PASS] All 21 columns successfully verified in PostgREST schema cache! (HTTP ${colCheck.statusCode})`);
  } else {
    console.log(`✗ [FAIL] Column projection query returned HTTP ${colCheck.statusCode}: ${colCheck.body}`);
  }

  // 3. Verify preservation of pre-existing tables & data
  console.log("\n--- 3. Verifying Existing Fundora Tables & Data Preservation ---");
  const tables = ["charities", "profiles", "subscriptions", "scores", "user_charity_selections"];
  for (const t of tables) {
    const res = await queryEndpoint(`/rest/v1/${t}?select=count&limit=1`);
    results.preservedTables[t] = {
      status: res.statusCode,
      contentRange: res.contentRange,
    };
    if (res.statusCode === 200 || res.statusCode === 206) {
      console.log(`✓ [PASS] Table '${t}': HTTP ${res.statusCode} (records: ${res.contentRange || "0"})`);
    } else {
      console.log(`✗ [FAIL] Table '${t}': HTTP ${res.statusCode}`);
    }
  }

  console.log("\n==================================================");
  const success = (tCheck.statusCode === 200 || tCheck.statusCode === 206) &&
                  (colCheck.statusCode === 200 || colCheck.statusCode === 206) &&
                  Object.values(results.preservedTables).every((r) => r.status === 200 || r.status === 206);
  console.log(`OVERALL SCHEMA STATUS: ${success ? "VERIFIED READY" : "ERRORS DETECTED"}`);
  console.log("==================================================");
}

verifyAppliedSchema();
