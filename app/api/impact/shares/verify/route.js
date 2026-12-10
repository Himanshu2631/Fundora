import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { createAdminClient } from "@/lib/supabase-admin";
import { verifyCampaignShareVisit } from "@/services/impactEngineService";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { shareToken, visitorFingerprint } = body;

    if (!shareToken || typeof shareToken !== "string") {
      return NextResponse.json({ error: "shareToken is required." }, { status: 400 });
    }

    const authClient = request?.supabaseClient || (await createServer(request?.cookies));
    let visitorUserId = null;
    try {
      const { data } = await authClient.auth.getUser();
      visitorUserId = data?.user?.id || null;
    } catch {
      visitorUserId = null;
    }

    const forwarded = request.headers.get("x-forwarded-for") || "";
    const ipRaw = forwarded.split(",")[0]?.trim() || "";
    const ipHash = ipRaw
      ? crypto.createHash("sha256").update(ipRaw).digest("hex").slice(0, 24)
      : null;

    const cleanFingerprint = visitorFingerprint ? String(visitorFingerprint).trim().slice(0, 128) : null;
    const dbClient = request?.supabaseClient || (await createAdminClient(request?.cookies));

    const result = await verifyCampaignShareVisit(
      {
        shareToken: shareToken.trim(),
        visitorUserId,
        visitorFingerprint: cleanFingerprint,
        ipHash,
      },
      { supabase: dbClient }
    );

    return NextResponse.json({
      success: true,
      alreadyVerified: result.alreadyVerified,
      pointsAwarded: result.awardResult?.points_awarded || 0,
      data: result.share,
    });
  } catch (err) {
    const status = err?.statusCode || 500;
    if (status < 500) {
      return NextResponse.json({ error: err.message }, { status });
    }
    console.error("[POST /api/impact/shares/verify] error:", err);
    return NextResponse.json({ error: "Failed to verify share engagement." }, { status: 500 });
  }
}
