import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Loader2, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { fmtDate, platform } from '../api';
import { ErrorNote, Loading, PageHeader, StatusBadge, useLoad } from '../ui';

const slugify = (s) =>
  s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
const emails = (s) => s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);

function CreateOrganization({ open, onOpenChange, onCreated }) {
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [owners, setOwners] = useState('');
  const [admins, setAdmins] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    if (!emails(owners).length) return setError(new Error('Add at least one owner email.'));
    setBusy(true);
    try {
      const res = await platform('/organizations', { method: 'POST', body: { name, slug, owners: emails(owners), admins: emails(admins) } });
      onCreated(res.organization, res.invites || []);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Create an organisation</DialogTitle>
            <DialogDescription>
              Creates the organisation with all its own tables, adds the owners and admins, and emails them an invitation.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <ErrorNote error={error} />
            <div className="space-y-1.5">
              <Label htmlFor="org-name">Name</Label>
              <Input
                id="org-name"
                required
                maxLength={120}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (!slugTouched) setSlug(slugify(e.target.value));
                }}
                placeholder="Acme Community Services"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="org-slug">Short name</Label>
              <Input
                id="org-slug"
                required
                pattern="[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?"
                title="2–40 lowercase letters, numbers or dashes"
                value={slug}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(e.target.value.toLowerCase());
                }}
                placeholder="acme"
              />
              <p className="text-xs text-muted-foreground">Used in links such as /join/{slug || 'acme'}. Cannot be changed later.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="org-owners">Owner emails</Label>
              <Input id="org-owners" value={owners} onChange={(e) => setOwners(e.target.value)} placeholder="owner@example.org" />
              <p className="text-xs text-muted-foreground">Owners can manage admins. Separate several with commas.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="org-admins">Admin emails (optional)</Label>
              <Input id="org-admins" value={admins} onChange={(e) => setAdmins(e.target.value)} placeholder="admin@example.org" />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="w-4 h-4 animate-spin" />} {busy ? 'Creating tables…' : 'Create organisation'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function Organizations() {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const { data, loading, error } = useLoad(() => platform(`/organizations?search=${encodeURIComponent(query)}`), [query]);

  return (
    <div>
      <PageHeader
        title="Organisations"
        actions={<Button onClick={() => setCreating(true)}><Plus className="w-4 h-4" /> New organisation</Button>}
      />
      <form
        className="mb-4 flex max-w-md gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(search.trim());
        }}
      >
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or short name" aria-label="Search organisations" />
        <Button type="submit" variant="outline"><Search className="w-4 h-4" /></Button>
      </form>
      <ErrorNote error={error} />
      {loading && !data ? (
        <Loading />
      ) : (
        <div className="rounded-xl border bg-white">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Organisation</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Owners</TableHead>
                <TableHead className="text-right">Members</TableHead>
                <TableHead>Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(data?.organizations || []).map((o) => (
                <TableRow key={o.id} className="cursor-pointer" onClick={() => navigate(`/organizations/${o.id}`)}>
                  <TableCell>
                    <Link to={`/organizations/${o.id}`} className="font-medium text-foreground hover:text-primary">{o.name}</Link>
                    <div className="text-xs text-muted-foreground">{o.slug}</div>
                  </TableCell>
                  <TableCell><StatusBadge status={o.status} /></TableCell>
                  <TableCell className="max-w-xs truncate text-muted-foreground">{o.owners || '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{o.members}</TableCell>
                  <TableCell className="text-muted-foreground">{fmtDate(o.created_at)}</TableCell>
                </TableRow>
              ))}
              {data?.organizations?.length === 0 && (
                <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No organisations found.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}
      <CreateOrganization open={creating} onOpenChange={setCreating} onCreated={(org, invites) => navigate(`/organizations/${org.id}`, { state: { invites } })} />
    </div>
  );
}
