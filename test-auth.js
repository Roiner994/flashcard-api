const { check, summary } = require('./test-lib');
const API = process.env.API_URL || 'http://127.0.0.1:3055';
const { randomUUID } = require('crypto');

async function main() {
  const email = `t0-${randomUUID()}@flashcardia.test`;
  const password = 'local-test-password-123';
  const call = async (label, path, options) => {
    const headers = { Origin: 'http://localhost:8083' };
    if (options.json) headers['Content-Type'] = 'application/json';
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    const start = Date.now();
    const response = await fetch(`${API}${path}`, { method: options.method || 'POST', headers, body: options.json ? JSON.stringify(options.json) : undefined });
    const result = { status: response.status, body: await response.json(), ms: Date.now() - start };
    console.log(`${label}: ${result.ms} ms (HTTP ${result.status})`);
    return result;
  };
  const signup = await call('Alta', '/api/auth/sign-up/email', { json: { email, password, name: 'Test' } });
  check('alta devuelve token', signup.status === 200 && typeof signup.body.token === 'string');
  const signin = await call('Ingreso', '/api/auth/sign-in/email', { json: { email, password } });
  check('ingreso devuelve token', signin.status === 200 && typeof signin.body.token === 'string');
  const session = await call('Sesión', '/api/auth/get-session', { method: 'GET', token: signup.body.token });
  check('Bearer devuelve usuario UUID', session.status === 200 && session.body?.user?.email === email && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(session.body?.user?.id || ''));
  const invalid = await call('Contraseña incorrecta', '/api/auth/sign-in/email', { json: { email, password: 'incorrect-password' } });
  check('contraseña incorrecta devuelve 401', invalid.status === 401);
  const duplicate = await call('Correo duplicado', '/api/auth/sign-up/email', { json: { email, password, name: 'Test' } });
  check('correo duplicado devuelve error', duplicate.status >= 400);
  process.exitCode = summary();
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
