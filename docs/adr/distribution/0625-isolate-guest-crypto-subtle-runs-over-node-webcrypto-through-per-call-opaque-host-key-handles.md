# ADR 0625: Isolate guest crypto.subtle runs over Node WebCrypto through per-call opaque host key handles

Status: Accepted
Date: 2026-12

> TL;DR: in the isolate guest, `Crypto`, `CryptoKey`, `SubtleCrypto`, `globalThis.crypto.subtle`,
> `require('node:crypto').webcrypto`, and `require('node:crypto').subtle` are real, backed by the
> host process's Node v24 `webcrypto.subtle` across `createHostBridge` using a binary wire codec
> and per-call opaque integer key handles. Amends ADR-0557 §5: `Crypto`, `CryptoKey`,
> `SubtleCrypto`, and `crypto.subtle` leave the ceiling list.

## Context

Unit `distribution/isolate-guest-crypto-subtle` (deleted on done): Node 24 ships
`globalThis.crypto.subtle`, `Crypto`, `CryptoKey`, `SubtleCrypto`, and `node:crypto`'s
`webcrypto`/`subtle`. In the isolate guest they were ceiling throwers (`NotImplementedError:
isolate-host.crypto.subtle`), which stopped `jose` 6.3.1 (document-generator probe stop K,
261.5 M weekly — every JWT/JWS sign and verify) and `exceljs/dist/exceljs.min.js` (isolate library
probe `xlsx-browser` at `require`).

### Why host-backed over pure-JS or WASM crypto

1. **Fidelity**: Node v24.16.0's WebCrypto covers 17 async `SubtleCrypto.prototype` methods
   (including `getPublicKey`, `encapsulateBits`/`Key`, `decapsulateBits`/`Key`), sync
   `SubtleCrypto.supports`, and OpenSSL's exact algorithms, curves, padding, JWK/PKCS8/SPKI/raw
   encodings, and error names (`DataError`, `OperationError`, `NotSupportedError`,
   `InvalidAccessError`, Node's `InvalidAccessException` for unextractable `exportKey`, and
   `ERR_INVALID_ARG_TYPE`/`ERR_INVALID_ARG_VALUE`/`ERR_MISSING_ARGS`/`ERR_INVALID_THIS`).
   A JS or WASM reimplementation would bloat the guest bundle (charged to every isolate's heap
   limit), diverge on OpenSSL edge cases, and lose constant-time native primitives.
2. **Simplicity**: Every embedder of `@riftydev/isolate-guest` — including `@riftydev/isolate-host`'s
   worker process — already runs Node >= 24 (`createHostBridge` already uses `node:crypto` for
   `randomBytes`). Delegating inside `createHostBridge` needs zero consumer-process IPC, zero new
   wire frames in `isolate-host/src/protocol.ts`, and preserves worker-loss reruns (WebCrypto ops
   have no external side effects).

## Decision

1. **Per-call host engine (`packages/isolate-guest/src/subtle-host.ts` in `createHostBridge`).**
   Each `createHostBridge` instance owns a private `Map<number, CryptoKey>` (`keys`) and per-call
   counters. No `CryptoKey` object or raw key material crosses into the isolate unless explicitly
   exported on an extractable key. Cross-call and cross-sandbox key handle isolation holds by
   construction: each isolate call has its own closure-local `Map`.
