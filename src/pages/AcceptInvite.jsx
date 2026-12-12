import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { CheckCircle2, Loader2, LogIn, MailWarning, UserPlus } from "lucide-react";
import AuthSplitLayout from "@/components/AuthSplitLayout";

/**
 * The page behind the link in an invitation email: /invite/<token>.
 * It shows which organisation the invitation is for, then starts the secure sign-in with the
 * invited email filled in. Accepting needs a sign-in with that email, so the link alone is not
 * enough to join.
 */
const ROLE = { owner: "an owner", admin: "an admin", user: "a member" };

function formatDate(iso) {
  try {
    return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));
  } catch {
    return "";
  }
}

export default function AcceptInvite() {
  const { token } = useParams();
  const [info, setInfo] = useState(null);
  const [going, setGoing] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(`/api/public/invites/${encodeURIComponent(token || "")}`, { credentials: "same-origin", headers: { accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : { state: r.status === 429 ? "busy" : "error" }))
      .catch(() => ({ state: "error" }))
      .then((d) => alive && setInfo(d));
    return () => {
      alive = false;
    };
  }, [token]);

  const accept = () => {
    setGoing(true);
    window.location.assign(`/api/auth/login?invite=${encodeURIComponent(token)}`);
  };

  const signIn = () => window.location.assign("/login");

  let body;
  if (!info) {
    body = (
      <div className="flex justify-center py-10">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    );
  } else if (info.state === "valid" || info.state === "accepted") {
    const accepted = info.state === "accepted";
    body = (
      <>
        <div className="mx-auto mb-4 w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
          {accepted ? <CheckCircle2 className="w-6 h-6 text-primary" /> : <UserPlus className="w-6 h-6 text-primary" />}
        </div>
        <h1 className="text-2xl font-bold text-center text-foreground mb-2">
          {accepted ? "Invitation accepted" : "You're invited"}
        </h1>
        <p className="text-center text-sm text-muted-foreground mb-6">
          {accepted ? (
            <>
              You have already joined <strong className="text-foreground">{info.organization.name}</strong>. Sign in to continue.
            </>
          ) : (
            <>
              {info.invited_by ? <><strong className="text-foreground">{info.invited_by}</strong> invited you to join </> : "Join "}
              <strong className="text-foreground">{info.organization.name}</strong> on Missionmate as {ROLE[info.role] || "a member"}.
            </>
          )}
        </p>

        <div className="mb-6 rounded-lg border bg-muted/40 p-4 text-sm text-muted-foreground">
          <p>
            Sign in with the email address this invitation was sent to: <strong className="text-foreground">{info.email_hint}</strong>
          </p>
          {!accepted && (
            <p className="mt-2">
              New to Missionmate? On the sign-in page choose <strong className="text-foreground">Create an account</strong> and use that same email
              address.
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={accept}
          disabled={going}
          className="w-full h-12 rounded-lg bg-primary text-white font-semibold text-sm hover:bg-primary/90 transition-colors disabled:opacity-60 flex items-center justify-center gap-2"
        >
          {going ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
          {going ? "Opening the sign-in page…" : accepted ? "Sign in" : "Accept invitation"}
        </button>
        {!accepted && info.expires_at && (
          <p className="mt-4 text-center text-xs text-muted-foreground">This invitation expires on {formatDate(info.expires_at)}.</p>
        )}
      </>
    );
  } else {
    const text = {
      expired: "This invitation has expired.",
      revoked: "This invitation is no longer valid. A newer invitation may have been sent, or access was removed.",
      not_found: "This invitation link is not valid. Check that you copied the whole link.",
      busy: "Too many tries. Please wait a minute and refresh this page.",
      error: "The invitation could not be loaded. Please check your connection and refresh this page.",
    }[info.state] || "This invitation link is not valid.";
    body = (
      <>
        <div className="mx-auto mb-4 w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center">
          <MailWarning className="w-6 h-6 text-amber-700" />
        </div>
        <h1 className="text-2xl font-bold text-center text-foreground mb-2">Invitation not available</h1>
        <p className="text-center text-sm text-muted-foreground mb-2">{text}</p>
        {["expired", "revoked"].includes(info.state) && (
          <p className="text-center text-sm text-muted-foreground mb-6">Ask the person who invited you to send a new invitation.</p>
        )}
        <button
          type="button"
          onClick={signIn}
          className="mt-4 w-full h-11 rounded-lg border font-medium text-sm hover:bg-muted transition-colors"
        >
          Go to sign in
        </button>
      </>
    );
  }

  return (
    <AuthSplitLayout leftTitle="Welcome to Missionmate" leftSubtitle="Governance and operations for your organisation">
      {body}
    </AuthSplitLayout>
  );
}
