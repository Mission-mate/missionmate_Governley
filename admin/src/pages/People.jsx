import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { fmtAgo, platform } from '../api';
import { ErrorNote, Loading, PageHeader, RoleBadge, StatusBadge } from '../ui';

/** Find a person by email or name and see every organisation they are in. */
export default function People() {
  const [search, setSearch] = useState('');
  const [state, setState] = useState({ loading: false, people: null, error: null });

  const find = async (e) => {
    e?.preventDefault();
    setState({ loading: true, people: null, error: null });
    try {
      const r = await platform(`/people?search=${encodeURIComponent(search.trim())}`);
      setState({ loading: false, people: r.people, error: null });
    } catch (error) {
      setState({ loading: false, people: null, error });
    }
  };

  const setStatus = async (p, status) => {
    try {
      await platform(`/people/${p.id}`, { method: 'PATCH', body: { status } });
      await find();
    } catch (error) {
      setState((s) => ({ ...s, error }));
    }
  };

  return (
    <div>
      <PageHeader title="People" subtitle="One email = one account, in any number of organisations." />
      <form onSubmit={find} className="mb-4 flex max-w-md gap-2">
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Email or name (at least 2 letters)" aria-label="Search people" />
        <Button type="submit" variant="outline"><Search className="w-4 h-4" /> Search</Button>
      </form>
      <ErrorNote error={state.error} />
      {state.loading && <Loading />}
      {state.people && (
        <div className="rounded-xl border bg-white">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Person</TableHead>
                <TableHead>Organisations</TableHead>
                <TableHead>Last seen</TableHead>
                <TableHead>Account</TableHead>
                <TableHead className="text-right" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {state.people.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    <div className="font-medium text-foreground">{p.full_name || p.email}</div>
                    {p.full_name && <div className="text-xs text-muted-foreground">{p.email}</div>}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-1">
                      {p.organizations.length === 0 && <span className="text-muted-foreground">—</span>}
                      {p.organizations.map((o) => (
                        <div key={o.org_id} className="flex items-center gap-2">
                          <Link to={`/organizations/${o.org_id}`} className="hover:text-primary">{o.org_name}</Link>
                          <RoleBadge role={o.role} />
                          {o.status !== 'active' && <StatusBadge status={o.status} />}
                        </div>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{fmtAgo(p.last_seen_at)}</TableCell>
                  <TableCell><StatusBadge status={p.status} /></TableCell>
                  <TableCell className="text-right">
                    {p.status === 'active' ? (
                      <Button size="sm" variant="outline" className="text-destructive" onClick={() => setStatus(p, 'disabled')}>
                        Disable account
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => setStatus(p, 'active')}>Enable account</Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {state.people.length === 0 && (
                <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">Nobody found.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}
      <p className="mt-4 text-xs text-muted-foreground">Disabling an account signs the person out everywhere immediately and blocks every organisation.</p>
    </div>
  );
}
