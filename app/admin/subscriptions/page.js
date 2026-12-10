"use client";

import { useState, useEffect, useMemo } from "react";
import { motion } from "framer-motion";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadingState } from "@/components/ui/loading-state";
import { PLAN_LABELS, PLAN_MONTHLY_PRICES } from "@/lib/plans";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { CreditCard, Search, CheckCircle, AlertTriangle, XCircle, RefreshCw } from "lucide-react";

export default function AdminSubscriptionsPage() {
  const [subscriptions, setSubscriptions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [updatingId, setUpdatingId] = useState(null);

  const loadSubscriptions = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await fetch("/api/admin/subscriptions", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to load subscriptions");
      setSubscriptions(payload.data || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSubscriptions();
  }, []);

  const handleStatusChange = async (id, nextStatus) => {
    setUpdatingId(id);
    try {
      const res = await fetch("/api/admin/subscriptions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status: nextStatus }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Update failed");
      await loadSubscriptions();
    } catch (err) {
      setError(err.message);
    } finally {
      setUpdatingId(null);
    }
  };

  const filtered = useMemo(() => {
    return subscriptions.filter((s) => {
      const matchesSearch =
        (s.user_name || "").toLowerCase().includes(search.toLowerCase()) ||
        (s.user_email || "").toLowerCase().includes(search.toLowerCase()) ||
        (s.plan_type || "").toLowerCase().includes(search.toLowerCase());
      const matchesStatus = statusFilter === "all" || s.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [subscriptions, search, statusFilter]);

  const activeSubs = subscriptions.filter((s) => s.status === "active" || s.status === "trialing");
  const mrr = activeSubs.reduce((sum, s) => sum + (PLAN_MONTHLY_PRICES[s.plan_type] || 0), 0);

  if (loading) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-6">
        <LoadingState message="Loading subscription ledger..." />
      </div>
    );
  }

  return (
    <div className="p-6 md:p-8 space-y-6 max-w-7xl mx-auto">
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { label: "Total Subscriptions", value: subscriptions.length, icon: CreditCard, color: "text-blue-400" },
            { label: "Active", value: activeSubs.length, icon: CheckCircle, color: "text-emerald-400" },
            { label: "Past Due", value: subscriptions.filter((s) => s.status === "past_due").length, icon: AlertTriangle, color: "text-amber-400" },
            { label: "Active MRR (INR)", value: `₹${mrr.toLocaleString("en-IN")}`, icon: RefreshCw, color: "text-accent" },
          ].map((stat) => (
            <Card key={stat.label} className="p-4 bg-[#0A1C16] border-[#162520]">
              <p className="text-[9px] font-bold uppercase tracking-widest text-[#8A9690]">{stat.label}</p>
              <p className={`font-heading text-xl font-extrabold mt-1 ${stat.color}`}>{stat.value}</p>
            </Card>
          ))}
        </div>

        {error && (
          <div className="p-4 bg-red-500/10 border border-red-500/25 rounded-xl text-xs text-red-400">
            {error}
          </div>
        )}

        <div className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#8A9690]" />
            <Input
              placeholder="Search by donor name, email, or plan..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 h-10 bg-[#0A1C16] border-[#162520] text-white text-xs"
            />
          </div>
          <div className="flex gap-2 flex-wrap">
            {["all", "active", "canceled", "past_due", "trialing"].map((st) => (
              <Button
                key={st}
                size="sm"
                variant="outline"
                onClick={() => setStatusFilter(st)}
                className={`text-[10px] h-10 capitalize ${
                  statusFilter === st
                    ? "bg-red-600 text-white border-red-600"
                    : "bg-transparent border-[#162520] text-[#8A9690]"
                }`}
              >
                {st}
              </Button>
            ))}
          </div>
        </div>

        <Card className="overflow-hidden bg-[#0A1C16] border-[#162520]">
          <Table>
            <TableHeader>
              <TableRow className="border-[#162520]">
                <TableHead className="pl-6 text-[#8A9690] text-[10px] uppercase">Donor</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Plan</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Monthly Rate</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Status</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Renewal / End</TableHead>
                <TableHead className="text-right pr-6 text-[#8A9690] text-[10px] uppercase">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((sub) => (
                <TableRow key={sub.id} className="border-[#162520]">
                  <TableCell className="pl-6 py-4">
                    <span className="text-xs font-bold text-white block">{sub.user_name}</span>
                    <span className="text-[10px] text-[#8A9690]">{sub.user_email}</span>
                  </TableCell>
                  <TableCell className="text-xs font-semibold text-white">
                    {PLAN_LABELS[sub.plan_type] || sub.plan_type}
                  </TableCell>
                  <TableCell className="text-xs font-mono text-accent font-bold">
                    ₹{(PLAN_MONTHLY_PRICES[sub.plan_type] || 0).toLocaleString("en-IN")}
                  </TableCell>
                  <TableCell>
                    <Badge
                      className={`text-[9px] capitalize ${
                        sub.status === "active"
                          ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/25"
                          : sub.status === "past_due"
                            ? "bg-amber-500/15 text-amber-400 border-amber-500/25"
                            : "bg-red-500/15 text-red-400 border-red-500/25"
                      }`}
                    >
                      {sub.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs text-[#8A9690]">
                    {sub.renewal_date ? new Date(sub.renewal_date).toLocaleDateString() : "—"}
                  </TableCell>
                  <TableCell className="text-right pr-6 space-x-2">
                    {sub.status !== "active" ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={updatingId === sub.id}
                        onClick={() => handleStatusChange(sub.id, "active")}
                        className="text-[10px] border-emerald-500/30 text-emerald-400"
                      >
                        Activate
                      </Button>
                    ) : (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={updatingId === sub.id}
                        onClick={() => handleStatusChange(sub.id, "canceled")}
                        className="text-[10px] border-red-500/30 text-red-400"
                      >
                        <XCircle className="w-3 h-3 mr-1" /> Cancel
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {filtered.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-10 text-xs text-[#8A9690]">
                    No subscriptions match your criteria.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </Card>
      </motion.div>
    </div>
  );
}
