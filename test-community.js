const L = require('./test-lib');
const { randomUUID } = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const port = 3061, base = process.env.API_URL || `http://127.0.0.1:${port}`;
const vars = { BETTER_AUTH_SECRET: 'local-dev-only-not-a-secret', BETTER_AUTH_URL: base, APP_ORIGINS: 'http://localhost:8083' };
process.env.TEST_WRANGLER_ENV_FILE = '/dev/null';
const call = (route, options = {}) => L.api(route, { ...options, base });
function sql(query, params = []) {
  const dir = path.join(process.env.TEST_D1_STATE || '.wrangler/state', 'v3/d1/miniflare-D1DatabaseObject');
  const db = fs.readdirSync(dir).find(file => file.endsWith('.sqlite') && file !== 'metadata.sqlite');
  return JSON.parse(execFileSync('python3', ['-c', 'import sqlite3,sys,json; c=sqlite3.connect(sys.argv[1]); c.execute("PRAGMA foreign_keys=ON"); x=c.execute(sys.argv[2],json.loads(sys.argv[3])); r=x.fetchall(); c.commit(); print(json.dumps(r))', path.join(dir, db), query, JSON.stringify(params)], { encoding: 'utf8' }));
}
const keys = (o, expected) => JSON.stringify(Object.keys(o).sort()) === JSON.stringify(expected.sort());
async function main() {
  const child = process.env.API_URL ? null : await L.startApi(port, vars);
  const ids = [];
  try {
    async function user() {
      const r = await call('/api/auth/sign-up/email', { json: { email: `community-${randomUUID()}@flashcardia.test`, password: 'local-password-123', name: 'Community test' } });
      if (!r.body?.token || !r.body?.user?.id) throw Error(`sign-up ${r.status}: ${JSON.stringify(r.body)}`);
      ids.push(r.body.user.id);
      return r.body;
    }
    const owner = await user(), viewer = await user();
    const publicId = randomUUID(), privateId = randomUUID(), cards = Array.from({ length: 3 }, () => randomUUID());
    sql('INSERT INTO decks (id, title, user_id, is_public) VALUES (?, ?, ?, ?)', [publicId, 'Public test', owner.user.id, 1]);
    sql('INSERT INTO decks (id, title, user_id, is_public) VALUES (?, ?, ?, ?)', [privateId, 'Private test', owner.user.id, 0]);
    cards.forEach((id, i) => sql('INSERT INTO cards (id, deck_id, front_word) VALUES (?, ?, ?)', [id, publicId, `word ${i}`]));
    const explore = await call(`/api/community/explore?user_id=${viewer.user.id}`, { method: 'GET' });
    const shown = explore.body.find(d => d.id === publicId);
    L.check('explore muestra público, tipos y claves Express', explore.status === 200 && shown && !explore.body.some(d => d.id === privateId) && typeof shown.is_public === 'boolean' && Array.isArray(shown.tags) && keys(shown, ['id','title','user_id','daily_new_limit','is_public','likes_count','downloads_count','tags','created_at','profiles','liked_by_user']) && keys(shown.profiles, ['username','full_name','avatar_url']));
    const people = await call('/api/community/people', { method: 'GET' });
    const person = people.body.find(p => p.id === owner.user.id);
    L.check('people contiene contador y claves Express', people.status === 200 && person?.public_deck_count === 1 && person.public_decks[0].id === publicId && keys(person, ['id','username','avatar_url','current_streak','public_decks','public_deck_count','full_name']));
    const pd = await call(`/api/community/person-decks?user_id=${owner.user.id}&viewer_user_id=${viewer.user.id}`, { method: 'GET' });
    L.check('person-decks contiene perfil y mazo público', pd.status === 200 && keys(pd.body, ['person','decks']) && keys(pd.body.person, ['id','username','full_name','avatar_url','current_streak','public_deck_count']) && pd.body.decks.length === 1 && keys(pd.body.decks[0], ['id','title','user_id','created_at','is_public','likes_count','downloads_count','tags','liked_by_user','profiles']));
    const preview = await call(`/api/community/deck-preview?deck_id=${publicId}`, { method: 'GET' });
    L.check('deck-preview contiene tres tarjetas y claves Express', preview.status === 200 && keys(preview.body, ['deck','cards']) && preview.body.cards.length === 3 && keys(preview.body.cards[0], ['id','front_word','definition','spanish_meaning','phonetic','examples','image_url','audio_url','audio_source','example_sentence']));
    const missing = await call(`/api/community/deck-preview?deck_id=${privateId}`, { method: 'GET' });
    L.check('deck-preview privado → 404', missing.status === 404 && missing.body.error === 'Public deck not found');
    const unauth = await call('/api/community/like', { json: { deck_id: publicId } });
    L.check('like sin sesión → 401', unauth.status === 401 && unauth.body.error === 'unauthorized');
    const like = await call('/api/community/like', { token: viewer.token, json: { deck_id: publicId, user_id: owner.user.id } });
    const likedExplore = await call(`/api/community/explore?user_id=${viewer.user.id}`, { method: 'GET' });
    const unlike = await call('/api/community/like', { token: viewer.token, json: { deck_id: publicId } });
    L.check('like alterna true → false y contador vuelve a cero', like.body.liked === true && likedExplore.body.find(d => d.id === publicId)?.liked_by_user === true && unlike.body.liked === false && sql('SELECT likes_count FROM decks WHERE id = ?', [publicId])[0][0] === 0);
    const imported = await call('/api/community/import', { token: viewer.token, json: { deck_id: publicId, card_ids: cards.slice(0, 2), user_id: owner.user.id } });
    const fork = await call('/api/community/fork', { token: viewer.token, json: { deck_id: publicId } });
    L.check('import copia dos tarjetas para el usuario de sesión', imported.status === 200 && keys(imported.body, ['new_deck_id','imported_count']) && imported.body.imported_count === 2 && sql('SELECT user_id FROM decks WHERE id = ?', [imported.body.new_deck_id])[0][0] === viewer.user.id && sql('SELECT count(*) FROM cards WHERE deck_id = ?', [imported.body.new_deck_id])[0][0] === 2);
    L.check('fork copia tres tarjetas y suma dos descargas', fork.status === 200 && keys(fork.body, ['new_deck_id']) && sql('SELECT count(*) FROM cards WHERE deck_id = ?', [fork.body.new_deck_id])[0][0] === 3 && sql('SELECT downloads_count FROM decks WHERE id = ?', [publicId])[0][0] === 2);
    const forbidden = await call('/api/community/fork', { token: viewer.token, json: { deck_id: privateId } });
    L.check('fork de mazo privado ajeno → 404', forbidden.status === 404 && forbidden.body.error === 'Public deck not found');
  } finally {
    for (const id of ids) sql('DELETE FROM "user" WHERE id = ?', [id]);
    if (child) child.kill();
  }
  process.exitCode = L.summary();
}
main().catch(e => { console.error(e); process.exitCode = 1; });
