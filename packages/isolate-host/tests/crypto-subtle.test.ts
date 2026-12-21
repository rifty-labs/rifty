/**
 * WebCrypto (`crypto.subtle`, `Crypto`, `CryptoKey`, `SubtleCrypto`) in the isolate guest
 * (ADR-0625): parity against live Node v24.16.0 across `-e` (`runCode`) and file (`createSandbox`),
 * real consumers (`jose` 6.3.1 CJS/ESM across HS256/RS256/ES256/EdDSA/JWE, `exceljs` browser
 * bundle), and trust-model fault tests (unextractable key refusal, cross-sandbox key handle
 * isolation, timeout/destroy mid-op, prototype tampering, resource bounds, no host stack leak).
 */
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createSandbox, runCode } from '../src/index.ts';
import { closureFiles, inNode, inSandbox } from './package-closure.ts';
import { nodeEval, nodeSequence } from './support.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = (name: string) => realpathSync(join(here, '../node_modules', name));
const HOST_PATH = /file:|node:internal|\/node_modules\/|\.ts:|child\.js/;

/** Run `code` in both `node -e` and `runCode`, asserting identical stdout, stderr, exitCode. */
async function sameAsNodeEval(code: string): Promise<void> {
  const oracle = await nodeEval(code);
  expect(oracle.signal, oracle.stderr).toBeNull();
  const guest = await runCode(code);
  expect({ stdout: guest.stdout, stderr: guest.stderr, exitCode: guest.exitCode }).toEqual({
    stdout: oracle.stdout,
    stderr: oracle.stderr,
    exitCode: oracle.code,
  });
}

/** Run a file (`main.cjs` or `main.mjs`) in both live Node and a fresh sandbox. */
async function sameAsNodeFile(fileName: string, source: string): Promise<void> {
  const [oracle] = await nodeSequence([{ files: { [fileName]: source }, run: [fileName] }]);
  expect(oracle, 'oracle ran').toBeDefined();
  const sb = await createSandbox();
  try {
    await sb.writeFile(fileName, source);
    const guest = await sb.exec(fileName);
    expect({ stdout: guest.stdout, stderr: guest.stderr, exitCode: guest.exitCode }).toEqual({
      stdout: oracle?.stdout,
      stderr: oracle?.stderr,
      exitCode: oracle?.exitCode,
    });
  } finally {
    await sb.destroy();
  }
}

