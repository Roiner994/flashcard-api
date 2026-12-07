const express = require('express');
const cors = require('cors');
require('dotenv').config();
const llmService = require('./services/llmService');
const { supabase } = require('./lib/supabase');
const multer = require('multer');
const requireUser = require('./middleware/requireUser');
const pronunciationService = require('./services/pronunciationService');
const createLearningRouter = require('./routes/learning');
const createExtensionRouter = require('./routes/extension');

const app = express();

// Middleware
app.use(cors());
app.use(express.json());

const checkSupabase = (req, res, next) => {
  if (!supabase) {
    return res.status(503).json({ error: 'Supabase service is not configured. Please set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env' });
  }
  next();
};

// ── Auth Metadata Cache ──────────────────────────────────────────────
// Instead of calling auth.admin.getUserById() for every user on every request,
// we fetch all users once and refresh the cache periodically.
const AUTH_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
let authMetadataCache = new Map(); // userId -> { full_name, avatar_url }
let cacheReady = false;

async function refreshAuthCache() {
  if (!supabase) return;
  try {
    const { data: { users }, error } = await supabase.auth.admin.listUsers({ perPage: 1000 });
    if (error) {
      console.error('Failed to refresh auth cache:', error.message);
      return;
    }
    const newCache = new Map();
    for (const user of users) {
      const meta = user.user_metadata || {};
      newCache.set(user.id, {
        full_name: meta.full_name || meta.name || null,
        avatar_url: meta.avatar_url || meta.picture || null,
      });
    }
    authMetadataCache = newCache;
    cacheReady = true;
    console.log(`Auth cache refreshed: ${newCache.size} users`);
  } catch (err) {
    console.error('Auth cache refresh error:', err.message);
  }
}

function getAuthMeta(userId) {
  return authMetadataCache.get(userId) || { full_name: null, avatar_url: null };
}

// Middleware: ensure cache is warm before serving community endpoints
const ensureCacheReady = async (req, res, next) => {
  if (!cacheReady) {
    await refreshAuthCache();
  }
  next();
};

// Refresh cache on startup and every 5 minutes
refreshAuthCache();
setInterval(refreshAuthCache, AUTH_CACHE_TTL_MS);

app.post('/api/generate', async (req, res) => {
  const { word } = req.body;

  if (!word) {
    return res.status(400).json({ error: 'Word is required' });
  }

  try {
    const flashcardData = await llmService.generateCompletion([
      {
        role: 'system',
        content: `You are a helpful language learning assistant. 
        Generate a valid JSON object for a language learning flashcard for the given word.
        The JSON must strictly follow this schema:
        {
          "word": "item (string)",
          "definition": "string (in English)",
          "spanish_meaning": "string",
          "phonetic": "string (IPA)",
          "examples": ["string", "string", "string"],
          "audio_text": "string (simple text to be read by a TTS engine)"
        }
        Ensure the response is ONLY valid JSON.`
      },
      {
        role: 'user',
        content: `Generate a flashcard for the word: "${word}"`
      }
    ]);

    res.json(flashcardData);
  } catch (error) {
    console.error('Error in /api/generate:', error.message);
    res.status(500).json({ 
      error: 'Failed to generate flashcard', 
      details: error.message 
    });
  }
});

app.post('/api/challenge', async (req, res) => {
  const { word, phrase } = req.body;

  if (!word || !phrase) {
    return res.status(400).json({ error: 'Both "word" and "phrase" are required' });
  }

  try {
    const resultData = await llmService.generateCompletion([
      {
        role: 'system',
        content: `You are a strict but helpful language tutor. 
        Evaluate the user's sentence based on their usage of the specific target word.
        
        Return a valid JSON object with the following fields:
        - "score": integer (1-10), indicating how well the word was used.
        - "feedback": string, a brief explanation of the score and if the word was used correctly.
        - "improved_phrase": string, a better or corrected version of the sentence. If the original is perfect, improve it stylistically or simple return the original.

        Ensure the response is ONLY valid JSON.`
      },
      {
        role: 'user',
        content: `Target word: "${word}"
        User phrase: "${phrase}"`
      }
    ]);

    res.json(resultData);
  } catch (error) {
    console.error('Error in /api/challenge:', error.message);
    res.status(500).json({ 
      error: 'Failed to evaluate challenge', 
      details: error.message 
    });
  }
});

// ── Pronunciation ────────────────────────────────────────────────────
const pronunciationUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } }).single('audio');
const uploadAudio = (req, res, next) => {
  pronunciationUpload(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'too_large' });
      return res.status(400).json({ error: 'bad_upload' });
    }
    next();
  });
};

