"use client";

import { useState, useEffect, useCallback } from "react";
import { useAuth } from "@/hooks/useAuth";
import {
  getCharities,
  getUserAllocations,
  getUserDistributions,
  allocateCharity,
  removeAllocation as apiRemoveAllocation,
} from "@/services/charityService";

export function useCharities() {
  const { user } = useAuth();
  const [charities, setCharities] = useState([]);
  const [allocations, setAllocations] = useState([]);
  const [distributions, setDistributions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchData = useCallback(async () => {
    setError(null);
    try {
      if (user) {
        const [charData, allocData, distData] = await Promise.all([
          getCharities().catch(() => []),
          getUserAllocations(user.id).catch(() => []),
          getUserDistributions(user.id).catch(() => []),
        ]);
        setCharities(charData || []);
        setAllocations(allocData || []);
        setDistributions(distData || []);
      } else {
        const charData = await getCharities().catch(() => []);
        setCharities(charData || []);
        setAllocations([]);
        setDistributions([]);
      }
    } catch (err) {
      console.error("useCharities: Failed to fetch charity data:", err);
      setError(err.message || "Failed to load charity directory.");
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (active) {
        setLoading(true);
        await fetchData();
      }
    };
    run();
    return () => {
      active = false;
    };
  }, [fetchData]);

  const allocate = async (charityId, percentage) => {
    if (!user) throw new Error("Must be logged in to select charities");
    setLoading(true);
    setError(null);
    try {
      await allocateCharity(user.id, charityId, percentage);
      const updated = await getUserAllocations(user.id);
      setAllocations(updated);

      if (user.email) {
        const summary = updated
          .map((a) => `${a.charity_name}: ${a.contribution_percentage}%`)
          .join(", ");
        fetch("/api/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            eventType: "allocation_updated",
            email: user.email,
            userName: user.user_metadata?.full_name || user.email.split("@")[0],
            details: { allocationsSummary: summary },
          }),
        }).catch(() => { });
      }
    } catch (err) {
      setError(err.message || "Failed to save charity allocation.");
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const remove = async (charityId) => {
    if (!user) throw new Error("Must be logged in to modify allocations");
    setLoading(true);
    setError(null);
    try {
      await apiRemoveAllocation(user.id, charityId);
      setAllocations((prev) => prev.filter((a) => a.charity_id !== charityId));
    } catch (err) {
      setError(err.message || "Failed to remove charity allocation.");
      throw err;
    } finally {
      setLoading(false);
    }
  };

  return {
    charities,
    allocations,
    distributions,
    loading,
    error,
    allocate,
    removeAllocation: remove,
    refresh: fetchData,
  };
}