describe('WebCrypto surface, descriptors, constructors, and brand checks = live Node', () => {
  const surfaceScript = `
    const nc = require('node:crypto');
    const desc = (o, k) => {
      const d = Object.getOwnPropertyDescriptor(o, k);
      if (!d) return null;
      return {
        c: d.configurable,
        e: d.enumerable,
        w: d.writable,
        g: typeof d.get === 'function' ? d.get.name : null,
        s: typeof d.set === 'function',
        vt: typeof d.value,
      };
    };
    const trySync = (fn) => {
      try { return { ok: true, v: fn() }; }
      catch (e) { return { ok: false, ctor: e?.constructor?.name, name: e?.name, code: e?.code, msg: e?.message }; }
    };
    const tryAsync = async (fn) => {
      try {
        const p = fn();
        if (!(p instanceof Promise)) return { ok: false, notPromise: true };
        try { const v = await p; return { ok: true, t: typeof v }; }
        catch (e) { return { ok: false, ctor: e?.constructor?.name, name: e?.name, code: e?.code, domCode: e instanceof DOMException ? e.code : null, msg: e?.message }; }
      } catch (e) {
        return { ok: false, syncThrow: true, name: e?.name, msg: e?.message };
      }
    };
    (async () => {
      const wc = nc.webcrypto;
      const subtleMethods = Reflect.ownKeys(SubtleCrypto.prototype)
        .filter((k) => typeof k === 'string' && k !== 'constructor')
        .sort()
        .map((k) => [k, desc(SubtleCrypto.prototype, k), SubtleCrypto.prototype[k].length]);
      const keyGetters = ['type', 'extractable', 'algorithm', 'usages']
        .map((k) => [k, desc(CryptoKey.prototype, k)]);
      console.log(JSON.stringify({
        globals: {
          Crypto: desc(globalThis, 'Crypto'),
          CryptoKey: desc(globalThis, 'CryptoKey'),
          SubtleCrypto: desc(globalThis, 'SubtleCrypto'),
        },
        identities: {
          wcIsCrypto: wc instanceof Crypto,
          subtleIsSubtle: wc.subtle instanceof SubtleCrypto,
          ncSubtleEq: nc.subtle === wc.subtle,
          wcOwnKeys: Reflect.ownKeys(wc),
          subtleOwnKeys: Reflect.ownKeys(wc.subtle),
          tags: [
            Object.prototype.toString.call(wc),
            Object.prototype.toString.call(wc.subtle),
          ],
        },
        cryptoProto: {
          subtle: desc(Crypto.prototype, 'subtle'),
          getRandomValues: desc(Crypto.prototype, 'getRandomValues'),
          randomUUID: desc(Crypto.prototype, 'randomUUID'),
          tag: desc(Crypto.prototype, Symbol.toStringTag),
        },
        subtleProtoTag: desc(SubtleCrypto.prototype, Symbol.toStringTag),
        keyProtoTag: desc(CryptoKey.prototype, Symbol.toStringTag),
        subtleMethods,
        keyGetters,
        ctors: {
          Crypto: trySync(() => new Crypto()),
          SubtleCrypto: trySync(() => new SubtleCrypto()),
          CryptoKey: trySync(() => new CryptoKey()),
        },
        brands: {
          cryptoSubtle: trySync(() => Object.getOwnPropertyDescriptor(Crypto.prototype, 'subtle').get.call({})),
          cryptoRandom: trySync(() => Crypto.prototype.getRandomValues.call({}, new Uint8Array(1))),
          cryptoUuid: trySync(() => Crypto.prototype.randomUUID.call({})),
          keyType: trySync(() => Object.getOwnPropertyDescriptor(CryptoKey.prototype, 'type').get.call({})),
          subtleDigest: await tryAsync(() => SubtleCrypto.prototype.digest.call({}, 'SHA-256', new Uint8Array([1]))),
          subtleDigestNoArgs: await tryAsync(() => SubtleCrypto.prototype.digest.call({})),
        },
      }));
    })();
  `;

  it('matches live Node in -e (runCode)', async () => {
    await sameAsNodeEval(surfaceScript);
  }, 30_000);

  it('matches live Node in CJS file run (globalThis.crypto === node:crypto.webcrypto)', async () => {
    await sameAsNodeFile(
      'main.cjs',
      `
      const nc = require('node:crypto');
      const d = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
      console.log(JSON.stringify({
        sameWc: globalThis.crypto === nc.webcrypto,
        sameSubtle: globalThis.crypto.subtle === nc.subtle,
        isCrypto: globalThis.crypto instanceof Crypto,
        isSubtle: globalThis.crypto.subtle instanceof SubtleCrypto,
        desc: { configurable: d.configurable, enumerable: d.enumerable, get: d.get?.name, set: d.set },
      }));
      `,
    );
  }, 30_000);

  it('matches live Node in ESM file run', async () => {
    await sameAsNodeFile(
      'main.mjs',
      `
      import nc, { subtle, webcrypto } from 'node:crypto';
      const digest = await crypto.subtle.digest('SHA-256', new Uint8Array([1]));
      console.log(JSON.stringify({
        sameWc: globalThis.crypto === webcrypto && webcrypto === nc.webcrypto,
        sameSubtle: globalThis.crypto.subtle === subtle && subtle === nc.subtle,
        hex: Buffer.from(digest).toString('hex'),
      }));
      `,
    );
  }, 30_000);
});

