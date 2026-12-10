import { Hono } from 'hono';
import learningService from '../../api/services/learningService.js';
import { cardFromRow, toJson } from '../db/rows.js';
import { requireUser } from '../middleware/requireUser.js';
import { createUsageService } from '../services/usage.js';

const routes = new Hono();

routes.get('/decks', requireUser, async (c) => {
  try {
    const { results } = await c.env.DB.prepare(`
      SELECT d.id, d.title,
        (SELECT COUNT(*) FROM cards WHERE deck_id = d.id) AS card_count
      FROM decks AS d WHERE d.user_id = ? ORDER BY d.created_at DESC
    `).bind(c.get('user').id).all();
    return c.json({ decks: results });
  } catch (e) {
    console.error('Error in /api/decks:', e.message);
    return c.json({ error: 'internal_error' }, 500);
  }
});

routes.post('/cards', requireUser, async (c) => {
  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'bad_request' }, 400); }
  const deckId = typeof body?.deck_id === 'string' ? body.deck_id : '';
  const word = typeof body?.word === 'string' ? body.word.trim() : '';
  const sentence = typeof body?.sentence === 'string' ? body.sentence.trim() : '';
  if (!deckId || !word || word.length > 60 || sentence.length > 400) return c.json({ error: 'bad_request' }, 400);

  try {
    const db = c.env.DB;
    const userId = c.get('user').id;
    const deck = await db.prepare('SELECT id FROM decks WHERE id = ? AND user_id = ?').bind(deckId, userId).first();
    if (!deck) return c.json({ error: 'deck_not_found' }, 404);

    const findDup = async (value) => db.prepare('SELECT * FROM cards WHERE deck_id = ? AND front_word = ? COLLATE NOCASE LIMIT 1').bind(deckId, value).first();
    let dup = await findDup(word);
    if (dup) return c.json({ error: 'duplicate', card: cardFromRow(dup) }, 409);

    let def = body?.definition && typeof body.definition === 'object'
      ? learningService.sanitizeDefinition(body.definition, { word, sentence })
      : null;
    if (!def) {
      const { allowed } = await createUsageService(db, c.env).checkAndCount(userId, 'define');
      if (!allowed) return c.json({ error: 'daily_limit' }, 429);
      def = await learningService.define({ word, sentence });
    }
    if (def.word.toLowerCase() !== word.toLowerCase()) {
      dup = await findDup(def.word);
      if (dup) return c.json({ error: 'duplicate', card: cardFromRow(dup) }, 409);
    }

    const id = crypto.randomUUID();
    await db.prepare(`INSERT INTO cards
      (id, deck_id, front_word, definition, spanish_meaning, phonetic, examples, status, "interval", ease_factor)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'new', 0, 2.5)`)
      .bind(id, deckId, def.word, def.definition, def.spanish_meaning, def.phonetic || null, toJson(def.examples)).run();
    const card = await db.prepare('SELECT * FROM cards WHERE id = ?').bind(id).first();
    return c.json({ card: cardFromRow(card) }, 201);
  } catch (e) {
    if (e instanceof learningService.LlmFailedError) return c.json({ error: 'llm_failed' }, 502);
    console.error('Error in /api/cards:', e.message);
    return c.json({ error: 'internal_error' }, 500);
  }
});

export default routes;
