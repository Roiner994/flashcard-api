// Pruebas de C1 (define, capture/photo, reading/generate). Requiere la API en API_URL (3056 por defecto),
// Supabase local y las variables SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY.
const fs = require('fs');
const L = require('./test-lib');
const PHOTO = process.env.PHOTO_PATH || '/private/tmp/claude-501/s/386066891325/scratchpad/ocr-test.jpg';

(async () => {
  const user = await L.createTempUser();
  const token = await L.login(user.email, user.password);
  const photo = fs.readFileSync(PHOTO);
  let limitApi;
  try {
    // C1-1 sin sesión
    const a = await L.api('/api/define', { json: { word: 'book' } });
    const b = await L.api('/api/capture/photo', { form: L.imageForm(photo, 'image/jpeg', 'a.jpg') });
    const c = await L.api('/api/reading/generate', { json: { words: ['a'], level: 'B1' } });
    L.check('C1-1 sin sesión → 401 en las tres rutas', [a, b, c].every((r) => r.status === 401 && r.body.error === 'unauthorized'), [a, b, c].map((r) => r.status).join(','));

    // C1-2 define según el uso en la frase
    const d = await L.api('/api/define', { token, json: { word: 'book', sentence: 'I need to book a table for two.' } });
    const db = d.body;
    L.check('C1-2 define devuelve campos y sentido «reservar»', d.status === 200 && db.word === 'book' && /reserv/i.test(db.spanish_meaning) && db.definition && db.phonetic && !/\//.test(db.phonetic) && db.part_of_speech && db.examples[0] === 'I need to book a table for two.', `${d.status} ${d.ms}ms ${JSON.stringify(db)}`);
    const d2 = await L.api('/api/define', { token, json: { word: 'booked', sentence: 'We booked a hotel.' } });
    L.check('C1-2b define devuelve la forma base («booked» → book)', d2.status === 200 && d2.body.word.toLowerCase() === 'book', `${d2.ms}ms ${d2.body.word}`);
    const d3 = await L.api('/api/define', { token, json: { word: '' } });
    L.check('C1-2c define sin palabra → 400 bad_request', d3.status === 400 && d3.body.error === 'bad_request');

    // C1-3 foto con texto
    const p = await L.api('/api/capture/photo', { token, form: L.imageForm(photo, 'image/jpeg', 'ocr.jpg', { known_words: JSON.stringify(['Trim', 'POLISH']) }) });
    const cands = p.body.candidates || [];
    const words = cands.map((x) => x.word.toLowerCase());
    L.check('C1-3 foto → texto leído y ≤12 candidatos con significado y frase', p.status === 200 && /lighthouse/i.test(p.body.text) && cands.length >= 1 && cands.length <= 12 && cands.every((x) => x.word && x.spanish_meaning && x.sentence && p.body.text.replace(/\s+/g, ' ').toLowerCase().includes(x.sentence.replace(/\s+/g, ' ').toLowerCase())), `${p.status} ${p.ms}ms ${cands.length} candidatos`);
    L.check('C1-3b no repite conocidas (sin mayúsculas) ni duplicados', !words.includes('trim') && !words.includes('polish') && new Set(words).size === words.length, words.join(', '));

    // C1-4 sin texto / no imagen / grande
    const e1 = await L.api('/api/capture/photo', { token, form: L.imageForm(L.blankPng(), 'image/png', 'blank.png') });
    L.check('C1-4 foto sin texto → 422 no_text', e1.status === 422 && e1.body.error === 'no_text', `${e1.status} ${e1.ms}ms`);
    const e2 = await L.api('/api/capture/photo', { token, form: L.imageForm(Buffer.from('esto no es una imagen, solo texto plano'), 'text/plain', 'a.txt') });
    L.check('C1-4b archivo que no es imagen → 400', e2.status === 400 && e2.body.error === 'bad_upload', String(e2.status));
    const e2b = await L.api('/api/capture/photo', { token, form: L.imageForm(Buffer.from('texto plano disfrazado de imagen'), 'image/jpeg', 'a.jpg') });
    L.check('C1-4c texto con tipo jpeg → 400', e2b.status === 400, String(e2b.status));
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5 * 1024 * 1024)]);
    const e3 = await L.api('/api/capture/photo', { token, form: L.imageForm(big, 'image/jpeg', 'big.jpg') });
    L.check('C1-4d más de 4 MB → 413 too_large', e3.status === 413 && e3.body.error === 'too_large', String(e3.status));

    // C1-5 lectura
    const rw = ['luggage', 'delay', 'schedule'];
    const r = await L.api('/api/reading/generate', { token, json: { words: rw, level: 'B1', topic: 'airport' } });
    const rb = r.body;
    const n = (rb.text || '').trim().split(/\s+/).length;
    L.check('C1-5 lectura: título, 120–220 palabras, usa las palabras, 3 preguntas de 3 opciones', r.status === 200 && rb.title && n >= 120 && n <= 220 && rb.used_words?.length >= 1 && rb.used_words.every((w) => rw.includes(w)) && rb.questions?.length === 3 && rb.questions.every((q) => q.question && q.options.length === 3 && Number.isInteger(q.answer_index) && q.answer_index >= 0 && q.answer_index <= 2), `${r.status} ${r.ms}ms ${n} palabras, usadas: ${(rb.used_words || []).join(',')}`);
    const r2 = await L.api('/api/reading/generate', { token, json: { words: rw, level: 'C2' } });
    const r3 = await L.api('/api/reading/generate', { token, json: { words: [], level: 'B1' } });
    L.check('C1-5b nivel o palabras inválidos → 400 bad_request', r2.status === 400 && r3.status === 400 && r2.body.error === 'bad_request');

    // C1-6 tope diario (segunda instancia con tope en 1, usuario sin uso previo)
    limitApi = await L.startApi(3057, { DEFINE_DAILY_LIMIT: '1', READING_DAILY_LIMIT: '1', CAPTURE_DAILY_LIMIT: '1' });
    const u2 = await L.createTempUser();
    const t2 = await L.login(u2.email, u2.password);
    const base = 'http://127.0.0.1:3057';
    const l1 = await L.api('/api/define', { token: t2, base, json: { word: 'luggage' } });
    const l2 = await L.api('/api/define', { token: t2, base, json: { word: 'delay' } });
    const l3 = await L.api('/api/define', { token: t2, base, json: { word: '' } });
    L.check('C1-6 con tope 1: primera 200, segunda 429 daily_limit', l1.status === 200 && l2.status === 429 && l2.body.error === 'daily_limit', `${l1.status},${l2.status}`);
    L.check('C1-6b un 400 no cuenta como uso (límite ya alcanzado → 400 por validar primero)', l3.status === 400, String(l3.status));
    const t3 = await L.api('/api/capture/photo', { token: t2, base, form: L.imageForm(photo, 'image/jpeg', 'ocr.jpg') });
    const t4 = await L.api('/api/capture/photo', { token: t2, base, form: L.imageForm(photo, 'image/jpeg', 'ocr.jpg') });
    L.check('C1-6c capture: 200 y luego 429', t3.status === 200 && t4.status === 429 && t4.body.error === 'daily_limit', `${t3.status},${t4.status}`);
    const g1 = await L.api('/api/reading/generate', { token: t2, base, json: { words: ['delay'], level: 'A2' } });
    const g2 = await L.api('/api/reading/generate', { token: t2, base, json: { words: ['delay'], level: 'A2' } });
    L.check('C1-6d reading: 200 y luego 429', g1.status === 200 && g2.status === 429, `${g1.status},${g2.status}`);
    await L.deleteUser(u2.id);
  } finally {
    if (limitApi) limitApi.kill();
    await L.deleteUser(user.id);
  }
  process.exit(L.summary());
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
