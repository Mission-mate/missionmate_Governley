/**
 * Sending emails (invitations: see invitations.ts and emails/invitation.ts).
 * EMAIL_PROVIDER = ses | resend | log   (log = print to the server log, for local development)
 */
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { config } from './config.ts';

let ses: SESv2Client | null = null;

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** With EMAIL_PROVIDER=log (local development and tests): the last emails, newest last. */
export const outbox: Mail[] = [];

export async function sendMail(m: Mail) {
  try {
    if (config.emailProvider === 'ses') {
      ses ??= new SESv2Client({}); // region and credentials come from the ECS task role
      await ses.send(
        new SendEmailCommand({
          FromEmailAddress: config.emailFrom,
          Destination: { ToAddresses: [m.to] },
          Content: {
            Simple: {
              Subject: { Data: m.subject, Charset: 'UTF-8' },
              Body: { Text: { Data: m.text, Charset: 'UTF-8' }, ...(m.html ? { Html: { Data: m.html, Charset: 'UTF-8' } } : {}) },
            },
          },
        }),
      );
      return true;
    }
    if (config.emailProvider === 'resend') {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY') || ''}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: config.emailFrom, to: [m.to], subject: m.subject, text: m.text, html: m.html }),
        signal: AbortSignal.timeout(10_000),
      });
      return res.ok;
    }
    console.log(`[email] to=${m.to} subject=${JSON.stringify(m.subject)}\n${m.text}`);
    outbox.push(m);
    if (outbox.length > 50) outbox.shift();
    return true;
  } catch (e) {
    console.error('[email] sending failed', (e as Error).message);
    return false;
  }
}
