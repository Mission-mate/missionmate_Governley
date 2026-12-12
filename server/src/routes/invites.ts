/**
 * The invitation link page asks here what the link is for (no sign-in needed).
 * It only ever answers with the organisation name, the role and a masked email address.
 */
import { Hono } from 'hono';
import { describeInvitation } from '../invitations.ts';
import { errorResponse } from '../http.ts';
import { rateLimit } from '../security.ts';

export function inviteRoutes() {
  const r = new Hono();
  r.get('/:token', rateLimit('invite-view', 30, 60_000), async (c) => {
    try {
      const info = await describeInvitation(c.req.param('token'));
      c.header('Cache-Control', 'no-store');
      c.header('Referrer-Policy', 'no-referrer');
      return c.json(info);
    } catch (e) {
      return errorResponse(c, e);
    }
  });
  return r;
}
