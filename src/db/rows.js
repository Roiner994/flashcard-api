export function deckFromRow(row) {
  return { ...row, is_public: Boolean(row.is_public), tags: JSON.parse(row.tags) };
}

export function cardFromRow(row) {
  return { ...row, examples: JSON.parse(row.examples) };
}

export function readingFromRow(row) {
  return { ...row, words: JSON.parse(row.words), questions: JSON.parse(row.questions) };
}

export function attemptFromRow(row) {
  return { ...row, missed_words: JSON.parse(row.missed_words) };
}

export function profileFromRow(row) {
  return { ...row };
}

export function toJson(value) {
  return JSON.stringify(value);
}
