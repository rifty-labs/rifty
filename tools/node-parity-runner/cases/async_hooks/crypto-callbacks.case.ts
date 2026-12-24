import type { ParityCase } from '../../src/types.ts';

// Each asynchronous call of `node:crypto` calls back in the store of the call.
const c: ParityCase = {
  kind: 'cjs',
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const crypto = require('node:crypto');
    const { promisify } = require('node:util');
    const S = new AsyncLocalStorage();
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const data = Buffer.from('x');
    const signature = crypto.sign(null, data, privateKey);
    const calls = {
      randomBytes: (cb) => crypto.randomBytes(8, cb),
      randomFill: (cb) => crypto.randomFill(Buffer.alloc(8), cb),
      randomInt: (cb) => crypto.randomInt(9, cb),
      pbkdf2: (cb) => crypto.pbkdf2('a', 'b', 1, 8, 'sha256', cb),
      scrypt: (cb) => crypto.scrypt('a', 'b', 8, { N: 2 }, cb),
      hkdf: (cb) => crypto.hkdf('sha256', 'a', 'b', 'c', 8, cb),
      generateKeyPair: (cb) => crypto.generateKeyPair('ed25519', cb),
      generateKey: (cb) => crypto.generateKey('hmac', { length: 64 }, cb),
      sign: (cb) => crypto.sign(null, data, privateKey, cb),
      verify: (cb) => crypto.verify(null, data, publicKey, signature, cb),
    };
    (async () => {
      // Node's calls that wait for one fill of the cache all read the first one's store (compat).
      await promisify(crypto.randomInt)(9);
      for (const name in calls) {
        const seen = await Promise.all(['a', 'b'].map((id) => S.run(id, () => new Promise((resolve) => {
          calls[name]((error) => resolve([error && error.code, S.getStore()].join()));
        }))));
        const awaited = await S.run('p', async () => { await promisify(calls[name])(); return S.getStore(); });
        console.log(name, seen.join(' '), awaited, S.getStore());
      }
      const alive = setInterval(() => {}, 5); // the engine's own digest does not hold the realm
      await S.run('subtle', async () => { await crypto.subtle.digest('SHA-256', data); console.log('subtle', S.getStore()); });
      clearInterval(alive);
    })();
  `,
};

export default c;
