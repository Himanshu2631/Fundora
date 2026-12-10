import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { createAdminClient } from "@/lib/supabase-admin";
import { getKolkataPeriodMonth } from "@/lib/impact/scoringConfig";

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

    const dbClient = request?.supabaseClient || (await createAdminClient(request?.cookies));
    const { data, error } = await dbClient
      .from("campaign_shares")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });

    if (error) throw error;
    return NextResponse.json({ success: true, data: data || [] });
  } catch (err) {
    console.error("[GET /api/impact/shares] error:", err);
    return NextResponse.json({ error: "Failed to fetch campaign shares." }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const authClient = request?.supabaseClient || (await createServer(request?.cookies));
    const {
      data: { user },
      error: authError,
    } = await authClient.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const { charityId, channel = "link" } = body;

    if (!charityId || typeof charityId !== "string") {
      return NextResponse.json({ error: "Valid charityId is required." }, { status: 400 });
    }

    const dbClient = request?.supabaseClient || (await createAdminClient(request?.cookies));
    const { data: charity } = await dbClient
      .from("charities")
      .select("id, name, status")
      .eq("id", charityId.trim())
      .maybeSingle();

    if (!charity || (charity.status && charity.status !== "Active")) {
      return NextResponse.json({ error: "Campaign/charity must exist and be Active." }, { status: 400 });
    }

    const periodMonth = getKolkataPeriodMonth(new Date());

    // Return existing tracked share link for this user + campaign + month if already created
    const { data: existingList } = await dbClient
      .from("campaign_shares")
      .select("*")
      .eq("user_id", user.id)
      .eq("charity_id", charity.id);

    const existing = (existingList || []).find((s) => s.period_month === periodMonth);
    if (existing) {
      return NextResponse.json({
        success: true,
        pointsAwarded: 0,
        alreadyCreated: true,
        shareToken: existing.share_token,
        shareUrl: `/causes/${charity.id}?share=${existing.share_token}`,
        verificationNotice:
          existing.status === "verified"
            ? "This campaign share is already verified for this month."
            : "Tracked share link ready. Points (+1) are awarded only after a distinct external visitor engages with this link.",
        data: existing,
      });
    }

    const shareToken = `shr_${crypto.randomBytes(12).toString("hex")}`;
    const safeChannel = ["link", "whatsapp", "twitter", "linkedin", "email"].includes(String(channel).toLowerCase())
      ? String(channel).toLowerCase()
      : "link";

    const { data: created, error: insErr } = await dbClient
      .from("campaign_shares")
      .insert({
        user_id: user.id,
        charity_id: charity.id,
        share_token: shareToken,
        channel: safeChannel,
        status: "pending_verification",
        period_month: periodMonth,
        click_count: 0,
      })
      .select()
      .single();

    if (insErr) throw insErr;

    return NextResponse.json(
      {
        success: true,
        pointsAwarded: 0,
        shareToken,
        shareUrl: `/causes/${charity.id}?share=${shareToken}`,
        verificationNotice:
          "Tracked share link created with 0 immediate points. +1 pt (max 10/month) is awarded once an external visitor opens your unique link.",
        data: created,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[POST /api/impact/shares] error:", err);
    return NextResponse.json({ error: "Failed to create campaign share link." }, { status: 500 });
  }
}
