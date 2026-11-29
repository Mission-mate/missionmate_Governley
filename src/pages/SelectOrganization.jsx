import React, { useState } from "react";
import { Building2, ChevronRight, Loader2, LogOut } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";

const ROLE_LABEL = { owner: "Owner", admin: "Admin", user: "Member", guest: "Guest" };
const ROLE_STYLE = {
  owner: "bg-amber-100 text-amber-800",
  admin: "bg-blue-100 text-blue-800",
  user: "bg-slate-100 text-slate-700",
  guest: "bg-slate-100 text-slate-700",
};

function safeNext(v) {
  return typeof v === "string" && v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/select-organization") ? v : "/";
}

/** "Which organisation do you want to open?" — shown after sign-in when you are in more than one. */
export default function SelectOrganization() {
  const { account, organizations, isLoadingAuth, isAuthenticated, openOrganization, logout } = useAuth();
  const [opening, setOpening] = useState(null);
  const [error, setError] = useState("");
  const next = safeNext(new URLSearchParams(window.location.search).get("next"));

  const open = async (org) => {
    setError("");
    setOpening(org.id);
    try {
      await openOrganization(org, next);
    } catch (e) {
      setOpening(null);
      setError(e?.message || "Could not open this organisation.");
    }
  };

  React.useEffect(() => {
    // Only one organisation: no need to ask.
    if (!isLoadingAuth && isAuthenticated && organizations.length === 1 && !opening) open(organizations[0]);
    if (!isLoadingAuth && !isAuthenticated) window.location.replace("/login");
  }, [isLoadingAuth, isAuthenticated, organizations.length]);

  if (isLoadingAuth || !isAuthenticated || organizations.length === 1) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-background">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center px-4 py-12">
      <div className="w-full max-w-lg">
        <h1 className="text-2xl font-bold text-center text-foreground">Choose an organisation</h1>
        <p className="text-center text-sm text-muted-foreground mt-1 mb-6">
          Signed in as <span className="font-medium text-foreground">{account?.user?.email}</span>
        </p>

        {error && <div role="alert" className="mb-4 p-3 rounded-lg bg-destructive/10 text-destructive text-sm text-center">{error}</div>}

        {organizations.length === 0 ? (
          <div className="rounded-2xl border bg-white p-6 text-center">
            <Building2 className="w-8 h-8 mx-auto text-muted-foreground mb-3" />
            <h2 className="font-semibold text-foreground">You are not in any organisation yet</h2>
            <p className="text-sm text-muted-foreground mt-2">
              Ask an administrator of your organisation to add <span className="font-medium">{account?.user?.email}</span>. Then sign
              in again.
            </p>
          </div>
        ) : (
          <ul className="space-y-2" aria-label="Your organisations">
            {organizations.map((org) => (
              <li key={org.id}>
                <button
                  type="button"
                  onClick={() => open(org)}
                  disabled={!!opening}
                  className="w-full flex items-center gap-4 rounded-2xl border bg-white px-4 py-3.5 text-left hover:border-primary/50 hover:shadow-sm transition disabled:opacity-60"
                >
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary font-semibold">
                    {org.logo_url ? <img src={org.logo_url} alt="" className="h-11 w-11 rounded-xl object-cover" /> : org.name.slice(0, 2).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-foreground">{org.name}</span>
                    <span className={cn("mt-1 inline-block rounded-full px-2 py-0.5 text-[11px] font-medium", ROLE_STYLE[org.role] || ROLE_STYLE.user)}>
                      {ROLE_LABEL[org.role] || org.role}
                    </span>
                  </span>
                  {opening === org.id ? (
                    <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-muted-foreground" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}

        <button
          type="button"
          onClick={() => logout()}
          className="mt-6 mx-auto flex items-center gap-2 text-sm text-muted-foreground hover:text-destructive"
        >
          <LogOut className="w-4 h-4" /> Sign out
        </button>
      </div>
    </div>
  );
}
