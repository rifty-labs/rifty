# ADR 0630: `node:crypto` keys and signatures are Node's own over OpenSSL, one file read on first use

Status: Accepted
Date: 2026-12-23

> TL;DR: Node v24.16.0's `src/crypto/*.cc`, `deps/ncrypto`, `deps/openssl` and `lib/internal/crypto`
> run unedited in the guest: the C++ as wasm over a small stand-in for V8's API, the JS beside it in
> the same file. `node-crypto.wasm` (1.81 MB, 0.7 MB gzipped) is read synchronously by the first call
> that needs it; a program that only hashes by the five plain names reads nothing. Browser hosts and the Node-hosted
> runtime; the isolate guest stays without (its own PR).

## Context

An ordinary backend signs tokens, hashes passwords, encrypts cookies. These calls are synchronous in
Node; Web Crypto is not, so the algorithms must be in the realm. What a program sees beside the
bytes: PEM/DER/JWK/encrypted keys, `KeyObject`, OpenSSL's error texts and codes (libraries match on
`ERR_OSSL_*`).

Candidates, measured 2026-12-23, Node 24.16.0 process, linux-x64, a shared machine (approximate, ms):

| | OpenSSL 3.5.6, wasm | noble (curves, hashes, ciphers, RSA by bigint) | native Node |
|---|---|---|---|
| scrypt N=16384 r=8 | 27–34 | 25–27 | 19 |
| pbkdf2 600k, sha256 / sha512 | 204–225 / 213 | 274–277 / 970 | 51 / 141 |
| RSA-2048 sign | 2.6 (first 9.5) | 8.7 | 0.2 |
| P-256 sign | 0.7 | 0.3 | — |
| RSA-2048 generate | 114–297 | none | 30 |
| AES-256-GCM / CBC, 1 MiB | 5.8 / 3.1 | 6.5 / 6.7 | — |
| Size, gzip | 0.7 MB, on use | 42 KB + every format and error by hand | — |
| Licence | Apache-2.0 | MIT | — |

Speed does not decide: no login takes a second on either. Equality does. noble has no PEM, DER,
encrypted PKCS#8, `KeyObject` or OpenSSL error; each would be ours to write and prove. Rejected with it: a hand binding
over `libcrypto` (Node's argument checks, job order and error decoration are in its own C++ and JS:
thousands of lines to re-derive), and Web Crypto for the callback forms (other errors, no PEM).

## Decision

1. **Engine.** `tools/publishing/node-crypto/node-host.{h,cc}` declares what `src/crypto` uses of
   `v8.h`, `env.h`, `BaseObject`, `ThreadPoolWork`, `StringBytes`; a V8 handle is an index into a table
   `node-crypto/host.ts` holds. Node's files are compiled as they are. OpenSSL is all of Node's
   `libcrypto` but threads. Compiled in already: ciphers, scrypt, pbkdf2, hkdf, key generation,
   DH/ECDH, so the PRs that expose them change no binary code. Not compiled: TLS, X.509 objects,
   argon2, KEM, Web Crypto's AES/ChaCha jobs.
2. **JS.** `lib/internal/crypto/{cipher,diffiehellman,hash,hashnames,hkdf,keygen,keys,pbkdf2,scrypt,sig,util}.js` through ADR-0580's conveyor, over
   rifty's `Buffer`, `Transform`, `inspect` and primordials: one identity with the program's.
3. **One file.** That JS and the host layer are a custom section (`rifty:lib`, 134 KB) of the wasm,
   evaluated with `Function`, as the guest's own modules are. The base bundle carries the loader and
   the wrappers only: its gzip ceiling had 0.4 KB left, and every host start would pay for the rest.
4. **Read on the first call**, by a synchronous request (a browser worker allows one with an
   `ArrayBuffer` response) or `readFileSync` in a Node-hosted runtime. `typeof`, destructuring, a
   named import and `instanceof` read nothing (pnpm links five of these names and calls none).
   sha1, sha256, md5, sha384, sha512 and their HMAC by plain name, random bytes, `timingSafeEqual`, the
   shape of `Hash` and `Hmac` and the lists of names stay in the base; every other hash is Node's `Hash`. A failure throws
   `rifty: node:crypto could not load <url>: <reason>` from that call and is not kept.
