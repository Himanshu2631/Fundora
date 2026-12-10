import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase-admin";
import { reviewVolunteerSubmission } from "@/services/impactEngineService";

export const dynamic = "force-dynamic";

export async function PATCH(request, context) {
  try {
    const { user } = await requireAdmin(request, request?.supabaseClient || null);
    const params = await context.params;
    const submissionId = params?.id;

    if (!submissionId) {
      return NextResponse.json({ error: "Submission ID is required." }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const { action, approvedHours, reviewNotes } = body;

    const dbClient = request?.supabaseClient || (await createAdminClient(request?.cookies));
    const result = await reviewVolunteerSubmission(
      submissionId,
      user.id,
      { action, approvedHours, reviewNotes },
      { supabase: dbClient }
    );

    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err?.statusCode === 404 || err?.statusCode === 409) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return handleAdminApiError(err, "Failed to process volunteer verification.");
  }
}
