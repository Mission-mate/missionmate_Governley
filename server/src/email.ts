/**
 * Sending emails (invitations from the super admin panel / Team Management).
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

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));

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
    return true;
  } catch (e) {
    console.error('[email] sending failed', (e as Error).message);
    return false;
  }
}

export function invitationMail(p: { to: string; orgName: string; role: string; invitedBy?: string | null }) {
  const url = `${config.appOrigin}/login?login_hint=${encodeURIComponent(p.to)}`;
  const roleText = p.role === 'owner' ? 'an owner' : p.role === 'admin' ? 'an admin' : 'a member';
  const text = `Hello,

You have been added to "${p.orgName}" on Missionmate as ${roleText}${p.invitedBy ? ` by ${p.invitedBy}` : ''}.

Sign in here: ${url}

Use this email address (${p.to}). If you don't have a Missionmate account yet, choose "Create account" on the sign-in page and use the same email address.

If you were not expecting this email, you can ignore it.`;
  const html = `<p>Hello,</p>
<p>You have been added to <strong>${esc(p.orgName)}</strong> on Missionmate as ${roleText}${p.invitedBy ? ` by ${esc(p.invitedBy)}` : ''}.</p>
<p><a href="${esc(url)}">Sign in to Missionmate</a></p>
<p>Use this email address (${esc(p.to)}). If you don't have a Missionmate account yet, choose <em>Create account</em> on the sign-in page and use the same email address.</p>
<p style="color:#666">If you were not expecting this email, you can ignore it.</p>`;
  return { to: p.to, subject: `You have been added to ${p.orgName} on Missionmate`, text, html };
}
