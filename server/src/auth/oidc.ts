/**
 * Sign-in with Amazon Cognito (OpenID Connect, authorization code flow with PKCE).
 *
 * The server is a "confidential client": the client secret, the code exchange and the token
 * checks all happen here. The browser never sees an access, ID or refresh token — after a
 * successful sign-in it only gets our own session cookie.
 */
import * as jose from 'jose';
import { config, OidcSettings, Realm } from '../config.ts';
import { HttpError } from '../http.ts';

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  revocation_endpoint?: string;
}

const discoveryCache = new Map<string, { at: number; doc: Discovery }>();
const jwksCache = new Map<string, ReturnType<typeof jose.createRemoteJWKSet>>();

export function settings(realm: Realm): OidcSettings {
  const s = config.oidc[realm];
  if (!s.issuer || !s.clientId || !s.clientSecret || !s.redirectUri) {
    throw new HttpError(503, 'login_not_configured', 'Sign-in is not set up yet on this server');
  }
  return s;
}

export async function discover(realm: Realm): Promise<Discovery> {
  const s = settings(realm);
  const hit = discoveryCache.get(s.issuer);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.doc;
  const res = await fetch(`${s.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new HttpError(502, 'login_unavailable', 'The sign-in service is not reachable right now');
  const doc = (await res.json()) as Discovery;
  if (doc.issuer !== s.issuer) throw new Error(`OIDC issuer mismatch: ${doc.issuer} != ${s.issuer}`);
  discoveryCache.set(s.issuer, { at: Date.now(), doc });
  return doc;
}

const b64url = (bytes: Uint8Array) => jose.base64url.encode(bytes);

export function randomToken(bytes = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256(text: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return b64url(new Uint8Array(d));
}

export async function authorizeUrl(realm: Realm, p: { state: string; nonce: string; codeVerifier: string; loginHint?: string }) {
  const s = settings(realm);
  const d = await discover(realm);
  const url = new URL(d.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', s.clientId);
  url.searchParams.set('redirect_uri', s.redirectUri);
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', p.state);
  url.searchParams.set('nonce', p.nonce);
  url.searchParams.set('code_challenge', await sha256(p.codeVerifier));
  url.searchParams.set('code_challenge_method', 'S256');
  // Always ask for the password again: an older sign-in on the Cognito page must not be re-used
  // (e.g. after the 15-minute timeout). The callback also checks auth_time to be sure.
  url.searchParams.set('prompt', 'login');
  if (p.loginHint) url.searchParams.set('login_hint', p.loginHint);
  return url.toString();
}

function basicAuth(s: OidcSettings) {
  return 'Basic ' + btoa(`${encodeURIComponent(s.clientId)}:${encodeURIComponent(s.clientSecret)}`);
}

export interface VerifiedLogin {
  subject: string;
  email: string;
  emailVerified: boolean;
  provider: string | null;
  givenName: string | null;
  familyName: string | null;
  name: string | null;
  authTime: number;
}

/** Exchanges the code, checks the ID token, and throws away the other tokens. */
export async function finishLogin(
  realm: Realm,
  p: { code: string; codeVerifier: string; nonce: string; startedAt: Date },
): Promise<VerifiedLogin> {
  const s = settings(realm);
  const d = await discover(realm);
  const res = await fetch(d.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basicAuth(s) },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: p.code,
      redirect_uri: s.redirectUri,
      code_verifier: p.codeVerifier,
      client_id: s.clientId,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new HttpError(401, 'login_failed', 'Sign-in could not be completed. Please try again.');
  const tokens = await res.json();

  let jwks = jwksCache.get(d.jwks_uri);
  if (!jwks) {
    jwks = jose.createRemoteJWKSet(new URL(d.jwks_uri), { timeoutDuration: 5000, cooldownDuration: 30_000 });
    jwksCache.set(d.jwks_uri, jwks);
  }
  let claims: jose.JWTPayload & Record<string, any>;
  try {
    ({ payload: claims } = await jose.jwtVerify(String(tokens.id_token || ''), jwks, {
      issuer: s.issuer,
      audience: s.clientId,
      algorithms: ['RS256'],
      clockTolerance: 30,
    }));
  } catch {
    throw new HttpError(401, 'login_failed', 'Sign-in could not be verified. Please try again.');
  }

  // We keep our own session, so the refresh token is not needed: revoke it straight away.
  if (tokens.refresh_token && d.revocation_endpoint) {
    fetch(d.revocation_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basicAuth(s) },
      body: new URLSearchParams({ token: tokens.refresh_token, client_id: s.clientId }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => {});
  }

  if (claims.token_use && claims.token_use !== 'id') throw new HttpError(401, 'login_failed', 'Wrong token type');
  if (claims.nonce !== p.nonce) throw new HttpError(401, 'login_failed', 'Sign-in could not be verified. Please try again.');
  const authTime = Number(claims.auth_time || 0);
  // Fresh sign-in only: the password (or Google/Microsoft) step must have happened after we
  // started this sign-in. Allow 2 minutes for clock differences.
  if (!authTime || authTime * 1000 < p.startedAt.getTime() - 120_000) {
    throw new HttpError(401, 'login_not_fresh', 'Please sign in again.');
  }
  const email = String(claims.email || '').trim().toLowerCase();
  if (!email) throw new HttpError(401, 'no_email', 'Your sign-in did not include an email address.');
  const identities = Array.isArray(claims.identities) ? claims.identities : [];
  const provider = identities[0]?.providerName ? String(identities[0].providerName) : null;
  return {
    subject: String(claims.sub),
    email,
    emailVerified: claims.email_verified === true || claims.email_verified === 'true',
    provider,
    givenName: claims.given_name ? String(claims.given_name).slice(0, 100) : null,
    familyName: claims.family_name ? String(claims.family_name).slice(0, 100) : null,
    name: claims.name ? String(claims.name).slice(0, 200) : null,
    authTime,
  };
}

/** Cognito's own sign-out page (clears its session cookie), which then comes back to our login page. */
export function logoutUrl(realm: Realm) {
  const s = config.oidc[realm];
  if (!s.domain || !s.clientId) return s.logoutRedirectUri || '/login';
  const url = new URL(`${s.domain}/logout`);
  url.searchParams.set('client_id', s.clientId);
  url.searchParams.set('logout_uri', s.logoutRedirectUri);
  return url.toString();
}

/** Identity providers whose email addresses we trust even without an email_verified claim. */
export function trustedEmailProvider(provider: string | null) {
  if (!provider) return false;
  const list = (Deno.env.get('TRUSTED_EMAIL_IDPS') || 'Google').split(',').map((x) => x.trim()).filter(Boolean);
  return list.includes(provider);
}
