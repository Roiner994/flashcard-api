const { check, summary, startApi } = require('./test-lib');
const { randomUUID } = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const port = 3057;
const base = `http://127.0.0.1:${port}`;
const vars = { BETTER_AUTH_SECRET: 'local-dev-only-not-a-secret', BETTER_AUTH_URL: base, APP_ORIGINS: 'http://localhost:8083' };
const sql = (query, value) => {
  const dir = '.wrangler/state/v3/d1/miniflare-D1DatabaseObject';
  const db = fs.readdirSync(dir).find((file) => file.endsWith('.sqlite') && file !== 'metadata.sqlite');
  return JSON.parse(execFileSync('python3', ['-c', 'import sqlite3,sys,json; c=sqlite3.connect(sys.argv[1]); print(json.dumps(c.execute(sys.argv[2], (sys.argv[3],)).fetchone()))', path.join(dir, db), query, value], { encoding: 'utf8' }));
};
async function call(route, { method = 'POST', json, token, origin } = {}) {
  const headers = {};
  if (json !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  headers.Origin = origin || 'http://localhost:8083';
  const response = await fetch(base + route, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: response.status, body: await response.json().catch(() => null), headers: response.headers };
}
async function main() {
  const child = await startApi(port, vars);
  try {
    const email = `t2-${randomUUID()}@flashcardia.test`, password = 'local-password-123', newPassword = 'new-local-password-456';
    const signup = await call('/api/auth/sign-up/email', { json: { email, password, name: 'Prueba T2' }, origin: 'http://localhost:8083' });
    check('alta desde origen permitido', signup.status === 200 && signup.headers.get('access-control-allow-origin') === 'http://localhost:8083');
    if (!signup.body?.user?.id || !signup.body?.token) throw new Error(`alta falló: ${JSON.stringify(signup.body)}`);
    const token = signup.body.token, id = signup.body.user.id;
    check('T2-1 perfil con nombre', sql('SELECT full_name FROM profiles WHERE id = ?', id)?.[0] === 'Prueba T2');
    check('hash PBKDF2 predeterminado', sql('SELECT password FROM account WHERE userId = ?', id)?.[0]?.startsWith('pbkdf2$30000$'));
    const link = () => call('/api/extension/link', { token });
    const missing = await call('/api/extension/link');
    const fake = await call('/api/extension/link', { token: 'falso' });
    const linked = await link();
    check('T2-2 requireUser: sin token y falso', missing.status === 401 && missing.body?.error === 'unauthorized' && fake.status === 401 && fake.body?.error === 'unauthorized');
    check('T2-2 requireUser: token válido', linked.status === 200 && !!linked.body?.token_hash);
    const exchange = () => call('/api/extension/session', { json: { token_hash: linked.body.token_hash } });
    const ext = await exchange();
    const replay = await exchange();
    const invalidLink = await call('/api/extension/session', { json: { token_hash: 'falso' } });
    const refresh = await call('/api/extension/refresh', { json: { refresh_token: ext.body?.refresh_token } });
    const invalidRefresh = await call('/api/extension/refresh', { json: { refresh_token: 'falso' } });
    check('T2-4 canje crea sesión propia', ext.status === 200 && ext.body.access_token !== token && ext.body.access_token === ext.body.refresh_token && ext.body.user.id === id && typeof ext.body.expires_at === 'number');
    check('T2-4 canje de un solo uso y falso', replay.status === 401 && replay.body?.error === 'invalid_link' && invalidLink.status === 401 && invalidLink.body?.error === 'invalid_link');
    check('T2-4 refresh válido y falso', refresh.status === 200 && JSON.stringify(refresh.body) === JSON.stringify(ext.body) && invalidRefresh.status === 401 && invalidRefresh.body?.error === 'invalid_refresh');
    const wrongChange = await call('/api/auth/change-password', { token, json: { currentPassword: 'wrong-password', newPassword } });
    const oldLogin = await call('/api/auth/sign-in/email', { json: { email, password } });
    const change = await call('/api/auth/change-password', { token, json: { currentPassword: password, newPassword } });
    const oldAfter = await call('/api/auth/sign-in/email', { json: { email, password } });
    const newLogin = await call('/api/auth/sign-in/email', { json: { email, password: newPassword } });
    check('T2-3 contraseña incorrecta no cambia la clave', wrongChange.status >= 400 && oldLogin.status === 200);
    check('T2-3 cambio y acceso con clave nueva', change.status === 200 && oldAfter.status === 401 && newLogin.status === 200);
    await call('/api/auth/sign-out', { token });
    const closed = await link();
    const stillValid = await call('/api/extension/refresh', { json: { refresh_token: ext.body.refresh_token } });
    check('T2-2 sesión cerrada rechazada', closed.status === 401 && closed.body?.error === 'unauthorized');
    check('T2-4 cerrar app conserva sesión extensión', stillValid.status === 200);
    const social = await call('/api/auth/sign-in/social', { json: { provider: 'google', idToken: { token: 'invalido' } } });
    check('T2-5 Google ausente devuelve error claro', social.status >= 400 && social.status < 500 && JSON.stringify(social.body).toLowerCase().includes('provider'));
    const evil = await call('/api/auth/sign-up/email', { json: { email: `evil-${email}`, password, name: 'Evil' }, origin: 'http://evil.test' });
    check('T2-6 origen no autorizado rechazado', evil.status === 403);
  } finally { try { process.kill(-child.pid); } catch {} }
  process.exitCode = summary();
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
