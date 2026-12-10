import { createClient } from "@/lib/supabase";

/**
 * Pure validator for charity allocation percentages.
 * Ensures integer values between 10 and 100 and total across all causes <= 100.
 */
export function validateAllocationSplit(existingAllocations = [], charityId, percentage) {
  if (!charityId || typeof charityId !== "string") {
    return { valid: false, error: "Valid charityId is required." };
  }

  const rawNum = Number(percentage);
  if (!Number.isFinite(rawNum) || !Number.isInteger(rawNum)) {
    return { valid: false, error: "Allocation percentage must be a whole integer." };
  }
  if (rawNum < 10) {
    return { valid: false, error: "Minimum contribution allocation is 10%." };
  }
  if (rawNum > 100) {
    return { valid: false, error: "Maximum contribution allocation is 100%." };
  }

  const otherAllocationsSum = (existingAllocations || [])
    .filter((s) => s.charity_id !== charityId)
    .reduce((sum, s) => sum + Number(s.contribution_percentage || 0), 0);

  if (otherAllocationsSum + rawNum > 100) {
    return {
      valid: false,
      error: `Total allocations cannot exceed 100%. Currently allocated: ${otherAllocationsSum}%, remaining possible: ${100 - otherAllocationsSum}%.`,
    };
  }

  return { valid: true, percentage: rawNum, otherAllocationsSum, total: otherAllocationsSum + rawNum };
}

/**
 * Fetch all vetted charities.
 * @param {object} [supabaseClient] - Optional server-side Supabase client.
 * @returns {Promise<Array>} List of charities.
 */
export async function getCharities(supabaseClient) {
  const supabase = supabaseClient || createClient();
  const { data, error } = await supabase.from("charities").select("*");

  if (error) {
    console.error("getCharities error:", error.code, error.message);
    return [];
  }
  return (data || []).map((c) => ({
    ...c,
    category: c.category || "General",
    impact: c.impact || "",
    why_matters: c.why_matters || "",
    auditor_score: c.auditor_score || "",
    spending_ratio: c.spending_ratio || "",
    raised: c.raised || "₹0",
    status: c.status || "Active",
    verification_source: c.verification_source || "Independent ESG Registry",
    registration_number: c.registration_number || "",
  }));
}

/**
 * Fetch all active selections/allocations for a user, merged with charity details.
 */
export async function getUserAllocations(userId, supabaseClient) {
  if (!userId) return [];
  const supabase = supabaseClient || createClient();

  const { data: selections, error: selError } = await supabase
    .from("user_charity_selections")
    .select("*")
    .eq("user_id", userId);

  if (selError) {
    if (selError.code === "PGRST205" || selError.code === "42P01") {
      return [];
    }
    console.error("getUserAllocations error:", selError.code, selError.message);
    return [];
  }

  if (!selections || selections.length === 0) return [];

  const charities = await getCharities(supabase);

  return selections
    .map((sel) => {
      const charity = charities.find((c) => c.id === sel.charity_id);
      return {
        ...sel,
        charity_name: charity?.name || "Unknown Cause",
        charity_category: charity?.category || "General",
        charity_image: charity?.image_url || "/placeholder-charity.png",
        charity_description: charity?.description || "",
        charity_impact: charity?.impact || "",
      };
    })
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
}

/**
 * Fetch distribution tracking rows (planned vs pending_settlement vs completed) for a user.
 */
export async function getUserDistributions(userId, supabaseClient) {
  if (!userId) return [];
  const supabase = supabaseClient || createClient();

  const { data, error } = await supabase
    .from("charity_distributions")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });

  if (error) {
    if (error.code === "PGRST205" || error.code === "42P01") {
      return [];
    }
    console.error("getUserDistributions error:", error.code, error.message);
    return [];
  }

  const charities = await getCharities(supabase);
  return (data || []).map((dist) => {
    const charity = charities.find((c) => c.id === dist.charity_id);
    return {
      ...dist,
      charity_name: charity?.name || "Partner Charity",
      charity_category: charity?.category || "General",
    };
  });
}

/**
 * Allocate subscription contribution percentage to a charity (idempotent upsert).
 */
export async function allocateCharity(userId, charityId, percentage, supabaseClient) {
  const supabase = supabaseClient || createClient();
  const { data: authData } = await supabase.auth.getUser();
  const targetUserId = authData?.user?.id || userId;
  if (!targetUserId) throw new Error("User ID is required to allocate charity.");

  // Fetch existing allocations
  const { data: existing, error: fetchError } = await supabase
    .from("user_charity_selections")
    .select("*")
    .eq("user_id", targetUserId);

  if (fetchError) {
    if (fetchError.code === "PGRST205" || fetchError.code === "42P01") {
      throw new Error("Charity selections are not available yet. Please run the database migration.");
    }
    console.error("allocateCharity fetch error:", fetchError.code, fetchError.message);
    throw fetchError;
  }

  const validation = validateAllocationSplit(existing || [], charityId, percentage);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const existingRow = (existing || []).find((s) => s.charity_id === charityId);
  if (existingRow && existingRow.id) {
    const { data, error } = await supabase
      .from("user_charity_selections")
      .update({
        contribution_percentage: validation.percentage,
      })
      .eq("id", existingRow.id)
      .select()
      .single();

    if (error) {
      console.error("Error updating charity allocation:", error);
      throw error;
    }
    return data;
  }

  const { data, error } = await supabase
    .from("user_charity_selections")
    .upsert(
      {
        user_id: targetUserId,
        charity_id: charityId,
        contribution_percentage: validation.percentage,
      },
      { onConflict: "user_id,charity_id" }
    )
    .select()
    .single();

  if (error) {
    console.error("Error upserting charity allocation:", error);
    throw error;
  }
  return data;
}

/**
 * Remove a charity allocation by charity ID.
 */
export async function removeAllocation(userId, charityId, supabaseClient) {
  const supabase = supabaseClient || createClient();
  const { data: authData } = await supabase.auth.getUser();
  const targetUserId = authData?.user?.id || userId;
  if (!targetUserId) throw new Error("User ID is required to remove allocation.");

  const { error } = await supabase
    .from("user_charity_selections")
    .delete()
    .eq("user_id", targetUserId)
    .eq("charity_id", charityId);

  if (error) {
    console.error("Error removing allocation:", error);
    throw error;
  }
}

/**
 * Onboard a new charity (Admin operation).
 */
export async function createCharity(charityData, supabaseClient) {
  const supabase = supabaseClient || createClient();
  const { data, error } = await supabase
    .from("charities")
    .insert(charityData)
    .select()
    .single();

  if (error) {
    console.error("Error in createCharity:", error);
    throw error;
  }
  return data;
}

/**
 * Update charity details (Admin operation).
 */
export async function updateCharity(charityId, updates, supabaseClient) {
  const supabase = supabaseClient || createClient();
  const { data, error } = await supabase
    .from("charities")
    .update(updates)
    .eq("id", charityId)
    .select()
    .single();

  if (error) {
    console.error("Error in updateCharity:", error);
    throw error;
  }
  return data;
}

/**
 * Remove a charity (Admin operation).
 */
export async function deleteCharity(charityId, supabaseClient) {
  const supabase = supabaseClient || createClient();
  const { error } = await supabase.from("charities").delete().eq("id", charityId);

  if (error) {
    console.error("Error in deleteCharity:", error);
    throw error;
  }
}
