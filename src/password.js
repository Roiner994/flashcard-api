const encode = (bytes) => btoa(String.fromCharCode(...bytes));
const decode = (value) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

export function passwordHasher(env) {
  const iterations = parseInt(env.PASSWORD_PBKDF2_ITERATIONS, 10) || 30000;
  return {
    async hash(password) {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      return `pbkdf2$${iterations}$${encode(salt)}$${encode(await derive(password, salt, iterations))}`;
    },
    async verify({ hash, password }) {
      try {
        const [algorithm, count, encodedSalt, encodedHash, extra] = hash.split('$');
        if (algorithm !== 'pbkdf2' || !/^\d+$/.test(count) || +count < 1 || extra !== undefined) return false;
        const salt = decode(encodedSalt), expected = decode(encodedHash);
        if (salt.length !== 16 || expected.length !== 32) return false;
        const actual = await derive(password, salt, Number(count));
        let difference = 0;
        for (let i = 0; i < expected.length; i++) difference |= expected[i] ^ actual[i];
        return difference === 0;
      } catch { return false; }
    },
  };
}
