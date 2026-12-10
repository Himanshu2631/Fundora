import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getCampaignViabilityAssessmentById, verifyAdminUser } from "@/lib/ml/adminAssessmentService";
import { createServer } from "@/lib/supabase-server";
import AssessmentDetailClient from "./AssessmentDetailClient";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Server-Side Protected Admin Assessment Detail Page.
 *
 * Enforces server-side authentication and role verification prior to fetching
 * or rendering any experimental viability assessment details.
 */
export default async function AssessmentDetailPage({ params }) {
  const resolvedParams = await (typeof params?.then === "function" ? params : Promise.resolve(params || {}));
  const assessmentId = resolvedParams?.id;

  const cookieStore = await cookies();
  let supabase = null;
  try {
    supabase = await createServer(cookieStore);
  } catch (err) {
    console.warn("[Admin Page Server Auth] Error initializing Supabase client:", err.message);
  }

  // 1. Server-side admin verification: strictly verify database profile role === 'admin'
  let isAdmin = false;
  if (supabase) {
    try {
      const authResult = await verifyAdminUser(supabase);
      if (authResult?.profile?.role === "admin") {
        isAdmin = true;
      }
    } catch (authErr) {
      if (authErr?.statusCode === 401 || authErr?.code === "UNAUTHORIZED") {
        redirect("/admin-login");
      }
      // Authenticated non-admin user
      redirect("/dashboard");
    }
  }

  if (!isAdmin) {
    redirect("/admin-login");
  }

  // 2. Fetch assessment details on the server strictly after admin authorization passes
  let initialAssessment = null;
  if (assessmentId && typeof assessmentId === "string" && assessmentId.trim()) {
    try {
      initialAssessment = await getCampaignViabilityAssessmentById(assessmentId.trim(), {
        cookieStore,
        supabaseClient: supabase,
      });
    } catch (fetchErr) {
      console.warn("[Admin Page Server Fetch] Error retrieving assessment:", fetchErr.message);
    }
  }

  return (
    <AssessmentDetailClient
      initialAssessment={initialAssessment}
      assessmentId={assessmentId}
    />
  );
}
