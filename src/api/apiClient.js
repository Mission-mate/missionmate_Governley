/**
 * Talks to our own API on the same address (/api/…). There are no tokens in the browser:
 * the session lives in an HttpOnly cookie the browser sends by itself.
 *
 * Every request that changes something carries the X-MM-CSRF header (the server refuses it
 * otherwise), and every organisation request carries X-MM-Org = the organisation open in
 * THIS browser tab (the server checks the person is a member, on every request).
 */
import { Base44Error } from '@b44/entities.js';

const ORG_KEY = 'mm_current_org';

export function getCurrentOrg() {
  try {
    const raw = sessionStorage.getItem(ORG_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setCurrentOrg(org) {
  try {
    if (org) sessionStorage.setItem(ORG_KEY, JSON.stringify({ id: org.id, name: org.name, slug: org.slug, role: org.role }));
    else sessionStorage.removeItem(ORG_KEY);
  } catch {
    /* private mode */
  }
}

/** /join/<org-short-name> — the public membership form of one organisation. */
export function publicOrgSlug() {
  if (typeof window === 'undefined') return null;
  const m = window.location.pathname.match(/^\/join\/([a-z0-9-]{1,40})\/?$/);
  return m ? m[1] : null;
}

let redirecting = false;

/** Session over (15 minutes without activity, signed out elsewhere, …): back to the sign-in page. */
export function goToLogin(reason) {
  if (redirecting || typeof window === 'undefined') return;
  redirecting = true;
  setCurrentOrg(null);
  const params = new URLSearchParams();
  if (reason) params.set('reason', reason);
  const here = window.location.pathname + window.location.search;
  if (here && here !== '/' && !here.startsWith('/login') && !here.startsWith('/select-organization')) params.set('next', here);
  window.location.assign(`/login${params.toString() ? `?${params}` : ''}`);
}

/**
 * fetch with our conventions. Returns parsed JSON (or text). Throws a Base44Error on failure,
 * shaped like the old SDK errors (status, data, response) so existing screens handle it.
 */
export async function api(path, { method = 'GET', body, org = true, raw = false, headers = {}, onUnauthorized = 'redirect' } = {}) {
  const h = { ...headers };
  if (method !== 'GET') h['X-MM-CSRF'] = '1';
  const current = getCurrentOrg();
  if (org && current?.id) h['X-MM-Org'] = current.id;
  let payload = body;
  if (body !== undefined && !(body instanceof FormData)) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers: h, body: payload, credentials: 'same-origin', cache: 'no-store' });
  } catch (e) {
    throw Object.assign(new Base44Error(`Network error: ${e.message}`, 0, 'NETWORK', {}), { response: undefined });
  }
  if (raw) return res;
  const text = await res.text();
  let data = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* plain text */
  }
  if (!res.ok) {
    if (res.status === 401 && onUnauthorized === 'redirect' && path !== '/session') {
      goToLogin(data?.error === 'session_expired' ? 'timeout' : 'signed_out');
    }
    const message = (data && (data.message || data.error)) || `Request failed with status code ${res.status}`;
    throw new Base44Error(message, res.status, data?.error || data?.code, data && typeof data === 'object' ? data : { message });
  }
  return data;
}
