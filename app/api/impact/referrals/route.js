import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import { createAdminClient } from "@/lib/supabase-admin";
import { isVerifiedRealPayment } from "@/lib/payments";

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
    const [{ data: profile }, { data: sentReferrals }, { data: myReferral }] = await Promise.all([
      dbClient.from("profiles").select("id, referral_code").eq("id", user.id).maybeSingle(),
      dbClient.from("referrals").select("id, status, qualified_at, rewarded_at, created_at").eq("referrer_id", user.id).order("created_at", { ascending: false }),
      dbClient.from("referrals").select("id, status, referral_code, created_at").eq("referred_user_id", user.id).maybeSingle(),
    ]);

    return NextResponse.json({
      success: true,
      data: {
        referralCode: profile?.referral_code || `FDR-${String(user.id).replace(/-/g, "").slice(0, 8).toUpperCase()}`,
        referralsSent: sentReferrals || [],
        referredBy: myReferral || null,
      },
    });
  } catch (err) {
    console.error("[GET /api/impact/referrals] error:", err);
    return NextResponse.json({ error: "Failed to fetch referrals." }, { status: 500 });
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
    const rawCode = body?.referralCode ? String(body.referralCode).trim().toUpperCase() : "";
    if (!rawCode || rawCode.length < 4) {
      return NextResponse.json({ error: "Valid referralCode is required." }, { status: 400 });
    }

    const dbClient = request?.supabaseClient || (await createAdminClient(request?.cookies));

    // Check if referred user already claimed a referral
    const { data: existingClaim } = await dbClient
      .from("referrals")
      .select("id")
      .eq("referred_user_id", user.id)
      .maybeSingle();

    if (existingClaim) {
      return NextResponse.json({ error: "You have already claimed a referral invitation." }, { status: 409 });
    }

    // Prevent claiming after user has already completed real payments
    const { data: userPayments } = await dbClient
      .from("payments")
      .select("id, status, amount, refunded_amount, is_mock, verified_source, stripe_invoice_id")
      .eq("user_id", user.id);

    if ((userPayments || []).some((p) => isVerifiedRealPayment(p))) {
      return NextResponse.json(
        { error: "Referral codes must be claimed before completing your first verified payment." },
        { status: 400 }
      );
    }

    // Resolve referrer by referral_code
    const { data: referrer } = await dbClient
      .from("profiles")
      .select("id, email, referral_code")
      .eq("referral_code", rawCode)
      .maybeSingle();

    if (!referrer) {
      return NextResponse.json({ error: "Referral code not found." }, { status: 404 });
    }

    if (referrer.id === user.id) {
      return NextResponse.json({ error: "Self-referrals are not permitted." }, { status: 400 });
    }

    if (
      referrer.email &&
      user.email &&
      referrer.email.trim().toLowerCase() === user.email.trim().toLowerCase()
    ) {
      return NextResponse.json({ error: "Self-referrals using matching email addresses are not permitted." }, { status: 400 });
    }

    const { data: created, error: insErr } = await dbClient
      .from("referrals")
      .insert({
        referrer_id: referrer.id,
        referred_user_id: user.id,
        referral_code: rawCode,
        status: "pending",
      })
      .select()
      .single();

    if (insErr) {
      if (insErr.code === "23505") {
        return NextResponse.json({ error: "Referral already registered for this account." }, { status: 409 });
      }
      throw insErr;
    }

    return NextResponse.json(
      {
        success: true,
        pointsAwarded: 0,
        message: "Referral linked as pending. +10 pts (up to 15/month cap) will be awarded to the referrer once your first real verified payment settles.",
        data: created,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[POST /api/impact/referrals] error:", err);
    return NextResponse.json({ error: "Failed to claim referral code." }, { status: 500 });
  }
}
