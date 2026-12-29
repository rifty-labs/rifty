---
area: runtime-js
status: draft
title: node:crypto's rest (the isolate host; X509Certificate, primes, argon2)
created: 2026-06-11
why: node:crypto is Node's own on the browser hosts (ADR-0630); the isolate host has hashes, HMAC and random only, and some names have no C++ compiled in
user_story: As a dev running a backend in the isolate host, I want `crypto.sign`/`scrypt`/`createCipheriv`; there they are absent.
sources: [docs/research/open-webcontainers-alternative-2026-06.md, ADR-0010, ADR-0630]
code: [packages/runtime-js/src/builtins/crypto.ts, packages/runtime-js/src/builtins/crypto-keys.ts, packages/runtime-js/src/node-crypto/host.ts]
---

## Context

Delivered, `docs/public/compat/crypto.md`: sha1/sha256/md5 (JS), sha512/sha384 (a wasm block function,
PR #1005), their HMAC, random on every host; everything else as Node's own C++ and JS over OpenSSL in
`node-crypto.wasm` (ADR-0630), browser hosts and the Node-hosted runtime.

What remains:

1. The isolate host: it has no file or network for the asset. Absent there (`typeof` `undefined`, a call
   `TypeError: … is not a function`, not loud: ADR-0623): keys, signatures, ciphers, password hashing,
   key generation, ECDH/DH, `publicEncrypt` and its family. Loud `NotImplementedError` there: every hash
   name but the five, `outputLength`, `crypto.hash`'s options object.
2. On no host, no C++ compiled in: `X509Certificate` (refuses by name); absent: `Certificate`, argon2,
   `encapsulate`/`decapsulate`, primes, `secureHeapUsed`, `setEngine`.
3. A `CryptoKey` as a key (loud); a `KeyObject` through structured clone arrives as `{}`.

## Options or Next

1, in its own PR.

## Reversibility

REVERSIBLE — additive builtins.
