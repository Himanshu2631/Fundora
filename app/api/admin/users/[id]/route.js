import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

const ALLOWED_STATUSES = new Set(["active", "suspended", "inactive"]);
const ALLOWED_ROLES = new Set(["user", "admin"]);

export async function PATCH(request, context) {
  try {
    const { supabase, user: adminUser } = await requireAdmin(request);
    const params = await context.params;
    const targetUserId = params?.id;

    if (!targetUserId) {
      return NextResponse.json({ error: "User ID is required." }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const updates = {};

    if (body.account_status !== undefined) {
      if (!ALLOWED_STATUSES.has(body.account_status)) {
        return NextResponse.json(
          { error: "Invalid account_status. Must be active, suspended, or inactive." },
          { status: 400 }
        );
      }
      if (targetUserId === adminUser.id && body.account_status === "suspended") {
        return NextResponse.json({ error: "Cannot suspend your own administrator account." }, { status: 400 });
      }
      updates.account_status = body.account_status;
    }

    if (body.role !== undefined) {
      if (!ALLOWED_ROLES.has(body.role)) {
        return NextResponse.json({ error: "Invalid role. Must be user or admin." }, { status: 400 });
      }
      if (targetUserId === adminUser.id && body.role !== "admin") {
        return NextResponse.json({ error: "Cannot remove your own admin role." }, { status: 400 });
      }
      updates.role = body.role;
    }

    if (body.full_name !== undefined) {
      const cleanName = String(body.full_name).trim();
      if (cleanName.length < 2) {
        return NextResponse.json({ error: "full_name must be at least 2 characters." }, { status: 400 });
      }
      updates.full_name = cleanName.slice(0, 120);
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: "No valid fields provided to update." }, { status: 400 });
    }

    const { data, error } = await supabase
      .from("profiles")
      .update(updates)
      .eq("id", targetUserId)
      .select()
      .single();

    if (error) throw error;

    return NextResponse.json({ success: true, data });
  } catch (err) {
    return handleAdminApiError(err, "Failed to update user record.");
  }
}
