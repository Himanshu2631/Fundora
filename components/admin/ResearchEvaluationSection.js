"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Cpu,
  FlaskConical,
  Play,
  ShieldAlert,
  Sparkles,
  AlertTriangle,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const TABS = [
  { id: "calibration", label: "Calibration & Reliability" },
  { id: "shap_global", label: "Global SHAP (Log-Odds)" },
  { id: "shap_local", label: "Individual MDCC Examples" },
  { id: "benchmark", label: "4-Model & Ablation Study" },
];

export default function ResearchEvaluationSection({ research }) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState("calibration");
  const campaignOptions = (research?.active_campaigns || []).map((camp) => ({
    id: camp.id,
    label: `${camp.title} (${camp.currency} ${Number(camp.funding_goal).toLocaleString("en-IN")} Goal)`,
    isFiniteCampaign: true,
  }));
  const charityOptions = (research?.active_charities || []).map((c) => ({
    id: c.id,
    label: `[Legacy Charity Benchmark] ${c.name} (${c.category || "Charity"})`,
    isFiniteCampaign: false,
  }));
  const allTargets = [...campaignOptions, ...charityOptions];

  const [selectedCharityId, setSelectedCharityId] = useState(
    allTargets[0]?.id || ""
  );
  const [assessmentType, setAssessmentType] = useState("reassessment");
  const [running, setRunning] = useState(false);
  const [runMessage, setRunMessage] = useState(null);
  const [runError, setRunError] = useState(null);
  const [selectedWaterfallIdx, setSelectedWaterfallIdx] = useState(0);

  if (!research) return null;

  const predictorStatus = research.predictor_status || {};
  const isFastApiReady = Boolean(predictorStatus.ready);
  const calibrationRows = Array.isArray(research.calibration_comparison)
    ? research.calibration_comparison
    : [];
  const topShap = Array.isArray(research.global_shap_top15)
    ? research.global_shap_top15.slice(0, 10)
    : [];
  const groupImportance = research.feature_group_importance || {};
  const examples = Array.isArray(research.individual_examples)
    ? research.individual_examples
    : [];
  const obj4Models = Array.isArray(research.objective4_models)
    ? research.objective4_models
    : [];

  async function handleRunLiveAssessment() {
    if (!selectedCharityId) return;
    setRunning(true);
    setRunMessage(null);
    setRunError(null);
    try {
      const chosen = allTargets.find((t) => t.id === selectedCharityId);
      const res = await fetch("/api/admin/assessments/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignId: selectedCharityId,
          assessmentType,
          allowLegacyBenchmark: chosen ? !chosen.isFiniteCampaign : true,
          allowUnsupportedSocialFeatures: chosen ? Boolean(chosen.isFiniteCampaign) : false,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setRunError(json.error || json.reason || "Assessment execution failed.");
      } else if (json.skipped) {
        setRunMessage({
          text: json.reason || "Assessment skipped (idempotency guard).",
          assessmentId: null,
        });
      } else {
        setRunMessage({
          text: `Completed live ${json.assessment?.model?.name || "XGBoost"} assessment (Viability Score: ${json.assessment?.viability_score}/100, ${json.assessment?.risk_level}).`,
          assessmentId: json.assessmentId || null,
        });
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("fundora:assessments-updated"));
        }
        router.refresh();
      }
    } catch (err) {
      setRunError(err.message || "Network error contacting assessment endpoint.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Live FastAPI Serving Bundle & Assessment Runner */}
      <Card className="bg-[#0A1C16] border-[#162520]">
        <CardHeader className="pb-3 border-b border-[#162520]">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-emerald-400" />
                <CardTitle className="text-sm font-bold text-white">
                  Active Serving Model &amp; Live Reassessment Runner
                </CardTitle>
              </div>
              <CardDescription className="text-xs text-[#8A9690]">
                {research.research_label} — Versioned serving bundle with immutable Random Forest rollback
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant="outline"
                className={
                  isFastApiReady
                    ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20 text-[11px]"
                    : "bg-amber-500/10 text-amber-400 border-amber-500/20 text-[11px]"
                }
              >
                <Activity className="w-3 h-3 mr-1" />
                FastAPI: {isFastApiReady ? `Ready (${predictorStatus.active_bundle || research.active_bundle})` : "Offline"}
              </Badge>
              <Badge
                variant="outline"
                className="bg-[#060C0A] text-[#C8D2CD] border-[#162520] font-mono text-[10px]"
              >
                Rollback: {research.rollback_bundle}
              </Badge>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
            <div className="md:col-span-2 space-y-1.5">
              <label className="text-[11px] uppercase font-semibold text-[#8A9690] block">
                Target Active Charity / Campaign
              </label>
              <select
                value={selectedCharityId}
                onChange={(e) => setSelectedCharityId(e.target.value)}
                className="w-full h-9 rounded-md bg-[#060C0A] border border-[#162520] px-3 text-xs text-white focus:outline-none focus:border-emerald-500"
              >
                {allTargets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] uppercase font-semibold text-[#8A9690] block">
                Assessment Type
              </label>
              <select
                value={assessmentType}
                onChange={(e) => setAssessmentType(e.target.value)}
                className="w-full h-9 rounded-md bg-[#060C0A] border border-[#162520] px-3 text-xs text-white focus:outline-none focus:border-emerald-500"
              >
                <option value="reassessment">Reassessment (Preserves initial_48h)</option>
                <option value="manual">Manual Audit Assessment</option>
                <option value="initial_48h">Initial 48h (Idempotent)</option>
              </select>
            </div>

            <Button
              type="button"
              onClick={handleRunLiveAssessment}
              disabled={running || !selectedCharityId}
              className="h-9 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
            >
              <Play className="w-3.5 h-3.5 mr-1.5" />
              {running ? "Running Inference..." : "Run Live XGBoost Assessment"}
            </Button>
          </div>

          {runError && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-xs text-red-400 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{runError}</span>
            </div>
          )}

          {runMessage && (
            <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-300 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{runMessage.text}</span>
              </div>
              {runMessage.assessmentId && (
                <Link
                  href={`/admin/assessments/${runMessage.assessmentId}`}
                  className="text-emerald-400 hover:underline font-medium shrink-0"
                >
                  Inspect Stored Record →
                </Link>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Empirical Benchmark, Calibration & SHAP Research Console */}
      <Card className="bg-[#0A1C16] border-[#162520]">
        <CardHeader className="pb-3 border-b border-[#162520]">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <FlaskConical className="w-4 h-4 text-emerald-400" />
                <CardTitle className="text-sm font-bold text-white">
                  Objective 5 Empirical Research Evaluation — XGBoost Calibration &amp; Explainability
                </CardTitle>
              </div>
              <CardDescription className="text-xs text-[#8A9690]">
                Chronological MDCC Split (Train 10,401 / Val 2,228 / Retrospective Test Holdout 2,230; Positive Class: Underfunded = 1)
              </CardDescription>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    activeTab === tab.id
                      ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                      : "bg-[#060C0A] text-[#8A9690] border border-[#162520] hover:text-white"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-5 space-y-5">
          {activeTab === "calibration" && (
            <div className="space-y-5">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#162520] text-[#8A9690] text-[11px]">
                      <th className="py-2 pr-3 font-semibold">Variant / Baseline</th>
                      <th className="py-2 px-2 font-semibold">Fit Split</th>
                      <th className="py-2 px-2 font-semibold">ROC-AUC</th>
                      <th className="py-2 px-2 font-semibold">Brier ↓</th>
                      <th className="py-2 px-2 font-semibold">Log Loss ↓</th>
                      <th className="py-2 px-2 font-semibold">ECE ↓</th>
                      <th className="py-2 px-2 font-semibold">Acc @ 0.50</th>
                      <th className="py-2 px-2 font-semibold">F1 @ 0.50</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#162520]/60">
                    {calibrationRows.map((r) => (
                      <tr key={r.variant} className="hover:bg-[#060C0A]/40">
                        <td className="py-2 pr-3 text-white font-medium">{r.variant}</td>
                        <td className="py-2 px-2 text-[#8A9690]">{r.calibration_fit_split}</td>
                        <td className="py-2 px-2 font-mono text-white">{Number(r.roc_auc).toFixed(4)}</td>
                        <td className="py-2 px-2 font-mono text-emerald-300">{Number(r.brier_score).toFixed(4)}</td>
                        <td className="py-2 px-2 font-mono text-white">{Number(r.log_loss).toFixed(4)}</td>
                        <td className="py-2 px-2 font-mono text-emerald-300">{Number(r.ece).toFixed(4)}</td>
                        <td className="py-2 px-2 font-mono text-white">{Number(r.accuracy).toFixed(4)}</td>
                        <td className="py-2 px-2 font-mono text-white">{Number(r.f1_score).toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="rounded-lg bg-[#060C0A] border border-[#162520] p-3">
                <p className="text-[11px] font-semibold text-[#C8D2CD] mb-2">
                  Validation-Fitted Margin Platt Reliability Diagram (n = 2,230)
                </p>
                <img
                  src="/api/admin/assessments/research-figure/01_calibration_reliability_xgboost.png"
                  alt="XGBoost Probability Calibration Reliability Diagram"
                  className="w-full max-w-3xl mx-auto rounded border border-[#162520] bg-white"
                />
              </div>
            </div>
          )}

          {activeTab === "shap_global" && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg bg-[#060C0A] border border-[#162520] text-xs">
                <div className="flex items-center gap-2 text-[#C8D2CD]">
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  <span>
                    SHAP Space:{" "}
                    <code className="text-emerald-400 font-mono">{research.explanation_output_type}</code>
                    {" "} (Raw Margin / Log-Odds; not direct calibrated probability percentages)
                  </span>
                </div>
                {research.shap_additivity_max_gap !== null && (
                  <Badge variant="outline" className="bg-emerald-500/10 text-emerald-300 border-emerald-500/20 font-mono text-[10px]">
                    Max Additivity Gap: {Number(research.shap_additivity_max_gap).toExponential(2)}
                  </Badge>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-lg bg-[#060C0A] border border-[#162520] p-3">
                  <p className="text-[11px] font-semibold text-[#C8D2CD] mb-2">
                    Top-10 Mean |SHAP| Features (XGBoost Test n = 2,230)
                  </p>
                  <div className="space-y-1.5">
                    {topShap.map((f) => (
                      <div key={f.feature} className="flex items-center justify-between text-xs py-1 border-b border-[#162520]/50 last:border-none">
                        <span className="font-mono text-white">
                          {f.rank}. {f.feature}
                        </span>
                        <span className="text-emerald-300 font-mono">
                          {Number(f.mean_abs_shap_log_odds).toFixed(4)} ({Number(f.share_pct).toFixed(2)}%)
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-lg bg-[#060C0A] border border-[#162520] p-3 space-y-3">
                  <p className="text-[11px] font-semibold text-[#C8D2CD]">
                    Feature Group Attribution Share (%)
                  </p>
                  <div className="space-y-2">
                    {Object.entries(groupImportance).map(([grp, vals]) => (
                      <div key={grp} className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="text-white font-medium">{grp}</span>
                          <span className="font-mono text-emerald-300">{Number(vals.share_pct).toFixed(2)}%</span>
                        </div>
                        <div className="h-2 rounded bg-[#162520] overflow-hidden">
                          <div
                            className="h-full bg-emerald-500"
                            style={{ width: `${Math.min(100, Number(vals.share_pct))}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-lg bg-[#060C0A] border border-[#162520] p-3">
                  <p className="text-[11px] font-semibold text-[#C8D2CD] mb-2">Global Importance Bar Plot</p>
                  <img
                    src="/api/admin/assessments/research-figure/02_shap_global_importance_bar.png"
                    alt="Global SHAP Feature Importance"
                    className="w-full rounded border border-[#162520] bg-white"
                  />
                </div>
                <div className="rounded-lg bg-[#060C0A] border border-[#162520] p-3">
                  <p className="text-[11px] font-semibold text-[#C8D2CD] mb-2">SHAP Summary Beeswarm</p>
                  <img
                    src="/api/admin/assessments/research-figure/03_shap_beeswarm_summary.png"
                    alt="Global SHAP Beeswarm Plot"
                    className="w-full rounded border border-[#162520] bg-white"
                  />
                </div>
              </div>
            </div>
          )}

          {activeTab === "shap_local" && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2">
                {examples.map((ex, idx) => (
                  <button
                    key={ex.case_id}
                    type="button"
                    onClick={() => setSelectedWaterfallIdx(idx)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium border ${
                      selectedWaterfallIdx === idx
                        ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"
                        : "bg-[#060C0A] text-[#8A9690] border-[#162520] hover:text-white"
                    }`}
                  >
                    {ex.case_label} (Score {ex.viability_score})
                  </button>
                ))}
              </div>

              {examples[selectedWaterfallIdx] && (() => {
                const ex = examples[selectedWaterfallIdx];
                return (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
                    <div className="rounded-lg bg-[#060C0A] border border-[#162520] p-4 space-y-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-white">{ex.case_label}</span>
                        <Badge variant="outline" className="font-mono text-[10px]">
                          Actual y = {ex.actual_label} ({ex.actual_outcome})
                        </Badge>
                      </div>
                      <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                        <div className="p-2 rounded bg-[#0A1C16] border border-[#162520]">
                          <span className="text-[#8A9690] block">Raw Margin (Log-Odds)</span>
                          <span className="text-white">{Number(ex.raw_margin_log_odds).toFixed(4)}</span>
                        </div>
                        <div className="p-2 rounded bg-[#0A1C16] border border-[#162520]">
                          <span className="text-[#8A9690] block">Raw → Calibrated Risk</span>
                          <span className="text-emerald-300">
                            {(ex.raw_probability * 100).toFixed(1)}% → {(ex.calibrated_probability * 100).toFixed(1)}%
                          </span>
                        </div>
                        <div className="p-2 rounded bg-[#0A1C16] border border-[#162520]">
                          <span className="text-[#8A9690] block">Viability Score</span>
                          <span className="text-white">{ex.viability_score} / 100 ({ex.risk_level})</span>
                        </div>
                        <div className="p-2 rounded bg-[#0A1C16] border border-[#162520]">
                          <span className="text-[#8A9690] block">SHAP Output Space</span>
                          <span className="text-emerald-400 font-mono">raw_margin_log_odds</span>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-lg bg-[#060C0A] border border-[#162520] p-3">
                      <img
                        src={`/api/admin/assessments/research-figure/${ex.figure_file}`}
                        alt={ex.case_label}
                        className="w-full rounded border border-[#162520] bg-white"
                      />
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {activeTab === "benchmark" && (
            <div className="space-y-4">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#162520] text-[#8A9690] text-[11px]">
                      <th className="py-2 pr-3 font-semibold">Model (Test Holdout n=2,230)</th>
                      <th className="py-2 px-2 font-semibold">ROC-AUC</th>
                      <th className="py-2 px-2 font-semibold">Avg Precision</th>
                      <th className="py-2 px-2 font-semibold">Accuracy</th>
                      <th className="py-2 px-2 font-semibold">Precision</th>
                      <th className="py-2 px-2 font-semibold">Recall</th>
                      <th className="py-2 px-2 font-semibold">F1-Score</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#162520]/60">
                    {obj4Models.map((m) => (
                      <tr key={m.model} className="hover:bg-[#060C0A]/40">
                        <td className="py-2 pr-3 text-white font-medium">{m.model}</td>
                        <td className="py-2 px-2 font-mono text-emerald-300">{Number(m.roc_auc).toFixed(4)}</td>
                        <td className="py-2 px-2 font-mono text-white">{Number(m.average_precision ?? m.pr_auc).toFixed(4)}</td>
                        <td className="py-2 px-2 font-mono text-white">{Number(m.accuracy).toFixed(4)}</td>
                        <td className="py-2 px-2 font-mono text-white">{Number(m.precision).toFixed(4)}</td>
                        <td className="py-2 px-2 font-mono text-white">{Number(m.recall).toFixed(4)}</td>
                        <td className="py-2 px-2 font-mono text-white">{Number(m.f1_score).toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-lg bg-[#060C0A] border border-[#162520] p-3">
                  <p className="text-[11px] font-semibold text-[#C8D2CD] mb-2">ROC Curves Comparison</p>
                  <img
                    src="/api/admin/assessments/research-figure/03_roc_curves.png"
                    alt="Objective 4 ROC Curves"
                    className="w-full rounded border border-[#162520] bg-white"
                  />
                </div>
                <div className="rounded-lg bg-[#060C0A] border border-[#162520] p-3">
                  <p className="text-[11px] font-semibold text-[#C8D2CD] mb-2">Feature Ablation Comparison</p>
                  <img
                    src="/api/admin/assessments/research-figure/06_feature_ablation_comparison.png"
                    alt="Objective 4 Ablation Comparison"
                    className="w-full rounded border border-[#162520] bg-white"
                  />
                </div>
              </div>
            </div>
          )}

          <div className="p-3 rounded-lg bg-amber-500/5 border border-amber-500/20 text-[11px] text-[#B8C4BE] flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              Research Boundary: All benchmark and calibration metrics reflect the retrospective MDCC GoFundMe test holdout (n = 2,230; USD campaigns), NOT prospective validation on Fundora INR recurring memberships or Indian NGO disbursements.
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
