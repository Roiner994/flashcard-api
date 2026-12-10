// Pruebas de las rutas de la extensión: link → session → refresh → decks → cards → duplicado → mazo ajeno.
const L = require('./test-lib');
const { randomUUID } = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// TEST_D1_PATH debe señalar el SQLite de la misma instancia que API_URL.
const d1Dir = '.wrangler/state/v3/d1/miniflare-D1DatabaseObject';
function databasePath() {
  if (process.env.TEST_D1_PATH) return process.env.TEST_D1_PATH;
  const files = fs.readdirSync(d1Dir).filter((file) => file.endsWith('.sqlite') && file !== 'metadata.sqlite');
  if (files.length !== 1) throw new Error('Indica TEST_D1_PATH con el SQLite de la API de prueba');
  return path.join(d1Dir, files[0]);
}
function sql(query, params = []) {
  execFileSync('python3', ['-c', 'import sqlite3,sys,json\nc=sqlite3.connect(sys.argv[1]); c.execute("PRAGMA foreign_keys=ON"); c.execute(sys.argv[2],json.loads(sys.argv[3])); c.commit()', databasePath(), query, JSON.stringify(params)]);
}

(async () => {
  const user = await L.createTempUser();
  const TEST_EMAIL = user.email;
  let other, deckId, otherDeckId;
  try {
    const token = await L.login(user.email, user.password);
    other = await L.createTempUser();
    deckId = randomUUID();
    otherDeckId = randomUUID();
    sql('INSERT INTO decks (id, title, user_id) VALUES (?, ?, ?)', [deckId, 'Travel', user.id]);
    sql('INSERT INTO cards (id, deck_id, front_word) VALUES (?, ?, ?)', [randomUUID(), deckId, 'recommend']);
    sql('INSERT INTO decks (id, title, user_id) VALUES (?, ?, ?)', [otherDeckId, 'Ajeno', other.id]);
    const noAuth = await L.api('/api/extension/link', {});
    L.check('link sin sesión → 401', noAuth.status === 401);

    const link = await L.api('/api/extension/link', { token });
    L.check('link → token_hash', link.status === 200 && typeof link.body.token_hash === 'string' && link.body.token_hash.length > 10, String(link.status));

    const ses = await L.api('/api/extension/session', { json: { token_hash: link.body.token_hash } });
    const s = ses.body;
    L.check('session canjea el token (sin sesión)', ses.status === 200 && s.access_token && s.refresh_token && s.expires_at && s.user?.email === TEST_EMAIL && s.user.id, String(ses.status));

    const again = await L.api('/api/extension/session', { json: { token_hash: link.body.token_hash } });
    L.check('session con el mismo token otra vez → 401 invalid_link (un solo uso)', again.status === 401 && again.body.error === 'invalid_link', String(again.status));
    const bad = await L.api('/api/extension/session', { json: { token_hash: 'basura' } });
    L.check('session con token falso → 401 invalid_link', bad.status === 401 && bad.body.error === 'invalid_link');

    const ref = await L.api('/api/extension/refresh', { json: { refresh_token: s.refresh_token } });
    L.check('refresh renueva la sesión', ref.status === 200 && ref.body.access_token && ref.body.refresh_token && ref.body.user?.email === TEST_EMAIL, String(ref.status));
    const refBad = await L.api('/api/extension/refresh', { json: { refresh_token: 'falso' } });
    L.check('refresh con token falso → 401 invalid_refresh', refBad.status === 401 && refBad.body.error === 'invalid_refresh');

    // El cliente compartido no se contamina: una petición posterior sigue usando el usuario de SU token.
    const extToken = ref.body.access_token;
    const decks = await L.api('/api/decks', { token: extToken, method: 'GET' });
    const travel = (decks.body.decks || []).find((d) => d.title === 'Travel');
    L.check('decks (con el token de la extensión): incluye «Travel» con card_count', decks.status === 200 && travel && Number.isInteger(travel.card_count), `${decks.status} ${JSON.stringify(decks.body.decks)}`);
    const decksNo = await L.api('/api/decks', { method: 'GET' });
    L.check('decks sin sesión → 401', decksNo.status === 401);
    deckId = travel && travel.id;

    const word = `tmpword${Date.now() % 100000}`;
    const created = await L.api('/api/cards', { token: extToken, json: { deck_id: deckId, word: 'itinerary', sentence: 'Check the itinerary before we leave.' } });
    const card = created.body.card;
    L.check('cards crea la tarjeta (201)', created.status === 201 && card?.front_word && card.deck_id === deckId && card.status === 'new' && card.ease_factor === 2.5 && card.spanish_meaning && card.examples?.[0] === 'Check the itinerary before we leave.', `${created.status} ${created.ms}ms ${JSON.stringify(card && { w: card.front_word, m: card.spanish_meaning })}`);

    const dup = await L.api('/api/cards', { token: extToken, json: { deck_id: deckId, word: 'ITINERARY' } });
    L.check('cards duplicado sin mayúsculas → 409 duplicate con card', dup.status === 409 && dup.body.error === 'duplicate' && dup.body.card?.id === card?.id, String(dup.status));

    const dup2 = await L.api('/api/cards', { token: extToken, json: { deck_id: deckId, word: 'recommend' } });
    L.check('cards duplicado de una tarjeta ya sembrada → 409', dup2.status === 409);

    // mazo ajeno
    const foreign = await L.api('/api/cards', { token: extToken, json: { deck_id: otherDeckId, word: 'luggage' } });
    L.check('cards en mazo ajeno → 404 deck_not_found', foreign.status === 404 && foreign.body.error === 'deck_not_found', String(foreign.status));
    const missing = await L.api('/api/cards', { token: extToken, json: { deck_id: 'no-es-uuid', word: 'luggage' } });
    L.check('cards con deck_id inválido → 404 deck_not_found', missing.status === 404);
    const bad400 = await L.api('/api/cards', { token: extToken, json: { deck_id: deckId } });
    L.check('cards sin word → 400 bad_request', bad400.status === 400 && bad400.body.error === 'bad_request');
    const noAuthCard = await L.api('/api/cards', { json: { deck_id: deckId, word: 'x' } });
    L.check('cards sin sesión → 401', noAuthCard.status === 401);

    // el mazo ajeno no aparece en la lista del usuario
    const decks2 = await L.api('/api/decks', { token: extToken, method: 'GET' });
    L.check('decks no lista mazos ajenos y cuenta la tarjeta nueva', !(decks2.body.decks || []).some((d) => d.id === otherDeckId) && decks2.body.decks.find((d) => d.id === deckId).card_count === travel.card_count + 1);
  } finally {
    sql('DELETE FROM "user" WHERE id = ?', [user.id]);
    if (other) sql('DELETE FROM "user" WHERE id = ?', [other.id]);
  }
  process.exit(L.summary());
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
