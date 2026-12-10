import { webcrypto } from 'node:crypto';
import { hashPassword, verifyPassword } from 'better-auth/crypto';

const password = 'local-benchmark-password';
const salt = new Uint8Array(16);
const key = await webcrypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
const pbkdf2 = (iterations) => webcrypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
const median = (values) => { values.sort((a, b) => a - b); return (values[14] + values[15]) / 2; };
async function measure(hash, verify) {
  const hashes = [], verifies = [];
  for (let i = 0; i < 30; i++) {
    let start = process.cpuUsage();
    const value = await hash();
    let cpu = process.cpuUsage(start);
    hashes.push((cpu.user + cpu.system) / 1000);
    start = process.cpuUsage();
    if (!await verify(value)) throw new Error('Benchmark verification failed');
    cpu = process.cpuUsage(start);
    verifies.push((cpu.user + cpu.system) / 1000);
  }
  return { 'hash CPU ms': median(hashes).toFixed(2), 'verify CPU ms': median(verifies).toFixed(2) };
}
const results = {};
results.scrypt = await measure(() => hashPassword(password), (hash) => verifyPassword({ hash, password }));
for (const iterations of [100000, 50000]) {
  results[`PBKDF2 ${iterations}`] = await measure(() => pbkdf2(iterations), async (hash) => {
    const actual = new Uint8Array(await pbkdf2(iterations));
    return actual.every((byte, i) => byte === new Uint8Array(hash)[i]);
  });
}
console.table(results);
