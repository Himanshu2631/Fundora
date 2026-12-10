import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";

const ALLOWED_STATUSES = new Set(["Active", "Pending Vetting", "Suspended"]);

export async function GET(request) {
  try {
    await requireAdmin(request);
    const dbClient = await createAdminClient(request?.cookies);
    const { data, error } = await dbClient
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
    await requireAdmin(request);
    const dbClient = await createAdminClient(request?.cookies);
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

    const { data, error } = await dbClient
      .from("charities")
      .insert(payload)
      .select()
      .single();

    if (error) {
        console.error("[Admin Charities POST DB Error]:", {
          code: error.code,
          message: error.message,
          details: error.details,
          hint: error.hint,
        });
        if (
          error.code === "23505" ||
          error.code === "23514" ||
          error.code === "22P02" ||
          error.code === "23502" ||
          error.code === "22001"
        ) {
          return NextResponse.json({ error: error.message || "Invalid charity field values." }, { status: 400 });
        }
          if (error.code === "42501") {
            return NextResponse.json(
              { error: "Database permission denied when creating charity. Confirm your admin profile role and restart the server." },
              { status: 403 }
            );
          }
          if (error.code === "42703" || error.code === "PGRST204") {
            return NextResponse.json(
              { error: "Database schema missing required charity columns; ensure Objective 1 migration is applied and server is restarted." },
              { status: 500 }
            );
          }
          return NextResponse.json(
            { error: error.message ? `Failed to create charity: ${error.message}` : "Failed to create charity." },
            { status: 500 }
          );
        }

        return NextResponse.json({ success: true, data }, { status: 201 });
      } catch (err) {
        return handleAdminApiError(err, "Failed to create charity.");
      }
    }