app.post('/api/pronunciation', checkSupabase, requireUser, uploadAudio, async (req, res) => {
  const targetText = (req.body?.target_text || '').trim();
  const cardId = (req.body?.card_id || '').trim();
  if (!req.file || !targetText || !cardId) {
    return res.status(400).json({ error: 'audio, target_text and card_id are required' });
  }
  if (targetText.length > 300) {
    return res.status(400).json({ error: 'target_text too long' });
  }

  try {
    const dailyLimit = parseInt(process.env.PRONUNCIATION_DAILY_LIMIT, 10) || 150;
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const { count, error: countError } = await supabase
      .from('pronunciation_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', req.user.id)
      .gte('created_at', startOfDay.toISOString());
    if (countError) throw new Error(countError.message);
    if ((count || 0) >= dailyLimit) {
      return res.status(429).json({ error: 'daily_limit', message: 'Llegaste al límite de hoy, vuelve mañana' });
    }

    const { text: transcript, duration } = await pronunciationService.transcribe(req.file.buffer, req.file.mimetype);
    if (duration > 15.5) return res.status(400).json({ error: 'too_long' });
    if (!transcript) return res.status(422).json({ error: 'no_speech' });

    const { score, words } = pronunciationService.compare(targetText, transcript);
    const missed = words.filter((w) => w.status === 'missed').map((w) => w.text);

    let tip = null;
    if (missed.length > 0) {
      try {
        const result = await Promise.race([
          llmService.generateCompletion([
            {
              role: 'system',
              content: `Eres un coach de pronunciación de inglés para hispanohablantes. Da un consejo breve (1-2 frases, en español) sobre cómo pronunciar las palabras indicadas; incluye la IPA si ayuda. Responde SOLO un JSON válido: {"tip": string}.`
            },
            { role: 'user', content: `Frase: "${targetText}"\nPalabras que no se entendieron: ${missed.join(', ')}\nLo que se escuchó: "${transcript}"` }
          ]),
          new Promise((_, reject) => setTimeout(() => reject(new Error('tip timeout')), 3000)),
        ]);
        tip = typeof result?.tip === 'string' ? result.tip : null;
      } catch (e) {
        console.warn('Pronunciation tip skipped:', e.message);
      }
    }

    const { error: insertError } = await supabase.from('pronunciation_attempts').insert({
      user_id: req.user.id,
      card_id: cardId,
      target_text: targetText,
      transcript,
      score,
      missed_words: missed,
    });
    if (insertError) console.error('Error saving pronunciation attempt:', insertError.message);

    res.json({ transcript, score, words, tip });
  } catch (error) {
    console.error('Error in /api/pronunciation:', error.message);
    res.status(500).json({ error: 'Failed to evaluate pronunciation', details: error.message });
  }
});

app.use('/api', createLearningRouter({ supabase, requireUser, checkSupabase }));
app.use('/api', createExtensionRouter({ supabase, requireUser, checkSupabase }));

