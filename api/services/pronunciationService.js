// Motor de evaluación de pronunciación (opción A: Groq Whisper + comparación de texto).
// Es el único lugar que cambia si se pasa a un servicio por fonema (opción B).

const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

const EXT_BY_MIME = [
  [/m4a|mp4|aac|x-m4a/i, 'm4a'],
  [/webm/i, 'webm'],
  [/wav|wave/i, 'wav'],
  [/ogg/i, 'ogg'],
  [/mpeg|mp3/i, 'mp3'],
];

const extFor = (mimetype = '') => {
  for (const [re, ext] of EXT_BY_MIME) if (re.test(mimetype)) return ext;
  return 'm4a';
};

async function transcribe(buffer, mimetype) {
  if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY missing');
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimetype || 'audio/m4a' }), `audio.${extFor(mimetype)}`);
  form.append('model', 'whisper-large-v3');
  form.append('language', 'en');
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');
  // Sin "prompt": sesgaría la transcripción hacia el texto objetivo.
  const res = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    body: form,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Groq transcription failed (${res.status}): ${body.slice(0, 200)}`);
  }
  const json = await res.json();
  return { text: textFromWhisper(json), duration: Number(json.duration) || 0 };
}

// Whisper inventa palabras ante silencio o ruido (" you", " ."). Se descartan los segmentos que el
// propio modelo marca como "sin voz" y el texto sin letras ni números, para responder "no te
// escuchamos" en vez de marcar todo en rojo.
const NO_SPEECH_THRESHOLD = 0.6;
function textFromWhisper(json) {
  const segments = Array.isArray(json?.segments) && json.segments.length ? json.segments : null;
  const text = segments
    ? segments.filter((s) => !(Number(s.no_speech_prob) > NO_SPEECH_THRESHOLD)).map((s) => s.text || '').join('')
    : json?.text || '';
  return /[a-z0-9]/i.test(text) ? text.trim() : '';
}

const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

const CONTRACTIONS = [
  [/\bi am\b/g, "i'm"], [/\bdo not\b/g, "don't"], [/\bdoes not\b/g, "doesn't"], [/\bdid not\b/g, "didn't"],
  [/\bit is\b/g, "it's"], [/\bthat is\b/g, "that's"], [/\bwhat is\b/g, "what's"], [/\bthere is\b/g, "there's"],
  [/\byou are\b/g, "you're"], [/\bwe are\b/g, "we're"], [/\bthey are\b/g, "they're"],
  [/\bcan not\b|\bcannot\b/g, "can't"], [/\bwill not\b/g, "won't"], [/\bwould not\b/g, "wouldn't"],
  [/\bcould not\b/g, "couldn't"], [/\bshould not\b/g, "shouldn't"], [/\bis not\b/g, "isn't"],
  [/\bare not\b/g, "aren't"], [/\bwas not\b/g, "wasn't"], [/\bhave not\b/g, "haven't"],
  [/\bi will\b/g, "i'll"], [/\bi have\b/g, "i've"], [/\blet us\b/g, "let's"],
];

const clean = (s) => s.toLowerCase().replace(/[’‘`]/g, "'").replace(/[^a-z0-9'\s-]/g, ' ').replace(/-/g, ' ');
const normToken = (t) => {
  const w = clean(t).replace(/^'+|'+$/g, '').trim();
  return /^\d+$/.test(w) && Number(w) <= 20 ? NUMBERS[Number(w)] : w;
};

// Contrae el texto para que "I am" y "I'm" sean el mismo token (se aplica a ambos lados).
const tokenize = (text) => {
  let s = clean(text).replace(/\s+/g, ' ').trim();
  for (const [re, to] of CONTRACTIONS) s = s.replace(re, to);
  return s.split(' ').map(normToken).filter(Boolean);
};

const charDistance = (a, b) => {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
};

const close = (a, b) => a === b || (Math.max(a.length, b.length) >= 5 && charDistance(a, b) <= 1);

// Alineación por distancia de edición sobre tokens; devuelve, por token objetivo, si quedó emparejado.
function align(target, spoken) {
  const n = target.length, m = spoken.length;
  const cost = (i, j) => (close(target[i], spoken[j]) ? 0 : 1);
  const dp = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0));
  for (let i = 0; i <= n; i++) dp[i][0] = i;
  for (let j = 0; j <= m; j++) dp[0][j] = j;
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost(i - 1, j - 1));
  const ok = Array(n).fill(false);
  let i = n, j = m;
  while (i > 0 && j > 0) {
    if (dp[i][j] === dp[i - 1][j - 1] + cost(i - 1, j - 1)) {
      ok[i - 1] = cost(i - 1, j - 1) === 0;
      i--; j--;
    } else if (dp[i][j] === dp[i - 1][j] + 1) i--;
    else j--;
  }
  return ok;
}

function compare(targetText, transcript) {
  const display = String(targetText).split(/\s+/).filter(Boolean);
  const spoken = tokenize(transcript || '');
  // Cada palabra mostrada puede contraerse en el objetivo; se normaliza por palabra y se alinea
  // sobre tokens del objetivo ya contraído. Para mantener la correspondencia con lo mostrado,
  // se contrae por pares cuando la contracción fusiona palabras vecinas.
  const items = []; // { text, tokens[] }
  for (let k = 0; k < display.length; k++) {
    const pair = k + 1 < display.length ? `${display[k]} ${display[k + 1]}` : null;
    if (pair) {
      const t = tokenize(pair);
      if (t.length === 1) { items.push({ text: pair, tokens: t }); k++; continue; }
    }
    const t = tokenize(display[k]);
    items.push({ text: display[k], tokens: t.length ? t : [] });
  }
  const flat = [];
  items.forEach((it, idx) => it.tokens.forEach((tok) => flat.push({ tok, idx })));
  const ok = align(flat.map((f) => f.tok), spoken);
  const itemOk = items.map(() => true);
  const itemHas = items.map(() => false);
  flat.forEach((f, p) => { itemHas[f.idx] = true; if (!ok[p]) itemOk[f.idx] = false; });
  const words = items
    .map((it, idx) => ({ text: it.text, status: !itemHas[idx] || itemOk[idx] ? 'ok' : 'missed', counted: itemHas[idx] }))
    .map(({ text, status, counted }) => ({ text, status, counted }));
  const counted = words.filter((w) => w.counted);
  const okCount = counted.filter((w) => w.status === 'ok').length;
  const score = counted.length ? Math.round((okCount / counted.length) * 100) : 0;
  return { score, words: words.map(({ text, status }) => ({ text, status })) };
}

module.exports = { transcribe, compare, textFromWhisper };
