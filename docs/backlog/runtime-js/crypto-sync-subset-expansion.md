---
area: runtime-js
status: draft
title: node:crypto's rest (ECDH and DH, publicEncrypt, OpenSSL's hash names, the isolate host)
created: 2026-06-11
why: hashes, HMAC, random, keys, signatures, password hashing, ciphers and key generation are there (ADR-0630); key agreement and RSA encryption are not
user_story: As a dev running a backend in rifty, I want `crypto.createECDH`/`publicEncrypt`; the rest of `node:crypto` is absent or loud.
sources: [docs/research/open-webcontainers-alternative-2026-06.md, ADR-0010, ADR-0630]
code: [packages/runtime-js/src/builtins/crypto.ts, packages/runtime-js/src/builtins/crypto-keys.ts, packages/runtime-js/src/node-crypto/host.ts]
---

## Context

Delivered: sha1/sha256/md5 (JS), sha512/sha384 (a wasm block function, PR #1005), HMAC, random
(`crypto*.ts`); keys, signatures, password hashing,
ciphers, key generation and `timingSafeEqual` as Node's own C++ and JS over OpenSSL, in
`node-crypto.wasm` (ADR-0630, browser hosts). Rows: `docs/public/compat/crypto.md`.

What remains:

- Absent (`typeof` `undefined`, a call `TypeError: … is not a function`, not loud: ADR-0623). Their C++
  is in `node-crypto.wasm` already; each needs Node's `lib/internal/crypto` file in the generated set
  (`tools/publishing/generate-node-crypto.mjs`), a wrapper in `crypto-ciphers.ts` and its rows. In order:
  1. `createECDH`, `ECDH`, `getCurves`, `createDiffieHellman(Group)`, `getDiffieHellman`,
     `DiffieHellman`, `diffieHellman`, `publicEncrypt`/`privateDecrypt`/`privateEncrypt`/`publicDecrypt`;
  2. the isolate host: it has no file or network for the asset.
  No C++ for: `X509Certificate`, `Certificate`, argon2, `encapsulate`/`decapsulate`, primes,
  `secureHeapUsed`, `setEngine`.
- Loud `NotImplementedError`: sha224, sha512-224/256, sha3-*, shake*, ripemd160, blake2*, sm3,
  md5-sha1 as `createHash`/`createHmac`; the OpenSSL aliases of every algorithm (`SHA-512`, `sha2-256`,
  `RSA-SHA256`, OIDs, …; Node resolves them); a `CryptoKey` as a key; `crypto.hash`'s third argument
  other than a Buffer encoding or `'buffer'` (an options object, `''`, `'Buffer'`, unknown,
  non-string).
- Divergent: `createHash` ignores `options` (`outputLength` ≠ digest size: Node throws); `createHmac`
  ignores `options.encoding` (utf8); `Hash#update`/`Hmac#update` of a view ≥ 2^31 B hashes it, Node
  throws `ERR_OUT_OF_RANGE` `data is too long` (`crypto.hash` takes it; `node -e` v24.16.0,
  `new Uint8Array(2 ** 31)`, PR #1005 review 2026-12-22); `getHashes()` lists the five only; a
  `SharedArrayBuffer` HMAC key throws `ERR_INVALID_ARG_TYPE`; a name Node rejects throws
  `NotImplementedError`, not Node's `Digest method not supported`; a `KeyObject` through structured
  clone arrives as `{}`.

## Options or Next

Item 1 of the list, then 2. A program that only hashes must not read the asset.

## Reversibility

REVERSIBLE — additive builtins.
