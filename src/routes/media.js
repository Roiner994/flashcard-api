import { Hono } from 'hono';
import { requireUser } from '../middleware/requireUser.js';

const routes = new Hono();
const images = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const audio = ['audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-m4a'];
routes.post('/', requireUser, async (c) => {
  const kind = c.req.query('kind'), deck = c.req.query('deck_id'), ext = c.req.query('ext');
  const type = c.req.header('Content-Type');
  if (!['avatar', 'card-image', 'card-audio'].includes(kind) || !ext || !/^[a-z0-9]{1,5}$/.test(ext) || !(kind === 'card-audio' ? audio : images).includes(type)) return c.json({ error: 'bad_upload' }, 400);
  if (kind !== 'avatar') {
    if (!deck || !await c.env.DB.prepare('SELECT id FROM decks WHERE id = ? AND user_id = ?').bind(deck, c.get('user').id).first()) return c.json({ error: 'not_found' }, 404);
  }
  if (Number(c.req.header('Content-Length')) > 10 * 1024 * 1024) return c.json({ error: 'too_large' }, 413);
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength > 10 * 1024 * 1024) return c.json({ error: 'too_large' }, 413);
  const user = c.get('user').id, timestamp = Date.now();
  const key = kind === 'avatar' ? `avatars/${user}/${timestamp}.${ext}` : `cards/${user}/${deck}/${kind === 'card-image' ? 'image' : 'audio'}-${timestamp}.${ext}`;
  await c.env.MEDIA.put(key, bytes, { httpMetadata: { contentType: type } });
  return c.json({ url: new URL(c.req.url).origin + '/api/media/' + key });
});
routes.get('/*', async (c) => {
  const key = c.req.path.slice('/api/media/'.length);
  const object = await c.env.MEDIA.get(key);
  if (!object) return c.json({ error: 'not_found' }, 404);
  return new Response(object.body, { headers: { 'Content-Type': object.httpMetadata?.contentType || 'application/octet-stream', 'Cache-Control': 'public, max-age=31536000, immutable' } });
});
export default routes;
