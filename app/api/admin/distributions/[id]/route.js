import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase-admin";
import { getNetPaymentAmount, isVerifiedRealPayment } from "@/lib/payments";
import { getRuntimeSecurityPolicy } from "@/lib/runtimeMode";

export const dynamic = "force-dynamic";

const ALLOWED_STATUSES = new Set(["planned", "pending_settlement", "completed", "cancelled"]);

export async function PATCH(request, context) {
  try {
    const { user } = await requireAdmin(request, request?.supabaseClient || null);
    const dbClient = request?.supabaseClient || (await createAdminClient(request?.cookies));
    const params = await context.params;
    const distId = params?.id;

    if (!distId) {
      return NextResponse.json({ error: "Distribution ID is required." }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const { distribution_status, settlement_reference, notes } = body;

    if (!ALLOWED_STATUSES.has(distribution_status)) {
      return NextResponse.json(
        { error: "Invalid distribution_status. Must be planned, pending_settlement, completed, or cancelled." },
        { status: 400 }
      );
    }

    const { data: existingDist, error: fetchDistError } = await dbClient
      .from("charity_distributions")
      .select("id, payment_id, amount, distribution_status, is_simulated, settlement_mode")
      .eq("id", distId)
      .maybeSingle();

    if (fetchDistError) throw fetchDistError;
    if (!existingDist) {
      return NextResponse.json({ error: "Distribution record not found." }, { status: 404 });
    }

    if (
      existingDist.distribution_status === "simulated" ||
      existingDist.is_simulated === true ||
      existingDist.settlement_mode === "sandbox_simulation"
    ) {
      return NextResponse.json(
        { error: "Simulated sandbox distributions cannot be converted into real completed settlements." },
        { status: 409 }
      );
    }

    if (existingDist.distribution_status === "completed") {
      return NextResponse.json(
        { error: "Distribution is already marked completed. Duplicate settlement is not permitted." },
        { status: 409 }
      );
    }

    if (existingDist.distribution_status === "cancelled" && distribution_status === "completed") {
      return NextResponse.json(
        { error: "Cannot complete a cancelled distribution record." },
        { status: 400 }
      );
    }

    const updates = {
      distribution_status,
      notes: notes ? String(notes).trim().slice(0, 500) : undefined,
    };

    if (distribution_status === "completed") {
      const trimmedRef = settlement_reference ? String(settlement_reference).trim() : "";
      if (trimmedRef.length < 4) {
        return NextResponse.json(
          { error: "A valid settlement_reference (at least 4 characters) is required when marking a distribution as completed." },
          { status: 400 }
        );
      }

      if (!existingDist.payment_id) {
        return NextResponse.json(
          { error: "Distribution must reference a verified payment before settlement can be recorded." },
          { status: 400 }
        );
      }

      const { data: payment, error: paymentError } = await dbClient
        .from("payments")
        .select("id, amount, refunded_amount, status, is_mock, verified_source, stripe_invoice_id, stripe_livemode")
        .eq("id", existingDist.payment_id)
        .maybeSingle();

      if (paymentError) throw paymentError;
      if (!payment || !isVerifiedRealPayment(payment)) {
        return NextResponse.json(
          { error: "Linked payment is not a verified real contribution and cannot be settled." },
          { status: 400 }
        );
      }

      const policy = getRuntimeSecurityPolicy();
      const disallowSandboxSettlement =
        policy.mode === "real_production" || policy.mode === "hosted_sandbox";
      if (disallowSandboxSettlement && payment.stripe_livemode !== true) {
        return NextResponse.json(
          {
            error:
              payment.stripe_livemode === false
                ? "Stripe sandbox transactions cannot be settled as actual charity transfers."
                : "Historical payment lacks verified live-mode classification and cannot be settled.",
          },
          { status: 400 }
        );
      }

      const netEligibleAmount = getNetPaymentAmount(payment);
      const { data: siblingDists, error: siblingError } = await dbClient
        .from("charity_distributions")
        .select("id, amount, distribution_status")
        .eq("payment_id", existingDist.payment_id);

      if (siblingError) throw siblingError;

      const totalAllocated = (siblingDists || [])
        .filter((d) => d.distribution_status !== "cancelled")
        .reduce((sum, d) => sum + (Number(d.amount) || 0), 0);

      if (totalAllocated > netEligibleAmount + 0.01) {
        return NextResponse.json(
          {
            error: `Distribution total (₹${totalAllocated.toFixed(2)}) exceeds eligible net collected amount (₹${netEligibleAmount.toFixed(2)}).`,
          },
          { status: 400 }
        );
      }

      updates.settlement_reference = trimmedRef.slice(0, 120);
      updates.settled_at = new Date().toISOString();
      updates.settlement_mode = "manual_admin_record";
      updates.settled_by = user.id;
      updates.is_simulated = false;
    }

    const { data, error } = await dbClient
      .from("charity_distributions")
      .update(updates)
      .eq("id", distId)
      .select()
      .single();

    if (error) throw error;

    return NextResponse.json({ success: true, data });
  } catch (err) {
    return handleAdminApiError(err, "Failed to update distribution record.");
  }
}
