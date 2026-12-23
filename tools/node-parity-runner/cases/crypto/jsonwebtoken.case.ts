import { npmTreeFiles } from '../../src/npm-tree-files.ts';
import type { ParityCase } from '../../src/types.ts';
import { pemKeys } from './pem-keys.ts';

/**
 * jsonwebtoken 9.0.3 as published: every algorithm it has, signed and verified with a fixed clock
 * (the deterministic tokens print whole), key forms (string, Buffer, KeyObject, encrypted PEM), and
 * what a login route meets: a tampered, expired or wrongly signed token, a short or wrong key.
 */
const c: ParityCase = {
  setup: {
    files: {
      ...npmTreeFiles(new URL('../../fixtures/npm/jsonwebtoken/', import.meta.url), 'v1'),
      ...pemKeys(
        'rsa_private_2048',
        'rsa_public_2048',
        'rsa_private_encrypted',
        'rsa_private_b',
        'ec_p256_private',
        'ec_p256_public',
        'ec_p384_private',
        'ec_p521_private',
      ),
    },
  },
  code: `
    const jwt = require('jsonwebtoken');
    const crypto = require('node:crypto');
    const fs = require('node:fs');
    const pem = (name) => fs.readFileSync(name + '.pem', 'utf8');
    const rsa = pem('rsa_private_2048'), rsaPublic = pem('rsa_public_2048');
    const claims = { sub: '42', name: 'Zoë', iat: 1700000000 };
    const at = { clockTimestamp: 1700000100 };
    const attempt = (label, run) => {
      try { const v = run(); console.log(label, typeof v === 'string' ? v : JSON.stringify(v)); }
      catch (e) { console.log(label, 'throws', e.name, e.code, e.message, e.expiredAt); }
    };
    for (const algorithm of ['HS256', 'HS384', 'HS512']) {
      const token = jwt.sign(claims, 'secret', { algorithm, expiresIn: '1h' });
      console.log(algorithm, token);
      attempt(algorithm, () => jwt.verify(token, crypto.createSecretKey(Buffer.from('secret')), at));
    }
    for (const algorithm of ['RS256', 'RS384', 'RS512']) {
      const token = jwt.sign(claims, rsa, { algorithm, keyid: 'k1' });
      console.log(algorithm, token);
      attempt(algorithm, () => jwt.verify(token, rsaPublic, { ...at, complete: true }));
    }
    for (const algorithm of ['PS256', 'PS384', 'PS512'])
      attempt(algorithm, () => jwt.verify(jwt.sign(claims, rsa, { algorithm }), rsaPublic, { ...at, algorithms: [algorithm] }));
    for (const [algorithm, name] of [['ES256', 'ec_p256_private'], ['ES384', 'ec_p384_private'], ['ES512', 'ec_p521_private']]) {
      const key = crypto.createPrivateKey(pem(name));
      const token = jwt.sign(claims, key, { algorithm });
      console.log(algorithm, token.split('.')[2].length);
      attempt(algorithm, () => jwt.verify(token, crypto.createPublicKey(key), at));
    }
    const token = jwt.sign(claims, rsa, { algorithm: 'RS256' });
    attempt('encrypted key', () => jwt.sign(claims, { key: pem('rsa_private_encrypted'), passphrase: 'password' }, { algorithm: 'RS256', allowInsecureKeySizes: true }));
    attempt('Buffer key', () => jwt.verify(token, Buffer.from(rsaPublic), at));
    attempt('tampered', () => jwt.verify(token.slice(0, -6) + 'AAAAAA', rsaPublic, at));
    attempt('another key', () => jwt.verify(token, crypto.createPublicKey(pem('rsa_private_b')), at));
    attempt('expired', () => jwt.verify(jwt.sign(claims, 's', { expiresIn: 10 }), 's', at));
    attempt('HS256 with a public key', () => jwt.verify(jwt.sign(claims, 'x'), rsaPublic, at));
    attempt('RS256 with a string', () => jwt.sign(claims, 'secret', { algorithm: 'RS256' }));
    attempt('RS256 with an EC key', () => jwt.sign(claims, pem('ec_p256_private'), { algorithm: 'RS256' }));
    attempt('ES256 with an RSA key', () => jwt.sign(claims, rsa, { algorithm: 'ES256' }));
    attempt('ES256 with P-384', () => jwt.sign(claims, pem('ec_p384_private'), { algorithm: 'ES256' }));
    attempt('no secret', () => jwt.sign(claims, ''));
    attempt('verify garbage', () => jwt.verify('a.b.c', 's'));
    attempt('alg none', () => jwt.verify(jwt.sign(claims, null, { algorithm: 'none' }), 's', at));
    jwt.sign(claims, rsa, { algorithm: 'RS256' }, (error, signed) => {
      console.log('async', error, signed === token);
      jwt.verify(signed, (header, done) => done(null, rsaPublic), at, (error, payload) => console.log('getKey', error, JSON.stringify(payload)));
    });
  `,
};

export default c;
