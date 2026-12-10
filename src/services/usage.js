const DEFAULT_LIMITS = { define: 300, capture: 30, reading: 20 };
const ENV_NAMES = { define: 'DEFINE_DAILY_LIMIT', capture: 'CAPTURE_DAILY_LIMIT', reading: 'READING_DAILY_LIMIT' };

export function limitFor(kind, env = {}) {
  const n = parseInt(env[ENV_NAMES[kind]], 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_LIMITS[kind];
}

export function createUsageService(db, env = {}) {
  async function checkAndCount(userId, kind, limit = limitFor(kind, env)) {
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const row = await db.prepare('SELECT COUNT(*) AS count FROM ai_usage WHERE user_id = ? AND kind = ? AND created_at >= ?')
      .bind(userId, kind, startOfDay.toISOString()).first();
    if ((row?.count || 0) >= limit) return { allowed: false };
    await db.prepare('INSERT INTO ai_usage (id, user_id, kind) VALUES (?, ?, ?)')
      .bind(crypto.randomUUID(), userId, kind).run();
    return { allowed: true };
  }
  return { checkAndCount };
}
