// Servidor falso de proveedores de IA para la suite (no gasta cuota). Imita Groq, OpenRouter, Together,
// Gemini y Workers AI (POST /workers-ai/run/<modelo>). Se controla con /__mock/*.
const http = require('node:http');

const state = { fail: {}, bad: [], skip: [], invalidKeys: [], quotaKeys: [], calls: [], whisperText: 'Could you recommend a good place to eat' };

const WORDS150 = Array.from({ length: 150 }, (_, i) => `word${i}`).join(' ');

function respond(system, user, extra = {}) {
  const u = typeof user === 'string' ? user : '';
  if (/LOTE DE PALABRAS/.test(system)) {
    const words = JSON.parse(u).words;
    return { items: words.map((w) => {
      if (state.skip.includes(w.toLowerCase())) return { input: w, skip: true };
      if (state.bad.includes(w.toLowerCase())) return { input: w, skip: false, word: w, spanish_meaning: '', definition: '', examples: [] }; // item invalido
      return { input: w, skip: false, word: w, spanish_meaning: `significado de ${w}`, definition: `meaning of ${w}`, phonetic: 'fəˈnɛtɪk', part_of_speech: 'noun', examples: [`An example with ${w}.`] };
    }) };
  }
  if (/diccionario inglés-español/.test(system)) {
    const word = (u.match(/Palabra o frase: "([^"]*)"/) || [])[1] || 'x';
    if (state.bad.includes(word.toLowerCase())) return 'esto no es json {{';
    return { word: word.toLowerCase(), spanish_meaning: `significado de ${word}`, definition: `meaning of ${word}`, phonetic: 'fəˈnɛtɪk', part_of_speech: 'noun', examples: [`An example with ${word}.`] };
  }
  if (/Traduce cada línea/.test(system)) {
    const lines = JSON.parse(u).lines;
    if (lines.some((l) => state.bad.includes(l.toLowerCase()))) return 'esto no es json {{';
    return { es: lines.map((l) => `ES:${l}`) };
  }
  if (/lecturas graduadas/.test(system)) {
    const words = (u.match(/Palabras: (.*)/) || [])[1] || 'word0';
    return { title: 'A reading', text: `${words.split(', ').join(' ')} ${WORDS150}`, used_words: words.split(', '),
      questions: [0, 1, 2].map((i) => ({ question: `Q${i}?`, options: ['a', 'b', 'c'], answer_index: 0 })) };
  }
  if (/Transcribe exactamente/.test(extra.prompt || '')) return { text: 'The old lighthouse stands on the cliff above the sea.' };
  if (/profesor de inglés/.test(system)) return { candidates: [{ word: 'lighthouse', spanish_meaning: 'faro', sentence: 'The old lighthouse stands on the cliff above the sea.' }] };
  if (/coach de pronunciación/.test(system)) return { tip: 'Practica la palabra despacio.' };
  if (/helpful language learning assistant/.test(system)) return { word: 'x', definition: 'd', spanish_meaning: 's', phonetic: 'p', examples: ['a', 'b', 'c'], audio_text: 'x' };
  if (/strict but helpful language tutor/.test(system)) return { score: 8, feedback: 'ok', improved_phrase: 'better' };
  return { ok: true };
}

const failFor = (provider, route) => state.fail[`${provider}:${route}`] ?? state.fail[provider];
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

