import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { verifyAdminUser } from "@/lib/ml/adminAssessmentService";

/**
 * Verifies the incoming request belongs to an authenticated administrator
 * using the trusted `public.profiles` role in the database.
 *
 * @param {Request} [request] - Incoming HTTP request (used for cookie access if needed).
 * @param {Object} [supabaseOverride] - Optional injected Supabase client for testing.
 * @returns {Promise<{supabase: Object, user: Object, profile: Object}>}
 */
export async function requireAdmin(request, supabaseOverride = null) {
  const supabase = supabaseOverride || (await createServer(request?.cookies));
  const { user, profile } = await verifyAdminUser(supabase);
  return { supabase, user, profile };
}

/**
 * Standardized error handler for admin API routes.
 * Maps 401/403 authorization errors cleanly without leaking internals.
 */
export function handleAdminApiError(err, fallbackMessage = "Internal server error") {
  if (err?.statusCode === 401 || err?.code === "UNAUTHORIZED") {
    return NextResponse.json(
      { error: err.message || "Unauthorized: Authentication required." },
      { status: 401 }
    );
  }
  if (err?.statusCode === 403 || err?.code === "FORBIDDEN") {
    return NextResponse.json(
      { error: err.message || "Forbidden: Administrator privileges required." },
      { status: 403 }
    );
  }
  if (err?.statusCode === 400 || err?.code === "BAD_REQUEST") {
    return NextResponse.json(
      { error: err.message || "Invalid request payload." },
      { status: 400 }
    );
  }
  console.error("[Admin API Error]:", err?.message || err);
  return NextResponse.json({ error: fallbackMessage }, { status: 500 });
}
