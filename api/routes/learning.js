const express = require('express');
const multer = require('multer');
const learningService = require('../services/learningService');
const { createUsageService } = require('../services/usageService');

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

// Comprueba los primeros bytes: que el archivo sea de verdad una imagen.
function looksLikeImage(buf, mime) {
  if (!buf || buf.length < 12) return false;
  if (mime === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8;
  if (mime === 'image/png') return buf.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if (mime === 'image/webp') return buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP';
  return buf.slice(4, 8).toString() === 'ftyp'; // heic / heif
}

const strList = (v, maxLen, maxItems) =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => x.trim()).filter((x) => x && x.length <= maxLen).slice(0, maxItems) : [];

function sendError(res, e, route) {
  if (e instanceof learningService.NoTextError) return res.status(422).json({ error: 'no_text' });
  if (e instanceof learningService.LlmFailedError) return res.status(502).json({ error: 'llm_failed' });
  console.error(`Error in ${route}:`, e.message);
  return res.status(500).json({ error: 'internal_error' });
}

module.exports = function createLearningRouter({ supabase, requireUser, checkSupabase }) {
  const router = express.Router();
  const usage = createUsageService(supabase);

  const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } }).single('image');
  const uploadImage = (req, res, next) => {
    photoUpload(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'too_large' });
        return res.status(400).json({ error: 'bad_upload' });
      }
      next();
    });
  };

  router.post('/define', checkSupabase, requireUser, async (req, res) => {
    const word = typeof req.body?.word === 'string' ? req.body.word.trim() : '';
    const sentence = typeof req.body?.sentence === 'string' ? req.body.sentence.trim() : '';
    if (!word || word.length > 60 || sentence.length > 400) return res.status(400).json({ error: 'bad_request' });
    try {
      const { allowed } = await usage.checkAndCount(req.user.id, 'define');
      if (!allowed) return res.status(429).json({ error: 'daily_limit' });
      res.json(await learningService.define({ word, sentence }));
    } catch (e) { sendError(res, e, '/api/define'); }
  });

  router.post('/capture/photo', checkSupabase, requireUser, uploadImage, async (req, res) => {
    const file = req.file;
    if (!file || !IMAGE_TYPES.includes(file.mimetype) || !looksLikeImage(file.buffer, file.mimetype)) {
      return res.status(400).json({ error: 'bad_upload' });
    }
    let knownWords = [];
    if (req.body?.known_words) {
      try { knownWords = strList(JSON.parse(req.body.known_words), 60, 500); } catch (_) { return res.status(400).json({ error: 'bad_upload' }); }
    }
    try {
      const { allowed } = await usage.checkAndCount(req.user.id, 'capture');
      if (!allowed) return res.status(429).json({ error: 'daily_limit' });
      res.json(await learningService.capturePhoto({ buffer: file.buffer, mimeType: file.mimetype, knownWords }));
    } catch (e) { sendError(res, e, '/api/capture/photo'); }
  });

  router.post('/reading/generate', checkSupabase, requireUser, async (req, res) => {
    const words = strList(req.body?.words, 60, 12);
    const level = req.body?.level;
    const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim() : '';
    if (!Array.isArray(req.body?.words) || words.length < 1 || words.length > 12 || words.length !== req.body.words.length
      || !['A2', 'B1', 'B2'].includes(level) || topic.length > 80) {
      return res.status(400).json({ error: 'bad_request' });
    }
    try {
      const { allowed } = await usage.checkAndCount(req.user.id, 'reading');
      if (!allowed) return res.status(429).json({ error: 'daily_limit' });
      res.json(await learningService.generateReading({ words, level, topic }));
    } catch (e) { sendError(res, e, '/api/reading/generate'); }
  });

  return router;
};
