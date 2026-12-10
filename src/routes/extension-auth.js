import { Hono } from 'hono';
import { createAuth } from '../auth.js';
import { requireUser } from '../middleware/requireUser.js';

const routes = new Hono();
const tokenHash = async (token) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))), (byte) => byte.toString(16).padStart(2, '0')).join('');
const bodyFor = (session, user) => ({ access_token: session.token, refresh_token: session.token, expires_at: Math.floor(new Date(session.expiresAt).getTime() / 1000), user: { id: user.id, email: user.email } });

routes.post('/link', requireUser, async (c) => {
  try {
    const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const ctx = await createAuth(c.env).$context;
    await ctx.internalAdapter.createVerificationValue({ identifier: `ext-link:${await tokenHash(token)}`, value: c.get('user').id, expiresAt: new Date(Date.now() + 300000) });
    return c.json({ token_hash: token });
  } catch { return c.json({ error: 'internal_error' }, 500); }
});
routes.post('/session', async (c) => {
  try {
    const { token_hash: token } = await c.req.json();
    if (typeof token !== 'string' || !token) throw new Error('invalid token');
    const ctx = await createAuth(c.env).$context;
    const verification = await ctx.internalAdapter.consumeVerificationValue(`ext-link:${await tokenHash(token)}`);
    if (!verification) throw new Error('invalid link');
    const user = await ctx.internalAdapter.findUserById(verification.value);
    if (!user) throw new Error('missing user');
    const session = await ctx.internalAdapter.createSession(user.id);
    if (!session) throw new Error('missing session');
    return c.json(bodyFor(session, user));
  } catch { return c.json({ error: 'invalid_link' }, 401); }
});
routes.post('/refresh', async (c) => {
  try {
    const { refresh_token: token } = await c.req.json();
    if (typeof token !== 'string' || !token) throw new Error('invalid token');
    const data = await createAuth(c.env).api.getSession({ headers: new Headers({ Authorization: `Bearer ${token}` }) });
    if (!data?.session || !data.user) throw new Error('invalid session');
    return c.json(bodyFor(data.session, data.user));
  } catch { return c.json({ error: 'invalid_refresh' }, 401); }
});
export default routes;