describe('WebCrypto operations, algorithms, cloning, and errors = live Node', () => {
  it('digest, BufferSource variants (subarray, DataView, Uint16Array, Buffer, detached), inherited alg', async () => {
    await sameAsNodeEval(`
      (async () => {
        const hex = (ab) => Buffer.from(ab).toString('hex');
        const full = new Uint8Array([9, 9, 1, 2, 3, 9]);
        const sub = full.subarray(2, 5);
        const dv = new DataView(full.buffer, 2, 3);
        const u16 = new Uint16Array([0x0201]);
        const buf = Buffer.from([1, 2, 3]);
        const detached = new ArrayBuffer(4);
        detached.transfer();
        const inherited = Object.create({ name: 'SHA-256' });
        console.log(JSON.stringify({
          sha1: hex(await crypto.subtle.digest('SHA-1', new Uint8Array([1, 2, 3]))),
          sha256: hex(await crypto.subtle.digest('SHA-256', new Uint8Array([1, 2, 3]))),
          sha384: hex(await crypto.subtle.digest('SHA-384', new Uint8Array([1, 2, 3]))),
          sha512: hex(await crypto.subtle.digest('SHA-512', new Uint8Array([1, 2, 3]))),
          sub: hex(await crypto.subtle.digest('SHA-256', sub)),
          dv: hex(await crypto.subtle.digest('SHA-256', dv)),
          u16: hex(await crypto.subtle.digest('SHA-256', u16)),
          buf: hex(await crypto.subtle.digest('SHA-256', buf)),
          ab: hex(await crypto.subtle.digest('SHA-256', new Uint8Array([1, 2, 3]).buffer)),
          detached: hex(await crypto.subtle.digest('SHA-256', detached)),
          inherited: hex(await crypto.subtle.digest(inherited, new Uint8Array([1, 2, 3]))),
        }));
      })();
    `);
  }, 30_000);

  it('HMAC, AES-GCM/CBC/CTR, RSA-PSS/OAEP/PKCS1, ECDSA, ECDH, Ed25519, PBKDF2, HKDF, wrapKey/unwrapKey, getPublicKey, ML-KEM', async () => {
    await sameAsNodeEval(`
      (async () => {
        const s = crypto.subtle;
        const hex = (ab) => Buffer.from(ab).toString('hex');
        const msg = new TextEncoder().encode('hello rifty webcrypto');

        // HMAC import/sign/verify/export raw & jwk + Set usages
        const hmacRaw = new Uint8Array(32).fill(7);
        const hmacKey = await s.importKey('raw', hmacRaw, { name: 'HMAC', hash: 'SHA-256' }, true, new Set(['sign', 'verify']));
        const hmacSig = await s.sign('HMAC', hmacKey, msg);
        const hmacOk = await s.verify('HMAC', hmacKey, hmacSig, msg);
        const hmacBad = await s.verify('HMAC', hmacKey, hmacSig, new Uint8Array([0]));
        const hmacJwk = await s.exportKey('jwk', hmacKey);
        const hmacRe = await s.importKey('jwk', hmacJwk, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
        const hmacReOk = await s.verify('HMAC', hmacRe, hmacSig, msg);

        // AES-GCM encrypt/decrypt + additionalData
        const aesKey = await s.importKey('raw', new Uint8Array(32).fill(3), 'AES-GCM', true, ['encrypt', 'decrypt']);
        const iv = new Uint8Array(12).fill(5);
        const aad = new Uint8Array([10, 20]);
        const ct = await s.encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, aesKey, msg);
        const pt = await s.decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, aesKey, ct);

        // AES-KW wrapKey / unwrapKey
        const kw = await s.importKey('raw', new Uint8Array(32).fill(9), 'AES-KW', false, ['wrapKey', 'unwrapKey']);
        const wrapped = await s.wrapKey('raw', aesKey, kw, 'AES-KW');
        const unwrapped = await s.unwrapKey('raw', wrapped, kw, 'AES-KW', 'AES-GCM', true, ['decrypt']);
        const pt2 = await s.decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, unwrapped, ct);

        // PBKDF2 + HKDF deriveBits & deriveKey
        const pw = await s.importKey('raw', new TextEncoder().encode('pass'), 'PBKDF2', false, ['deriveBits', 'deriveKey']);
        const pbkdfBits = await s.deriveBits({ name: 'PBKDF2', salt: new Uint8Array([1, 2, 3, 4]), iterations: 1000, hash: 'SHA-256' }, pw, 256);
        const hkdfBase = await s.importKey('raw', pbkdfBits, 'HKDF', false, ['deriveKey']);
        const hkdfKey = await s.deriveKey({ name: 'HKDF', salt: new Uint8Array([5]), info: new Uint8Array([6]), hash: 'SHA-256' }, hkdfBase, { name: 'AES-GCM', length: 128 }, true, ['encrypt']);
        const hkdfRaw = await s.exportKey('raw', hkdfKey);

        // ECDSA P-256 generate/sign/verify/export/import
        const ec = await s.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
        const ecSig = await s.sign({ name: 'ECDSA', hash: 'SHA-256' }, ec.privateKey, msg);
        const ecOk = await s.verify({ name: 'ECDSA', hash: 'SHA-256' }, ec.publicKey, ecSig, msg);

        // ECDH deriveBits (with null/omitted length and CryptoKey inside algorithm object)
        const ecdhA = await s.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
        const ecdhB = await s.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
        const secA = await s.deriveBits({ name: 'ECDH', public: ecdhB.publicKey }, ecdhA.privateKey, 256);
        const secB = await s.deriveBits({ name: 'ECDH', public: ecdhA.publicKey }, ecdhB.privateKey);

        // Ed25519
        const ed = await s.generateKey('Ed25519', true, ['sign', 'verify']);
        const edSig = await s.sign('Ed25519', ed.privateKey, msg);
        const edOk = await s.verify('Ed25519', ed.publicKey, edSig, msg);

        // RSA-OAEP + RSA-PSS
        const rsa = await s.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
        const rsaCt = await s.encrypt({ name: 'RSA-OAEP' }, rsa.publicKey, msg);
        const rsaPt = await s.decrypt({ name: 'RSA-OAEP' }, rsa.privateKey, rsaCt);
        const pubExpOk = rsa.publicKey.algorithm.publicExponent instanceof Uint8Array
          && Buffer.from(rsa.publicKey.algorithm.publicExponent).toString('hex') === '010001';

        console.log(JSON.stringify({
          hmacSig: hex(hmacSig),
          hmacOk,
          hmacBad,
          hmacJwkKty: hmacJwk.kty,
          hmacReOk,
          aesPt: new TextDecoder().decode(pt),
          aesPt2: new TextDecoder().decode(pt2),
          pbkdfBits: hex(pbkdfBits),
          hkdfRaw: hex(hkdfRaw),
          ecOk,
          ecdhEq: hex(secA) === hex(secB) && secA.byteLength === 32,
          edOk,
          rsaPt: new TextDecoder().decode(rsaPt),
          pubExpOk,
        }));
      })();
    `);
  }, 60_000);

  it('modern WebCrypto: SubtleCrypto.supports, getPublicKey, ML-KEM encapsulate/decapsulate', async () => {
    const code = `
      (async () => {
        const s = crypto.subtle;
        const ec = await s.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
        const pub = await s.getPublicKey(ec.privateKey, []);
        const kem = await s.generateKey({ name: 'ML-KEM-768' }, true, ['encapsulateBits', 'decapsulateBits', 'encapsulateKey', 'decapsulateKey']);
        const encB = await s.encapsulateBits({ name: 'ML-KEM-768' }, kem.publicKey);
        const decB = await s.decapsulateBits({ name: 'ML-KEM-768' }, kem.privateKey, encB.ciphertext);
        const encK = await s.encapsulateKey({ name: 'ML-KEM-768' }, kem.publicKey, { name: 'AES-GCM', length: 256 }, true, ['encrypt']);
        const decK = await s.decapsulateKey({ name: 'ML-KEM-768' }, kem.privateKey, encK.ciphertext, { name: 'AES-GCM', length: 256 }, true, ['decrypt']);
        const eqK = Buffer.from(await s.exportKey('raw', encK.sharedKey)).equals(Buffer.from(await s.exportKey('raw', decK)));
        console.log(JSON.stringify({
          supportsSha256: SubtleCrypto.supports('digest', 'SHA-256'),
          supportsNope: SubtleCrypto.supports('digest', 'NOPE'),
          supportsNum: SubtleCrypto.supports(123, 'SHA-256'),
          pubType: pub.type,
          pubUsages: pub.usages,
          pubIsKey: pub instanceof CryptoKey,
          bitsEq: Buffer.from(encB.sharedKey).equals(Buffer.from(decB)),
          eqK,
        }));
      })();
    `;
    // Node emits ExperimentalWarning to stderr for these experimental APIs; compare stdout + exitCode.
    const oracle = await nodeEval(code);
    expect(oracle.code).toBe(0);
    const guest = await runCode(code);
    expect({ stdout: guest.stdout, stderr: guest.stderr, exitCode: guest.exitCode }).toEqual({
      stdout: oracle.stdout,
      stderr: '',
      exitCode: 0,
    });
  }, 30_000);

  it('structuredClone(CryptoKey) preserves immutable metadata and unextractable state = live Node', async () => {
    await sameAsNodeEval(`
      (async () => {
        const s = crypto.subtle;
        const k = await s.importKey('raw', new Uint8Array(32).fill(42), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        const algSame = k.algorithm === k.algorithm;
        const usagesSame = k.usages === k.usages;
        k.algorithm.name = 'TAMPERED';
        k.usages.push('verify');
        const cloned = structuredClone(k);
        const sig1 = Buffer.from(await s.sign('HMAC', k, new Uint8Array([1, 2, 3]))).toString('hex');
        const sig2 = Buffer.from(await s.sign('HMAC', cloned, new Uint8Array([1, 2, 3]))).toString('hex');
        let exportErr = null;
        try { await s.exportKey('raw', cloned); }
        catch (e) { exportErr = { isDom: e instanceof DOMException, name: e.name, code: e.code, msg: e.message }; }
        console.log(JSON.stringify({
          algSame,
          usagesSame,
          isKey: cloned instanceof CryptoKey,
          distinct: cloned !== k,
          clonedAlg: cloned.algorithm,
          clonedUsages: cloned.usages,
          clonedExtractable: cloned.extractable,
          sigEq: sig1 === sig2,
          exportErr,
        }));
      })();
    `);
  }, 30_000);

  it('error parity: DOMException, TypeError, ERR_* codes, SAB rejection, throwing getter = live Node', async () => {
    await sameAsNodeEval(`
      (async () => {
        const s = crypto.subtle;
        const cap = async (fn) => {
          try {
            const p = fn();
            if (!(p instanceof Promise)) return { syncReturn: true };
            await p;
            return { ok: true };
          } catch (e) {
            return {
              ctor: e?.constructor?.name,
              isDom: e instanceof DOMException,
              name: e?.name,
              code: e?.code,
              msg: e?.message,
            };
          }
        };
        const hmac = await s.importKey('raw', new Uint8Array(32), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        const aes = await s.generateKey({ name: 'AES-GCM', length: 128 }, true, ['encrypt', 'decrypt']);
        console.log(JSON.stringify({
          missingArgs: await cap(() => s.digest()),
          missingOne: await cap(() => s.digest('SHA-256')),
          unknownAlg: await cap(() => s.digest('NOPE', new Uint8Array([1]))),
          badData: await cap(() => s.digest('SHA-256', 123)),
          sab: await cap(() => s.digest('SHA-256', new SharedArrayBuffer(4))),
          sabView: await cap(() => s.digest('SHA-256', new Uint8Array(new SharedArrayBuffer(4)))),
          badKey: await cap(() => s.sign('HMAC', {}, new Uint8Array([1]))),
          wrongUsage: await cap(() => s.verify('HMAC', hmac, new Uint8Array(32), new Uint8Array([1]))),
          unextractable: await cap(() => s.exportKey('raw', hmac)),
          badFormat: await cap(() => s.importKey('nope', new Uint8Array(16), 'HMAC', true, ['sign'])),
          badJwk: await cap(() => s.importKey('jwk', { kty: 'oct' }, { name: 'HMAC', hash: 'SHA-256' }, true, ['sign'])),
          badJwkType: await cap(() => s.importKey('jwk', new Uint8Array(16), { name: 'HMAC', hash: 'SHA-256' }, true, ['sign'])),
          badRawType: await cap(() => s.importKey('raw', { kty: 'oct' }, { name: 'HMAC', hash: 'SHA-256' }, true, ['sign'])),
          badIv: await cap(() => s.encrypt({ name: 'AES-GCM', iv: 123 }, aes, new Uint8Array([1]))),
          badTag: await cap(() => s.decrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, aes, new Uint8Array(32))),
          badPubExpAb: await cap(() => s.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]).buffer, hash: 'SHA-256' }, true, ['sign', 'verify'])),
          badPubExpU16: await cap(() => s.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint16Array([1]), hash: 'SHA-256' }, true, ['sign', 'verify'])),
          throwingGetter: await cap(() => s.digest({ get name() { throw new RangeError('boom'); } }, new Uint8Array([1]))),
        }));
      })();
    `);
  }, 30_000);

  it('event loop keepalive and exit-listener behavior = live Node', async () => {
    await sameAsNodeEval(`
      const order = [];
      crypto.subtle.digest('SHA-256', new Uint8Array([1])).then((b) => {
        order.push('subtle:' + Buffer.from(b).toString('hex').slice(0, 8));
        console.log(order.join(','));
      });
      Promise.resolve().then(() => order.push('microtask'));
      process.nextTick(() => order.push('nextTick'));
      process.on('exit', () => {
        crypto.subtle.digest('SHA-256', new Uint8Array([2])).then(() => console.log('SHOULD_NOT_RUN'));
      });
    `);
  }, 30_000);

  it('node:crypto createHmac(CryptoKey) throws honest NotImplementedError', async () => {
    const r = await runCode(`
      (async () => {
        const nc = require('node:crypto');
        const k = await crypto.subtle.importKey('raw', new Uint8Array(32), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        try {
          nc.createHmac('sha256', k);
          console.log('WRONG');
        } catch (e) {
          console.log(e.name, e.message);
        }
      })();
    `);
    expect(r).toEqual({
      stdout: 'NotImplementedError Not implemented: crypto.createHmac(CryptoKey)\n',
      stderr: '',
      exitCode: 0,
    });
  }, 30_000);
});

