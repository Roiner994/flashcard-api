import { Hono } from 'hono';
import { cors } from 'hono/cors';
import extensionAuth from './routes/extension-auth.js';
import extension from './routes/extension.js';
import learning from './routes/learning.js';
import community from './routes/community.js';
import legacy from './routes/legacy.js';
import data from './routes/data.js';
import media from './routes/media.js';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { createAuth } from './auth.js';

const app = new Hono();
app.use('/api/*', (c, next) => cors({
  origin: (origin) => (c.env.APP_ORIGINS || '').split(',').map((item) => item.trim()).includes(origin) ? origin : null,
  credentials: true, exposeHeaders: ['set-auth-token'], allowHeaders: ['Content-Type', 'Authorization'],
})(c, next));
app.route('/api/extension', extensionAuth);
app.route('/api', learning);
app.route('/api', extension);
app.route('/api/community', community);
app.route('/api/data', data);
app.route('/api/media', media);
app.route('/api', legacy);
app.on(['GET', 'POST'], '/api/auth/*', (c) => createAuth(c.env).handler(c.req.raw));

app.get('/__bench', async (c) => {
  if (c.env.ENABLE_BENCH !== '1') return c.notFound();
  const password = 'local-benchmark-password';
  const salt = new Uint8Array(16);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const pbkdf2 = (iterations) => crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  async function measure(hash, verify) {
    const hashes = [], verifies = [];
    for (let i = 0; i < 5; i++) {
      let start = Date.now();
      const value = await hash();
      hashes.push(Date.now() - start);
      start = Date.now();
      if (!await verify(value)) throw new Error('Benchmark verification failed');
      verifies.push(Date.now() - start);
    }
    return { hash_ms: hashes.sort((a, b) => a - b)[2], verify_ms: verifies.sort((a, b) => a - b)[2] };
  }
  const results = {};
  results.scrypt = await measure(() => hashPassword(password), (hash) => verifyPassword({ hash, password }));
  for (const iterations of [100000, 50000]) {
    results[`pbkdf2_${iterations}`] = await measure(() => pbkdf2(iterations), async (hash) => {
      const actual = new Uint8Array(await pbkdf2(iterations));
      return actual.every((byte, i) => byte === new Uint8Array(hash)[i]);
    });
  }
  return c.json({ results, groq_env_loaded: typeof c.env.GROQ_API_KEY === 'string' });
});

export default app;
