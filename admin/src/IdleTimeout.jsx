import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import { api, signOut, toLogin } from './api';

/**
 * Same 15-minute rule as the website, for the super admin panel. The server keeps its own clock
 * and ends the session on its side too; this is the friendly warning.
 */
const EVENTS = ['mousemove', 'mousedown', 'keydown', 'wheel', 'scroll', 'touchstart', 'pointerdown'];
const KEY = 'mm_admin_last_activity';
const PING_KEY = 'mm_admin_last_ping';

const read = (k) => Number(localStorage.getItem(k)) || 0;

export default function AdminIdleTimeout() {
  const [idleMs, setIdleMs] = useState(15 * 60_000);
  const [left, setLeft] = useState(null);
  const lastLocal = useRef(Date.now());
  const throttle = useRef(0);
  const done = useRef(false);

  const ping = useCallback(async () => {
    localStorage.setItem(PING_KEY, String(Date.now()));
    try {
      const r = await api('/admin-session/ping', { method: 'POST', onUnauthorized: 'ignore' });
      if (r?.idle_minutes) setIdleMs(r.idle_minutes * 60_000);
    } catch (e) {
      if (e.status === 401) toLogin('timeout');
    }
  }, []);

  const active = useCallback(() => {
    const now = Date.now();
    if (now - throttle.current < 2000) return;
    throttle.current = now;
    lastLocal.current = now;
    localStorage.setItem(KEY, String(now));
    setLeft(null);
    if (now - read(PING_KEY) > 60_000) ping();
  }, [ping]);

  useEffect(() => {
    lastLocal.current = Date.now();
    localStorage.setItem(KEY, String(Date.now()));
    ping();
    for (const e of EVENTS) window.addEventListener(e, active, { capture: true, passive: true });
    const t = setInterval(() => {
      if (done.current) return;
      const remaining = idleMs - (Date.now() - Math.max(lastLocal.current, read(KEY)));
      if (remaining <= 0) {
        done.current = true;
        signOut('timeout');
      } else setLeft(remaining <= 60_000 ? Math.ceil(remaining / 1000) : null);
    }, 1000);
    return () => {
      for (const e of EVENTS) window.removeEventListener(e, active, { capture: true });
      clearInterval(t);
    };
  }, [idleMs, active, ping]);

  if (left === null) return null;
  return (
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Are you still there?</AlertDialogTitle>
          <AlertDialogDescription>
            You will be signed out in <strong>{left}</strong> seconds because there has been no activity.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => { done.current = true; signOut(); }}>Sign out now</AlertDialogCancel>
          <AlertDialogAction autoFocus onClick={() => { throttle.current = 0; localStorage.setItem(PING_KEY, '0'); active(); }}>
            Stay signed in
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
