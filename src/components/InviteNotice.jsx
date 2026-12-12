import React, { useState } from "react";
import { X } from "lucide-react";

/**
 * After signing in from an invitation link that could not be used (?invite=<reason>):
 * explain why, once, and remove the reason from the address bar.
 */
const TEXT = {
  wrong_account:
    "That invitation was sent to a different email address. To accept it, sign out and sign in with the email address the invitation was sent to.",
  expired: "That invitation has expired. Ask the person who invited you to send a new one.",
  revoked: "That invitation is no longer valid. Ask the person who invited you to send a new one.",
};

export default function InviteNotice() {
  const [reason, setReason] = useState(() => {
    if (typeof window === "undefined") return null;
    const url = new URL(window.location.href);
    const r = url.searchParams.get("invite");
    if (!r) return null;
    url.searchParams.delete("invite");
    window.history.replaceState(null, "", url.pathname + (url.search || "") + url.hash);
    return TEXT[r] ? r : null;
  });
  if (!reason) return null;
  return (
    <div role="alert" className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] w-[min(92vw,560px)] rounded-lg border border-amber-200 bg-amber-50 p-4 pr-10 text-sm text-amber-900 shadow-lg">
      {TEXT[reason]}
      <button type="button" aria-label="Close" onClick={() => setReason(null)} className="absolute top-3 right-3 text-amber-700 hover:text-amber-900">
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
