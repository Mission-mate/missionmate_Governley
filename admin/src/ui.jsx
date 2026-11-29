import React from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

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
