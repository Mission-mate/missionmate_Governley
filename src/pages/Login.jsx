import React, { useEffect, useState } from "react";
import { Loader2, LogIn, ShieldCheck } from "lucide-react";
import AuthSplitLayout from "@/components/AuthSplitLayout";
import { startSignIn } from "@/api/base44Client";
import { api } from "@/api/apiClient";

/**
 * Sign-in page. The password (or Google / Microsoft) step happens on the secure Missionmate
 * sign-in page (Amazon Cognito); this app never sees passwords. Creating an account and
 * "forgot password" are on that page too.
 */
const MESSAGES = {
  timeout: "You were signed out after 15 minutes without activity. Please sign in again.",
  signed_out: "Your session has ended. Please sign in again.",
  cancelled: "Sign-in was cancelled.",
  login_failed: "Sign-in could not be completed. Please try again.",
  login_expired: "Sign-in took too long or was started in another window. Please try again.",
  login_not_fresh: "Please sign in again.",
  email_not_verified: "Please verify your email address (check your inbox), then sign in again.",
  account_disabled: "This account has been disabled. Contact your administrator.",
  no_email: "Your sign-in did not include an email address.",
  login_not_configured: "Sign-in is not set up yet on this server.",
  login_unavailable: "The sign-in service is not reachable right now. Please try again in a minute.",
};

function safeNext(v) {
  return typeof v === "string" && v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/login") ? v : "/";
}

export default function Login() {
  const params = new URLSearchParams(window.location.search);
  const next = safeNext(params.get("next"));
  const hint = params.get("login_hint") || undefined;
  const [checking, setChecking] = useState(true);
  const [going, setGoing] = useState(false);

  // Read once: why we are here (timeout, error from the sign-in page, …).
  const [reason] = useState(() => {
    let r = params.get("reason") || params.get("error");
    try {
      const stored = sessionStorage.getItem("mm_logout_reason");
      if (stored) {
        r = r || stored;
        sessionStorage.removeItem("mm_logout_reason");
      }
    } catch {
      /* ignore */
    }
    return r;
  });
  const message = reason ? MESSAGES[reason] || MESSAGES.login_failed : "";

  useEffect(() => {
    // Already signed in (e.g. opened /login in a second tab): go straight on.
    api("/session", { org: false, onUnauthorized: "ignore" })
      .then(() => window.location.replace(`/select-organization${next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}`))
      .catch(() => setChecking(false));
  }, [next]);

  const signIn = () => {
    setGoing(true);
    startSignIn(next, hint);
  };

  return (
    <AuthSplitLayout leftTitle="Welcome to Missionmate" leftSubtitle="Governance and operations for your organisation">
      <h1 className="text-3xl font-bold text-center text-foreground mb-2">Sign in</h1>
      <p className="text-center text-sm text-muted-foreground mb-6">
        Use your email and password, Google or Microsoft on the secure sign-in page.
      </p>

      {message && (
        <div
          role="alert"
          className={`mb-5 p-3 rounded-lg text-sm text-center ${
            reason === "timeout" || reason === "signed_out" ? "bg-amber-50 text-amber-800" : "bg-destructive/10 text-destructive"
          }`}
        >
          {message}
        </div>
      )}

      <button
        type="button"
        onClick={signIn}
        disabled={checking || going}
        className="w-full h-12 rounded-lg bg-primary text-white font-semibold text-sm hover:bg-primary/90 transition-colors disabled:opacity-60 flex items-center justify-center gap-2"
      >
        {checking || going ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
        {going ? "Opening the sign-in page…" : "Sign in"}
      </button>

      <p className="text-center text-sm text-muted-foreground mt-5">
        New here? Choose <span className="font-medium text-foreground">Create account</span> on the sign-in page, using the email
        address your organisation invited.
      </p>

      <div className="mt-8 flex items-start gap-2 rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
        <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
        <span>For your security you are signed out after 15 minutes without activity.</span>
      </div>
    </AuthSplitLayout>
  );
}