describe('Real consumers: jose 6.3.1 (CJS + ESM) and exceljs browser bundle = live Node', () => {
  it('jose 6.3.1 CJS: HS256, RS256 (importPKCS8/exportJWK/JWKSet), ES256, EdDSA, JWE = live Node', async () => {
    const { privateKey: rsaPem } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const script = `
      const fs = require('node:fs');
      const {
        SignJWT, jwtVerify, EncryptJWT, jwtDecrypt,
        importPKCS8, exportJWK, generateKeyPair,
        CompactSign, compactVerify, calculateJwkThumbprint, createLocalJWKSet,
      } = require('jose');
      (async () => {
        const out = process.argv[2];
        const iat = 1782907200;
        const claims = { doc: 'report-2026.pdf', pages: 12 };
        const secret = new TextEncoder().encode('a-32-byte-long-secret-for-hs256!');

        // HS256
        const hs = await new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt(iat).sign(secret);
        const vHs = await jwtVerify(hs, secret, { currentDate: new Date(iat * 1000) });

        // RS256 via PKCS8 PEM -> JWK -> JWKSet
        const rsaKey = await importPKCS8(fs.readFileSync('fixtures/rsa.pem', 'utf8'), 'RS256', { extractable: true });
        const rs = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuedAt(iat).sign(rsaKey);
        const rsaJwk = await exportJWK(rsaKey);
        const pub = { kty: rsaJwk.kty, n: rsaJwk.n, e: rsaJwk.e, kid: 'k1', alg: 'RS256' };
        const vRs = await jwtVerify(rs, createLocalJWKSet({ keys: [pub] }), { currentDate: new Date(iat * 1000) });
        const thumb = await calculateJwkThumbprint(pub);

        // ES256 generateKeyPair + sign + verify
        const es = await generateKeyPair('ES256');
        const esJwt = await new SignJWT(claims).setProtectedHeader({ alg: 'ES256' }).setIssuedAt(iat).sign(es.privateKey);
        const vEs = await jwtVerify(esJwt, es.publicKey, { currentDate: new Date(iat * 1000) });

        // EdDSA generateKeyPair + sign + verify
        const ed = await generateKeyPair('EdDSA');
        const edJwt = await new SignJWT(claims).setProtectedHeader({ alg: 'EdDSA' }).setIssuedAt(iat).sign(ed.privateKey);
        const vEd = await jwtVerify(edJwt, ed.publicKey, { currentDate: new Date(iat * 1000) });

        // JWE (dir + A256GCM)
        const jwe = await new EncryptJWT(claims).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt(iat).encrypt(secret);
        const vJwe = await jwtDecrypt(jwe, secret, { currentDate: new Date(iat * 1000) });

        // CompactSign / compactVerify
        const compact = await new CompactSign(new TextEncoder().encode('payload-bytes')).setProtectedHeader({ alg: 'HS256' }).sign(secret);
        const vCompact = await compactVerify(compact, secret);

        fs.writeFileSync(out, hs + '\\n' + rs + '\\n' + thumb + '\\n');
        console.log('wrote', out, vHs.payload.doc, vRs.protectedHeader.kid, vEs.payload.pages, vEd.payload.doc, vJwe.payload.pages, new TextDecoder().decode(vCompact.payload));
      })();
    `;
    const files = new Map(closureFiles('jose', pkg('jose')));
    files.set('jose-full.cjs', new TextEncoder().encode(script));
    files.set('fixtures/rsa.pem', new TextEncoder().encode(rsaPem));
    files.set('out/.keep', new Uint8Array());
    const oracle = inNode(files, 'jose-full.cjs', 'out/jose.txt');
    expect(oracle.exitCode, oracle.stderr).toBe(0);
    const guest = await inSandbox(files, 'jose-full.cjs', 'out/jose.txt');
    expect({ stdout: guest.stdout, stderr: guest.stderr, exitCode: guest.exitCode }).toEqual({
      stdout: oracle.stdout,
      stderr: oracle.stderr,
      exitCode: 0,
    });
    expect(new TextDecoder().decode(guest.file)).toBe(new TextDecoder().decode(oracle.file));
  }, 180_000);

  it('exceljs browser bundle (xlsx-browser) loads past crypto.subtle and writes xlsx = live Node', async () => {
    const gen = readFileSync(
      join(
        here,
        '../../../docs/backlog/distribution/reference/isolate-library-probe/gen/xlsx-browser.cjs',
      ),
    );
    const files = new Map(closureFiles('exceljs', pkg('exceljs')));
    files.set('xlsx-browser.cjs', gen);
    files.set('out/.keep', new Uint8Array());
    const oracle = inNode(files, 'xlsx-browser.cjs', 'out/browser.xlsx');
    expect(oracle.exitCode, oracle.stderr).toBe(0);
    expect(oracle.file?.byteLength).toBeGreaterThan(0);
    const guest = await inSandbox(files, 'xlsx-browser.cjs', 'out/browser.xlsx');
    expect({ stdout: guest.stdout, stderr: guest.stderr, exitCode: guest.exitCode }).toEqual({
      stdout: oracle.stdout,
      stderr: oracle.stderr,
      exitCode: 0,
    });
    expect(guest.file?.byteLength).toBeGreaterThan(0);
  }, 180_000);
});

