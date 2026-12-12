import React, { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Loader2, Mail, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { fmtAgo, fmtDate, platform } from '../api';
import { ErrorNote, InviteResults, Loading, PageHeader, RoleBadge, StatusBadge, useLoad } from '../ui';

const ACTION_LABEL = {
  'organization.created': 'Organisation created',
  'organization.updated': 'Organisation updated',
  'organization.suspended': 'Organisation suspended',
  'organization.activated': 'Organisation activated',
  'membership.added': 'Person added',
  'membership.changed': 'Role / status changed',
  'membership.removed': 'Person removed',
};

function Confirm({ state, onClose }) {
  const [busy, setBusy] = useState(false);
  if (!state) return null;
  return (
    <AlertDialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{state.title}</AlertDialogTitle>
          <AlertDialogDescription>{state.text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            className={state.danger ? 'bg-destructive hover:bg-destructive/90' : ''}
            onClick={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await state.run();
              } finally {
                setBusy(false);
                onClose();
              }
            }}
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />} {state.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function OrganizationDetail() {
  const { id } = useParams();
  const { data, loading, error, reload } = useLoad(() => platform(`/organizations/${id}`), [id]);
  const [actionError, setActionError] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('user');
  const [adding, setAdding] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  // Invitations just created (from "Create organisation", "Add" or "Resend invite").
  const [invites, setInvites] = useState(() => location.state?.invites || null);
  const closeInvites = () => {
    setInvites(null);
    if (location.state?.invites) navigate(location.pathname, { replace: true, state: null });
  };

  const run = async (fn) => {
    setActionError(null);
    try {
      const res = await fn();
      await reload();
      return res;
    } catch (e) {
      setActionError(e);
      return null;
    }
  };

  const resend = async (m) => {
    const res = await run(() => platform(`/organizations/${id}/members/${m.id}/resend`, { method: 'POST', body: {} }));
    if (res) setInvites([{ email: m.email, role: m.role, email_sent: res.email_sent, invite_link: res.invite_link }]);
  };

  if (loading && !data) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  const org = data.organization;
  const owners = data.members.filter((m) => m.role === 'owner' && ['active', 'invited'].includes(m.status));

  const addMember = async (e) => {
    e.preventDefault();
    setAdding(true);
    const res = await run(() => platform(`/organizations/${id}/members`, { method: 'POST', body: { email, role } }));
    setAdding(false);
    if (res) {
      setInvites([{ email: res.member.email, role: res.member.role, email_sent: res.email_sent, invite_link: res.invite_link }]);
      setEmail('');
    }
  };

  return (
    <div>
      <Link to="/organizations" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="w-4 h-4" /> Organisations
      </Link>
      <PageHeader
        title={org.name}
        subtitle={<span>Short name <code className="text-xs">{org.slug}</code> · created {fmtDate(org.created_at)}{org.created_by ? ` by ${org.created_by}` : ''}</span>}
        actions={
          <>
            <StatusBadge status={org.status} />
            {org.status === 'active' ? (
              <Button
                variant="outline"
                onClick={() =>
                  setConfirm({
                    title: `Suspend ${org.name}?`,
                    text: 'Nobody will be able to open this organisation or see its data until you activate it again. Nothing is deleted.',
                    confirm: 'Suspend',
                    danger: true,
                    run: () => run(() => platform(`/organizations/${id}`, { method: 'PATCH', body: { status: 'suspended' } })),
                  })}
              >
                Suspend
              </Button>
            ) : org.status === 'suspended' ? (
              <Button onClick={() => run(() => platform(`/organizations/${id}`, { method: 'PATCH', body: { status: 'active' } }))}>Activate</Button>
            ) : null}
          </>
        }
      />
      <ErrorNote error={actionError} />

      <div className="rounded-xl border bg-white mb-6">
        <div className="px-5 py-4 border-b flex items-center justify-between">
          <div className="font-medium text-foreground">People ({data.members.length})</div>
        </div>
        <form onSubmit={addMember} className="px-5 py-4 border-b flex flex-wrap items-end gap-3 bg-slate-50/60">
          <div className="space-y-1.5 flex-1 min-w-[240px]">
            <Label htmlFor="add-email">Add a person</Label>
            <Input id="add-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.org" />
          </div>
          <div className="space-y-1.5 w-40">
            <Label>Role</Label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger aria-label="Role"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="owner">Owner</SelectItem>
                <SelectItem value="admin">Admin</SelectItem>
                <SelectItem value="user">Member</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" disabled={adding}>
            {adding ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />} Add and invite
          </Button>
        </form>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Last seen</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.members.map((m) => {
              const lastOwner = m.role === 'owner' && owners.length <= 1 && owners.some((o) => o.id === m.id);
              return (
                <TableRow key={m.id}>
                  <TableCell>
                    <div className="font-medium text-foreground">{m.full_name || m.email}</div>
                    {m.full_name && <div className="text-xs text-muted-foreground">{m.email}</div>}
                    {m.account_status === 'disabled' && <div className="text-xs text-destructive">Account disabled</div>}
                  </TableCell>
                  <TableCell>
                    <Select
                      value={m.role}
                      disabled={lastOwner}
                      onValueChange={(v) => run(() => platform(`/organizations/${id}/members/${m.id}`, { method: 'PATCH', body: { role: v } }))}
                    >
                      <SelectTrigger className="h-8 w-32" aria-label={`Role of ${m.email}`}><RoleBadge role={m.role} /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="owner">Owner</SelectItem>
                        <SelectItem value="admin">Admin</SelectItem>
                        <SelectItem value="user">Member</SelectItem>
                      </SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell><StatusBadge status={m.status} /></TableCell>
                  <TableCell className="text-muted-foreground">{fmtAgo(m.last_seen_at)}</TableCell>
                  <TableCell className="text-right space-x-2">
                    {m.status === 'invited' && org.status === 'active' && (
                      <Button size="sm" variant="outline" className="gap-1" onClick={() => resend(m)} title="Send a new invitation email (the old link stops working)">
                        <Mail className="h-3.5 w-3.5" /> Resend invite
                      </Button>
                    )}
                    {m.status === 'suspended' ? (
                      <Button size="sm" variant="outline" onClick={() => run(() => platform(`/organizations/${id}/members/${m.id}`, { method: 'PATCH', body: { status: 'active' } }))}>
                        Restore
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={lastOwner}
                        title={lastOwner ? 'An organisation must keep at least one owner' : undefined}
                        onClick={() => run(() => platform(`/organizations/${id}/members/${m.id}`, { method: 'PATCH', body: { status: 'suspended' } }))}
                      >
                        Suspend
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive hover:text-destructive"
                      disabled={lastOwner}
                      onClick={() =>
                        setConfirm({
                          title: `Remove ${m.email}?`,
                          text: `They lose access to ${org.name}. Their account and other organisations are not affected.`,
                          confirm: 'Remove',
                          danger: true,
                          run: () => run(() => platform(`/organizations/${id}/members/${m.id}`, { method: 'DELETE' })),
                        })}
                    >
                      Remove
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <div className="rounded-xl border bg-white">
        <div className="px-5 py-4 border-b font-medium text-foreground">Recent changes</div>
        <Table>
          <TableBody>
            {data.audit.map((a) => (
              <TableRow key={a.id}>
                <TableCell className="w-48 text-muted-foreground">{fmtDate(a.at)}</TableCell>
                <TableCell>{ACTION_LABEL[a.action] || a.action}</TableCell>
                <TableCell className="text-muted-foreground">{a.actor_email || a.actor_type}</TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {a.details?.role ? `role ${a.details.role}` : ''} {a.details?.status ? `· ${a.details.status}` : ''}
                </TableCell>
              </TableRow>
            ))}
            {data.audit.length === 0 && <TableRow><TableCell className="py-6 text-center text-muted-foreground">Nothing yet.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </div>
      <Confirm state={confirm} onClose={() => setConfirm(null)} />
      <InviteResults invites={invites} onClose={closeInvites} />
    </div>
  );
}
