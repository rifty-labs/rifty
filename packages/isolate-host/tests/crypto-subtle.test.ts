/**
 * WebCrypto (`crypto.subtle`, `Crypto`, `CryptoKey`, `SubtleCrypto`) in the isolate guest
 * (ADR-0625): parity against live Node v24.16.0 across `-e` (`runCode`) and file (`createSandbox`),
 * real consumers (`jose` 6.3.1 CJS/ESM across HS256/RS256/ES256/EdDSA/JWE, `exceljs` browser
 * bundle), and trust-model fault tests (unextractable key refusal, cross-sandbox key handle
 * isolation, abort/destroy mid-op, prototype tampering, resource bounds, no host stack leak).
 */
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createSandbox, runCode } from '../src/index.ts';
import { ooxmlParts } from './ooxml-parts.ts';
import { closureFiles, inNode, inSandbox } from './package-closure.ts';
import { FRAMES, consumer, nodeEval, nodeSequence } from './support.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = (name: string) => realpathSync(join(here, '../node_modules', name));
const HOST_PATH = /file:|node:internal(?!\/rifty:)|\/node_modules\/|\.ts:|child\.js/;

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
        .map((k) => [
          k,
          desc(SubtleCrypto.prototype, k),
          SubtleCrypto.prototype[k].length,
          SubtleCrypto.prototype[k].constructor.name,
        ]);
      const keyGetters = ['type', 'extractable', 'algorithm', 'usages']
        .map((k) => [k, desc(CryptoKey.prototype, k)]);
      const sampleKey = await wc.subtle.importKey(
        'raw',
        new Uint8Array(16),
        'AES-GCM',
        false,
        ['encrypt'],
      );
      const innerProto = Object.getPrototypeOf(sampleKey);
      const outerProto = Object.getPrototypeOf(innerProto);
      console.log(JSON.stringify({
        globals: {
          Crypto: desc(globalThis, 'Crypto'),
          CryptoKey: desc(globalThis, 'CryptoKey'),
          SubtleCrypto: desc(globalThis, 'SubtleCrypto'),
        },
        ctorNames: [Crypto.name, SubtleCrypto.name, CryptoKey.name],
        ncDescriptors: {
          webcrypto: desc(nc, 'webcrypto'),
          subtle: desc(nc, 'subtle'),
        },
        keyProtoChain: {
          innerNotCryptoKeyProto: innerProto !== CryptoKey.prototype,
          outerIsCryptoKeyProto: outerProto === CryptoKey.prototype,
          innerCtorIsCryptoKey: innerProto.constructor === CryptoKey,
          cryptoKeyProtoHasCloneSyms: Reflect.ownKeys(CryptoKey.prototype)
            .filter((k) => typeof k === 'symbol' && String(k).includes('messaging_'))
            .length,
          innerProtoSymCount: Reflect.ownKeys(innerProto).filter((k) => typeof k === 'symbol').length,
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

        // AES-CBC and AES-CTR encrypt/decrypt
        const cbcKey = await s.importKey('raw', new Uint8Array(16).fill(4), 'AES-CBC', true, ['encrypt', 'decrypt']);
        const cbcIv = new Uint8Array(16).fill(6);
        const cbcCt = await s.encrypt({ name: 'AES-CBC', iv: cbcIv }, cbcKey, msg);
        const cbcPt = await s.decrypt({ name: 'AES-CBC', iv: cbcIv }, cbcKey, cbcCt);

        const ctrKey = await s.importKey('raw', new Uint8Array(16).fill(8), 'AES-CTR', true, ['encrypt', 'decrypt']);
        const ctrCounter = new Uint8Array(16).fill(2);
        const ctrCt = await s.encrypt({ name: 'AES-CTR', counter: ctrCounter, length: 64 }, ctrKey, msg);
        const ctrPt = await s.decrypt({ name: 'AES-CTR', counter: ctrCounter, length: 64 }, ctrKey, ctrCt);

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

        // X25519 deriveBits
        const xA = await s.generateKey('X25519', true, ['deriveBits']);
        const xB = await s.generateKey('X25519', true, ['deriveBits']);
        const xSecA = await s.deriveBits({ name: 'X25519', public: xB.publicKey }, xA.privateKey, 256);
        const xSecB = await s.deriveBits({ name: 'X25519', public: xA.publicKey }, xB.privateKey, 256);

        // Ed25519
        const ed = await s.generateKey('Ed25519', true, ['sign', 'verify']);
        const edSig = await s.sign('Ed25519', ed.privateKey, msg);
        const edOk = await s.verify('Ed25519', ed.publicKey, edSig, msg);

        // RSA-OAEP + RSA-PSS + RSASSA-PKCS1-v1_5
        const rsa = await s.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
        const rsaCt = await s.encrypt({ name: 'RSA-OAEP' }, rsa.publicKey, msg);
        const rsaPt = await s.decrypt({ name: 'RSA-OAEP' }, rsa.privateKey, rsaCt);
        const pubExpOk = rsa.publicKey.algorithm.publicExponent instanceof Uint8Array
          && Buffer.from(rsa.publicKey.algorithm.publicExponent).toString('hex') === '010001';

        const pss = await s.generateKey({ name: 'RSA-PSS', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
        const pssSig = await s.sign({ name: 'RSA-PSS', saltLength: 32 }, pss.privateKey, msg);
        const pssOk = await s.verify({ name: 'RSA-PSS', saltLength: 32 }, pss.publicKey, pssSig, msg);

        console.log(JSON.stringify({
          hmacSig: hex(hmacSig),
          hmacOk,
          hmacBad,
          hmacJwkKty: hmacJwk.kty,
          hmacReOk,
          aesPt: new TextDecoder().decode(pt),
          aesPt2: new TextDecoder().decode(pt2),
          cbcCt: hex(cbcCt),
          cbcPt: new TextDecoder().decode(cbcPt),
          ctrCt: hex(ctrCt),
          ctrPt: new TextDecoder().decode(ctrPt),
          pbkdfBits: hex(pbkdfBits),
          hkdfRaw: hex(hkdfRaw),
          ecOk,
          ecdhEq: hex(secA) === hex(secB) && secA.byteLength === 32,
          x25519Eq: hex(xSecA) === hex(xSecB) && xSecA.byteLength === 32,
          edOk,
          rsaPt: new TextDecoder().decode(rsaPt),
          pubExpOk,
          pssOk,
        }));
      })();
    `);
  }, 60_000);

  it('modern WebCrypto: SubtleCrypto.supports, getPublicKey, ML-KEM encapsulate/decapsulate', async () => {
    const code = `
      (async () => {
        const s = crypto.subtle;
        const ec = await s.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
        const clonedPub = structuredClone(ec.publicKey);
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
          supportsEcdhKey: SubtleCrypto.supports('deriveBits', { name: 'ECDH', public: ec.publicKey }),
          supportsEcdhClonedKey: SubtleCrypto.supports('deriveBits', { name: 'ECDH', public: clonedPub }),
          supportsWrap: SubtleCrypto.supports('wrapKey', 'AES-KW', 'AES-GCM'),
          supportsUnwrap: SubtleCrypto.supports('unwrapKey', 'AES-KW', 'AES-GCM'),
          supportsOrder: (() => {
            const ord = [];
            SubtleCrypto.supports('unwrapKey', { get name() { ord.push('1st'); return 'AES-KW'; } }, { get name() { ord.push('3rd'); return 'AES-GCM'; } });
            return ord;
          })(),
          supportsDeriveKey: SubtleCrypto.supports('deriveKey', { name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(1), iterations: 1 }, { name: 'AES-GCM', length: 256 }),
          supportsDeriveBitsLen: SubtleCrypto.supports('deriveBits', { name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(1), iterations: 1 }, 256),
          supportsGetterThrow: SubtleCrypto.supports('digest', { get name() { throw new Error('boom'); } }),
          supportsSymBeforeBigInt: (() => { try { return { ok: true, v: SubtleCrypto.supports('deriveBits', Symbol('x'), 256n) }; } catch (e) { return { ok: false, name: e.name, code: e.code, msg: e.message }; } })(),
          supportsSymThird: (() => { try { return { ok: true, v: SubtleCrypto.supports('deriveKey', 'PBKDF2', Symbol('x')) }; } catch (e) { return { ok: false, name: e.name, code: e.code, msg: e.message }; } })(),
          cshakeHex: Buffer.from(await s.digest({ name: 'cSHAKE128', outputLength: 128 }, new Uint8Array([3, 4]))).toString('hex'),
          kmacHex: await (async () => {
            const kk = await s.importKey('raw-secret', new Uint8Array(16).fill(1), 'KMAC128', false, ['sign', 'verify']);
            const sig = await s.sign({ name: 'KMAC128', outputLength: 128 }, kk, new Uint8Array([3, 4]));
            const ok = await s.verify({ name: 'KMAC128', outputLength: 128 }, kk, sig, new Uint8Array([3, 4]));
            const cap = async (fn) => { try { await fn(); return 'ok'; } catch (e) { return { name: e.name, msg: e.message }; } };
            return {
              hex: Buffer.from(sig).toString('hex'),
              ok,
              len64: await cap(() => s.importKey('raw-secret', new Uint8Array(32), { name: 'KMAC128', length: 64 }, false, ['sign'])),
              len121: await cap(() => s.importKey('raw-secret', new Uint8Array(32), { name: 'KMAC128', length: 121 }, false, ['sign'])),
              len256_64: await cap(() => s.importKey('raw-secret', new Uint8Array(32), { name: 'KMAC256', length: 64 }, false, ['sign'])),
            };
          })(),
          chachaBadTag: await (async () => {
            const ck = await s.generateKey('ChaCha20-Poly1305', false, ['encrypt']);
            try { await s.encrypt({ name: 'ChaCha20-Poly1305', iv: new Uint8Array(12), tagLength: 96 }, ck, new Uint8Array([1])); return 'ok'; }
            catch (e) { return { name: e.name, msg: e.message }; }
          })(),
          argon2Hex: await (async () => {
            const ak = await s.importKey('raw-secret', new TextEncoder().encode('pw'), 'Argon2id', false, ['deriveBits']);
            return Buffer.from(await s.deriveBits({ name: 'Argon2id', nonce: new Uint8Array(16), parallelism: 1, memory: 64, passes: 1 }, ak, 256)).toString('hex');
          })(),
          pubType: pub.type,
          pubUsages: pub.usages,
          pubIsKey: pub instanceof CryptoKey,
          bitsEq: Buffer.from(encB.sharedKey).equals(Buffer.from(decB)),
          eqK,
          encapsBitsKeyBeforeAlg: await (async () => {
            try { await s.encapsulateBits({ get name() { throw new Error('alg'); } }, {}); return { ok: true }; }
            catch (e) { return { ok: false, name: e?.name, code: e?.code, msg: e?.message }; }
          })(),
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
              cause: e?.cause ? { name: e.cause.name, msg: e.cause.message } : null,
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
          detachedDataView: await cap(() => {
            const ab = new ArrayBuffer(4);
            const dv = new DataView(ab);
            ab.transfer();
            return s.digest('SHA-256', dv);
          }),
          newStringAlg: await cap(() => s.digest(new String('SHA-256'), new Uint8Array([1]))),
        }));
      })();
    `);
  }, 30_000);

  it('WebIDL dictionary/sequence conversion, AES-GCM mutation order, getRandomValues edge cases = live Node', async () => {
    await sameAsNodeEval(`
      (async () => {
        const s = crypto.subtle;
        const hex = (ab) => Buffer.from(ab).toString('hex');
        const data = new Uint8Array([1, 2, 3]);

        // 1. Non-enumerable prototype getter
        class Alg { get name() { return 'SHA-256'; } }
        const classDig = hex(await s.digest(new Alg(), data));

        // 2. Unrelated throwing and cyclic getters are ignored
        const withTrash = { name: 'SHA-256', get debug() { throw new Error('must not read'); } };
        withTrash.self = withTrash;
        const trashDig = hex(await s.digest(withTrash, data));

        // 3. Function-as-algorithm (.name)
        function fnAlg() {}
        Object.defineProperty(fnAlg, 'name', { value: 'SHA-256' });
        const fnDig = hex(await s.digest(fnAlg, data));

        // 4. AES-GCM member read order & deferred BufferSource copy:
        //    (a) get name() mutates iv before iv is read
        //    (b) get tagLength() mutates iv AFTER iv was read, BEFORE BufferSource copy!
        const aesKey = await s.importKey('raw', new Uint8Array(16).fill(11), 'AES-GCM', false, ['encrypt']);
        const iv = new Uint8Array(12);
        const order = [];
        const ct = hex(await s.encrypt({
          get iv() { order.push('iv'); return iv; },
          get name() { order.push('name'); iv[0] = 99; return 'AES-GCM'; },
        }, aesKey, data));
        const iv2 = new Uint8Array(12);
        const ctTagMut = hex(await s.encrypt({
          name: 'AES-GCM',
          iv: iv2,
          get tagLength() { iv2[0] = 7; return 128; },
        }, aesKey, data));

        // 5. Overridden Array[Symbol.iterator] on keyUsages & >1024 repeated usages
        const u = ['encrypt'];
        u[Symbol.iterator] = function* () { yield 'decrypt'; };
        const iterKey = await s.importKey('raw', new Uint8Array(16).fill(2), 'AES-GCM', false, u);
        const manyUsagesKey = await s.importKey('raw', new Uint8Array(16).fill(2), 'AES-GCM', false, Array(2000).fill('encrypt'));

        // 6. JWK key_ops as Set, strict alphabetical member read order, non-iterable oth rejection
        const jwk = await s.exportKey('jwk', await s.importKey('raw', new Uint8Array(16).fill(3), 'AES-GCM', true, ['encrypt']));
        jwk.key_ops = new Set(['encrypt']);
        const jwkKey = await s.importKey('jwk', jwk, 'AES-GCM', false, ['encrypt']);
        const jwkOrder = [];
        const orderedJwk = {
          get y() { jwkOrder.push('y'); return undefined; },
          get kty() { jwkOrder.push('kty'); return 'oct'; },
          get ext() { jwkOrder.push('ext'); return true; },
          get k() { jwkOrder.push('k'); return jwk.k; },
          get alg() { jwkOrder.push('alg'); return 'A128GCM'; },
        };
        await s.importKey('jwk', orderedJwk, 'AES-GCM', true, ['encrypt']);

        // 7. Operation-scoped algorithm dicts & argument order
        const opScopeOrder = [];
        await s.importKey('raw', new Uint8Array(16).fill(4), {
          get name() { opScopeOrder.push('imp.name'); return 'AES-GCM'; },
          get iv() { opScopeOrder.push('imp.iv'); return new Uint8Array(12); },
        }, false, ['encrypt']);
        const hm = await s.importKey('raw', new Uint8Array(16).fill(4), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        await s.sign({
          get name() { opScopeOrder.push('sign.name'); return 'HMAC'; },
          get hash() { opScopeOrder.push('sign.hash'); return 'SHA-256'; },
        }, hm, data);
        const x1 = await s.generateKey('X25519', false, ['deriveBits']);
        const x2 = await s.generateKey('X25519', false, ['deriveBits']);
        await s.deriveBits({
          get name() { opScopeOrder.push('x25519.name'); return 'X25519'; },
          get namedCurve() { opScopeOrder.push('x25519.namedCurve'); return 'P-256'; },
          public: x2.publicKey,
        }, x1.privateKey, 256);
        try {
          await s.digest({
            get name() { opScopeOrder.push('dig.name'); return 'AES-GCM'; },
            get iv() { opScopeOrder.push('dig.iv'); return new Uint8Array(12); },
          }, data);
        } catch {}

        // 8. BigInt, Symbol, JWK non-iterable oth, cyclic/throwing non-BufferSource data/iv,
        //    HMAC/KMAC importKey & unwrapKey length validation, detached dictionary iv, CryptoKey pre-validation,
        //    deriveBits length-before-algorithm order, per-step iter.next & done===true, JWK TypedArray
        const capAsync = async (fn) => {
          try { await fn(); return { ok: true }; }
          catch (e) { return { ok: false, name: e?.name, code: e?.code, msg: e?.message }; }
        };
        const cycObj = {};
        cycObj.self = cycObj;
        const throwObj = { get x() { throw new Error('must not touch'); } };
        const kwKey = await s.importKey('raw', new Uint8Array(16).fill(6), 'AES-KW', false, ['wrapKey', 'unwrapKey']);
        const rawHmac32 = await s.importKey('raw', new Uint8Array(32).fill(5), { name: 'HMAC', hash: 'SHA-256' }, true, ['sign']);
        const wrappedHmac = await s.wrapKey('raw', rawHmac32, kwKey, 'AES-KW');
        const hmacJwk = await s.exportKey('jwk', rawHmac32);
        const taJwk = new Uint8Array(4);
        Object.assign(taJwk, jwk);
        const taJwkKey = await s.importKey('jwk', taJwk, 'AES-GCM', false, ['encrypt']);
        const mutIt = {
          next() {
            this.next = () => ({ done: true });
            return { done: 1, value: 'sign' };
          },
        };
        const mutItKey = await s.importKey('raw', new Uint8Array(16).fill(8), { name: 'HMAC', hash: 'SHA-256' }, false, { [Symbol.iterator]() { return mutIt; } });
        let nextGets = 0;
        const cntIt = {
          i: 0,
          get next() {
            nextGets++;
            return () => (this.i++ === 0 ? { done: false, value: 'sign' } : { done: true });
          },
        };
        await s.importKey('raw', new Uint8Array(16).fill(8), { name: 'HMAC', hash: 'SHA-256' }, false, { [Symbol.iterator]() { return cntIt; } });
        let hashReads = 0;
        const statefulHash = { get name() { return ++hashReads === 1 ? 'SHA-256' : 'SHA-384'; } };
        const statefulHmac = await s.importKey('raw', new Uint8Array(32).fill(1), { name: 'HMAC', hash: statefulHash }, false, ['sign']);
        let badHashReads = 0;
        const errCases = {
          importBadFmtBeforeUsage: await capAsync(() => s.importKey('badFmt', new Uint8Array(16), 'AES-GCM', false, ['bad'])),
          unwrapBadFmtBeforeUsage: await capAsync(() => s.unwrapKey('badFmt', null, {}, 'AES-KW', 'AES-GCM', false, ['bad'])),
          genSymBeforeUsage: await capAsync(() => s.generateKey(Symbol('x'), false, ['bad'])),
          digestSymBeforeData: await capAsync(() => s.digest(Symbol('x'), null)),
          importSymBeforeUsage: await capAsync(() => s.importKey('raw', new Uint8Array(16), Symbol('x'), false, ['bad'])),
          deriveKeySymAlg2: await capAsync(() => s.deriveKey('PBKDF2', hm, Symbol('x'), false, ['bad'])),
          genNonIterBeforeAlg: await capAsync(() => s.generateKey({ get name() { throw new Error('alg'); } }, false, 123)),
          genUndefStepBeforeAlg: await capAsync(() => s.generateKey({ get name() { throw new Error('alg'); } }, false, { [Symbol.iterator]() { return { next() { return undefined; } }; } })),
          rawPrivateBadData: await capAsync(() => s.importKey('raw-private', null, 'Ed25519', false, ['sign'])),
          rawPrivateUnsupported: await capAsync(() => s.importKey('raw-private', new Uint8Array(32), 'Ed25519', false, ['sign'])),
          ensureShaNoToSha: await capAsync(() => s.generateKey({ name: 'HMAC', hash: { get name() { return ++badHashReads === 1 ? 'no' : 'SHA-384'; } }, get length() { throw new Error('len'); } }, false, ['sign'])),
          ensureShaBoxedHash: await capAsync(() => s.generateKey({ name: 'HMAC', hash: new String('SHA-256') }, false, ['sign'])),
          ensureShaBoxedName: await capAsync(() => s.generateKey({ name: 'HMAC', hash: { name: new String('SHA-256') } }, false, ['sign'])),
          ensureShaPbkdf2: await capAsync(() => s.deriveBits({ name: 'PBKDF2', hash: 'MD5', get iterations() { throw new Error('iter'); }, salt: new Uint8Array(1) }, hm, 128)),
          ensureShaRsa: await capAsync(() => s.generateKey({ name: 'RSA-PSS', hash: 'MD5', get modulusLength() { throw new Error('mod'); }, publicExponent: new Uint8Array([1, 0, 1]) }, false, ['sign'])),
          ensureShaHkdf: await capAsync(() => s.deriveBits({ name: 'HKDF', hash: 'MD5', get info() { throw new Error('info'); }, salt: new Uint8Array(1) }, hm, 128)),
          hashSymBeforeLen: await capAsync(() => s.generateKey({ name: 'HMAC', hash: Symbol('h'), get length() { throw new Error('len'); } }, false, ['sign'])),
          deriveBigInt: await capAsync(() => s.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(8), iterations: 1, hash: 'SHA-256' }, hm, 256n)),
          deriveBigIntHuge: await capAsync(() => s.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(8), iterations: 1, hash: 'SHA-256' }, hm, 536870912n)),
          deriveBigIntBeforeAlg: await capAsync(() => s.deriveBits({ get name() { throw new Error('alg'); } }, hm, 256n)),
          deriveSymBeforeAlg: await capAsync(() => s.deriveBits({ get name() { throw new Error('alg'); } }, hm, Symbol('x'))),
          signSymBeforeKey: await capAsync(() => s.sign(Symbol('x'), {}, null)),
          unwrapBothBad: await capAsync(() => s.unwrapKey('raw', null, {}, 'AES-KW', 'AES-GCM', false, ['encrypt'])),
          iterBadSymIter: await capAsync(() => s.generateKey('Ed25519', false, { [Symbol.iterator]: 1 })),
          iterBadNext: await capAsync(() => s.generateKey('Ed25519', false, { [Symbol.iterator]() { return { next: 1 }; } })),
          iterRemovedNext: await capAsync(() => s.generateKey('Ed25519', false, { [Symbol.iterator]() { return {}; } })),
          iterStepUndef: await capAsync(() => s.generateKey('Ed25519', false, { [Symbol.iterator]() { return { next() { return undefined; } }; } })),
          iterStepNull: await capAsync(() => s.generateKey('Ed25519', false, { [Symbol.iterator]() { return { next() { return null; } }; } })),
          iterStepOne: await capAsync(() => s.generateKey('Ed25519', false, { [Symbol.iterator]() { return { next() { return 1; } }; } })),
          hmacBigInt: await capAsync(() => s.generateKey({ name: 'HMAC', hash: 'SHA-256', length: 256n }, false, ['sign'])),
          digestSym: await capAsync(() => s.digest(Symbol('x'), data)),
          jwkOthNum: await capAsync(() => s.importKey('jwk', { kty: 'RSA', n: 'AQAB', e: 'AQAB', oth: 123 }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])),
          jwkOthObj: await capAsync(() => s.importKey('jwk', { kty: 'RSA', n: 'AQAB', e: 'AQAB', oth: {} }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])),
          digestCycData: await capAsync(() => s.digest('SHA-256', cycObj)),
          digestThrowData: await capAsync(() => s.digest('SHA-256', throwObj)),
          encryptCycIv: await capAsync(() => s.encrypt({ name: 'AES-GCM', iv: cycObj }, aesKey, data)),
          encryptThrowIv: await capAsync(() => s.encrypt({ name: 'AES-GCM', iv: throwObj }, aesKey, data)),
          hmacImpLen0: await capAsync(() => s.importKey('raw', new Uint8Array(32), { name: 'HMAC', hash: 'SHA-256', length: 0 }, false, ['sign'])),
          hmacImpLen64: await capAsync(() => s.importKey('raw', new Uint8Array(32), { name: 'HMAC', hash: 'SHA-256', length: 64 }, false, ['sign'])),
          hmacImpLen121: await capAsync(() => s.importKey('raw', new Uint8Array(32), { name: 'HMAC', hash: 'SHA-256', length: 121 }, false, ['sign'])),
          hmacJwkLen64: await capAsync(() => s.importKey('jwk', hmacJwk, { name: 'HMAC', hash: 'SHA-256', length: 64 }, false, ['sign'])),
          hmacUnwrapLen64: await capAsync(() => s.unwrapKey('raw', wrappedHmac, kwKey, 'AES-KW', { name: 'HMAC', hash: 'SHA-256', length: 64 }, false, ['sign'])),
          detachedDictIv: await capAsync(() => {
            const iv3 = new Uint8Array(12);
            return s.encrypt({ name: 'AES-GCM', iv: iv3, get tagLength() { iv3.buffer.transfer(); return 128; } }, aesKey, data);
          }),
          signBadKeyBeforeData: await capAsync(() => s.sign({ get name() { throw new Error('alg'); } }, {}, null)),
          deriveBadKeyBeforeAlg: await capAsync(() => s.deriveBits({ get name() { throw new Error('alg'); } }, {}, 256)),
        };

        // 9. Numeric coercion via valueOf(), deriveBits length-before-alg salt mutation, & ToUint32 wrap
        const pw = await s.importKey('raw', new Uint8Array(16).fill(5), 'PBKDF2', false, ['deriveBits']);
        const mutSalt = new Uint8Array(8);
        const bitsLenMutSalt = hex(await s.deriveBits(
          { name: 'PBKDF2', salt: mutSalt, iterations: 1, hash: 'SHA-256' },
          pw,
          { valueOf() { mutSalt[0] = 1; return 128; } },
        ));
        const bitsValOf = hex(await s.deriveBits(
          { name: 'PBKDF2', salt: new Uint8Array(8), iterations: 1, hash: 'SHA-256' },
          pw,
          { valueOf() { return 256; } },
        ));
        const bitsWrap = hex(await s.deriveBits(
          { name: 'PBKDF2', salt: new Uint8Array(8), iterations: 1, hash: 'SHA-256' },
          pw,
          2 ** 32 + 256,
        ));
        const hmacValOf = await s.generateKey(
          { name: 'HMAC', hash: 'SHA-256', length: { valueOf() { return 256; } } },
          false,
          ['sign'],
        );

        // 10. getRandomValues: missing arg, detached TypedArray, > 65536 exact QuotaExceededError
        const trySync = (fn) => {
          try { return { ok: true, v: fn() }; }
          catch (e) { return { ok: false, ctor: e?.constructor?.name, name: e?.name, code: e?.code, msg: e?.message }; }
        };
        const detachedBuf = new ArrayBuffer(8);
        const detachedTa = new Uint8Array(detachedBuf);
        detachedBuf.transfer();
        const rvDetached = crypto.getRandomValues(detachedTa) === detachedTa;

        console.log(JSON.stringify({
          classDig,
          trashDig,
          fnDig,
          order,
          ct,
          ctTagMut,
          iterUsages: iterKey.usages,
          manyUsages: manyUsagesKey.usages,
          jwkUsages: jwkKey.usages,
          jwkOrder,
          opScopeOrder,
          taJwkType: taJwkKey.type,
          mutItUsages: mutItKey.usages,
          nextGets,
          statefulHmac: { hashReads, badHashReads, hashName: statefulHmac.algorithm.hash.name },
          errCases,
          bitsLenMutSalt,
          bitsValOf,
          bitsWrap,
          hmacLen: hmacValOf.algorithm.length,
          rvMissing: trySync(() => crypto.getRandomValues()),
          rvDetached,
          rvQuota: trySync(() => crypto.getRandomValues(new Uint8Array(65537))),
        }));
      })();
    `);
  }, 30_000);

  it('event loop keepalive and exit-listener behavior (uncaught + caught reject = live Node; sync raw importKey pin)', async () => {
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
    // Missing-arg rejection in process.on('exit') settles in a microtask and exits 1 (or sets exitCode = 7 when caught).
    const uncaughtExitCode = `process.on('exit', () => { crypto.subtle.digest(); });`;
    const oracleUncaught = await nodeEval(uncaughtExitCode);
    const guestUncaught = await runCode(uncaughtExitCode);
    expect(oracleUncaught.code).toBe(1);
    expect(guestUncaught.exitCode).toBe(1);
    expect(guestUncaught.stderr).toContain(
      "Failed to execute 'digest' on 'SubtleCrypto': 2 arguments required, but only 0 present.",
    );

    await sameAsNodeEval(`
      process.on('exit', () => {
        crypto.subtle.digest().catch((e) => {
          console.log(e.code);
          process.exitCode = 7;
        });
      });
    `);
    await sameAsNodeEval(`
      process.on('exit', () => {
        crypto.subtle.digest('SHA-256', null).catch((e) => {
          console.log(e.code);
          process.exitCode = 9;
        });
      });
    `);

    // Declared compat pin: raw AES importKey resolves in a microtask during 'exit' in Node,
    // whereas in guest the host bridge is closed on 'exit' so the promise remains pending.
    const rawInExit = `
      process.on('exit', () => {
        crypto.subtle.importKey('raw', new Uint8Array(16), 'AES-GCM', false, ['encrypt']).then((k) => console.log(k.type));
      });
    `;
    const oracleRaw = await nodeEval(rawInExit);
    const guestRaw = await runCode(rawInExit);
    expect({ stdout: oracleRaw.stdout, code: oracleRaw.code }).toEqual({
      stdout: 'secret\n',
      code: 0,
    });
    expect({ stdout: guestRaw.stdout, exitCode: guestRaw.exitCode }).toEqual({
      stdout: '',
      exitCode: 0,
    });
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
    expect(await ooxmlParts(guest.file!)).toEqual(await ooxmlParts(oracle.file!));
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

  it('cross-sandbox and concurrent-call key handle isolation = own live Node oracles', async () => {
    // 1. Run 4 concurrent calls on the same warm worker pool; each imports a distinct secret and
    // verifies its signature matches its OWN live Node HMAC oracle and forged handles fail.
    const expectedSigs = [1, 2, 3, 4].map((n) =>
      createHmac('sha256', new Uint8Array(32).fill(n))
        .update(Uint8Array.of(1, 2, 3))
        .digest('hex'),
    );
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
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]!;
      expect(r.exitCode, r.stderr).toBe(0);
      const parsed = JSON.parse(r.stdout) as { n: number; sig: string; forgedErr: string };
      expect(parsed.n).toBe(i + 1);
      expect(parsed.forgedErr).toBe('ERR_INVALID_ARG_TYPE');
      expect(parsed.sig).toBe(expectedSigs[i]);
    }

    // 2. Real createSandbox() cross-sandbox isolation + forged kDeserialize rejection.
    const sbA = await createSandbox();
    const sbB = await createSandbox();
    try {
      await sbA.writeFile(
        'sign.cjs',
        `
        (async () => {
          const s = crypto.subtle;
          const k = await s.importKey('raw', new Uint8Array(32).fill(11), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
          const sig = Buffer.from(await s.sign('HMAC', k, new Uint8Array([9, 8, 7]))).toString('hex');
          // Attempt to forge kDeserialize on a plain object or reuse an existing CryptoKey.
          const proto = Object.getPrototypeOf(k);
          const syms = Reflect.ownKeys(proto).filter((x) => typeof x === 'symbol');
          const deserSym = syms.find((x) => String(x).includes('deserialize'));
          let forgedPlain = null;
          try { proto[deserSym].call({}, { id: 1, type: 'secret', extractable: true, algorithm: { name: 'HMAC' }, usages: ['sign'] }); }
          catch (e) { forgedPlain = e.message; }
          let forgedReuse = null;
          try { proto[deserSym].call(k, { id: 1, type: 'secret', extractable: true, algorithm: { name: 'HMAC' }, usages: ['sign'] }); }
          catch (e) { forgedReuse = e.message; }
          console.log(JSON.stringify({ sig, forgedPlain, forgedReuse }));
        })();
        `,
      );
      await sbB.writeFile(
        'sign.cjs',
        `
        (async () => {
          const s = crypto.subtle;
          const k = await s.importKey('raw', new Uint8Array(32).fill(22), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
          const sig = Buffer.from(await s.sign('HMAC', k, new Uint8Array([9, 8, 7]))).toString('hex');
          console.log(JSON.stringify({ sig }));
        })();
        `,
      );
      const [rA, rB] = await Promise.all([sbA.exec('sign.cjs'), sbB.exec('sign.cjs')]);
      expect(rA.exitCode, rA.stderr).toBe(0);
      expect(rB.exitCode, rB.stderr).toBe(0);
      const outA = JSON.parse(rA.stdout) as {
        sig: string;
        forgedPlain: string;
        forgedReuse: string;
      };
      const outB = JSON.parse(rB.stdout) as { sig: string };
      expect(outA.sig).toBe(
        createHmac('sha256', new Uint8Array(32).fill(11))
          .update(Uint8Array.of(9, 8, 7))
          .digest('hex'),
      );
      expect(outB.sig).toBe(
        createHmac('sha256', new Uint8Array(32).fill(22))
          .update(Uint8Array.of(9, 8, 7))
          .digest('hex'),
      );
      expect(outA.forgedPlain).toBe('Unable to deserialize CryptoKey.');
      expect(outA.forgedReuse).toBe('Unable to deserialize CryptoKey.');
    } finally {
      await Promise.all([sbA.destroy(), sbB.destroy()]);
    }
  }, 30_000);

  it('guest prototype tampering (Promise.prototype.then/constructor, DataView, Array[0], Symbol.hasInstance) does not break crypto.subtle', async () => {
    const r = await runCode(`
      (() => {
        const s = crypto.subtle;
        const origThen = Promise.prototype.then;
        const origCtor = Promise.prototype.constructor;
        const origSet = Uint8Array.prototype.set;
        const origSlice = Uint8Array.prototype.slice;
        const origMapGet = Map.prototype.get;
        const origWeakMapGet = WeakMap.prototype.get;
        const origPush = Array.prototype.push;
        const origDvU32 = DataView.prototype.getUint32;
        const origU8Ctor = Uint8Array.prototype.constructor;
        const origU8Species = Object.getOwnPropertyDescriptor(Uint8Array, Symbol.species);
        const origU16Species = Object.getOwnPropertyDescriptor(Uint16Array, Symbol.species);
        const restore = () => {
          Promise.prototype.then = origThen;
          Promise.prototype.constructor = origCtor;
          Uint8Array.prototype.set = origSet;
          Uint8Array.prototype.slice = origSlice;
          Uint8Array.prototype.constructor = origU8Ctor;
          if (origU8Species) Object.defineProperty(Uint8Array, Symbol.species, origU8Species);
          else delete Uint8Array[Symbol.species];
          if (origU16Species) Object.defineProperty(Uint16Array, Symbol.species, origU16Species);
          else delete Uint16Array[Symbol.species];
          Map.prototype.get = origMapGet;
          WeakMap.prototype.get = origWeakMapGet;
          Array.prototype.push = origPush;
          DataView.prototype.getUint32 = origDvU32;
          delete RangeError[Symbol.hasInstance];
          delete Array.prototype[0];
          delete Object.prototype.name;
        };
        let thenPoisonHits = 0;
        Promise.prototype.then = function () { thenPoisonHits++; throw new Error('poison then'); };
        Promise.prototype.constructor = function () { throw new Error('poison ctor'); };
        Object.prototype.name = 'POISON';
        Uint8Array.prototype.set = () => { throw new Error('poison set'); };
        Uint8Array.prototype.slice = () => { throw new Error('poison slice'); };
        Object.defineProperty(Uint8Array, Symbol.species, {
          get() { throw new Error('poison u8 species'); },
          configurable: true,
        });
        Object.defineProperty(Uint16Array, Symbol.species, {
          get() { throw new Error('poison u16 species'); },
          configurable: true,
        });
        Map.prototype.get = () => { throw new Error('poison map'); };
        WeakMap.prototype.get = () => { throw new Error('poison weakmap'); };
        Array.prototype.push = () => { throw new Error('poison push'); };
        DataView.prototype.getUint32 = () => { throw new Error('poison dv'); };
        Object.defineProperty(RangeError, Symbol.hasInstance, {
          value: () => { throw new Error('poison hasInstance'); },
          writable: true,
          configurable: true,
        });
        Object.defineProperty(Array.prototype, 0, {
          set() { throw new Error('poison array[0]'); },
          configurable: true,
        });

        const observe = (p, onFulfilled, onRejected) => {
          // Restore Promise.prototype.constructor only around caller's own origThen.call (SpeciesConstructor).
          const cur = Promise.prototype.constructor;
          Promise.prototype.constructor = origCtor;
          try {
            origThen.call(p, onFulfilled, onRejected);
          } finally {
            Promise.prototype.constructor = cur;
          }
        };

        const results = {};
        let pending = 5;
        const finish = () => {
          if (--pending > 0) return;
          const hits = thenPoisonHits;
          restore();
          console.log(JSON.stringify({ hits, ...results }));
        };
        // Phase A: Uint8Array[Symbol.species] / Uint16Array[Symbol.species] active (without masking via .constructor).
        // Includes UTF-16 response path (importKey error message with non-Latin1 format string echoed back).
        observe(s.digest('SHA-256', new Uint8Array([1])), (d) => {
          results.d = Buffer.from(d).toString('hex').slice(0, 16);
          finish();
        });
        observe(
          s.importKey('raw', new Uint8Array(16), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
          (k) => {
            // Phase B: also poison Uint8Array.prototype.constructor around sign + response decode.
            Uint8Array.prototype.constructor = function () { throw new Error('poison u8 ctor'); };
            observe(s.sign('HMAC', k, new Uint8Array([2])), (sig) => {
              results.sigLen = sig.byteLength;
              finish();
            });
          },
        );
        observe(s.importKey('fmt-π-✓', new Uint8Array(16), 'AES-GCM', false, ['encrypt']), null, (utf16Err) => {
          results.utf16Msg = utf16Err.message;
          finish();
        });
        // Trigger a SubtleCodecLimit while RangeError[Symbol.hasInstance] is poisoned.
        const hugeSeq = {
          [Symbol.iterator]() {
            let n = 0;
            return { next: () => (n++ < 70_000 ? { value: 'encrypt', done: false } : { done: true }) };
          },
        };
        observe(
          s.importKey('raw', new Uint8Array(16), 'AES-GCM', false, hugeSeq),
          null,
          (limE) => {
            results.limName = limE.name;
            results.limCode = limE.code;
            finish();
          },
        );
        observe(s.digest('NOPE', new Uint8Array([1])), null, (errE) => {
          results.errStack = String(errE.stack);
          finish();
        });
      })();
    `);
    expect(r.exitCode, r.stderr).toBe(0);
    const parsed = JSON.parse(r.stdout) as {
      hits: number;
      d: string;
      sigLen: number;
      limName: string;
      limCode: string;
      utf16Msg: string;
      errStack: string;
    };
    expect(parsed.hits).toBe(0);
    expect(parsed.d).toBe('4bf5122f344554c5');
    expect(parsed.sigLen).toBe(32);
    expect(parsed.utf16Msg).toContain('fmt-π-✓');
    expect(parsed.limName).toBe('RangeError');
    expect(parsed.limCode).toBe('ERR_ISOLATE_HOST_SUBTLE_LIMIT');
    expect(parsed.errStack).not.toMatch(HOST_PATH);
  }, 30_000);

  it('guest FIFO queue runs 100 concurrent digests and 40 x 1 MiB digests without throwing = live Node', async () => {
    const code = `
      (async () => {
        const s = crypto.subtle;
        const small = await Promise.all(
          Array.from({ length: 100 }, (_, i) =>
            s.digest('SHA-256', new Uint8Array([i])).then((b) => Buffer.from(b).toString('hex').slice(0, 8)),
          ),
        );
        const bigChunk = new Uint8Array(1024 * 1024);
        const large = await Promise.all(
          Array.from({ length: 40 }, () => s.digest('SHA-256', bigChunk).then((b) => b.byteLength)),
        );
        console.log(JSON.stringify({
          smallCount: small.length,
          first: small[0],
          last: small[99],
          largeOk: large.every((n) => n === 32),
          largeCount: large.length,
        }));
      })();
    `;
    const oracle = await nodeEval(code);
    expect(oracle.code).toBe(0);
    const guest = await runCode(code, { memoryLimitMb: 256, timeoutMs: 30_000 });
    expect({ stdout: guest.stdout, stderr: guest.stderr, exitCode: guest.exitCode }).toEqual({
      stdout: oracle.stdout,
      stderr: '',
      exitCode: 0,
    });
  }, 60_000);

  it('exact resource boundaries: 32 MiB payload/output, deriveBits coercion, HMAC length, retained key bytes, depth 31/32/33, node count', async () => {
    const r = await runCode(
      `
      (async () => {
        const s = crypto.subtle;
        const cap = async (fn) => {
          try { const v = await fn(); return { ok: true, len: v?.byteLength ?? null }; }
          catch (e) { return { ok: false, name: e?.name, code: e?.code, stack: String(e?.stack) }; }
        };
        const MAX = 32 * 1024 * 1024;
        const pw = await s.importKey('raw', new Uint8Array(16), 'PBKDF2', false, ['deriveBits']);
        const hkdf = await s.importKey('raw', new Uint8Array(32), 'HKDF', false, ['deriveBits', 'deriveKey']);

        // 1. Exact 32 MiB deriveBits ok; 32 MiB + 8 bits rejected before OpenSSL
        const deriveExact = await cap(() =>
          s.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(8), iterations: 1, hash: 'SHA-256' }, pw, MAX * 8),
        );
        const deriveOver = await cap(() =>
          s.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(8), iterations: 1, hash: 'SHA-256' }, pw, MAX * 8 + 8),
        );

        // 2. deriveBits string/array coercion & negative ToUint32 rejected before OpenSSL
        const deriveStrOver = await cap(() =>
          s.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(8), iterations: 1, hash: 'SHA-256' }, pw, '536870912'),
        );
        const deriveArrOver = await cap(() =>
          s.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(8), iterations: 1, hash: 'SHA-256' }, pw, [536870912]),
        );
        const deriveNeg = await cap(() =>
          s.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(8), iterations: 1, hash: 'SHA-256' }, pw, -8),
        );

        // 3. Exact 32 MiB digest ok; 32 MiB + 1 byte rejected
        const digExact = await cap(() => s.digest('SHA-256', new Uint8Array(MAX)));
        const digOver = await cap(() => s.digest('SHA-256', new Uint8Array(MAX + 1)));

        // 4. Huge HMAC generateKey / deriveKey (number & string) rejected before OpenSSL
        const genHugeNum = await cap(() => s.generateKey({ name: 'HMAC', hash: 'SHA-256', length: 536870912 }, false, ['sign']));
        const genHugeStr = await cap(() => s.generateKey({ name: 'HMAC', hash: 'SHA-256', length: '536870912' }, false, ['sign']));
        const drvHuge = await cap(() =>
          s.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(8), info: new Uint8Array(8) },
            hkdf,
            { name: 'HMAC', hash: 'SHA-256', length: '536870912' },
            false,
            ['sign'],
          ),
        );

        // 4b. Huge KMAC generateKey/deriveKey, huge cSHAKE/KMAC outputLength, Argon2 memory/parallelism caps, huge BigInt
        const kmacKey = await s.importKey('raw-secret', new Uint8Array(16).fill(1), 'KMAC128', false, ['sign', 'verify']);
        const argonKey = await s.importKey('raw-secret', new Uint8Array(16).fill(2), 'Argon2id', false, ['deriveBits', 'deriveKey']);
        const kmacGenHuge = await cap(() => s.generateKey({ name: 'KMAC128', length: '536870912' }, false, ['sign']));
        const kmacDrvHuge = await cap(() =>
          s.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(8), info: new Uint8Array(8) },
            hkdf,
            { name: 'KMAC256', length: '536870912' },
            false,
            ['sign'],
          ),
        );
        const cshakeOutHuge = await cap(() => s.digest({ name: 'cSHAKE128', outputLength: MAX * 8 + 8 }, new Uint8Array(4)));
        const kmacSignHuge = await cap(() => s.sign({ name: 'KMAC128', outputLength: MAX * 8 + 8 }, kmacKey, new Uint8Array(4)));
        const kmacVerifyHuge = await cap(() => s.verify({ name: 'KMAC128', outputLength: MAX * 8 + 8 }, kmacKey, new Uint8Array(16), new Uint8Array(4)));
        const argonMemOver = await cap(() =>
          s.deriveBits({ name: 'Argon2id', nonce: new Uint8Array(16), parallelism: 1, memory: 32769, passes: 1 }, argonKey, 256),
        );
        const argonParOver = await cap(() =>
          s.deriveBits({ name: 'Argon2id', nonce: new Uint8Array(16), parallelism: 5, memory: 64, passes: 1 }, argonKey, 256),
        );
        const argonDeriveKeyMemOver = await cap(() =>
          s.deriveKey(
            { name: 'Argon2id', nonce: new Uint8Array(16), parallelism: 1, memory: 32769, passes: 1 },
            argonKey,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt'],
          ),
        );
        const hugeBigInt = await cap(() =>
          s.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(8), iterations: 1, hash: 'SHA-256' }, pw, 10n ** 1_000_000n),
        );

        // 5. Cumulative retained key bytes cap (> 32 MiB across repeated raw HMAC key imports)
        const bigKey1 = await s.importKey('raw', new Uint8Array(17 * 1024 * 1024), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        const bigKey2 = await cap(() =>
          s.importKey('raw', new Uint8Array(17 * 1024 * 1024), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
        );

        // 6. Cyclic HMAC hash algorithm does not recurse infinitely (operation-scoped digest reads only name -> NotSupportedError, as Node)
        const cycHmac = { name: 'HMAC' };
        cycHmac.hash = cycHmac;
        const cycAlg = await cap(() => s.importKey('raw', new Uint8Array(16), cycHmac, false, ['sign']));

        // 7. Node count / sequence cap (> 65 536 entries) rejected cleanly
        const overNodes = await cap(() => s.importKey('raw', new Uint8Array(16), 'AES-GCM', false, new Array(70_000).fill('encrypt')));

        console.log(JSON.stringify({
          deriveExact,
          deriveOver,
          deriveStrOver,
          deriveArrOver,
          deriveNeg,
          digExact,
          digOver,
          genHugeNum,
          genHugeStr,
          drvHuge,
          kmacGenHuge,
          kmacDrvHuge,
          cshakeOutHuge,
          kmacSignHuge,
          kmacVerifyHuge,
          argonMemOver,
          argonParOver,
          argonDeriveKeyMemOver,
          hugeBigInt: { name: hugeBigInt.name, code: hugeBigInt.code },
          bigKey1Type: bigKey1.type,
          bigKey2,
          cycAlg: { name: cycAlg.name, code: cycAlg.code },
          overNodes: { name: overNodes.name, code: overNodes.code },
        }));
      })();
      `,
      { memoryLimitMb: 384, timeoutMs: 60_000 },
    );
    expect(r.exitCode, r.stderr).toBe(0);
    interface CapResult {
      ok: boolean;
      len?: number | null;
      name?: string;
      code?: string;
      stack?: string;
    }
    const out = JSON.parse(r.stdout) as {
      deriveExact: CapResult;
      deriveOver: CapResult;
      deriveStrOver: CapResult;
      deriveArrOver: CapResult;
      deriveNeg: CapResult;
      digExact: CapResult;
      digOver: CapResult;
      genHugeNum: CapResult;
      genHugeStr: CapResult;
      drvHuge: CapResult;
      kmacGenHuge: CapResult;
      kmacDrvHuge: CapResult;
      cshakeOutHuge: CapResult;
      kmacSignHuge: CapResult;
      kmacVerifyHuge: CapResult;
      argonMemOver: CapResult;
      argonParOver: CapResult;
      argonDeriveKeyMemOver: CapResult;
      hugeBigInt: { name?: string; code?: string };
      bigKey1Type: string;
      bigKey2: CapResult;
      cycAlg: { name?: string; code?: number | string };
      overNodes: { name?: string; code?: string };
    };
    expect(out.deriveExact).toEqual({ ok: true, len: 32 * 1024 * 1024 });
    expect(out.digExact).toEqual({ ok: true, len: 32 });
    for (const [k, res] of [
      ['deriveOver', out.deriveOver],
      ['deriveStrOver', out.deriveStrOver],
      ['deriveArrOver', out.deriveArrOver],
      ['deriveNeg', out.deriveNeg],
      ['digOver', out.digOver],
      ['genHugeNum', out.genHugeNum],
      ['genHugeStr', out.genHugeStr],
      ['drvHuge', out.drvHuge],
      ['kmacGenHuge', out.kmacGenHuge],
      ['kmacDrvHuge', out.kmacDrvHuge],
      ['cshakeOutHuge', out.cshakeOutHuge],
      ['kmacSignHuge', out.kmacSignHuge],
      ['kmacVerifyHuge', out.kmacVerifyHuge],
      ['argonMemOver', out.argonMemOver],
      ['argonParOver', out.argonParOver],
      ['argonDeriveKeyMemOver', out.argonDeriveKeyMemOver],
      ['bigKey2', out.bigKey2],
    ] as const) {
      expect(res.ok, k).toBe(false);
      expect(res.name, k).toBe('RangeError');
      expect(res.code, k).toBe('ERR_ISOLATE_HOST_SUBTLE_LIMIT');
      expect(res.stack, k).not.toMatch(HOST_PATH);
    }
    expect(out.hugeBigInt).toEqual({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
    expect(out.bigKey1Type).toBe('secret');
    expect(out.cycAlg).toEqual({ name: 'NotSupportedError', code: 9 });
    expect(out.overNodes).toEqual({ name: 'RangeError', code: 'ERR_ISOLATE_HOST_SUBTLE_LIMIT' });
  }, 60_000);

  it('queued X25519 deriveBits retains nested public CryptoKey across 300 queued digests + GC pressure', async () => {
    const r = await runCode(
      `
      (async () => {
        const s = crypto.subtle;
        const a = await s.generateKey('X25519', false, ['deriveBits']);
        let other = await s.generateKey('X25519', false, ['deriveBits']);
        const expected = Buffer.from(
          await s.deriveBits({ name: 'X25519', public: other.publicKey }, a.privateKey, 256),
        ).toString('hex');
        // Queue 300 digests ahead of the X25519 deriveBits, then drop every JS ref to \`other\` under GC pressure.
        const digests = Array.from({ length: 300 }, (_, i) => s.digest('SHA-256', new Uint8Array([i & 255])));
        const alg = { name: 'X25519', public: other.publicKey };
        const queued = s.deriveBits(alg, a.privateKey, 256);
        alg.public = null;
        other = null;
        for (let round = 0; round < 12; round++) {
          const trash = [];
          for (let j = 0; j < 20; j++) trash.push(new Uint8Array(256 * 1024));
          await new Promise((res) => setTimeout(res, 0));
        }
        await Promise.all(digests);
        const actual = Buffer.from(await queued).toString('hex');
        console.log(JSON.stringify({ eq: actual === expected, len: actual.length }));
      })();
      `,
      { memoryLimitMb: 64, timeoutMs: 60_000 },
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ eq: true, len: 64 });
  }, 60_000);

  it('FinalizationRegistry reclaims discarded host CryptoKey handles past 4096 while keeping retained clones valid', async () => {
    const r = await runCode(
      `
      (async () => {
        const s = crypto.subtle;
        const raw = new Uint8Array(16).fill(9);
        const orig = await s.importKey('raw', new Uint8Array(32).fill(77), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        const retainedClone = structuredClone(orig);
        const beforeSig = Buffer.from(await s.sign('HMAC', retainedClone, new Uint8Array([1, 2, 3]))).toString('hex');
        // Drop orig and churn > 4096 discarded keys with periodic allocation pressure so V8 GC runs FinalizationRegistry.
        let count = 0;
        for (let batch = 0; batch < 100; batch++) {
          for (let i = 0; i < 50; i++) {
            await s.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
            count++;
          }
          // Allocate and discard buffers to prompt young/old GC + FinalizationRegistry cleanup turn.
          const trash = [];
          for (let j = 0; j < 20; j++) trash.push(new Uint8Array(256 * 1024));
          await new Promise((r) => setTimeout(r, 0));
        }
        const afterSig = Buffer.from(await s.sign('HMAC', retainedClone, new Uint8Array([1, 2, 3]))).toString('hex');
        console.log(JSON.stringify({ count, sigEq: beforeSig === afterSig }));
      })();
      `,
      { memoryLimitMb: 64, timeoutMs: 60_000 },
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ count: 5000, sigEq: true });
  }, 60_000);

  it('process.exit(), sandbox.destroy(), and memory termination mid-op clean up cleanly without harming subsequent calls', async () => {
    // 0. process.exit(0) mid-op exits cleanly without leaking host errors
    const exited = await runCode(`
      crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']).then(() => console.log('LATE'));
      process.exit(0);
    `);
    expect(exited).toEqual({ stdout: '', stderr: '', exitCode: 0 });

    // 1. sandbox.destroy() deterministically while a slow PBKDF2 + queued ops are in flight
    const { value: destroyOut } = await consumer(
      `${FRAMES}
       const sb = await createSandbox();
       await sb.writeFile('slow.cjs', \`
         (async () => {
           const pw = await crypto.subtle.importKey('raw', new Uint8Array(16), 'PBKDF2', false, ['deriveBits']);
           // Dispatched (PBKDF2 on libuv, digest queued behind it) before 'STARTED'.
           const p1 = crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(16), iterations: 50_000_000, hash: 'SHA-512' }, pw, 256);
           const p2 = crypto.subtle.digest('SHA-256', new Uint8Array([1]));
           console.log('STARTED');
           await Promise.all([p1, p2]);
         })();
       \`);
       let execSettled = false;
       const execP = settle(sb.exec('slow.cjs', { timeoutMs: 30_000 })).finally(() => { execSettled = true; });
       // Also ends if the run settles first (its deadline before 'STARTED'): a loud red, never a hang.
       await until(() => (execSettled || frames().some((f) => f.startsWith('output:')) ? true : undefined));
       await sb.destroy();
       const execRes = await execP;
       const after = await settle(runCode("crypto.subtle.digest('SHA-256', new Uint8Array([1])).then((b) => console.log(Buffer.from(b).toString('hex').slice(0, 16)))"));
       out({ execRes, after });`,
      { timeoutMs: 60_000 },
    );
    const dOut = destroyOut as {
      execRes: { rejected?: string; code?: string };
      after: { stdout: string; stderr: string; exitCode: number };
    };
    expect(dOut.execRes.code).toBe('ERR_ISOLATE_HOST_SANDBOX_DESTROYED');
    expect(dOut.after).toEqual({ stdout: '4bf5122f344554c5\n', stderr: '', exitCode: 0 });

    // 2. memory termination mid-op (V8 fatal heap exhaustion while slow PBKDF2 is in flight)
    const oom = await runCode(
      `
      (async () => {
        const pw = await crypto.subtle.importKey('raw', new Uint8Array(16), 'PBKDF2', false, ['deriveBits']);
        void crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(16), iterations: 20_000_000, hash: 'SHA-512' }, pw, 256);
        new Array(2 ** 28).fill(0);
      })();
      `,
      { memoryLimitMb: 64, timeoutMs: 30_000 },
    );
    expect(oom.termination).toBe('memory');

    // Subsequent call works cleanly
    const ok = await runCode(
      `crypto.subtle.digest('SHA-256', new Uint8Array([1])).then((b) => console.log(Buffer.from(b).toString('hex').slice(0, 16)));`,
    );
    expect(ok).toEqual({ stdout: '4bf5122f344554c5\n', stderr: '', exitCode: 0 });
  }, 60_000);

  it('shared-worker neighbour isolation: slow PBKDF2 retires synchronously before gone & never starves neighbour digest or oversized-node sibling', async () => {
    const { value } = await consumer(
      `${FRAMES}
       // Every end here is an event: the keeper and the slow run end by abort, never by a deadline
       // or a guest timer racing their start (#1032). Each wait also ends if its run settles first.
       const keeperSb = await createSandbox();
       await keeperSb.writeFile('keep.cjs', "setInterval(() => console.log('TICK'), 50); console.log('KEEP');");
       const slowSb = await createSandbox();
       await slowSb.writeFile('slow.cjs', \`
         (async () => {
           const pw = await crypto.subtle.importKey('raw', new Uint8Array(16), 'PBKDF2', false, ['deriveBits']);
           const job = crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(16), iterations: 40_000_000, hash: 'SHA-512' }, pw, 256);
           console.log('SLOW_GO');
           await job;
         })();
       \`);
       const keeperAc = new AbortController();
       const slowAc = new AbortController();
       let keeperSettled = false;
       let slowSettled = false;
       // Keeper (call 1): holds the worker open after the slow call's retire, so its gone:2 is read.
       const keeperP = settle(keeperSb.exec('keep.cjs', { signal: keeperAc.signal })).finally(() => { keeperSettled = true; });
       await until(() => (keeperSettled || frames().includes('output:1') ? true : undefined));
       const slowP = settle(slowSb.exec('slow.cjs', { signal: slowAc.signal })).finally(() => { slowSettled = true; });
       await until(() => (slowSettled || frames().includes('output:2') ? true : undefined));
       const abuserP = settle(runCode(\`
         (async () => {
           try { await crypto.subtle.importKey('raw', new Uint8Array(16), 'AES-GCM', false, new Array(70_000).fill('encrypt')); }
           catch (e) { console.log(e.code); }
         })();
       \`, { timeoutMs: 5000 }));
       const neighP = settle(runCode(\`
         crypto.subtle.digest('SHA-256', new Uint8Array([1])).then((b) => console.log(Buffer.from(b).toString('hex').slice(0, 16)));
       \`, { timeoutMs: 5000 }));
       const pids = children();
       const [abuserRes, neighRes] = await Promise.all([abuserP, neighP]);
       const slowInFlight = !slowSettled;
       slowAc.abort();
       const slowRes = await slowP;
       // The slow call has left (its gone, or its worker's end): retire:0 must precede gone:2.
       await slowSb.destroy();
       const f = frames();
       const retireIdx = f.indexOf('retire:0');
       const goneSlowIdx = f.indexOf('gone:2');
       // The retire left the running keeper alone: on this worker, it still prints after gone:2.
       // Two frames: one flush may carry a tick written before the retire (5 ms batching).
       const ticks = () => frames().filter((x) => x === 'output:1').length;
       const ticksTarget = ticks() + 2;
       await until(() => (keeperSettled || poolReruns() > 0 || ticks() >= ticksTarget ? true : undefined));
       const keeperTicked = ticks() >= ticksTarget;
       const keeperInFlight = !keeperSettled;
       // Next probe lands on a fresh worker immediately (no 1 s wedged-worker window).
       const probeP = settle(runCode("console.log('fresh')"));
       const newWorker = children().some((p) => !pids.includes(p));
       const probeRes = await probeP;
       keeperAc.abort();
       const keeperRes = await keeperP;
       await keeperSb.destroy();
       out({ sharedWorkers: pids.length, reruns: poolReruns(), slowInFlight, slowRes, abuserRes, neighRes, keeperTicked, keeperInFlight, keeperRes, retireIdx, goneSlowIdx, newWorker, probeRes, frames: f });`,
      { timeoutMs: 60_000 },
    );
    const out = value as {
      sharedWorkers: number;
      reruns: number;
      slowInFlight: boolean;
      slowRes: unknown;
      abuserRes: { stdout: string; exitCode: number };
      neighRes: { stdout: string; exitCode: number };
      keeperTicked: boolean;
      keeperInFlight: boolean;
      keeperRes: unknown;
      retireIdx: number;
      goneSlowIdx: number;
      newWorker: boolean;
      probeRes: { stdout: string; exitCode: number };
    };
    const aborted = { rejected: 'The operation was aborted', code: 'ABORT_ERR' };
    expect(out.sharedWorkers, JSON.stringify(out)).toBe(1);
    expect(out.reruns).toBe(0);
    // The neighbours ran while the slow PBKDF2 held its libuv thread.
    expect(out.slowInFlight).toBe(true);
    expect(out.slowRes).toEqual(aborted);
    expect(out.abuserRes).toEqual({
      stdout: 'ERR_ISOLATE_HOST_SUBTLE_LIMIT\n',
      stderr: '',
      exitCode: 0,
    });
    expect(out.neighRes).toEqual({ stdout: '4bf5122f344554c5\n', stderr: '', exitCode: 0 });
    // The retire left the running keeper alone: it kept printing there until its own abort.
    expect(out.keeperTicked).toBe(true);
    expect(out.keeperInFlight).toBe(true);
    expect(out.keeperRes).toEqual(aborted);
    expect(out.retireIdx).toBeGreaterThanOrEqual(0);
    expect(out.goneSlowIdx).toBeGreaterThan(out.retireIdx);
    expect(out.newWorker).toBe(true);
    expect(out.probeRes).toEqual({ stdout: 'fresh\n', stderr: '', exitCode: 0 });
  }, 60_000);

  it('a runCode call that exits with its PBKDF2 still on libuv retires the shared worker before its gone', async () => {
    const { value } = await consumer(
      `${FRAMES}
       // No short deadline, no wait on output: the run ends by its own process.exit with its job still on libuv.
       const keeperSb = await createSandbox();
       await keeperSb.writeFile('keep.cjs', "setInterval(() => console.log('TICK'), 50); console.log('KEEP');");
       const keeperAc = new AbortController();
       let keeperSettled = false;
       // Keeper (call 1): holds the worker open after the retire, so the exiting call's gone:2 is read.
       const keeperP = settle(keeperSb.exec('keep.cjs', { signal: keeperAc.signal })).finally(() => { keeperSettled = true; });
       await until(() => (keeperSettled || frames().includes('output:1') ? true : undefined));
       const exitP = settle(runCode(\`
         (async () => {
           const pw = await crypto.subtle.importKey('raw', new Uint8Array(16), 'PBKDF2', false, ['deriveBits']);
           void crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(16), iterations: 40_000_000, hash: 'SHA-512' }, pw, 256);
           process.exit(0);
         })();
       \`));
       const pids = children();
       const exitRes = await exitP;
       // gone:2 must come while the keeper holds the worker; the keeper's own end bounds the wait.
       await until(() => (keeperSettled || frames().includes('gone:2') ? true : undefined));
       const f = frames();
       const probeP = settle(runCode("console.log('fresh')"));
       const newWorker = children().some((p) => !pids.includes(p));
       const probeRes = await probeP;
       const keeperInFlight = !keeperSettled;
       keeperAc.abort();
       await keeperP;
       await keeperSb.destroy();
       out({ sharedWorkers: pids.length, reruns: poolReruns(), exitRes, retireIdx: f.indexOf('retire:0'), goneIdx: f.indexOf('gone:2'), keeperInFlight, newWorker, probeRes, frames: f });`,
      { timeoutMs: 60_000 },
    );
    const out = value as {
      sharedWorkers: number;
      reruns: number;
      exitRes: unknown;
      retireIdx: number;
      goneIdx: number;
      keeperInFlight: boolean;
      newWorker: boolean;
      probeRes: unknown;
    };
    expect(out.sharedWorkers, JSON.stringify(out)).toBe(1);
    expect(out.reruns).toBe(0);
    expect(out.exitRes).toEqual({ stdout: '', stderr: '', exitCode: 0 });
    expect(out.keeperInFlight).toBe(true);
    expect(out.retireIdx).toBeGreaterThanOrEqual(0);
    expect(out.goneIdx).toBeGreaterThan(out.retireIdx);
    expect(out.newWorker).toBe(true);
    expect(out.probeRes).toEqual({ stdout: 'fresh\n', stderr: '', exitCode: 0 });
  }, 60_000);

  it('3 concurrent slow PBKDF2s + neighbour digest on one shared worker never starve (1 active op/call <= 4-thread pool)', async () => {
    const { value } = await consumer(
      `${FRAMES}
       const slowCode = \`
         (async () => {
           const pw = await crypto.subtle.importKey('raw', new Uint8Array(16), 'PBKDF2', false, ['deriveBits']);
           // Dispatched (host job on libuv, synchronously) before 'GO': 3 GOs = 3 jobs queued.
           const job = crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new Uint8Array(16), iterations: 40_000_000, hash: 'SHA-512' }, pw, 256);
           console.log('GO');
           await job;
         })();
       \`;
       // Slow runs end on an event (abort once the neighbour settled), never on a deadline that
       // runs from the call, worker start included: under load it ended them before 'GO' (#1032).
       const sbs = [];
       for (let i = 0; i < 3; i++) { const sb = await createSandbox(); await sb.writeFile('slow.cjs', slowCode); sbs.push(sb); }
       const ac = new AbortController();
       let settled = 0;
       const slows = sbs.map((sb) => settle(sb.exec('slow.cjs', { signal: ac.signal })).finally(() => settled++));
       await until(() => (settled > 0 || frames().filter((f) => f.startsWith('output:')).length >= 3 ? true : undefined));
       const neighP = settle(runCode(\`
         crypto.subtle.digest('SHA-256', new Uint8Array([1])).then((b) => console.log(Buffer.from(b).toString('hex').slice(0, 16)));
       \`, { timeoutMs: 5000 }));
       const pids = children();
       const neighRes = await neighP;
       const inFlight = 3 - settled;
       ac.abort();
       const slowRes = await Promise.all(slows);
       for (const sb of sbs) await sb.destroy();
       out({ sharedWorkers: pids.length, neighRes, inFlight, slowRes });`,
      { timeoutMs: 60_000 },
    );
    const out = value as {
      sharedWorkers: number;
      neighRes: { stdout: string; stderr: string; exitCode: number };
      inFlight: number;
      slowRes: unknown[];
    };
    // The neighbour's digest settled while all 3 PBKDF2s held their libuv threads.
    expect(out.inFlight, JSON.stringify(out)).toBe(3);
    expect(out.sharedWorkers).toBe(1);
    expect(out.neighRes).toEqual({ stdout: '4bf5122f344554c5\n', stderr: '', exitCode: 0 });
    const aborted = { rejected: 'The operation was aborted', code: 'ABORT_ERR' };
    expect(out.slowRes).toEqual([aborted, aborted, aborted]);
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
