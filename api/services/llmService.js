// Cadena de proveedores de IA. Se arma por pedido desde `env` (el binding `AI` de Workers AI
// llega por c.env, no por process.env). Orden de texto: Groq -> Workers AI -> OpenRouter gratis -> Mistral gratis ->
// Gemini -> Together (pago, ultimo). Vision: Groq -> Workers AI -> Gemini. Whisper: Groq -> Workers AI.

async function post(url, payload, { headers, timeout }) {
  const res = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeout) });
  return readResponse(res);
}

async function readResponse(res) {
  if (!res.ok) {
    const error = new Error(`Request failed with status code ${res.status}`);
    error.response = { status: res.status, headers: Object.fromEntries(res.headers) };
    error.body = (await res.text().catch(() => '')).slice(0, 300);
    throw error;
  }
  return { data: await res.json() };
}

const withTimeout = (promise, ms) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
]);

// Modo prueba: solo con la API en localhost; en produccion nunca se activa.
function mockRoot(env) {
  if (env.AI_MOCK_URL && /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(env.BETTER_AUTH_URL || '')) return env.AI_MOCK_URL.replace(/\/$/, '');
  return null;
}

function parseJson(text) {
  const cleaned = String(text ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
    .replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return JSON.parse(cleaned);
}

const goodKey = (v) => (typeof v === 'string' && v && !v.includes('your_') ? v : null);

// Lista de proveedores segun lo configurado. `only`: ids permitidos (lo usa la precarga, E3).
// Tandas de modelos gratis de OpenRouter (maximo 3 por pedido). Casi todos «razonan» antes de responder y una tanda
// de precarga pasaba de 30 s: la primera tanda son los que dejan apagar el razonamiento (~9 s medidos, 2026-12-16);
// la segunda no lo permite (400 si se apaga) y va con el minimo. La lista de gratis cambia seguido: revisarla.
const OPENROUTER_BATCHES = [
  { models: ['nvidia/nemotron-3.5-super-vl:free', 'nvidia/nemotron-3.5-lightning:free', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'], reasoning: { enabled: false } },
  { models: ['z-ai/glm-5.3:free', 'google/gemma-4-31b-it:free', 'google/gemma-4-26b-a4b-it:free'], reasoning: { effort: 'low' } },
];
const OPENROUTER_BATCH = 3; // maximo que acepta `models`
function openrouterModels(env) {
  const custom = String(env.OPENROUTER_MODELS || env.OPENROUTER_MODEL || '').split(',').map((m) => m.trim()).filter(Boolean);
  if (!custom.length) return { textModel: OPENROUTER_BATCHES[0].models[0], modelBatches: OPENROUTER_BATCHES };
  const batches = [];
  for (let i = 0; i < custom.length; i += OPENROUTER_BATCH) batches.push({ models: custom.slice(i, i + OPENROUTER_BATCH) });
  return { textModel: custom[0], modelBatches: batches };
}

function buildProviders(env, only, userKey = null) {
  const mock = mockRoot(env);
  const root = (id, real) => (mock ? `${mock}/${id}` : real);
  // Clave propia del usuario: la lista es SOLO ese proveedor, nunca la cadena del servidor (A5-4).
  if (userKey?.provider === 'groq') {
    return [{ id: 'user_groq', type: 'openai', key: userKey.key, base: root('groq', 'https://api.groq.com'), chatPath: '/openai/v1/chat/completions',
      textModel: env.GROQ_MODEL || 'openai/gpt-oss-120b', visionModel: 'qwen/qwen3.8-27b', whisperModel: 'whisper-large-v3' }];
  }
  if (userKey?.provider === 'gemini') {
    const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    return [{ id: 'user_gemini', type: 'gemini', key: userKey.key, base: root('gemini', 'https://generativelanguage.googleapis.com'), textModel: model, visionModel: model }];
  }
  if (userKey) return [];
  const list = [];
  const groq = goodKey(env.GROQ_API_KEY);
  if (groq) {
    list.push({ id: 'groq', type: 'openai', key: groq, base: root('groq', 'https://api.groq.com'), chatPath: '/openai/v1/chat/completions',
      textModel: env.GROQ_MODEL || 'openai/gpt-oss-120b', visionModel: 'qwen/qwen3.8-27b', whisperModel: 'whisper-large-v3' });
  }
  if (env.AI || mock) {
    list.push({ id: 'workers_ai', type: 'workers_ai', textModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      visionModel: '@cf/qwen/qwen3.8-27b', whisperModel: '@cf/openai/whisper-large-v3-turbo' });
  }
  const openrouter = goodKey(env.OPENROUTER_API_KEY);
  if (openrouter) {
    list.push({ id: 'openrouter', type: 'openai', key: openrouter, base: root('openrouter', 'https://openrouter.ai'), chatPath: '/api/v1/chat/completions',
      // Los gratis se saturan seguido (429 del proveedor de origen). OpenRouter prueba hasta 3 modelos por pedido
      // (`models`); si toda la tanda esta saturada se prueba la siguiente. Lista propia: OPENROUTER_MODELS (coma).
      ...openrouterModels(env) });
  }
  // Plan gratis «Experiment» de Mistral (una clave, sin tarjeta).
  const mistral = goodKey(env.MISTRAL_API_KEY);
  if (mistral) {
    list.push({ id: 'mistral', type: 'openai', key: mistral, base: root('mistral', 'https://api.mistral.ai'), chatPath: '/v1/chat/completions',
      textModel: env.MISTRAL_MODEL || 'mistral-small-latest' });
  }
  const gemini = goodKey(env.GEMINI_API_KEY);
  if (gemini) {
    const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    list.push({ id: 'gemini', type: 'gemini', key: gemini, base: root('gemini', 'https://generativelanguage.googleapis.com'),
      textModel: model, visionModel: model });
  }
  const together = goodKey(env.TOGETHER_API_KEY);
  if (together) {
    list.push({ id: 'together', type: 'openai', key: together, base: root('together', 'https://api.together.xyz'), chatPath: '/v1/chat/completions',
      textModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' });
  }
  return only ? list.filter((p) => only.includes(p.id)) : list;
}

// Un 400 normalmente es un prompt mal armado y no mejora con otro proveedor; salvo clave invalida
// o JSON que el modelo no pudo cumplir, que si son cosa de ese proveedor.
function isStructural(error) {
  if (error?.response?.status !== 400) return false;
  return !/API_KEY_INVALID|API key|json_validate_failed/i.test(error.body || '');
}

async function runWorkersAi(env, model, input, timeout) {
  const mock = mockRoot(env);
  if (mock) return (await post(`${mock}/workers-ai/run/${model}`, input, { headers: {}, timeout })).data;
  if (!env.AI) throw new Error('AI binding missing');
  return withTimeout(env.AI.run(model, input), timeout);
}

// La clave propia fallo: invalid (401/403/clave invalida), quota (429/402) u other. Nunca lleva la clave en el mensaje.
class UserKeyError extends Error {
  constructor(reason) { super(`user_key_failed:${reason}`); this.code = 'user_key_failed'; this.reason = reason; }
}
function classifyKeyError(status, bodyText = '') {
  if (status === 401 || status === 403) return 'invalid';
  if (status === 400 && /API_KEY_INVALID|invalid_api_key|API key not valid/i.test(bodyText)) return 'invalid';
  if (status === 429 || status === 402) return 'quota';
  return 'other';
}
const toUserKeyError = (error) => (error instanceof UserKeyError ? error : new UserKeyError(classifyKeyError(error?.response?.status, error?.body)));

// Comprueba una clave propia sin gastar tokens (lista de modelos). Lanza UserKeyError si falla.
async function checkKey(env, { provider, key }) {
  const mock = mockRoot(env);
  const url = provider === 'groq'
    ? `${mock ? `${mock}/groq` : 'https://api.groq.com'}/openai/v1/models`
    : `${mock ? `${mock}/gemini` : 'https://generativelanguage.googleapis.com'}/v1beta/models?pageSize=1`;
  const headers = provider === 'groq' ? { Authorization: `Bearer ${key}` } : { 'x-goog-api-key': key };
  let res;
  try { res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) }); } catch { throw new UserKeyError('other'); }
  if (!res.ok) throw new UserKeyError(classifyKeyError(res.status, (await res.text().catch(() => '')).slice(0, 300)));
  return true;
}

// `userKey` ({provider, key}): la lista es solo ese proveedor y cualquier falla es UserKeyError.
function createLlm(env = {}, { onAttempt = () => {}, only = null, userKey = null } = {}) {
  let lastUsed = null;
  // Prueba cada proveedor con `fn(provider) -> { value, usage }`; cualquier falla pasa al siguiente.
  async function chain(providers, fn) {
    let lastError = null;
    for (const provider of providers) {
      try {
        const { value, usage, model } = await fn(provider);
        lastUsed = { provider: provider.id, model: model || null };
        onAttempt({ provider: provider.id, ok: true, tokensIn: usage?.prompt_tokens ?? usage?.input_tokens, tokensOut: usage?.completion_tokens ?? usage?.output_tokens });
        return value;
      } catch (error) {
        onAttempt({ provider: provider.id, ok: false });
        if (userKey) throw toUserKeyError(error); // sin respaldo del servidor y sin escribir nada de la respuesta
        console.error(`Provider ${provider.id} failed:`, error.message);
        lastError = error;
        if (isStructural(error)) throw error;
      }
    }
    throw new Error(`All LLM providers failed. Last error: ${lastError?.message}`);
  }

  const list = () => buildProviders(env, only, userKey);

  async function openai(p, messages, { jsonMode, timeout = 15000, model = p.textModel, reasoningEffort }) {
    // Con tandas (OpenRouter): se pasa a la siguiente si la tanda entera esta saturada, ya no existe o rechaza el ajuste.
    const batches = p.modelBatches && model === p.textModel ? p.modelBatches : [{ models: [model] }];
    let data;
    for (let i = 0; i < batches.length; i += 1) {
      const { models, reasoning } = batches[i];
      try {
        ({ data } = await post(`${p.base}${p.chatPath}`, {
          model: models[0], messages, response_format: jsonMode ? { type: 'json_object' } : undefined,
          models: models.length > 1 ? models : undefined, reasoning,
          // Solo Groq (gpt-oss) entiende reasoning_effort; menos razonamiento = menos tokens gastados (precarga A3).
          reasoning_effort: reasoningEffort && p.id === 'groq' ? reasoningEffort : undefined,
        }, { headers: { Authorization: `Bearer ${p.key}` }, timeout }));
        break;
      } catch (error) {
        if (i === batches.length - 1 || ![400, 404, 429, 503].includes(error?.response?.status)) throw error;
      }
    }
    const content = data.choices?.[0]?.message?.content;
    return { value: jsonMode ? parseJson(content) : content, usage: data.usage, model: data.model || model };
  }

  async function gemini(p, { system, parts, contents }, { jsonMode, timeout = 15000 }) {
    const payload = {
      contents: contents || [{ role: 'user', parts }],
      generationConfig: { responseMimeType: jsonMode ? 'application/json' : 'text/plain' },
    };
    if (system) payload.systemInstruction = { parts: [{ text: system }] };
    const { data } = await post(`${p.base}/v1beta/models/${p.textModel}:generateContent`, payload, {
      headers: { 'x-goog-api-key': p.key }, timeout,
    });
    const content = data.candidates?.[0]?.content?.parts?.[0]?.text;
    return { value: jsonMode ? parseJson(content) : content, usage: { prompt_tokens: data.usageMetadata?.promptTokenCount, completion_tokens: data.usageMetadata?.candidatesTokenCount }, model: p.textModel };
  }

  async function workersAi(p, model, messages, { jsonMode, timeout = 15000 }) {
    const r = await runWorkersAi(env, model, {
      messages, max_tokens: 1500, response_format: jsonMode ? { type: 'json_object' } : undefined,
    }, timeout);
    const out = r?.response ?? r?.result?.response ?? r?.choices?.[0]?.message?.content;
    let value;
    if (jsonMode) value = out && typeof out === 'object' ? out : parseJson(out);
    else value = typeof out === 'string' ? out : JSON.stringify(out);
    return { value, usage: r?.usage, model };
  }

  async function generateCompletion(messages, options = { jsonMode: true }) {
    const opts = { jsonMode: !!options.jsonMode, timeout: options.timeout, reasoningEffort: options.reasoningEffort };
    return chain(list(), (p) => {
      if (p.type === 'openai') return openai(p, messages, opts);
      if (p.type === 'workers_ai') return workersAi(p, p.textModel, messages, opts);
      const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n') || null;
      const contents = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
      return gemini(p, { system, contents }, opts);
    });
  }

  // Vision: una imagen + un prompt. La imagen se pasa a base64 una sola vez por pedido.
  async function generateVision({ prompt, imageBuffer, mimeType, jsonMode = true, timeout = 30000 }) {
    const providers = list().filter((p) => p.visionModel);
    if (!providers.length) throw new Error('No vision provider configured');
    const b64 = Buffer.from(imageBuffer).toString('base64');
    const messages = [{ role: 'user', content: [
      { type: 'text', text: prompt },
      { type: 'image_url', image_url: { url: `data:${mimeType};base64,${b64}` } },
    ] }];
    const opts = { jsonMode, timeout };
    return chain(providers, (p) => {
      if (p.type === 'openai') return openai(p, messages, { ...opts, model: p.visionModel });
      if (p.type === 'workers_ai') return workersAi(p, p.visionModel, messages, opts);
      return gemini(p, { parts: [{ text: prompt }, { inlineData: { mimeType, data: b64 } }] }, opts);
    });
  }

  // Whisper: Groq y luego Workers AI. Devuelve { text, segments, duration }.
  async function transcribe(buffer, mimetype, { timeout = 30000 } = {}) {
    const providers = list().filter((p) => p.whisperModel);
    if (!providers.length) throw new Error('No transcription provider configured');
    let b64 = null;
    return chain(providers, async (p) => {
      if (p.type === 'workers_ai') {
        b64 = b64 || Buffer.from(buffer).toString('base64');
        const r = await runWorkersAi(env, p.whisperModel, { audio: b64, language: 'en', task: 'transcribe' }, timeout);
        const out = r?.result ?? r;
        if (typeof out?.text !== 'string') throw new Error('invalid whisper output');
        return { value: { text: out.text, segments: out.segments, duration: Number(out.transcription_info?.duration ?? out.duration) || 0 }, model: p.whisperModel };
      }
      const form = new FormData();
      form.append('file', new Blob([buffer], { type: mimetype || 'audio/m4a' }), `audio.${extFor(mimetype)}`);
      form.append('model', p.whisperModel);
      form.append('language', 'en');
      form.append('response_format', 'verbose_json');
      form.append('temperature', '0');
      // Sin "prompt": sesgaria la transcripcion hacia el texto objetivo.
      const res = await fetch(`${p.base}/openai/v1/audio/transcriptions`, {
        method: 'POST', headers: { Authorization: `Bearer ${p.key}` }, body: form, signal: AbortSignal.timeout(timeout),
      });
      const { data } = await readResponse(res);
      return { value: { text: data.text, segments: data.segments, duration: Number(data.duration) || 0 }, model: p.whisperModel };
    });
  }

  // Para pruebas y reportes: ids en orden y modelos.
  const describe = () => list().map((p) => ({ id: p.id, text: p.textModel, vision: p.visionModel || null, whisper: p.whisperModel || null }));

  return { generateCompletion, generateVision, transcribe, describe, get lastUsed() { return lastUsed; } };
}

const EXT_BY_MIME = [[/m4a|mp4|aac|x-m4a/i, 'm4a'], [/webm/i, 'webm'], [/wav|wave/i, 'wav'], [/ogg/i, 'ogg'], [/mpeg|mp3/i, 'mp3']];
function extFor(mimetype = '') {
  for (const [re, ext] of EXT_BY_MIME) if (re.test(mimetype)) return ext;
  return 'm4a';
}

// El export por defecto sigue siendo un cliente con process.env (lo usan test-learning y quien no tenga c.env).
module.exports = createLlm(process.env);
module.exports.createLlm = createLlm;
module.exports.UserKeyError = UserKeyError;
module.exports.classifyKeyError = classifyKeyError;
module.exports.checkKey = checkKey;
