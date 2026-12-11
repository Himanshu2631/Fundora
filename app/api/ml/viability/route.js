import { NextResponse } from "next/server.js";
import { predictCampaignViability } from "../../../../lib/ml/fastapi.js";
import { verifyAdminUser } from "../../../../lib/ml/adminAssessmentService.js";
import { createServer } from "../../../../lib/supabase-server.js";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * POST /api/ml/viability
 *
 * Dedicated ML bridge endpoint. Protected by strict server-side administrator check.
 */
export async function POST(request) {
  try {
    const cookieStore = request?.cookies;
    let supabaseClient = request?.supabaseClient;
    if (!supabaseClient) {
      try {
        supabaseClient = await createServer(cookieStore);
      } catch (clientErr) {
        console.warn("[ML Route Auth] Error initializing Supabase client:", clientErr.message);
      }
    }

    if (!supabaseClient) {
      return NextResponse.json(
        { error: "Unauthorized: Authentication required." },
        { status: 401 }
      );
    }

    try {
      await verifyAdminUser(supabaseClient);
    } catch (authErr) {
      if (authErr?.statusCode === 401 || authErr?.code === "UNAUTHORIZED") {
        return NextResponse.json(
          { error: "Unauthorized: Authentication required." },
          { status: 401 }
        );
      }
      return NextResponse.json(
        { error: "Forbidden: Administrator privileges required." },
        { status: 403 }
      );
    }

    let payload;
    try {
      payload = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body" },
        { status: 400 }
      );
    }

    const prediction = await predictCampaignViability(payload);

    return NextResponse.json(prediction, { status: 200 });
  } catch (error) {
    console.error("[ML Viability Bridge Error]:", error);

    return NextResponse.json(
      { error: "Unable to obtain campaign viability prediction" },
      { status: 502 }
    );
  }
}
