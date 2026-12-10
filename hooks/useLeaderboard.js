"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useImpactScores } from "@/hooks/useImpactScores";

export function useLeaderboard({ scope = "monthly", page = 1, pageSize = 10 } = {}) {
  const { user: authUser } = useAuth();
  const { totalImpactScore, monthlyTotal } = useImpactScores();

  const [leaderboard, setLeaderboard] = useState([]);
  const [topThree, setTopThree] = useState([]);
  const [currentUserEntry, setCurrentUserEntry] = useState(null);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize,
    totalCount: 0,
    totalPages: 1,
    hasNextPage: false,
    hasPreviousPage: false,
  });
  const [periodMonth, setPeriodMonth] = useState(null);
  const [monthlyLeaderboard, setMonthlyLeaderboard] = useState([]);
  const [allTimeLeaderboard, setAllTimeLeaderboard] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const dynamicGivingScore = useMemo(() => {
    if (scope === "all_time") {
      return Number(totalImpactScore) || 0;
    }
    return Number(monthlyTotal) || 0;
  }, [scope, totalImpactScore, monthlyTotal]);

  const fetchLeaderboard = useCallback(async () => {
    if (!authUser) {
      setLeaderboard([]);
      setTopThree([]);
      setCurrentUserEntry(null);
      setMonthlyLeaderboard([]);
      setAllTimeLeaderboard([]);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const res = await fetch(
        `/api/impact/leaderboard?scope=${encodeURIComponent(scope)}&page=${page}&pageSize=${pageSize}`,
        { cache: "no-store" }
      );
      const json = await res.json().catch(() => ({}));

      if (!res.ok) {
        throw new Error(json.error || "Failed to load leaderboard");
      }

      const data = json.data || {};
      const normalize = (entries = []) =>
        entries.map((e) => ({
          id: e.userId || `rank-${e.rank}-${e.displayName}`,
          name: e.displayName,
          displayName: e.displayName,
          score: e.score,
          rank: e.rank,
          isYou: Boolean(e.isCurrentUser),
          isCurrentUser: Boolean(e.isCurrentUser),
        }));

      const normalizedEntries = normalize(data.entries || []);
      const normalizedTopThree = normalize(data.topThree || []);
      const normalizedMe = data.currentUserEntry
        ? normalize([data.currentUserEntry])[0]
        : null;

      setLeaderboard(normalizedEntries);
      setTopThree(normalizedTopThree);
      setCurrentUserEntry(normalizedMe);
      setPagination(
        data.pagination || {
          page,
          pageSize,
          totalCount: normalizedEntries.length,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        }
      );
      setPeriodMonth(data.periodMonth || null);

      if (scope === "all_time") {
        setAllTimeLeaderboard(normalizedEntries);
      } else {
        setMonthlyLeaderboard(normalizedEntries);
      }
      setError(null);
    } catch (err) {
      setError(err.message || "Failed to load leaderboard data");
    } finally {
      setLoading(false);
    }
  }, [authUser, scope, page, pageSize]);

  useEffect(() => {
    fetchLeaderboard();
  }, [fetchLeaderboard]);

  const rank = useMemo(() => {
    if (loading) return "Loading...";
    if (error) return "Rank unavailable";
    if (currentUserEntry?.rank) return `#${currentUserEntry.rank}`;
    const myEntry = leaderboard.find((e) => e.isYou);
    return myEntry ? `#${myEntry.rank}` : "Unranked";
  }, [currentUserEntry, leaderboard, loading, error]);

  const rankNumber = useMemo(() => {
    if (loading || error) return null;
    if (currentUserEntry?.rank) return currentUserEntry.rank;
    const myEntry = leaderboard.find((e) => e.isYou);
    return myEntry ? myEntry.rank : null;
  }, [currentUserEntry, leaderboard, loading, error]);

  return {
    leaderboard,
    topThree,
    currentUserEntry,
    pagination,
    periodMonth,
    monthlyLeaderboard,
    allTimeLeaderboard,
    rank,
    rankNumber,
    loading,
    error,
    dynamicGivingScore,
    refreshLeaderboard: fetchLeaderboard,
  };
}
