import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { createAdminClient } from "@/lib/supabase-admin";
import { getKolkataPeriodMonth } from "@/lib/impact/scoringConfig";
import { getLeaderboardData } from "@/services/impactEngineService";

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
    const scope = url.searchParams.get("scope") || "monthly";
    if (scope !== "monthly" && scope !== "all_time") {
      return NextResponse.json({ error: "Invalid scope. Must be 'monthly' or 'all_time'." }, { status: 400 });
    }

    const requestedMonth = url.searchParams.get("periodMonth");
    if (requestedMonth && !/^\d{4}-\d{2}$/.test(requestedMonth)) {
      return NextResponse.json({ error: "periodMonth must match YYYY-MM format." }, { status: 400 });
    }

    const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1);
    const rawLimit = url.searchParams.get("pageSize") || url.searchParams.get("limit") || "10";
    const pageSize = Math.min(100, Math.max(1, parseInt(rawLimit, 10) || 10));
    const periodMonth = requestedMonth || getKolkataPeriodMonth(new Date());
    const dbClient = request?.supabaseClient || (await createAdminClient(request?.cookies));

    const data = await getLeaderboardData(
      { scope, periodMonth, viewerUserId: user.id, page, pageSize },
      { supabase: dbClient }
    );

    return NextResponse.json({ success: true, data });
  } catch (err) {
    console.error("[GET /api/impact/leaderboard] error:", err);
    return NextResponse.json({ error: "Failed to load leaderboard." }, { status: 500 });
  }
}
