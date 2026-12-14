// Precarga de las palabras frecuentes (A3): cada corrida de la tarea programada define un lote de palabras pendientes
// en UN pedido y las guarda en ai_cache con la misma llave que usa «definir» sin frase.
import llmService from '../../../api/services/llmService.js';
import learningService from '../../../api/services/learningService.js';
import { getMany, putMany } from './cache.js';
import { defineKey } from './keys.js';
import { createProviderLog, today } from './providerLog.js';

export const BATCH_SIZE = 10;
export const MAX_ATTEMPTS = 3;
export const KIND = 'prefill';

// Solo proveedores gratis, en orden de calidad. Tope = una cuarta parte de la cuota gratis diaria de cada uno.
// `cost`: lo que se estima que gasta un lote (en la unidad del tope).
export const PROVIDERS = [
  { id: 'groq', tokens: ['PREFILL_GROQ_TOKENS', 50000], requests: ['PREFILL_GROQ_REQUESTS', 250], cost: 1850 },
  // Workers AI queda fuera de la precarga: con lotes en modo JSON devolvió respuestas vacías (2026-12-13, 19 de 19).
  // Para volver a probarlo: PREFILL_WAI=1.
  { id: 'workers_ai', neurons: ['PREFILL_WAI_NEURONS', 2500], cost: 237, optIn: 'PREFILL_WAI' },
  { id: 'openrouter', requests: ['PREFILL_OPENROUTER_REQUESTS', 12], cost: 1 },
  // Plan gratis de Mistral: tope chico hasta medir su limite real en la consola.
  { id: 'mistral', requests: ['PREFILL_MISTRAL_REQUESTS', 50], cost: 1 },
];
const NEURONS_IN = 26.668 / 1000, NEURONS_OUT = 204.805 / 1000; // por token (llama-3.3-70b)

const cap = (env, [name, dflt]) => { const n = parseInt(env[name], 10); return Number.isFinite(n) && n >= 0 ? n : dflt; };

export const enabled = (env) => !/^(0|false|off|no)$/i.test(String(env.PRESEED_ENABLED ?? '1').trim());

// Cuanto queda hoy de cada tope para el proveedor, medido con el uso real registrado (ai_provider_daily, kind='prefill').
// Debe sobrar al menos el doble del costo estimado de un lote en cada tope (un pedido cuesta 1).
export function remaining(env, p, row) {
  const used = row || { ok: 0, fail: 0, tokens_in: 0, tokens_out: 0 };
  const checks = [];
  if (p.requests) checks.push(cap(env, p.requests) - used.ok - used.fail >= 2);
  if (p.tokens) checks.push(cap(env, p.tokens) - used.tokens_in - used.tokens_out >= 2 * p.cost);
  if (p.neurons) checks.push(cap(env, p.neurons) - (used.tokens_in * NEURONS_IN + used.tokens_out * NEURONS_OUT) >= 2 * p.cost);
  return checks.every(Boolean);
}

export async function pickProviders(env, db) {
  const { results } = await db.prepare("SELECT provider, ok, fail, tokens_in, tokens_out FROM ai_provider_daily WHERE day = ? AND kind = ?").bind(today(), KIND).all();
  const byId = new Map((results || []).map((r) => [r.provider, r]));
  return PROVIDERS.filter((p) => {
    if (p.optIn && !/^(1|true|on|yes)$/i.test(String(env[p.optIn] ?? '').trim())) return false;
    if (!remaining(env, p, byId.get(p.id))) return false;
    return llmService.createLlm(env, { only: [p.id] }).describe().length > 0; // con clave o binding
  });
}

const isOutage = (e) => !e?.response || e.response.status >= 500 || e.response.status === 429 || /timeout|All LLM providers failed/i.test(e.message || '');

// Una corrida. Devuelve un resumen (para pruebas y registros).
export async function runPrefillBatch(env) {
  const db = env.DB;
  if (!enabled(env)) return { ran: false, reason: 'disabled' };
  const { results: batch } = await db.prepare(
    `SELECT rank, word FROM ai_prefill_words WHERE status = 'pending' OR (status = 'failed' AND attempts < ?) ORDER BY rank LIMIT ?`,
  ).bind(MAX_ATTEMPTS, BATCH_SIZE).all();
  if (!batch?.length) return { ran: false, reason: 'empty' };

  const now = new Date().toISOString();
  const mark = db.prepare('UPDATE ai_prefill_words SET status = ?, attempts = attempts + ?, updated_at = ? WHERE rank = ?');
  const rankOf = new Map(batch.map((r) => [r.word, r.rank]));
  const stmts = [];
  const set = (word, status, inc) => stmts.push(mark.bind(status, inc, now, rankOf.get(word)));

  // A3-5: lo que ya esta guardado no se vuelve a generar.
  const cached = await getMany(db, 'define', batch.map((r) => defineKey(r.word)));
  const todo = [];
  for (const { word } of batch) {
    if (cached.has(defineKey(word))) set(word, 'done', 0); else todo.push(word);
  }
  if (!todo.length) { await db.batch(stmts); return { ran: true, called: false, done: 0, cached: batch.length }; }

  const providers = await pickProviders(env, db);
  if (!providers.length) { if (stmts.length) await db.batch(stmts); return { ran: false, reason: 'budget' }; }

  const log = createProviderLog();
  let out = null, used = null, outage = false;
  try {
    for (const p of providers) {
      const llm = llmService.createLlm(env, { only: [p.id], onAttempt: log.onAttempt });
      try {
        const res = await learningService.defineBatch(todo, llm, { reasoningEffort: 'low' });
        // Un lote del que no sale ni una palabra es un problema del proveedor, no de las palabras:
        // no gasta intentos y se prueba el siguiente.
        if (!res.done.length && !res.skipped.length) { console.error(`prefill ${p.id}: lote sin ninguna palabra útil`); outage = true; continue; }
        out = res; outage = false;
        used = llm.lastUsed;
        break;
      } catch (e) {
        console.error(`prefill ${p.id}:`, e.message);
        outage = isOutage(e);
        // Respuesta ilegible o rechazo del pedido: cuenta como intento fallido; un corte del proveedor, no.
        if (!outage) break;
      }
    }
  } finally {
    await log.flush(db, KIND);
  }

  let done = 0;
  if (out) {
    await putMany(db, 'define', out.done.map(({ word, value }) => [defineKey(word), value]), 'prefill', used || {});
    out.done.forEach(({ word }) => { set(word, 'done', 1); done++; });
    out.skipped.forEach((word) => set(word, 'skipped', 1));
    out.failed.forEach((word) => set(word, 'failed', 1));
  } else if (!outage) {
    todo.forEach((word) => set(word, 'failed', 1));
  }
  if (stmts.length) await db.batch(stmts);
  return { ran: true, called: true, done, skipped: out?.skipped.length ?? 0, failed: out ? out.failed.length : (outage ? 0 : todo.length), outage, provider: used?.provider ?? null };
}

export async function prefillProgress(db) {
  const { results } = await db.prepare('SELECT status, COUNT(*) AS n FROM ai_prefill_words GROUP BY status').all();
  const by = Object.fromEntries((results || []).map((r) => [r.status, r.n]));
  const n = (k) => by[k] || 0;
  return { total: n('pending') + n('done') + n('skipped') + n('failed'), done: n('done'), skipped: n('skipped'), failed: n('failed'), pending: n('pending') };
}
