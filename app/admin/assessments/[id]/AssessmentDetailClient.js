"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ArrowLeft,
  Activity,
  ShieldCheck,
  AlertTriangle,
  ShieldAlert,
  Clock,
  Calendar,
  Layers,
  Cpu,
  RefreshCw,
  Sparkles,
  Info,
  TrendingUp,
  TrendingDown,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Copy,
  Check,
  HelpCircle,
  Target,
  FileText,
} from "lucide-react";

const RISK_CONFIG = {
  "LOW RISK": {
    badge: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/20",
    banner: "from-emerald-950/40 via-[#0A1C16] to-[#0A1C16] border-emerald-500/30",
    dot: "bg-emerald-400",
    text: "text-emerald-400",
    progressBar: "bg-emerald-500",
    icon: ShieldCheck,
    label: "Low Risk",
    summary: "Estimated lower underfunding risk based on initial 48h GoFundMe reference momentum.",
  },
  "MEDIUM RISK": {
    badge: "bg-amber-500/15 text-amber-400 border-amber-500/30 hover:bg-amber-500/20",
    banner: "from-amber-950/40 via-[#0A1C16] to-[#0A1C16] border-amber-500/30",
    dot: "bg-amber-400",
    text: "text-amber-400",
    progressBar: "bg-amber-500",
    icon: AlertTriangle,
    label: "Medium Risk",
    summary: "Moderate estimated underfunding risk relative to GoFundMe category benchmarks.",
  },
  "HIGH RISK": {
    badge: "bg-rose-500/15 text-rose-400 border-rose-500/30 hover:bg-rose-500/20",
    banner: "from-rose-950/40 via-[#0A1C16] to-[#0A1C16] border-rose-500/30",
    dot: "bg-rose-400",
    text: "text-rose-400",
    progressBar: "bg-rose-500",
    icon: ShieldAlert,
    label: "High Risk",
    summary: "Telemetry indicates low early momentum relative to GoFundMe campaign target horizon.",
  },
};

const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.08 },
  },
};

const itemVariants = {
  hidden: { opacity: 0, y: 12 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { type: "spring", stiffness: 85, damping: 15 },
  },
};

function formatTimestamp(isoString) {
  if (!isoString) return "—";
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "short",
    });
  } catch {
    return "—";
  }
}

function formatRelativeTime(isoString) {
  if (!isoString) return "";
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return "";
    const diffMs = Date.now() - d.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMins < 1) return "just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 30) return `${diffDays}d ago`;
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

