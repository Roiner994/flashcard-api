// Ayudas comunes de test-learning.js y test-extension.js (no es un test).
const zlib = require('zlib');
const { spawn } = require('child_process');

const API = process.env.API_URL || 'http://127.0.0.1:3056';
const SB = process.env.SUPABASE_URL || 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;

let ok = 0, fail = 0;
function check(name, pass, extra = '') {
  if (pass) ok++; else fail++;
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${extra ? ' -> ' + extra : ''}`);
}
const summary = () => { console.log(`\n${ok} OK, ${fail} fallos`); return fail ? 1 : 0; };

async function sb(path, init = {}, key = SERVICE) {
  const r = await fetch(`${SB}${path}`, { ...init, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers || {}) } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function login(email, password) {
  const r = await sb('/auth/v1/token?grant_type=password', { method: 'POST', body: JSON.stringify({ email, password }) }, ANON);
  return r.body.access_token;
}
async function createTempUser() {
  const email = `tmp-${Date.now()}-${Math.floor(Math.random() * 1e6)}@flashcardia.test`;
  const password = 'tmp-local-pass-1';
  const r = await sb('/auth/v1/admin/users', { method: 'POST', body: JSON.stringify({ email, password, email_confirm: true }) });
  return { id: r.body.id, email, password };
}
const deleteUser = (id) => sb(`/auth/v1/admin/users/${id}`, { method: 'DELETE' });

async function api(path, { token, method = 'POST', json, form, base = API } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  const t0 = Date.now();
  const r = await fetch(`${base}${path}`, { method, headers, body });
  return { status: r.status, body: await r.json().catch(() => ({})), ms: Date.now() - t0 };
}

function imageForm(buffer, type, filename, extra = {}) {
  const f = new FormData();
  f.append('image', new Blob([buffer], { type }), filename);
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return f;
}

// PNG liso (sin texto) generado sin dependencias.
function blankPng(w = 200, h = 200) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 255)]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// Levanta otra instancia de la API con variables extra (p. ej. tope en 1).
async function startApi(port, env) {
  const child = spawn('node', ['api/index.js'], { cwd: __dirname, env: { ...process.env, ...env, PORT: String(port) }, stdio: 'ignore' });
  for (let i = 0; i < 40; i++) {
    try { await fetch(`http://127.0.0.1:${port}/api/decks`); return child; } catch (_) { await new Promise((r) => setTimeout(r, 250)); }
  }
  child.kill(); throw new Error('no arrancó la API de prueba');
}

module.exports = { API, SB, ANON, SERVICE, check, summary, sb, login, createTempUser, deleteUser, api, imageForm, blankPng, startApi };
