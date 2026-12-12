/**
 * All settings come from environment variables (on AWS: the ECS task definition, with
 * secrets from Secrets Manager). Nothing secret is ever sent to the browser.
 */

const env = (k: string, fallback = '') => Deno.env.get(k) ?? fallback;
const num = (k: string, fallback: number) => {
  const v = Number(env(k));
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export type Realm = 'app' | 'admin';

export interface OidcSettings {
  /** e.g. https://cognito-idp.ap-southeast-2.amazonaws.com/ap-southeast-2_AbC123 */
  issuer: string;
  clientId: string;
  /** Confidential client: the secret stays on the server. */
  clientSecret: string;
  /** Where Cognito sends the person back to, e.g. https://app.example.com/api/auth/callback */
  redirectUri: string;
  /** Where to land after signing out, e.g. https://app.example.com/login */
  logoutRedirectUri: string;
  /** Cognito user pool domain, e.g. https://auth.example.com (used for /logout). */
  domain: string;
}

function oidc(prefix: string, origin: string, callbackPath: string, logoutPath: string): OidcSettings {
  return {
    issuer: env(`${prefix}_ISSUER`).replace(/\/+$/, ''),
    clientId: env(`${prefix}_CLIENT_ID`),
    clientSecret: env(`${prefix}_CLIENT_SECRET`),
    redirectUri: env(`${prefix}_REDIRECT_URI`, origin ? `${origin}${callbackPath}` : ''),
    logoutRedirectUri: env(`${prefix}_LOGOUT_REDIRECT_URI`, origin ? `${origin}${logoutPath}` : ''),
    domain: env(`${prefix}_DOMAIN`).replace(/\/+$/, ''),
  };
}

const appOrigin = env('APP_ORIGIN').replace(/\/+$/, '');
const adminOrigin = env('ADMIN_ORIGIN').replace(/\/+$/, '');

export const config = {
  port: num('PORT', 8080),
  databaseUrl: env('DATABASE_URL'),
  /** Max connections from one server task. */
  dbPoolSize: num('DB_POOL_SIZE', 10),

  appOrigin,
  adminOrigin,

  /** false only for local development over plain http://localhost */
  cookieSecure: env('COOKIE_SECURE', 'true') !== 'false',

  /** Sign out after this many minutes without user activity. */
  idleMinutes: num('SESSION_IDLE_MINUTES', 15),
  /** Sign out after this many hours even when active. */
  maxSessionHours: num('SESSION_MAX_HOURS', 12),
  /** Super admin sessions are shorter. */
  adminMaxSessionHours: num('ADMIN_SESSION_MAX_HOURS', 4),

  oidc: {
    app: oidc('OIDC_APP', appOrigin, '/api/auth/callback', '/login'),
    admin: oidc('OIDC_ADMIN', adminOrigin, '/api/admin-auth/callback', '/login'),
  } as Record<Realm, OidcSettings>,

  /** Trust X-Forwarded-For only when running behind our own load balancer / CloudFront. */
  trustProxy: env('TRUST_PROXY', 'true') !== 'false',

  /** Email sending for invitations ("log" just prints them, for local development). */
  emailProvider: env('EMAIL_PROVIDER', 'log') as 'log' | 'ses' | 'resend',
  emailFrom: env('EMAIL_FROM', 'Missionmate <no-reply@example.com>'),
  /** prod | dev | local — emails from anything but prod are marked as test emails. */
  environment: env('MM_ENV', 'local'),
};

export const cookieNames: Record<Realm, { session: string; flow: string }> = {
  // "__Host-" cookies are only accepted over https, for this exact host, path "/":
  // a cookie for app.example.com is never sent to admin.example.com and the other way round.
  app: { session: config.cookieSecure ? '__Host-mm_session' : 'mm_session', flow: config.cookieSecure ? '__Host-mm_flow' : 'mm_flow' },
  admin: { session: config.cookieSecure ? '__Host-mm_admin' : 'mm_admin', flow: config.cookieSecure ? '__Host-mm_admin_flow' : 'mm_admin_flow' },
};

export function originFor(realm: Realm) {
  return realm === 'app' ? config.appOrigin : config.adminOrigin;
}
