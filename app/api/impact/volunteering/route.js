import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { IMPACT_CATEGORIES, getKolkataDateString, getKolkataPeriodMonth } from "@/lib/impact/scoringConfig";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const supabase = request?.supabaseClient || (await createServer(request?.cookies));
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { data, error } = await supabase
      .from("volunteer_submissions")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });

    if (error) throw error;

    return NextResponse.json({ success: true, data: data || [] });
  } catch (err) {
    console.error("[GET /api/impact/volunteering] error:", err);
    return NextResponse.json({ error: "Failed to load volunteer submissions." }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const supabase = request?.supabaseClient || (await createServer(request?.cookies));
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const { charityId, activityDate, hours, description, proofUrl } = body;

    if (!charityId || typeof charityId !== "string") {
      return NextResponse.json({ error: "Valid charityId is required." }, { status: 400 });
    }

    if (!activityDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(activityDate))) {
      return NextResponse.json({ error: "activityDate must be in YYYY-MM-DD format." }, { status: 400 });
    }

    const todayKolkata = getKolkataDateString(new Date());
    if (String(activityDate) > todayKolkata) {
      return NextResponse.json({ error: "activityDate cannot be in the future." }, { status: 400 });
    }

    const parsedHours = Number(hours);
    const { minHours, maxHoursPerSubmission } = IMPACT_CATEGORIES.volunteering;
    if (!Number.isFinite(parsedHours) || parsedHours < minHours || parsedHours > maxHoursPerSubmission) {
      return NextResponse.json(
        { error: `hours must be between ${minHours} and ${maxHoursPerSubmission}.` },
        { status: 400 }
      );
    }

    const cleanDesc = description ? String(description).trim() : "";
    if (cleanDesc.length < 10) {
      return NextResponse.json(
        { error: "Please provide at least 10 characters describing your volunteering activity." },
        { status: 400 }
      );
    }

    const { data: charity, error: charityErr } = await supabase
      .from("charities")
      .select("id, name, status")
      .eq("id", charityId.trim())
      .maybeSingle();

    if (charityErr) throw charityErr;
    if (!charity || (charity.status && charity.status !== "Active")) {
      return NextResponse.json({ error: "Selected charity must exist and be Active." }, { status: 400 });
    }

    const periodMonth = getKolkataPeriodMonth(`${activityDate}T12:00:00+05:30`);
    const { data: created, error: insErr } = await supabase
      .from("volunteer_submissions")
      .insert({
        user_id: user.id,
        charity_id: charity.id,
        activity_date: activityDate,
        hours: Math.round(parsedHours * 100) / 100,
        approved_hours: null,
        description: cleanDesc.slice(0, 600),
        proof_url: proofUrl ? String(proofUrl).trim().slice(0, 500) : null,
        status: "pending",
        reviewed_by: null,
        verified_at: null,
        period_month: periodMonth,
      })
      .select()
      .single();

    if (insErr) {
      if (insErr.code === "23505" || String(insErr.message || "").includes("duplicate key")) {
        return NextResponse.json(
          { error: "A pending or approved volunteer submission already exists for this charity and date." },
          { status: 409 }
        );
      }
      throw insErr;
    }

    return NextResponse.json(
      {
        success: true,
        pointsAwarded: 0,
        message: "Volunteering log submitted for administrator/charity verification. Points are awarded only after approval.",
        data: created,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[POST /api/impact/volunteering] error:", err);
    return NextResponse.json({ error: "Failed to submit volunteering log." }, { status: 500 });
  }
}
