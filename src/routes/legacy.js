import { Hono } from 'hono';
import llmService from '../../api/services/llmService.js';
import pronunciationService from '../../api/services/pronunciationService.js';
import { requireUser } from '../middleware/requireUser.js';
import { parseUpload } from '../lib/upload.js';

const routes = new Hono();

routes.post('/generate', async (c) => {
  const { word } = await c.req.json().catch(() => ({}));

  if (!word) {
    return c.json({ error: 'Word is required' }, 400);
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

    return c.json(flashcardData);
  } catch (error) {
    console.error('Error in /api/generate:', error.message);
    return c.json({ 
      error: 'Failed to generate flashcard', 
      details: error.message 
    }, 500);
  }
});

routes.post('/challenge', async (c) => {
  const { word, phrase } = await c.req.json().catch(() => ({}));

  if (!word || !phrase) {
    return c.json({ error: 'Both "word" and "phrase" are required' }, 400);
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

    return c.json(resultData);
  } catch (error) {
    console.error('Error in /api/challenge:', error.message);
    return c.json({ 
      error: 'Failed to evaluate challenge', 
      details: error.message 
    }, 500);
  }
});

routes.post('/pronunciation', requireUser, async (c) => {
  const upload = await parseUpload(c, 'audio');
  if (upload.error) return c.json({ error: upload.error }, upload.status);
  const targetText = (upload.body.target_text || '').trim();
  const cardId = (upload.body.card_id || '').trim();
  if (!targetText || !cardId) return c.json({ error: 'audio, target_text and card_id are required' }, 400);
  if (targetText.length > 300) return c.json({ error: 'target_text too long' }, 400);
  try {
    const dailyLimit = parseInt(c.env.PRONUNCIATION_DAILY_LIMIT, 10) || 150;
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const { count } = await c.env.DB.prepare('SELECT COUNT(*) AS count FROM pronunciation_attempts WHERE user_id = ? AND created_at >= ?').bind(c.get('user').id, startOfDay.toISOString()).first();
    if (count >= dailyLimit) return c.json({ error: 'daily_limit', message: 'Llegaste al límite de hoy, vuelve mañana' }, 429);
    const { text: transcript, duration } = await pronunciationService.transcribe(upload.buffer, upload.file.type);
    if (duration > 15.5) return c.json({ error: 'too_long' }, 400);
    if (!transcript) return c.json({ error: 'no_speech' }, 422);
    const { score, words } = pronunciationService.compare(targetText, transcript);
    const missed = words.filter((w) => w.status === 'missed').map((w) => w.text);
    let tip = null;
    if (missed.length > 0) {
      try {
        const result = await Promise.race([
          llmService.generateCompletion([
            { role: 'system', content: `Eres un coach de pronunciación de inglés para hispanohablantes. Da un consejo breve (1-2 frases, en español) sobre cómo pronunciar las palabras indicadas; incluye la IPA si ayuda. Responde SOLO un JSON válido: {"tip": string}.` },
            { role: 'user', content: `Frase: "${targetText}"\nPalabras que no se entendieron: ${missed.join(', ')}\nLo que se escuchó: "${transcript}"` },
          ]),
          new Promise((_, reject) => setTimeout(() => reject(new Error('tip timeout')), 3000)),
        ]);
        tip = typeof result?.tip === 'string' ? result.tip : null;
      } catch (e) { console.warn('Pronunciation tip skipped:', e.message); }
    }
    try {
      await c.env.DB.prepare('INSERT INTO pronunciation_attempts (id, user_id, card_id, target_text, transcript, score, missed_words) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(crypto.randomUUID(), c.get('user').id, cardId, targetText, transcript, score, JSON.stringify(missed)).run();
    } catch (e) { console.error('Error saving pronunciation attempt:', e.message); }
    return c.json({ transcript, score, words, tip });
  } catch (error) {
    console.error('Error in /api/pronunciation:', error.message);
    return c.json({ error: 'Failed to evaluate pronunciation', details: error.message }, 500);
  }
});

export default routes;
