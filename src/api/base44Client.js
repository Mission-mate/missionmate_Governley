/**
 * Drop-in replacement for the Base44 SDK client, now talking to the Missionmate API on AWS.
 *
 * Every screen imports `base44` from here exactly as before:
 *   base44.entities.<Name>.*          -> POST /api/entities/<Name>/<method>   (current organisation)
 *   base44.auth.*                     -> /api/auth/* (Cognito sign-in page) and /api/org/me
 *   base44.functions.invoke(name, …)  -> POST /api/functions/<name>           (current organisation)
 *   base44.integrations.Core.*        -> server functions (files move to S3 in the next step)
 *   base44.users.inviteUser(…)        -> adminUsers function (adds the person to this organisation)
 *
 * Sign-in, registration and password reset happen on the Cognito sign-in page. This app never
 * handles passwords.
 */
import { Base44Error, normalizeRecord } from '@b44/entities.js';
import { SCHEMA } from '@b44/schema.generated.js';
import { api, getCurrentOrg, goToLogin, publicOrgSlug, setCurrentOrg } from './apiClient';

export { getCurrentOrg, setCurrentOrg };

// ---------------------------------------------------------------------------- functions

/**
 * Same result shape as the Base44 SDK (axios): resolves { data, status, headers };
 * on an error status it throws an error with .response = { status, data }.
 */
async function invoke(name, payload = {}) {
  if (typeof payload === 'string') {
    throw new Error(`Function ${name} must receive an object with named parameters, received: ${payload}`);
  }
  let body;
  const hasFile = payload && Object.values(payload).some((v) => typeof File !== 'undefined' && v instanceof File);
  if (payload instanceof FormData || hasFile) {
    body = payload instanceof FormData ? payload : new FormData();
    if (!(payload instanceof FormData)) {
      for (const [k, v] of Object.entries(payload)) {
        if (v instanceof File) body.append(k, v, v.name);
        else if (v !== null && typeof v === 'object') body.append(k, JSON.stringify(v));
        else if (v !== undefined) body.append(k, v);
      }
    }
  } else body = payload ?? {};

  // On /join/<org> the organisation is the one in the address, never the one open in this tab.
  const slug = publicOrgSlug();
  const path = slug ? `/public/${slug}/functions/${encodeURIComponent(name)}` : `/functions/${encodeURIComponent(name)}`;
  const res = await api(path, { method: 'POST', body, raw: true, org: !slug });
  const text = await res.text();
  let data = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* plain text response */
  }
  if (!res.ok) {
    if (res.status === 401 && !slug) goToLogin('timeout');
    throw Object.assign(new Error(`Request failed with status code ${res.status}`), {
      status: res.status,
      data,
      response: { status: res.status, data, headers: res.headers },
    });
  }
  return { data, status: res.status, headers: res.headers };
}

// ---------------------------------------------------------------------------- entities

/** RegExp values cannot be sent as JSON: turn { $regex: /x/i } into { $regex: 'x', $options: 'i' }. */
function serialise(value) {
  if (value instanceof RegExp) return value.source;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(serialise);
  if (value && typeof value === 'object' && !(typeof File !== 'undefined' && value instanceof File)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '$regex' && v instanceof RegExp) {
        out.$regex = v.source;
        if (v.flags && !('$options' in value)) out.$options = v.flags.replace(/[^imsx]/g, '');
      } else out[k] = serialise(v);
    }
    return out;
  }
  return value;
}

const METHODS = ['list', 'filter', 'get', 'create', 'bulkCreate', 'update', 'bulkUpdate', 'delete', 'deleteMany', 'updateMany', 'count', 'aggregate', 'upsert'];

function entityHandler(name) {
  const h = {};
  for (const method of METHODS) {
    h[method] = async (...args) => {
      const res = await api(`/entities/${encodeURIComponent(name)}/${method}`, { method: 'POST', body: { args: serialise(args) } });
      return res?.data ?? null;
    };
  }
  // Live updates come back in the next step (AWS AppSync). Until then screens refresh on their own.
  h.subscribe = () => () => {};
  h.importEntities = async () => {
    throw new Base44Error('importEntities is not available', 501, 'NOT_SUPPORTED', {});
  };
  return h;
}

const entityCache = new Map();
const entities = new Proxy(
  {},
  {
    get(_t, name) {
      if (typeof name !== 'string' || name === 'then' || name.startsWith('_')) return undefined;
      if (!SCHEMA[name]) throw new Error(`Unknown entity "${name}". Add schema/entities/${name}.jsonc and run npm run db:generate.`);
      if (!entityCache.has(name)) entityCache.set(name, entityHandler(name));
      return entityCache.get(name);
    },
    has: (_t, name) => typeof name === 'string' && name in SCHEMA,
    ownKeys: () => Object.keys(SCHEMA),
    getOwnPropertyDescriptor: (_t, name) => (name in SCHEMA ? { enumerable: true, configurable: true } : undefined),
  },
);

