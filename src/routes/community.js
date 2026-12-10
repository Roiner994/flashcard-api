import { Hono } from 'hono';
import { requireUser } from '../middleware/requireUser.js';
import { deckFromRow, cardFromRow } from '../db/rows.js';

const community = new Hono();
const profile = (row) => ({ username: row.profile_username ?? null, full_name: row.profile_full_name || row.profile_username || null, avatar_url: row.profile_avatar_url || null });
const deck = (row) => {
  const { profile_username, profile_full_name, profile_avatar_url, ...fields } = row;
  return { ...deckFromRow(fields), profiles: profile(row) };
};
const joined = `SELECT d.*, p.username AS profile_username, p.full_name AS profile_full_name,
 p.avatar_url AS profile_avatar_url FROM decks d LEFT JOIN profiles p ON p.id = d.user_id`;
const pagination = (c) => {
  const page = parseInt(c.req.query('page')) || 1;
  const limit = parseInt(c.req.query('limit')) || 20;
  return [limit, (page - 1) * limit];
};
async function liked(db, userId, deckId) {
  if (!userId) return false;
  return !!await db.prepare('SELECT 1 FROM deck_likes WHERE user_id = ? AND deck_id = ?').bind(userId, deckId).first();
}

community.get('/explore', async c => {
  try {
    const [limit, offset] = pagination(c);
    const rows = await c.env.DB.prepare(`${joined} WHERE d.is_public = 1 ORDER BY d.likes_count DESC LIMIT ? OFFSET ?`).bind(limit, offset).all();
    return c.json(await Promise.all(rows.results.map(async row => ({ ...deck(row), liked_by_user: await liked(c.env.DB, c.req.query('user_id'), row.id) }))));
  } catch (error) { return c.json({ error: error.message }, 500); }
});

community.get('/people', async c => {
  try {
    const [limit, offset] = pagination(c);
    const people = await c.env.DB.prepare(`SELECT p.id, p.username, p.avatar_url, p.full_name, p.current_streak FROM profiles p
      WHERE EXISTS (SELECT 1 FROM decks d WHERE d.user_id = p.id AND d.is_public = 1)
      ORDER BY p.current_streak DESC LIMIT ? OFFSET ?`).bind(limit, offset).all();
    const result = await Promise.all(people.results.map(async p => {
      const decks = await c.env.DB.prepare('SELECT id FROM decks WHERE user_id = ? AND is_public = 1').bind(p.id).all();
      return { id: p.id, username: p.username, avatar_url: p.avatar_url || null, current_streak: p.current_streak,
        public_decks: decks.results, public_deck_count: decks.results.length, full_name: p.full_name || p.username || null };
    }));
    result.sort((a, b) => (b.current_streak - a.current_streak) || (b.public_deck_count - a.public_deck_count) || a.id.localeCompare(b.id));
    return c.json(result);
  } catch (error) { return c.json({ error: error.message }, 500); }
});

community.get('/person-decks', async c => {
  const userId = c.req.query('user_id');
  if (!userId) return c.json({ error: 'user_id is required' }, 400);
  try {
    const p = await c.env.DB.prepare('SELECT id, username, full_name, avatar_url, current_streak FROM profiles WHERE id = ?').bind(userId).first();
    const rows = await c.env.DB.prepare(`SELECT id, title, user_id, created_at, is_public, likes_count, downloads_count, tags
      FROM decks WHERE user_id = ? AND is_public = 1`).bind(userId).all();
    if (!p || !rows.results.length) return c.json({ error: 'Person with public decks not found' }, 404);
    const personProfile = { username: p.username || null, full_name: p.full_name || p.username || null, avatar_url: p.avatar_url || null };
    const decks = await Promise.all(rows.results.map(async row => ({ ...deckFromRow(row), liked_by_user: await liked(c.env.DB, c.req.query('viewer_user_id'), row.id), profiles: personProfile })));
    decks.sort((a, b) => ((b.likes_count || 0) - (a.likes_count || 0)) || ((b.downloads_count || 0) - (a.downloads_count || 0)) || a.title.localeCompare(b.title));
    return c.json({ person: { id: p.id, username: p.username, full_name: personProfile.full_name, avatar_url: personProfile.avatar_url, current_streak: p.current_streak, public_deck_count: decks.length }, decks });
  } catch (error) { return c.json({ error: error.message }, 500); }
});

