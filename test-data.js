const L = require('./test-lib');
const { randomUUID } = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const dbDir = '.wrangler/state/v3/d1/miniflare-D1DatabaseObject';
function sql(query, params = []) {
  const db = process.env.TEST_D1_PATH || path.join(dbDir, fs.readdirSync(dbDir).find((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite'));
  execFileSync('python3', ['-c', 'import sqlite3,sys,json\nc=sqlite3.connect(sys.argv[1]); c.execute("PRAGMA foreign_keys=ON"); c.execute(sys.argv[2],json.loads(sys.argv[3])); c.commit()', db, query, JSON.stringify(params)]);
}
(async () => {
  process.env.TEST_WRANGLER_ENV_FILE = '/dev/null';
  execFileSync('npx', ['--no-install', 'wrangler', 'd1', 'migrations', 'apply', 'flashcardia', '--local'], { stdio: 'ignore', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
  const child = await L.startApi(3056);
  try {
  const { attemptFromRow } = await import('./src/db/rows.js');
  L.check('T3b-3 missed_words se convierte a arreglo', Array.isArray(attemptFromRow({missed_words:'["word"]'}).missed_words));
  const a = await L.createTempUser(), b = await L.createTempUser();
  const ta = await L.login(a.email, a.password), tb = await L.login(b.email, b.password);
  const req = (token, path, method = 'GET', json) => L.api('/api/data' + path, { token, method, json });
  try {
    const no = await req(undefined, '/decks'); L.check('sin sesión', no.status === 401 && no.body.error === 'unauthorized');
    const da = (await req(ta, '/decks', 'POST', { title: 'A', is_public: false, tags: ['uno'] })).body;
    const db = (await req(tb, '/decks', 'POST', { title: 'B' })).body;
    let x = await req(ta, `/decks/${da.id}`, 'PATCH', { title: 'A2', is_public: true, likes_count: 100 });
    const alist = await req(ta, '/decks'), blist = await req(tb, '/decks');
    L.check('T3b-1 mazos, tipos y contador protegido', x.status === 200 && alist.body[0].title === 'A2' && alist.body[0].likes_count === 0 && alist.body[0].is_public === true && Array.isArray(alist.body[0].tags) && !blist.body.some(d => d.id === da.id) && !isNaN(Date.parse(da.created_at)));
    const bp = await req(tb, `/decks/${da.id}`, 'PATCH', {title:'robo'}), bd = await req(tb, `/decks/${da.id}`, 'DELETE');
    L.check('T3b-1 acceso ajeno', bp.status === 404 && bd.status === 404);
    const card = (await req(ta, '/cards', 'POST', {deck_id:da.id, front_word:'hello', examples:['hello']})).body;
    x = await req(ta, `/cards/${card.id}`, 'PATCH', {status:'review', interval:4, ease_factor:2.1});
    const foreignCreate = await req(tb, '/cards', 'POST', {deck_id:da.id, front_word:'robo'}), publicCards = await req(tb, `/cards?deck_id=${da.id}`), all = await req(tb, '/cards?all=1');
    L.check('T3b-2 tarjetas propias, públicas y SRS', x.body.interval === 4 && x.body.status === 'review' && Array.isArray(x.body.examples) && foreignCreate.status === 404 && publicCards.body.some(v => v.id === card.id) && all.body.length === 0);
    const foreignEdit = await req(tb, `/cards/${card.id}`, 'PATCH', {front_word:'robo'});
    L.check('T3b-2 tarjeta ajena no editable', foreignEdit.status === 404);
    const ids = [randomUUID(),randomUUID()], cards = Array.from({length:5}, (_,i) => ({id:randomUUID(),deck_id:ids[i%2],front_word:`word${i}`,examples:[]}));
    const payload = {decks:[{id:ids[0],title:'import 1',tags:[]},{id:ids[1],title:'import 2',tags:[]},{id:db.id,title:'robo'}], cards};
    const imp = await req(ta, '/import-local', 'POST', payload), again = await req(ta, '/import-local', 'POST', payload), ownCards = await req(ta, '/cards?all=1'), otherDecks = await req(tb, '/decks');
    L.check('T3b-4 importación atómica, repetición y colisión ajena', imp.body.decks === 2 && imp.body.cards === 5 && again.body.decks === 2 && again.body.cards === 5 && ownCards.body.length === 6 && otherDecks.body.find(d => d.id === db.id).title === 'B', JSON.stringify(imp.body));
    const reading = await req(ta, '/readings', 'POST', {deck_id:da.id,source:'generated',level:'B1',title:'Lectura',body:'Texto',words:['hello'],questions:[{question:'Qué'}]});
    const rl = await req(ta, `/readings?deck_id=${da.id}`), ro = await req(ta, `/readings/${reading.body.id}`), rb = await req(tb, `/readings/${reading.body.id}`);
    L.check('T3b-3 y 5 lecturas y tipos', reading.status === 200 && Array.isArray(reading.body.words) && reading.body.questions[0].question === 'Qué' && !isNaN(Date.parse(reading.body.created_at)) && rl.body.length === 1 && ro.body.id === reading.body.id && rb.status === 404);
    x = await req(ta, '/game-results', 'POST', {deck_id:da.id,game:'pairs',score:3,total:5,duration_ms:42});
    const zero = await req(ta, '/game-results', 'POST', {deck_id:da.id,game:'pairs',score:0,total:0,duration_ms:0});
    const games = await req(ta, `/game-results?deck_id=${da.id}`), gamesB = await req(tb, `/game-results?deck_id=${da.id}`);
    L.check('T3b-5 partidas y propiedad', x.status === 200 && zero.status === 400 && games.body.length === 1 && gamesB.status === 404);
    sql('INSERT INTO pronunciation_attempts (id,user_id,card_id,target_text,transcript,score,missed_words) VALUES (?,?,?,?,?,?,?)', [randomUUID(),a.id,card.id,'hello','hello',70,'[]']);
    sql('INSERT INTO pronunciation_attempts (id,user_id,card_id,target_text,transcript,score,missed_words) VALUES (?,?,?,?,?,?,?)', [randomUUID(),b.id,card.id,'hello','hello',99,'[]']);
    const best = await req(ta, '/pronunciation-best', 'POST', {card_ids:[card.id]});
    L.check('T3b-5 pronunciación propia', best.body.length === 1 && best.body[0].score === 70);
    const deletedReading = await req(ta, `/readings/${reading.body.id}`, 'DELETE');
    const deletedCard = await req(ta, `/cards/${card.id}`, 'DELETE');
    const cascadeCard = await req(ta, '/cards', 'POST', {deck_id:da.id, front_word:'cascada'});
    const deletedDeck = await req(ta, `/decks/${da.id}`, 'DELETE');
    const deletedCascadeCard = await req(ta, `/cards/${cascadeCard.body.id}`, 'DELETE');
    L.check('T3b-1, 2 y 5 borrado propio', deletedReading.status === 200 && deletedCard.status === 200 && deletedDeck.status === 200 && deletedCascadeCard.status === 404 && (await req(ta, `/readings/${reading.body.id}`)).status === 404);
    sql('DELETE FROM profiles WHERE id = ?', [a.id]);
    const profile = await req(ta, '/profile');
    x = await req(ta, '/profile', 'PATCH', {full_name:'Nombre nuevo'});
    const session = await L.api('/api/auth/get-session', {token:ta, method:'GET'});
    L.check('T3b-6 perfil creado y nombre en sesión', profile.body.id === a.id && x.status === 200 && session.body.user?.name === 'Nombre nuevo');
    const bytes = Buffer.alloc(1024, 42), base = L.API;
    async function upload(data, type, query) { const r = await fetch(`${base}/api/media?${query}`, {method:'POST',headers:{Authorization:`Bearer ${ta}`,'Content-Type':type},body:data}); return {status:r.status,body:await r.json()}; }
    const image = await upload(bytes,'image/png','kind=avatar&ext=png');
    const fetched = await fetch(image.body.url); const got = Buffer.from(await fetched.arrayBuffer());
    const large = await upload(Buffer.alloc(11*1024*1024),'image/png','kind=avatar&ext=png');
    const invalid = await upload(bytes,'text/plain','kind=avatar&ext=txt');
    const foreign = await upload(bytes,'image/png',`kind=card-image&ext=png&deck_id=${db.id}`);
    L.check('T3b-7 archivos R2, bytes, tipo y límites', image.status === 200 && fetched.status === 200 && fetched.headers.get('content-type') === 'image/png' && fetched.headers.get('cache-control') === 'public, max-age=31536000, immutable' && got.equals(bytes) && large.status === 413 && invalid.status === 400 && foreign.status === 404, JSON.stringify([image.status,large.status,invalid.status,foreign.status]));
  } finally { sql('DELETE FROM "user" WHERE id IN (?, ?)', [a.id,b.id]); }
  process.exitCode = L.summary();
  } finally { child.kill(); }
})().catch(e => { console.error('ERROR', e); process.exit(1); });
