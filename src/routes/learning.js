import { Hono } from 'hono';
import learningService from '../../api/services/learningService.js';
import { requireUser } from '../middleware/requireUser.js';
import { parseUpload } from '../lib/upload.js';
import { createUsageService } from '../services/usage.js';

const routes = new Hono();
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

function looksLikeImage(buf, mime) {
  if (!buf || buf.length < 12) return false;
  if (mime === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8;
  if (mime === 'image/png') return buf.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if (mime === 'image/webp') return buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP';
  return buf.slice(4, 8).toString() === 'ftyp';
}

const strList = (v, maxLen, maxItems) =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => x.trim()).filter((x) => x && x.length <= maxLen).slice(0, maxItems) : [];

function sendError(c, e, route) {
  if (e instanceof learningService.NoTextError) return c.json({ error: 'no_text' }, 422);
  if (e instanceof learningService.LlmFailedError) return c.json({ error: 'llm_failed' }, 502);
  console.error(`Error in ${route}:`, e.message);
  return c.json({ error: 'internal_error' }, 500);
}

routes.post('/define', requireUser, async (c) => {
  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'bad_request' }, 400); }
  const word = typeof body?.word === 'string' ? body.word.trim() : '';
  const sentence = typeof body?.sentence === 'string' ? body.sentence.trim() : '';
  if (!word || word.length > 60 || sentence.length > 400) return c.json({ error: 'bad_request' }, 400);
  try {
    const { allowed } = await createUsageService(c.env.DB, c.env).checkAndCount(c.get('user').id, 'define');
    if (!allowed) return c.json({ error: 'daily_limit' }, 429);
    return c.json(await learningService.define({ word, sentence }));
  } catch (e) { return sendError(c, e, '/api/define'); }
});

routes.post('/capture/photo', requireUser, async (c) => {
  const upload = await parseUpload(c, 'image');
  if (upload.error) return c.json({ error: upload.error }, upload.status);
  const { file, buffer, body } = upload;
  if (!IMAGE_TYPES.includes(file.type) || !looksLikeImage(buffer, file.type)) return c.json({ error: 'bad_upload' }, 400);
  let knownWords = [];
  if (body.known_words) {
    try { knownWords = strList(JSON.parse(body.known_words), 60, 500); } catch { return c.json({ error: 'bad_upload' }, 400); }
  }
  try {
    const { allowed } = await createUsageService(c.env.DB, c.env).checkAndCount(c.get('user').id, 'capture');
    if (!allowed) return c.json({ error: 'daily_limit' }, 429);
    return c.json(await learningService.capturePhoto({ buffer, mimeType: file.type, knownWords }));
  } catch (e) { return sendError(c, e, '/api/capture/photo'); }
});

routes.post('/reading/generate', requireUser, async (c) => {
  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'bad_request' }, 400); }
  const words = strList(body?.words, 60, 12);
  const level = body?.level;
  const topic = typeof body?.topic === 'string' ? body.topic.trim() : '';
  if (!Array.isArray(body?.words) || words.length < 1 || words.length > 12 || words.length !== body.words.length
    || !['A2', 'B1', 'B2'].includes(level) || topic.length > 80) return c.json({ error: 'bad_request' }, 400);
  try {
    const { allowed } = await createUsageService(c.env.DB, c.env).checkAndCount(c.get('user').id, 'reading');
    if (!allowed) return c.json({ error: 'daily_limit' }, 429);
    return c.json(await learningService.generateReading({ words, level, topic }));
  } catch (e) { return sendError(c, e, '/api/reading/generate'); }
});

export default routes;
