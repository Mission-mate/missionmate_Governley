/**
 * A tiny OpenID Connect provider for tests only (stands in for Cognito). Never used by the app.
 */
import * as jose from 'jose';

export interface FakeLogin {
  sub: string;
  email: string;
  email_verified?: boolean | string;
  auth_time?: number;
  identities?: unknown;
  given_name?: string;
}

export async function startFakeIdp(clientId: string, clientSecret: string) {
  const { publicKey, privateKey } = await jose.generateKeyPair('RS256');
  const jwk = { ...(await jose.exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, FakeLogin & { nonce: string }>();
  const revoked: string[] = [];
  let issuer = '';

  const server = Deno.serve({ port: 0, hostname: '127.0.0.1', onListen() {} }, async (req) => {
    const url = new URL(req.url);
    if (url.pathname === '/.well-known/openid-configuration') {
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/oauth2/authorize`,
        token_endpoint: `${issuer}/oauth2/token`,
        jwks_uri: `${issuer}/jwks`,
        revocation_endpoint: `${issuer}/oauth2/revoke`,
      });
    }
    if (url.pathname === '/jwks') return Response.json({ keys: [jwk] });
    if (url.pathname === '/oauth2/revoke') {
      revoked.push(new URLSearchParams(await req.text()).get('token') || '');
      return new Response('');
    }
    if (url.pathname === '/oauth2/token') {
      const auth = req.headers.get('authorization') || '';
      if (auth !== 'Basic ' + btoa(`${clientId}:${clientSecret}`)) return Response.json({ error: 'invalid_client' }, { status: 401 });
      const form = new URLSearchParams(await req.text());
      const login = codes.get(form.get('code') || '');
      codes.delete(form.get('code') || '');
      if (!login) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      const idToken = await new jose.SignJWT({
        email: login.email,
        email_verified: login.email_verified ?? true,
        nonce: login.nonce,
        auth_time: login.auth_time ?? Math.floor(Date.now() / 1000),
        token_use: 'id',
        ...(login.identities ? { identities: login.identities } : {}),
        ...(login.given_name ? { given_name: login.given_name } : {}),
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(issuer)
        .setAudience(clientId)
        .setSubject(login.sub)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
      return Response.json({ id_token: idToken, access_token: 'a', refresh_token: `r-${login.sub}`, token_type: 'Bearer' });
    }
    return new Response('not found', { status: 404 });
  });
  issuer = `http://127.0.0.1:${server.addr.port}`;

  return {
    issuer,
    revoked,
    /** What Cognito would do after the person signs in: hand out a code for this login. */
    issueCode(login: FakeLogin, nonce: string) {
      const code = crypto.randomUUID();
      codes.set(code, { ...login, nonce });
      return code;
    },
    async stop() {
      await server.shutdown();
    },
  };
}
