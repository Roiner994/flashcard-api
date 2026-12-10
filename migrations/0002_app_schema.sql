CREATE TABLE profiles (
  id TEXT PRIMARY KEY NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  current_streak INTEGER DEFAULT 0,
  longest_streak INTEGER DEFAULT 0,
  last_completed_date TEXT,
  streak_shields_count INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  full_name TEXT,
  avatar_url TEXT,
  username TEXT
);
CREATE INDEX profiles_current_streak_idx ON profiles (current_streak DESC);

CREATE TABLE decks (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  user_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
  daily_new_limit INTEGER CHECK (daily_new_limit IS NULL OR daily_new_limit BETWEEN 1 AND 100),
  is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
  likes_count INTEGER NOT NULL DEFAULT 0,
  downloads_count INTEGER NOT NULL DEFAULT 0,
  tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX decks_user_created_idx ON decks (user_id, created_at DESC);
CREATE INDEX decks_public_likes_idx ON decks (likes_count DESC) WHERE is_public = 1;

CREATE TABLE cards (
  id TEXT PRIMARY KEY NOT NULL,
  deck_id TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  front_word TEXT NOT NULL,
  definition TEXT NOT NULL DEFAULT '',
  spanish_meaning TEXT NOT NULL DEFAULT '',
  phonetic TEXT,
  examples TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(examples)),
  example_sentence TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','learning','review','mastered')),
  next_review_at TEXT,
  "interval" INTEGER NOT NULL DEFAULT 0,
  ease_factor REAL NOT NULL DEFAULT 2.5,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  image_url TEXT,
  audio_url TEXT,
  audio_source TEXT NOT NULL DEFAULT 'tts'
);
CREATE INDEX cards_deck_created_idx ON cards (deck_id, created_at);

CREATE TABLE deck_likes (
  deck_id TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (deck_id, user_id)
);
CREATE INDEX deck_likes_user_idx ON deck_likes (user_id);

CREATE TABLE pronunciation_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL,
  target_text TEXT NOT NULL,
  transcript TEXT NOT NULL,
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  missed_words TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(missed_words)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX pronunciation_attempts_user_created_idx ON pronunciation_attempts (user_id, created_at DESC);
CREATE INDEX pronunciation_attempts_user_card_idx ON pronunciation_attempts (user_id, card_id);

CREATE TABLE ai_usage (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('define', 'capture', 'reading')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ai_usage_user_kind_created_idx ON ai_usage (user_id, kind, created_at DESC);

CREATE TABLE readings (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  deck_id TEXT REFERENCES decks(id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('generated', 'pasted', 'photo')),
  level TEXT CHECK (level IS NULL OR level IN ('A2', 'B1', 'B2')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  words TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(words)),
  questions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(questions)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX readings_user_deck_created_idx ON readings (user_id, deck_id, created_at DESC);

CREATE TABLE game_results (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  deck_id TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  game TEXT NOT NULL CHECK (game IN ('pairs', 'fill', 'listen', 'order')),
  score INTEGER NOT NULL CHECK (score >= 0),
  total INTEGER NOT NULL CHECK (total > 0),
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX game_results_user_deck_game_idx ON game_results (user_id, deck_id, game, created_at DESC);