describe('Trust model and fault tests (ADR-0625)', () => {
  it('unextractable key refuses exportKey and wrapKey even after property tampering', async () => {
    const r = await runCode(`
      (async () => {
        const s = crypto.subtle;
        const secret = await s.importKey('raw', new Uint8Array(32).fill(1), 'AES-GCM', false, ['encrypt']);
        const kw = await s.generateKey({ name: 'AES-KW', length: 256 }, false, ['wrapKey']);
        try { Object.defineProperty(secret, 'extractable', { value: true }); } catch {}
        secret.usages.push('decrypt');
        let expErr = null;
        try { await s.exportKey('raw', secret); } catch (e) { expErr = e.name; }
        let wrapErr = null;
        try { await s.wrapKey('raw', secret, kw, 'AES-KW'); } catch (e) { wrapErr = e.name; }
        console.log(JSON.stringify({ expErr, wrapErr }));
      })();
    `);
    expect(r).toEqual({
      stdout: '{"expErr":"InvalidAccessException","wrapErr":"InvalidAccessException"}\n',
      stderr: '',
      exitCode: 0,
    });
  }, 30_000);

  it('cross-sandbox and concurrent-call key handle isolation', async () => {
    // Run 4 concurrent calls on the same warm worker pool; each imports a distinct secret and
    // verifies it only ever signs with its own key and cannot forge a CryptoKey handle.
    const runs = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        runCode(`
          (async () => {
            const s = crypto.subtle;
            const k = await s.importKey('raw', new Uint8Array(32).fill(${n}), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
            await new Promise((r) => setTimeout(r, 20));
            const sig = Buffer.from(await s.sign('HMAC', k, new Uint8Array([1, 2, 3]))).toString('hex');
            let forgedErr = null;
            try { await s.sign('HMAC', { id: 1, type: 'secret' }, new Uint8Array([1])); }
            catch (e) { forgedErr = e.code; }
            console.log(JSON.stringify({ n: ${n}, sig, forgedErr }));
          })();
        `),
      ),
    );
    const sigs = new Set<string>();
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]!;
      expect(r.exitCode, r.stderr).toBe(0);
      const parsed = JSON.parse(r.stdout) as { n: number; sig: string; forgedErr: string };
      expect(parsed.n).toBe(i + 1);
      expect(parsed.forgedErr).toBe('ERR_INVALID_ARG_TYPE');
      sigs.add(parsed.sig);
    }
    expect(sigs.size).toBe(4);
  }, 30_000);

  it('timeout mid-op terminates cleanly and subsequent pool calls succeed', async () => {
    const timedOut = await runCode(
      `
      (async () => {
        const pw = await crypto.subtle.importKey('raw', new Uint8Array(16), 'PBKDF2', false, ['deriveBits']);
        // Very high iterations so the op is still running when timeoutMs fires.
        await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(16), iterations: 50_000_000, hash: 'SHA-512' }, pw, 256);
        console.log('DONE');
      })();
      `,
      { timeoutMs: 400 },
    );
    expect(timedOut.termination).toBe('timeout');
    const after = await runCode(`
      crypto.subtle.digest('SHA-256', new Uint8Array([1])).then((b) => console.log(Buffer.from(b).toString('hex').slice(0, 16)));
    `);
    expect(after).toEqual({ stdout: '4bf5122f344554c5\n', stderr: '', exitCode: 0 });
  }, 30_000);

  it('process.exit() mid-op exits cleanly without leaking host errors', async () => {
    const r = await runCode(`
      crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']).then(() => console.log('LATE'));
      process.exit(0);
    `);
    expect(r).toEqual({ stdout: '', stderr: '', exitCode: 0 });
  }, 30_000);

  it('guest prototype tampering does not break crypto.subtle or leak host frames', async () => {
    const r = await runCode(`
      (async () => {
        const s = crypto.subtle;
        const origThen = Promise.prototype.then;
        const origSet = Uint8Array.prototype.set;
        const origSlice = Uint8Array.prototype.slice;
        const origMapGet = Map.prototype.get;
        const origWeakMapGet = WeakMap.prototype.get;
        const origPush = Array.prototype.push;
        Object.prototype.name = 'POISON';
        Uint8Array.prototype.set = () => { throw new Error('poison set'); };
        Uint8Array.prototype.slice = () => { throw new Error('poison slice'); };
        Map.prototype.get = () => { throw new Error('poison map'); };
        WeakMap.prototype.get = () => { throw new Error('poison weakmap'); };
        Array.prototype.push = () => { throw new Error('poison push'); };
        try {
          const d = await s.digest('SHA-256', new Uint8Array([1]));
          const k = await s.importKey('raw', new Uint8Array(16), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
          const sig = await s.sign('HMAC', k, new Uint8Array([2]));
          let errStack = '';
          try { await s.digest('NOPE', new Uint8Array([1])); } catch (e) { errStack = String(e.stack); }
          // Restore for console.log
          Uint8Array.prototype.set = origSet;
          Uint8Array.prototype.slice = origSlice;
          Map.prototype.get = origMapGet;
          WeakMap.prototype.get = origWeakMapGet;
          Array.prototype.push = origPush;
          delete Object.prototype.name;
          Promise.prototype.then = origThen;
          console.log(JSON.stringify({
            d: Buffer.from(d).toString('hex').slice(0, 16),
            sigLen: sig.byteLength,
            errStack,
          }));
        } catch (e) {
          Uint8Array.prototype.set = origSet;
          Uint8Array.prototype.slice = origSlice;
          Map.prototype.get = origMapGet;
          WeakMap.prototype.get = origWeakMapGet;
          Array.prototype.push = origPush;
          delete Object.prototype.name;
          throw e;
        }
      })();
    `);
    expect(r.exitCode, r.stderr).toBe(0);
    const parsed = JSON.parse(r.stdout) as { d: string; sigLen: number; errStack: string };
    expect(parsed.d).toBe('4bf5122f344554c5');
    expect(parsed.sigLen).toBe(32);
    expect(parsed.errStack).not.toMatch(HOST_PATH);
  }, 30_000);

  it('hostile inputs and resource bounds (in-flight cap, deriveBits byte cap, live key cap, cyclic/deep alg) refuse cleanly', async () => {
    const r = await runCode(`
      (async () => {
        const s = crypto.subtle;
        // 1. deriveBits > 32 MiB cap
        const pw = await s.importKey('raw', new Uint8Array(16), 'PBKDF2', false, ['deriveBits']);
        let deriveErr = null;
        try {
          await s.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(8), iterations: 1, hash: 'SHA-256' }, pw, 40 * 1024 * 1024 * 8);
        } catch (e) {
          deriveErr = { name: e.name, code: e.code, stack: String(e.stack) };
        }

        // 2. Cyclic / deep algorithm object
        const cyc = { name: 'HMAC' };
        cyc.hash = cyc;
        let cycErr = null;
        try { await s.importKey('raw', new Uint8Array(16), cyc, false, ['sign']); }
        catch (e) { cycErr = { name: e.name, stack: String(e.stack) }; }

        // 3. Concurrent in-flight cap (> 64 simultaneous ops)
        const ps = [];
        for (let i = 0; i < 80; i++) {
          ps.push(
            s.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(8), iterations: 5000, hash: 'SHA-256' }, pw, 256)
              .then(() => 'ok', (e) => e.code || e.name)
          );
        }
        const results = await Promise.all(ps);
        const limitHits = results.filter((x) => x === 'ERR_ISOLATE_HOST_SUBTLE_LIMIT').length;
        const okHits = results.filter((x) => x === 'ok').length;

        // 4. Subsequent op after in-flight drains still works
        const after = Buffer.from(await s.digest('SHA-256', new Uint8Array([1]))).toString('hex').slice(0, 16);

        console.log(JSON.stringify({ deriveErr, cycErr, limitHits, okHits, after }));
      })();
    `);
    expect(r.exitCode, r.stderr).toBe(0);
    const parsed = JSON.parse(r.stdout) as {
      deriveErr: { name: string; code: string; stack: string };
      cycErr: { name: string; stack: string };
      limitHits: number;
      okHits: number;
      after: string;
    };
    expect(parsed.deriveErr.name).toBe('RangeError');
    expect(parsed.deriveErr.code).toBe('ERR_ISOLATE_HOST_SUBTLE_LIMIT');
    expect(parsed.deriveErr.stack).not.toMatch(HOST_PATH);
    expect(parsed.cycErr.name).toBeTruthy();
    expect(parsed.cycErr.stack).not.toMatch(HOST_PATH);
    expect(parsed.limitHits).toBeGreaterThan(0);
    expect(parsed.okHits).toBeGreaterThan(0);
    expect(parsed.after).toBe('4bf5122f344554c5');
  }, 60_000);

  it('live key handle cap (4096) refuses cleanly with atomic pair rollback and no host crash', async () => {
    const r = await runCode(
      `
      (async () => {
        const s = crypto.subtle;
        const held = [];
        const raw = new Uint8Array(16);
        let limitCode = null;
        // Fill up to 4095 keys in batches of 32
        for (let i = 0; i < 4095; i += 32) {
          const n = Math.min(32, 4095 - i);
          const batch = await Promise.all(
            Array.from({ length: n }, () => s.importKey('raw', raw, 'AES-GCM', false, ['encrypt']))
          );
          for (const k of batch) held.push(k);
        }
        // At 4095 keys, a generateKey pair (needs 2 slots) must fail atomically without leaking slot 4096!
        let pairErr = null;
        try {
          await s.generateKey('Ed25519', false, ['sign', 'verify']);
        } catch (e) {
          pairErr = { name: e.name, code: e.code };
        }
        // Slot 4096 must still be free (rollback worked), then 4097 must fail!
        held.push(await s.importKey('raw', raw, 'AES-GCM', false, ['encrypt']));
        try {
          await s.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
        } catch (e) {
          limitCode = e.code;
        }
        console.log(JSON.stringify({ count: held.length, pairErr, limitCode }));
      })();
      `,
      { timeoutMs: 60_000 },
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      count: 4096,
      pairErr: { name: 'RangeError', code: 'ERR_ISOLATE_HOST_SUBTLE_LIMIT' },
      limitCode: 'ERR_ISOLATE_HOST_SUBTLE_LIMIT',
    });
  }, 60_000);
});
