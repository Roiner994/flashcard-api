const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const learningService = require('../services/learningService');
const { createUsageService } = require('../services/usageService');

// Cliente NUEVO por petición para verifyOtp / refreshSession: así la sesión del usuario
// nunca queda en el cliente compartido de servicio.
function freshAuthClient() {
  const key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  return createClient(process.env.SUPABASE_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function sessionBody(data) {
  const s = data && data.session;
  if (!s || !s.access_token || !s.refresh_token) return null;
  return {
    access_token: s.access_token,
    refresh_token: s.refresh_token,
    expires_at: s.expires_at,
    user: { id: s.user.id, email: s.user.email },
  };
}

const escapeLike = (s) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

module.exports = function createExtensionRouter({ supabase, requireUser, checkSupabase }) {
  const router = express.Router();
  const usage = createUsageService(supabase);

  router.post('/extension/link', checkSupabase, requireUser, async (req, res) => {
    try {
      const { data, error } = await supabase.auth.admin.generateLink({ type: 'magiclink', email: req.user.email });
      const token_hash = data?.properties?.hashed_token;
      if (error || !token_hash) throw new Error(error?.message || 'no token');
      res.json({ token_hash });
    } catch (e) {
      console.error('Error in /api/extension/link:', e.message);
      res.status(500).json({ error: 'internal_error' });
    }
  });

  router.post('/extension/session', checkSupabase, async (req, res) => {
    const token_hash = req.body?.token_hash;
    if (typeof token_hash !== 'string' || !token_hash) return res.status(401).json({ error: 'invalid_link' });
    try {
      const { data, error } = await freshAuthClient().auth.verifyOtp({ token_hash, type: 'magiclink' });
      const body = error ? null : sessionBody(data);
      if (!body) return res.status(401).json({ error: 'invalid_link' });
      res.json(body);
    } catch (e) { res.status(401).json({ error: 'invalid_link' }); }
  });

  router.post('/extension/refresh', checkSupabase, async (req, res) => {
    const refresh_token = req.body?.refresh_token;
    if (typeof refresh_token !== 'string' || !refresh_token) return res.status(401).json({ error: 'invalid_refresh' });
    try {
      const { data, error } = await freshAuthClient().auth.refreshSession({ refresh_token });
      const body = error ? null : sessionBody(data);
      if (!body) return res.status(401).json({ error: 'invalid_refresh' });
      res.json(body);
    } catch (e) { res.status(401).json({ error: 'invalid_refresh' }); }
  });

  router.get('/decks', checkSupabase, requireUser, async (req, res) => {
    try {
      const { data, error } = await supabase
        .from('decks')
        .select('id, title, created_at, cards(count)')
        .eq('user_id', req.user.id)
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      res.json({ decks: (data || []).map((d) => ({ id: d.id, title: d.title, card_count: d.cards?.[0]?.count || 0 })) });
    } catch (e) {
      console.error('Error in /api/decks:', e.message);
      res.status(500).json({ error: 'internal_error' });
    }
  });

  router.post('/cards', checkSupabase, requireUser, async (req, res) => {
    const deck_id = typeof req.body?.deck_id === 'string' ? req.body.deck_id : '';
    const word = typeof req.body?.word === 'string' ? req.body.word.trim() : '';
    const sentence = typeof req.body?.sentence === 'string' ? req.body.sentence.trim() : '';
    if (!deck_id || !word || word.length > 60 || sentence.length > 400) return res.status(400).json({ error: 'bad_request' });
    try {
      const { data: deck, error: deckErr } = await supabase
        .from('decks').select('id').eq('id', deck_id).eq('user_id', req.user.id).maybeSingle();
      if (deckErr || !deck) return res.status(404).json({ error: 'deck_not_found' });

      const findDup = async (w) => {
        const { data } = await supabase.from('cards').select('*').eq('deck_id', deck_id).ilike('front_word', escapeLike(w)).limit(1);
        return data && data[0];
      };
      let dup = await findDup(word);
      if (dup) return res.status(409).json({ error: 'duplicate', card: dup });

      // Si el cliente ya mostró una definición (la ficha de la extensión), se guarda esa misma:
      // lo que la persona vio es lo que queda en la tarjeta, y no se gasta otra consulta a la IA.
      let def = req.body?.definition && typeof req.body.definition === 'object'
        ? learningService.sanitizeDefinition(req.body.definition, { word, sentence })
        : null;
      if (!def) {
        const { allowed } = await usage.checkAndCount(req.user.id, 'define');
        if (!allowed) return res.status(429).json({ error: 'daily_limit' });
        def = await learningService.define({ word, sentence });
      }

      if (def.word.toLowerCase() !== word.toLowerCase()) {
        dup = await findDup(def.word);
        if (dup) return res.status(409).json({ error: 'duplicate', card: dup });
      }

      const { data: card, error: insErr } = await supabase.from('cards').insert({
        deck_id,
        front_word: def.word,
        definition: def.definition,
        spanish_meaning: def.spanish_meaning,
        phonetic: def.phonetic || null,
        examples: def.examples,
        status: 'new',
        interval: 0,
        ease_factor: 2.5,
      }).select('*').single();
      if (insErr) throw new Error(insErr.message);
      res.status(201).json({ card });
    } catch (e) {
      if (e instanceof learningService.LlmFailedError) return res.status(502).json({ error: 'llm_failed' });
      console.error('Error in /api/cards:', e.message);
      res.status(500).json({ error: 'internal_error' });
    }
  });

  return router;
};
