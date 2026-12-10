"use client";

import Link from "next/link";
import { useState, useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowLeft, Sparkles, Check, AlertCircle, Loader2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { useAuth } from "@/hooks/useAuth";

// ─── Animations ───────────────────────────────────────────────────────────────
const containerVariants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { staggerChildren: 0.1 } },
};

const itemVariants = {
  hidden: { opacity: 0, x: -20 },
  visible: { opacity: 1, x: 0, transition: { type: "spring", stiffness: 90, damping: 15 } },
};

const formVariants = {
  hidden: { opacity: 0, y: 15 },
  visible: { opacity: 1, y: 0, transition: { type: "spring", stiffness: 100, damping: 18 } },
};

// ─── Stepper definitions ──────────────────────────────────────────────────────
const STEPS = [
  {
    number: "1",
    title: "Subscribe",
    description: "Join a membership tier.",
  },
  {
    number: "2",
    title: "Enter Scores",
    description: "Track your community impact.",
  },
  {
    number: "3",
    title: "Support Charities",
    description: "Choose verified causes.",
  },
  {
    number: "4",
    title: "Earn Impact Badges",
    description: "Track contributions and earn verified milestones.",
  },
  {
    number: "5",
    title: "Verified Recognition",
    description: "Receive audited donation receipts and certificates.",
  },
];

