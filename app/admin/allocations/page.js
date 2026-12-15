"use client";

import { useState, useEffect } from "react";
import { motion } from "framer-motion";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { LoadingState } from "@/components/ui/loading-state";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { AlertTriangle, CheckCircle, Clock, FlaskConical, Sliders } from "lucide-react";

export default function AdminAllocationsPage() {
  const [allocations, setAllocations] = useState([]);
  const [distributions, setDistributions] = useState([]);
  const [summary, setSummary] = useState(null);
  const [canSimulateSandbox, setCanSimulateSandbox] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);
  const [settlingDist, setSettlingDist] = useState(null);
  const [simulatingDist, setSimulatingDist] = useState(null);
  const [settlementRef, setSettlementRef] = useState("");
  const [settlementNotes, setSettlementNotes] = useState("");
  const [simNotes, setSimNotes] = useState("");
  const [saving, setSaving] = useState(false);

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await fetch("/api/admin/allocations", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to load allocation records");
      setAllocations(payload.allocations || []);
      setDistributions(payload.distributions || []);
      setSummary(payload.summary || null);
      setCanSimulateSandbox(Boolean(payload.canSimulateSandbox));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleCompleteSettlement = async (e) => {
    e.preventDefault();
    if (!settlingDist) return;
    setSaving(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/admin/distributions/${settlingDist.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          distribution_status: "completed",
          settlement_reference: settlementRef,
          notes: settlementNotes || "Manually verified bank/NEFT charity disbursement.",
        }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to record settlement");
      setSettlingDist(null);
      setSettlementRef("");
      setSettlementNotes("");
      setSuccessMsg("Recorded verified charity distribution settlement.");
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleSimulateSettlement = async (e) => {
    e.preventDefault();
    if (!simulatingDist) return;
    setSaving(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/admin/distributions/${simulatingDist.id}/simulate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          notes: simNotes,
        }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to simulate sandbox settlement");
      setSimulatingDist(null);
      setSimNotes("");
      setSuccessMsg(
        `Simulated sandbox settlement (${payload.simulationReference}). No actual money was transferred.`
      );
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-6">
        <LoadingState message="Loading allocations and settlement tracking..." />
      </div>
    );
  }

  const pendingRealTotal =
    summary?.pendingRealTotal ??
    distributions
      .filter(
        (d) =>
          (d.distribution_status === "pending_settlement" || d.distribution_status === "planned") &&
          d.distribution_category !== "pending_sandbox_settlement" &&
          !d.payment_is_sandbox
      )
      .reduce((sum, d) => sum + parseFloat(d.amount || 0), 0);

  const settledRealTotal =
    summary?.completedRealTotal ??
    distributions
      .filter((d) => d.distribution_status === "completed" && !d.is_simulated)
      .reduce((sum, d) => sum + parseFloat(d.amount || 0), 0);

  const pendingSandboxTotal =
    summary?.pendingSandboxTotal ??
    distributions
      .filter((d) => d.distribution_category === "pending_sandbox_settlement")
      .reduce((sum, d) => sum + parseFloat(d.amount || 0), 0);

  const simulatedSandboxTotal =
    summary?.simulatedSandboxTotal ??
    distributions
      .filter((d) => d.distribution_status === "simulated" || d.is_simulated)
      .reduce((sum, d) => sum + parseFloat(d.amount || 0), 0);

  const hasSandboxActivity = pendingSandboxTotal > 0 || simulatedSandboxTotal > 0;

  return (
    <div className="p-6 md:p-8 space-y-8 max-w-7xl mx-auto">
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-8">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <Card className="p-4 bg-[#0A1C16] border-[#162520]">
            <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Planned Preferences</p>
            <p className="font-heading text-xl font-extrabold text-white mt-1">{allocations.length} Split Rules</p>
            <p className="text-[10px] text-[#8A9690] mt-0.5">Non-monetary donor intents</p>
          </Card>
          <Card className="p-4 bg-[#0A1C16] border-[#162520]">
            <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Pending Real Settlement</p>
            <p className="font-heading text-xl font-extrabold text-amber-400 mt-1">₹{pendingRealTotal.toLocaleString("en-IN")}</p>
            <p className="text-[10px] text-[#8A9690] mt-0.5">Verified live payments awaiting payout</p>
          </Card>
          <Card className="p-4 bg-[#0A1C16] border-[#162520]">
            <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Completed Real Distributions</p>
            <p className="font-heading text-xl font-extrabold text-emerald-400 mt-1">₹{settledRealTotal.toLocaleString("en-IN")}</p>
            <p className="text-[10px] text-[#8A9690] mt-0.5">Actual charity transfers with UTR/ref</p>
          </Card>
          <Card className="p-4 bg-[#0A1C16] border-[#162520]">
            <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Pending Sandbox Settlements</p>
            <p className="font-heading text-xl font-extrabold text-sky-400 mt-1">₹{pendingSandboxTotal.toLocaleString("en-IN")}</p>
            <p className="text-[10px] text-[#8A9690] mt-0.5">Stripe test payments (simulate only)</p>
          </Card>
          <Card className="p-4 bg-[#0A1C16] border-[#162520]">
            <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Simulated Sandbox Distributions</p>
            <p className="font-heading text-xl font-extrabold text-indigo-300 mt-1">₹{simulatedSandboxTotal.toLocaleString("en-IN")}</p>
            <p className="text-[10px] text-[#8A9690] mt-0.5">Test workflow only — no real transfer</p>
          </Card>
        </div>

        {hasSandboxActivity && (
          <div className="p-4 bg-sky-500/10 border border-sky-500/25 rounded-xl text-xs text-sky-200 flex items-start gap-3">
            <FlaskConical className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-sky-300">Sandbox Test Isolation Active</p>
              <p className="text-[11px] text-sky-200/85 mt-0.5">
                Stripe Sandbox distributions cannot be marked as real transfers. Use <strong>Simulate Settlement</strong> to exercise end-to-end disbursement auditing; simulated records are stored separately from Completed Real Distributions and never count toward real revenue, Impact Score, or live ML funding metrics.
              </p>
            </div>
          </div>
        )}

        {successMsg && (
          <div className="p-4 bg-emerald-500/10 border border-emerald-500/25 rounded-xl text-xs text-emerald-300">
            {successMsg}
          </div>
        )}

        {error && (
          <div className="p-4 bg-red-500/10 border border-red-500/25 rounded-xl text-xs text-red-400">
            {error}
          </div>
        )}

        {/* Distribution Settlement Ledger */}
        <Card className="overflow-hidden bg-[#0A1C16] border-[#162520]">
          <div className="p-5 border-b border-[#162520] flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <CheckCircle className="w-4 h-4 text-emerald-400" />
                Fund Distribution &amp; Sandbox Simulation Tracking
              </h3>
              <p className="text-[11px] text-[#8A9690] mt-0.5">
                Strictly separates live verified transfers from Stripe Sandbox pending and simulated workflows.
              </p>
            </div>
          </div>
          <Table>
            <TableHeader>
              <TableRow className="border-[#162520]">
                <TableHead className="pl-6 text-[#8A9690] text-[10px] uppercase">Donor</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Charity</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Split</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Amount</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Status</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Reference</TableHead>
                <TableHead className="text-right pr-6 text-[#8A9690] text-[10px] uppercase">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {distributions.map((d) => {
                const isSimulated =
                  d.distribution_status === "simulated" ||
                  d.is_simulated === true ||
                  d.settlement_mode === "sandbox_simulation";
                const isSandboxPending =
                  d.distribution_category === "pending_sandbox_settlement" ||
                  ((d.distribution_status === "pending_settlement" || d.distribution_status === "planned") && d.payment_is_sandbox);
                const isRealPending =
                  (d.distribution_status === "pending_settlement" || d.distribution_status === "planned") && !isSandboxPending;

                return (
                  <TableRow key={d.id} className="border-[#162520]">
                    <TableCell className="pl-6">
                      <span className="text-xs font-bold text-white block">{d.user_name}</span>
                      <span className="text-[10px] text-[#8A9690]">{d.user_email}</span>
                    </TableCell>
                    <TableCell className="text-xs font-semibold text-white">{d.charity_name}</TableCell>
                    <TableCell className="text-xs text-[#8A9690]">{d.allocated_percentage}%</TableCell>
                    <TableCell className="text-xs font-mono font-bold text-accent">
                      ₹{parseFloat(d.amount || 0).toLocaleString("en-IN")}
                    </TableCell>
                    <TableCell>
                      {d.distribution_status === "completed" && !isSimulated && (
                        <Badge className="text-[9px] bg-emerald-500/15 text-emerald-400 border-emerald-500/25">
                          Completed Real
                        </Badge>
                      )}
                      {isSimulated && (
                        <Badge className="text-[9px] bg-indigo-500/15 text-indigo-300 border-indigo-500/30">
                          <FlaskConical className="w-2.5 h-2.5 mr-1 inline" />
                          Simulated (Sandbox)
                        </Badge>
                      )}
                      {d.distribution_status === "cancelled" && (
                        <Badge className="text-[9px] bg-red-500/15 text-red-400 border-red-500/25">
                          {isSimulated ? "Cancelled (Simulated Void)" : "Cancelled"}
                        </Badge>
                      )}
                      {isSandboxPending && (
                        <Badge className="text-[9px] bg-sky-500/15 text-sky-300 border-sky-500/30">
                          <Clock className="w-2.5 h-2.5 mr-1 inline" /> Pending Sandbox
                        </Badge>
                      )}
                      {isRealPending && (
                        <Badge className="text-[9px] bg-amber-500/15 text-amber-400 border-amber-500/25">
                          <Clock className="w-2.5 h-2.5 mr-1 inline" /> Pending Real
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-[10px] font-mono text-[#8A9690]">
                      {isSimulated ? (
                        <>
                          <span className="block text-indigo-300">{d.simulation_reference || "SIM-SBX"}</span>
                          <span className="text-[9px] text-indigo-300/75 uppercase tracking-wider">
                            Sandbox Simulation • No Transfer
                          </span>
                        </>
                      ) : d.distribution_status === "completed" ? (
                        <>
                          <span className="block">{d.settlement_reference || "Verified"}</span>
                          <span className="text-[9px] text-emerald-400/80 uppercase tracking-wider">
                            {d.settlement_mode === "external_verified" ? "External Verified" : "Manual Admin Record"}
                          </span>
                        </>
                      ) : (
                        <span className="block">Not transferred</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right pr-6">
                      {isSandboxPending && canSimulateSandbox && d.can_simulate && (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            setSimulatingDist(d);
                            setSimNotes("");
                            setError(null);
                          }}
                          className="text-[10px] border-sky-500/40 text-sky-300 hover:bg-sky-500/10"
                        >
                          Simulate Settlement
                        </Button>
                      )}
                      {isRealPending && (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            setSettlingDist(d);
                            setSettlementRef("");
                            setSettlementNotes("");
                            setError(null);
                          }}
                          className="text-[10px] border-emerald-500/30 text-emerald-400"
                        >
                          Record Settlement
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
              {distributions.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center py-8 text-xs text-[#8A9690]">
                    No verified payment distributions recorded yet.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </Card>

        {/* Planned User Allocation Preferences */}
        <Card className="overflow-hidden bg-[#0A1C16] border-[#162520]">
          <div className="p-5 border-b border-[#162520]">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Sliders className="w-4 h-4 text-accent" />
              Donor Allocation Preferences (Planned Splits)
            </h3>
            <p className="text-[11px] text-[#8A9690] mt-0.5">
              Saved percentage preferences selected by donors. Not proof of transfer.
            </p>
          </div>
          <Table>
            <TableHeader>
              <TableRow className="border-[#162520]">
                <TableHead className="pl-6 text-[#8A9690] text-[10px] uppercase">Donor</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Charity</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Category</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Planned %</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {allocations.map((a) => (
                <TableRow key={a.id} className="border-[#162520]">
                  <TableCell className="pl-6">
                    <span className="text-xs font-bold text-white block">{a.user_name}</span>
                    <span className="text-[10px] text-[#8A9690]">{a.user_email}</span>
                  </TableCell>
                  <TableCell className="text-xs text-white font-semibold">{a.charity_name}</TableCell>
                  <TableCell className="text-xs text-[#8A9690]">{a.charity_category}</TableCell>
                  <TableCell className="text-xs font-mono font-bold text-accent">{a.contribution_percentage}%</TableCell>
                </TableRow>
              ))}
              {allocations.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="text-center py-8 text-xs text-[#8A9690]">
                    No allocation preferences configured yet.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </Card>
      </motion.div>

      {/* Real Charity Settlement Modal */}
      <Modal
        isOpen={Boolean(settlingDist)}
        onClose={() => !saving && setSettlingDist(null)}
        title="Record Real Charity Distribution Settlement"
        className="max-w-md bg-[#070D0B] border-[#162520] text-white"
      >
        {settlingDist && (
          <form onSubmit={handleCompleteSettlement} className="space-y-4">
            <div className="p-3 rounded-xl bg-[#0A1C16] border border-[#162520] text-xs space-y-1">
              <p className="font-bold text-white">{settlingDist.charity_name}</p>
              <p className="text-[#8A9690]">
                Donor: <strong className="text-white">{settlingDist.user_name}</strong> ({settlingDist.user_email})
              </p>
              <p className="text-[#8A9690]">
                Amount: <strong className="text-accent">₹{parseFloat(settlingDist.amount || 0).toLocaleString("en-IN")}</strong>
              </p>
            </div>
            <Input
              required
              label="Bank / Payout Settlement Reference"
              placeholder="e.g. NEFT-UTR-9948210"
              value={settlementRef}
              onChange={(e) => setSettlementRef(e.target.value)}
              className="bg-[#0A1C16] border-[#162520]"
            />
            <Input
              label="Audit Notes (Optional)"
              placeholder="Verified disbursement batch..."
              value={settlementNotes}
              onChange={(e) => setSettlementNotes(e.target.value)}
              className="bg-[#0A1C16] border-[#162520]"
            />
            <div className="flex justify-end gap-2 pt-3 border-t border-[#162520]">
              <Button type="button" variant="outline" size="sm" onClick={() => setSettlingDist(null)} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" size="sm" className="bg-emerald-600 hover:bg-emerald-500 text-white" disabled={saving}>
                {saving ? "Saving..." : "Confirm Completed Settlement"}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Sandbox Settlement Simulation Confirmation Modal */}
      <Modal
        isOpen={Boolean(simulatingDist)}
        onClose={() => !saving && setSimulatingDist(null)}
        title="Simulate Sandbox Settlement"
        className="max-w-md bg-[#070D0B] border-[#162520] text-white"
      >
        {simulatingDist && (
          <form onSubmit={handleSimulateSettlement} className="space-y-4">
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold text-amber-300">Sandbox Simulation Only — No Actual Money Will Be Transferred</p>
                <p className="text-[11px] text-amber-200/85">
                  This creates a clearly labeled simulated distribution with a server-generated <code className="font-mono">SIM-SBX-*</code> reference. It will never count as real revenue, completed bank payouts, additional Impact Score points, or live ML funding data.
                </p>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[#0A1C16] border border-[#162520] text-xs space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="text-[#8A9690]">Donor:</span>
                <span className="font-semibold text-white text-right">
                  {simulatingDist.user_name} ({simulatingDist.user_email})
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#8A9690]">Charity:</span>
                <span className="font-semibold text-white text-right">{simulatingDist.charity_name}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#8A9690]">Simulated Amount:</span>
                <span className="font-mono font-bold text-sky-300">
                  ₹{parseFloat(simulatingDist.amount || 0).toLocaleString("en-IN")} ({simulatingDist.allocated_percentage}%)
                </span>
              </div>
            </div>

            <Input
              label="Simulation Notes (Optional)"
              placeholder="Sandbox demonstration disbursement check..."
              value={simNotes}
              onChange={(e) => setSimNotes(e.target.value)}
              className="bg-[#0A1C16] border-[#162520]"
            />

            <div className="flex justify-end gap-2 pt-3 border-t border-[#162520]">
              <Button type="button" variant="outline" size="sm" onClick={() => setSimulatingDist(null)} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" size="sm" className="bg-sky-600 hover:bg-sky-500 text-white" disabled={saving}>
                {saving ? "Simulating..." : "Confirm Sandbox Simulation"}
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
