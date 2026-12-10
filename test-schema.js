const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// Run Wrangler in an isolated project: it must not load this repo's env files
// or disturb a developer's existing local D1 state.
const root = __dirname;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'flashcardia-t1-'));
fs.copyFileSync(path.join(root, 'wrangler.toml'), path.join(temp, 'wrangler.toml'));
fs.cpSync(path.join(root, 'migrations'), path.join(temp, 'migrations'), { recursive: true });
fs.symlinkSync(path.join(root, 'node_modules'), path.join(temp, 'node_modules'), 'dir');
const run = args => execFileSync('npx', ['--no-install', 'wrangler', ...args], {
  cwd: temp, encoding: 'utf8', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', XDG_CONFIG_HOME: temp },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const sql = command => JSON.parse(run(['d1', 'execute', 'flashcardia', '--local', '--command', command, '--json']));
const rows = command => sql(command)[0].results;
const expected = {
  profiles: 'id current_streak longest_streak last_completed_date streak_shields_count updated_at full_name avatar_url username',
  decks: 'id title user_id daily_new_limit is_public likes_count downloads_count tags created_at',
  cards: 'id deck_id front_word definition spanish_meaning phonetic examples example_sentence status next_review_at interval ease_factor created_at image_url audio_url audio_source',
  deck_likes: 'deck_id user_id created_at',
  pronunciation_attempts: 'id user_id card_id target_text transcript score missed_words created_at',
  ai_usage: 'id user_id kind created_at',
  readings: 'id user_id deck_id source level title body words questions created_at',
  game_results: 'id user_id deck_id game score total duration_ms created_at',
};

(async () => {
  try {
    run(['d1', 'migrations', 'apply', 'flashcardia', '--local']);
    console.log('T1-1: migrations applied on empty D1');
    for (const [table, columns] of Object.entries(expected)) {
      assert.deepEqual(rows(`PRAGMA table_info(${table})`).map(c => c.name).sort(), columns.split(' ').sort(), table);
    }
    console.log('T1-2: all eight tables and columns');
    sql(`INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES ('t1-user','Test','t1@example.invalid',0,0);
      INSERT INTO profiles (id) VALUES ('t1-user');
      INSERT INTO decks (id,title,user_id) VALUES ('t1-deck','Test','t1-user');
      INSERT INTO cards (id,deck_id,front_word) VALUES ('t1-card','t1-deck','Test');
      INSERT INTO readings (id,user_id,deck_id,source,title,body) VALUES ('t1-reading','t1-user','t1-deck','pasted','Test','Test');`);
    const invalid = [
      "INSERT INTO cards (id,deck_id,front_word,status) VALUES ('t1-bad','t1-deck','x','x')",
      "INSERT INTO game_results (id,user_id,deck_id,game,score,total,duration_ms) VALUES ('t1-bad','t1-user','t1-deck','x',0,1,0)",
      "INSERT INTO game_results (id,user_id,deck_id,game,score,total,duration_ms) VALUES ('t1-bad','t1-user','t1-deck','pairs',0,0,0)",
      "INSERT INTO readings (id,user_id,source,level,title,body) VALUES ('t1-bad','t1-user','pasted','C1','x','x')",
      "INSERT INTO decks (id,title,daily_new_limit) VALUES ('t1-bad','x',0)",
      "INSERT INTO decks (id,title,tags) VALUES ('t1-bad','x','no-json')",
    ];
    for (const statement of invalid) {
      try { sql(statement); assert.fail(`Accepted invalid statement: ${statement}`); }
      catch (error) { assert.match(`${error.stdout || ''} ${error.stderr || ''} ${error.message}`, /CHECK constraint failed/i, statement); }
    }
    console.log('T1-3: invalid values rejected by CHECK');
    sql("DELETE FROM decks WHERE id = 't1-deck'");
    assert.equal(rows("SELECT deck_id FROM readings WHERE id = 't1-reading'")[0].deck_id, null);
    sql("INSERT INTO decks (id,title,user_id) VALUES ('t1-deck','Test','t1-user'); INSERT INTO cards (id,deck_id,front_word) VALUES ('t1-card','t1-deck','Test'); DELETE FROM \"user\" WHERE id = 't1-user'");
    for (const table of ['profiles', 'decks', 'cards']) assert.equal(rows(`SELECT count(*) AS n FROM ${table} WHERE id LIKE 't1-%'`)[0].n, 0, table);
    console.log('T1-4: cascades and SET NULL');
    const converters = await import(pathToFileURL(path.join(root, 'src/db/rows.js')));
    assert.equal(converters.deckFromRow({ is_public: 1, tags: '[]' }).is_public, true);
    assert.deepEqual(converters.cardFromRow({ examples: '["a"]' }).examples, ['a']);
    assert.deepEqual(converters.readingFromRow({ words: '[]', questions: '[]' }).questions, []);
    assert.deepEqual(converters.attemptFromRow({ missed_words: '["a"]' }).missed_words, ['a']);
    assert.deepEqual(converters.profileFromRow({ id: 't1-user' }), { id: 't1-user' });
    assert.equal(converters.toJson(['a']), '["a"]');
    console.log('T1-5: row converters');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
