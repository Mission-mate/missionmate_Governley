/**
 * The invitation email (HTML + plain text).
 *
 * Built with tables and inline styles, because many email programs (Outlook, Gmail) ignore
 * modern CSS. Every value that comes from people (organisation name, inviter's name) is escaped.
 */
import type { Mail } from '../email.ts';

const BRAND = '#2864bd';
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
const oneLine = (s: string, max = 120) => s.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);

export function roleLabel(role: string) {
  return role === 'owner' ? 'an owner' : role === 'admin' ? 'an admin' : 'a member';
}

export function formatDate(d: Date) {
  return new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Sydney' }).format(d);
}

export function invitationEmail(p: {
  to: string;
  orgName: string;
  role: string;
  inviterName: string | null;
  link: string;
  expiresAt: Date;
  testEmail?: boolean;
}): Mail {
  const org = oneLine(p.orgName);
  const inviter = p.inviterName ? oneLine(p.inviterName, 80) : null;
  const role = roleLabel(p.role);
  const expires = formatDate(p.expiresAt);
  const site = new URL(p.link).host;
  const subject = `${p.testEmail ? '[TEST] ' : ''}You're invited to join ${org} on Missionmate`;
  const lead = inviter
    ? `${inviter} has invited you to join ${org} on Missionmate as ${role}.`
    : `You have been invited to join ${org} on Missionmate as ${role}.`;

  const text = [
    p.testEmail ? '*** This is a test email from the Missionmate test site. ***\n' : '',
    `You're invited to join ${org}`,
    '',
    lead,
    '',
    `Accept the invitation: ${p.link}`,
    '',
    `Sign in with this email address: ${p.to}`,
    'New to Missionmate? On the sign-in page choose "Create an account" and use this same email address.',
    '',
    `This invitation expires on ${expires}.`,
    '',
    "If you weren't expecting this invitation, you can ignore this email. Nothing happens unless you accept it.",
    '',
    `Missionmate - ${site}`,
  ].join('\n');

  const leadHtml = inviter
    ? `<strong>${esc(inviter)}</strong> has invited you to join <strong>${esc(org)}</strong> on Missionmate as ${role}.`
    : `You have been invited to join <strong>${esc(org)}</strong> on Missionmate as ${role}.`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f3f5f9;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(lead)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f5f9;">
  <tr><td align="center" style="padding:32px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
      <tr><td style="padding:0 4px 16px 4px;font-family:Segoe UI,Helvetica,Arial,sans-serif;font-size:20px;font-weight:700;color:${BRAND};letter-spacing:-0.2px;">
        Missionmate
      </td></tr>
      ${p.testEmail ? `<tr><td style="padding:10px 16px;background:#fff6db;border:1px solid #f1d98a;border-radius:8px;font-family:Segoe UI,Helvetica,Arial,sans-serif;font-size:13px;color:#7a5b00;">
        This is a <strong>test email</strong> from the Missionmate test site.
      </td></tr><tr><td style="height:12px;line-height:12px;font-size:0;">&nbsp;</td></tr>` : ''}
      <tr><td style="background:#ffffff;border:1px solid #e3e7ee;border-radius:12px;padding:36px 36px 28px 36px;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#1f2937;">
        <h1 style="margin:0 0 16px 0;font-size:22px;line-height:30px;font-weight:700;color:#111827;">You're invited to join ${esc(org)}</h1>
        <p style="margin:0 0 24px 0;font-size:15px;line-height:24px;color:#374151;">${leadHtml}</p>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px 0;">
          <tr><td align="center" bgcolor="${BRAND}" style="border-radius:8px;">
            <a href="${esc(p.link)}" target="_blank" style="display:inline-block;padding:13px 28px;font-family:Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">Accept invitation</a>
          </td></tr>
        </table>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px 0;">
          <tr><td style="background:#f6f8fc;border:1px solid #e3e7ee;border-radius:8px;padding:14px 16px;font-size:14px;line-height:22px;color:#374151;">
            Sign in with this email address: <strong style="color:#111827;">${esc(p.to)}</strong><br>
            New to Missionmate? On the sign-in page choose <strong>Create an account</strong> and use this same email address.
          </td></tr>
        </table>
        <p style="margin:0 0 20px 0;font-size:14px;line-height:22px;color:#6b7280;">This invitation expires on <strong style="color:#374151;">${esc(expires)}</strong>.</p>
        <p style="margin:0;font-size:13px;line-height:20px;color:#6b7280;">If the button doesn't work, copy this link into your browser:<br>
          <a href="${esc(p.link)}" target="_blank" style="color:${BRAND};word-break:break-all;">${esc(p.link)}</a></p>
      </td></tr>
      <tr><td style="padding:20px 8px 0 8px;font-family:Segoe UI,Helvetica,Arial,sans-serif;font-size:12px;line-height:18px;color:#8a94a6;">
        If you weren't expecting this invitation, you can ignore this email. Nothing happens unless you accept it.<br>
        Missionmate &middot; ${esc(site)}
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;

  return { to: p.to, subject, text, html };
}
