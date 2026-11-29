import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { fmtDate, platform } from '../api';
import { ErrorNote, Loading, PageHeader, useLoad } from '../ui';

/** Every change made in the panel and every membership change in any organisation. */
export default function AuditLog() {
  const [rows, setRows] = useState([]);
  const [more, setMore] = useState(true);
  const { loading, error } = useLoad(async () => {
    const r = await platform('/audit?limit=100');
    setRows(r.audit);
    setMore(r.audit.length === 100);
    return r;
  });

  const loadMore = async () => {
    const last = rows[rows.length - 1];
    const r = await platform(`/audit?limit=100&before=${last.id}`);
    setRows((x) => [...x, ...r.audit]);
    setMore(r.audit.length === 100);
  };

  return (
    <div>
      <PageHeader title="Audit log" subtitle="Who did what, and when. Entries cannot be edited." />
      <ErrorNote error={error} />
      {loading && !rows.length ? (
        <Loading />
      ) : (
        <div className="rounded-xl border bg-white">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Organisation</TableHead>
                <TableHead>Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{fmtDate(a.at)}</TableCell>
                  <TableCell>{a.actor_email || a.actor_type}</TableCell>
                  <TableCell><code className="text-xs">{a.action}</code></TableCell>
                  <TableCell>{a.org_name || '—'}</TableCell>
                  <TableCell className="max-w-md truncate text-xs text-muted-foreground" title={JSON.stringify(a.details)}>
                    {a.target ? `${a.target} ` : ''}
                    {Object.entries(a.details || {}).filter(([k]) => !['tenant_files', 'ms'].includes(k)).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join(' · ')}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {more && rows.length > 0 && <Button variant="outline" className="mt-4" onClick={loadMore}>Load older entries</Button>}
    </div>
  );
}
