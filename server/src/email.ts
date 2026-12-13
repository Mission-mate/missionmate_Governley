/**
 * Sending emails (invitations: see invitations.ts and emails/invitation.ts).
 * EMAIL_PROVIDER = ses | resend | log   (log = print to the server log, for local development)
 */
import { config } from './config.ts';
import { sesSendEmail } from './aws.ts';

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
      // Signed with the ECS task role; the role may only send from the Missionmate domain.
      await sesSendEmail({ from: config.emailFrom, to: m.to, subject: m.subject, text: m.text, html: m.html });
      return true;
    }
    if (config.emailProvider === 'resend') {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY') || ''}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: config.emailFrom, to: [m.to], subject: m.subject, text: m.text, html: m.html }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
      return true;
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