// ---------------------------------------------------------------------------- auth

const notHere = (what) =>
  new Base44Error(`${what} now happens on the Missionmate sign-in page.`, 400, 'USE_SIGN_IN_PAGE', { message: what });

/** Starts sign-in on the Cognito page. `next` = where to go afterwards (a path in this app). */
export function startSignIn(next = '/', loginHint) {
  const target = `/select-organization${next && next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`;
  const params = new URLSearchParams({ return_to: target });
  if (loginHint) params.set('login_hint', loginHint);
  window.location.assign(`/api/auth/login?${params}`);
}

const auth = {
  /** The signed-in person's team-member record in the current organisation (like Base44 auth.me()). */
  async me() {
    if (!getCurrentOrg()) {
      throw new Base44Error('Choose an organisation first', 409, 'no_org', { extra_data: { reason: 'no_org' } });
    }
    const data = await api('/org/me');
    return normalizeRecord(data);
  },

  /** The platform account (email, name) and the organisations this person can open. */
  async account() {
    return api('/me', { org: false });
  },

  async isAuthenticated() {
    try {
      await api('/session', { org: false, onUnauthorized: 'ignore' });
      return true;
    } catch {
      return false;
    }
  },

  async updateMe(patch) {
    const me = await auth.me();
    return entities.User.update(me.id, patch);
  },

  async loginViaEmailPassword() {
    startSignIn('/');
  },
  async loginWithProvider(_provider, fromUrl = '/') {
    startSignIn(fromUrl || '/');
  },
  async register() {
    throw notHere('Creating an account');
  },
  async verifyOtp() {
    throw notHere('Email verification');
  },
  async resendOtp() {
    throw notHere('Email verification');
  },
  async resetPasswordRequest() {
    throw notHere('Password reset');
  },
  async resetPassword() {
    throw notHere('Password reset');
  },

  /** Ends the session on the server, then signs out of the Cognito page too. */
  async logout(reason) {
    let url = '/login';
    try {
      const res = await api('/auth/logout', { method: 'POST', org: false, onUnauthorized: 'ignore' });
      if (res?.logout_url) url = res.logout_url;
    } catch {
      /* already signed out */
    }
    setCurrentOrg(null);
    try {
      if (reason) sessionStorage.setItem('mm_logout_reason', reason);
    } catch {
      /* ignore */
    }
    if (typeof window !== 'undefined') window.location.assign(url);
  },

  redirectToLogin(fromUrl) {
    if (typeof window === 'undefined') return;
    let next = '/';
    try {
      const u = new URL(fromUrl || window.location.href, window.location.origin);
      next = u.origin === window.location.origin ? u.pathname + u.search : '/';
    } catch {
      /* default */
    }
    window.location.assign(`/login${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`);
  },

  setToken() {},
};

// ---------------------------------------------------------------------------- storage + AI

const filesNotYet = () =>
  new Base44Error('File uploads are being moved to the new storage and are not available yet.', 503, 'FILES_NOT_READY', {});

/** "private-files/uploads/…" -> { bucket, path } */
export function parseFileUri(uri) {
  const clean = String(uri || '').replace(/^\/+/, '');
  const i = clean.indexOf('/');
  return { bucket: clean.slice(0, i), path: clean.slice(i + 1) };
}

const Core = {
  async UploadFile() {
    throw filesNotYet();
  },
  async UploadPrivateFile() {
    throw filesNotYet();
  },
  async CreateFileSignedUrl() {
    throw filesNotYet();
  },
  /** AI call through the invokeLLM server function. Returns text, or an object when response_json_schema is given. */
  async InvokeLLM(params) {
    const res = await invoke('invokeLLM', params);
    return res.data?.result;
  },
  async SendEmail() {
    throw new Base44Error('Emails are sent from server functions, not from the browser', 400, 'NOT_SUPPORTED', {});
  },
};

// ---------------------------------------------------------------------------- export

export const base44 = {
  entities,
  auth,
  functions: { invoke },
  integrations: { Core },
  users: {
    /** Adds the person to the current organisation and emails them. profile: optional { first_name, last_name }. */
    async inviteUser(email, role = 'user', profile = {}) {
      const res = await invoke('adminUsers', { action: 'invite', email, role, ...profile });
      return res.data;
    },
  },
  appLogs: { async logUserInApp() {} },
  analytics: { track() {} },
};

export default base44;
