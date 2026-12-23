import type { ParityCase } from '../../src/types.ts';
import { pemKeys } from './pem-keys.ts';

/**
 * `createECDH`, `createDiffieHellman(Group)`, `diffieHellman`, and RSA `publicEncrypt`,
 * `privateDecrypt`, `privateEncrypt`, `publicDecrypt`: shared secrets, encodings, paddings and the
 * errors for wrong input. Oracle: live Node.
 */
const c: ParityCase = {
  setup: { files: pemKeys('rsa_private_2048', 'ec_p256_private', 'x25519_private') },
  code: `
    const crypto = require('node:crypto');
    const fs = require('node:fs');
    const { Buffer } = require('node:buffer'); // the runner's global one is the host's
    const { constants, createECDH, ECDH, createDiffieHellman, createDiffieHellmanGroup, getDiffieHellman, diffieHellman } = crypto;
    const show = (v) => Buffer.isBuffer(v) ? 'Buffer ' + v.toString('hex') : typeof v === 'string' ? JSON.stringify(v) : String(v);
    const fail = (e) => ['throws', e.name, e.constructor.name, e.code, e.message, Object.keys(e).join()].join(' ');
    const attempt = (label, run) => { try { console.log(label, show(run())); } catch (e) { console.log(label, fail(e)); } };
    for (const name of ['createECDH', 'createDiffieHellman', 'getDiffieHellman', 'diffieHellman', 'publicEncrypt', 'ECDH', 'DiffieHellman', 'DiffieHellmanGroup']) console.log(name, crypto[name].name, crypto[name].length);
    for (const [name, ...args] of [['createECDH', 'prime256v1'], ['createDiffieHellmanGroup', 'modp14'], ['getDiffieHellman', 'modp14'], ['publicEncrypt'], ['getCurves'], ['getHashes']])
      attempt('new ' + name, () => typeof new crypto[name](...args).getPrivateKey + Object.hasOwn(crypto[name], 'prototype'));
    console.log(crypto.getCurves().join(), crypto.getCurves() !== crypto.getCurves());

    const secret = (n) => Buffer.alloc(32, n).toString('hex');
    for (const curve of ['prime256v1', 'secp256k1', 'secp384r1', 'secp521r1']) {
      const a = createECDH(curve), b = createECDH(curve);
      a.setPrivateKey(secret(1), 'hex'); b.setPrivateKey(secret(2), 'hex');
      attempt(curve, () => a.computeSecret(b.getPublicKey()));
      attempt(curve + ' hex', () => b.computeSecret(a.getPublicKey('hex', 'compressed'), 'hex', 'base64') + a.getPublicKey('hex', 'hybrid') + a.getPrivateKey('hex'));
    }
    attempt('convertKey', () => ECDH.convertKey(ECDH.convertKey(Buffer.from('02' + '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', 'hex'), 'secp256k1', undefined, 'hex'), 'secp256k1', 'hex', 'base64', 'compressed'));
    const fresh = createECDH('prime256v1');
    attempt('before generateKeys', () => fresh.getPublicKey());
    attempt('generateKeys', () => fresh.generateKeys().length + fresh.generateKeys('hex', 'compressed').length);
    attempt('unknown curve', () => createECDH('nope'));
    attempt('curve as number', () => createECDH(5));
    attempt('not on the curve', () => fresh.computeSecret(Buffer.alloc(65, 4)));
    attempt('bad private key', () => fresh.setPrivateKey(Buffer.alloc(32)));
    attempt('bad format', () => fresh.getPublicKey('hex', 'nope'));
    console.log(fresh instanceof ECDH, ECDH('prime256v1') instanceof ECDH, fresh.constructor === ECDH);

    const g1 = createDiffieHellmanGroup('modp14'), g2 = getDiffieHellman('modp14');
    g1.generateKeys(); g2.generateKeys();
    console.log('modp14', g1.computeSecret(g2.getPublicKey()).equals(g2.computeSecret(g1.getPublicKey())), g1.verifyError, g1.getGenerator('hex'), g1.getPrime('hex').slice(0, 32), typeof g1.setPrivateKey);
    const d1 = createDiffieHellman(g1.getPrime(), g1.getGenerator()), d2 = createDiffieHellman(d1.getPrime('hex'), 'hex', '02', 'hex');
    d1.setPrivateKey(Buffer.from([5])); d2.setPrivateKey(Buffer.from([7]));
    d1.generateKeys(); d2.generateKeys();
    attempt('dh', () => d1.computeSecret(d2.getPublicKey(), null, 'hex') === d2.computeSecret(d1.getPublicKey('hex'), 'hex', 'hex'));
    attempt('dh bits', () => createDiffieHellman(128).getPrime().length);
    attempt('unknown group', () => createDiffieHellmanGroup('modp999'));
    attempt('dh of null', () => createDiffieHellman(null));
    attempt('dh 0', () => createDiffieHellman(0));

    const x = crypto.createPrivateKey(fs.readFileSync('x25519_private.pem')), other = crypto.generateKeyPairSync('x25519');
    console.log('x25519', diffieHellman({ privateKey: x, publicKey: other.publicKey }).equals(diffieHellman({ privateKey: other.privateKey, publicKey: crypto.createPublicKey(x) })));
    attempt('mixed types', () => diffieHellman({ privateKey: x, publicKey: crypto.createPublicKey(fs.readFileSync('ec_p256_private.pem')) }));
    attempt('no options', () => diffieHellman());

    const pem = fs.readFileSync('rsa_private_2048.pem'), pub = crypto.createPublicKey(pem), text = Buffer.from('a session key');
    for (const [label, options] of Object.entries({ default: {}, pkcs1: { padding: constants.RSA_PKCS1_PADDING }, sha256: { oaepHash: 'sha256' }, label: { oaepHash: 'sha512', oaepLabel: Buffer.from('l') } })) {
      const sealed = crypto.publicEncrypt({ key: pub, ...options }, text);
      attempt('rsa ' + label, () => sealed.length + crypto.privateDecrypt({ key: pem, ...options }, sealed).toString());
    }
    attempt('rsa signs', () => crypto.publicDecrypt(pub, crypto.privateEncrypt(pem, text)).toString() + crypto.privateEncrypt(pem, text).toString('hex'));
    attempt('rsa other hash', () => crypto.privateDecrypt({ key: pem, oaepHash: 'sha256' }, crypto.publicEncrypt(pub, text)));
    attempt('rsa too long', () => crypto.publicEncrypt(pub, Buffer.alloc(300)));
    attempt('rsa garbage', () => crypto.privateDecrypt(pem, Buffer.alloc(10)));
    attempt('rsa unknown hash', () => crypto.publicEncrypt({ key: pub, oaepHash: 'nope' }, text));
    attempt('rsa string', () => crypto.privateDecrypt(pem, crypto.publicEncrypt({ key: pub, encoding: 'utf8' }, 'pässword')).toString());
    attempt('rsa number', () => crypto.publicEncrypt(pub, 5));
  `,
};

export default c;
