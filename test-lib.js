// Ayudas comunes de test-learning.js y test-extension.js (no es un test).
const zlib = require('zlib');
const { spawn } = require('child_process');

const API = process.env.API_URL || 'http://127.0.0.1:3056';
let ok = 0, fail = 0;
function check(name, pass, extra = '') {
  if (pass) ok++; else fail++;
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${extra ? ' -> ' + extra : ''}`);
}
const summary = () => { console.log(`\n${ok} OK, ${fail} fallos`); return fail ? 1 : 0; };

async function login(email, password) {
  const result = await api('/api/auth/sign-in/email', { json: { email, password } });
  return result.body.token;
}
async function createTempUser() {
  const email = `tmp-${Date.now()}-${Math.floor(Math.random() * 1e6)}@flashcardia.test`;
  const password = 'tmp-local-pass-1';
  const result = await api('/api/auth/sign-up/email', { json: { email, password, name: 'Test' } });
  if (!result.body.user?.id) throw new Error(`sign-up failed: ${result.status}`);
  return { id: result.body.user.id, email, password };
}
const deleteUser = async () => {};

async function api(path, { token, method = 'POST', json, form, base = API } = {}) {
  const headers = { Origin: 'http://localhost:8083' };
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
async function startApi(port, vars = {}) {
  const args = ['wrangler', 'dev', '--port', String(port), '--persist-to', '.wrangler/state'];
  const authVars = { BETTER_AUTH_SECRET: 'local-dev-only-not-a-secret', BETTER_AUTH_URL: `http://localhost:${port}`, APP_ORIGINS: 'http://localhost:8083', ...vars };
  for (const [key, value] of Object.entries(authVars)) args.push('--var', `${key}:${value}`);
  if (process.env.TEST_WRANGLER_ENV_FILE) args.push('--env-file', process.env.TEST_WRANGLER_ENV_FILE);
  const child = spawn('npx', ['--no-install', ...args], { cwd: __dirname, env: process.env, stdio: 'ignore', detached: true });
  child.kill = (signal = 'SIGTERM') => { try { process.kill(-child.pid, signal); return true; } catch { return false; } };
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null) throw new Error(`wrangler terminó: ${child.exitCode}`);
    try { await fetch(`http://127.0.0.1:${port}/api/auth/get-session`); return child; } catch (_) { await new Promise((r) => setTimeout(r, 250)); }
  }
  child.kill(); throw new Error('no arrancó la API de prueba en 60 s');
}

module.exports = { API, check, summary, login, createTempUser, deleteUser, api, imageForm, blankPng, startApi };
