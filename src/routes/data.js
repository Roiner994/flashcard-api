import { Hono } from 'hono';
import { requireUser } from '../middleware/requireUser.js';
import { deckFromRow, cardFromRow, readingFromRow, profileFromRow, toJson } from '../db/rows.js';

const routes = new Hono();
routes.use('*', requireUser);
const bad = (c) => c.json({ error: 'bad_request' }, 400);
const missing = (c) => c.json({ error: 'not_found' }, 404);
const bodyOf = async (c) => { try { const v = await c.req.json(); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
const ownDeck = (db, id, user) => db.prepare('SELECT id FROM decks WHERE id = ? AND user_id = ?').bind(id, user).first();
const deckFields = ['title', 'is_public', 'daily_new_limit', 'tags'];
const cardFields = ['front_word', 'definition', 'spanish_meaning', 'phonetic', 'examples', 'image_url', 'audio_url', 'audio_source', 'status', 'next_review_at', 'interval', 'ease_factor'];
const profileFields = ['current_streak', 'longest_streak', 'last_completed_date', 'streak_shields_count', 'username', 'full_name', 'avatar_url'];
const values = (body, fields) => fields.filter((key) => Object.hasOwn(body, key));
const valid = (body, keys) => keys.every((k) => {
  const v = body[k];
  if (['tags', 'examples', 'words', 'questions'].includes(k)) return Array.isArray(v);
  if (k === 'is_public') return typeof v === 'boolean';
  if (['daily_new_limit'].includes(k)) return v === null || (Number.isInteger(v) && v >= 1 && v <= 100);
  if (['interval', 'current_streak', 'longest_streak', 'streak_shields_count'].includes(k)) return Number.isInteger(v) && v >= 0;
  if (k === 'ease_factor') return typeof v === 'number' && Number.isFinite(v);
  if (k === 'status') return ['new', 'learning', 'review', 'mastered'].includes(v);
  if (['title', 'front_word', 'definition', 'spanish_meaning', 'audio_source'].includes(k)) return typeof v === 'string' && (k !== 'title' && k !== 'front_word' || !!v.trim());
  return v === null || typeof v === 'string';
});
const encode = (key, value) => ['tags', 'examples', 'words', 'questions'].includes(key) ? toJson(value) : key === 'is_public' ? Number(value) : value;
const columns = (keys) => keys.map((key) => `"${key}"`).join(', ');
const update = (keys) => keys.map((key) => `"${key}" = ?`).join(', ');

routes.get('/decks', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM decks WHERE user_id = ? ORDER BY created_at DESC').bind(c.get('user').id).all();
  return c.json(results.map(deckFromRow));
});
routes.post('/decks', async (c) => {
  const body = await bodyOf(c); if (!body) return bad(c);
  const keys = values(body, deckFields); if (!keys.includes('title') || !valid(body, keys)) return bad(c);
  const id = crypto.randomUUID();
  await c.env.DB.prepare(`INSERT INTO decks (id, user_id, ${columns(keys)}) VALUES (?, ?, ${keys.map(() => '?').join(', ')})`).bind(id, c.get('user').id, ...keys.map((k) => encode(k, body[k]))).run();
  return c.json(deckFromRow(await c.env.DB.prepare('SELECT * FROM decks WHERE id = ?').bind(id).first()));
});
routes.patch('/decks/:id', async (c) => {
  const body = await bodyOf(c); if (!body) return bad(c);
  const keys = values(body, deckFields); if (!valid(body, keys)) return bad(c);
  const db = c.env.DB, id = c.req.param('id'), user = c.get('user').id;
  if (!await ownDeck(db, id, user)) return missing(c);
  if (keys.length) await db.prepare(`UPDATE decks SET ${update(keys)} WHERE id = ? AND user_id = ?`).bind(...keys.map((k) => encode(k, body[k])), id, user).run();
  return c.json({ ok: true });
});
routes.delete('/decks/:id', async (c) => {
  const result = await c.env.DB.prepare('DELETE FROM decks WHERE id = ? AND user_id = ?').bind(c.req.param('id'), c.get('user').id).run();
  return result.meta.changes ? c.json({ ok: true }) : missing(c);
});
routes.get('/cards', async (c) => {
  const db = c.env.DB, user = c.get('user').id, deck = c.req.query('deck_id');
  if (c.req.query('all') === '1') {
    const { results } = await db.prepare('SELECT cards.* FROM cards JOIN decks d ON d.id = cards.deck_id WHERE d.user_id = ? ORDER BY cards.created_at DESC').bind(user).all();
    return c.json(results.map(cardFromRow));
  }
  if (!deck) return bad(c);
  if (!await db.prepare('SELECT id FROM decks WHERE id = ? AND (user_id = ? OR is_public = 1)').bind(deck, user).first()) return missing(c);
  const { results } = await db.prepare('SELECT * FROM cards WHERE deck_id = ? ORDER BY created_at DESC').bind(deck).all();
  return c.json(results.map(cardFromRow));
});
routes.post('/cards', async (c) => {
  const body = await bodyOf(c); if (!body || typeof body.deck_id !== 'string' || !body.deck_id) return bad(c);
  const keys = values(body, cardFields); if (!keys.includes('front_word') || !valid(body, keys)) return bad(c);
  const db = c.env.DB; if (!await ownDeck(db, body.deck_id, c.get('user').id)) return missing(c);
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO cards (id, deck_id, ${columns(keys)}) VALUES (?, ?, ${keys.map(() => '?').join(', ')})`).bind(id, body.deck_id, ...keys.map((k) => encode(k, body[k]))).run();
  return c.json(cardFromRow(await db.prepare('SELECT * FROM cards WHERE id = ?').bind(id).first()));
});
const ownCard = 'id = ? AND EXISTS (SELECT 1 FROM decks d WHERE d.id = cards.deck_id AND d.user_id = ?)';
routes.patch('/cards/:id', async (c) => {
  const body = await bodyOf(c); if (!body) return bad(c);
  const keys = values(body, cardFields); if (!valid(body, keys)) return bad(c);
  const db = c.env.DB, id = c.req.param('id'), user = c.get('user').id;
  if (!await db.prepare(`SELECT id FROM cards WHERE ${ownCard}`).bind(id, user).first()) return missing(c);
  if (keys.length) await db.prepare(`UPDATE cards SET ${update(keys)} WHERE ${ownCard}`).bind(...keys.map((k) => encode(k, body[k])), id, user).run();
  return c.json(cardFromRow(await db.prepare(`SELECT * FROM cards WHERE ${ownCard}`).bind(id, user).first()));
});
routes.delete('/cards/:id', async (c) => {
  const result = await c.env.DB.prepare(`DELETE FROM cards WHERE ${ownCard}`).bind(c.req.param('id'), c.get('user').id).run();
  return result.meta.changes ? c.json({ ok: true }) : missing(c);
});

routes.post('/import-local', async (c) => {
  const body = await bodyOf(c);
  if (!body || !Array.isArray(body.decks) || !Array.isArray(body.cards)) return bad(c);
  const db = c.env.DB, user = c.get('user').id, statements = [];
  for (const d of body.decks) {
    if (!d || typeof d.id !== 'string' || !d.id || typeof d.title !== 'string' || !d.title.trim()) return bad(c);
    const keys = values(d, deckFields); if (!valid(d, keys)) return bad(c);
    statements.push(db.prepare(`INSERT INTO decks (id, user_id, ${columns(keys)}) VALUES (?, ?, ${keys.map(() => '?').join(', ')}) ON CONFLICT(id) DO UPDATE SET ${keys.map((k) => `"${k}" = excluded."${k}"`).join(', ')} WHERE decks.user_id = excluded.user_id`).bind(d.id, user, ...keys.map((k) => encode(k, d[k]))));
  }
  for (const card of body.cards) {
    if (!card || typeof card.id !== 'string' || !card.id || typeof card.deck_id !== 'string' || !card.deck_id || typeof card.front_word !== 'string' || !card.front_word.trim()) return bad(c);
    const keys = values(card, cardFields); if (!valid(card, keys)) return bad(c);
    statements.push(db.prepare(`INSERT INTO cards (id, deck_id, ${columns(keys)}) SELECT ?, ?, ${keys.map(() => '?').join(', ')} WHERE EXISTS (SELECT 1 FROM decks WHERE id = ? AND user_id = ?) AND NOT EXISTS (SELECT 1 FROM cards c JOIN decks d ON d.id = c.deck_id WHERE c.id = ? AND d.user_id != ?) ON CONFLICT(id) DO UPDATE SET deck_id = excluded.deck_id, ${keys.map((k) => `"${k}" = excluded."${k}"`).join(', ')} WHERE EXISTS (SELECT 1 FROM decks d WHERE d.id = cards.deck_id AND d.user_id = ?)`).bind(card.id, card.deck_id, ...keys.map((k) => encode(k, card[k])), card.deck_id, user, card.id, user, user));
  }
  if (!statements.length) return c.json({ decks: 0, cards: 0 });
  const results = await db.batch(statements);
  return c.json({ decks: results.slice(0, body.decks.length).reduce((n, r) => n + r.meta.changes, 0), cards: results.slice(body.decks.length).reduce((n, r) => n + r.meta.changes, 0) });
});

routes.get('/readings', async (c) => {
  const deck = c.req.query('deck_id'); if (!deck) return bad(c);
  if (!await ownDeck(c.env.DB, deck, c.get('user').id)) return missing(c);
  const { results } = await c.env.DB.prepare('SELECT * FROM readings WHERE deck_id = ? AND user_id = ? ORDER BY created_at DESC').bind(deck, c.get('user').id).all();
  return c.json(results.map(readingFromRow));
});
routes.get('/readings/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM readings WHERE id = ? AND user_id = ?').bind(c.req.param('id'), c.get('user').id).first();
  return row ? c.json(readingFromRow(row)) : missing(c);
});
routes.post('/readings', async (c) => {
  const b = await bodyOf(c);
  if (!b || typeof b.deck_id !== 'string' || !['generated', 'pasted', 'photo'].includes(b.source) || (b.level != null && !['A2', 'B1', 'B2'].includes(b.level)) || typeof b.title !== 'string' || typeof b.body !== 'string' || (b.words != null && !Array.isArray(b.words)) || (b.questions != null && !Array.isArray(b.questions))) return bad(c);
  const db = c.env.DB, user = c.get('user').id; if (!await ownDeck(db, b.deck_id, user)) return missing(c);
  const id = crypto.randomUUID();
  await db.prepare('INSERT INTO readings (id,user_id,deck_id,source,level,title,body,words,questions) VALUES (?,?,?,?,?,?,?,?,?)').bind(id,user,b.deck_id,b.source,b.level ?? null,b.title,b.body,toJson(b.words ?? []),toJson(b.questions ?? [])).run();
  return c.json(readingFromRow(await db.prepare('SELECT * FROM readings WHERE id = ?').bind(id).first()));
});
routes.delete('/readings/:id', async (c) => {
  const result = await c.env.DB.prepare('DELETE FROM readings WHERE id = ? AND user_id = ?').bind(c.req.param('id'), c.get('user').id).run();
  return result.meta.changes ? c.json({ ok: true }) : missing(c);
});
routes.post('/game-results', async (c) => {
  const b = await bodyOf(c); if (!b || typeof b.deck_id !== 'string' || !['pairs','fill','listen','order'].includes(b.game) || !Number.isInteger(b.score) || b.score < 0 || !Number.isInteger(b.total) || b.total <= 0 || !Number.isInteger(b.duration_ms) || b.duration_ms < 0) return bad(c);
  if (!await ownDeck(c.env.DB, b.deck_id, c.get('user').id)) return missing(c);
  await c.env.DB.prepare('INSERT INTO game_results (id,user_id,deck_id,game,score,total,duration_ms) VALUES (?,?,?,?,?,?,?)').bind(crypto.randomUUID(),c.get('user').id,b.deck_id,b.game,b.score,b.total,b.duration_ms).run();
  return c.json({ ok: true });
});
routes.get('/game-results', async (c) => {
  const deck = c.req.query('deck_id'); if (!deck) return bad(c);
  if (!await ownDeck(c.env.DB, deck, c.get('user').id)) return missing(c);
  const { results } = await c.env.DB.prepare('SELECT deck_id,game,score,total,duration_ms FROM game_results WHERE deck_id = ? AND user_id = ?').bind(deck,c.get('user').id).all();
  return c.json(results);
});
routes.get('/profile', async (c) => {
  const db = c.env.DB, user = c.get('user').id;
  await db.prepare('INSERT OR IGNORE INTO profiles (id, full_name, avatar_url) SELECT id, name, image FROM "user" WHERE id = ?').bind(user).run();
  return c.json(profileFromRow(await db.prepare('SELECT * FROM profiles WHERE id = ?').bind(user).first()));
});
routes.patch('/profile', async (c) => {
  const b = await bodyOf(c); if (!b) return bad(c);
  const keys = values(b, profileFields); if (!valid(b, keys) || (keys.includes('full_name') && typeof b.full_name !== 'string')) return bad(c);
  const db = c.env.DB, user = c.get('user').id;
  const statements = [db.prepare('INSERT OR IGNORE INTO profiles (id, full_name, avatar_url) SELECT id, name, image FROM "user" WHERE id = ?').bind(user)];
  if (keys.length) statements.push(db.prepare(`UPDATE profiles SET ${update(keys)}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).bind(...keys.map((k) => b[k]), user));
  const authKeys = keys.filter((k) => ['full_name','avatar_url'].includes(k));
  if (authKeys.length) statements.push(db.prepare(`UPDATE "user" SET ${authKeys.map((k) => `"${k === 'full_name' ? 'name' : 'image'}" = ?`).join(', ')}, "updatedAt" = ? WHERE id = ?`).bind(...authKeys.map((k) => b[k]), Date.now(), user));
  await db.batch(statements); return c.json({ ok: true });
});
routes.post('/pronunciation-best', async (c) => {
  const b = await bodyOf(c); if (!b || !Array.isArray(b.card_ids) || !b.card_ids.every((id) => typeof id === 'string')) return bad(c);
  if (!b.card_ids.length) return c.json([]);
  const { results } = await c.env.DB.prepare(`SELECT card_id, target_text, score FROM (SELECT card_id, target_text, score, ROW_NUMBER() OVER (PARTITION BY card_id ORDER BY score DESC, created_at DESC) AS rank FROM pronunciation_attempts WHERE user_id = ? AND card_id IN (${b.card_ids.map(() => '?').join(',')})) WHERE rank = 1`).bind(c.get('user').id, ...b.card_ids).all();
  return c.json(results);
});
export default routes;
