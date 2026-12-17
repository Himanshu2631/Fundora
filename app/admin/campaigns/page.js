"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { LoadingState } from "@/components/ui/loading-state";
import {
  Plus,
  Sparkles,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Play,
  Flag,
  Send,
  ExternalLink,
} from "lucide-react";

export default function AdminCampaignsPage() {
  const [campaigns, setCampaigns] = useState([]);
  const [charities, setCharities] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [actionBanner, setActionBanner] = useState(null);

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);

  const defaultStart = new Date(Date.now() - 49 * 3600 * 1000).toISOString().slice(0, 16);
  const defaultDeadline = new Date(Date.now() + 28 * 24 * 3600 * 1000).toISOString().slice(0, 16);

  const [form, setForm] = useState({
    charity_id: "",
    title: "",
    description: "",
    category: "Environment",
    country: "IN",
    funding_goal: "50000",
    currency: "INR",
    start_at: defaultStart,
    deadline_at: defaultDeadline,
    image_url: "",
    publication_status: "published",
  });

  async function refresh() {
    try {
      setLoading(true);
      setError(null);
      const [campRes, charRes] = await Promise.all([
        fetch("/api/admin/campaigns", { cache: "no-store" }),
        fetch("/api/admin/charities", { cache: "no-store" }),
      ]);
      const campJson = await campRes.json().catch(() => ({}));
      const charJson = await charRes.json().catch(() => ({}));
      if (!campRes.ok) throw new Error(campJson.error || "Failed to load campaigns.");
      const cList = campJson.data || [];
      const chList = charJson.data || [];
      setCampaigns(cList);
      setCharities(chList);
      if (chList.length > 0 && !form.charity_id) {
        setForm((prev) => ({
          ...prev,
          charity_id: chList[0].id,
          category: chList[0].category || "Other",
        }));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleCreateCampaign(e) {
    e.preventDefault();
    setSubmitting(true);
    setFormError(null);
    try {
      const res = await fetch("/api/admin/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          funding_goal: Number(form.funding_goal),
          start_at: new Date(form.start_at).toISOString(),
          deadline_at: new Date(form.deadline_at).toISOString(),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to create campaign.");
      setIsCreateOpen(false);
      setActionBanner({ type: "success", text: `Campaign "${json.data?.title}" created cleanly.` });
      await refresh();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCampaignAction(campaignId, action) {
    setActionBanner(null);
    try {
      const res = await fetch(`/api/admin/campaigns/${encodeURIComponent(campaignId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Failed to ${action} campaign.`);
      setActionBanner({
        type: "success",
        text: `Updated campaign "${json.data?.title}" (${action}). Outcome: ${json.data?.outcome_status}.`,
      });
      await refresh();
    } catch (err) {
      setActionBanner({ type: "error", text: err.message });
    }
  }

  async function handleRunAssessment(campaignId, assessmentType = "initial_48h") {
    setActionBanner(null);
    try {
      const res = await fetch("/api/admin/assessments/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignId,
          assessmentType,
          allowLegacyBenchmark: false,
          allowUnsupportedSocialFeatures: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || json.reason || "Assessment failed.");
      }
      if (json.skipped) {
        setActionBanner({ type: "info", text: json.reason || "Assessment skipped (not yet eligible)." });
      } else {
        setActionBanner({
          type: "success",
          text: `XGBoost Viability Assessment completed (Score: ${json.assessment?.viability_score}/100, ${json.assessment?.risk_level}).`,
        });
      }
      await refresh();
    } catch (err) {
      setActionBanner({ type: "error", text: err.message });
    }
  }

  if (loading) {
    return (
      <div className="p-8">
        <LoadingState message="Loading finite-goal fundraising campaigns..." />
      </div>
    );
  }

  return (
    <div className="p-6 md:p-8 space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#162520]">
        <div>
          <span className="text-[10px] uppercase tracking-widest font-bold text-emerald-400">
            Finite-Goal Campaigns &amp; Outcomes
          </span>
          <h1 className="font-heading text-xl font-extrabold text-white mt-0.5">
            Campaign Management
          </h1>
          <p className="text-xs text-[#8A9690] mt-0.5">
            Create time-bounded fundraising campaigns linked to verified charities, track net payments, run 48h ML assessments, and record outcomes.
          </p>
        </div>

        <Button
          onClick={() => setIsCreateOpen(true)}
          className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
        >
          <Plus className="w-4 h-4 mr-1.5" />
          New Finite-Goal Campaign
        </Button>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-xs text-red-400">
          {error}
        </div>
      )}

      {actionBanner && (
        <div
          className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
            actionBanner.type === "error"
              ? "bg-red-500/10 border-red-500/20 text-red-300"
              : actionBanner.type === "info"
                ? "bg-amber-500/10 border-amber-500/20 text-amber-200"
                : "bg-emerald-500/10 border-emerald-500/20 text-emerald-300"
          }`}
        >
          {actionBanner.type === "error" ? (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>{actionBanner.text}</span>
        </div>
      )}

      {campaigns.length === 0 ? (
        <Card className="bg-[#0A1C16] border-[#162520] p-8 text-center text-xs text-[#8A9690]">
          No finite-goal campaigns created yet. Create a campaign linked to an active charity to collect campaign-specific donations and run 48-hour viability assessments.
        </Card>
      ) : (
        <div className="space-y-4">
          {campaigns.map((camp) => {
            const p = camp.progress || {};
            const elig = camp.eligibility || {};
            const latest = camp.latest_assessment || null;

            return (
              <Card key={camp.id} className="bg-[#0A1C16] border-[#162520] p-5 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-bold text-white">{camp.title}</h2>
                      <Badge variant="outline" className="text-[10px] font-mono uppercase">
                        {camp.publication_status}
                      </Badge>
                      <Badge
                        variant="outline"
                        className="bg-emerald-500/10 text-emerald-300 border-emerald-500/20 text-[10px] font-mono uppercase"
                      >
                        Outcome: {camp.outcome_status}
                      </Badge>
                      {camp.is_research_fixture && (
                        <Badge variant="outline" className="bg-amber-500/10 text-amber-300 border-amber-500/20 text-[10px]">
                          Fixture ({camp.fixture_kind || "sandbox_demo"})
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-[#8A9690] max-w-3xl">{camp.description}</p>
                    <p className="text-[11px] text-[#8A9690]">
                      Charity: <span className="text-white font-medium">{camp.charities?.name || camp.charity_id}</span>
                      {" · "}Category: <span className="text-white">{camp.category}</span>
                      {" · "}Window: {new Date(camp.start_at).toLocaleDateString()} → {new Date(camp.deadline_at).toLocaleDateString()}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {camp.publication_status === "draft" && (
                      <Button
                        size="sm"
                        onClick={() => handleCampaignAction(camp.id, "publish")}
                        className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                      >
                        <Send className="w-3.5 h-3.5 mr-1" /> Publish
                      </Button>
                    )}

                    {elig.eligible ? (
                      <Button
                        size="sm"
                        onClick={() => handleRunAssessment(camp.id, "initial_48h")}
                        className="bg-emerald-700 hover:bg-emerald-600 text-white text-xs"
                      >
                        <Play className="w-3.5 h-3.5 mr-1" /> Run 48h ML Assessment
                      </Button>
                    ) : latest ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleRunAssessment(camp.id, "reassessment")}
                        className="border-[#162520] text-xs"
                      >
                        <Sparkles className="w-3.5 h-3.5 mr-1" /> Reassess (XGBoost)
                      </Button>
                    ) : null}

                    {camp.publication_status === "published" && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleCampaignAction(camp.id, "close")}
                        className="border-amber-500/30 text-amber-300 hover:bg-amber-500/10 text-xs"
                      >
                        <Flag className="w-3.5 h-3.5 mr-1" /> Close &amp; Record Outcome
                      </Button>
                    )}

                    {camp.publication_status === "published" && !camp.is_research_fixture && (
                      <Link
                        href={`/campaigns/${camp.id}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#162520] text-xs text-[#C8D2CD] hover:text-white"
                      >
                        Donor View <ExternalLink className="w-3 h-3" />
                      </Link>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                  <div className="p-3 rounded-lg bg-[#060C0A] border border-[#162520]">
                    <span className="text-[10px] text-[#8A9690] uppercase block">Funding Goal</span>
                    <span className="font-mono font-bold text-white">
                      {p.currency} {Number(p.funding_goal || camp.funding_goal).toLocaleString("en-IN")}
                    </span>
                  </div>
                  <div className="p-3 rounded-lg bg-[#060C0A] border border-[#162520]">
                    <span className="text-[10px] text-[#8A9690] uppercase block">Net Raised ({p.verified_payment_count || 0} tx)</span>
                    <span className="font-mono font-bold text-emerald-300">
                      {p.currency} {Number(p.net_raised || 0).toLocaleString("en-IN")} ({p.progress_percentage || 0}%)
                    </span>
                    {p.contains_only_sandbox_funds && (
                      <span className="text-[10px] text-amber-400 block">Sandbox Test Funds</span>
                    )}
                  </div>
                  <div className="p-3 rounded-lg bg-[#060C0A] border border-[#162520]">
                    <span className="text-[10px] text-[#8A9690] uppercase block">First-48h Raised</span>
                    <span className="font-mono font-bold text-white">
                      {p.currency} {Number(p.first_48h_net_raised || 0).toLocaleString("en-IN")}
                    </span>
                  </div>
                  <div className="p-3 rounded-lg bg-[#060C0A] border border-[#162520]">
                    <span className="text-[10px] text-[#8A9690] uppercase block">48h Eligibility</span>
                    <span className={elig.eligible ? "text-emerald-400 font-medium" : "text-[#C8D2CD]"}>
                      {elig.eligible ? "Eligible now" : elig.reason}
                    </span>
                  </div>
                  <div className="p-3 rounded-lg bg-[#060C0A] border border-[#162520]">
                    <span className="text-[10px] text-[#8A9690] uppercase block">Latest Benchmark</span>
                    {latest ? (
                      <Link href={`/admin/assessments/${latest.id}`} className="text-emerald-400 font-mono hover:underline font-semibold">
                        Score {latest.viability_score}/100 ({latest.risk_level}) →
                      </Link>
                    ) : (
                      <span className="text-[#8A9690] flex items-center gap-1">
                        <Clock className="w-3 h-3" /> Not assessed
                      </span>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal isOpen={isCreateOpen} onClose={() => setIsCreateOpen(false)} title="Create Finite-Goal Fundraising Campaign">
        <form onSubmit={handleCreateCampaign} className="space-y-4 text-xs">
          {formError && (
            <div className="p-2.5 rounded bg-red-500/10 border border-red-500/20 text-red-400">{formError}</div>
          )}

          <div className="space-y-1">
            <label className="text-[#8A9690] font-semibold uppercase text-[10px]">Partner Charity</label>
            <select
              value={form.charity_id}
              onChange={(e) => setForm({ ...form, charity_id: e.target.value })}
              className="w-full h-9 rounded-md bg-[#060C0A] border border-[#162520] px-3 text-white"
              required
            >
              {charities.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  {ch.name} ({ch.status})
                </option>
              ))}
            </select>
          </div>

          <Input
            label="Campaign Title"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            placeholder="Emergency Water Filters for 200 Rural Homes"
            required
          />

          <div className="space-y-1">
            <label className="text-[#8A9690] font-semibold uppercase text-[10px]">Campaign Story / Description</label>
            <textarea
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              rows={3}
              className="w-full rounded-md bg-[#060C0A] border border-[#162520] p-2.5 text-white"
              placeholder="Explain the finite project budget, beneficiary scope, and timeline..."
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Funding Target"
              type="number"
              min="1"
              step="1"
              value={form.funding_goal}
              onChange={(e) => setForm({ ...form, funding_goal: e.target.value })}
              required
            />
            <div className="space-y-1">
              <label className="text-[#8A9690] font-semibold uppercase text-[10px]">Currency</label>
              <select
                value={form.currency}
                onChange={(e) => setForm({ ...form, currency: e.target.value })}
                className="w-full h-9 rounded-md bg-[#060C0A] border border-[#162520] px-3 text-white"
              >
                <option value="INR">INR (₹)</option>
                <option value="USD">USD ($)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Category"
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
              required
            />
            <Input
              label="Country Code"
              value={form.country}
              onChange={(e) => setForm({ ...form, country: e.target.value })}
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[#8A9690] font-semibold uppercase text-[10px]">Start Timestamp</label>
              <input
                type="datetime-local"
                value={form.start_at}
                onChange={(e) => setForm({ ...form, start_at: e.target.value })}
                className="w-full h-9 rounded-md bg-[#060C0A] border border-[#162520] px-2 text-white"
                required
              />
            </div>
            <div className="space-y-1">
              <label className="text-[#8A9690] font-semibold uppercase text-[10px]">Deadline Timestamp</label>
              <input
                type="datetime-local"
                value={form.deadline_at}
                onChange={(e) => setForm({ ...form, deadline_at: e.target.value })}
                className="w-full h-9 rounded-md bg-[#060C0A] border border-[#162520] px-2 text-white"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Cover Image URL (Optional)"
              value={form.image_url}
              onChange={(e) => setForm({ ...form, image_url: e.target.value })}
              placeholder="https://..."
            />
            <div className="space-y-1">
              <label className="text-[#8A9690] font-semibold uppercase text-[10px]">Initial Status</label>
              <select
                value={form.publication_status}
                onChange={(e) => setForm({ ...form, publication_status: e.target.value })}
                className="w-full h-9 rounded-md bg-[#060C0A] border border-[#162520] px-3 text-white"
              >
                <option value="published">Published</option>
                <option value="draft">Draft (Requires Publish)</option>
              </select>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setIsCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting} className="bg-emerald-600 hover:bg-emerald-500 text-white">
              {submitting ? "Creating..." : "Create Campaign"}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
