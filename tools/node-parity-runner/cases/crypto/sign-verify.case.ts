import type { ParityCase } from '../../src/types.ts';
import { pemKeys } from './pem-keys.ts';

/**
 * `sign`/`verify`, `createSign`/`createVerify` (update, write, pipe) and the callback forms: bytes
 * where the scheme is deterministic (RSA PKCS#1, PSS without salt, Ed25519), else a round trip and
 * the signature's size; webhook checks; Node's errors. Oracle: live Node.
 */
const c: ParityCase = {
  setup: {
    files: pemKeys(
      'rsa_private_2048',
      'rsa_public_2048',
      'ec_p256_private',
      'ec_p256_public',
      'ec_p384_private',
      'ec_secp256k1_private',
      'ed25519_private',
      'ed25519_public',
      'rsa_pss_private_2048_sha256_sha256_16',
    ),
  },
  code: `
    const crypto = require('node:crypto');
    const fs = require('node:fs');
    const { Buffer } = require('node:buffer'); // the runner's global one is the host's
    const { pipeline } = require('node:stream/promises');
    const { Readable } = require('node:stream');
    const pem = (name) => fs.readFileSync(name + '.pem', 'utf8');
    const data = Buffer.from('payload \\u20ac');
    const attempt = (label, run) => {
      try { console.log(label, run()); }
      catch (e) { console.log(label, 'throws', e.name, e.code, e.message, e.library, e.reason); }
    };
    const { constants } = crypto;
    const rsa = pem('rsa_private_2048'), rsaPublic = pem('rsa_public_2048');
    for (const digest of ['sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'RSA-SHA256', 'sha3-256', 'md5', 'ripemd160', undefined]) {
      attempt('rsa ' + digest, () => {
        const signature = crypto.sign(digest, data, rsa);
        return signature.toString('hex') + ' ' + crypto.verify(digest, data, rsaPublic, signature);
      });
    }
    for (const digest of ['sha256', 'sha512']) {
      const signer = crypto.createSign(digest);
      signer.update('payload ').update('\\u20ac', 'utf8');
      const signature = signer.sign(rsa, 'base64');
      console.log(digest, signature, crypto.createVerify(digest).update(data).verify(rsaPublic, signature, 'base64'));
    }
    const pss = { key: rsa, padding: constants.RSA_PKCS1_PSS_PADDING };
    console.log('pss salt 0', crypto.sign('sha256', data, { ...pss, saltLength: 0 }).toString('hex'));
    const salted = crypto.sign('sha256', data, { ...pss, saltLength: constants.RSA_PSS_SALTLEN_DIGEST });
    console.log('pss', salted.length, crypto.verify('sha256', data, { ...pss, key: rsaPublic, saltLength: 32 }, salted), crypto.verify('sha256', data, { ...pss, key: rsaPublic, saltLength: 20 }, salted), crypto.verify('sha256', data, rsaPublic, salted));
    const restricted = pem('rsa_pss_private_2048_sha256_sha256_16');
    attempt('pss key', () => crypto.verify('sha256', data, crypto.createPublicKey(restricted), crypto.sign('sha256', data, restricted)));
    attempt('pss key, other digest', () => crypto.sign('sha512', data, restricted));
    for (const [name, digest, size] of [['ec_p256_private', 'sha256', 64], ['ec_p384_private', 'sha384', 96], ['ec_secp256k1_private', 'sha256', 64]]) {
      const key = crypto.createPrivateKey(pem(name)), publicKey = crypto.createPublicKey(key);
      const der = crypto.sign(digest, data, key), raw = crypto.sign(digest, data, { key, dsaEncoding: 'ieee-p1363' });
      console.log(name, der[0], raw.length === size, crypto.verify(digest, data, publicKey, der), crypto.verify(digest, data, { key: publicKey, dsaEncoding: 'ieee-p1363' }, raw), crypto.verify(digest, data, publicKey, raw), crypto.verify(digest, Buffer.from('other'), publicKey, der));
    }
    const ed = pem('ed25519_private');
    const edSignature = crypto.sign(null, data, ed);
    console.log('ed25519', edSignature.toString('hex'), crypto.verify(null, data, pem('ed25519_public'), edSignature));
    attempt('ed25519 with a digest', () => crypto.sign('sha256', data, ed));
    attempt('unknown digest', () => crypto.sign('nope', data, rsa));
    attempt('createSign unknown', () => crypto.createSign('nope'));
    attempt('createSign()', () => crypto.createSign());
    attempt('no key', () => crypto.createSign('sha256').update('a').sign());
    attempt('sign with a public key', () => crypto.sign('sha256', data, rsaPublic));
    attempt('verify a wrong size', () => crypto.verify('sha256', data, rsaPublic, Buffer.alloc(3)));
    attempt('data not bytes', () => crypto.sign('sha256', 5, rsa));
    attempt('signature not bytes', () => crypto.verify('sha256', data, rsaPublic, 5));
    attempt('bad padding', () => crypto.sign('sha256', data, { key: rsa, padding: 99 }));
    attempt('bad dsaEncoding', () => crypto.sign('sha256', data, { key: pem('ec_p256_private'), dsaEncoding: 'x' }));
    const twice = crypto.createSign('sha256').update('a');
    twice.sign(rsa);
    attempt('sign twice', () => twice.sign(rsa));
    // A webhook: hex HMAC compared in constant time.
    const expected = crypto.createHmac('sha256', crypto.createSecretKey(Buffer.from('whsec'))).update(data).digest();
    console.log(crypto.timingSafeEqual(expected, Buffer.from(expected.toString('hex'), 'hex')), crypto.timingSafeEqual(new Uint16Array([1]), Buffer.from([1, 1])));
    attempt('timingSafeEqual sizes', () => crypto.timingSafeEqual(Buffer.alloc(1), Buffer.alloc(2)));
    attempt('timingSafeEqual string', () => crypto.timingSafeEqual('a', Buffer.alloc(1)));
    attempt('hmac with a private KeyObject', () => crypto.createHmac('sha256', crypto.createPrivateKey(rsa)));
    (async () => {
      const signer = crypto.createSign('sha256');
      await pipeline(Readable.from([Buffer.from('payload '), Buffer.from('\\u20ac')]), signer);
      console.log('piped', signer.sign(rsa, 'hex') === crypto.sign('sha256', data, rsa).toString('hex'), signer instanceof require('node:stream').Writable, signer instanceof crypto.Sign);
      const order = [];
      await new Promise((done) => {
        crypto.sign('sha256', data, rsa, (error, signature) => {
          order.push('signed ' + error + ' ' + signature.length);
          crypto.verify('sha256', data, rsaPublic, signature, (error, ok) => { order.push('verified ' + error + ' ' + ok); done(); });
        });
        order.push('after the call');
        Promise.resolve().then(() => order.push('microtask'));
      });
      console.log(order.join(', '));
      await new Promise((done) => crypto.sign('sha512', data, restricted, (error, signature) => { console.log('callback error', error.code, error.message, signature); done(); }));
      console.log(await require('node:util').promisify(crypto.verify)('sha256', data, rsaPublic, Buffer.alloc(256)));
      try { crypto.sign('nope', data, rsa, () => {}); } catch (e) { console.log(e.code, e.message); }
    })();
  `,
};

export default c;
