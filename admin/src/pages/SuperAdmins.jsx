import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { fmtDate, platform } from '../api';
import { ErrorNote, Loading, PageHeader, useLoad } from '../ui';

export default function SuperAdmins({ me }) {
  const { data, loading, error, reload } = useLoad(() => platform('/super-admins'));
  const [email, setEmail] = useState('');
  const [actionError, setActionError] = useState(null);

  const add = async (e) => {
    e.preventDefault();
    setActionError(null);
    try {
      await platform('/super-admins', { method: 'POST', body: { email } });
      setEmail('');
      reload();
    } catch (err) {
      setActionError(err);
    }
  };
  const remove = async (id) => {
    setActionError(null);
    try {
      await platform(`/super-admins/${id}`, { method: 'DELETE' });
      reload();
    } catch (err) {
      setActionError(err);
    }
  };

  return (
    <div>
      <PageHeader
        title="Super admins"
        subtitle="They must also have an account in the admin sign-in pool (with MFA) using the same email."
      />
      <ErrorNote error={error || actionError} />
      <form onSubmit={add} className="mb-4 flex max-w-md gap-2">
        <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" aria-label="Super admin email" />
        <Button type="submit">Add</Button>
      </form>
      {loading && !data ? (
        <Loading />
      ) : (
        <div className="rounded-xl border bg-white">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Email</TableHead>
                <TableHead>Added</TableHead>
                <TableHead>Last sign-in</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {(data?.super_admins || []).map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="font-medium">{a.email}{a.id === me?.id && <span className="ml-2 text-xs text-muted-foreground">(you)</span>}</TableCell>
                  <TableCell className="text-muted-foreground">{fmtDate(a.created_at)}{a.created_by ? ` by ${a.created_by}` : ''}</TableCell>
                  <TableCell className="text-muted-foreground">{fmtDate(a.last_login_at)}</TableCell>
                  <TableCell className="text-right">
                    {a.id !== me?.id && (
                      <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => remove(a.id)}>Remove</Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
