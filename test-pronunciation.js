const { compare } = require('./api/services/pronunciationService');
const T = 'Could you recommend a good place to eat?';
const cases = [
  ['idéntico', T, 'Could you recommend a good place to eat', (r) => r.score === 100],
  ['palabra cambiada', T, 'Could you recommend a good place to sleep', (r) => r.score === 88 && r.words.find((w) => w.text === 'eat?').status === 'missed'],
  ['palabra omitida', T, 'Could you recommend good place to eat', (r) => r.words.find((w) => w.text === 'a').status === 'missed' && r.score === 88],
  ['contracción', "I'm happy", 'I am happy', (r) => r.score === 100],
  ['contracción inversa', 'I am happy', "I'm happy", (r) => r.score === 100],
  ['número', 'I have 2 dogs', 'I have two dogs', (r) => r.score === 100],
  ['mayúsculas y puntuación', 'Hello, World!', 'hello world', (r) => r.score === 100],
  ['palabra extra no resta', 'Good morning', 'well good morning everyone', (r) => r.score === 100],
  ['vacío', T, '', (r) => r.score === 0],
];
let fail = 0;
for (const [name, target, said, check] of cases) {
  const r = compare(target, said);
  const pass = check(r);
  if (!pass) fail++;
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name} -> ${r.score} ${JSON.stringify(r.words.filter((w) => w.status === 'missed').map((w) => w.text))}`);
}
process.exit(fail ? 1 : 0);
