const DEFAULT_LIMITS = { define: 300, capture: 30, reading: 20 };
const ENV_NAMES = { define: 'DEFINE_DAILY_LIMIT', capture: 'CAPTURE_DAILY_LIMIT', reading: 'READING_DAILY_LIMIT' };

// Tope diario leído en cada llamada (así se puede cambiar por variable de entorno).
function limitFor(kind) {
  const n = parseInt(process.env[ENV_NAMES[kind]], 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_LIMITS[kind];
}

/**
 * Cuenta las filas de ai_usage del día UTC. Si ya llegó al tope devuelve { allowed:false };
 * si no, inserta una fila y devuelve { allowed:true }.
 */
function createUsageService(supabase) {
  async function checkAndCount(userId, kind, limit = limitFor(kind)) {
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const { count, error } = await supabase
      .from('ai_usage')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('kind', kind)
      .gte('created_at', startOfDay.toISOString());
    if (error) throw new Error(error.message);
    if ((count || 0) >= limit) return { allowed: false };
    const { error: insertError } = await supabase.from('ai_usage').insert({ user_id: userId, kind });
    if (insertError) throw new Error(insertError.message);
    return { allowed: true };
  }
  return { checkAndCount };
}

module.exports = { createUsageService, limitFor };
