import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { verifyAdminUser } from "@/lib/ml/adminAssessmentService";
import { getObjective5ResearchSummary } from "@/lib/ml/researchSummaryService";
import { createServer } from "@/lib/supabase-server";
import ViabilitySummarySection from "@/components/admin/ViabilitySummarySection";
import CampaignViabilityTable from "@/components/admin/CampaignViabilityTable";
import ResearchEvaluationSection from "@/components/admin/ResearchEvaluationSection";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Server-Side Protected Admin Viability Assessments Index Page.
 * Reuses existing ViabilitySummarySection and CampaignViabilityTable components.
 */
export default async function AdminAssessmentsPage() {
  const cookieStore = await cookies();
  let supabase = null;
  try {
    supabase = await createServer(cookieStore);
  } catch (err) {
    console.warn("[Admin Assessments Server Auth] Error initializing Supabase client:", err.message);
  }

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
      redirect("/dashboard");
    }
  }

  if (!isAdmin) {
    redirect("/admin-login");
  }

  const research = await getObjective5ResearchSummary(supabase);

  return (
    <div className="p-6 md:p-8 space-y-8 max-w-6xl mx-auto">
      <div className="pb-4 border-b border-[#162520]">
        <span className="text-[10px] uppercase tracking-widest font-bold text-emerald-400">
          ML Research Intelligence
        </span>
        <h2 className="font-heading text-xl font-extrabold text-white mt-0.5">
          Campaign Viability Assessments
        </h2>
        <p className="text-xs text-[#8A9690] mt-0.5">
          External Crowdfunding Viability Benchmark (GoFundMe Reference) — strictly restricted to administrators.
        </p>
      </div>
      <ViabilitySummarySection />
      <CampaignViabilityTable />
      <ResearchEvaluationSection research={research} />
    </div>
  );
}
