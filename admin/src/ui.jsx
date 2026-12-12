import React from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="flex items-start justify-between gap-4 mb-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">{title}</h1>
        {subtitle && <p className="text-sm text-muted-foreground mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function StatCard({ label, value, hint }) {
  return (
    <div className="rounded-xl border bg-white p-5">
      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-2 text-3xl font-semibold text-foreground tabular-nums">{value ?? '—'}</div>
      {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

const ROLE = {
  owner: ['Owner', 'bg-amber-100 text-amber-800'],
  admin: ['Admin', 'bg-blue-100 text-blue-800'],
  user: ['Member', 'bg-slate-100 text-slate-700'],
  guest: ['Guest', 'bg-slate-100 text-slate-700'],
};
export function RoleBadge({ role }) {
  const [label, cls] = ROLE[role] || [role, 'bg-slate-100 text-slate-700'];
  return <span className={cn('inline-block rounded-full px-2 py-0.5 text-[11px] font-medium', cls)}>{label}</span>;
}

const STATUS = {
  active: 'bg-emerald-100 text-emerald-800',
  invited: 'bg-sky-100 text-sky-800',
  pending: 'bg-slate-100 text-slate-700',
  suspended: 'bg-red-100 text-red-800',
  disabled: 'bg-red-100 text-red-800',
  provisioning: 'bg-slate-100 text-slate-700',
  failed: 'bg-red-100 text-red-800',
};
export function StatusBadge({ status }) {
  return <span className={cn('inline-block rounded-full px-2 py-0.5 text-[11px] font-medium capitalize', STATUS[status] || 'bg-slate-100')}>{status}</span>;
}

export function ErrorNote({ error }) {
  if (!error) return null;
  return <div role="alert" className="mb-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{String(error.message || error)}</div>;
}

export function Loading() {
  return (
    <div className="flex items-center justify-center py-16">
      <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
    </div>
  );
}

export function useLoad(fn, deps = []) {
  const [state, set] = React.useState({ loading: true, data: null, error: null });
  const reload = React.useCallback(() => {
    set((s) => ({ ...s, loading: true }));
    return fn()
      .then((data) => set({ loading: false, data, error: null }))
      .catch((error) => set({ loading: false, data: null, error }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  React.useEffect(() => {
    reload();
  }, [reload]);
  return { ...state, reload };
}

/**
 * After inviting people: whether each email went out, and the invitation link to share by hand
 * (useful while emails cannot be delivered, e.g. AWS email still in test mode).
 */
export function InviteResults({ invites, onClose }) {
  const [copied, setCopied] = React.useState(null);
  if (!invites?.length) return null;
  const copy = async (link) => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(link);
    } catch {
      window.prompt('Copy the invitation link:', link);
    }
  };
  const failed = invites.some((i) => i.email_sent === false);
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{failed ? 'Invitations created' : invites.length > 1 ? 'Invitation emails sent' : 'Invitation email sent'}</DialogTitle>
          <DialogDescription>
            {failed
              ? 'Some emails could not be sent. Copy the link and send it to the person yourself. Links work for 7 days and only for the invited email address.'
              : 'Each person gets an email with a link to join. Links work for 7 days and only for the invited email address.'}
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-2">
          {invites.map((i) => (
            <li key={i.email} className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm">
              <div className="min-w-0">
                <div className="truncate font-medium text-foreground">{i.email}</div>
                <div className={`text-xs ${i.email_sent === false ? 'text-destructive' : 'text-muted-foreground'}`}>
                  {i.email_sent === false ? 'Email not sent' : 'Email sent'}
                  {i.role ? ` · ${i.role}` : ''}
                </div>
              </div>
              {i.invite_link && (
                <Button size="sm" variant="outline" onClick={() => copy(i.invite_link)}>
                  {copied === i.invite_link ? 'Copied' : 'Copy link'}
                </Button>
              )}
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
