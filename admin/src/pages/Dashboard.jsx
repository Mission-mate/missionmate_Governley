import React from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { fmtAgo, platform } from '../api';
import { ErrorNote, Loading, PageHeader, StatCard, StatusBadge, useLoad } from '../ui';

export default function Dashboard() {
  const { data, loading, error, reload } = useLoad(() => platform('/stats'));

  return (
    <div>
      <PageHeader
        title="Dashboard"
        subtitle="Counts only. Organisations' own records are private and not shown here."
        actions={<Button variant="outline" size="sm" onClick={reload}><RefreshCw className="w-4 h-4" /> Refresh</Button>}
      />
      <ErrorNote error={error} />
      {loading && !data ? (
        <Loading />
      ) : data ? (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
            <StatCard label="Organisations" value={data.organizations.total} hint={`${data.organizations.active} active · ${data.organizations.suspended} suspended`} />
            <StatCard label="People" value={data.people.total} hint={`${data.people.new_this_month} new this month`} />
            <StatCard label="Online now" value={data.online_now} hint={`active in the last ${data.online_window_minutes} minutes`} />
            <StatCard label="Active (30 days)" value={data.people.active_30d} hint={`${data.organizations.new_this_month} new organisations this month`} />
          </div>
          <div className="rounded-xl border bg-white">
            <div className="px-5 py-4 border-b font-medium text-foreground">Users per organisation</div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Organisation</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Members</TableHead>
                  <TableHead className="text-right">Owners</TableHead>
                  <TableHead className="text-right">Admins</TableHead>
                  <TableHead className="text-right">Online now</TableHead>
                  <TableHead>Last activity</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.per_org.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                      No organisations yet. <Link className="text-primary hover:underline" to="/organizations">Create the first one</Link>.
                    </TableCell>
                  </TableRow>
                )}
                {data.per_org.map((o) => (
                  <TableRow key={o.id}>
                    <TableCell>
                      <Link to={`/organizations/${o.id}`} className="font-medium text-foreground hover:text-primary">{o.name}</Link>
                      <div className="text-xs text-muted-foreground">{o.slug}</div>
                    </TableCell>
                    <TableCell><StatusBadge status={o.status} /></TableCell>
                    <TableCell className="text-right tabular-nums">{o.members}</TableCell>
                    <TableCell className="text-right tabular-nums">{o.owners}</TableCell>
                    <TableCell className="text-right tabular-nums">{o.admins}</TableCell>
                    <TableCell className="text-right tabular-nums">{o.online_now}</TableCell>
                    <TableCell className="text-muted-foreground">{fmtAgo(o.last_activity)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      ) : null}
    </div>
  );
}
