/**
 * Super admin panel → API. Same rules as the website: session in an HttpOnly cookie (a separate
 * one, for this address only), and the X-MM-CSRF header on every change.
 */
export class ApiError extends Error {
  constructor(message, status, code, data) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

let redirecting = false;
export function toLogin(reason) {
  if (redirecting) return;
  redirecting = true;
  window.location.assign(`/login${reason ? `?reason=${encodeURIComponent(reason)}` : ''}`);
}

export async function api(path, { method = 'GET', body, onUnauthorized = 'redirect' } = {}) {
  const headers = {};
  if (method !== 'GET') headers['X-MM-CSRF'] = '1';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch (e) {
    throw new ApiError(`Network error: ${e.message}`, 0, 'network');
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }
  if (!res.ok) {
    if (res.status === 401 && onUnauthorized === 'redirect') toLogin(data?.error === 'session_expired' ? 'timeout' : 'signed_out');
    throw new ApiError(data?.message || data?.error || `Request failed (${res.status})`, res.status, data?.error, data);
  }
  return data;
}

export const platform = (path, opts) => api(`/platform${path}`, opts);

export async function signOut(reason) {
  let url = '/login';
  try {
    const res = await api('/admin-auth/logout', { method: 'POST', onUnauthorized: 'ignore' });
    if (res?.logout_url) url = res.logout_url;
  } catch {
    /* already signed out */
  }
  try {
    if (reason) sessionStorage.setItem('mm_admin_logout_reason', reason);
  } catch {
    /* ignore */
  }
  window.location.assign(url);
}

export const fmtDate = (v) => (v ? new Date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const fmtAgo = (v) => {
  if (!v) return 'never';
  const s = Math.round((Date.now() - new Date(v).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};
