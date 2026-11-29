import React, { useState } from 'react';
import { Loader2, ShieldCheck } from 'lucide-react';

const MESSAGES = {
  timeout: 'You were signed out after 15 minutes without activity.',
  signed_out: 'Your session has ended. Please sign in again.',
  not_super_admin: 'This account is not a super admin.',
  identity_mismatch: 'This super admin is linked to a different sign-in account.',
  email_not_verified: 'Please verify your email address first.',
  cancelled: 'Sign-in was cancelled.',
  login_expired: 'Sign-in took too long. Please try again.',
  login_not_fresh: 'Please sign in again.',
  login_not_configured: 'The admin sign-in is not set up yet on this server.',
};

export default function Login() {
  const [reason] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    let r = params.get('reason') || params.get('error');
    try {
      r = r || sessionStorage.getItem('mm_admin_logout_reason');
      sessionStorage.removeItem('mm_admin_logout_reason');
    } catch {
      /* ignore */
    }
    return r;
  });
  const [going, setGoing] = useState(false);
  const message = reason ? MESSAGES[reason] || 'Sign-in could not be completed. Please try again.' : '';

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-sm rounded-2xl border bg-white p-8 text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
          <ShieldCheck className="w-6 h-6" />
        </div>
        <h1 className="text-xl font-semibold text-foreground">Missionmate super admin</h1>
        <p className="mt-1 text-sm text-muted-foreground">Sign in with your super admin account. A second step (authenticator app) is required.</p>
        {message && <div role="alert" className="mt-5 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{message}</div>}
        <button
          type="button"
          disabled={going}
          onClick={() => {
            setGoing(true);
            window.location.assign('/api/admin-auth/login?return_to=/');
          }}
          className="mt-6 w-full h-11 rounded-lg bg-primary text-white text-sm font-semibold hover:bg-primary/90 disabled:opacity-60 flex items-center justify-center gap-2"
        >
          {going && <Loader2 className="w-4 h-4 animate-spin" />} Sign in
        </button>
      </div>
    </div>
  );
}
