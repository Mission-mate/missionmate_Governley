/**
 * Email through Amazon SES without the AWS SDK: request signing matches AWS's test vector, the
 * ECS task-role credentials are fetched and cached, and SES errors are reported.
 */
import { assert, assertEquals, assertMatch, assertRejects } from './assert.ts';
import { awsCredentials, sesSendEmail, signRequest } from '../src/aws.ts';

Deno.test('SigV4 signing matches the AWS test suite (get-vanilla)', async () => {
  const h = await signRequest({
    method: 'GET',
    url: 'https://example.amazonaws.com/',
    service: 'service',
    region: 'us-east-1',
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
    now: new Date(Date.UTC(2015, 7, 30, 12, 36, 0)),
  });
  assertEquals(
    h.authorization,
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
  );
});

Deno.test('SES send: task-role credentials (cached), signed request, errors surfaced', async () => {
  let credCalls = 0;
  const seen: { path: string; headers: Headers; body: string }[] = [];
  let sesStatus = 200;
  const creds = Deno.serve({ port: 0, onListen() {} }, (req) => {
    credCalls++;
    assertEquals(req.headers.get('authorization'), 'task-token');
    return Response.json({ AccessKeyId: 'ASIATEST', SecretAccessKey: 'secret', Token: 'session-token', Expiration: new Date(Date.now() + 3600e3).toISOString() });
  });
  const ses = Deno.serve({ port: 0, onListen() {} }, async (req) => {
    seen.push({ path: new URL(req.url).pathname, headers: req.headers, body: await req.text() });
    return sesStatus === 200 ? Response.json({ MessageId: 'm-1' }) : Response.json({ message: 'Email address is not verified.' }, { status: sesStatus });
  });
  const saved = Object.fromEntries(['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'].map((k) => [k, Deno.env.get(k)]));
  Deno.env.delete('AWS_ACCESS_KEY_ID');
  Deno.env.delete('AWS_SECRET_ACCESS_KEY');
  Deno.env.set('AWS_CONTAINER_CREDENTIALS_FULL_URI', `http://127.0.0.1:${creds.addr.port}/creds`);
  Deno.env.set('AWS_CONTAINER_AUTHORIZATION_TOKEN', 'task-token');
  Deno.env.set('SES_ENDPOINT', `http://127.0.0.1:${ses.addr.port}`);
  Deno.env.set('AWS_REGION', 'ap-southeast-2');
  try {
    const id = await sesSendEmail({ from: 'Missionmate <no-reply@app.example.com>', to: 'a@example.com', subject: 'Hi – ü', text: 'plain', html: '<p>html</p>' });
    assertEquals(id, 'm-1');
    await sesSendEmail({ from: 'Missionmate <no-reply@app.example.com>', to: 'b@example.com', subject: 's', text: 't' });
    assertEquals(credCalls, 1); // cached until shortly before it expires
    const r = seen[0];
    assertEquals(r.path, '/v2/email/outbound-emails');
    assertEquals(r.headers.get('x-amz-security-token'), 'session-token');
    assertMatch(r.headers.get('authorization')!, /^AWS4-HMAC-SHA256 Credential=ASIATEST\/\d{8}\/ap-southeast-2\/ses\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
    const body = JSON.parse(r.body);
    assertEquals(body.Destination.ToAddresses, ['a@example.com']);
    assertEquals(body.Content.Simple.Subject.Data, 'Hi – ü');
    assertEquals(body.Content.Simple.Body.Html.Data, '<p>html</p>');
    assert(!JSON.parse(seen[1].body).Content.Simple.Body.Html);
    sesStatus = 400;
    await assertRejects(async () => {
      try {
        await sesSendEmail({ from: 'x@app.example.com', to: 'c@example.com', subject: 's', text: 't' });
      } catch (e) {
        assertMatch((e as Error).message, /^SES 400: .*not verified/);
        throw e;
      }
    });
    assert((await awsCredentials()).accessKeyId === 'ASIATEST');
  } finally {
    for (const k of ['AWS_CONTAINER_CREDENTIALS_FULL_URI', 'AWS_CONTAINER_AUTHORIZATION_TOKEN', 'SES_ENDPOINT']) Deno.env.delete(k);
    for (const [k, v] of Object.entries(saved)) if (v) Deno.env.set(k, v);
    await creds.shutdown();
    await ses.shutdown();
  }
});
