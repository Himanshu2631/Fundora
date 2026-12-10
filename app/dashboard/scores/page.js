"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { LoadingState } from "@/components/ui/loading-state";
import { useImpactScores } from "@/hooks/useImpactScores";
import { useLeaderboard } from "@/hooks/useLeaderboard";
import { useCharities } from "@/hooks/useCharities";
import {
  Trophy,
  Award,
  TrendingUp,
  Calendar,
  Heart,
  RefreshCw,
  Users,
  Share2,
  UserPlus,
  CheckCircle2,
  Clock,
  XCircle,
  RotateCcw,
  Copy,
  Info,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
} from "lucide-react";

const CATEGORY_ORDER = [
  { key: "donation", icon: Heart, accentClass: "text-emerald-400", barClass: "bg-emerald-500" },
  { key: "recurring_giving", icon: RefreshCw, accentClass: "text-sky-400", barClass: "bg-sky-500" },
  { key: "volunteering", icon: Users, accentClass: "text-amber-400", barClass: "bg-amber-500" },
  { key: "referral", icon: UserPlus, accentClass: "text-purple-400", barClass: "bg-purple-500" },
  { key: "sharing", icon: Share2, accentClass: "text-accent", barClass: "bg-accent" },
];

export default function ImpactScoresDashboardPage() {
  const {
    summary,
    scores: ledger,
    loading: summaryLoading,
    error: summaryError,
    refreshImpactScores,
  } = useImpactScores();
  const { charities } = useCharities();

  // Leaderboard state
  const [lbScope, setLbScope] = useState("monthly");
  const [lbPage, setLbPage] = useState(1);
  const {
    leaderboard,
    topThree,
    currentUserEntry,
    pagination,
    loading: lbLoading,
    error: lbError,
    refreshLeaderboard,
  } = useLeaderboard({ scope: lbScope, page: lbPage, pageSize: 10 });

  // Active workflow tab
  const [activeTab, setActiveTab] = useState("overview");
  const [historyFilter, setHistoryFilter] = useState("all");

  // Volunteering state
  const activeCharities = useMemo(
    () => (charities || []).filter((c) => !c.status || c.status === "Active"),
    [charities]
  );
  const [volCharityId, setVolCharityId] = useState("");
  const [volDate, setVolDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [volHours, setVolHours] = useState("2");
  const [volDescription, setVolDescription] = useState("");
  const [volProofUrl, setVolProofUrl] = useState("");
  const [volSubmitting, setVolSubmitting] = useState(false);
  const [volNotice, setVolNotice] = useState(null);

  useEffect(() => {
    if (!volCharityId && activeCharities.length > 0) {
      setVolCharityId(activeCharities[0].id);
    }
  }, [volCharityId, activeCharities]);

  // Referral state
  const [referralData, setReferralData] = useState(null);
  const [claimCode, setClaimCode] = useState("");
  const [claimLoading, setClaimLoading] = useState(false);
  const [claimNotice, setClaimNotice] = useState(null);
  const [refCopied, setRefCopied] = useState(false);

  // Sharing state
  const [shareCharityId, setShareCharityId] = useState("");
  const [shareGenerating, setShareGenerating] = useState(false);
  const [latestShareResult, setLatestShareResult] = useState(null);
  const [shareNotice, setShareNotice] = useState(null);
  const [shareCopied, setShareCopied] = useState(false);

  useEffect(() => {
    if (!shareCharityId && activeCharities.length > 0) {
      setShareCharityId(activeCharities[0].id);
    }
  }, [shareCharityId, activeCharities]);

  const loadReferrals = async () => {
    try {
      const res = await fetch("/api/impact/referrals", { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        setReferralData(json.data || null);
      }
    } catch {}
  };

  useEffect(() => {
    loadReferrals();
  }, []);

  const refreshAll = async () => {
    await Promise.all([refreshImpactScores(), refreshLeaderboard(), loadReferrals()]);
  };

  const handleVolunteerSubmit = async (e) => {
    e.preventDefault();
    setVolNotice(null);
    setVolSubmitting(true);
    try {
      const res = await fetch("/api/impact/volunteering", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          charityId: volCharityId,
          activityDate: volDate,
          hours: Number(volHours),
          description: volDescription,
          proofUrl: volProofUrl || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to submit volunteering log.");
      setVolDescription("");
      setVolProofUrl("");
      setVolNotice({
        type: "success",
        text: json.message || "Volunteering log submitted for review (0 points awarded until approved).",
      });
      await refreshAll();
    } catch (err) {
      setVolNotice({ type: "error", text: err.message });
    } finally {
      setVolSubmitting(false);
    }
  };

  const handleClaimReferral = async (e) => {
    e.preventDefault();
    setClaimNotice(null);
    setClaimLoading(true);
    try {
      const res = await fetch("/api/impact/referrals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ referralCode: claimCode.trim().toUpperCase() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Unable to claim referral code.");
      setClaimCode("");
      setClaimNotice({ type: "success", text: json.message || "Referral code linked." });
      await refreshAll();
    } catch (err) {
      setClaimNotice({ type: "error", text: err.message });
    } finally {
      setClaimLoading(false);
    }
  };

  const handleCreateShareLink = async (channel = "link") => {
    if (!shareCharityId) return;
    setShareNotice(null);
    setShareCopied(false);
    setShareGenerating(true);
    try {
      const res = await fetch("/api/impact/shares", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ charityId: shareCharityId, channel }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to create share link.");
      setLatestShareResult(json);
      await refreshAll();
    } catch (err) {
      setShareNotice({ type: "error", text: err.message });
    } finally {
      setShareGenerating(false);
    }
  };

  const policyCategories = summary?.policy?.categories || {};
  const breakdown = summary?.breakdown || {};
  const monthlyCap = summary?.monthlyCap ?? summary?.policy?.monthlyTotalCap ?? 100;
  const monthlyTotal = summary?.monthlyTotal ?? 0;
  const allTimeTotal = summary?.allTimeTotal ?? 0;
  const periodMonth = summary?.periodMonth || "Current Month";
  const timezone = summary?.timezone || "Asia/Kolkata";

  // Build unified participation timeline showing verified, pending, rejected, and reversed items
  const combinedHistory = useMemo(() => {
    const items = [];
    for (const row of ledger || []) {
      const pts = Number(row.points_awarded ?? row.score) || 0;
      const isReversal = row.activity_type === "reversal" || pts < 0;
      const st = isReversal
        ? "reversed"
        : row.activity_status === "reversed"
          ? "reversed"
          : row.verification_status === "rejected"
            ? "rejected"
            : row.verification_status === "pending"
              ? "pending"
              : "verified";
      items.push({
        id: `led-${row.id}`,
        title: row.description || row.action || row.activity_type,
        category: row.activity_type || "activity",
        points: pts,
        status: st,
        sourceRef: row.source_reference || row.idempotency_key || "system",
        date: row.verified_at || row.created_at || row.score_date,
      });
    }

    for (const v of summary?.volunteeringSubmissions || []) {
      if (v.status === "pending" || v.status === "rejected") {
        items.push({
          id: `vol-${v.id}`,
          title: `Volunteering (${v.hours} hrs): ${v.description}`,
          category: "volunteering",
          points: 0,
          status: v.status,
          sourceRef: `volunteer:${v.id}`,
          date: v.created_at,
        });
      }
    }

    for (const r of summary?.referralsSent || []) {
      if (r.status === "pending" || r.status === "rejected") {
        items.push({
          id: `ref-${r.id}`,
          title:
            r.status === "pending"
              ? `Referred donor pending first verified payment (${r.referral_code})`
              : `Referral rejected: ${r.rejection_reason || "ineligible"}`,
          category: "referral",
          points: 0,
          status: r.status,
          sourceRef: `referral:${r.id}`,
          date: r.created_at,
        });
      }
    }

    for (const s of summary?.campaignShares || []) {
      if (s.status === "pending_verification" || s.status === "rejected") {
        items.push({
          id: `shr-${s.id}`,
          title: `Campaign share link (${s.channel}) awaiting external visit`,
          category: "sharing",
          points: 0,
          status: s.status === "rejected" ? "rejected" : "pending",
          sourceRef: `share:${s.id}`,
          date: s.created_at,
        });
      }
    }

    items.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());

    if (historyFilter === "all") return items;
    return items.filter((i) => i.status === historyFilter);
  }, [ledger, summary, historyFilter]);

  const renderStatusBadge = (status) => {
    switch (status) {
      case "verified":
      case "approved":
      case "rewarded":
        return (
          <Badge className="text-[9px] bg-emerald-500/15 text-emerald-400 border-emerald-500/30 gap-1">
            <CheckCircle2 className="w-2.5 h-2.5" /> Verified
          </Badge>
        );
      case "pending":
      case "pending_verification":
        return (
          <Badge className="text-[9px] bg-amber-500/15 text-amber-400 border-amber-500/30 gap-1">
            <Clock className="w-2.5 h-2.5" /> Pending
          </Badge>
        );
      case "rejected":
        return (
          <Badge className="text-[9px] bg-red-500/15 text-red-400 border-red-500/30 gap-1">
            <XCircle className="w-2.5 h-2.5" /> Rejected
          </Badge>
        );
      case "reversed":
      case "revoked":
        return (
          <Badge className="text-[9px] bg-sky-500/15 text-sky-400 border-sky-500/30 gap-1">
            <RotateCcw className="w-2.5 h-2.5" /> Reversed
          </Badge>
        );
      default:
        return <Badge variant="outline" className="text-[9px]">{status}</Badge>;
    }
  };

  if (summaryLoading && !summary) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-6">
        <LoadingState message="Loading verified Impact Score ledger and leaderboards..." />
      </div>
    );
  }

  const originUrl = typeof window !== "undefined" ? window.location.origin : "";
  const personalRefCode = referralData?.referralCode || summary?.referralCode || "";
  const referralSignupUrl = personalRefCode ? `${originUrl}/signup?ref=${encodeURIComponent(personalRefCode)}` : "";
  const shareFullUrl = latestShareResult?.shareUrl ? `${originUrl}${latestShareResult.shareUrl}` : "";

  return (
    <div className="p-6 md:p-8 space-y-8 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <span className="text-[10px] uppercase tracking-widest font-bold text-accent">
            Audited Recognition Engine
          </span>
          <h1 className="font-heading text-2xl font-extrabold text-foreground mt-1">
            Impact Score & Community Leaderboard
          </h1>
          <p className="text-xs text-muted-foreground mt-1">
            All points are calculated server-side from verified activities under a {monthlyCap}-point monthly cap ({periodMonth} · {timezone}). No monetary redemption applies.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={refreshAll} className="text-xs gap-1.5">
          <RefreshCw className="w-3.5 h-3.5" /> Refresh Data
        </Button>
      </div>

      {summaryError && (
        <Alert variant="destructive">
          <AlertTitle>Unable to load summary</AlertTitle>
          <AlertDescription>{summaryError}</AlertDescription>
        </Alert>
      )}

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-5 bg-card border-border">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="font-bold uppercase tracking-wider text-[10px]">Monthly Impact Score</span>
            <Calendar className="w-4 h-4 text-accent" />
          </div>
          <p className="font-heading text-2xl font-extrabold text-foreground mt-2">
            {monthlyTotal} <span className="text-sm font-normal text-muted-foreground">/ {monthlyCap} pts</span>
          </p>
          <p className="text-[11px] text-muted-foreground mt-1">
            Period: {periodMonth} ({timezone})
          </p>
        </Card>

        <Card className="p-5 bg-card border-border">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="font-bold uppercase tracking-wider text-[10px]">All-Time Impact Score</span>
            <Award className="w-4 h-4 text-emerald-400" />
          </div>
          <p className="font-heading text-2xl font-extrabold text-emerald-400 mt-2">
            {allTimeTotal.toLocaleString("en-IN")} <span className="text-sm font-normal text-muted-foreground">pts</span>
          </p>
          <p className="text-[11px] text-muted-foreground mt-1">Cumulative net verified recognition</p>
        </Card>

        <Card className="p-5 bg-card border-border">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="font-bold uppercase tracking-wider text-[10px]">
              {lbScope === "monthly" ? "Monthly Rank" : "All-Time Rank"}
            </span>
            <Trophy className="w-4 h-4 text-amber-400" />
          </div>
          <p className="font-heading text-2xl font-extrabold text-amber-400 mt-2">
            {currentUserEntry ? `#${currentUserEntry.rank}` : "—"}
          </p>
          <p className="text-[11px] text-muted-foreground mt-1">
            Among {pagination?.totalCount || 0} active members
          </p>
        </Card>

        <Card className="p-5 bg-card border-border">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="font-bold uppercase tracking-wider text-[10px]">Monthly Headroom</span>
            <TrendingUp className="w-4 h-4 text-sky-400" />
          </div>
          <p className="font-heading text-2xl font-extrabold text-sky-400 mt-2">
            {summary?.monthlyRemaining ?? Math.max(0, monthlyCap - monthlyTotal)} pts
          </p>
          <p className="text-[11px] text-muted-foreground mt-1">Remaining allowance this month</p>
        </Card>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-border/50 pb-3">
        {[
          { id: "overview", label: "Breakdown & Methodology" },
          { id: "leaderboard", label: "Leaderboards" },
          { id: "participate", label: "Volunteering, Referrals & Sharing" },
          { id: "history", label: "Participation Ledger" },
        ].map((tab) => (
          <Button
            key={tab.id}
            size="sm"
            variant={activeTab === tab.id ? "accent" : "outline"}
            onClick={() => setActiveTab(tab.id)}
            className="text-xs font-bold"
          >
            {tab.label}
          </Button>
        ))}
      </div>

      {/* ── TAB 1: Category Breakdown, Giving Summary & Methodology ── */}
      {activeTab === "overview" && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
            {CATEGORY_ORDER.map(({ key, icon: Icon, accentClass, barClass }) => {
              const cfg = policyCategories[key] || {};
              const stat = breakdown[key] || { points: 0, cap: cfg.monthlyCap || 0, remaining: cfg.monthlyCap || 0 };
              const pct = stat.cap > 0 ? Math.min(100, Math.round((stat.points / stat.cap) * 100)) : 0;

              return (
                <Card key={key} className="p-4 bg-card border-border flex flex-col justify-between space-y-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-foreground">{cfg.label || key}</span>
                      <Icon className={`w-4 h-4 ${accentClass}`} />
                    </div>
                    <p className="font-heading text-xl font-extrabold text-foreground">
                      {stat.points} <span className="text-xs text-muted-foreground font-normal">/ {stat.cap} pts</span>
                    </p>
                    <div className="h-1.5 w-full rounded-full bg-secondary overflow-hidden">
                      <div className={`h-full ${barClass} transition-all`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                  <div className="text-[10.5px] text-muted-foreground space-y-1">
                    <p className="font-semibold text-foreground/80">{stat.remaining} pts remaining</p>
                    {cfg.achievableMaxNote && <p className="leading-snug">{cfg.achievableMaxNote}</p>}
                  </div>
                </Card>
              );
            })}
          </div>

          {/* Verified Donations & Recurring Giving Context */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card className="p-5 bg-card border-border space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-heading text-base font-bold text-foreground flex items-center gap-2">
                  <Heart className="w-4 h-4 text-emerald-400" /> Verified One-Time Donations
                </h2>
                <Button asChild variant="outline" size="xs" className="text-[10px] gap-1">
                  <Link href="/dashboard/charity">
                    Donate Now <ExternalLink className="w-3 h-3" />
                  </Link>
                </Button>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Eligible one-time donations award <strong>1 point per ₹{policyCategories.donation?.inrPerPoint ?? 100}</strong> net verified payment (monthly cap: {policyCategories.donation?.monthlyCap ?? 30} pts). Mock test payments, failed/pending transactions, and saved allocation preferences earn <strong>0 points</strong>. Full or partial refunds automatically reverse corresponding points.
              </p>
            </Card>

            <Card className="p-5 bg-card border-border space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-heading text-base font-bold text-foreground flex items-center gap-2">
                  <RefreshCw className="w-4 h-4 text-sky-400" /> Recurring Membership Giving
                </h2>
                <Badge variant="outline" className="text-[10px] capitalize">
                  Plan Status: {summary?.subscriptionSummary?.status || "inactive"}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Earned <strong>{policyCategories.recurring_giving?.pointsPerCycle ?? 5} points per settled recurring billing cycle</strong> (monthly cap: {policyCategories.recurring_giving?.monthlyCap ?? 25} pts). Holding an active subscription without a settled invoice awards <strong>0 points</strong>. Settled cycles recorded on your account: <strong>{summary?.subscriptionSummary?.qualifyingCyclesCount ?? 0}</strong>.
              </p>
              <Button asChild variant="outline" size="xs" className="text-[10px]">
                <Link href="/dashboard/billing">View Billing History & Invoices</Link>
              </Button>
            </Card>
          </div>

          {/* Transparent Methodology */}
          <Card className="p-5 bg-card border-border space-y-3">
            <h3 className="font-heading text-sm font-bold text-foreground flex items-center gap-2">
              <Info className="w-4 h-4 text-accent" /> Scoring Methodology & Governance
            </h3>
            <ul className="text-xs text-muted-foreground space-y-1.5 list-disc pl-5">
              <li>Monthly caps reset on calendar month boundaries in the <strong>{timezone}</strong> timezone (maximum <strong>{monthlyCap}</strong> total points per month).</li>
              <li>Partial awards apply automatically when your remaining category or monthly allowance is smaller than an activity&apos;s standard value (for example, a second qualifying referral in a month earns 5 pts toward the 15-pt referral cap).</li>
              <li>Under the current configuration, a single monthly subscriber settles 1 billing cycle per month (5 of 25 recurring points) because artificial billing events are never generated.</li>
              <li>All ledger rows carry immutable source references and unique idempotency keys; user-submitted scores are rejected server-side.</li>
            </ul>
          </Card>
        </div>
      )}

      {/* ── TAB 2: Monthly & All-Time Leaderboards ── */}
      {activeTab === "leaderboard" && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
            <div className="flex gap-2">
              <Button
                size="sm"
                variant={lbScope === "monthly" ? "accent" : "outline"}
                onClick={() => { setLbScope("monthly"); setLbPage(1); }}
                className="text-xs font-bold"
              >
                Monthly Leaderboard ({periodMonth})
              </Button>
              <Button
                size="sm"
                variant={lbScope === "all_time" ? "accent" : "outline"}
                onClick={() => { setLbScope("all_time"); setLbPage(1); }}
                className="text-xs font-bold"
              >
                All-Time Ranking
              </Button>
            </div>
            {currentUserEntry && (
              <div className="text-xs bg-accent/10 border border-accent/25 px-3 py-1.5 rounded-xl font-semibold text-accent">
                Your Position: #{currentUserEntry.rank} · {currentUserEntry.score} pts
              </div>
            )}
          </div>

          {lbError && (
            <Alert variant="destructive">
              <AlertTitle>Leaderboard Error</AlertTitle>
              <AlertDescription>{lbError}</AlertDescription>
            </Alert>
          )}

          {lbLoading ? (
            <LoadingState message="Loading verified rankings..." />
          ) : leaderboard.length === 0 ? (
            <Card className="p-8 text-center text-xs text-muted-foreground bg-card border-border">
              No active participants ranked for this period yet.
            </Card>
          ) : (
            <>
              {/* Top Three Podium */}
              {topThree.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {topThree.map((entry, idx) => (
                    <Card
                      key={`${entry.rank}-${entry.displayName}-${idx}`}
                      className={`p-4 border ${
                        entry.isCurrentUser ? "border-accent bg-accent/5" : "border-border bg-card"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <Badge
                          className={`text-[10px] font-bold ${
                            entry.rank === 1
                              ? "bg-amber-500/20 text-amber-400 border-amber-500/35"
                              : "bg-secondary text-foreground border-border"
                          }`}
                        >
                          Rank #{entry.rank}
                        </Badge>
                        {entry.isCurrentUser && (
                          <Badge variant="outline" className="text-[9px] text-accent border-accent/40">You</Badge>
                        )}
                      </div>
                      <p className="font-heading text-base font-bold text-foreground mt-3 truncate">
                        {entry.displayName}
                      </p>
                      <p className="font-mono text-lg font-extrabold text-emerald-400 mt-1">
                        {entry.score.toLocaleString("en-IN")} pts
                      </p>
                    </Card>
                  ))}
                </div>
              )}

              {/* Paginated Leaderboard Table */}
              <Card className="overflow-hidden border-border bg-card">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-secondary/30 text-muted-foreground uppercase text-[10px] font-bold border-b border-border">
                      <tr>
                        <th className="py-3 px-5">Rank</th>
                        <th className="py-3 px-5">Participant</th>
                        <th className="py-3 px-5 text-right">Verified Points</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/40">
                      {leaderboard.map((entry, idx) => (
                        <tr
                          key={`${entry.rank}-${entry.displayName}-${idx}`}
                          className={entry.isCurrentUser ? "bg-accent/10" : "hover:bg-secondary/10"}
                        >
                          <td className="py-3.5 px-5 font-mono font-bold text-foreground">#{entry.rank}</td>
                          <td className="py-3.5 px-5 font-semibold text-foreground flex items-center gap-2">
                            <span>{entry.displayName}</span>
                            {entry.isCurrentUser && (
                              <Badge variant="outline" className="text-[9px] border-accent/40 text-accent">You</Badge>
                            )}
                          </td>
                          <td className="py-3.5 px-5 text-right font-mono font-bold text-emerald-400">
                            {entry.score.toLocaleString("en-IN")} pts
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Pagination Bar */}
                <div className="p-4 border-t border-border/50 flex items-center justify-between text-xs text-muted-foreground">
                  <span>
                    Page {pagination.page} of {pagination.totalPages} ({pagination.totalCount} total)
                  </span>
                  <div className="flex gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!pagination.hasPreviousPage}
                      onClick={() => setLbPage((p) => Math.max(1, p - 1))}
                      className="gap-1"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" /> Prev
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!pagination.hasNextPage}
                      onClick={() => setLbPage((p) => p + 1)}
                      className="gap-1"
                    >
                      Next <ChevronRight className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              </Card>
            </>
          )}
        </div>
      )}

      {/* ── TAB 3: Volunteering, Referrals & Sharing Workflows ── */}
      {activeTab === "participate" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Volunteering Workflow */}
          <Card className="p-5 bg-card border-border space-y-4">
            <div>
              <h2 className="font-heading text-base font-bold text-foreground flex items-center gap-2">
                <Users className="w-4 h-4 text-amber-400" /> Log Volunteering Hours
              </h2>
              <p className="text-[11px] text-muted-foreground mt-1">
                {policyCategories.volunteering?.pointsPerHour ?? 5} pts/verified hour (max {policyCategories.volunteering?.monthlyCap ?? 20}/month). Requires administrator approval before points are credited.
              </p>
            </div>

            {volNotice && (
              <Alert variant={volNotice.type === "error" ? "destructive" : "success"} className="py-2 px-3">
                <AlertDescription className="text-xs">{volNotice.text}</AlertDescription>
              </Alert>
            )}

            <form onSubmit={handleVolunteerSubmit} className="space-y-3">
              <div className="space-y-1">
                <label className="text-[10px] font-bold uppercase text-muted-foreground">Cause / Charity</label>
                <select
                  value={volCharityId}
                  onChange={(e) => setVolCharityId(e.target.value)}
                  className="w-full h-9 rounded-xl bg-secondary/20 border border-border px-3 text-xs text-foreground"
                  required
                >
                  {activeCharities.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold uppercase text-muted-foreground">Date</label>
                  <Input type="date" required value={volDate} onChange={(e) => setVolDate(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold uppercase text-muted-foreground">Hours</label>
                  <Input type="number" min="0.5" max="12" step="0.5" required value={volHours} onChange={(e) => setVolHours(e.target.value)} />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold uppercase text-muted-foreground">Activity Details</label>
                <textarea
                  required
                  minLength={10}
                  rows={3}
                  value={volDescription}
                  onChange={(e) => setVolDescription(e.target.value)}
                  placeholder="Summarize event, location, and tasks completed..."
                  className="w-full rounded-xl bg-secondary/20 border border-border px-3 py-2 text-xs text-foreground"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold uppercase text-muted-foreground">Evidence Link (Optional)</label>
                <Input type="url" placeholder="https://..." value={volProofUrl} onChange={(e) => setVolProofUrl(e.target.value)} />
              </div>
              <Button type="submit" variant="accent" size="sm" className="w-full text-xs font-bold" disabled={volSubmitting || activeCharities.length === 0}>
                {volSubmitting ? "Submitting..." : "Submit Volunteering Log"}
              </Button>
            </form>

            {(summary?.volunteeringSubmissions || []).length > 0 && (
              <div className="pt-3 border-t border-border/50 space-y-2">
                <p className="text-[10px] font-bold uppercase text-muted-foreground">Your Recent Submissions</p>
                {summary.volunteeringSubmissions.slice(0, 4).map((v) => (
                  <div key={v.id} className="p-2.5 rounded-xl bg-secondary/20 border border-border/40 text-[11px] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">{v.activity_date} · {v.approved_hours || v.hours} hrs</span>
                      {renderStatusBadge(v.status)}
                    </div>
                    {v.review_notes && <p className="text-[10px] text-muted-foreground">Note: {v.review_notes}</p>}
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Referral Workflow */}
          <Card className="p-5 bg-card border-border space-y-4">
            <div>
              <h2 className="font-heading text-base font-bold text-foreground flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-purple-400" /> Donor Referrals
              </h2>
              <p className="text-[11px] text-muted-foreground mt-1">
                Earn {policyCategories.referral?.pointsPerReferral ?? 10} pts per referred user after they complete their first verified real payment (max {policyCategories.referral?.monthlyCap ?? 15}/month). Self-referrals are rejected.
              </p>
            </div>

            {personalRefCode && (
              <div className="p-3 rounded-xl bg-secondary/20 border border-border/50 space-y-2">
                <span className="text-[10px] font-bold uppercase text-muted-foreground block">Your Referral Code</span>
                <div className="flex items-center justify-between gap-2">
                  <code className="font-mono text-sm font-bold text-accent">{personalRefCode}</code>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={async () => {
                      if (typeof navigator !== "undefined" && navigator.clipboard && referralSignupUrl) {
                        await navigator.clipboard.writeText(referralSignupUrl);
                        setRefCopied(true);
                        setTimeout(() => setRefCopied(false), 3000);
                      }
                    }}
                    className="gap-1 text-[10px]"
                  >
                    <Copy className="w-3 h-3" /> {refCopied ? "Copied Invite Link" : "Copy Referral Link"}
                  </Button>
                </div>
              </div>
            )}

            {referralData?.referredBy ? (
              <div className="p-3 rounded-xl bg-secondary/15 border border-border/40 text-xs space-y-1">
                <p className="font-semibold text-foreground">Referred By Code: <span className="font-mono text-accent">{referralData.referredBy.referral_code}</span></p>
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">Qualification status:</span>
                  {renderStatusBadge(referralData.referredBy.status)}
                </div>
              </div>
            ) : (
              <form onSubmit={handleClaimReferral} className="space-y-2 pt-2 border-t border-border/50">
                <label className="text-[10px] font-bold uppercase text-muted-foreground block">
                  Claim Referrer Code (Before Your First Payment)
                </label>
                {claimNotice && (
                  <Alert variant={claimNotice.type === "error" ? "destructive" : "success"} className="py-2 px-3">
                    <AlertDescription className="text-xs">{claimNotice.text}</AlertDescription>
                  </Alert>
                )}
                <div className="flex gap-2">
                  <Input
                    value={claimCode}
                    onChange={(e) => setClaimCode(e.target.value.toUpperCase())}
                    placeholder="FDR-XXXXXXXX"
                    className="font-mono uppercase text-xs"
                  />
                  <Button type="submit" size="sm" variant="outline" disabled={claimLoading || !claimCode.trim()}>
                    {claimLoading ? "Linking..." : "Claim"}
                  </Button>
                </div>
              </form>
            )}

            {(referralData?.referralsSent || []).length > 0 && (
              <div className="pt-3 border-t border-border/50 space-y-2">
                <p className="text-[10px] font-bold uppercase text-muted-foreground">Referrals Sent ({referralData.referralsSent.length})</p>
                {referralData.referralsSent.slice(0, 5).map((r) => (
                  <div key={r.id} className="p-2.5 rounded-xl bg-secondary/20 border border-border/40 flex items-center justify-between text-[11px]">
                    <span className="text-muted-foreground">{new Date(r.created_at).toLocaleDateString()}</span>
                    {renderStatusBadge(r.status)}
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Sharing Workflow */}
          <Card className="p-5 bg-card border-border space-y-4">
            <div>
              <h2 className="font-heading text-base font-bold text-foreground flex items-center gap-2">
                <Share2 className="w-4 h-4 text-accent" /> Verified Campaign Sharing
              </h2>
              <p className="text-[11px] text-muted-foreground mt-1">
                {policyCategories.sharing?.pointsPerShare ?? 1} pt per unique verified campaign engagement/month (max {policyCategories.sharing?.monthlyCap ?? 10}/month). Link generation awards 0 pts; an external visitor opening your tracked link verifies engagement.
              </p>
            </div>

            {shareNotice && (
              <Alert variant="destructive" className="py-2 px-3">
                <AlertDescription className="text-xs">{shareNotice.text}</AlertDescription>
              </Alert>
            )}

            <div className="space-y-2">
              <label className="text-[10px] font-bold uppercase text-muted-foreground">Select Cause to Share</label>
              <select
                value={shareCharityId}
                onChange={(e) => setShareCharityId(e.target.value)}
                className="w-full h-9 rounded-xl bg-secondary/20 border border-border px-3 text-xs text-foreground"
              >
                {activeCharities.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <Button
                type="button"
                variant="accent"
                size="sm"
                className="w-full text-xs font-bold"
                disabled={shareGenerating || !shareCharityId}
                onClick={() => handleCreateShareLink("link")}
              >
                {shareGenerating ? "Creating..." : "Generate Tracked Share Link"}
              </Button>
            </div>

            {shareFullUrl && (
              <div className="p-3 rounded-xl bg-secondary/20 border border-border/50 space-y-2.5">
                <p className="text-[10px] font-mono break-all text-foreground">{shareFullUrl}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={async () => {
                      if (typeof navigator !== "undefined" && navigator.clipboard) {
                        await navigator.clipboard.writeText(shareFullUrl);
                        setShareCopied(true);
                      }
                    }}
                  >
                    <Copy className="w-3 h-3 mr-1" /> {shareCopied ? "Copied" : "Copy Link"}
                  </Button>
                  <Button asChild size="xs" variant="outline">
                    <a href={`https://wa.me/?text=${encodeURIComponent(shareFullUrl)}`} target="_blank" rel="noopener noreferrer">
                      WhatsApp
                    </a>
                  </Button>
                  <Button asChild size="xs" variant="outline">
                    <a href={`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(shareFullUrl)}`} target="_blank" rel="noopener noreferrer">
                      LinkedIn
                    </a>
                  </Button>
                </div>
              </div>
            )}

            {(summary?.campaignShares || []).length > 0 && (
              <div className="pt-3 border-t border-border/50 space-y-2">
                <p className="text-[10px] font-bold uppercase text-muted-foreground">Tracked Shares ({summary.campaignShares.length})</p>
                {summary.campaignShares.slice(0, 4).map((s) => (
                  <div key={s.id} className="p-2.5 rounded-xl bg-secondary/20 border border-border/40 flex items-center justify-between text-[11px]">
                    <span className="text-muted-foreground">{s.period_month} · {s.click_count || 0} visits</span>
                    {renderStatusBadge(s.status)}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* ── TAB 4: Participation Ledger History ── */}
      {activeTab === "history" && (
        <Card className="overflow-hidden border-border bg-card">
          <div className="p-5 border-b border-border/60 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
            <div>
              <h2 className="font-heading text-base font-bold text-foreground">Participation Activity History</h2>
              <p className="text-[11px] text-muted-foreground">Audited ledger entries and pending/rejected verification submissions.</p>
            </div>
            <div className="flex gap-1.5 flex-wrap">
              {["all", "verified", "pending", "rejected", "reversed"].map((st) => (
                <Button
                  key={st}
                  size="xs"
                  variant={historyFilter === st ? "accent" : "outline"}
                  onClick={() => setHistoryFilter(st)}
                  className="capitalize text-[10px]"
                >
                  {st}
                </Button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-secondary/30 text-muted-foreground uppercase text-[10px] font-bold border-b border-border">
                <tr>
                  <th className="py-3 px-5">Date</th>
                  <th className="py-3 px-5">Category</th>
                  <th className="py-3 px-5">Activity</th>
                  <th className="py-3 px-5">Status</th>
                  <th className="py-3 px-5 text-right">Points</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {combinedHistory.map((item) => (
                  <tr key={item.id} className="hover:bg-secondary/10">
                    <td className="py-3.5 px-5 text-muted-foreground whitespace-nowrap">
                      {item.date ? new Date(item.date).toLocaleDateString() : "—"}
                    </td>
                    <td className="py-3.5 px-5">
                      <Badge variant="outline" className="text-[9px] capitalize">{item.category.replace(/_/g, " ")}</Badge>
                    </td>
                    <td className="py-3.5 px-5">
                      <span className="font-medium text-foreground block">{item.title}</span>
                      <span className="text-[10px] font-mono text-muted-foreground">{item.sourceRef}</span>
                    </td>
                    <td className="py-3.5 px-5">{renderStatusBadge(item.status)}</td>
                    <td
                      className={`py-3.5 px-5 text-right font-mono font-bold ${
                        item.points > 0 ? "text-emerald-400" : item.points < 0 ? "text-sky-400" : "text-muted-foreground"
                      }`}
                    >
                      {item.points > 0 ? `+${item.points}` : item.points} pts
                    </td>
                  </tr>
                ))}
                {combinedHistory.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-xs text-muted-foreground">
                      No participation activities match the selected filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
