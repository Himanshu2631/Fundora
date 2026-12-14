import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";

const ALLOWED_STATUSES = new Set(["Active", "Pending Vetting", "Suspended"]);

export async function PATCH(request, context) {
  try {
    await requireAdmin(request);
    const dbClient = await createAdminClient(request?.cookies);
    const params = await context.params;
    const charityId = params?.id;

    if (!charityId) {
      return NextResponse.json({ error: "Charity ID is required." }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const updates = {};

    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (name.length < 2) {
        return NextResponse.json({ error: "Charity name must be at least 2 characters." }, { status: 400 });
      }
      updates.name = name.slice(0, 160);
    }

    if (body.description !== undefined) {
      const description = String(body.description).trim();
      if (description.length < 10) {
        return NextResponse.json({ error: "Description must be at least 10 characters." }, { status: 400 });
      }
      updates.description = description.slice(0, 2000);
    }

    for (const field of [
      "category",
      "image_url",
      "impact",
      "why_matters",
      "auditor_score",
      "spending_ratio",
      "verification_source",
      "registration_number",
    ]) {
      if (body[field] !== undefined) {
        updates[field] = String(body[field]).trim();
      }
    }

    if (body.featured !== undefined) {
      updates.featured = body.featured === true || body.featured === "true";
    }

    if (body.status !== undefined) {
      if (!ALLOWED_STATUSES.has(body.status)) {
        return NextResponse.json(
          { error: "Invalid status. Must be Active, Pending Vetting, or Suspended." },
          { status: 400 }
        );
      }
      updates.status = body.status;
      if (body.status === "Active") {
        updates.verified_at = new Date().toISOString();
      }
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: "No valid fields provided for update." }, { status: 400 });
    }

    const { data, error } = await dbClient
      .from("charities")
      .update(updates)
      .eq("id", charityId)
      .select()
      .single();

    if (error) throw error;

    return NextResponse.json({ success: true, data });
  } catch (err) {
    return handleAdminApiError(err, "Failed to update charity.");
  }
}

export async function DELETE(request, context) {
  try {
    await requireAdmin(request);
    const dbClient = await createAdminClient(request?.cookies);
    const params = await context.params;
    const charityId = params?.id;

    if (!charityId) {
      return NextResponse.json({ error: "Charity ID is required." }, { status: 400 });
    }

    const { error } = await dbClient.from("charities").delete().eq("id", charityId);
    if (error) {
      if (error.code === "23503") {
        return NextResponse.json(
          { error: "Cannot delete this charity because existing campaigns, donations, allocations, or volunteering records reference it." },
          { status: 409 }
        );
      }
      throw error;
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    return handleAdminApiError(err, "Failed to delete charity.");
  }
}