function chatParts(messages) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const userMsg = messages.filter((m) => m.role === 'user').pop();
  const content = userMsg?.content;
  if (Array.isArray(content)) return { system, user: '', prompt: content.find((p) => p.type === 'text')?.text || '', vision: true };
  return { system, user: content, prompt: '', vision: false };
}

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  const ctype = req.headers['content-type'] || '';
  const body = /json/.test(ctype) && raw.length ? JSON.parse(raw.toString()) : null;

  if (path === '/__mock/reset') { state.fail = {}; state.bad = []; state.skip = []; state.invalidKeys = []; state.quotaKeys = []; state.calls = []; state.whisperText = 'Could you recommend a good place to eat'; return json(res, 200, { ok: true }); }
  if (path === '/__mock/config') { Object.assign(state, { fail: body.fail ?? state.fail, bad: (body.bad ?? state.bad).map((w) => w.toLowerCase()), skip: (body.skip ?? state.skip).map((w) => w.toLowerCase()), whisperText: body.whisperText ?? state.whisperText, invalidKeys: body.invalidKeys ?? state.invalidKeys, quotaKeys: body.quotaKeys ?? state.quotaKeys }); return json(res, 200, { ok: true }); }
  if (path === '/__mock/calls') return json(res, 200, { calls: state.calls });

  const m = path.match(/^\/(groq|openrouter|mistral|together|gemini|workers-ai)\//);
  if (!m) return json(res, 404, { error: 'unknown' });
  const provider = m[1] === 'workers-ai' ? 'workers_ai' : m[1];
  const record = (route, extra = {}) => state.calls.push({ provider, route, path, key: req.headers.authorization || req.headers['x-goog-api-key'] || null, url: req.url, body, ...extra });

  // Claves de usuario: invalidas (401 / 400 API_KEY_INVALID de Gemini) o sin cuota (429)
  const sentKey = (req.headers.authorization || '').replace(/^Bearer /, '') || req.headers['x-goog-api-key'] || '';
  const keyProblem = () => {
    if (state.invalidKeys.includes(sentKey)) return provider === 'gemini' ? [400, { error: { status: 'INVALID_ARGUMENT', message: 'API key not valid.', details: [{ reason: 'API_KEY_INVALID' }] } }] : [401, { error: { message: 'Invalid API Key', code: 'invalid_api_key' } }];
    if (state.quotaKeys.includes(sentKey)) return [429, { error: { message: 'quota exceeded' } }];
    return null;
  };

  // Comprobacion de clave (lista de modelos, no gasta tokens)
  if (req.method === 'GET' && /\/models$/.test(path)) {
    record('models');
    const problem = keyProblem();
    if (problem) return json(res, problem[0], problem[1]);
    return json(res, 200, { data: [], models: [] });
  }

  // Whisper
  if (/\/audio\/transcriptions$/.test(path) || /whisper/.test(path)) {
    record('audio');
    const problem = keyProblem();
    if (problem) return json(res, problem[0], problem[1]);
    const status = failFor(provider, 'audio');
    if (status) return json(res, status, { error: 'mock failure' });
    const result = { text: ` ${state.whisperText}`, segments: [{ text: ` ${state.whisperText}`, no_speech_prob: 0.01 }], duration: 3 };
    if (provider === 'workers_ai') return json(res, 200, { text: result.text, segments: result.segments, transcription_info: { duration: 3 } });
    return json(res, 200, result);
  }

  let system = '', user = '', prompt = '', vision = false;
  if (provider === 'gemini') {
    system = body?.systemInstruction?.parts?.[0]?.text || '';
    const parts = body?.contents?.[0]?.parts || [];
    vision = parts.some((p) => p.inlineData);
    user = vision ? '' : parts[0]?.text || '';
    prompt = vision ? parts[0]?.text || '' : '';
  } else {
    ({ system, user, prompt, vision } = chatParts(body?.messages || []));
  }
  const route = vision ? 'vision' : 'text';
  record(route, { system: system.slice(0, 60) });
  const problem = keyProblem();
  if (problem) return json(res, problem[0], problem[1]);
  const status = failFor(provider, route);
  if (status) return json(res, status, { error: 'mock failure' });
  let out = respond(system, user, { prompt });
  const content = typeof out === 'string' ? out : JSON.stringify(out);
  const usage = { prompt_tokens: 100, completion_tokens: 50 };
  if (provider === 'gemini') return json(res, 200, { candidates: [{ content: { parts: [{ text: content }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 } });
  if (provider === 'workers_ai') return json(res, 200, { response: typeof out === 'string' ? out : out, usage });
  return json(res, 200, { choices: [{ message: { content } }], usage });
});

function start(port = 3099) {
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
module.exports = { start, server };
if (require.main === module) start().then(() => console.log('mock-ai en 3099'));
