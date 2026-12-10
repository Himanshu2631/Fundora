import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

const ALLOWED_STATUSES = new Set(["Active", "Pending Vetting", "Suspended"]);

export async function GET(request) {
  try {
    const { supabase } = await requireAdmin(request);
    const { data, error } = await supabase
      .from("charities")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) throw error;

    return NextResponse.json({ success: true, data: data || [] });
  } catch (err) {
    return handleAdminApiError(err, "Failed to fetch charities.");
  }
}

export async function POST(request) {
  try {
    const { supabase } = await requireAdmin(request);
    const body = await request.json().catch(() => ({}));

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const category = typeof body.category === "string" && body.category.trim() ? body.category.trim() : "General";
    const status = ALLOWED_STATUSES.has(body.status) ? body.status : "Active";

    if (!name || name.length < 2) {
      return NextResponse.json({ error: "Charity name must be at least 2 characters." }, { status: 400 });
    }
    if (!description || description.length < 10) {
      return NextResponse.json({ error: "Charity description must be at least 10 characters." }, { status: 400 });
    }

    const payload = {
      name: name.slice(0, 160),
      description: description.slice(0, 2000),
      category: category.slice(0, 80),
      image_url: typeof body.image_url === "string" ? body.image_url.trim() : "",
      impact: typeof body.impact === "string" ? body.impact.trim() : "",
      why_matters: typeof body.why_matters === "string" ? body.why_matters.trim() : "",
      auditor_score: typeof body.auditor_score === "string" ? body.auditor_score.trim() : "",
      spending_ratio: typeof body.spending_ratio === "string" ? body.spending_ratio.trim() : "",
      verification_source: typeof body.verification_source === "string" && body.verification_source.trim()
        ? body.verification_source.trim()
        : "Independent ESG Registry",
      registration_number: typeof body.registration_number === "string" ? body.registration_number.trim() : "",
      featured: body.featured === true || body.featured === "true",
      status,
      verified_at: status === "Active" ? new Date().toISOString() : null,
    };

    const { data, error } = await supabase
      .from("charities")
      .insert(payload)
      .select()
      .single();

    if (error) throw error;

    return NextResponse.json({ success: true, data }, { status: 201 });
  } catch (err) {
    return handleAdminApiError(err, "Failed to create charity.");
  }
}