5. **Where from.** `./node-crypto.wasm` beside the module that reads it: in `src`, in runtime-js's
   `dist`, in Workbench's `dist/assets`; Vite's and webpack's builds know `new URL(…, import.meta.url)` and emit
   it; Vite 5's and 7's dev pre-bundling does not (README names the two lines). `globalThis.__RIFTY_NODE_CRYPTO_WASM_URL` names another place. CSP: `connect-src` for that URL,
   beside the `unsafe-eval` the runtime needs already.
6. **Not shared between workers.** Compiling is 0.5–1.4 ms and the bytes come from the HTTP cache: a
   channel to pass a `Module` would cost more than it saves.
7. **Callback forms** (`sign(…, cb)`, `scrypt`, `pbkdf2`, `generateKeyPair`) call back
   asynchronously, as in Node, but compute on the program's thread: a timer due meanwhile fires
   after the callback. A helper Worker was measured against and declined: production throughput is a
   non-goal, and it adds a lifecycle, keepalive, exit and CSP surface. Numbers and what would reopen
   it: `backlog/runtime-js/crypto-callback-forms-off-thread`.
8. **Presence** (ADR-0623). Names not compiled in stay `undefined`; so does
   `KeyObject.prototype.toCryptoKey` (the platform makes a `CryptoKey` only asynchronously): jose
   6.3.1 asks for it by presence and exports the key as JWK instead. A `CryptoKey` given to
   `node:crypto` throws `NotImplementedError`.
9. **Bytes.** `sources.json` pins every input, tool and flag; `check:node-crypto-drift` (static) needs
   no toolchain; `node-crypto:rebuild` (build stage) compiles again and requires equal bytes.

## Cost

Chromium 148, worker, localhost, 1.49 MB prototype, three fresh browsers (ms): cold read 5.4–5.8,
compile 1.4, instantiate 0.3–0.4, first PEM 4.8–8.8, first RS256 7–8.1, then 2.7–3.0; from the HTTP
cache read 4.1–5.8, compile 0.5–0.8. scrypt N=16384 27–35, pbkdf2-sha256 600k 200–248. As shipped
(no-COI program, dev server, loaded machine): first `createPrivateKey` 27, first RS256 16, then 3–4.5;
ES256 about 1. A network adds its own time for 0.7 MB, once.

## Consequences

- Node's own `test/parallel/test-crypto-*.js` for what is exposed (81 files) pass over it; parity
  `cases/crypto/{key-objects,sign-verify,jsonwebtoken,password-hashing,ciphers,key-generation,key-agreement,hash-streams}`; Workbench terminal: `jwt-login.spec.ts`.
- A trap or a failed `CHECK` ends Node's process; here it ends the module: every later call throws it.
  So does a stack overflow inside a call, which Node survives (compat ⚠️).
- A `KeyObject` through `structuredClone`/`postMessage` arrives as `{}` (Node: a `KeyObject`).
- Host files of `node-crypto.wasm` are the embedder's to serve, as `quickjs.wasm` is (README).
- 2026-12-29: the file holds OpenSSL's TLS and Node's `src/crypto/crypto_{tls,context,x509,common,bio,clienthello}.cc`,
  `stream_base.cc`, `js_stream.cc` too (ADR-0739): 951 KB gzipped, was 724. `X509Certificate` is the first to use them. Node's
  own `test-tls-*.js`, 212 files, run over them with Node's JavaScript; `tls-suite.test.ts` names the 11 that fail:

  | `test-tls-…` | why |
  |---|---|
  | `root-certificates`, `get-ca-certificates-bundled`, `get-ca-certificates-default` | the file has no certificates of public authorities |
  | `env-extra-ca`, `env-extra-ca-with-options`, `env-bad-extra-ca` | nor `NODE_EXTRA_CA_CERTS`, which adds to them: no file system under OpenSSL |
  | `enable-trace` | OpenSSL built without its trace |
  | `error-stack` | an OpenSSL engine is a shared library: the call fails here too, `dso not found` for `could not load the shared library` |
  | `onread-static-buffer` | `useUserBuffer` keeps a pointer past the call, and a call has a copy of the buffer here |
  | `fast-writing`, `client-getephemeralkeyinfo` | the harness: a write that ends in its call; a class Node's snapshot holds |
- The rest: the isolate guest; names without their C++ compiled in (compat ❌).