export default function AssessmentDetailClient({ initialAssessment = null, assessmentId }) {
  const [assessment, setAssessment] = useState(initialAssessment);
  const [loading, setLoading] = useState(!initialAssessment);
  const [error, setError] = useState(null);
  const [notFound, setNotFound] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  const fetchAssessmentDetail = useCallback(async () => {
    if (!assessmentId) return;

    try {
      setLoading(true);
      setError(null);
      setNotFound(false);

      const res = await fetch(`/api/admin/assessments/${encodeURIComponent(assessmentId)}`, {
        headers: {
          "Cache-Control": "no-cache",
        },
      });

      if (res.status === 404) {
        setNotFound(true);
        setAssessment(null);
        return;
      }

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData?.error || `Failed to load assessment (HTTP ${res.status})`);
      }

      const payload = await res.json();
      if (payload?.success && payload?.data) {
        setAssessment(payload.data);
      } else {
        throw new Error("Invalid response format received from assessment service.");
      }
    } catch (err) {
      console.error("[Assessment Detail Fetch Error]:", err);
      setError(err.message || "An unexpected error occurred while loading this assessment.");
    } finally {
      setLoading(false);
    }
  }, [assessmentId]);

  useEffect(() => {
    if (!initialAssessment) {
      fetchAssessmentDetail();
    }
  }, [fetchAssessmentDetail, initialAssessment]);

  const handleCopyId = (idToCopy) => {
    if (!idToCopy) return;
    navigator.clipboard.writeText(idToCopy);
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 2000);
  };

  // ─── Loading Skeleton State ────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
        <div className="flex items-center justify-between">
          <div className="h-9 w-40 bg-[#162520] rounded-md animate-pulse" />
          <div className="h-9 w-28 bg-[#162520] rounded-md animate-pulse" />
        </div>
        <Card className="bg-[#0A1C16] border-[#162520] p-6 space-y-4 animate-pulse">
          <div className="h-4 w-32 bg-[#162520] rounded" />
          <div className="h-8 w-2/3 bg-[#162520] rounded" />
        </Card>
      </div>
    );
  }

  // ─── 404 Not Found State ────────────────────────────────────────────────────
  if (notFound) {
    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-2xl mx-auto my-12 text-center">
        <Card className="bg-[#0A1C16] border-[#162520] p-8 sm:p-10 space-y-5">
          <div className="w-14 h-14 rounded-full bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mx-auto text-amber-400">
            <AlertTriangle className="w-7 h-7" />
          </div>
          <div className="space-y-2">
            <h2 className="text-xl font-bold text-white font-heading">Assessment Not Found</h2>
            <p className="text-xs text-[#8A9690] leading-relaxed max-w-md mx-auto">
              The requested campaign viability assessment ID <code className="text-emerald-400 bg-[#162520] px-1.5 py-0.5 rounded text-[11px] font-mono">{assessmentId}</code> does not exist or has been archived.
            </p>
          </div>
          <div className="pt-2">
            <Button asChild className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs h-9 px-4">
              <Link href="/admin/dashboard" className="flex items-center gap-2">
                <ArrowLeft className="w-4 h-4" />
                Return to Admin Dashboard
              </Link>
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  // ─── Error State ────────────────────────────────────────────────────────────
  if (error || !assessment) {
    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-2xl mx-auto my-12 text-center">
        <Card className="bg-[#0A1C16] border-[#162520] p-8 sm:p-10 space-y-5">
          <div className="w-14 h-14 rounded-full bg-rose-500/10 border border-rose-500/20 flex items-center justify-center mx-auto text-rose-400">
            <ShieldAlert className="w-7 h-7" />
          </div>
          <div className="space-y-2">
            <h2 className="text-xl font-bold text-white font-heading">Unable to Load Assessment</h2>
            <p className="text-xs text-rose-400/90 leading-relaxed max-w-md mx-auto">
              {error || "An unexpected error occurred while retrieving this assessment record."}
            </p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-2">
            <Button
              variant="outline"
              size="sm"
              onClick={fetchAssessmentDetail}
              className="bg-[#0D2B20] border-[#162520] text-emerald-400 hover:bg-emerald-500/10 text-xs h-9 px-4 flex items-center gap-2"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </Button>
            <Button asChild size="sm" className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs h-9 px-4">
              <Link href="/admin/dashboard" className="flex items-center gap-2">
                <ArrowLeft className="w-4 h-4" />
                Back to Dashboard
              </Link>
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  // ─── Normal View Rendering ──────────────────────────────────────────────────
  const riskMeta = RISK_CONFIG[assessment.risk_level] || RISK_CONFIG["MEDIUM RISK"];
  const RiskIcon = riskMeta.icon;

  const campaign = assessment.campaign;
  const campaignName = campaign?.name || `Campaign #${assessment.campaign_id?.slice(0, 8) || "N/A"}`;
  const campaignCategory = campaign?.category || "General";
  const campaignCreatedAt = campaign?.created_at;

  const viabilityScore = Number(assessment.viability_score);
  const riskProbability = Number(assessment.risk_probability);
  const baseRateRisk = Number(assessment.base_rate_risk ?? 0.4996);

  const supportingFactors = Array.isArray(assessment.top_supporting_factors) ? assessment.top_supporting_factors : [];
  const riskFactors = Array.isArray(assessment.top_risk_factors) ? assessment.top_risk_factors : [];

  const liveProgress = assessment.finite_campaign?.progress || assessment.charity_progress || null;
  const currentNetRaised = Number(
    liveProgress?.net_raised ?? assessment.feature_snapshot?.current_total_raised_native ?? 0
  );
  const currentCurrency = String(
    liveProgress?.currency ||
      assessment.finite_campaign?.currency ||
      assessment.feature_snapshot?.current_funding_currency ||
      "INR"
  ).toUpperCase();
  const first48hRaisedNative = Number(
    liveProgress?.first_48h_net_raised ?? assessment.feature_snapshot?.first_48h_raised_native ?? 0
  );
  const currentPaymentCount = Number(
    liveProgress?.verified_payment_count ??
      assessment.feature_snapshot?.current_payment_count ??
      assessment.attribution_audit?.current_payment_count ??
      0
  );
  const post48hNetRaised = Math.max(0, Math.round((currentNetRaised - first48hRaisedNative) * 100) / 100);
  const finiteGoalAmount = Number(assessment.finite_campaign?.funding_goal ?? 0);
  const isGoalReached = Boolean(
    assessment.finite_campaign &&
      (assessment.finite_campaign.outcome_status === "funded" ||
        (finiteGoalAmount > 0 && currentNetRaised >= finiteGoalAmount))
  );
  const hasPost48hFundingMismatch =
    assessment.risk_level !== "LOW RISK" &&
    (isGoalReached || (currentNetRaised > 0 && first48hRaisedNative === 0));

  return (
    <motion.div
      variants={containerVariants}
      initial="hidden"
      animate="visible"
      className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto"
    >
      {/* ── Top Navigation Bar ── */}
      <motion.div variants={itemVariants} className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Button
            asChild
            variant="outline"
            size="sm"
            className="bg-[#0A1C16] border-[#162520] text-[#8A9690] hover:text-white hover:bg-[#162520] text-xs h-8 px-3"
          >
            <Link href="/admin/dashboard" className="flex items-center gap-1.5">
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Dashboard</span>
            </Link>
          </Button>

          <div className="hidden sm:flex items-center gap-1 text-[11px] text-[#8A9690]">
            <Link href="/admin/dashboard" className="hover:text-emerald-400 transition-colors">
              Admin
            </Link>
            <span>/</span>
            <Link href="/admin/dashboard" className="hover:text-emerald-400 transition-colors">
              Viability
            </Link>
            <span>/</span>
            <span className="text-white truncate max-w-[140px]">{assessment.id.slice(0, 8)}...</span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={fetchAssessmentDetail}
            className="bg-[#0A1C16] border-[#162520] text-[#8A9690] hover:text-white hover:bg-[#162520] text-xs h-8 px-3 flex items-center gap-1.5"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Refresh</span>
          </Button>

          {campaign && (
            <Button
              asChild
              variant="outline"
              size="sm"
              className="bg-[#0D2B20] border-emerald-500/20 text-emerald-400 hover:bg-emerald-500/10 text-xs h-8 px-3"
            >
              <Link href="/admin/charities" className="flex items-center gap-1.5">
                <span>View in Charities</span>
                <ExternalLink className="w-3 h-3" />
              </Link>
            </Button>
          )}
        </div>
      </motion.div>

      {/* ── Research Benchmark Warning Banner ── */}
      <motion.div variants={itemVariants}>
        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-3 text-amber-300">
          <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs leading-relaxed">
            <p className="font-bold text-amber-200">
              {assessment.metric_label || "External Crowdfunding Viability Benchmark (GoFundMe Reference)"}
            </p>
            <p className="text-amber-300/90 text-[11px]">
              Notice: This metric is an experimental research benchmark generated by an early-viability machine learning model ({assessment.model_name || "XGBoost Champion"}) trained on GoFundMe (MDCC) crowdfunding campaigns. It is NOT validated for Fundora&apos;s recurring-subscription or allocation model and is strictly restricted to administrative research analysis.
            </p>
          </div>
        </div>
      </motion.div>

      {/* ── Campaign Context & Overview Banner ── */}
      <motion.div variants={itemVariants}>
        <Card className="bg-gradient-to-r from-[#0A1C16] via-[#0A1C16] to-[#0D2B20]/40 border-[#162520] overflow-hidden relative">
          <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/5 rounded-full blur-3xl pointer-events-none" />

          <CardContent className="p-5 sm:p-6 relative z-10">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="bg-emerald-500/10 border-emerald-500/25 text-emerald-400 text-[10px] uppercase font-bold tracking-wider px-2 py-0.5">
                    {campaignCategory}
                  </Badge>
                  <span className="text-[11px] text-[#8A9690] flex items-center gap-1 font-mono">
                    ID: {assessment.campaign_id}
                    <button
                      type="button"
                      onClick={() => handleCopyId(assessment.campaign_id)}
                      className="text-[#8A9690] hover:text-white transition-colors"
                      title="Copy Campaign ID"
                    >
                      {copiedId ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    </button>
                  </span>
                </div>

                <h1 className="text-xl sm:text-2xl font-bold text-white font-heading tracking-tight">
                  {campaignName}
                </h1>

                {campaign?.description && (
                  <p className="text-xs text-[#8A9690] line-clamp-2 max-w-3xl leading-relaxed">
                    {campaign.description}
                  </p>
                )}
              </div>

              {/* Assessment Type Badge */}
              <div className="shrink-0 flex flex-col sm:items-end gap-1.5">
                <div className="flex items-center gap-1.5 text-xs text-white/90 bg-[#162520]/80 border border-[#1E3A2E] rounded-md px-3 py-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="font-medium capitalize">{assessment.assessment_type?.replace(/_/g, " ") || "Initial 48h Assessment"}</span>
                </div>
                <p className="text-[10px] text-[#8A9690] flex items-center gap-1">
                  <Calendar className="w-3 h-3 text-[#8A9690]/70" />
                  {campaignCreatedAt ? `Launched ${formatRelativeTime(campaignCreatedAt)}` : "Campaign Telemetry Evaluated"}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </motion.div>

      {/* ── Primary Assessment Result (Key Metrics Grid) ── */}
      <motion.div variants={itemVariants} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Viability Score Card */}
        <Card className="bg-[#0A1C16] border-[#162520] hover:border-emerald-500/20 transition-all relative overflow-hidden">
          <CardContent className="p-5 space-y-3">
            <div className="flex items-center justify-between text-[11px] text-[#8A9690]">
              <span className="uppercase tracking-wider font-semibold text-[10px]">Benchmark Score</span>
              <Activity className="w-4 h-4 text-emerald-400" />
            </div>

            <div className="space-y-1">
              <div className="flex items-baseline gap-1.5">
                <span className="text-3xl font-extrabold text-white font-heading tracking-tight">
                  {Number.isFinite(viabilityScore) ? viabilityScore : "—"}
                </span>
                <span className="text-xs text-[#8A9690] font-medium">/ 100</span>
              </div>

              <div className="w-full h-1.5 bg-[#162520] rounded-full overflow-hidden">
                <div
                  className={`h-full ${riskMeta.progressBar}`}
                  style={{ width: `${Math.min(100, Math.max(0, viabilityScore))}%` }}
                />
              </div>
            </div>

            <p className="text-[11px] text-[#8A9690] leading-relaxed">
              Relative funding viability percentile based on initial 48h GoFundMe reference signals.
            </p>
          </CardContent>
        </Card>

        {/* Risk Probability Card */}
        <Card className="bg-[#0A1C16] border-[#162520] hover:border-emerald-500/20 transition-all">
          <CardContent className="p-5 space-y-3">
            <div className="flex items-center justify-between text-[11px] text-[#8A9690]">
              <span className="uppercase tracking-wider font-semibold text-[10px]">Underfunding Risk</span>
              <AlertTriangle className="w-4 h-4 text-amber-400" />
            </div>

            <div className="space-y-1">
              <span className="text-3xl font-extrabold text-white font-heading tracking-tight">
                {Number.isFinite(riskProbability) ? `${(riskProbability * 100).toFixed(1)}%` : "—"}
              </span>

              <div className="w-full h-1.5 bg-[#162520] rounded-full overflow-hidden">
                <div
                  className="h-full bg-amber-500 rounded-full"
                  style={{ width: `${Math.min(100, Math.max(0, riskProbability * 100))}%` }}
                />
              </div>
            </div>

            <p className="text-[11px] text-[#8A9690] leading-relaxed">
              Model-calibrated posterior underfunding risk using Platt sigmoid scaling.
            </p>
          </CardContent>
        </Card>

        {/* Risk Level Badge Card */}
        <Card className="bg-[#0A1C16] border-[#162520] hover:border-emerald-500/20 transition-all">
          <CardContent className="p-5 space-y-3">
            <div className="flex items-center justify-between text-[11px] text-[#8A9690]">
              <span className="uppercase tracking-wider font-semibold text-[10px]">Risk Categorization</span>
              <RiskIcon className="w-4 h-4 text-emerald-400" />
            </div>

            <div>
              <Badge variant="outline" className={`text-xs py-1 px-2.5 font-bold uppercase tracking-wider border ${riskMeta.badge}`}>
                {assessment.risk_level}
              </Badge>
            </div>

            <p className="text-[11px] text-[#8A9690] leading-relaxed">
              {riskMeta.summary}
            </p>
          </CardContent>
        </Card>

        {/* Prediction Horizon Card */}
        <Card className="bg-[#0A1C16] border-[#162520] hover:border-emerald-500/20 transition-all">
          <CardContent className="p-5 space-y-3">
            <div className="flex items-center justify-between text-[11px] text-[#8A9690]">
              <span className="uppercase tracking-wider font-semibold text-[10px]">Prediction Horizon</span>
              <Clock className="w-4 h-4 text-emerald-400" />
            </div>

            <div className="flex items-baseline gap-1">
              <span className="text-3xl font-extrabold text-white font-heading tracking-tight">
                {assessment.prediction_horizon_hours || 48}
              </span>
              <span className="text-xs text-[#8A9690] font-medium">Hours Post-Launch</span>
            </div>

            <p className="text-[11px] text-[#8A9690] leading-relaxed">
              Early feature collection window used by the {assessment.model_type || "XGBClassifier"} classifier.
            </p>
          </CardContent>
        </Card>
      </motion.div>

      {/* ── Live Funding Reality vs 48h Historical Risk Notice ── */}
      {hasPost48hFundingMismatch && (
        <motion.div variants={itemVariants}>
          <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-3 text-emerald-200">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs leading-relaxed">
              <p className="font-bold text-emerald-300">
                {isGoalReached
                  ? `Actual Campaign Status: Goal Reached / Funded (${currentCurrency} ${currentNetRaised.toLocaleString("en-IN")} of ${currentCurrency} ${finiteGoalAmount.toLocaleString("en-IN")})`
                  : `Verified Post-48h Contributions Recorded (${currentCurrency} ${currentNetRaised.toLocaleString("en-IN")} Total Raised)`}
              </p>
              <p className="text-emerald-200/85 text-[11px]">
                The <strong>{assessment.risk_level}</strong> benchmark score above evaluates only the{" "}
                <strong>first 48 hours after launch</strong> ({assessment.feature_snapshot?.funding_goal_currency || "USD"}{" "}
                {Number(assessment.feature_snapshot?.first_48h_raised_native ?? 0).toLocaleString("en-IN")} raised within 48h) to
                prevent post-window target leakage. {currentCurrency} {post48hNetRaised.toLocaleString("en-IN")} in verified
                contributions arrived after the 48-hour cutoff and are tracked below in Current Net Raised.
              </p>
            </div>
          </div>
        </motion.div>
      )}

      {/* ── Financial Attribution Audit Card (When Available) ── */}
      {assessment.attribution_audit && (
        <motion.div variants={itemVariants}>
          <Card className="bg-[#0A1C16] border-[#162520]">
            <CardHeader className="pb-3 border-b border-[#162520]">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <CardTitle className="text-sm font-bold text-white">Financial Attribution Audit</CardTitle>
                </div>
                <Badge variant="outline" className="bg-emerald-500/10 text-emerald-400 border-emerald-500/20 text-[10px] font-mono uppercase">
                  {assessment.attribution_audit.status || assessment.attribution_audit.audit_status || "verified"}
                </Badge>
              </div>
              <CardDescription className="text-[11px] text-[#8A9690]">
                {assessment.attribution_audit.reason || "Verified revenue and 48-hour window attribution derivation audit"}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                  <span className="text-[10px] text-[#8A9690] uppercase font-semibold">48h Window Revenue (Model Input)</span>
                  <p className="text-base font-bold text-white font-mono">
                    {assessment.attribution_audit.currency || "USD"}{" "}
                    {Number(
                      assessment.attribution_audit.total_verified_allocated_amount ??
                        assessment.attribution_audit.attributed_early_donations ??
                        0
                    ).toFixed(2)}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                  <span className="text-[10px] text-[#8A9690] uppercase font-semibold">Current Verified Raised</span>
                  <p className="text-base font-bold text-emerald-300 font-mono">
                    {currentCurrency} {currentNetRaised.toLocaleString("en-IN")}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                  <span className="text-[10px] text-[#8A9690] uppercase font-semibold">Verified Payments (48h / Total)</span>
                  <p className="text-base font-bold text-white font-mono">
                    {assessment.attribution_audit.deduped_succeeded_payments_count ??
                      assessment.attribution_audit.verified_payments_count ??
                      0}{" "}
                    / {currentPaymentCount}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                  <span className="text-[10px] text-[#8A9690] uppercase font-semibold">Active Charity Selections (48h)</span>
                  <p className="text-base font-bold text-white font-mono">
                    {assessment.attribution_audit.selections_48h_count ??
                      assessment.attribution_audit.charity_selections_count ??
                      0}
                  </p>
                </div>
              </div>
              <p className="text-[10.5px] text-[#8A9690] italic">
                Derives audit metadata strictly from verified payment and allocation records. Subscriber preferences are not described as completed donations or cash transfers.
              </p>
            </CardContent>
          </Card>
        </motion.div>
      )}

      {/* ── Finite-Goal Campaign Snapshot & Outcome Context (Objective 6) ── */}
      {(assessment.finite_campaign || assessment.charity_progress || assessment.feature_snapshot?.funding_goal_native) && (
        <motion.div variants={itemVariants}>
          <Card className="bg-[#0A1C16] border-[#162520]">
            <CardHeader className="pb-3 border-b border-[#162520]">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  <CardTitle className="text-sm font-bold text-white">
                    {assessment.finite_campaign
                      ? "Finite-Goal Campaign Snapshot vs. Current Progress"
                      : "Charity Benchmark 48h Snapshot vs. Current Verified Funding"}
                  </CardTitle>
                </div>
                {assessment.finite_campaign?.outcome_status ? (
                  <Badge variant="outline" className="bg-emerald-500/10 text-emerald-300 border-emerald-500/20 text-[10px] font-mono uppercase">
                    Outcome: {isGoalReached && assessment.finite_campaign.outcome_status === "ongoing" ? "funded (goal reached)" : assessment.finite_campaign.outcome_status}
                  </Badge>
                ) : currentNetRaised > 0 ? (
                  <Badge variant="outline" className="bg-emerald-500/10 text-emerald-300 border-emerald-500/20 text-[10px] font-mono uppercase">
                    Live Verified Funding: {currentCurrency} {currentNetRaised.toLocaleString("en-IN")}
                  </Badge>
                ) : null}
              </div>
              <CardDescription className="text-[11px] text-[#8A9690]">
                48-hour snapshot telemetry is isolated from current post-cutoff fundraising totals to prevent temporal leakage.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                  <span className="text-[10px] text-[#8A9690] uppercase font-semibold">
                    {assessment.finite_campaign ? "Funding Target" : "Benchmark Target"}
                  </span>
                  <p className="text-sm font-bold text-white font-mono">
                    {assessment.feature_snapshot?.funding_goal_currency || assessment.finite_campaign?.currency || "INR"}{" "}
                    {Number(
                      assessment.feature_snapshot?.funding_goal_native ??
                        assessment.finite_campaign?.funding_goal ??
                        0
                    ).toLocaleString("en-IN")}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                  <span className="text-[10px] text-[#8A9690] uppercase font-semibold">48h Snapshot Raised</span>
                  <p className="text-sm font-bold text-emerald-300 font-mono">
                    {assessment.feature_snapshot?.funding_goal_currency || assessment.finite_campaign?.currency || "INR"}{" "}
                    {Number(assessment.feature_snapshot?.first_48h_raised_native ?? 0).toLocaleString("en-IN")}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                  <span className="text-[10px] text-[#8A9690] uppercase font-semibold">Current Net Raised</span>
                  <p className="text-sm font-bold text-emerald-300 font-mono">
                    {currentCurrency} {currentNetRaised.toLocaleString("en-IN")}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                  <span className="text-[10px] text-[#8A9690] uppercase font-semibold">Observation Cutoff</span>
                  <p className="text-xs font-medium text-white">
                    {assessment.observation_cutoff_at
                      ? new Date(assessment.observation_cutoff_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })
                      : "48h post-launch"}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                  <span className="text-[10px] text-[#8A9690] uppercase font-semibold">Campaign Deadline</span>
                  <p className="text-xs font-medium text-white">
                    {assessment.finite_campaign?.deadline_at
                      ? new Date(assessment.finite_campaign.deadline_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })
                      : "—"}
                  </p>
                </div>
              </div>
              {assessment.feature_snapshot?.fx_audit?.conversion_applied && (
                <p className="text-[11px] text-[#8A9690]">
                  FX Normalization: {assessment.feature_snapshot.fx_audit.original_currency} inputs converted symmetrically to USD at rate{" "}
                  <code className="text-emerald-300 font-mono">{assessment.feature_snapshot.fx_audit.exchange_rate}</code>{" "}
                  ({assessment.feature_snapshot.fx_audit.fx_rate_source}). Original INR accounting remains unchanged.
                </p>
              )}
            </CardContent>
          </Card>
        </motion.div>
      )}

      {/* ── Data Quality & Domain Warnings (When Present) ── */}
      {Array.isArray(assessment.data_quality_warnings) && assessment.data_quality_warnings.length > 0 && (
        <motion.div variants={itemVariants}>
          <Card className="bg-amber-500/[0.04] border-amber-500/20">
            <CardHeader className="pb-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                <CardTitle className="text-xs font-bold text-amber-300 uppercase tracking-wider">
                  Data Quality &amp; Domain Compatibility Warnings
                </CardTitle>
              </div>
            </CardHeader>
            <CardContent className="pt-0 pb-4 px-5">
              <ul className="space-y-1.5 text-xs text-amber-100/80 list-disc pl-4">
                {assessment.data_quality_warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </motion.div>
      )}

      {/* ── Factor Explanations (SHAP Feature Importance) ── */}
      <motion.div variants={itemVariants} className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Supporting Factors */}
        <Card className="bg-[#0A1C16] border-[#162520]">
          <CardHeader className="pb-3 border-b border-[#162520]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                <CardTitle className="text-sm font-bold text-white">Supporting Momentum Factors</CardTitle>
              </div>
              <Badge variant="outline" className="bg-emerald-500/10 text-emerald-400 border-emerald-500/20 text-[10px] font-mono">
                {supportingFactors.length} Factors
              </Badge>
            </div>
            <CardDescription className="text-[11px] text-[#8A9690]">
              Telemetry indicators positively associated with campaign viability
            </CardDescription>
          </CardHeader>

          <CardContent className="p-5">
            {supportingFactors.length === 0 ? (
              <p className="text-xs text-[#8A9690] italic">No supporting factors were identified for this campaign cohort.</p>
            ) : (
              <div className="space-y-2.5">
                {supportingFactors.map((factor, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] flex items-start gap-3"
                  >
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <p className="text-xs text-white/90 leading-relaxed font-medium">
                      {typeof factor === "string" ? factor : factor?.feature || JSON.stringify(factor)}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Risk Factors */}
        <Card className="bg-[#0A1C16] border-[#162520]">
          <CardHeader className="pb-3 border-b border-[#162520]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-amber-400" />
                <CardTitle className="text-sm font-bold text-white">Underfunding Risk Factors</CardTitle>
              </div>
              <Badge variant="outline" className="bg-amber-500/10 text-amber-400 border-amber-500/20 text-[10px] font-mono">
                {riskFactors.length} Factors
              </Badge>
            </div>
            <CardDescription className="text-[11px] text-[#8A9690]">
              Signals correlated with underfunding risk in the historical training cohort
            </CardDescription>
          </CardHeader>

          <CardContent className="p-5">
            {riskFactors.length === 0 ? (
              <p className="text-xs text-[#8A9690] italic">No significant underfunding risk factors were flagged for this campaign.</p>
            ) : (
              <div className="space-y-2.5">
                {riskFactors.map((factor, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] flex items-start gap-3"
                  >
                    <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <p className="text-xs text-white/90 leading-relaxed font-medium">
                      {typeof factor === "string" ? factor : factor?.feature || JSON.stringify(factor)}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </motion.div>

      {/* ── Technical Model Metadata Card ── */}
      <motion.div variants={itemVariants}>
        <Card className="bg-[#0A1C16] border-[#162520]">
          <CardHeader className="pb-3 border-b border-[#162520]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-emerald-400" />
                <CardTitle className="text-sm font-bold text-white">Model Specification & Provenance</CardTitle>
              </div>
              <div className="flex items-center gap-2">
                {assessment.is_historical_model && (
                  <Badge variant="outline" className="bg-amber-500/10 text-amber-400 border-amber-500/20 text-[10px]">
                    Historical RF Model Record
                  </Badge>
                )}
                <Badge variant="outline" className="bg-emerald-500/10 text-emerald-400 border-emerald-500/20 text-[10px] font-mono">
                  {assessment.model_type || "XGBClassifier"}
                </Badge>
              </div>
            </div>
            <CardDescription className="text-[11px] text-[#8A9690]">
              Auditable machine learning system metadata, bundle provenance, and SHAP output space
            </CardDescription>
          </CardHeader>

          <CardContent className="p-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                <span className="text-[10px] text-[#8A9690] uppercase font-semibold">Model Name & Version</span>
                <p className="text-xs font-medium text-white truncate" title={`${assessment.model_name} (${assessment.model_version || "N/A"})`}>
                  {assessment.model_name || "XGBoost Champion"}{" "}
                  <span className="text-[#8A9690] font-mono text-[10px]">
                    ({assessment.model_version || "xgboost_mdcc_48h_v1"})
                  </span>
                </p>
              </div>

              <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                <span className="text-[10px] text-[#8A9690] uppercase font-semibold">Architecture</span>
                <p className="text-xs font-medium text-white truncate" title={assessment.model_type}>
                  {assessment.model_type || "XGBClassifier"}
                </p>
              </div>

              <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                <span className="text-[10px] text-[#8A9690] uppercase font-semibold">Engineered Features</span>
                <p className="text-xs font-medium text-white truncate">
                  {assessment.n_features || 56} Telemetry Features{" "}
                  <span className="text-[#8A9690] font-mono text-[10px]">
                    ({assessment.feature_schema_version || "mdcc_48h_56_v1"})
                  </span>
                </p>
              </div>

              <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                <span className="text-[10px] text-[#8A9690] uppercase font-semibold">Probability Calibration</span>
                <p className="text-xs font-medium text-white truncate" title={assessment.calibration}>
                  {assessment.calibration || "Platt Scaling on Raw Margin (Val-fitted)"}
                </p>
              </div>

              <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                <span className="text-[10px] text-[#8A9690] uppercase font-semibold">SHAP Explanation Space</span>
                <p className="text-xs font-medium text-emerald-400 font-mono truncate" title={assessment.explanation_output_type}>
                  {assessment.explanation_output_type || "raw_margin_log_odds"}
                </p>
              </div>

              <div className="p-3 rounded-lg bg-[#060C0A]/60 border border-[#162520] space-y-1">
                <span className="text-[10px] text-[#8A9690] uppercase font-semibold">Assessment Timestamp</span>
                <p className="text-xs font-medium text-white truncate">
                  {assessment.created_at ? new Date(assessment.created_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—"}
                </p>
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-[#162520] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-[#8A9690]">
              <span className="font-mono truncate">Assessment ID: {assessment.id}</span>
              <button
                type="button"
                onClick={() => handleCopyId(assessment.id)}
                className="hover:text-emerald-400 flex items-center gap-1 transition-colors self-start sm:self-auto"
              >
                {copiedId ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copiedId ? "Copied" : "Copy Assessment ID"}</span>
              </button>
            </div>
          </CardContent>
        </Card>
      </motion.div>
    </motion.div>
  );
}
