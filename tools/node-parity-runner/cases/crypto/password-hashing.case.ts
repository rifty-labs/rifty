import type { ParityCase } from '../../src/types.ts';

/**
 * `scrypt`, `pbkdf2`, `hkdf`: the bytes for every input type and option a program passes, the
 * callback's order and `this`, `util.promisify`, and the errors for wrong input. Oracle: live Node.
 */
const c: ParityCase = {
  code: `
    const crypto = require('node:crypto');
    const { Buffer } = require('node:buffer'); // the runner's global one is the host's
    const { promisify } = require('node:util');
    const { scrypt, scryptSync, pbkdf2, pbkdf2Sync, hkdf, hkdfSync, createSecretKey } = crypto;
    const show = (v) => Buffer.isBuffer(v) ? 'Buffer ' + v.toString('hex') : v instanceof ArrayBuffer ? 'ArrayBuffer ' + Buffer.from(v).toString('hex') : String(v);
    const fail = (e) => ['throws', e.name, e.constructor.name, e.code, e.message, Object.keys(e).join()].join(' ');
    const attempt = (label, run) => {
      try { console.log(label, show(run())); } catch (e) { console.log(label, fail(e)); }
    };
    const salt = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
    const words = new Uint16Array([1, 2, 3]);
    for (const f of [scrypt, scryptSync, pbkdf2, pbkdf2Sync, hkdf, hkdfSync]) console.log(f.name, f.length, typeof f);

    attempt('scrypt', () => scryptSync('correct horse', salt, 64));
    attempt('scrypt hex salt', () => scryptSync('pässword', salt.toString('hex'), 32));
    attempt('scrypt views', () => scryptSync(words, new DataView(salt.buffer, salt.byteOffset, 16), 24, { N: 16 }));
    attempt('scrypt ArrayBuffer', () => scryptSync(new Uint8Array([1, 2]).buffer, 's', 8, { N: 16 }));
    attempt('scrypt N r p', () => scryptSync('p', 's', 32, { N: 1024, r: 8, p: 5 }));
    attempt('scrypt long names', () => scryptSync('p', 's', 32, { cost: 1024, blockSize: 4, parallelization: 2 }));
    attempt('scrypt both names', () => scryptSync('p', 's', 32, { N: 1024, cost: 1024 }));
    attempt('scrypt empty', () => scryptSync('', '', 0));
    attempt('scrypt maxmem', () => scryptSync('p', 's', 32, { N: 2 ** 15 }));
    attempt('scrypt more maxmem', () => scryptSync('p', 's', 32, { N: 2 ** 15, maxmem: 64 * 1024 * 1024 }));
    attempt('scrypt N not a power', () => scryptSync('p', 's', 32, { N: 1000 }));
    attempt('scrypt N 1', () => scryptSync('p', 's', 32, { N: 1 }));
    attempt('scrypt keylen -1', () => scryptSync('p', 's', -1));
    attempt('scrypt keylen string', () => scryptSync('p', 's', '64'));
    attempt('scrypt no salt', () => scryptSync('p', undefined, 64));
    attempt('scrypt no password', () => scryptSync(undefined, 's', 64));
    attempt('scrypt no callback', () => scrypt('p', 's', 64));
    attempt('scrypt options, no callback', () => scrypt('p', 's', 64, {}));

    for (const digest of ['sha1', 'sha256', 'sha512', 'SHA256', 'md5', 'sha3-256', 'ripemd160', 'RSA-SHA256'])
      attempt('pbkdf2 ' + digest, () => pbkdf2Sync('correct horse', salt, 1000, 40, digest));
    attempt('pbkdf2 views', () => pbkdf2Sync(words, words, 1, 8, 'sha256'));
    attempt('pbkdf2 empty', () => pbkdf2Sync('', '', 1, 0, 'sha256'));
    attempt('pbkdf2 unknown digest', () => pbkdf2Sync('p', 's', 1, 8, 'nope'));
    attempt('pbkdf2 no digest', () => pbkdf2Sync('p', 's', 1, 8));
    attempt('pbkdf2 0 iterations', () => pbkdf2Sync('p', 's', 0, 8, 'sha256'));
    attempt('pbkdf2 iterations 1.5', () => pbkdf2Sync('p', 's', 1.5, 8, 'sha256'));
    attempt('pbkdf2 keylen', () => pbkdf2Sync('p', 's', 1, 2 ** 31, 'sha256'));
    attempt('pbkdf2 KeyObject', () => pbkdf2Sync(createSecretKey(salt), 's', 1, 8, 'sha256'));
    attempt('pbkdf2 no callback', () => pbkdf2('p', 's', 1, 8, 'sha256'));
    attempt('pbkdf2 digest forgotten', () => pbkdf2('p', 's', 1, 8, () => {}));
    attempt('pbkdf2 async unknown digest', () => pbkdf2('p', 's', 1, 8, 'nope', () => console.log('not called')));

    attempt('hkdf', () => hkdfSync('sha256', 'secret', salt, 'info', 42));
    attempt('hkdf empty', () => hkdfSync('sha512', '', '', '', 64));
    attempt('hkdf KeyObject', () => hkdfSync('sha256', createSecretKey(salt), 's', words, 16));
    attempt('hkdf too long', () => hkdfSync('sha256', 'k', 's', 'i', 255 * 32 + 1));
    attempt('hkdf unknown digest', () => hkdfSync('nope', 'k', 's', 'i', 16));
    attempt('hkdf long info', () => hkdfSync('sha256', 'k', 's', Buffer.alloc(1025), 16));
    attempt('hkdf null key', () => hkdfSync('sha256', null, 's', 'i', 16));
    attempt('hkdf no callback', () => hkdf('sha256', 'k', 's', 'i', 16));

    const log = (label) => function (error, key) { console.log(label, error, show(key), this === undefined || this === globalThis, arguments.length); };
    let called;
    const first = new Promise((done) => { called = done; });
    console.log('returns', scrypt('p', 's', 16, function () { log('scrypt cb').apply(this, arguments); called(); }));
    console.log('sync end');
    (async () => {
      await first;
      await new Promise((done) => pbkdf2('p', 's', 10, 16, 'sha256', (...args) => { log('pbkdf2 cb')(...args); done(); }));
      await new Promise((done) => hkdf('sha256', 'k', 's', 'i', 16, (...args) => { log('hkdf cb')(...args); done(); }));
      console.log('promisify', show(await promisify(scrypt)('p', 's', 16, { N: 16 })), show(await promisify(pbkdf2)('p', 's', 1, 16, 'sha1')), show(await promisify(hkdf)('sha256', 'k', 's', 'i', 8)));
      const password = Buffer.from('changes later'), used = scryptSync('changes later', 's', 16);
      const pending = promisify(scrypt)(password, 's', 16);
      password.fill(0);
      console.log('input copied', used.equals(await pending));
      process.once('uncaughtException', (e) => console.log('uncaught', e.message));
      scrypt('p', 's', 8, () => { throw new Error('from the callback'); });
    })();
  `,
};

export default c;
