import { NextResponse } from "next/server";
import { createServer } from "@/lib/supabase-server";
import {
  getUserAllocations,
  getUserDistributions,
  allocateCharity,
  removeAllocation,
} from "@/services/charityService";
import { sendAllocationUpdatedEmail } from "@/lib/email";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const supabase = await createServer();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const [allocations, distributions] = await Promise.all([
      getUserAllocations(user.id, supabase),
      getUserDistributions(user.id, supabase),
    ]);

    const totalAllocated = allocations.reduce(
      (sum, item) => sum + Number(item.contribution_percentage || 0),
      0
    );

    return NextResponse.json({
      success: true,
      allocations,
      distributions,
      totalAllocated,
      remainingPercentage: Math.max(0, 100 - totalAllocated),
    });
  } catch (err) {
    console.error("[Allocations GET Error]:", err);
    return NextResponse.json({ error: err.message || "Failed to load allocations" }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const supabase = await createServer();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const { charityId, percentage } = body;

    if (!charityId || typeof charityId !== "string") {
      return NextResponse.json({ error: "charityId is required" }, { status: 400 });
    }

    const saved = await allocateCharity(user.id, charityId, percentage, supabase);
    const updatedAllocations = await getUserAllocations(user.id, supabase);
    const totalAllocated = updatedAllocations.reduce(
      (sum, item) => sum + Number(item.contribution_percentage || 0),
      0
    );

    if (user.email) {
      const summary = updatedAllocations
        .map((a) => `${a.charity_name}: ${a.contribution_percentage}%`)
        .join(", ");
      sendAllocationUpdatedEmail(user.email, {
        userName: user.user_metadata?.full_name || user.email.split("@")[0],
        allocationsSummary: summary,
      }).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      allocation: saved,
      allocations: updatedAllocations,
      totalAllocated,
    });
  } catch (err) {
    const status = err.message?.includes("cannot exceed") || err.message?.includes("Minimum") || err.message?.includes("Maximum") || err.message?.includes("whole integer")
      ? 400
      : 500;
    return NextResponse.json({ error: err.message || "Failed to save allocation" }, { status });
  }
}

export async function DELETE(req) {
  try {
    const supabase = await createServer();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const charityId = searchParams.get("charityId");
    if (!charityId) {
      return NextResponse.json({ error: "charityId query parameter is required" }, { status: 400 });
    }

    await removeAllocation(user.id, charityId, supabase);
    const updatedAllocations = await getUserAllocations(user.id, supabase);
    return NextResponse.json({ success: true, allocations: updatedAllocations });
  } catch (err) {
    return NextResponse.json({ error: err.message || "Failed to remove allocation" }, { status: 500 });
  }
}
