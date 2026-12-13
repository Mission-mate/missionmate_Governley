/**
 * Minimal AWS request signing (Signature Version 4) with the Web Crypto API — no AWS SDK.
 *
 * Why not the AWS SDK: under Deno it asks for system permissions (operating system version,
 * system certificate store) that the API deliberately does not have, so sending email failed.
 * This file needs nothing but network and environment access.
 *
 * Credentials: AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (local), otherwise the ECS task role
 * (the container credentials endpoint), cached until 5 minutes before they expire.
 */
const enc = new TextEncoder();

async function sha256Hex(data: string) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(data)));
}
async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, data: string) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return await crypto.subtle.sign('HMAC', k, enc.encode(data));
}
function toHex(buf: ArrayBuffer) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const encodePath = (p: string) => p.split('/').map((s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  expiration?: number;
}

/** Signs a request. Returns the headers to send (the given ones plus host, x-amz-date, Authorization…). */
export async function signRequest(p: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  service: string;
  region: string;
  credentials: AwsCredentials;
  now?: Date;
}) {
  const url = new URL(p.url);
  const now = p.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(p.headers || {})) headers[k.toLowerCase()] = v.trim();
  headers['host'] = url.host;
  headers['x-amz-date'] = amzDate;
  if (p.credentials.sessionToken) headers['x-amz-security-token'] = p.credentials.sessionToken;

  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(';');
  const canonicalHeaders = names.map((n) => `${n}:${headers[n].replace(/\s+/g, ' ')}\n`).join('');
  const query = [...url.searchParams.entries()]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonicalRequest = [
    p.method.toUpperCase(),
    encodePath(url.pathname || '/'),
    query,
    canonicalHeaders,
    signedHeaders,
    await sha256Hex(p.body ?? ''),
  ].join('\n');
  const scope = `${date}/${p.region}/${p.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join('\n');
  let key: ArrayBuffer = await hmac(enc.encode(`AWS4${p.credentials.secretAccessKey}`), date);
  key = await hmac(key, p.region);
  key = await hmac(key, p.service);
  key = await hmac(key, 'aws4_request');
  const signature = toHex(await hmac(key, stringToSign));
  headers['authorization'] =
    `AWS4-HMAC-SHA256 Credential=${p.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return headers;
}

let cached: AwsCredentials | null = null;

export async function awsCredentials(): Promise<AwsCredentials> {
  const id = Deno.env.get('AWS_ACCESS_KEY_ID');
  const secret = Deno.env.get('AWS_SECRET_ACCESS_KEY');
  if (id && secret) return { accessKeyId: id, secretAccessKey: secret, sessionToken: Deno.env.get('AWS_SESSION_TOKEN') || undefined };
  if (cached && (!cached.expiration || cached.expiration - Date.now() > 5 * 60_000)) return cached;
  const rel = Deno.env.get('AWS_CONTAINER_CREDENTIALS_RELATIVE_URI');
  const full = Deno.env.get('AWS_CONTAINER_CREDENTIALS_FULL_URI');
  const url = rel ? `http://169.254.170.2${rel}` : full;
  if (!url) throw new Error('No AWS credentials: set AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY or run with an ECS task role');
  const headers: Record<string, string> = {};
  const token = Deno.env.get('AWS_CONTAINER_AUTHORIZATION_TOKEN');
  if (token) headers['Authorization'] = token;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new Error(`AWS credentials endpoint answered ${res.status}`);
  const j = await res.json();
  cached = { accessKeyId: j.AccessKeyId, secretAccessKey: j.SecretAccessKey, sessionToken: j.Token, expiration: j.Expiration ? Date.parse(j.Expiration) : undefined };
  return cached;
}

/** Amazon SES v2 SendEmail. Throws with SES's own error text when it refuses. */
export async function sesSendEmail(m: { from: string; to: string; subject: string; text: string; html?: string }) {
  const region = Deno.env.get('AWS_REGION') || Deno.env.get('AWS_DEFAULT_REGION') || 'ap-southeast-2';
  const endpoint = (Deno.env.get('SES_ENDPOINT') || `https://email.${region}.amazonaws.com`).replace(/\/$/, '');
  const url = `${endpoint}/v2/email/outbound-emails`;
  const body = JSON.stringify({
    FromEmailAddress: m.from,
    Destination: { ToAddresses: [m.to] },
    Content: {
      Simple: {
        Subject: { Data: m.subject, Charset: 'UTF-8' },
        Body: { Text: { Data: m.text, Charset: 'UTF-8' }, ...(m.html ? { Html: { Data: m.html, Charset: 'UTF-8' } } : {}) },
      },
    },
  });
  const headers = await signRequest({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json' },
    body,
    service: 'ses',
    region,
    credentials: await awsCredentials(),
  });
  delete headers['host']; // fetch sets it
  const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`SES ${res.status}: ${text.slice(0, 300)}`);
  return (JSON.parse(text || '{}') as { MessageId?: string }).MessageId;
}