2. **Three validated bridge entries (`contract.ts`, `bridge.ts`).**
   - `subtleStart(op, argsBytes) -> id`: validates `op` against the 17-method closed allowlist,
     validates `argsBytes` (`Uint8Array`, bounded), enforces per-call bounds, decodes arguments in
     the host realm (resolving `CryptoKey` handle tags strictly from THIS bridge's `keys`), runs
     Node's real `webcrypto.subtle[op]`, and delivers the encoded result or sanitized error via
     `hooks.subtleSettle(id, ok, resultBytes)` -> `GuestEntry.subtleSettle(id, ok, resultBytes)`.
   - `subtleRelease(keyId)`: validated integer handle release driven by the guest's captured
     `FinalizationRegistry` (refcounted across `structuredClone`), so loops creating/discarding
     keys (e.g. `jose` importing a raw HMAC secret per `SignJWT`/`jwtVerify`) reclaim host
     `CryptoKey` entries without hitting the live-key cap.
   - `subtleSupports(argsBytes) -> resultBytes`: synchronous bridge for `SubtleCrypto.supports`,
     capped at 64 KiB encoded arguments.
3. **Wire codec (`packages/isolate-guest/src/subtle-codec.ts`).**
   Shared binary format (little-endian tags) used in both directions, written with load-captured
   primordials so guest prototype tampering cannot hijack encoding, decoding, or settlement:
   - Distinguishes `ArrayBuffer`, `Uint8Array` (required by RSA `publicExponent`), non-`Uint8Array`
     views (`DataView`), `SharedArrayBuffer` / SAB-backed view markers (0-byte markers decoded on
     the host to 0-byte `SharedArrayBuffer` / view so Node produces its exact `ERR_INVALID_ARG_TYPE`),
     `BigInt`, `Symbol`, `Function`, `CryptoKey` handle refs, `CryptoKey` metadata, plain objects
     (decoded via `Object.defineProperty` so `__proto__` is never an assignment), arrays, and
     sanitized errors (`kind`, `name`, `message`, optional `code` — never host stack frames or paths).
   - Guest-side encoding reads algorithm/JWK objects (including inherited properties up to
     `Object.prototype`) and `keyUsages` iterables inside the guest realm before crossing: no guest
     getter or `Proxy` trap ever runs on the host.
4. **Trust-model bounds and teardown.**
   - `MAX_SUBTLE_IN_FLIGHT = 64` concurrent ops per call.
   - `MAX_SUBTLE_BYTES = 32 MiB` max encoded payload, max total in-flight request bytes, and max
     `deriveBits` output bytes (matching ADR-0591's 32 MiB bound).
   - `MAX_SUBTLE_KEYS = 4096` live `CryptoKey` handles per call (atomic rollback on key-pair limit
     hit; no torn state).
   - `MAX_SUBTLE_DEPTH = 32` object/array nesting depth.
   - On `close()` (normal exit, timeout, memory limit, cancel, sandbox destroy): `closed = true`
     and `keys.clear()`; late host completions drop without touching the disposed isolate. In
     `packages/isolate-host/src/child/main.ts`, if a call ends while host OpenSSL/libuv crypto work
     is still unsettled, the worker retires after `STUCK_GRACE_MS` (1 s) if still pending, keeping
     new calls off a worker with lingering libuv crypto threads.
5. **Guest WebCrypto surface (`packages/isolate-guest/src/guest/web-crypto.ts`) & `structuredClone`.**
   - Installed at `web-shim.ts` load (before `@riftydev/runtime-js` evaluates), so
     `require('node:crypto').webcrypto === globalThis.crypto` (in file runs) and
     `require('node:crypto').subtle === require('node:crypto').webcrypto.subtle` in both `exec` and
     `runCode`.
   - `Crypto`, `SubtleCrypto`, `CryptoKey` carry Node v24.16.0's illegal constructors
     (`ERR_ILLEGAL_CONSTRUCTOR`), brand checks (`ERR_INVALID_THIS`), `Symbol.toStringTag`, exact
     prototype descriptors/lengths, and `ref()`/`unref()` event-loop keepalive while ops are pending.
   - `CryptoKey` is cloneable via `jsTransferable` (`kClone`/`kDeserialize` over an unexposed
     `internal/crypto/keys:InternalCryptoKey` in `structured-clone/install.ts`): cloning an
     extractable or unextractable key (even after mutating `.algorithm`/`.usages`) preserves its
     immutable metadata, increments the handle refcount, and registers the clone for GC release.

## Consequences

- `jose` 6.3.1 (CJS & ESM: HS256, RS256, ES256, EdDSA, JWK/PKCS8/SPKI, JWE) and `exceljs`'s
  browser bundle (`xlsx-browser`) run in the isolate guest as in Node v24.16.0.
- `Crypto`, `CryptoKey`, `SubtleCrypto`, and `crypto.subtle` leave `CEILING_GLOBALS`.
- Declared bounds/differences (recorded in `docs/public/compat/isolate-host.md`):
  - Per-call caps: 64 in-flight ops, 32 MiB encoded/in-flight/deriveBits bytes, 4096 live keys,
    depth 32 (exceeding rejects with `RangeError [ERR_ISOLATE_HOST_SUBTLE_LIMIT]`).
  - Experimental Node warnings emitted by host `SubtleCrypto.supports` / `getPublicKey` /
    `encapsulate*` / `ML-KEM` / `ML-DSA` go to the worker's ignored stderr, not guest stderr.
  - `util.inspect(cryptoKey)` follows the guest's `util.inspect.custom` limitation.
  - Custom embedders using `@riftydev/isolate-guest` must wire `subtleSettle` in
    `createHostBridge` to `GuestEntry.subtleSettle` (updated in `packages/isolate-guest/README.md`).
