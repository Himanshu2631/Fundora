"use client";

import { useState, useEffect, useMemo } from "react";
import { motion } from "framer-motion";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { LoadingState } from "@/components/ui/loading-state";
import { createClient } from "@/lib/supabase";
import {
  Users,
  DollarSign,
  Heart,
  Award,
  Sparkles,
  TrendingUp,
  CheckCircle,
  Clock,
  ShieldCheck,
  FileCheck,
} from "lucide-react";

const containerVariants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { staggerChildren: 0.07 } },
};

const itemVariants = {
  hidden: { opacity: 0, y: 14 },
  visible: { opacity: 1, y: 0, transition: { type: "spring", stiffness: 80, damping: 14 } },
};

import { PLAN_MONTHLY_PRICES as PLAN_PRICES, PLAN_LABELS } from "@/lib/plans";

export default function AdminReportsPage() {
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState(null);
  const [data, setData] = useState({
    subscriptions: [],
    charities: [],
  });

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch("/api/admin/stats", { cache: "no-store" });
        if (res.ok) {
          const payload = await res.json();
          setStats(payload.stats || {});
          setData({
            subscriptions: payload.subscriptions || [],
            charities: payload.charities || [],
          });
        }
      } catch (err) {
        console.error("Error loading reports data:", err);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  const metrics = useMemo(() => {
    const totalUsers = stats?.totalUsers || 0;
    const activeSubs = (data.subscriptions || []).filter(
      (s) => s.status === "active" || s.status === "trialing"
    );

    const monthlyGiving = stats?.mrrInr || 0;
    const charityTotal = stats?.verifiedCollectedInr || 0;
    const totalImpactPoints = stats?.totalImpactPoints || 0;
    const avgScore = totalUsers > 0 ? Math.round(totalImpactPoints / totalUsers) : 0;
    const verifiedCertificates = stats?.succeededPayments || 0;

    const planBreakdown = ["scout", "advocate", "builder"].map((key) => {
      const count = activeSubs.filter(
        (s) => (s.plan_type || s.plan_name || "").toLowerCase() === key
      ).length;
      const revenue = count * PLAN_PRICES[key];
      return { key, label: PLAN_LABELS[key], count, revenue, price: PLAN_PRICES[key] };
    });

    return {
      totalUsers,
      activeSubscribers: stats?.activeSubscribers ?? activeSubs.length,
      monthlyGiving,
      charityTotal,
      pendingSettlementInr: stats?.pendingSettlementInr || 0,
      completedDistributionsInr: stats?.completedDistributionsInr || 0,
      pendingSandboxSettlementInr: stats?.pendingSandboxSettlementInr || 0,
      simulatedSandboxDistributionsInr: stats?.simulatedSandboxDistributionsInr || 0,
      totalImpactPoints,
      avgScore,
      verifiedCertificates,
      planBreakdown,
    };
  }, [stats, data]);

  if (loading) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-6">
        <LoadingState message="Loading reports and analytics..." />
      </div>
    );
  }

  return (
    <div className="p-6 md:p-8 space-y-8 max-w-6xl mx-auto">
      <motion.div
        initial="hidden"
        animate="visible"
        variants={containerVariants}
        className="space-y-8"
      >
        {/* Page Header */}
        <motion.div variants={itemVariants} className="pb-4 border-b border-[#162520]">
          <span className="text-[9px] uppercase tracking-widest font-extrabold text-red-500">
            Reports & Analytics
          </span>
          <h2 className="font-heading text-xl font-extrabold text-white mt-0.5">
            Platform Summary & Impact Report
          </h2>
          <p className="text-xs text-[#8A9690] mt-0.5">
            Supporter demographics, recurring giving volume, charity disbursements, and community impact metrics.
          </p>
        </motion.div>

        {/* Section 1 — Total Users */}
        <motion.div variants={itemVariants}>
          <div className="flex items-center gap-2 mb-4">
            <Users className="w-4 h-4 text-blue-400" />
            <h3 className="font-heading font-bold text-sm text-white uppercase tracking-wider">
              Supporter Base
            </h3>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
            <Card className="p-5 bg-[#0A1C16] border-[#162520]">
              <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690] mb-2">Registered Supporters</p>
              <p className="font-heading text-3xl font-extrabold text-white">{metrics.totalUsers.toLocaleString()}</p>
              <p className="text-[10px] text-blue-400 mt-1 font-semibold">Total platform accounts</p>
            </Card>
            <Card className="p-5 bg-[#0A1C16] border-[#162520]">
              <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690] mb-2">Active Subscribers</p>
              <p className="font-heading text-3xl font-extrabold text-white">{metrics.activeSubscribers.toLocaleString()}</p>
              <p className="text-[10px] text-emerald-400 mt-1 font-semibold">With recurring giving tier</p>
            </Card>
            <Card className="p-5 bg-[#0A1C16] border-[#162520] col-span-2 sm:col-span-1">
              <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690] mb-2">Subscription Conversion</p>
              <p className="font-heading text-3xl font-extrabold text-white">
                {metrics.totalUsers > 0
                  ? `${Math.round((metrics.activeSubscribers / metrics.totalUsers) * 100)}%`
                  : "—"}
              </p>
              <p className="text-[10px] text-purple-400 mt-1 font-semibold">Recurring pledge rate</p>
            </Card>
          </div>
        </motion.div>

        {/* Section 2 — Monthly Giving MRR */}
        <motion.div variants={itemVariants}>
          <div className="flex items-center gap-2 mb-4">
            <DollarSign className="w-4 h-4 text-emerald-400" />
            <h3 className="font-heading font-bold text-sm text-white uppercase tracking-wider">
              Monthly Recurring Giving
            </h3>
          </div>
          <Card className="bg-[#0A1C16] border-[#162520]">
            <CardContent className="p-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6 mb-6">
                <div>
                  <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690] mb-1">
                    Monthly Giving Volume (MRR from Subscriptions)
                  </p>
                  <p className="font-heading text-4xl font-extrabold text-emerald-400">
                    ₹{metrics.monthlyGiving.toLocaleString("en-IN")}
                  </p>
                  <p className="text-[10px] text-[#8A9690] mt-1">Sustained by {metrics.activeSubscribers} active donor{metrics.activeSubscribers !== 1 ? "s" : ""}</p>
                </div>
                <Badge className="bg-emerald-500/10 border-emerald-500/25 text-emerald-400 text-xs py-1.5 px-4 self-start sm:self-auto">
                  <TrendingUp className="w-3.5 h-3.5 mr-1.5" />
                  100% Impact Directed
                </Badge>
              </div>

              {/* Plan breakdown */}
              <div className="space-y-3 border-t border-[#162520] pt-5">
                <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Breakdown by Giving Tier</p>
                {metrics.planBreakdown.map((tier) => {
                  const pct = metrics.activeSubscribers > 0
                    ? Math.round((tier.count / metrics.activeSubscribers) * 100)
                    : 0;
                  const barColors = {
                    scout: "bg-blue-500",
                    advocate: "bg-emerald-500",
                    builder: "bg-amber-500",
                  };
                  return (
                    <div key={tier.key} className="space-y-1.5">
                      <div className="flex justify-between items-center text-xs">
                        <span className="font-bold text-white">{tier.label} (₹{tier.price.toLocaleString("en-IN")}/mo)</span>
                        <span className="text-[#8A9690]">
                          {tier.count} supporter{tier.count !== 1 ? "s" : ""} · <span className="text-white font-bold">₹{tier.revenue.toLocaleString("en-IN")}/mo</span>
                        </span>
                      </div>
                      <div className="h-1.5 bg-[#0D2B20] rounded-full overflow-hidden">
                        <div
                          className={`h-full ${barColors[tier.key]} rounded-full transition-all duration-700`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        </motion.div>

        {/* Section 3 — Charity Contribution Totals */}
        <motion.div variants={itemVariants}>
          <div className="flex items-center gap-2 mb-4">
            <Heart className="w-4 h-4 text-purple-400" />
            <h3 className="font-heading font-bold text-sm text-white uppercase tracking-wider">
              Partner Charity Impact
            </h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Card className="p-5 bg-[#0A1C16] border-[#162520]">
              <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690] mb-2">Verified Funds Collected</p>
              <p className="font-heading text-3xl font-extrabold text-purple-400">
                ₹{metrics.charityTotal.toLocaleString("en-IN")}
              </p>
              <p className="text-[10px] text-[#8A9690] mt-1">
                Settled (Real): ₹{metrics.completedDistributionsInr.toLocaleString("en-IN")} · Pending Real: ₹{metrics.pendingSettlementInr.toLocaleString("en-IN")}
                {(metrics.pendingSandboxSettlementInr > 0 || metrics.simulatedSandboxDistributionsInr > 0)
                  ? ` · Sandbox Pending/Simulated: ₹${metrics.pendingSandboxSettlementInr.toLocaleString("en-IN")} / ₹${metrics.simulatedSandboxDistributionsInr.toLocaleString("en-IN")}`
                  : ""}
              </p>
            </Card>
            <Card className="p-5 bg-[#0A1C16] border-[#162520]">
              <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690] mb-4">Active NGO Campaigns</p>
              {data.charities.length === 0 ? (
                <p className="text-xs text-[#8A9690]">No charities registered yet.</p>
              ) : (
                <div className="space-y-2.5">
                  {data.charities.slice(0, 4).map((c, i) => {
                    const raised = (c.raised || "").replace(/[$,]/g, "");
                    return (
                      <div key={i} className="flex items-center justify-between">
                        <div className="flex items-center gap-2 min-w-0">
                          <ShieldCheck className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                          <span className="text-xs text-white font-semibold truncate">{c.name}</span>
                        </div>
                        <span className="text-xs font-bold text-purple-400 shrink-0 ml-2">
                          {raised ? `$${parseFloat(raised).toLocaleString()}` : "—"}
                        </span>
                      </div>
                    );
                  })}
                  {data.charities.length > 4 && (
                    <p className="text-[10px] text-[#8A9690] pt-1">
                      +{data.charities.length - 4} more active partners
                    </p>
                  )}
                </div>
              )}
            </Card>
          </div>
        </motion.div>

        {/* Section 4 — Recognition & Engagement Analytics */}
        <motion.div variants={itemVariants}>
          <div className="flex items-center gap-2 mb-4">
            <Award className="w-4 h-4 text-amber-400" />
            <h3 className="font-heading font-bold text-sm text-white uppercase tracking-wider">
              Impact & Community Recognition
            </h3>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {[
              { label: "Total Impact Score", value: `${metrics.totalImpactPoints.toLocaleString()} pts`, color: "text-amber-400" },
              { label: "Average Score / User", value: `${metrics.avgScore} pts`, color: "text-blue-400" },
              { label: "Verified Certificates", value: metrics.verifiedCertificates.toLocaleString(), color: "text-emerald-400" },
              { label: "Impact Multipliers Active", value: `${metrics.activeSubscribers} Active`, color: "text-purple-400" },
            ].map((stat, i) => (
              <Card key={i} className="p-4 bg-[#0A1C16] border-[#162520] text-center">
                <p className={`font-heading text-2xl font-extrabold ${stat.color}`}>{stat.value}</p>
                <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690] mt-1">{stat.label}</p>
              </Card>
            ))}
          </div>
        </motion.div>
      </motion.div>
    </div>
  );
}
