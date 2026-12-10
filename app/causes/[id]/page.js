"use client";

import { useEffect, useState, Suspense } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/ui/loading-state";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import {
  ShieldCheck,
  Heart,
  ArrowRight,
  CheckCircle2,
  Info,
  Sparkles,
  ArrowLeft,
} from "lucide-react";

function getOrCreateVisitorFingerprint() {
  if (typeof window === "undefined") return "server";
  try {
    const existing = window.localStorage.getItem("fundora-visitor-fp");
    if (existing && existing.length >= 8) return existing;
    const created = `fp_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
    window.localStorage.setItem("fundora-visitor-fp", created);
    return created;
  } catch {
    return `fp_anon_${Date.now()}`;
  }
}

function PublicCauseContent() {
  const params = useParams();
  const searchParams = useSearchParams();
  const charityId = params?.id;
  const shareToken = searchParams.get("share");

  const [charity, setCharity] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [shareStatus, setShareStatus] = useState(null);

  useEffect(() => {
    let active = true;
    const loadCause = async () => {
      if (!charityId) return;
      try {
        setLoading(true);
        const res = await fetch(`/api/charities/public/${encodeURIComponent(charityId)}`, {
          cache: "no-store",
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(payload.error || "Cause not found or no longer active.");
        }
        if (active) {
          setCharity(payload.data || null);
          setError(null);
        }
      } catch (err) {
        if (active) setError(err.message);
      } finally {
        if (active) setLoading(false);
      }
    };
    loadCause();
    return () => {
      active = false;
    };
  }, [charityId]);

  useEffect(() => {
    let active = true;
    if (!shareToken || !charity) return;

    const sessionKey = `fundora-share-checked-${shareToken}`;
    try {
      if (window.sessionStorage.getItem(sessionKey)) {
        return;
      }
    } catch {}

    const verifyVisit = async () => {
      try {
        const res = await fetch("/api/impact/shares/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            shareToken,
            visitorFingerprint: getOrCreateVisitorFingerprint(),
          }),
        });
        const data = await res.json().catch(() => ({}));
        try {
          window.sessionStorage.setItem(sessionKey, "1");
        } catch {}

        if (!active) return;

        if (res.ok) {
          if (data.pointsAwarded > 0) {
            setShareStatus({
              type: "verified",
              message: "Tracked share visit recorded (+1 verification credit awarded to the sharer).",
            });
          } else if (data.alreadyVerified) {
            setShareStatus({
              type: "info",
              message: "Shared link visit acknowledged (this campaign share was already verified this month).",
            });
          }
        } else {
          setShareStatus({
            type: "info",
            message: data.error || "Share link could not be verified for credit.",
          });
        }
      } catch {
        // Non-blocking telemetry
      }
    };

    verifyVisit();
    return () => {
      active = false;
    };
  }, [shareToken, charity]);

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-6">
        <LoadingState message="Loading verified cause details..." />
      </div>
    );
  }

  if (error || !charity) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center p-6 text-center space-y-4">
        <Card className="max-w-md p-8 space-y-4 border-border bg-card">
          <Info className="w-8 h-8 text-amber-400 mx-auto" />
          <h1 className="font-heading text-lg font-bold text-foreground">Cause Unavailable</h1>
          <p className="text-xs text-muted-foreground">{error || "We couldn't find this verified cause."}</p>
          <Button asChild variant="accent" size="sm">
            <Link href="/pricing">Explore Membership Plans</Link>
          </Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border/60 bg-card/60 backdrop-blur-sm sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2 font-heading font-extrabold tracking-widest text-sm text-foreground">
            <span className="w-7 h-7 rounded-lg bg-accent text-accent-foreground flex items-center justify-center text-xs font-black">
              S
            </span>
            SAHAYATA
          </Link>
          <div className="flex items-center gap-3">
            <Button asChild variant="outline" size="sm" className="text-xs">
              <Link href="/login">Sign In</Link>
            </Button>
            <Button asChild variant="accent" size="sm" className="text-xs font-bold">
              <Link href="/signup">Join Sahayata</Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-6 py-10 space-y-8">
        <Link href="/pricing" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Plans & Causes
        </Link>

        {shareStatus && (
          <Alert className="border-emerald-500/30 bg-emerald-500/5">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <AlertTitle className="text-xs font-bold text-emerald-400">
              {shareStatus.type === "verified" ? "Tracked Share Visit Verified" : "Shared Cause Link"}
            </AlertTitle>
            <AlertDescription className="text-xs text-muted-foreground">
              {shareStatus.message} External link visits verify engagement on tracked links; they do not represent third-party social platform analytics.
            </AlertDescription>
          </Alert>
        )}

        <Card className="overflow-hidden border-border bg-card">
          {charity.image_url && (
            <div className="h-64 w-full bg-secondary/20 relative overflow-hidden">
              <img src={charity.image_url} alt={charity.name} className="w-full h-full object-cover" />
            </div>
          )}
          <div className="p-6 md:p-8 space-y-6">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="text-xs border-accent/30 text-accent font-bold">
                {charity.category || "General"}
              </Badge>
              <Badge className="text-xs bg-emerald-500/15 text-emerald-400 border-emerald-500/25">
                <ShieldCheck className="w-3 h-3 mr-1" /> Active Vetted Partner
              </Badge>
              {charity.auditor_score && (
                <Badge variant="outline" className="text-xs border-border text-muted-foreground">
                  Audit Score: {charity.auditor_score}/10 · {charity.spending_ratio || "Verified"}
                </Badge>
              )}
            </div>

            <div className="space-y-2">
              <h1 className="font-heading text-2xl md:text-3xl font-extrabold text-foreground">{charity.name}</h1>
              {charity.verification_source && (
                <p className="text-xs text-muted-foreground">
                  Verification Registry: {charity.verification_source}
                  {charity.registration_number ? ` (Reg #${charity.registration_number})` : ""}
                </p>
              )}
            </div>

            <p className="text-sm text-muted-foreground leading-relaxed">{charity.description}</p>

            {(charity.why_matters || charity.impact) && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                {charity.why_matters && (
                  <div className="p-4 rounded-xl bg-secondary/20 border border-border/50 space-y-1.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-accent flex items-center gap-1">
                      <Heart className="w-3 h-3" /> Why This Matters
                    </p>
                    <p className="text-xs text-muted-foreground leading-relaxed">{charity.why_matters}</p>
                  </div>
                )}
                {charity.impact && (
                  <div className="p-4 rounded-xl bg-secondary/20 border border-border/50 space-y-1.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1">
                      <Sparkles className="w-3 h-3" /> Documented Impact
                    </p>
                    <p className="text-xs text-muted-foreground leading-relaxed">{charity.impact}</p>
                  </div>
                )}
              </div>
            )}

            <div className="pt-4 border-t border-border/50 flex flex-col sm:flex-row gap-3 justify-between items-start sm:items-center">
              <p className="text-xs text-muted-foreground">
                Join Sahayata to support verified causes, allocate monthly impact splits, or donate directly.
              </p>
              <div className="flex gap-3">
                <Button asChild variant="outline" size="sm">
                  <Link href="/dashboard/charity">Open Donor Portal</Link>
                </Button>
                <Button asChild variant="accent" size="sm" className="gap-1">
                  <Link href="/signup">
                    Support This Cause <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </Button>
              </div>
            </div>
          </div>
        </Card>
      </main>
    </div>
  );
}

export default function PublicCausePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-background flex items-center justify-center p-6">
          <LoadingState message="Loading cause page..." />
        </div>
      }
    >
      <PublicCauseContent />
    </Suspense>
  );
}