function SignupContent() {
  const searchParams = useSearchParams();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [referralCode, setReferralCode] = useState("");
  const [selectedTier, setSelectedTier] = useState("advocate");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const { signUp } = useAuth();

  useEffect(() => {
    const refParam = searchParams.get("ref");
    if (refParam && refParam.trim()) {
      setReferralCode(refParam.trim().toUpperCase());
    }
  }, [searchParams]);

  const tiers = [
    {
      id: "scout",
      name: "Eco Scout",
      price: "₹499/mo",
      score: "+10 Impact Score",
      description: "Focuses on climate stabilization and local reforestation initiatives.",
    },
    {
      id: "advocate",
      name: "Global Advocate",
      price: "₹1,299/mo",
      score: "+30 Impact Score",
      description: "Focuses on clean water filtration and primary children healthcare.",
    },
    {
      id: "builder",
      name: "Legacy Builder",
      price: "₹4,999/mo",
      score: "+150 Impact Score",
      description: "Direct allocation to emergency responses and STEM fellowships.",
    },
  ];

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg("");
    setSuccessMsg("");

    // Client-side validations
    if (!email) {
      setErrorMsg("Email is required.");
      return;
    }
    if (!password) {
      setErrorMsg("Password is required.");
      return;
    }
    if (password.length < 6) {
      setErrorMsg("Password must contain at least 6 characters.");
      return;
    }

    setIsLoading(true);
    const result = await signUp(name, email, password);
    setIsLoading(false);

    if (!result.success) {
      const lower = (result.message || "").toLowerCase();
      if (lower.includes("password")) {
        setErrorMsg("Password must contain at least 6 characters.");
      } else if (lower.includes("rate limit")) {
        setErrorMsg("Email signup rate limit reached on Supabase's built-in mailer (2 emails/hour on Free tier). Wait a few minutes, or disable 'Confirm email' in Supabase Auth > Providers > Email for local staging testing.");
      } else {
        setErrorMsg(result.message || "Failed to create account. Please try again.");
      }
      return;
    }

    const cleanReferral = referralCode.trim().toUpperCase();
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("fundora-pending-tier", selectedTier);
        if (cleanReferral) {
          localStorage.setItem("fundora-pending-referral", cleanReferral);
        }
      } catch {}
    }

    if (result.data?.session) {
      if (cleanReferral) {
        try {
          const refRes = await fetch("/api/impact/referrals", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ referralCode: cleanReferral }),
          });
          if (refRes.status < 500) {
            localStorage.removeItem("fundora-pending-referral");
          }
        } catch {}
      }
      try {
        const res = await fetch("/api/stripe/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ priceId: `price_${selectedTier}_monthly`, mode: "subscription" }),
        });
        const checkoutData = await res.json().catch(() => ({}));
        if (res.ok && checkoutData.url) {
          window.location.href = checkoutData.url;
          return;
        }
      } catch {}
    }

    setSuccessMsg(`Registration initiated for ${selectedTier.toUpperCase()} tier! Please check your email to verify your address.`);
    setName("");
    setEmail("");
    setPassword("");
  };

  return (
    <div className="min-h-screen bg-[#060C0A] grid grid-cols-1 lg:grid-cols-12 relative overflow-hidden font-sans">

      {/* Background glow effects */}
      <div className="absolute top-0 right-0 w-[500px] h-[500px] rounded-full bg-[#C4A054]/[0.02] blur-[150px] pointer-events-none" />
      <div className="absolute bottom-0 left-0 w-[400px] h-[400px] rounded-full bg-emerald-500/[0.02] blur-[150px] pointer-events-none" />

      {/* ── LEFT SECTION: Branding & Stepper ── */}
      <section className="hidden lg:flex lg:col-span-5 bg-gradient-to-br from-[#05110B] via-[#081510] to-[#060C0A] border-r border-white/[0.04] p-8 sm:p-12 lg:p-16 flex flex-col justify-between relative">
        {/* Subtle grid background inside left section */}
        <div className="absolute inset-0 bg-[linear-gradient(to_right,#0c1d18_1px,transparent_1px),linear-gradient(to_bottom,#0c1d18_1px,transparent_1px)] bg-[size:3rem_3rem] opacity-[0.15] pointer-events-none" />

        <div className="relative z-10 space-y-12">
          {/* Logo */}
          <Link href="/" className="flex items-center gap-2 group w-fit">
            <div className="w-8 h-8 rounded-xl bg-[#C4A054] flex items-center justify-center font-heading font-extrabold text-[#060C0A] text-sm select-none shadow-[0_0_20px_rgba(196,160,84,0.3)]">
              S
            </div>
            <span className="font-heading font-black tracking-widest text-lg text-white group-hover:text-[#C4A054] transition-colors duration-300">
              SAHAYATA
            </span>
          </Link>

          {/* Heading Info */}
          <div className="space-y-4">
            <h2 className="text-3xl sm:text-4xl font-heading font-black text-white leading-tight">
              Fund Your Impact.
              <br />
              Track Your Impact.
              <br />
              <span className="text-[#C4A054]">Earn Verified Recognition.</span>
            </h2>
            <p className="text-xs sm:text-sm text-[#8A9690] leading-relaxed max-w-sm">
              Sahayata combines community impact tracking, verified charity contributions, and audited recognition into a single membership platform.
            </p>
          </div>

          {/* How Sahayata Works (Stepper) */}
          <div className="space-y-6">
            <h3 className="text-xs font-bold uppercase tracking-widest text-white/50 mb-2">
              How Sahayata Works
            </h3>
            <motion.div
              variants={containerVariants}
              initial="hidden"
              animate="visible"
              className="relative border-l border-white/[0.06] ml-2 pl-6 space-y-6 max-w-md"
            >
              {STEPS.map((step, idx) => (
                <motion.div
                  key={idx}
                  variants={itemVariants}
                  className="relative group"
                >
                  {/* Circle step indicator */}
                  <div className="absolute -left-[32px] top-0.5 w-4 h-4 rounded-full bg-[#060C0A] border border-white/20 group-hover:border-[#C4A054] flex items-center justify-center text-[8px] font-black text-white/50 group-hover:text-[#C4A054] transition-all duration-300 shadow-[0_0_10px_rgba(0,0,0,0.8)]">
                    {step.number}
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-white mb-0.5 tracking-wide group-hover:text-[#C4A054] transition-colors duration-300">
                      {step.title}
                    </h4>
                    <p className="text-[10px] text-[#8A9690] leading-relaxed">
                      {step.description}
                    </p>
                  </div>
                </motion.div>
              ))}
            </motion.div>
          </div>
        </div>

        {/* Footer info */}
        <div className="relative z-10 text-[9px] text-[#8A9690]/40 mt-12 border-t border-white/[0.04] pt-4">
          © 2026 Sahayata Technologies Inc. · Secured Platform.
        </div>
      </section>

      {/* ── RIGHT SECTION: Registration Form ── */}
      <section className="lg:col-span-7 flex flex-col justify-between p-8 sm:p-12 lg:p-16 relative overflow-y-auto">
        {/* Header link back to portals */}
        <header className="flex justify-end mb-12 relative z-10">
          <Link
            href="/login"
            className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#8A9690] hover:text-white transition-colors group"
          >
            <ArrowLeft className="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform" />
            Back to portal selection
          </Link>
        </header>

        {/* Vertical centered form container */}
        <div className="max-w-xl w-full mx-auto my-auto relative z-10 space-y-8 py-8">

          {/* Header Title */}
          <div className="space-y-3">
            {/* Badge */}
            <div className="inline-flex items-center gap-2 bg-[#C4A054]/10 border border-[#C4A054]/20 rounded-full px-3 py-1">
              <Sparkles className="w-3 h-3 text-[#C4A054] animate-pulse" />
              <span className="text-[8px] font-extrabold uppercase tracking-widest text-[#C4A054]">
                Ecosystem Signup
              </span>
            </div>
            <h1 className="text-3xl font-heading font-black text-white tracking-tight">
              Create Account
            </h1>
            <p className="text-xs text-[#8A9690] leading-relaxed">
              Join Sahayata to initiate impact subscriptions, accumulate points, and earn verified recognition.
            </p>
          </div>

          {/* Alert Error Messages */}
          <AnimatePresence>
            {errorMsg && (
              <motion.div
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
              >
                <Alert variant="destructive" className="border-red-500/30 bg-red-950/20">
                  <AlertCircle className="w-4 h-4 text-red-400" />
                  <AlertTitle className="text-red-400">Registration Error</AlertTitle>
                  <AlertDescription className="text-red-400/90">{errorMsg}</AlertDescription>
                </Alert>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Alert Success Messages */}
          <AnimatePresence>
            {successMsg && (
              <motion.div
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
              >
                <Alert className="border-emerald-500/30 bg-emerald-950/20">
                  <Check className="w-4 h-4 text-emerald-400" />
                  <AlertTitle className="text-emerald-400">Account Registered</AlertTitle>
                  <AlertDescription className="text-emerald-400/90">{successMsg}</AlertDescription>
                </Alert>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Form */}
          <motion.div
            variants={formVariants}
            initial="hidden"
            animate="visible"
            className="space-y-6"
          >
            <form onSubmit={handleSubmit} className="space-y-6">
              <Input
                required
                label="Full Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Jane Doe"
                id="signup-name"
                className="focus:ring-1 focus:ring-[#C4A054]/20"
              />

              <Input
                required
                type="email"
                label="Email Address"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                id="signup-email"
                className="focus:ring-1 focus:ring-[#C4A054]/20"
              />

              <Input
                required
                type="password"
                label="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                id="signup-password"
                className="focus:ring-1 focus:ring-[#C4A054]/20"
              />

              <Input
                type="text"
                label="Referral Code (Optional)"
                value={referralCode}
                onChange={(e) => setReferralCode(e.target.value.toUpperCase())}
                placeholder="FDR-XXXXXXXX"
                id="signup-referral"
                className="focus:ring-1 focus:ring-[#C4A054]/20 font-mono uppercase"
              />

              {/* Subscription Tier Picker */}
              <div className="space-y-3">
                <label className="text-[10px] font-bold uppercase tracking-wider text-white/80 block">
                  Select Giving Tier
                </label>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {tiers.map((tier) => (
                    <div
                      key={tier.id}
                      onClick={() => setSelectedTier(tier.id)}
                      className={`border p-4 rounded-xl cursor-pointer select-none transition-all duration-300 ${selectedTier === tier.id
                          ? "bg-[#C4A054]/5 border-[#C4A054] shadow-sm"
                          : "bg-white/[0.01] border-white/10 hover:border-white/30"
                        }`}
                    >
                      <div className="flex justify-between items-center mb-2">
                        <span className="font-heading font-bold text-sm text-white">{tier.name}</span>
                        {selectedTier === tier.id && (
                          <div className="w-4 h-4 rounded-full bg-[#C4A054] flex items-center justify-center text-[#060C0A]">
                            <Check className="w-2.5 h-2.5" />
                          </div>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-[#C4A054] mb-2">{tier.price} &bull; {tier.score}</p>
                      <p className="text-[11px] text-[#8A9690] leading-relaxed">{tier.description}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Submit */}
              <Button
                type="submit"
                disabled={isLoading}
                className="w-full h-11 font-extrabold uppercase tracking-wider text-xs mt-2 bg-[#C4A054] hover:bg-[#C4A054]/90 text-[#060C0A] rounded-xl border-0 hover:shadow-[#C4A054]/10 hover:shadow-lg transition-all duration-300"
              >
                {isLoading ? (
                  <span className="flex items-center justify-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Creating Account...
                  </span>
                ) : (
                  "Create Account & Subscribe"
                )}
              </Button>
            </form>
          </motion.div>

          {/* Form Footer Links */}
          <p className="text-center text-xs text-[#8A9690]">
            Already have an account?{" "}
            <Link href="/register-subscriber/login" className="text-[#C4A054] hover:underline font-bold transition-all">
              Sign In
            </Link>
          </p>
        </div>

        {/* Footer Links */}
        <footer className="text-center text-[10px] text-[#8A9690]/40 mt-12 border-t border-white/[0.04] pt-4">
          <Link href="/" className="hover:text-white transition-colors">
            Privacy Policy
          </Link>
        </footer>
      </section>

    </div>
  );
}

export default function Signup() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#060C0A] flex items-center justify-center text-xs text-[#8A9690]">
          Loading registration...
        </div>
      }
    >
      <SignupContent />
    </Suspense>
  );
}
