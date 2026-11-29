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
import { api, goToLogin } from '@/api/apiClient';
import { useAuth } from '@/lib/AuthContext';

/**
 * Signs the person out after 15 minutes without activity (mouse, keyboard, touch, scrolling),
 * with a one-minute warning first.
 *
 * - Activity in any tab of this browser counts for all tabs (they share one session).
 * - While the person is active, the server is told at most once a minute (/api/session/ping).
 *   The server keeps its own 15-minute clock and refuses every request after it runs out, so
 *   this timer is only the friendly part: removing it would not keep anyone signed in.
 * - Data refreshing in the background is NOT activity.
 */
const EVENTS = ['mousemove', 'mousedown', 'keydown', 'wheel', 'scroll', 'touchstart', 'pointerdown'];
const ACTIVITY_KEY = 'mm_last_activity';
const PING_KEY = 'mm_last_ping';
const PING_EVERY_MS = 60_000;
const WARN_BEFORE_MS = 60_000;

const readTime = (key) => {
  try {
    return Number(localStorage.getItem(key)) || 0;
  } catch {
    return 0;
  }
};
const writeTime = (key, v) => {
  try {
    localStorage.setItem(key, String(v));
  } catch {
    /* private mode */
  }
};

export default function IdleTimeout() {
  const { isAuthenticated, logout } = useAuth();
  const [idleMs, setIdleMs] = useState(15 * 60_000);
  const [secondsLeft, setSecondsLeft] = useState(null);
  const lastLocal = useRef(Date.now());
  const lastSeen = useRef(0);
  const signingOut = useRef(false);

  const ping = useCallback(async () => {
    writeTime(PING_KEY, Date.now());
    try {
      const res = await api('/session/ping', { method: 'POST', org: false, onUnauthorized: 'ignore' });
      if (res?.idle_minutes) setIdleMs(res.idle_minutes * 60_000);
    } catch (e) {
      if (e?.status === 401) goToLogin('timeout');
    }
  }, []);

  const markActive = useCallback(() => {
    const now = Date.now();
    if (now - lastSeen.current < 2000) return; // cheap throttle for mousemove storms
    lastSeen.current = now;
    lastLocal.current = now;
    writeTime(ACTIVITY_KEY, now);
    setSecondsLeft(null);
    if (now - readTime(PING_KEY) > PING_EVERY_MS) ping();
  }, [ping]);

  useEffect(() => {
    if (!isAuthenticated) return undefined;
    const now = Date.now();
    lastLocal.current = now;
    writeTime(ACTIVITY_KEY, now);
    ping();

    for (const ev of EVENTS) window.addEventListener(ev, markActive, { capture: true, passive: true });

    const tick = setInterval(() => {
      if (signingOut.current) return;
      const last = Math.max(lastLocal.current, readTime(ACTIVITY_KEY));
      const left = idleMs - (Date.now() - last);
      if (left <= 0) {
        signingOut.current = true;
        logout('timeout');
      } else if (left <= WARN_BEFORE_MS) {
        setSecondsLeft(Math.ceil(left / 1000));
      } else {
        setSecondsLeft(null);
      }
    }, 1000);

    // Coming back to the tab: ask the server whether the session is still open.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      api('/session', { org: false, onUnauthorized: 'ignore' }).catch((e) => {
        if (e?.status === 401) goToLogin('timeout');
      });
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      for (const ev of EVENTS) window.removeEventListener(ev, markActive, { capture: true });
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isAuthenticated, idleMs, markActive, ping, logout]);

  if (!isAuthenticated || secondsLeft === null) return null;

  return (
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Are you still there?</AlertDialogTitle>
          <AlertDialogDescription>
            For your security you will be signed out in <strong>{secondsLeft}</strong> second{secondsLeft === 1 ? '' : 's'} because
            there has been no activity for a while.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            onClick={() => {
              signingOut.current = true;
              logout();
            }}
          >
            Sign out now
          </AlertDialogCancel>
          <AlertDialogAction
            autoFocus
            onClick={() => {
              lastSeen.current = 0;
              writeTime(PING_KEY, 0);
              markActive();
            }}
          >
            Stay signed in
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
