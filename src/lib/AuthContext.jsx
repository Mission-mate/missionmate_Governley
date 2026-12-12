import React, { createContext, useState, useContext, useEffect, useCallback } from 'react';
import { base44, getCurrentOrg, setCurrentOrg } from '@/api/base44Client';
import { api } from '@/api/apiClient';
import { queryClientInstance } from '@/lib/query-client';

const AuthContext = createContext();

const PICKER = '/select-organization';
const onPicker = () => typeof window !== 'undefined' && window.location.pathname.startsWith(PICKER);

/** Reads ?open=<organisation id> once and removes it from the address bar. */
function takeOpenParam() {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const id = url.searchParams.get('open');
  if (!id) return null;
  url.searchParams.delete('open');
  window.history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
  return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}
const openedKey = (orgId) => `mm_opened:${orgId}`;

/**
 * Sign-in state for the whole app.
 *
 *  account        the platform account { user: { id, email, full_name }, organizations, last_org_id }
 *  currentOrg     the organisation open in this browser tab (each tab can have its own)
 *  user           the person's team-member record in currentOrg (same shape as before: role, status, …)
 *
 * Values the rest of the app already used (user, isAuthenticated, isLoadingAuth, authError, logout, …)
 * keep their meaning, so existing screens are unchanged.
 */
export const AuthProvider = ({ children }) => {
  const [account, setAccount] = useState(null);
  const [currentOrg, setOrg] = useState(() => getCurrentOrg());
  const [user, setUser] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);
  const [authError, setAuthError] = useState(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [needsOrgChoice, setNeedsOrgChoice] = useState(false);

  const checkUserAuth = useCallback(async () => {
    setIsLoadingAuth(true);
    try {
      let acc;
      try {
        acc = await api('/me', { org: false, onUnauthorized: 'ignore' });
      } catch (e) {
        if (e?.status === 401) {
          setAccount(null);
          setUser(null);
          setIsAuthenticated(false);
          setAuthError(null);
          return;
        }
        throw e;
      }
      setAccount(acc);
      setIsAuthenticated(true);
      const orgs = acc.organizations || [];

      // The organisation for this tab: the one already open here, else a sensible default.
      let org = getCurrentOrg();
      if (org) org = orgs.find((o) => o.id === org.id) || null;
      // Just accepted an invitation (/?open=<id>): open that organisation.
      const openId = takeOpenParam();
      if (openId) org = orgs.find((o) => o.id === openId) || org;
      if (!org && !onPicker()) {
        if (orgs.length === 1) org = orgs[0];
        else if (acc.last_org_id) org = orgs.find((o) => o.id === acc.last_org_id) || null;
      }
      setCurrentOrg(org);
      setOrg(org);
      if (!org) {
        setUser(null);
        setNeedsOrgChoice(true);
        setAuthError(null);
        return;
      }
      setNeedsOrgChoice(false);

      // Once per tab and organisation: record last_login and turn "invited" into "active".
      if (!sessionStorage.getItem(openedKey(org.id))) {
        await api(`/orgs/${org.id}/open`, { method: 'POST', org: false });
        sessionStorage.setItem(openedKey(org.id), '1');
      }
      setUser(await base44.auth.me());
      setAuthError(null);
    } catch (error) {
      setUser(null);
      if (error?.code === 'user_not_registered' || error?.status === 403) {
        setAuthError({ type: 'user_not_registered', message: 'You do not have access to this organisation' });
      } else {
        console.error('User auth check failed:', error);
        setAuthError({ type: 'unknown', message: error?.message || 'Failed to load your account' });
      }
    } finally {
      setIsLoadingAuth(false);
      setAuthChecked(true);
    }
  }, []);

  const checkAppState = checkUserAuth;

  useEffect(() => {
    checkUserAuth();
  }, [checkUserAuth]);

  // Re-reads the signed-in user without the app-wide loading state, so the
  // current page stays mounted (e.g. after saving My Profile).
  const refreshUser = async () => {
    setUser(await base44.auth.me());
  };

  /** Opens an organisation in this tab (from the picker or the profile menu). */
  const openOrganization = async (org, next = '/') => {
    setCurrentOrg(org);
    sessionStorage.removeItem(openedKey(org.id));
    await api(`/orgs/${org.id}/open`, { method: 'POST', org: false });
    sessionStorage.setItem(openedKey(org.id), '1');
    queryClientInstance.clear(); // nothing from the previous organisation stays in memory
    const safeNext = typeof next === 'string' && next.startsWith('/') && !next.startsWith('//') ? next : '/';
    window.location.assign(safeNext);
  };

  const logout = (reason) => {
    setUser(null);
    setIsAuthenticated(false);
    queryClientInstance.clear();
    base44.auth.logout(reason);
  };

  const navigateToLogin = () => {
    base44.auth.redirectToLogin(window.location.href);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        account,
        organizations: account?.organizations || [],
        currentOrg,
        needsOrgChoice,
        isAuthenticated,
        isLoadingAuth,
        isLoadingPublicSettings: false,
        authError,
        appPublicSettings: null,
        authChecked,
        logout,
        navigateToLogin,
        checkUserAuth,
        refreshUser,
        checkAppState,
        openOrganization,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
