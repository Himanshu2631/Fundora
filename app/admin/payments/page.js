"use client";

import { useState, useEffect, useMemo } from "react";
import { motion } from "framer-motion";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadingState } from "@/components/ui/loading-state";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { Search } from "lucide-react";
import { getNetPaymentAmount, isMockPaymentRecord, isVerifiedRealPayment } from "@/lib/payments";

export default function AdminPaymentsPage() {
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");

  useEffect(() => {
    const load = async () => {
      try {
        setLoading(true);
        const res = await fetch("/api/admin/payments", { cache: "no-store" });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error || "Failed to load payments");
        setPayments(payload.data || []);
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  const filtered = useMemo(() => {
    return payments.filter((p) => {
      const matchesSearch =
        (p.user_name || "").toLowerCase().includes(search.toLowerCase()) ||
        (p.user_email || "").toLowerCase().includes(search.toLowerCase()) ||
        (p.stripe_invoice_id || "").toLowerCase().includes(search.toLowerCase()) ||
        (p.description || "").toLowerCase().includes(search.toLowerCase());
      const matchesStatus = statusFilter === "all" || p.status === statusFilter;
      const matchesType = typeFilter === "all" || p.payment_type === typeFilter;
      return matchesSearch && matchesStatus && matchesType;
    });
  }, [payments, search, statusFilter, typeFilter]);

  const totalCollected = payments
    .filter((p) => isVerifiedRealPayment(p))
    .reduce((sum, p) => sum + getNetPaymentAmount(p), 0);

  if (loading) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-6">
        <LoadingState message="Loading verified payments ledger..." />
      </div>
    );
  }

  return (
    <div className="p-6 md:p-8 space-y-6 max-w-7xl mx-auto">
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {[
            { label: "Verified Collected", value: `₹${totalCollected.toLocaleString("en-IN")}`, color: "text-emerald-400" },
            { label: "Succeeded", value: payments.filter((p) => p.status === "succeeded" || p.status === "partially_refunded").length, color: "text-emerald-400" },
            { label: "Pending", value: payments.filter((p) => p.status === "pending").length, color: "text-amber-400" },
            { label: "Failed", value: payments.filter((p) => p.status === "failed").length, color: "text-red-400" },
            { label: "Refunded", value: payments.filter((p) => p.status === "refunded").length, color: "text-sky-400" },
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
              placeholder="Search by donor, invoice ID, or description..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 h-10 bg-[#0A1C16] border-[#162520] text-white text-xs"
            />
          </div>
          <div className="flex gap-2 flex-wrap">
            {["all", "succeeded", "partially_refunded", "pending", "failed", "refunded"].map((st) => (
              <Button
                key={st}
                size="sm"
                variant="outline"
                onClick={() => setStatusFilter(st)}
                className={`text-[10px] h-10 capitalize ${
                  statusFilter === st ? "bg-red-600 text-white border-red-600" : "bg-transparent border-[#162520] text-[#8A9690]"
                }`}
              >
                {st}
              </Button>
            ))}
            {["all", "subscription", "one_time_donation"].map((pt) => (
              <Button
                key={pt}
                size="sm"
                variant="outline"
                onClick={() => setTypeFilter(pt)}
                className={`text-[10px] h-10 capitalize ${
                  typeFilter === pt ? "bg-accent text-[#060C0A] border-accent font-bold" : "bg-transparent border-[#162520] text-[#8A9690]"
                }`}
              >
                {pt === "all" ? "All Types" : pt === "one_time_donation" ? "One-Time" : "Subscription"}
              </Button>
            ))}
          </div>
        </div>

        <Card className="overflow-hidden bg-[#0A1C16] border-[#162520]">
          <Table>
            <TableHeader>
              <TableRow className="border-[#162520]">
                <TableHead className="pl-6 text-[#8A9690] text-[10px] uppercase">Date</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Donor</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Type</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Reference</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Amount</TableHead>
                <TableHead className="text-[#8A9690] text-[10px] uppercase">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((p) => (
                <TableRow key={p.id} className="border-[#162520]">
                  <TableCell className="pl-6 text-xs text-[#8A9690]">
                    {new Date(p.created_at).toLocaleDateString()}
                  </TableCell>
                  <TableCell>
                    <span className="text-xs font-bold text-white block">{p.user_name}</span>
                    <span className="text-[10px] text-[#8A9690]">{p.user_email}</span>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="text-[9px] text-white border-[#162520]">
                      {p.payment_type === "one_time_donation" ? "One-Time Donation" : "Subscription"}
                    </Badge>
                    {p.charity_name && (
                      <span className="text-[9px] text-[#8A9690] block mt-0.5">{p.charity_name}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-[10px] font-mono text-[#8A9690]">
                    {p.stripe_invoice_id || p.id.substring(0, 12)}
                  </TableCell>
                  <TableCell className="text-xs font-mono font-bold text-accent">
                    ₹{getNetPaymentAmount(p).toLocaleString("en-IN")}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Badge
                        className={`text-[9px] capitalize ${
                          p.status === "succeeded"
                            ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/25"
                            : p.status === "partially_refunded"
                              ? "bg-amber-500/15 text-amber-400 border-amber-500/25"
                              : p.status === "pending"
                                ? "bg-amber-500/15 text-amber-400 border-amber-500/25"
                                : p.status === "refunded"
                                  ? "bg-sky-500/15 text-sky-400 border-sky-500/25"
                                  : "bg-red-500/15 text-red-400 border-red-500/25"
                        }`}
                      >
                        {p.status}
                      </Badge>
                      {isMockPaymentRecord(p) && (
                        <Badge variant="outline" className="text-[9px] border-amber-500/35 text-amber-400">
                          Mock Test
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {filtered.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-10 text-xs text-[#8A9690]">
                    No payment records match your filter.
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
