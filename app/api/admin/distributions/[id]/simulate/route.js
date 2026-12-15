import { NextResponse } from "next/server";
import { requireAdmin, handleAdminApiError } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase-admin";
import {
  simulateSandboxDistribution,
  DistributionSimulationError,
} from "@/services/distributionService";

export const dynamic = "force-dynamic";

export async function POST(request, context) {
  try {
    const { user } = await requireAdmin(request, request?.supabaseClient || null);
    const dbClient = request?.supabaseClient || (await createAdminClient(request?.cookies));
    const params = await context.params;
    const distId = params?.id;

    if (!distId) {
      return NextResponse.json({ error: "Distribution ID is required." }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const result = await simulateSandboxDistribution({
      supabase: dbClient,
      distributionId: distId,
      adminUserId: user.id,
      notes: body?.notes || "",
    });

    return NextResponse.json(
      {
        success: true,
        simulated: true,
        simulationReference: result.simulationReference,
        netEligibleAmount: result.netEligibleAmount,
        data: result.distribution,
      },
      { status: 200 }
    );
  } catch (err) {
    if (err instanceof DistributionSimulationError || err?.name === "DistributionSimulationError") {
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode || 400 }
      );
    }
    return handleAdminApiError(err, "Failed to simulate sandbox settlement.");
  }
}