community.get('/deck-preview', async c => {
  const id = c.req.query('deck_id');
  if (!id) return c.json({ error: 'deck_id is required' }, 400);
  try {
    const row = await c.env.DB.prepare(`${joined} WHERE d.id = ? AND d.is_public = 1`).bind(id).first();
    if (!row) return c.json({ error: 'Public deck not found' }, 404);
    const cards = await c.env.DB.prepare(`SELECT id, front_word, definition, spanish_meaning, phonetic, examples, image_url, audio_url, audio_source, example_sentence
      FROM cards WHERE deck_id = ? ORDER BY created_at ASC`).bind(id).all();
    return c.json({ deck: deck(row), cards: cards.results.map(cardFromRow) });
  } catch (error) { return c.json({ error: error.message }, 500); }
});

community.post('/like', requireUser, async c => {
  const { deck_id } = await c.req.json().catch(() => ({}));
  if (!deck_id) return c.json({ error: 'deck_id and user_id required' }, 400);
  try {
    const db = c.env.DB, userId = c.get('user').id;
    const exists = await db.prepare('SELECT id FROM decks WHERE id = ? AND (is_public = 1 OR user_id = ?)').bind(deck_id, userId).first();
    if (!exists) return c.json({ error: 'not_found' }, 404);
    // Both branches are atomic: changes() carries the preceding statement's result.
    const result = await db.batch([
      db.prepare('DELETE FROM deck_likes WHERE deck_id = ? AND user_id = ?').bind(deck_id, userId),
      db.prepare('UPDATE decks SET likes_count = MAX(likes_count - 1, 0) WHERE id = ? AND changes() > 0').bind(deck_id),
      db.prepare('INSERT INTO deck_likes (deck_id, user_id) SELECT ?, ? WHERE changes() = 0').bind(deck_id, userId),
      db.prepare('UPDATE decks SET likes_count = likes_count + 1 WHERE id = ? AND changes() > 0').bind(deck_id),
    ]);
    return c.json({ liked: result[0].meta.changes === 0 });
  } catch (error) { return c.json({ error: error.message }, 500); }
});

async function copy(c, fork) {
  const { deck_id, card_ids, deck_title } = await c.req.json().catch(() => ({}));
  if (!deck_id) return c.json({ error: 'deck_id and user_id required' }, 400);
  if (!fork && (!Array.isArray(card_ids) || !card_ids.length)) return c.json({ error: 'card_ids must be a non-empty array' }, 400);
  try {
    const db = c.env.DB, userId = c.get('user').id;
    const original = await db.prepare(`SELECT * FROM decks WHERE id = ? AND ${fork ? '(is_public = 1 OR user_id = ?)' : 'is_public = 1'}`).bind(...(fork ? [deck_id, userId] : [deck_id])).first();
    if (!original) return c.json({ error: 'Public deck not found' }, 404);
    // Filtering IDs in JavaScript avoids interpolating arbitrary placeholders into SQL.
    const all = await db.prepare('SELECT * FROM cards WHERE deck_id = ?').bind(deck_id).all();
    const cards = fork ? all.results : all.results.filter(row => card_ids.includes(row.id));
    if (!fork && !cards.length) return c.json({ error: 'No matching cards found to import' }, 400);
    const newId = crypto.randomUUID();
    const title = !fork && typeof deck_title === 'string' && deck_title.trim() ? deck_title.trim() : original.title;
    const statements = [db.prepare('INSERT INTO decks (id, title, user_id, is_public, likes_count, downloads_count, tags) VALUES (?, ?, ?, 0, 0, 0, ?)').bind(newId, title, userId, original.tags)];
    for (const card of cards) statements.push(db.prepare(`INSERT INTO cards (id, deck_id, front_word, definition, spanish_meaning, phonetic, examples, image_url, audio_url, audio_source, example_sentence, status, "interval", ease_factor)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', 0, 2.5)`).bind(crypto.randomUUID(), newId, card.front_word, card.definition, card.spanish_meaning, card.phonetic, card.examples, card.image_url || null, card.audio_url || null, card.audio_source || 'tts', card.example_sentence));
    statements.push(db.prepare('UPDATE decks SET downloads_count = downloads_count + 1 WHERE id = ?').bind(deck_id));
    await db.batch(statements);
    return c.json(fork ? { new_deck_id: newId } : { new_deck_id: newId, imported_count: cards.length });
  } catch (error) { return c.json({ error: error.message }, 500); }
}
community.post('/import', requireUser, c => copy(c, false));
community.post('/fork', requireUser, c => copy(c, true));
export default community;
