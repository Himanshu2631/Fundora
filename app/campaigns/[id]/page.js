"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadingState } from "@/components/ui/loading-state";
import { useAuth } from "@/hooks/useAuth";
import {
  ArrowLeft,
  Calendar,
  Heart,
  ShieldCheck,
  Target,
  Users,
  AlertTriangle,
} from "lucide-react";

export default function PublicCampaignDetailPage() {
  const params = useParams();
  const campaignId = params?.id;
  const { user } = useAuth();

  const [campaign, setCampaign] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [amount, setAmount] = useState("500");
  const [donating, setDonating] = useState(false);
  const [donateError, setDonateError] = useState(null);

  useEffect(() => {
    let active = true;
    async function load() {
      if (!campaignId) return;
      try {
        setLoading(true);
        const res = await fetch(`/api/campaigns/${encodeURIComponent(campaignId)}`, {
          cache: "no-store",
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || "Campaign not available.");
        if (active) {
          setCampaign(json.data);
          setError(null);
        }
      } catch (err) {
        if (active) setError(err.message);
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [campaignId]);

  async function handleDonate(e) {
    e.preventDefault();
    setDonateError(null);
    const num = Number(amount);
    if (!Number.isFinite(num) || num < 50) {
      setDonateError("Minimum donation amount is ₹50 (or $50 USD).");
      return;
    }
    try {
      setDonating(true);
      const res = await fetch("/api/stripe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "payment",
          amount: num,
          charityId: campaign.charity_id,
          campaignId: campaign.id,
          description: campaign.title,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Unable to initiate donation checkout.");
      if (json.url) {
        window.location.href = json.url;
      }
    } catch (err) {
      setDonateError(err.message);
      setDonating(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-6">
        <LoadingState message="Loading fundraising campaign..." />
      </div>
    );
  }

  if (error || !campaign) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-6">
        <Card className="max-w-md w-full p-6 space-y-4">
          <div className="flex items-center gap-2 text-red-400">
            <AlertTriangle className="w-5 h-5" />
            <h1 className="font-bold">Campaign Not Found</h1>
          </div>
          <p className="text-sm text-muted-foreground">{error || "Campaign unavailable."}</p>
          <Link href="/dashboard/charity">
            <Button variant="outline" size="sm">
              <ArrowLeft className="w-4 h-4 mr-1.5" /> Back to Causes
            </Button>
          </Link>
        </Card>
      </div>
    );
  }

  const p = campaign.progress || {};
  const isExpired =
    campaign.publication_status !== "published" ||
    (campaign.deadline_at && new Date() > new Date(campaign.deadline_at));

  return (
    <div className="min-h-screen bg-background py-10 px-4 sm:px-8">
      <div className="max-w-4xl mx-auto space-y-6">
        <Link
          href="/dashboard/charity"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Partner Causes &amp; Campaigns
        </Link>

        <Card className="p-6 sm:p-8 space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="text-emerald-400 border-emerald-500/30">
              {campaign.category}
            </Badge>
            <Badge variant="outline" className="uppercase text-[10px]">
              {campaign.publication_status}
            </Badge>
            {campaign.charities && (
              <Badge variant="outline" className="text-xs flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                Verified Partner: {campaign.charities.name}
              </Badge>
            )}
          </div>

          <div className="space-y-2">
            <h1 className="text-2xl sm:text-3xl font-extrabold">{campaign.title}</h1>
            <p className="text-sm text-muted-foreground leading-relaxed">{campaign.description}</p>
          </div>

          {/* Derived Financial Progress */}
          <div className="p-5 rounded-xl bg-muted/30 border space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <span className="text-2xl font-extrabold font-mono text-emerald-400">
                  {p.currency || campaign.currency} {Number(p.net_raised || 0).toLocaleString("en-IN")}
                </span>
                <span className="text-xs text-muted-foreground ml-2">
                  net raised of {p.currency || campaign.currency} {Number(campaign.funding_goal).toLocaleString("en-IN")} goal
                </span>
              </div>
              <span className="text-sm font-mono font-bold">{p.progress_percentage || 0}%</span>
            </div>

            <div className="h-2.5 w-full rounded-full bg-muted overflow-hidden">
              <div
                className="h-full bg-emerald-500 transition-all"
                style={{ width: `${Math.min(100, Number(p.progress_percentage || 0))}%` }}
              />
            </div>

            <div className="flex flex-wrap items-center gap-6 text-xs text-muted-foreground pt-1">
              <span className="flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-emerald-400" />
                {p.verified_donor_count || 0} verified supporter(s)
              </span>
              <span className="flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-emerald-400" />
                Deadline: {new Date(campaign.deadline_at).toLocaleDateString("en-IN", { dateStyle: "medium" })}
              </span>
              <span className="flex items-center gap-1.5">
                <Target className="w-3.5 h-3.5 text-emerald-400" />
                Outcome: {campaign.outcome_status}
              </span>
            </div>
            {p.contains_only_sandbox_funds && (
              <p className="text-[11px] text-amber-400">
                Staging Demonstration Note: Progress reflects verified Stripe Sandbox test donations only.
              </p>
            )}
          </div>

          {/* Campaign Donation Box */}
          <div className="border-t pt-5">
            {isExpired ? (
              <div className="p-3 rounded-lg bg-muted text-xs text-muted-foreground">
                This campaign is no longer accepting new donations ({campaign.publication_status}, deadline {new Date(campaign.deadline_at).toLocaleDateString()}).
              </div>
            ) : !user ? (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-lg bg-muted/40 border">
                <p className="text-xs text-muted-foreground">
                  Sign in as a Fundora donor to make a verified campaign donation via Stripe Checkout.
                </p>
                <Link href="/register-subscriber/login">
                  <Button size="sm">Sign In to Donate</Button>
                </Link>
              </div>
            ) : (
              <form onSubmit={handleDonate} className="space-y-3 max-w-md">
                {donateError && (
                  <div className="p-2.5 rounded bg-red-500/10 border border-red-500/20 text-xs text-red-400">
                    {donateError}
                  </div>
                )}
                <div className="flex gap-2 items-end">
                  <div className="flex-1">
                    <Input
                      label={`Donation Amount (${campaign.currency})`}
                      type="number"
                      min="50"
                      step="1"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      required
                    />
                  </div>
                  <Button type="submit" disabled={donating} className="bg-emerald-600 hover:bg-emerald-500 text-white">
                    <Heart className="w-4 h-4 mr-1.5" />
                    {donating ? "Redirecting..." : "Donate to Campaign"}
                  </Button>
                </div>
              </form>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
