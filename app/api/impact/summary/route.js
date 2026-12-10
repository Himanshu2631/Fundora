import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { createAdminClient } from "@/lib/supabase-admin";
import { getKolkataPeriodMonth } from "@/lib/impact/scoringConfig";
import { getUserImpactSummary } from "@/services/impactEngineService";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const authClient = request?.supabaseClient || (await createServer(request?.cookies));
    const {
      data: { user },
      error: authError,
    } = await authClient.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const url = new URL(request.url);
    const requestedMonth = url.searchParams.get("periodMonth");
    if (requestedMonth && !/^\d{4}-\d{2}$/.test(requestedMonth)) {
      return NextResponse.json({ error: "periodMonth must match YYYY-MM format." }, { status: 400 });
    }

    const periodMonth = requestedMonth || getKolkataPeriodMonth(new Date());
    const dbClient = request?.supabaseClient || (await createAdminClient(request?.cookies));
    const summary = await getUserImpactSummary(user.id, periodMonth, { supabase: dbClient });

    return NextResponse.json({ success: true, data: summary });
  } catch (err) {
    console.error("[GET /api/impact/summary] error:", err);
    return NextResponse.json({ error: "Failed to fetch Impact Score summary." }, { status: 500 });
  }
}
