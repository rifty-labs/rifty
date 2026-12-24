import type { ParityCase } from '../../src/types.ts';
import { pemKeys } from './pem-keys.ts';

const PRIVATE = [
  'rsa_private_2048',
  'rsa_private_pkcs8',
  'rsa_pss_private_2048_sha256_sha256_16',
  'ec_p256_private',
  'ec_secp256k1_private',
  'ed25519_private',
  'x25519_private',
  'dsa_private',
];

/**
 * What a program does with a key it was given: PEM/DER/JWK/raw in, every export format out, details,
 * `equals`, encrypted PEM with a right, wrong and missing passphrase, secrets, and the errors for
 * wrong input (OpenSSL's text, `code`, `library`, `reason`). Oracle: live Node.
 */
const c: ParityCase = {
  setup: { files: pemKeys(...PRIVATE, 'rsa_private_encrypted') },
  code: `
    const crypto = require('node:crypto');
    const fs = require('node:fs');
    const { Buffer } = require('node:buffer'); // the runner's global one is the host's
    const { createPrivateKey, createPublicKey, createSecretKey, KeyObject } = crypto;
    const show = (v) => Buffer.isBuffer(v) ? 'bytes:' + v.toString('base64') : typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v, (k, x) => typeof x === 'bigint' ? x + 'n' : x);
    const attempt = (label, run) => {
      try { console.log(label, show(run())); }
      catch (e) { console.log(label, 'throws', e.name, e.constructor.name, e.code, e.message, e.library, e.reason, JSON.stringify(e.opensslErrorStack)); }
    };
    for (const name of ${JSON.stringify(PRIVATE)}) {
      const pem = fs.readFileSync(name + '.pem', 'utf8');
      const key = createPrivateKey(pem);
      const pub = createPublicKey(key);
      console.log(name, key.type, pub.type, key.asymmetricKeyType, show(key.asymmetricKeyDetails), key instanceof KeyObject, Object.prototype.toString.call(key));
      for (const type of ['pkcs8', 'pkcs1', 'sec1'])
        for (const format of ['pem', 'der']) attempt([name, type, format].join(' '), () => key.export({ type, format }));
      for (const type of ['spki', 'pkcs1'])
        for (const format of ['pem', 'der']) attempt([name, 'public', type, format].join(' '), () => pub.export({ type, format }));
      attempt(name + ' jwk', () => key.export({ format: 'jwk' }));
      attempt(name + ' public jwk', () => pub.export({ format: 'jwk' }));
      const back = createPrivateKey({ key: key.export({ type: 'pkcs8', format: 'der' }), format: 'der', type: 'pkcs8' });
      console.log(name, 'equals', back.equals(key), pub.equals(createPublicKey(pem)), key.equals(pub));
      attempt(name + ' from jwk', () => createPrivateKey({ key: key.export({ format: 'jwk' }), format: 'jwk' }).equals(key));
    }
    const { types } = require('node:util');
    for (const name of ['isKeyObject', 'isCryptoKey']) {
      const { value, ...rest } = Object.getOwnPropertyDescriptor(types, name);
      console.log(name, value.length, JSON.stringify(rest), types[name] === require('node:util/types')[name]);
    }
    for (const value of [createPrivateKey(fs.readFileSync('ec_p256_private.pem')), createSecretKey(Buffer.from('a')), {}, null, Object.create(KeyObject.prototype)])
      console.log(types.isKeyObject(value), types.isCryptoKey(value));
    crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']).then((key) => console.log('CryptoKey', types.isKeyObject(key), types.isCryptoKey(key)));
    const locked = fs.readFileSync('rsa_private_encrypted.pem');
    attempt('encrypted, no passphrase', () => createPrivateKey(locked).type);
    attempt('encrypted, wrong', () => createPrivateKey({ key: locked, passphrase: 'no' }).type);
    attempt('encrypted, right', () => createPrivateKey({ key: locked, passphrase: 'password' }).asymmetricKeyDetails);
    const rsa = createPrivateKey(fs.readFileSync('rsa_private_2048.pem'));
    const sealed = rsa.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'pw' });
    console.log(sealed.split('\\n')[0], createPrivateKey({ key: sealed, passphrase: 'pw' }).equals(rsa));
    attempt('cipher without passphrase', () => rsa.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc' }));
    attempt('unknown cipher', () => rsa.export({ type: 'pkcs8', format: 'pem', cipher: 'nope', passphrase: 'x' }));
    const secret = createSecretKey('s3cret', 'utf8');
    console.log(secret.type, secret.symmetricKeySize, show(secret.export()), show(secret.export({ format: 'jwk' })), secret.equals(createSecretKey(Buffer.from('s3cret'))));
    for (const [label, run] of Object.entries({
      'private garbage': () => createPrivateKey('garbage'),
      'public garbage': () => createPublicKey(Buffer.from('garbage')),
      'private from a public PEM': () => createPrivateKey(createPublicKey(rsa).export({ type: 'spki', format: 'pem' })),
      'no key': () => createPrivateKey(),
      'number': () => createPublicKey(5),
      'secret as private': () => createPrivateKey(secret),
      'der without type': () => createPrivateKey({ key: Buffer.alloc(3), format: 'der' }),
      'bad der': () => createPrivateKey({ key: Buffer.alloc(3), format: 'der', type: 'pkcs8' }),
      'bad format': () => createPublicKey({ key: 'x', format: 'nope' }),
      'bad jwk': () => createPublicKey({ key: { kty: 'RSA' }, format: 'jwk' }),
      'export without options': () => rsa.export(),
      'secret of null': () => createSecretKey(null),
      'KeyObject()': () => new KeyObject('secret', {}),
      'from': () => KeyObject.from({}),
    })) attempt(label, run);
    try { createPrivateKey('garbage'); } catch (e) { console.log(Object.keys(e).join(), e.stack.includes('wasm')); }
    console.log(Object.keys(rsa).length, JSON.stringify(rsa));
    console.log(require('node:util').isDeepStrictEqual(secret, createSecretKey(Buffer.from('s3cret'))));
  `,
};

export default c;
