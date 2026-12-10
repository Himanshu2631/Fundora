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
import { CheckCircle, Clock, Sliders } from "lucide-react";

export default function AdminAllocationsPage() {
  const [allocations, setAllocations] = useState([]);
  const [distributions, setDistributions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [settlingDist, setSettlingDist] = useState(null);
  const [settlementRef, setSettlementRef] = useState("");
  const [settlementNotes, setSettlementNotes] = useState("");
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

  const pendingTotal = distributions
    .filter((d) => d.distribution_status === "pending_settlement" || d.distribution_status === "planned")
    .reduce((sum, d) => sum + parseFloat(d.amount || 0), 0);

  const settledTotal = distributions
    .filter((d) => d.distribution_status === "completed")
    .reduce((sum, d) => sum + parseFloat(d.amount || 0), 0);

  return (
    <div className="p-6 md:p-8 space-y-8 max-w-7xl mx-auto">
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-8">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Card className="p-4 bg-[#0A1C16] border-[#162520]">
            <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Planned User Preferences</p>
            <p className="font-heading text-xl font-extrabold text-white mt-1">{allocations.length} Split Rules</p>
          </Card>
          <Card className="p-4 bg-[#0A1C16] border-[#162520]">
            <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Pending Charity Settlement</p>
            <p className="font-heading text-xl font-extrabold text-amber-400 mt-1">₹{pendingTotal.toLocaleString("en-IN")}</p>
          </Card>
          <Card className="p-4 bg-[#0A1C16] border-[#162520]">
            <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">Completed Distributions</p>
            <p className="font-heading text-xl font-extrabold text-emerald-400 mt-1">₹{settledTotal.toLocaleString("en-IN")}</p>
          </Card>
        </div>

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
                Verified Fund Distribution Tracking
              </h3>
              <p className="text-[11px] text-[#8A9690] mt-0.5">
                Distinguishes Stripe-verified collected funds awaiting transfer from manually recorded admin settlements and external settlements with reference IDs.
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
              {distributions.map((d) => (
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
                    <Badge
                      className={`text-[9px] capitalize ${
                        d.distribution_status === "completed"
                          ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/25"
                          : d.distribution_status === "cancelled"
                            ? "bg-red-500/15 text-red-400 border-red-500/25"
                            : "bg-amber-500/15 text-amber-400 border-amber-500/25"
                      }`}
                    >
                      {d.distribution_status === "pending_settlement" ? (
                        <span className="inline-flex items-center gap-1"><Clock className="w-2.5 h-2.5" /> Pending Settlement</span>
                      ) : d.distribution_status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-[10px] font-mono text-[#8A9690]">
                    <span className="block">{d.settlement_reference || "Not transferred"}</span>
                    {d.distribution_status === "completed" && (
                      <span className="text-[9px] text-emerald-400/80 uppercase tracking-wider">
                        {d.settlement_mode === "external_verified" ? "External Verified" : "Manual Admin Record"}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right pr-6">
                    {(d.distribution_status === "pending_settlement" || d.distribution_status === "planned") && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          setSettlingDist(d);
                          setSettlementRef("");
                          setSettlementNotes("");
                        }}
                        className="text-[10px] border-emerald-500/30 text-emerald-400"
                      >
                        Record Settlement
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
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

      <Modal
        isOpen={Boolean(settlingDist)}
        onClose={() => !saving && setSettlingDist(null)}
        title="Record Charity Distribution Settlement"
        className="max-w-md bg-[#070D0B] border-[#162520] text-white"
      >
        {settlingDist && (
          <form onSubmit={handleCompleteSettlement} className="space-y-4">
            <div className="p-3 rounded-xl bg-[#0A1C16] border border-[#162520] text-xs space-y-1">
              <p className="font-bold text-white">{settlingDist.charity_name}</p>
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
    </div>
  );
}
