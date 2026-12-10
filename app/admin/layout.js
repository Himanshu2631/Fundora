"use client";

import { useState, useEffect } from "react";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import Link from "next/link";
import AdminSidebar from "@/components/admin/AdminSidebar";
import AdminTopbar from "@/components/admin/AdminTopbar";
import { LoadingState } from "@/components/ui/loading-state";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { ShieldAlert } from "lucide-react";

// ─── Per-route metadata ───────────────────────────────────────────────────────
const ROUTE_META = {
  "/admin": {
    title: "Admin Dashboard",
    sub: "Platform overview, giving KPIs, and operational summary.",
  },
  "/admin/dashboard": {
    title: "Admin Dashboard",
    sub: "Platform overview, giving KPIs, and operational summary.",
  },
  "/admin/users": {
    title: "User Management",
    sub: "View and manage registered platform supporters and subscription tiers.",
  },
  "/admin/charities": {
    title: "Charity Management",
    sub: "Add, edit, verify, and manage partner charities and campaigns.",
  },
  "/admin/subscriptions": {
    title: "Subscription Management",
    sub: "Monitor active memberships, billing cycles, past-due and cancelled plans.",
  },
  "/admin/payments": {
    title: "Payments & Donations Ledger",
    sub: "Inspect verified subscription payments, one-time donations, failures, and refunds.",
  },
  "/admin/allocations": {
    title: "Allocations & Settlement Tracking",
    sub: "Distinguish donor allocation splits from verified collections and completed distributions.",
  },
  "/admin/participation": {
    title: "Participation Records",
    sub: "Review impact score activity events and community draw participation.",
  },
  "/admin/assessments": {
    title: "Viability Intelligence",
    sub: "Inspect ML predictions, Early Funding Viability scores, and SHAP calibration.",
  },
  "/admin/analytics": {
    title: "Reports & Analytics",
    sub: "Supporter base, monthly recurring giving, charity impact, and community certificates.",
  },
};


export default function AdminLayout({ children }) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const currentPath = usePathname();
  const { loading: authLoading, profile } = useAuth();

  // Close mobile menu on resize to desktop
  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth >= 768) setMobileOpen(false);
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const getRouteMeta = (path) => {
    if (ROUTE_META[path]) return ROUTE_META[path];
    if (path.startsWith("/admin/assessments/")) {
      return {
        title: "Viability Assessment Details",
        sub: "Detailed 48-hour machine learning assessment and risk factor breakdown.",
      };
    }
    return ROUTE_META["/admin/dashboard"];
  };

  const routeMeta = getRouteMeta(currentPath);

  // Auth loading state
  if (authLoading) {
    return (
      <div className="flex min-h-screen bg-[#060C0A] items-center justify-center">
        <LoadingState message="Authenticating admin session..." />
      </div>
    );
  }

  // Profile not yet resolved — hold loading instead of flashing "Access Restricted"
  // This covers the brief window after auth completes but before the profile fetch resolves
  if (!profile) {
    return (
      <div className="flex min-h-screen bg-[#060C0A] items-center justify-center">
        <LoadingState message="Loading admin profile..." />
      </div>
    );
  }

  // Client-side role guard (defense-in-depth — middleware handles server-side)
  if (profile.role !== "admin") {
    return (
      <div className="flex min-h-screen bg-[#060C0A] items-center justify-center p-6">
        <Card className="p-8 max-w-md mx-auto bg-[#0A1C16] border-[#162520] text-center">
          <ShieldAlert className="w-12 h-12 text-red-500 mx-auto mb-4" />
          <h2 className="font-heading text-lg font-bold text-white mb-2">Access Restricted</h2>
          <p className="text-xs text-[#8A9690] leading-relaxed mb-6">
            Administrative privileges are required to access this panel. Contact your system administrator for access.
          </p>
          <Button asChild variant="default" className="w-full">
            <Link href="/dashboard">Return to Dashboard</Link>
          </Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-[#060C0A] text-white">
      {/* ── Mobile overlay backdrop ── */}
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setMobileOpen(false)}
            className="fixed inset-0 z-30 bg-[#060C0A]/80 backdrop-blur-sm md:hidden"
          />
        )}
      </AnimatePresence>

      {/* ── Desktop: Floating sidebar ── */}
      {/* Reserve horizontal space so content doesn't overlap */}
      <div
        className="hidden md:block shrink-0 transition-all duration-300"
        style={{ width: (sidebarCollapsed ? 68 : 256) + 40 }}
      />
      {/* Fixed floating panel — 20px gap on top/left/bottom */}
      <div
        className="hidden md:block fixed top-5 left-5 bottom-5 z-20"
        style={{ width: sidebarCollapsed ? 68 : 256 }}
      >
        <AdminSidebar
          collapsed={sidebarCollapsed}
          onToggle={() => setSidebarCollapsed((c) => !c)}
        />
      </div>

      {/* ── Mobile: slide-over floating drawer ── */}
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            initial={{ x: -300, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: -300, opacity: 0 }}
            transition={{ type: "spring", stiffness: 300, damping: 30 }}
            className="fixed top-5 left-5 bottom-5 w-[256px] z-40 md:hidden"
          >
            <AdminSidebar
              collapsed={false}
              onToggle={() => setMobileOpen(false)}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Main content area ── */}
      <div className="flex flex-col flex-1 min-w-0">
        <AdminTopbar
          onMobileMenuToggle={() => setMobileOpen((o) => !o)}
          pageTitle={routeMeta.title}
          pageSub={routeMeta.sub}
        />

        {/* Page content */}
        <motion.main
          key={currentPath}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, ease: "easeOut" }}
          className="flex-1 overflow-y-auto"
        >
          {children}
        </motion.main>
      </div>
    </div>
  );
}
