import type { ParityCase } from '../../src/types.ts';

/**
 * `generateKeyPair(Sync)`, `generateKey(Sync)`: what a program learns of a new key (types, details,
 * formats, that the pair signs), the callback and `util.promisify` forms, and the errors for wrong
 * options. Oracle: live Node; the keys themselves are random.
 */
const c: ParityCase = {
  code: `
    const crypto = require('node:crypto');
    const { Buffer } = require('node:buffer'); // the runner's global one is the host's
    const { promisify } = require('node:util');
    const { generateKeyPair, generateKeyPairSync, generateKey, generateKeySync, sign, verify, createPrivateKey, KeyObject } = crypto;
    const json = (v) => JSON.stringify(v, (k, x) => typeof x === 'bigint' ? x + 'n' : x);
    const fail = (e) => ['throws', e.name, e.constructor.name, e.code, e.message].join(' ');
    const attempt = (label, run) => { try { console.log(label, run()); } catch (e) { console.log(label, fail(e)); } };
    const kind = (key) => key instanceof KeyObject ? [key.type, key.asymmetricKeyType, json(key.asymmetricKeyDetails)].join(' ') : typeof key === 'string' ? key.split('\\n')[0] : Buffer.isBuffer(key) ? 'Buffer' : json(Object.keys(key));
    const signs = ({ publicKey, privateKey }, digest) => { const data = Buffer.from('data'); return verify(digest, data, publicKey, sign(digest, data, privateKey)); };
    for (const f of [generateKeyPair, generateKeyPairSync, generateKey, generateKeySync]) console.log(f.name, f.length);
    for (const [type, options, digest] of [
      ['rsa', { modulusLength: 1024 }, 'sha256'], ['rsa', { modulusLength: 1024, publicExponent: 3 }, 'sha256'],
      ['rsa-pss', { modulusLength: 1024, hashAlgorithm: 'sha256', mgf1HashAlgorithm: 'sha256', saltLength: 16 }, 'sha256'],
      ['ec', { namedCurve: 'P-256' }, 'sha256'], ['ec', { namedCurve: 'prime256v1', paramEncoding: 'explicit' }, 'sha256'],
      ['ec', { namedCurve: 'secp256k1' }, 'sha256'], ['ec', { namedCurve: 'P-521' }, 'sha512'],
      ['ed25519', undefined, null], ['ed448', undefined, null], ['ml-dsa-44', undefined, null],
    ]) attempt(type, () => { const pair = generateKeyPairSync(type, options); return [Object.keys(pair).join(), kind(pair.publicKey), kind(pair.privateKey), signs(pair, digest)].join(' | '); });
    for (const type of ['x25519', 'x448']) attempt(type, () => kind(generateKeyPairSync(type).privateKey));
    attempt('dh', () => kind(generateKeyPairSync('dh', { group: 'modp14' }).publicKey));
    attempt('pem', () => { const pair = generateKeyPairSync('rsa', { modulusLength: 1024, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'pw' } }); return [kind(pair.publicKey), kind(pair.privateKey), createPrivateKey({ key: pair.privateKey, passphrase: 'pw' }).type].join(' '); });
    attempt('der, jwk', () => { const pair = generateKeyPairSync('ec', { namedCurve: 'P-256', publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { format: 'jwk' } }); return kind(pair.publicKey) + pair.publicKey.length + kind(pair.privateKey); });
    attempt('hmac', () => { const key = generateKeySync('hmac', { length: 256 }); return [key.type, key.symmetricKeySize].join(); });
    attempt('aes', () => generateKeySync('aes', { length: 192 }).symmetricKeySize);
    for (const [label, args] of Object.entries({
      'no type': [], 'unknown type': ['nope'], 'rsa without options': ['rsa'], 'rsa without length': ['rsa', {}], 'length as text': ['rsa', { modulusLength: '2048' }],
      'rsa of 100 bits': ['rsa', { modulusLength: 100 }], 'even exponent': ['rsa', { modulusLength: 1024, publicExponent: 4 }], 'unknown curve': ['ec', { namedCurve: 'nope' }], 'no curve': ['ec', {}],
      'encoding without type': ['ec', { namedCurve: 'P-256', publicKeyEncoding: { format: 'pem' } }], 'pkcs1 of ec': ['ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs1', format: 'pem' } }],
      'cipher without passphrase': ['ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc' } }],
    })) attempt(label, () => kind(generateKeyPairSync(...args).publicKey));
    attempt('aes 100', () => generateKeySync('aes', { length: 100 }));
    attempt('hmac 4', () => generateKeySync('hmac', { length: 4 }));
    attempt('secret of rsa', () => generateKeySync('rsa', { length: 8 }));
    attempt('no callback', () => generateKeyPair('ed25519', {}));
    attempt('callback misplaced', () => generateKeyPair('rsa', { modulusLength: 1024 }, 5));
    console.log('returns', generateKeyPair('ec', { namedCurve: 'P-256' }, (...args) => {
      console.log('callback', args.length, args[0], kind(args[1]), kind(args[2]));
      generateKeyPair('ed25519', (error, publicKey) => {
        console.log('options left out', error, kind(publicKey));
        generateKey('aes', { length: 128 }, async (error, key) => {
          console.log('generateKey', error, key.symmetricKeySize);
          const pair = await promisify(generateKeyPair)('ed25519');
          console.log('promisify', Object.keys(pair).join(), signs(pair, null), (await promisify(generateKey)('hmac', { length: 64 })).symmetricKeySize);
        });
      });
    }));
    Promise.resolve().then(() => console.log('microtask'));
    console.log('sync end');
  `,
};

export default c;
