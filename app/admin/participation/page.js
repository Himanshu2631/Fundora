"use client";

import { useState, useEffect, useMemo } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { LoadingState } from "@/components/ui/loading-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import {
  Trophy,
  Users,
  Search,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Share2,
  UserPlus,
  AlertTriangle,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from "lucide-react";

const PAGE_SIZE = 10;

export default function AdminParticipationPage() {
  const [summaryStats, setSummaryStats] = useState(null);
  const [impactEvents, setImpactEvents] = useState([]);
  const [volunteerSubmissions, setVolunteerSubmissions] = useState([]);
  const [referrals, setReferrals] = useState([]);
  const [campaignShares, setCampaignShares] = useState([]);
  const [drawParticipations, setDrawParticipations] = useState([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [actionMsg, setActionMsg] = useState(null);

  const [activeTab, setActiveTab] = useState("volunteering");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [page, setPage] = useState(1);

  // Volunteer review modal state
  const [reviewingVol, setReviewingVol] = useState(null);
  const [reviewAction, setReviewAction] = useState("approve");
  const [approvedHours, setApprovedHours] = useState("");
  const [reviewNotes, setReviewNotes] = useState("");
  const [reviewSaving, setReviewSaving] = useState(false);

  const loadData = async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/admin/participation", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to load participation records");
      setSummaryStats(payload.summaryStats || null);
      setImpactEvents(payload.impactEvents || []);
      setVolunteerSubmissions(payload.volunteerSubmissions || []);
      setReferrals(payload.referrals || []);
      setCampaignShares(payload.campaignShares || []);
      setDrawParticipations(payload.drawParticipations || []);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    setPage(1);
  }, [activeTab, search, statusFilter, categoryFilter]);

  const handleOpenReview = (submission, action) => {
    setReviewingVol(submission);
    setReviewAction(action);
    setApprovedHours(String(submission.approved_hours || submission.hours || 1));
    setReviewNotes("");
  };

  const handleConfirmVolunteerReview = async () => {
    if (!reviewingVol) return;
    setReviewSaving(true);
    setActionMsg(null);
    try {
      const res = await fetch(`/api/admin/volunteering/${encodeURIComponent(reviewingVol.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: reviewAction,
          approvedHours: reviewAction === "approve" ? Number(approvedHours) : undefined,
          reviewNotes: reviewNotes.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to process volunteer review.");
      setReviewingVol(null);
      setActionMsg({
        type: "success",
        text: `Volunteer log ${reviewAction}d successfully${
          json.awardResult?.points_awarded ? ` (+${json.awardResult.points_awarded} pts awarded)` : ""
        }${json.reversalResult?.points_reversed ? ` (-${json.reversalResult.points_reversed} pts reversed)` : ""}.`,
      });
      await loadData();
    } catch (err) {
      setActionMsg({ type: "error", text: err.message });
    } finally {
      setReviewSaving(false);
    }
  };

  const q = search.trim().toLowerCase();

  const filteredRows = useMemo(() => {
    if (activeTab === "volunteering") {
      return volunteerSubmissions.filter((v) => {
        const matchQ =
          !q ||
          (v.user_name || "").toLowerCase().includes(q) ||
          (v.user_email || "").toLowerCase().includes(q) ||
          (v.charity_name || "").toLowerCase().includes(q) ||
          (v.description || "").toLowerCase().includes(q);
        const matchSt = statusFilter === "all" || v.status === statusFilter;
        return matchQ && matchSt;
      });
    }
    if (activeTab === "referrals") {
      return referrals.filter((r) => {
        const matchQ =
          !q ||
          (r.referrer_name || "").toLowerCase().includes(q) ||
          (r.referrer_email || "").toLowerCase().includes(q) ||
          (r.referred_email || "").toLowerCase().includes(q) ||
          (r.referral_code || "").toLowerCase().includes(q);
        const matchSt =
          statusFilter === "all" ||
          (statusFilter === "suspicious" ? r.is_suspicious : r.status === statusFilter);
        return matchQ && matchSt;
      });
    }
    if (activeTab === "sharing") {
      return campaignShares.filter((s) => {
        const matchQ =
          !q ||
          (s.user_name || "").toLowerCase().includes(q) ||
          (s.user_email || "").toLowerCase().includes(q) ||
          (s.charity_name || "").toLowerCase().includes(q) ||
          (s.share_token || "").toLowerCase().includes(q);
        const matchSt =
          statusFilter === "all" ||
          (statusFilter === "suspicious" ? s.is_suspicious : s.status === statusFilter);
        return matchQ && matchSt;
      });
    }
    if (activeTab === "ledger") {
      return impactEvents.filter((e) => {
        const matchQ =
          !q ||
          (e.user_name || "").toLowerCase().includes(q) ||
          (e.user_email || "").toLowerCase().includes(q) ||
          (e.source_reference || "").toLowerCase().includes(q) ||
          (e.description || "").toLowerCase().includes(q);
        const matchCat = categoryFilter === "all" || (e.activity_type || "legacy_manual") === categoryFilter;
        const matchSt =
          statusFilter === "all" ||
          (statusFilter === "suspicious"
            ? e.is_suspicious
            : e.activity_status === statusFilter || e.verification_status === statusFilter);
        return matchQ && matchCat && matchSt;
      });
    }
    return drawParticipations.filter((d) => {
      const matchQ =
        !q ||
        (d.user_name || "").toLowerCase().includes(q) ||
        (d.user_email || "").toLowerCase().includes(q) ||
        (d.draw_title || "").toLowerCase().includes(q);
      return matchQ;
    });
  }, [activeTab, volunteerSubmissions, referrals, campaignShares, impactEvents, drawParticipations, q, statusFilter, categoryFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const clampedPage = Math.min(page, totalPages);
  const paginatedRows = filteredRows.slice((clampedPage - 1) * PAGE_SIZE, clampedPage * PAGE_SIZE);

  if (loading) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-6">
        <LoadingState message="Loading administrator participation & ledger console..." />
      </div>
    );
  }

  const catTotals = summaryStats?.categoryBreakdown || {};

  return (
    <div className="p-6 md:p-8 space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <span className="text-[10px] font-bold uppercase tracking-widest text-red-400">Governance & Audit</span>
          <h1 className="font-heading text-2xl font-extrabold text-white mt-0.5">
            Participation & Impact Ledger Management
          </h1>
          <p className="text-xs text-[#8A9690] mt-0.5">
            Verify volunteering hours, inspect referral & share signals, and audit immutable Impact Score ledger entries.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={loadData} className="border-[#162520] text-[#8A9690] text-xs gap-1.5">
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </Button>
      </div>

      {/* Top KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-4 bg-[#0A1C16] border-[#162520]">
          <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Net Participation Points</p>
          <p className="font-heading text-xl font-extrabold text-emerald-400 mt-1">
            {(summaryStats?.totalPoints ?? 0).toLocaleString("en-IN")} pts
          </p>
        </Card>
        <Card className="p-4 bg-[#0A1C16] border-[#162520]">
          <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Active Participants</p>
          <p className="font-heading text-xl font-extrabold text-white mt-1">
            {summaryStats?.activeParticipants ?? 0}
          </p>
        </Card>
        <Card className="p-4 bg-[#0A1C16] border-[#162520]">
          <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Pending Volunteer Reviews</p>
          <p className="font-heading text-xl font-extrabold text-amber-400 mt-1">
            {summaryStats?.pendingVolunteers ?? 0}
          </p>
        </Card>
        <Card className="p-4 bg-[#0A1C16] border-[#162520]">
          <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Suspicious / Rejected Signals</p>
          <p className="font-heading text-xl font-extrabold text-red-400 mt-1">
            {summaryStats?.suspiciousSignals ?? 0}
          </p>
        </Card>
      </div>

      {/* Category Breakdown Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { key: "donation", label: "One-Time Donations" },
          { key: "recurring_giving", label: "Recurring Cycles" },
          { key: "volunteering", label: "Volunteering" },
          { key: "referral", label: "Referrals" },
          { key: "sharing", label: "Campaign Sharing" },
          { key: "reversal", label: "Refund Reversals" },
        ].map((cat) => (
          <Card key={cat.key} className="p-3 bg-[#0A1C16] border-[#162520]">
            <p className="text-[9px] font-bold uppercase tracking-wider text-[#8A9690]">{cat.label}</p>
            <p className="font-mono text-sm font-bold text-white mt-1">
              {(catTotals[cat.key] || 0).toLocaleString("en-IN")} pts
            </p>
          </Card>
        ))}
      </div>

      {error && (
        <div className="p-4 bg-red-500/10 border border-red-500/25 rounded-xl text-xs text-red-400">{error}</div>
      )}
      {actionMsg && (
        <Alert variant={actionMsg.type === "error" ? "destructive" : "success"}>
          <AlertDescription className="text-xs">{actionMsg.text}</AlertDescription>
        </Alert>
      )}

      {/* Tabs + Search Filters */}
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {[
            { id: "volunteering", label: `Volunteering Queue (${volunteerSubmissions.length})`, icon: Users },
            { id: "referrals", label: `Referrals (${referrals.length})`, icon: UserPlus },
            { id: "sharing", label: `Campaign Shares (${campaignShares.length})`, icon: Share2 },
            { id: "ledger", label: `Point Ledger (${impactEvents.length})`, icon: Trophy },
            { id: "draws", label: `Community Draws (${drawParticipations.length})`, icon: CheckCircle2 },
          ].map((tab) => (
            <Button
              key={tab.id}
              size="sm"
              variant="outline"
              onClick={() => {
                setActiveTab(tab.id);
                setStatusFilter("all");
                setCategoryFilter("all");
              }}
              className={`text-xs gap-1.5 ${
                activeTab === tab.id
                  ? "bg-red-600 text-white border-red-600"
                  : "bg-[#0A1C16] border-[#162520] text-[#8A9690]"
              }`}
            >
              <tab.icon className="w-3.5 h-3.5" /> {tab.label}
            </Button>
          ))}
        </div>

        <div className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#8A9690]" />
            <Input
              placeholder="Search donor name, email, cause, code, or source reference..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 h-10 bg-[#0A1C16] border-[#162520] text-white text-xs"
            />
          </div>

          {activeTab === "volunteering" && (
            <div className="flex gap-1.5 flex-wrap">
              {["all", "pending", "approved", "rejected", "revoked"].map((st) => (
                <Button
                  key={st}
                  size="sm"
                  variant="outline"
                  onClick={() => setStatusFilter(st)}
                  className={`text-[10px] h-10 capitalize ${
                    statusFilter === st ? "bg-accent text-[#060C0A] border-accent font-bold" : "border-[#162520] text-[#8A9690]"
                  }`}
                >
                  {st}
                </Button>
              ))}
            </div>
          )}

          {(activeTab === "referrals" || activeTab === "sharing") && (
            <div className="flex gap-1.5 flex-wrap">
              {(activeTab === "referrals"
                ? ["all", "pending", "rewarded", "rejected", "reversed", "suspicious"]
                : ["all", "pending_verification", "verified", "rejected", "suspicious"]
              ).map((st) => (
                <Button
                  key={st}
                  size="sm"
                  variant="outline"
                  onClick={() => setStatusFilter(st)}
                  className={`text-[10px] h-10 capitalize ${
                    statusFilter === st ? "bg-accent text-[#060C0A] border-accent font-bold" : "border-[#162520] text-[#8A9690]"
                  }`}
                >
                  {st.replace("_", " ")}
                </Button>
              ))}
            </div>
          )}

          {activeTab === "ledger" && (
            <div className="flex gap-2">
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="h-10 rounded-xl bg-[#0A1C16] border border-[#162520] px-3 text-xs text-white"
              >
                <option value="all">All Categories</option>
                <option value="donation">Donations</option>
                <option value="recurring_giving">Recurring</option>
                <option value="volunteering">Volunteering</option>
                <option value="referral">Referrals</option>
                <option value="sharing">Sharing</option>
                <option value="reversal">Reversals</option>
              </select>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setStatusFilter(statusFilter === "suspicious" ? "all" : "suspicious")}
                className={`h-10 text-[10px] ${
                  statusFilter === "suspicious" ? "bg-red-600 text-white border-red-600" : "border-[#162520] text-[#8A9690]"
                }`}
              >
                Flagged Only
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Main Content Table */}
      <Card className="overflow-hidden bg-[#0A1C16] border-[#162520]">
        {activeTab === "volunteering" && (
          <Table>
            <TableHeader>
              <TableRow className="border-[#162520]">
                <TableHead className="pl-6 text-[#8A9690] text-[10px] uppercase">Donor</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Charity & Activity</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Hours</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Status</TableHead>
                <TableHead className="text-right pr-6 text-[#8A9690] text-[10px] uppercase">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paginatedRows.map((v) => (
                <TableRow key={v.id} className="border-[#162520]">
                  <TableCell className="pl-6">
                    <span className="text-xs font-bold text-white block">{v.user_name}</span>
                    <span className="text-[10px] text-[#8A9690]">{v.user_email}</span>
                  </TableCell>
                  <TableCell className="max-w-xs">
                    <span className="text-xs font-semibold text-white block">{v.charity_name} ({v.activity_date})</span>
                    <span className="text-[11px] text-[#8A9690] block line-clamp-2">{v.description}</span>
                    {v.proof_url && (
                      <a href={v.proof_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[10px] text-accent hover:underline mt-0.5">
                        Inspect Evidence <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    )}
                  </TableCell>
                  <TableCell className="text-xs font-mono text-white">
                    {v.approved_hours ?? v.hours} hrs
                  </TableCell>
                  <TableCell>
                    <Badge
                      className={`text-[9px] capitalize ${
                        v.status === "approved"
                          ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/25"
                          : v.status === "pending"
                            ? "bg-amber-500/15 text-amber-400 border-amber-500/25"
                            : "bg-red-500/15 text-red-400 border-red-500/25"
                      }`}
                    >
                      {v.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right pr-6 space-x-1.5">
                    {v.status === "pending" && (
                      <>
                        <Button size="xs" variant="outline" onClick={() => handleOpenReview(v, "approve")} className="text-[10px] border-emerald-500/35 text-emerald-400">
                          Approve
                        </Button>
                        <Button size="xs" variant="outline" onClick={() => handleOpenReview(v, "reject")} className="text-[10px] border-red-500/35 text-red-400">
                          Reject
                        </Button>
                      </>
                    )}
                    {v.status === "approved" && (
                      <Button size="xs" variant="outline" onClick={() => handleOpenReview(v, "revoke")} className="text-[10px] border-amber-500/35 text-amber-400">
                        <RotateCcw className="w-3 h-3 mr-1" /> Revoke Points
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {paginatedRows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-center py-8 text-xs text-[#8A9690]">No volunteer submissions match your filter.</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}

        {activeTab === "referrals" && (
          <Table>
            <TableHeader>
              <TableRow className="border-[#162520]">
                <TableHead className="pl-6 text-[#8A9690] text-[10px] uppercase">Referrer</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Referred User</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Code</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Status</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Audit Signal</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paginatedRows.map((r) => (
                <TableRow key={r.id} className="border-[#162520]">
                  <TableCell className="pl-6">
                    <span className="text-xs font-bold text-white block">{r.referrer_name}</span>
                    <span className="text-[10px] text-[#8A9690]">{r.referrer_email}</span>
                  </TableCell>
                  <TableCell>
                    <span className="text-xs font-bold text-white block">{r.referred_name}</span>
                    <span className="text-[10px] text-[#8A9690]">{r.referred_email}</span>
                  </TableCell>
                  <TableCell className="text-xs font-mono text-accent">{r.referral_code}</TableCell>
                  <TableCell>
                    <Badge className="text-[9px] capitalize">{r.status}</Badge>
                  </TableCell>
                  <TableCell className="text-xs text-[#8A9690]">
                    {r.is_suspicious ? (
                      <span className="text-red-400 inline-flex items-center gap-1"><AlertTriangle className="w-3 h-3" /> {r.rejection_reason || "Flagged"}</span>
                    ) : (
                      r.qualifying_payment_id ? `Payment: ${String(r.qualifying_payment_id).slice(0, 10)}` : "Awaiting verified payment"
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {paginatedRows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-center py-8 text-xs text-[#8A9690]">No referral records match your filter.</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}

        {activeTab === "sharing" && (
          <Table>
            <TableHeader>
              <TableRow className="border-[#162520]">
                <TableHead className="pl-6 text-[#8A9690] text-[10px] uppercase">Sharer</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Cause & Channel</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Period / Clicks</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Status</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Signal</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paginatedRows.map((s) => (
                <TableRow key={s.id} className="border-[#162520]">
                  <TableCell className="pl-6">
                    <span className="text-xs font-bold text-white block">{s.user_name}</span>
                    <span className="text-[10px] text-[#8A9690]">{s.user_email}</span>
                  </TableCell>
                  <TableCell>
                    <span className="text-xs font-semibold text-white block">{s.charity_name}</span>
                    <span className="text-[10px] text-[#8A9690] uppercase">{s.channel} · {s.share_token}</span>
                  </TableCell>
                  <TableCell className="text-xs text-[#8A9690]">{s.period_month} · {s.click_count || 0} visits</TableCell>
                  <TableCell><Badge className="text-[9px] capitalize">{s.status}</Badge></TableCell>
                  <TableCell className="text-xs">
                    {s.is_suspicious ? (
                      <span className="text-amber-400 inline-flex items-center gap-1"><AlertTriangle className="w-3 h-3" /> Shared IP cluster</span>
                    ) : (
                      <span className="text-[#8A9690]">Normal</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {paginatedRows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-center py-8 text-xs text-[#8A9690]">No campaign share records match your filter.</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}

        {activeTab === "ledger" && (
          <Table>
            <TableHeader>
              <TableRow className="border-[#162520]">
                <TableHead className="pl-6 text-[#8A9690] text-[10px] uppercase">Donor</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Category</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Source & Description</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Period</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Points</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paginatedRows.map((ev) => (
                <TableRow key={ev.id} className="border-[#162520]">
                  <TableCell className="pl-6">
                    <span className="text-xs font-bold text-white block">{ev.user_name}</span>
                    <span className="text-[10px] text-[#8A9690]">{ev.user_email}</span>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="text-[9px] capitalize text-white border-[#162520]">
                      {(ev.activity_type || "legacy").replace(/_/g, " ")}
                    </Badge>
                    {ev.is_suspicious && (
                      <span className="block text-[9px] text-red-400 mt-0.5">Duplicate ref</span>
                    )}
                  </TableCell>
                  <TableCell className="text-xs text-[#8A9690]">
                    <span className="text-white block">{ev.description || "—"}</span>
                    <span className="text-[10px] font-mono">{ev.source_reference || ev.idempotency_key || "—"}</span>
                  </TableCell>
                  <TableCell className="text-xs text-[#8A9690]">{ev.period_month || ev.score_date}</TableCell>
                  <TableCell className={`text-xs font-mono font-bold ${ev.points_effective >= 0 ? "text-emerald-400" : "text-sky-400"}`}>
                    {ev.points_effective >= 0 ? `+${ev.points_effective}` : ev.points_effective} pts
                  </TableCell>
                </TableRow>
              ))}
              {paginatedRows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-center py-8 text-xs text-[#8A9690]">No point ledger rows match your filter.</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}

        {activeTab === "draws" && (
          <Table>
            <TableHeader>
              <TableRow className="border-[#162520]">
                <TableHead className="pl-6 text-[#8A9690] text-[10px] uppercase">Donor</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Draw</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Status</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Recorded</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paginatedRows.map((dp) => (
                <TableRow key={dp.id} className="border-[#162520]">
                  <TableCell className="pl-6">
                    <span className="text-xs font-bold text-white block">{dp.user_name}</span>
                    <span className="text-[10px] text-[#8A9690]">{dp.user_email}</span>
                  </TableCell>
                  <TableCell className="text-xs text-white font-semibold">{dp.draw_title}</TableCell>
                  <TableCell>
                    <Badge className="text-[9px] capitalize bg-emerald-500/15 text-emerald-400 border-emerald-500/25">
                      {dp.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs text-[#8A9690]">{new Date(dp.created_at).toLocaleDateString()}</TableCell>
                </TableRow>
              ))}
              {paginatedRows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="text-center py-8 text-xs text-[#8A9690]">No draw participation records yet.</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}

        {/* Pagination Controls */}
        <div className="p-4 border-t border-[#162520] flex items-center justify-between text-xs text-[#8A9690]">
          <span>
            Page {clampedPage} of {totalPages} ({filteredRows.length} items)
          </span>
          <div className="flex gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={clampedPage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="border-[#162520] text-[#8A9690] gap-1"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> Prev
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={clampedPage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="border-[#162520] text-[#8A9690] gap-1"
            >
              Next <ChevronRight className="w-3.5 h-3.5" />
            </Button>
          </div>
        </div>
      </Card>

      {/* Volunteer Review Modal */}
      <Modal
        isOpen={Boolean(reviewingVol)}
        onClose={() => { if (!reviewSaving) setReviewingVol(null); }}
        title={
          reviewAction === "approve"
            ? "Approve Volunteer Submission"
            : reviewAction === "revoke"
              ? "Revoke Volunteer Approval & Reverse Points"
              : "Reject Volunteer Submission"
        }
        className="max-w-md"
      >
        {reviewingVol && (
          <div className="space-y-4">
            <div className="p-3 rounded-xl bg-[#0F241D] border border-[#162520] text-xs space-y-1">
              <p className="font-bold text-white">{reviewingVol.user_name} — {reviewingVol.charity_name}</p>
              <p className="text-[#8A9690]">{reviewingVol.activity_date} · Requested {reviewingVol.hours} hrs</p>
              <p className="text-[#8A9690] pt-1">{reviewingVol.description}</p>
            </div>

            {reviewAction === "approve" && (
              <div className="space-y-1">
                <label className="text-[10px] font-bold uppercase text-[#8A9690]">Approved Hours (5 pts / hr)</label>
                <Input
                  type="number"
                  min="0.5"
                  max="12"
                  step="0.5"
                  value={approvedHours}
                  onChange={(e) => setApprovedHours(e.target.value)}
                  className="bg-[#060C0A] border-[#162520] text-white text-xs"
                />
              </div>
            )}

            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase text-[#8A9690]">Review Notes</label>
              <Input
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                placeholder={
                  reviewAction === "revoke"
                    ? "Reason for revoking approved hours..."
                    : "Optional verification note..."
                }
                className="bg-[#060C0A] border-[#162520] text-white text-xs"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#162520]">
              <Button variant="outline" size="sm" onClick={() => setReviewingVol(null)} disabled={reviewSaving}>
                Cancel
              </Button>
              <Button
                variant={reviewAction === "approve" ? "accent" : "destructive"}
                size="sm"
                onClick={handleConfirmVolunteerReview}
                disabled={reviewSaving}
              >
                {reviewSaving
                  ? "Processing..."
                  : reviewAction === "approve"
                    ? "Confirm Approval & Credit Engine"
                    : reviewAction === "revoke"
                      ? "Revoke & Reverse Points"
                      : "Reject Submission"}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
