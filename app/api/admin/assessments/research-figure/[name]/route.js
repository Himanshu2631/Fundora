import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server.js";
import { createServer } from "../../../../../../lib/supabase-server.js";
import { verifyAdminUser } from "../../../../../../lib/ml/adminAssessmentService.js";
import { ALLOWED_RESEARCH_FIGURES } from "../../../../../../lib/ml/researchSummaryService.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * GET /api/admin/assessments/research-figure/[name]
 * Admin-only endpoint streaming curated Objective 4 / Objective 5 publication figures.
 */
export async function GET(request, context) {
  try {
    const resolvedParams = context?.params && typeof context.params.then === "function"
      ? await context.params
      : context?.params;
    const rawName = String(resolvedParams?.name || "").trim();
    const entry = ALLOWED_RESEARCH_FIGURES[rawName];

    if (!entry) {
      return NextResponse.json({ error: "Figure not found." }, { status: 404 });
    }

    const supabase = await createServer(request?.cookies);
    await verifyAdminUser(supabase);

    const filePath = path.join(
      process.cwd(),
      "ml",
      "research_outputs",
      entry.folder,
      "figures",
      rawName
    );
    const buffer = await fs.readFile(filePath);

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "no-store, max-age=0, must-revalidate",
      },
    });
  } catch (err) {
    if (err.statusCode === 401 || err.code === "UNAUTHORIZED") {
      return NextResponse.json({ error: "Unauthorized: Authentication required." }, { status: 401 });
    }
    if (err.statusCode === 403 || err.code === "FORBIDDEN") {
      return NextResponse.json({ error: "Forbidden: Administrator privileges required." }, { status: 403 });
    }
    return NextResponse.json({ error: "Unable to read research figure." }, { status: 500 });
  }
}