app.get('/api/community/explore', checkSupabase, ensureCacheReady, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const userId = req.query.user_id;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    const { data: decks, error } = await supabase
      .from('decks')
      .select('*, profiles:user_id(username, avatar_url)')
      .eq('is_public', true)
      .order('likes_count', { ascending: false })
      .range(from, to);

    if (error) throw error;

    let likedDeckIds = new Set();
    if (userId && decks.length > 0) {
      const { data: likes, error: likesError } = await supabase
        .from('deck_likes')
        .select('deck_id')
        .eq('user_id', userId)
        .in('deck_id', decks.map(deck => deck.id));

      if (likesError) throw likesError;
      likedDeckIds = new Set((likes || []).map((like) => like.deck_id));
    }

    // Enrich with full_name from cached auth metadata (O(1) per user)
    const enriched = decks.map(deck => {
      const authMeta = getAuthMeta(deck.user_id);
      return {
        ...deck,
        liked_by_user: likedDeckIds.has(deck.id),
        profiles: {
          ...deck.profiles,
          full_name: authMeta.full_name || deck.profiles?.username || null,
          avatar_url: deck.profiles?.avatar_url || authMeta.avatar_url || null,
        }
      };
    });

    res.json(enriched);
  } catch (error) {
    console.error('Error in /api/community/explore:', error.message);
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/community/people', checkSupabase, ensureCacheReady, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    const { data: people, error } = await supabase
      .from('profiles')
      .select(`
        id,
        username,
        avatar_url,
        current_streak,
        public_decks:decks!inner(id)
      `)
      .eq('public_decks.is_public', true)
      .order('current_streak', { ascending: false })
      .range(from, to);

    if (error) throw error;

    // Enrich with full_name from cached auth metadata (O(1) per user)
    const enriched = people
      .map(person => {
      const authMeta = getAuthMeta(person.id);
      return {
        ...person,
        public_deck_count: Array.isArray(person.public_decks) ? person.public_decks.length : 0,
        full_name: authMeta.full_name || null,
        avatar_url: person.avatar_url || authMeta.avatar_url || null,
      };
      })
      .sort((a, b) =>
        (b.current_streak - a.current_streak) ||
        (b.public_deck_count - a.public_deck_count) ||
        a.id.localeCompare(b.id)
      );

    res.json(enriched);
  } catch (error) {
    console.error('Error in /api/community/people:', error.message);
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/community/person-decks', checkSupabase, ensureCacheReady, async (req, res) => {
  const userId = req.query.user_id;
  const viewerUserId = req.query.viewer_user_id;

  if (!userId) return res.status(400).json({ error: 'user_id is required' });

  try {
    const { data: person, error: personError } = await supabase
      .from('profiles')
      .select(`
        id,
        username,
        avatar_url,
        current_streak,
        public_decks:decks!inner(id, title, user_id, created_at, is_public, likes_count, downloads_count, tags)
      `)
      .eq('id', userId)
      .eq('public_decks.is_public', true)
      .single();

    if (personError || !person) {
      return res.status(404).json({ error: 'Person with public decks not found' });
    }

    const authMeta = getAuthMeta(person.id);
    const decks = person.public_decks || [];

    let likedDeckIds = new Set();
    if (viewerUserId && decks.length > 0) {
      const { data: likes, error: likesError } = await supabase
        .from('deck_likes')
        .select('deck_id')
        .eq('user_id', viewerUserId)
        .in('deck_id', decks.map((deck) => deck.id));

      if (likesError) throw likesError;
      likedDeckIds = new Set((likes || []).map((like) => like.deck_id));
    }

    res.json({
      person: {
        id: person.id,
        username: person.username,
        full_name: authMeta.full_name || null,
        avatar_url: person.avatar_url || authMeta.avatar_url || null,
        current_streak: person.current_streak,
        public_deck_count: decks.length,
      },
      decks: decks
        .sort((a, b) =>
          ((b.likes_count || 0) - (a.likes_count || 0)) ||
          ((b.downloads_count || 0) - (a.downloads_count || 0)) ||
          a.title.localeCompare(b.title)
        )
        .map((deck) => ({
          ...deck,
          liked_by_user: likedDeckIds.has(deck.id),
          profiles: {
            username: person.username || null,
            full_name: authMeta.full_name || null,
            avatar_url: person.avatar_url || authMeta.avatar_url || null,
          },
        })),
    });
  } catch (error) {
    console.error('Error in /api/community/person-decks:', error.message);
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/community/like', checkSupabase, async (req, res) => {
  const { deck_id, user_id } = req.body;
  if (!deck_id || !user_id) return res.status(400).json({ error: 'deck_id and user_id required' });

  try {
    const { data, error } = await supabase.rpc('toggle_deck_like', {
      p_deck_id: deck_id,
      p_user_id: user_id
    });
    if (error) throw error;
    res.json({ liked: data });
  } catch (error) {
    console.error('Error in /api/community/like:', error.message);
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/community/deck-preview', checkSupabase, ensureCacheReady, async (req, res) => {
  const deckId = req.query.deck_id;
  if (!deckId) return res.status(400).json({ error: 'deck_id is required' });

  try {
    const { data: deck, error: deckError } = await supabase
      .from('decks')
      .select('*, profiles:user_id(username, avatar_url)')
      .eq('id', deckId)
      .eq('is_public', true)
      .single();

    if (deckError || !deck) {
      return res.status(404).json({ error: 'Public deck not found' });
    }

    const { data: cards, error: cardsError } = await supabase
      .from('cards')
      .select('id, front_word, definition, spanish_meaning, phonetic, examples, image_url, audio_url, audio_source, example_sentence')
      .eq('deck_id', deckId)
      .order('created_at', { ascending: true });

    if (cardsError) throw cardsError;

    const authMeta = getAuthMeta(deck.user_id);
    res.json({
      deck: {
        ...deck,
        profiles: {
          ...deck.profiles,
          full_name: authMeta.full_name || deck.profiles?.username || null,
          avatar_url: deck.profiles?.avatar_url || authMeta.avatar_url || null,
        },
      },
      cards: cards || [],
    });
  } catch (error) {
    console.error('Error in /api/community/deck-preview:', error.message);
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/community/import', checkSupabase, async (req, res) => {
  const { deck_id, user_id, card_ids, deck_title } = req.body;

  if (!deck_id || !user_id) {
    return res.status(400).json({ error: 'deck_id and user_id required' });
  }

  if (!Array.isArray(card_ids) || card_ids.length === 0) {
    return res.status(400).json({ error: 'card_ids must be a non-empty array' });
  }

  try {
    const { data: originalDeck, error: deckError } = await supabase
      .from('decks')
      .select('*')
      .eq('id', deck_id)
      .eq('is_public', true)
      .single();

    if (deckError || !originalDeck) {
      return res.status(404).json({ error: 'Public deck not found' });
    }

    const { data: cards, error: cardsError } = await supabase
      .from('cards')
      .select('*')
      .eq('deck_id', deck_id)
      .in('id', card_ids);

    if (cardsError) throw cardsError;

    if (!cards || cards.length === 0) {
      return res.status(400).json({ error: 'No matching cards found to import' });
    }

    const normalizedDeckTitle = typeof deck_title === 'string' && deck_title.trim()
      ? deck_title.trim()
      : originalDeck.title;

    const { data: newDeck, error: newDeckError } = await supabase
      .from('decks')
      .insert({
        title: normalizedDeckTitle,
        user_id,
        is_public: false,
        likes_count: 0,
        downloads_count: 0,
        tags: originalDeck.tags,
      })
      .select()
      .single();

    if (newDeckError) throw newDeckError;

    const newCards = cards.map((c) => ({
      deck_id: newDeck.id,
      front_word: c.front_word,
      definition: c.definition,
      spanish_meaning: c.spanish_meaning,
      phonetic: c.phonetic,
      examples: c.examples,
      image_url: c.image_url || null,
      audio_url: c.audio_url || null,
      audio_source: c.audio_source || 'tts',
      example_sentence: c.example_sentence,
      status: 'new',
      interval: 0,
      ease_factor: 2.5,
    }));

    const { error: insertCardsError } = await supabase
      .from('cards')
      .insert(newCards);

    if (insertCardsError) throw insertCardsError;

    await supabase.rpc('increment_downloads', { p_deck_id: deck_id });

    res.json({
      new_deck_id: newDeck.id,
      imported_count: newCards.length,
    });
  } catch (error) {
    console.error('Error in /api/community/import:', error.message);
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/community/fork', checkSupabase, async (req, res) => {
  const { deck_id, user_id } = req.body;
  if (!deck_id || !user_id) return res.status(400).json({ error: 'deck_id and user_id required' });

  try {
    const { data: originalDeck, error: deckError } = await supabase
      .from('decks')
      .select('*')
      .eq('id', deck_id)
      .single();
    if (deckError) throw deckError;

    const { data: newDeck, error: newDeckError } = await supabase
      .from('decks')
      .insert({
        title: originalDeck.title,
        user_id: user_id,
        is_public: false,
        likes_count: 0,
        downloads_count: 0,
        tags: originalDeck.tags
      })
      .select()
      .single();
    if (newDeckError) throw newDeckError;

    const { data: cards, error: cardsError } = await supabase
      .from('cards')
      .select('*')
      .eq('deck_id', deck_id);
    if (cardsError) throw cardsError;

    if (cards && cards.length > 0) {
      const newCards = cards.map(c => ({
        deck_id: newDeck.id,
        front_word: c.front_word,
        definition: c.definition,
        spanish_meaning: c.spanish_meaning,
        phonetic: c.phonetic,
        examples: c.examples,
        image_url: c.image_url || null,
        audio_url: c.audio_url || null,
        audio_source: c.audio_source || 'tts',
        example_sentence: c.example_sentence,
        status: 'new',
        interval: 0,
        ease_factor: 2.5
      }));
      const { error: insertCardsError } = await supabase
        .from('cards')
        .insert(newCards);
      if (insertCardsError) throw insertCardsError;
    }

    await supabase.rpc('increment_downloads', { p_deck_id: deck_id });

    res.json({ new_deck_id: newDeck.id });
  } catch (error) {
    console.error('Error in /api/community/fork:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// Export the Express app
module.exports = app;

// Listen if run directly
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
  });
}
