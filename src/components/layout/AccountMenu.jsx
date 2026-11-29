import React from 'react';
import { Link } from 'react-router-dom';
import { SlidersHorizontal, Power, Building2, Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/lib/AuthContext';
import { cn } from '@/lib/utils';

const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', user: 'Member', guest: 'Guest' };

const PROFILE_PATH = '/settings?tab=my-profile';
const ROW = 'group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium cursor-pointer transition-colors focus:bg-composer data-[highlighted]:bg-composer';
const CIRCLE = 'flex h-9 w-9 shrink-0 items-center justify-center rounded-full border bg-popover';
const AVATAR = 'bg-amber-100 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300';

/**
 * Header account menu: profile, Settings, Sign out, then the person's other organisations.
 * Clicking another organisation opens it (nothing from the current one stays loaded).
 */
export default function AccountMenu({ user, initials }) {
  const { organizations, currentOrg, openOrganization, logout } = useAuth();
  const [switching, setSwitching] = React.useState(null);
  const name = user?.full_name || 'User';
  const others = organizations.filter((o) => o.id !== currentOrg?.id);
  const switchTo = async (org) => {
    setSwitching(org.id);
    try {
      await openOrganization(org, '/');
    } catch {
      setSwitching(null);
    }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="h-8 w-8 ml-1 rounded-full">
          <Avatar className="h-7 w-7">
            <AvatarFallback className={cn(AVATAR, 'text-xs font-medium')}>
              {initials}
            </AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={8}
        className="w-64 rounded-2xl border-border/70 bg-popover p-1.5 shadow-[0_12px_32px_-8px_rgba(14,16,20,0.18)] dark:shadow-[0_12px_32px_-8px_rgba(0,0,0,0.6)]"
      >
        <DropdownMenuItem asChild className={ROW}>
          <Link to={PROFILE_PATH}>
            <span className="relative shrink-0">
              <Avatar className="h-10 w-10">
                <AvatarFallback className={cn(AVATAR, 'text-sm font-semibold')}>{initials}</AvatarFallback>
              </Avatar>
              <span className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2 ring-popover" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-foreground">{name}</span>
              {user?.email && <span className="block truncate text-xs font-normal text-muted-foreground">{user.email}</span>}
            </span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator className="mx-2 my-1.5" />
        <DropdownMenuItem asChild className={ROW}>
          <Link to={PROFILE_PATH}>
            <span className={cn(CIRCLE, 'border-border text-foreground/80')}>
              <SlidersHorizontal className="w-4 h-4" strokeWidth={1.75} />
            </span>
            Settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem
          className={cn(ROW, 'text-destructive focus:text-destructive focus:bg-destructive/10 data-[highlighted]:bg-destructive/10')}
          onClick={() => logout()}
        >
          <span className={cn(CIRCLE, 'border-destructive/40 text-destructive')}>
            <Power className="w-4 h-4" strokeWidth={1.75} />
          </span>
          Sign out
        </DropdownMenuItem>
        {currentOrg && (
          <>
            <DropdownMenuSeparator className="mx-2 my-1.5" />
            <DropdownMenuLabel className="px-3 pt-1 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Organisations
            </DropdownMenuLabel>
            <div className={cn(ROW, 'cursor-default')} aria-current="true">
              <span className={cn(CIRCLE, 'border-primary/40 text-primary')}>
                <Building2 className="w-4 h-4" strokeWidth={1.75} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-foreground">{currentOrg.name}</span>
                <span className="block text-xs font-normal text-muted-foreground">{ROLE_LABEL[currentOrg.role] || currentOrg.role} · current</span>
              </span>
              <Check className="w-4 h-4 text-primary" />
            </div>
            {others.map((org) => (
              <DropdownMenuItem
                key={org.id}
                className={ROW}
                disabled={!!switching}
                onSelect={(e) => {
                  e.preventDefault();
                  switchTo(org);
                }}
              >
                <span className={cn(CIRCLE, 'border-border text-foreground/70')}>
                  {switching === org.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Building2 className="w-4 h-4" strokeWidth={1.75} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-foreground">{org.name}</span>
                  <span className="block text-xs font-normal text-muted-foreground">{ROLE_LABEL[org.role] || org.role}</span>
                </span>
              </DropdownMenuItem>
            ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}