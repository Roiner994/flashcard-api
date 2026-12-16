// Pruebas de E1 (A1 reutilizar, A2 cadena de proveedores) con proveedores falsos: no gasta cuota real.
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { execFileSync, spawnSync } = require('child_process');
const os = require('os');
const TEST_PORT = parseInt(process.env.AI_TEST_PORT, 10) || 3058;
process.env.API_URL = `http://127.0.0.1:${TEST_PORT}`;
const L = require('./test-lib');
const mock = require('./test/mock-ai');

const PORT = TEST_PORT, MOCK = 'http://127.0.0.1:3099';
const base = `http://127.0.0.1:${PORT}`;
const dbDir = '.wrangler/state/v3/d1/miniflare-D1DatabaseObject';
function sql(query) {
  const db = process.env.TEST_D1_PATH || path.join(dbDir, fs.readdirSync(dbDir).find((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite'));
  execFileSync('python3', ['-c', 'import sqlite3,sys\nc=sqlite3.connect(sys.argv[1]); c.execute(sys.argv[2]); c.commit()', db, query]);
}
const dbFile = () => process.env.TEST_D1_PATH || path.join(dbDir, fs.readdirSync(dbDir).find((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite'));
function rows(query) {
  return JSON.parse(execFileSync('python3', ['-c', 'import sqlite3,sys,json\nc=sqlite3.connect(sys.argv[1]); c.row_factory=sqlite3.Row\nprint(json.dumps([dict(r) for r in c.execute(sys.argv[2])]))', dbFile(), query], { encoding: 'utf8' }));
}
const balanceOf = (userId) => rows(`SELECT COALESCE((SELECT balance FROM ai_credits WHERE user_id='${userId}'),0) AS b`)[0].b;
const ledgerOf = (userId) => rows(`SELECT delta, reason, kind, note, created_at FROM ai_credit_ledger WHERE user_id='${userId}' ORDER BY rowid`);
const grantSql = (userId, n) => sql(`INSERT INTO ai_credits (user_id, balance) VALUES ('${userId}', ${n}) ON CONFLICT (user_id) DO UPDATE SET balance = balance + ${n}`);
const grantCli = (args) => spawnSync('node', ['scripts/grant-credits.mjs', ...args], { cwd: __dirname, encoding: 'utf8', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
const mockCall = async (p, json) => (await fetch(`${MOCK}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json || {}) })).json();
const reset = () => mockCall('/__mock/reset');
const config = (c) => mockCall('/__mock/config', c);
const calls = async () => (await (await fetch(`${MOCK}/__mock/calls`)).json()).calls;
const chat = async () => (await calls()).filter((c) => c.route === 'text');
const P = 'q' + Math.random().toString(36).slice(2, 8);
let n = 0;
const word = () => `${P}w${++n}`;
const report = () => JSON.parse(execFileSync('node', ['scripts/ai-report.mjs', '--json', '--days', '1'], { encoding: 'utf8', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } }));
const rowOf = (rep, p, k) => rep.rows.find((r) => r.provider === p && r.kind === k) || { ok: 0, fail: 0 };
const a = (path, opts = {}) => L.api(path, { base, ...opts });

async function newUser() { const u = await L.createTempUser(); return { ...u, token: await L.login(u.email, u.password) }; }
const define = (t, w, sentence) => a('/api/define', { token: t, json: sentence === undefined ? { word: w } : { word: w, sentence } });
const status = async (t) => (await a('/api/ai/status', { token: t, method: 'GET' })).body;
const audioForm = () => { const f = new FormData(); f.append('audio', new Blob([Buffer.alloc(2000, 1)], { type: 'audio/m4a' }), 'a.m4a'); f.append('target_text', 'Could you recommend a good place to eat'); f.append('card_id', randomUUID()); return f; };

async function unit() {
  const { createLlm } = require('./api/services/llmService');
  const llm = createLlm({ GROQ_API_KEY: 'k', OPENROUTER_API_KEY: 'k', GEMINI_API_KEY: 'k', TOGETHER_API_KEY: 'k', AI: { run() {} } });
  const d = llm.describe();
  L.check('A2-4 orden de la cadena de texto', d.map((p) => p.id).join() === 'groq,workers_ai,openrouter,gemini,together', d.map((p) => p.id).join());
  L.check('A2-4 OpenRouter usa un modelo gratis', d.find((p) => p.id === 'openrouter').text.endsWith(':free'));
  L.check('A2-4 Gemini estable (no el retirado)', d.find((p) => p.id === 'gemini').text === 'gemini-3.5-flash-lite');
  L.check('A2-1 Workers AI no necesita clave: aparece solo con el binding', createLlm({ AI: {} }).describe().map((p) => p.id).join() === 'workers_ai' && createLlm({}).describe().length === 0);
  L.check('A2-4 Together (pago) queda al final', d[d.length - 1].id === 'together');
  const m = createLlm({ GROQ_API_KEY: 'k', OPENROUTER_API_KEY: 'k', MISTRAL_API_KEY: 'k', GEMINI_API_KEY: 'k', TOGETHER_API_KEY: 'k' }).describe().map((p) => p.id).join();
  L.check('A2-4 Mistral (gratis) va después de OpenRouter y antes de Gemini', m === 'groq,openrouter,mistral,gemini,together', m);

  // Ver tu serie: subtítulos de YouTube (sin red: fetch simulado).
  const yt = await import('./src/lib/youtube.js');
  const tracks = [{ languageCode: 'en', kind: 'asr' }, { languageCode: 'en-US' }, { languageCode: 'es' }];
  L.check('Y-API pickEnglish: manual antes que automática', yt.pickEnglish(tracks).languageCode === 'en-US');
  L.check('Y-API pickEnglish: solo español → null', yt.pickEnglish([{ languageCode: 'es' }]) === null);
  const cues = yt.parseJson3({ events: [{ tStartMs: 2000, dDurationMs: 1000, segs: [{ utf8: 'Hello ' }, { utf8: 'there' }] }, { tStartMs: 500, dDurationMs: 100, segs: [{ utf8: '♪' }] }, { tStartMs: 0, dDurationMs: 900, segs: [{ utf8: 'Hi' }] }, { tStartMs: 9 }] });
  L.check('Y-API parseJson3: ordena, une segmentos y descarta lo sin letras', JSON.stringify(cues) === JSON.stringify([{ start: 0, end: 0.9, text: 'Hi' }, { start: 2, end: 3, text: 'Hello there' }]), JSON.stringify(cues));
  const fake = (player, timedtext) => async (url) => (/youtubei/.test(url) ? { ok: true, json: async () => player } : { ok: true, text: async () => timedtext });
  const okPlayer = { playabilityStatus: { status: 'OK' }, videoDetails: { title: 'T' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en-US', baseUrl: 'https://www.youtube.com/api/timedtext?v=x' }] } } };
  const good = await yt.fetchCaptions('abcdefghijk', fake(okPlayer, JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hi' }] }] })));
  L.check('Y-API fetchCaptions: devuelve título, pista y líneas', good.title === 'T' && good.track.lang === 'en-US' && good.cues.length === 1, JSON.stringify(good));
  const none = await yt.fetchCaptions('abcdefghijk', fake({ playabilityStatus: { status: 'OK' } }, ''));
  const es = await yt.fetchCaptions('abcdefghijk', fake({ playabilityStatus: { status: 'OK' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'es', baseUrl: 'https://www.youtube.com/x' }] } } }, ''));
  const bad = await yt.fetchCaptions('abcdefghijk', fake({ playabilityStatus: { status: 'UNPLAYABLE' } }, ''));
  const evil = await yt.fetchCaptions('abcdefghijk', fake({ ...okPlayer, captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en', baseUrl: 'https://evil.example/x' }] } } }, '{}'));
  L.check('Y-API errores: sin pistas, sin inglés, no disponible, host ajeno', none.error === 'no_captions' && es.error === 'no_english' && bad.error === 'unavailable' && evil.error === 'fetch_failed', [none.error, es.error, bad.error, evil.error].join());
}

(async () => {
  await unit();
  process.env.TEST_WRANGLER_ENV_FILE = '/dev/null';
  await mock.start(3099);
  const LOG = path.join(os.tmpdir(), `flashcardia-ai-test-${process.pid}.log`);
  const child = await L.startApi(PORT, {
    AI_MOCK_URL: MOCK, GROQ_API_KEY: 'srv-groq', OPENROUTER_API_KEY: 'srv-or', GEMINI_API_KEY: 'srv-gem', TOGETHER_API_KEY: 'srv-tg',
    DEFINE_DAILY_LIMIT: '3', TRANSLATE_DAILY_LIMIT: '3', PRONUNCIATION_DAILY_LIMIT: '1', CAPTURE_DAILY_LIMIT: '3', READING_DAILY_LIMIT: '3', ANON_DAILY_LIMIT: '2',
  }, { logFile: LOG });
  try {
    const baseline = report();
    const A = await newUser(), B = await newUser();

    // A1-1: la segunda persona no llama a la IA
    await reset();
    const w1 = word();
    const r1 = await define(A.token, w1, undefined);
    const afterA = (await chat()).length;
    const r1b = await define(B.token, w1, undefined);
    const afterB = (await chat()).length;
    L.check('A1-1 otra persona pide la misma palabra: misma respuesta y 0 llamadas nuevas', r1.status === 200 && r1b.status === 200 && afterA === 1 && afterB === 1 && JSON.stringify(r1.body) === JSON.stringify(r1b.body), `${afterA}/${afterB}`);
    L.check('A1-1 la forma de /api/define no cambió', ['word', 'spanish_meaning', 'definition', 'phonetic', 'part_of_speech', 'examples'].every((k) => k in r1.body));

    // A1-2: reutilizada no descuenta
    const U2 = await newUser();
    const w2 = word();
    const rs = [await define(U2.token, w2)];
    for (let i = 0; i < 5; i++) rs.push(await define(U2.token, w2));
    const s2 = await status(U2.token);
    L.check('A1-2 la reutilizada no descuenta: 6 pedidos 200 y used=1 (límite 3)', rs.every((r) => r.status === 200) && s2.usage.define.used === 1 && s2.usage.define.limit === 3, JSON.stringify(s2.usage.define));

    // A1-3: mayúsculas y espacios
    await reset();
    const U3 = await newUser(); const w3 = word();
    await define(U3.token, `${w3.toUpperCase()} `);
    await define(U3.token, `  ${w3}`);
    L.check('A1-3 «House » y «  house» → 1 sola llamada', (await chat()).length === 1);

    // A1-4: frase distinta
    await reset();
    const U4 = await newUser(); const w4 = word();
    const S1 = 'I need to book a table.', S2 = 'She read a good book.';
    const d1 = await define(U4.token, w4, S1), d2 = await define(U4.token, w4, S2), d3 = await define(U4.token, w4);
    const c4 = (await chat()).length;
    const d1b = await define(U4.token, w4, S1);
    L.check('A1-4 frase distinta no reutiliza (3 llamadas) y la repetida sí (0)', c4 === 3 && (await chat()).length === 3 && d1.body.examples[0] === S1 && d2.body.examples[0] === S2 && d1b.body.examples[0] === S1 && d3.body.examples[0] !== S1);

    // A1-5: traducción por línea
    await reset();
    const U5 = await newUser();
    const hi = `Hi there ${P}`, bye = `Bye ${P}`, nl = `New line ${P}`;
    await a('/api/translate', { token: U5.token, json: { lines: [hi, bye] } });
    const t2 = await a('/api/translate', { token: U5.token, json: { lines: [bye, nl] } });
    const sent = JSON.parse((await chat()).pop().body.messages[1].content).lines;
    const before = (await chat()).length;
    const t3 = await a('/api/translate', { token: U5.token, json: { lines: [hi, bye, nl] } });
    const s5 = await status(U5.token);
    L.check('A1-5 solo se pide la línea que falta, en orden y sin repetir', JSON.stringify(sent) === JSON.stringify([nl]) && JSON.stringify(t2.body.es) === JSON.stringify([`ES:${bye}`, `ES:${nl}`]), JSON.stringify(sent));
    L.check('A1-5 todo repetido → 0 llamadas y no suma uso', t3.status === 200 && (await chat()).length === before && s5.usage.translate.used === 2 && t3.body.es.length === 3, JSON.stringify(s5.usage.translate));

    // A1-6: respuesta fallida no se guarda
    await reset();
    const U6 = await newUser(); const zz = word();
    await config({ bad: [zz] });
    const bad = await define(U6.token, zz);
    const sBad = await status(U6.token);
    await config({ bad: [] });
    const before6 = (await chat()).length;
    const good = await define(U6.token, zz);
    L.check('A1-6 basura → 502 llm_failed y devuelve el uso', bad.status === 502 && bad.body.error === 'llm_failed' && sBad.usage.define.used === 0, `${bad.status} ${JSON.stringify(sBad.usage.define)}`);
    L.check('A1-6 no quedó guardado: la siguiente sí llama a la IA', good.status === 200 && (await chat()).length > before6);

    // A2-1: Workers AI responde cuando Groq falla (429 y 404)
    for (const code of [429, 404]) {
      await reset(); await config({ fail: { groq: code } });
      const U = await newUser();
      const r = await define(U.token, word());
      const order = (await calls()).map((c) => c.provider).join();
      L.check(`A2-1 Groq ${code} → responde Workers AI`, r.status === 200 && order === 'groq,workers_ai', order);
    }

    // A2-2: Whisper de respaldo
    await reset(); await config({ fail: { 'groq:audio': 500 } });
    const U7 = await newUser();
    const pr = await a('/api/pronunciation', { token: U7.token, form: audioForm() });
    const c7 = await calls();
    L.check('A2-2 Groq Whisper falla → responde Whisper de Workers AI', pr.status === 200 && pr.body.score === 100 && c7.map((c) => c.provider).join() === 'groq,workers_ai' && /whisper-large-v3-turbo/.test(c7[1].path), `${pr.status} ${JSON.stringify(pr.body)}`);

    // Ver tu serie: modo preciso (/api/transcribe) y validación de /api/youtube/captions
    await reset();
    const UT = await newUser();
    const tr = await a('/api/transcribe', { token: UT.token, form: audioForm() });
    L.check('Acompañante: /api/transcribe devuelve el texto de Whisper', tr.status === 200 && /recommend a good place/.test(tr.body.text) && tr.body.duration === 3, `${tr.status} ${JSON.stringify(tr.body)}`);
    const trAnon = await a('/api/transcribe', { form: audioForm() });
    L.check('Acompañante: /api/transcribe sin sesión → 401', trAnon.status === 401, String(trAnon.status));
    const ytBad = await a('/api/youtube/captions?v=nope', { method: 'GET', token: UT.token });
    L.check('YouTube: id inválido → 400', ytBad.status === 400, String(ytBad.status));
    const ytAnon = await a('/api/youtube/captions?v=abcdefghijk', { method: 'GET' });
    L.check('YouTube: sin sesión → 401', ytAnon.status === 401, String(ytAnon.status));

    // A2-3: foto con respaldo
    await reset(); await config({ fail: { 'groq:vision': 500 } });
    const U8 = await newUser();
    const photo = fs.readFileSync(path.join(__dirname, 'test/fixtures/ocr-test.jpg'));
    const ph = await a('/api/capture/photo', { token: U8.token, form: L.imageForm(photo, 'image/jpeg', 'a.jpg') });
    const c8 = (await calls()).filter((c) => c.route === 'vision').map((c) => c.provider).join();
    L.check('A2-3 visión de Groq falla → responde Workers AI', ph.status === 200 && ph.body.candidates?.[0]?.word === 'lighthouse' && c8 === 'groq,workers_ai', `${ph.status} ${c8}`);

    // OpenRouter salta entre modelos gratis: tanda de 3 saturada (429) -> segunda tanda; luego sigue la cadena
    await reset(); await config({ fail: { groq: 500, workers_ai: 500, openrouter: 429 } });
    const UR = await newUser();
    const orr = await define(UR.token, word());
    const orc = (await calls()).filter((c) => c.provider === 'openrouter');
    L.check('A2-4 OpenRouter saturado: prueba dos tandas de 3 modelos gratis distintos y recién después pasa a Gemini',
      orr.status === 200 && orc.length === 2 && orc.every((c) => c.body.models.length === 3 && c.body.models.every((x) => x.endsWith(':free')))
      && new Set(orc.flatMap((c) => c.body.models)).size === 6 && orc[0].body.reasoning?.enabled === false && orc[1].body.reasoning?.effort === 'low' && (await calls()).at(-1).provider === 'gemini', JSON.stringify(orc.map((c) => c.body.models)));
    // A2-4: Gemini con la clave en la cabecera y Together al final
    await reset(); await config({ fail: { groq: 500, workers_ai: 500, openrouter: 500 } });
    const U9 = await newUser();
    const g = await define(U9.token, word());
    const gc = (await calls()).filter((c) => c.provider === 'gemini');
    L.check('A2-4 Gemini: la clave va en cabecera, no en la URL', g.status === 200 && gc.length === 1 && gc[0].key === 'srv-gem' && !/key=/.test(gc[0].url));
    await reset(); await config({ fail: { groq: 500, workers_ai: 500, openrouter: 500, gemini: 500 } });
    const tg = await define(U9.token, word());
    L.check('A2-4 Together (pago) es el último', tg.status === 200 && (await calls()).map((c) => c.provider).join() === 'groq,workers_ai,openrouter,gemini,together');

    // Devolución: todos fallan
    await reset(); await config({ fail: { groq: 500, workers_ai: 500, openrouter: 500, gemini: 500, together: 500 } });
    const UA = await newUser();
    const allFail = await define(UA.token, word());
    L.check('todos los proveedores fallan → 502 y el uso no sube', allFail.status === 502 && (await status(UA.token)).usage.define.used === 0);

    // A2-5: registro por proveedor, consultable
    await reset();
    const rep = report();
    L.check('A2-5 el registro (consultable con scripts/ai-report.mjs) sube groq fail y workers_ai ok en define',
      rowOf(rep, 'groq', 'define').fail > rowOf(baseline, 'groq', 'define').fail && rowOf(rep, 'workers_ai', 'define').ok > rowOf(baseline, 'workers_ai', 'define').ok
      && rowOf(rep, 'gemini', 'define').ok > rowOf(baseline, 'gemini', 'define').ok && rep.rows.every((r) => !JSON.stringify(r).includes('srv-')));

    // A2-6: límite de pronunciación
    const UB = await newUser();
    const p1 = await a('/api/pronunciation', { token: UB.token, form: audioForm() });
    const p2 = await a('/api/pronunciation', { token: UB.token, form: audioForm() });
    const sB = await status(UB.token);
    L.check('A2-6 pronunciación: 200 y luego 429 del contrato', p1.status === 200 && p2.status === 429 && JSON.stringify(p2.body) === JSON.stringify({ error: 'daily_limit', kind: 'pronunciation', credits: 0 }), JSON.stringify(p2.body));
    L.check('A2-6 aparece en el estado de uso', JSON.stringify(sB.usage.pronunciation) === JSON.stringify({ used: 1, limit: 1 }));
    L.check('estado de uso: forma del contrato', ['define', 'translate', 'capture', 'reading', 'pronunciation'].every((k) => Number.isInteger(sB.usage[k]?.used) && Number.isInteger(sB.usage[k]?.limit)) && sB.credits === 0 && sB.mcp_url === `${base}/mcp`, JSON.stringify(sB));

    // Límite atómico
    await reset();
    const UC = await newUser();
    const burst = await Promise.all(Array.from({ length: 6 }, () => define(UC.token, word())));
    const okCount = burst.filter((r) => r.status === 200).length;
    L.check('6 pedidos simultáneos con límite 3 → exactamente 3 con 200', okCount === 3 && burst.filter((r) => r.status === 429).length === 3, burst.map((r) => r.status).join());

    // Rutas existentes: misma forma
    const UD = await newUser();
    const rd = await a('/api/reading/generate', { token: UD.token, json: { words: ['house', 'book'], level: 'B1' } });
    L.check('lectura: misma forma', rd.status === 200 && rd.body.title && rd.body.text && Array.isArray(rd.body.used_words) && rd.body.questions.length === 3, String(rd.status));
    const deck = await a('/api/data/decks', { token: UD.token, json: { title: 'Prueba' } });
    const wExt = word();
    const card = await a('/api/cards', { token: UD.token, json: { deck_id: deck.body.id, word: wExt } });
    const sD = await status(UD.token);
    L.check('extensión: POST /api/cards define con el mismo camino (201 y cuenta 1)', card.status === 201 && card.body.card?.front_word && sD.usage.define.used === 1, `${card.status} ${JSON.stringify(card.body).slice(0, 120)}`);
    const dup = await a('/api/cards', { token: B.token, json: { deck_id: (await a('/api/data/decks', { token: B.token, json: { title: 'B' } })).body.id, word: wExt } });
    L.check('extensión: la misma palabra de otra persona sale del guardado (no suma uso)', dup.status === 201 && (await status(B.token)).usage.define.used === 0);

    // Tope diario de pedidos anónimos
    sql("DELETE FROM ai_provider_daily WHERE provider = 'anon_gate'");
    await reset();
    const an = [];
    for (let i = 0; i < 3; i++) an.push(await a('/api/generate', { json: { word: 'house' } }));
    const withSession = await a('/api/generate', { token: A.token, json: { word: 'house' } });
    L.check('/api/generate sin sesión: 200, 200 y 429 del contrato al pasar el tope', an[0].status === 200 && an[1].status === 200 && an[2].status === 429 && JSON.stringify(an[2].body) === JSON.stringify({ error: 'daily_limit', kind: 'legacy', credits: 0 }), an.map((r) => r.status).join());
    L.check('/api/generate con sesión no cuenta contra el tope anónimo', withSession.status === 200);
    const ch = await a('/api/challenge', { token: A.token, json: { word: 'house', phrase: 'my house' } });
    L.check('/api/challenge: misma forma', ch.status === 200 && ch.body.score === 8 && 'feedback' in ch.body && 'improved_phrase' in ch.body);
    sql("DELETE FROM ai_provider_daily WHERE provider = 'anon_gate'");

    // ───────── E2: A4 créditos ─────────
    const CREDIT = await import('./src/services/credits.js');
    L.check('A4-2 costos por tipo: definir 1, traducir 1, pronunciar 1, lectura 3, foto 3', JSON.stringify(CREDIT.CREDIT_COST) === JSON.stringify({ define: 1, translate: 1, pronunciation: 1, reading: 3, capture: 3 }));

    const E = await newUser();
    const sE = await status(E.token);
    L.check('A4-1 usuario nuevo: saldo 0', sE.credits === 0 && balanceOf(E.id) === 0, JSON.stringify(sE.credits));

    // A4-5: script, modo de prueba y errores
    const dry = grantCli(['--email', E.email, '--amount', '10', '--json']);
    const dryOut = JSON.parse(dry.stdout || '{}');
    L.check('A4-5 sin --apply no escribe: saldo y registro intactos, dice el saldo que quedaría', dry.status === 0 && dryOut.applied === false && dryOut.before === 0 && dryOut.after === 10 && balanceOf(E.id) === 0 && ledgerOf(E.id).length === 0, dry.stdout + dry.stderr);
    const nouser = grantCli(['--email', 'nadie-existe@flashcardia.test', '--amount', '5', '--apply']);
    L.check('A4-5 correo inexistente: sale con código 1 sin escribir', nouser.status === 1, `${nouser.status}`);
    const badAmount = grantCli(['--email', E.email, '--amount', '-3', '--apply']);
    L.check('A4-5 monto inválido: sale con código 1', badAmount.status === 1);

    // A4-2: superar el límite con saldo descuenta según el tipo
    for (let i = 0; i < 3; i++) await define(E.token, word());        // define: 3/3
    for (let i = 0; i < 3; i++) await a('/api/translate', { token: E.token, json: { lines: [`line ${P} ${i} e`] } }); // translate 3/3
    for (let i = 0; i < 3; i++) await a('/api/reading/generate', { token: E.token, json: { words: ['house'], level: 'B1' } }); // reading 3/3
    await a('/api/pronunciation', { token: E.token, form: audioForm() }); // pronunciation 1/1
    const gr = grantCli(['--email', E.email, '--amount', '10', '--note', 'prueba E2', '--apply', '--json']);
    const gOut = JSON.parse(gr.stdout || '{}');
    L.check('A4-5 con --apply otorga: saldo 10 y movimiento «grant» con nota', gr.status === 0 && gOut.applied && gOut.after === 10 && balanceOf(E.id) === 10 && ledgerOf(E.id)[0]?.reason === 'grant' && ledgerOf(E.id)[0].note === 'prueba E2', gr.stdout + gr.stderr);
    const eWord = word();
    const e1 = await define(E.token, eWord);
    const e2 = await a('/api/translate', { token: E.token, json: { lines: [`line ${P} nueva e`] } });
    const e3 = await a('/api/pronunciation', { token: E.token, form: audioForm() });
    const e4 = await a('/api/reading/generate', { token: E.token, json: { words: ['house'], level: 'B1' } });
    const sE2 = await status(E.token);
    L.check('A4-2 sobre el límite con saldo: definir, traducir, pronunciar y lectura responden 200', [e1, e2, e3, e4].every((r) => r.status === 200), [e1, e2, e3, e4].map((r) => r.status).join());
    L.check('A4-2 descuenta 1+1+1+3 = 6 (saldo 4) y el contador del día no sube del límite', sE2.credits === 4 && sE2.usage.define.used === 3 && sE2.usage.reading.used === 3 && sE2.usage.pronunciation.used === 1, JSON.stringify(sE2));
    const photoE = await a('/api/capture/photo', { token: E.token, form: L.imageForm(fs.readFileSync(path.join(__dirname, 'test/fixtures/ocr-test.jpg')), 'image/jpeg', 'a.jpg') });
    // la foto aún tenía cupo (3): no descuenta
    L.check('A4-2 mientras hay cupo del día no se tocan los créditos', photoE.status === 200 && balanceOf(E.id) === 4);
    const caches = await define(E.token, eWord);
    await define(E.token, eWord.toUpperCase());
    L.check('A4-2 lo servido desde lo guardado no gasta créditos', caches.status === 200 && balanceOf(E.id) === 4);

    // A4-4: registro de movimientos
    const led = ledgerOf(E.id);
    const spends = led.filter((l) => l.reason === 'spend');
    L.check('A4-4 registro: grant +10 y spend -1 define, -1 translate, -1 pronunciation, -3 reading, todos con fecha',
      led[0].delta === 10 && spends.map((l) => `${l.kind}:${l.delta}`).sort().join() === 'define:-1,pronunciation:-1,reading:-3,translate:-1' && led.every((l) => /^\d{4}-\d\d-\d\dT/.test(l.created_at)), JSON.stringify(led.map((l) => [l.reason, l.kind, l.delta])));

    // A4-3: sin saldo → 429 del contrato
    const F = await newUser();
    for (let i = 0; i < 3; i++) await define(F.token, word());
    grantSql(F.id, 1);
    const f1 = await define(F.token, word());
    const f2 = await define(F.token, word());
    L.check('A4-3 saldo agotado: 429 {error:daily_limit, kind, credits:0}', f1.status === 200 && f2.status === 429 && JSON.stringify(f2.body) === JSON.stringify({ error: 'daily_limit', kind: 'define', credits: 0 }), JSON.stringify(f2.body));
    grantSql(F.id, 2);
    for (let i = 0; i < 3; i++) await a('/api/reading/generate', { token: F.token, json: { words: ['house'], level: 'B1' } });
    const f3 = await a('/api/reading/generate', { token: F.token, json: { words: ['house'], level: 'B1' } });
    L.check('A4-3 saldo que no alcanza (2 de 3): 429 con el saldo real y no se descuenta', f3.status === 429 && f3.body.credits === 2 && balanceOf(F.id) === 2, JSON.stringify(f3.body));

    // A4-6: forma del estado
    const sF = await status(F.token);
    L.check('A4-6 GET /api/ai/status: forma del contrato con credits real', ['define', 'translate', 'capture', 'reading', 'pronunciation'].every((k) => Number.isInteger(sF.usage[k]?.used) && Number.isInteger(sF.usage[k]?.limit)) && sF.credits === 2 && sF.mcp_url === `${base}/mcp` && Object.keys(sF).sort().join() === 'credits,mcp_url,usage', JSON.stringify(sF));

    // Sin carreras: saldo 1, límite agotado, 5 pedidos distintos a la vez
    await reset();
    const G = await newUser();
    for (let i = 0; i < 3; i++) await define(G.token, word());
    grantSql(G.id, 1);
    const race = await Promise.all(Array.from({ length: 5 }, () => define(G.token, word())));
    L.check('sin carreras: saldo 1 y 5 pedidos a la vez → exactamente un 200, cuatro 429, saldo 0 y un solo «spend»',
      race.filter((r) => r.status === 200).length === 1 && race.filter((r) => r.status === 429).length === 4 && balanceOf(G.id) === 0 && ledgerOf(G.id).filter((l) => l.reason === 'spend').length === 1, race.map((r) => r.status).join());

    // Devolución: la cadena falla estando en créditos
    await reset(); await config({ fail: { groq: 500, workers_ai: 500, openrouter: 500, gemini: 500, together: 500 } });
    const H = await newUser();
    for (let i = 0; i < 3; i++) await define(H.token, word()).catch(() => {}); // fallan y devuelven el uso
    await config({ fail: {} });
    for (let i = 0; i < 3; i++) await define(H.token, word());
    grantSql(H.id, 2);
    await config({ fail: { groq: 500, workers_ai: 500, openrouter: 500, gemini: 500, together: 500 } });
    const h1 = await define(H.token, word());
    const ledH = ledgerOf(H.id);
    L.check('devolución: la cadena falla con créditos → 502, saldo vuelve a 2 y quedan «spend» y «refund»', h1.status === 502 && balanceOf(H.id) === 2 && ledH.map((l) => `${l.reason}:${l.delta}`).join() === 'spend:-1,refund:1', `${h1.status} ${ledH.map((l) => l.reason)}`);

    // ───────── E2: A5 clave propia ─────────
    const UKEY = `ukey-groq-${randomUUID()}`, GKEY = `ukey-gem-${randomUUID()}`;
    const hg = (key = UKEY) => ({ 'X-AI-Provider': 'groq', 'X-AI-Key': key });
    const hm = (key = GKEY) => ({ 'X-AI-Provider': 'gemini', 'X-AI-Key': key });
    const keysOf = (cs) => [...new Set(cs.map((x) => x.key))];

    // A5-1: Groq con clave propia: las cinco tareas
    await reset();
    const K = await newUser();
    const target = fs.readFileSync(path.join(__dirname, 'test/fixtures/ocr-test.jpg'));
    const k = [
      await a('/api/define', { token: K.token, headers: hg(), json: { word: word() } }),
      await a('/api/translate', { token: K.token, headers: hg(), json: { lines: [`user key ${P}`] } }),
      await a('/api/reading/generate', { token: K.token, headers: hg(), json: { words: ['house'], level: 'B1' } }),
      await a('/api/capture/photo', { token: K.token, headers: hg(), form: L.imageForm(target, 'image/jpeg', 'a.jpg') }),
      await a('/api/pronunciation', { token: K.token, headers: hg(), form: audioForm() }),
    ];
    const kc = await calls();
    L.check('A5-1 Groq propia: definir, traducir, lectura, foto y pronunciar responden 200', k.every((r) => r.status === 200), k.map((r) => r.status).join());
    L.check('A5-1 todas las llamadas al proveedor llevan la clave del usuario y ninguna la del servidor', kc.length >= 5 && keysOf(kc).join() === `Bearer ${UKEY}` && kc.every((x) => x.provider === 'groq') && ['text', 'vision', 'audio'].every((r) => kc.some((x) => x.route === r)), JSON.stringify(keysOf(kc)));

    // A5-3: no cuentan límite ni créditos (con el límite de definir ya agotado y saldo)
    const K2 = await newUser();
    for (let i = 0; i < 3; i++) await define(K2.token, word());
    grantSql(K2.id, 5);
    const own = [];
    for (let i = 0; i < 3; i++) own.push(await a('/api/define', { token: K2.token, headers: hg(), json: { word: word() } }));
    const sK2 = await status(K2.token);
    L.check('A5-3 con el límite agotado: tres definiciones con clave propia → 200, uso y saldo sin cambios', own.every((r) => r.status === 200) && sK2.usage.define.used === 3 && sK2.credits === 5 && balanceOf(K2.id) === 5 && ledgerOf(K2.id).length === 0, JSON.stringify(sK2));
    const sK = await status(K.token);
    L.check('A5-3 las cinco tareas con clave propia no subieron el uso', Object.values(sK.usage).every((u) => u.used === 0), JSON.stringify(sK.usage));

    // A5-2: Gemini propia: texto y foto por Gemini; pronunciación por el camino normal
    await reset();
    const M = await newUser();
    const m = [
      await a('/api/define', { token: M.token, headers: hm(), json: { word: word() } }),
      await a('/api/translate', { token: M.token, headers: hm(), json: { lines: [`gem key ${P}`] } }),
      await a('/api/reading/generate', { token: M.token, headers: hm(), json: { words: ['house'], level: 'B1' } }),
      await a('/api/capture/photo', { token: M.token, headers: hm(), form: L.imageForm(target, 'image/jpeg', 'a.jpg') }),
    ];
    const mc = await calls();
    L.check('A5-2 Gemini propia: definir, traducir, lectura y foto → 200 solo por Gemini con la clave del usuario', m.every((r) => r.status === 200) && mc.every((x) => x.provider === 'gemini' && x.key === GKEY) && mc.some((x) => x.route === 'vision'), m.map((r) => r.status).join() + JSON.stringify(keysOf(mc)));
    await reset();
    const mp = await a('/api/pronunciation', { token: M.token, headers: hm(), form: audioForm() });
    const mpc = await calls();
    const sM = await status(M.token);
    L.check('A5-2 pronunciación con clave de Gemini va por el camino normal (clave del servidor, cuenta uso)', mp.status === 200 && mpc.length >= 1 && mpc.every((x) => x.key === 'Bearer srv-groq' && x.provider === 'groq') && sM.usage.pronunciation.used === 1, `${mp.status} ${JSON.stringify(keysOf(mpc))}`);

    // Guardado compartido con proveedor y modelo
    const wSrv = word();
    await reset(); await define(M.token, wSrv);
    const wSrv2 = word();
    await reset(); await config({ fail: { groq: 500 } }); await define(M.token, wSrv2);
    const wKey = word();
    await reset(); await a('/api/define', { token: M.token, headers: hg(), json: { word: wKey } });
    const meta = (w) => rows(`SELECT provider, model FROM ai_cache WHERE kind='define' AND cache_key='${w.toLowerCase()}'`)[0] || {};
    L.check('caché: guarda qué proveedor y modelo generó cada entrada (Groq, respaldo y clave propia)',
      meta(wSrv).provider === 'groq' && meta(wSrv).model === 'openai/gpt-oss-120b' && meta(wSrv2).provider === 'workers_ai' && /llama/.test(meta(wSrv2).model || '') && meta(wKey).provider === 'user_groq' && !!meta(wKey).model,
      JSON.stringify([meta(wSrv), meta(wSrv2), meta(wKey)]));

    // A5-4: clave inválida / sin cuota / otro error → 424 y cero llamadas con la clave del servidor
    const serverCalls = (cs) => cs.filter((x) => /srv-/.test(x.key || ''));
    const cases = [
      ['groq inválida', hg(UKEY), { invalidKeys: [UKEY] }, 'invalid'],
      ['groq sin cuota', hg(UKEY), { quotaKeys: [UKEY] }, 'quota'],
      ['gemini inválida', hm(GKEY), { invalidKeys: [GKEY] }, 'invalid'],
      ['gemini sin cuota', hm(GKEY), { quotaKeys: [GKEY] }, 'quota'],
      ['groq error 500', hg(UKEY), { fail: { groq: 500 } }, 'other'],
      ['gemini error 500', hm(GKEY), { fail: { gemini: 500 } }, 'other'],
    ];
    const N = await newUser();
    for (const [label, headers, cfg, reason] of cases) {
      await reset(); await config(cfg);
      const r = await a('/api/define', { token: N.token, headers, json: { word: word() } });
      const cs = await calls();
      L.check(`A5-4 ${label} → 424 user_key_failed/${reason} y 0 llamadas con claves del servidor`, r.status === 424 && JSON.stringify(r.body) === JSON.stringify({ error: 'user_key_failed', reason }) && serverCalls(cs).length === 0 && cs.length >= 1, `${r.status} ${JSON.stringify(r.body)} ${cs.length}`);
    }
    await reset(); await config({ invalidKeys: [UKEY] });
    const others = [
      await a('/api/translate', { token: N.token, headers: hg(), json: { lines: [`inv ${P}`] } }),
      await a('/api/reading/generate', { token: N.token, headers: hg(), json: { words: ['house'], level: 'B1' } }),
      await a('/api/capture/photo', { token: N.token, headers: hg(), form: L.imageForm(target, 'image/jpeg', 'a.jpg') }),
      await a('/api/pronunciation', { token: N.token, headers: hg(), form: audioForm() }),
    ];
    L.check('A5-4 clave inválida en traducir, lectura, foto y pronunciar → 424 y nada con la clave del servidor', others.every((r) => r.status === 424 && r.body.reason === 'invalid') && serverCalls(await calls()).length === 0, others.map((r) => r.status).join());
    const sN = await status(N.token);
    L.check('A5-4 una clave que falla no gasta límite ni créditos', Object.values(sN.usage).every((u) => u.used === 0) && sN.credits === 0);
    await reset(); await config({ invalidKeys: [UKEY] });
    const badPron = await a('/api/pronunciation', { token: N.token, headers: hg(), form: audioForm() });
    L.check('A5-4 pronunciación con clave inválida no cae a Whisper del servidor (sin llamadas srv-)', badPron.status === 424 && serverCalls(await calls()).length === 0);

    // Cabeceras mal formadas
    await reset();
    const half = await a('/api/define', { token: N.token, headers: { 'X-AI-Key': UKEY }, json: { word: word() } });
    const odd = await a('/api/define', { token: N.token, headers: { 'X-AI-Provider': 'openai', 'X-AI-Key': UKEY }, json: { word: word() } });
    L.check('cabeceras: una sola o proveedor desconocido → 400 bad_request y 0 llamadas', half.status === 400 && odd.status === 400 && half.body.error === 'bad_request' && (await calls()).length === 0);

    // A5-6: check-key y CORS
    await reset();
    const ck = await a('/api/ai/check-key', { token: N.token, headers: hg() });
    const ckm = await a('/api/ai/check-key', { token: N.token, headers: hm() });
    const ckc = await calls();
    L.check('A5-6 check-key con clave válida (Groq y Gemini) → {ok:true} sin gastar tokens (solo lista de modelos)', ck.status === 200 && ckm.status === 200 && JSON.stringify(ck.body) === '{"ok":true}' && ckc.every((x) => x.route === 'models') && ckc.length === 2, `${ck.status} ${ckm.status}`);
    await config({ invalidKeys: [UKEY, GKEY] });
    const cki = await a('/api/ai/check-key', { token: N.token, headers: hg() });
    const ckgi = await a('/api/ai/check-key', { token: N.token, headers: hm() });
    await config({ invalidKeys: [], quotaKeys: [UKEY] });
    const ckq = await a('/api/ai/check-key', { token: N.token, headers: hg() });
    L.check('A5-6 check-key con clave inválida / sin cuota → 424 del contrato', cki.status === 424 && JSON.stringify(cki.body) === '{"error":"user_key_failed","reason":"invalid"}' && ckgi.body.reason === 'invalid' && ckq.status === 424 && ckq.body.reason === 'quota');
    const ck0 = await a('/api/ai/check-key', { token: N.token });
    const ckNo = await a('/api/ai/check-key', { headers: hg() });
    const ckBad = await a('/api/ai/check-key', { token: N.token, headers: { 'X-AI-Provider': 'openai', 'X-AI-Key': UKEY } });
    L.check('A5-6 check-key sin cabeceras → 400, sin sesión → 401, proveedor desconocido → 400', ck0.status === 400 && ckNo.status === 401 && ckBad.status === 400, `${ck0.status} ${ckNo.status} ${ckBad.status}`);
    const pre = await fetch(`${base}/api/ai/check-key`, { method: 'OPTIONS', headers: { Origin: 'http://localhost:8083', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-ai-provider,x-ai-key,authorization,content-type' } });
    const allowed = (pre.headers.get('access-control-allow-headers') || '').toLowerCase();
    L.check('A5-6 CORS: el navegador puede enviar X-AI-Provider y X-AI-Key', pre.status < 300 && allowed.includes('x-ai-provider') && allowed.includes('x-ai-key') && pre.headers.get('access-control-allow-origin') === 'http://localhost:8083', `${pre.status} ${allowed}`);

    // A5-5: las claves de prueba no aparecen ni en la base ni en el registro del Worker local
    await new Promise((r) => setTimeout(r, 1500)); // deja vaciar registros en segundo plano
    const needles = [UKEY, GKEY];
    const stateRoot = '.wrangler/state/v3';
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const hits = [];
    for (const f of [...walk(path.join(stateRoot, 'd1')), LOG]) {
      const buf = fs.readFileSync(f);
      for (const nd of needles) if (buf.includes(nd)) hits.push(`${path.basename(f)}:${nd.slice(0, 9)}`);
    }
    const control = walk(path.join(stateRoot, 'd1')).some((f) => fs.readFileSync(f).includes(E.email)); // la búsqueda sí encuentra lo que está
    L.check('A5-5 la clave de prueba no aparece en ningún archivo de la base local ni en el registro del Worker', hits.length === 0 && control && fs.statSync(LOG).size > 0, hits.join() || `log ${fs.statSync(LOG).size} bytes`);
    const rep2 = JSON.stringify(report());
    L.check('A5-5 ni en el informe por proveedor (solo user_groq / user_gemini como nombres)', !needles.some((nd) => rep2.includes(nd)) && /user_groq/.test(rep2));
  } finally {
    try { process.kill(-child.pid); } catch (_) { child.kill(); }
    mock.server.close();
  }
  process.exit(L.summary());
})().catch((e) => { console.error(e); process.exit(1); });
