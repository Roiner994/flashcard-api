import { createAuth } from '../auth.js';

export async function requireUser(c, next) {
  if (!/^Bearer\s+\S+$/i.test(c.req.header('Authorization') || '')) return c.json({ error: 'unauthorized' }, 401);
  try {
    const session = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers });
    if (!session?.user) return c.json({ error: 'unauthorized' }, 401);
    c.set('user', { id: session.user.id, email: session.user.email });
  } catch {
    return c.json({ error: 'unauthorized' }, 401);
  }
  await next();
}
