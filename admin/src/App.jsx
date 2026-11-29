import React, { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Building2, LayoutDashboard, Loader2, LogOut, ScrollText, ShieldCheck, Users } from 'lucide-react';
import { api, platform, signOut } from './api';
import { cn } from '@/lib/utils';
import AdminIdleTimeout from './IdleTimeout';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Organizations from './pages/Organizations';
import OrganizationDetail from './pages/OrganizationDetail';
import People from './pages/People';
import AuditLog from './pages/AuditLog';
import SuperAdmins from './pages/SuperAdmins';

const NAV = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/organizations', label: 'Organisations', icon: Building2 },
  { to: '/people', label: 'People', icon: Users },
  { to: '/audit', label: 'Audit log', icon: ScrollText },
  { to: '/admins', label: 'Super admins', icon: ShieldCheck },
];

function Shell({ admin, children }) {
  return (
    <div className="min-h-screen flex bg-slate-50">
      <aside className="w-60 shrink-0 border-r bg-white flex flex-col">
        <div className="px-5 py-5 border-b">
          <div className="text-sm font-semibold text-foreground">Missionmate</div>
          <div className="text-xs text-muted-foreground">Super admin</div>
        </div>
        <nav className="flex-1 p-3 space-y-1" aria-label="Main">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                  isActive ? 'bg-primary/10 text-primary' : 'text-slate-600 hover:bg-slate-100',
                )
              }
            >
              <Icon className="w-4 h-4" />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="p-3 border-t">
          <div className="px-3 pb-2 text-xs text-muted-foreground truncate" title={admin?.email}>{admin?.email}</div>
          <button
            type="button"
            onClick={() => signOut()}
            className="w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-destructive hover:bg-destructive/10"
          >
            <LogOut className="w-4 h-4" /> Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 min-w-0 p-8">{children}</main>
    </div>
  );
}

export default function App() {
  const location = useLocation();
  const [state, setState] = useState({ loading: true, admin: null });

  useEffect(() => {
    if (location.pathname === '/login') {
      setState({ loading: false, admin: null });
      return;
    }
    platform('/me', { onUnauthorized: 'ignore' })
      .then((r) => setState({ loading: false, admin: r.admin }))
      .catch(() => setState({ loading: false, admin: null }));
    // only on first load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (location.pathname === '/login') return <Login />;
  if (state.loading) {
    return (
      <div className="fixed inset-0 flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!state.admin) return <Navigate to="/login" replace />;

  return (
    <Shell admin={state.admin}>
      <AdminIdleTimeout />
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/organizations" element={<Organizations />} />
        <Route path="/organizations/:id" element={<OrganizationDetail />} />
        <Route path="/people" element={<People />} />
        <Route path="/audit" element={<AuditLog />} />
        <Route path="/admins" element={<SuperAdmins me={state.admin} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  );
}

export { api };
