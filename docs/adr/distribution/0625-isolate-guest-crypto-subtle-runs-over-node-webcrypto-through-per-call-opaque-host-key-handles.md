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
   Each `createHostBridge` instance owns a private `Map<number, { key: CryptoKey; bytes: number }>`
   (`keys`) and per-call counters (`activeOps`, `inFlightBytes`, `retainedKeyBytes`). No `CryptoKey`
   object or raw key material crosses into the isolate unless explicitly exported on an extractable
   key. Cross-call and cross-sandbox key handle isolation holds by construction: each isolate call
   has its own closure-local `Map`.
2. **Three validated bridge entries (`contract.ts`, `bridge.ts`).**
   - `subtleStart(op, argsBytes) -> id`: validates `op` against the 17-method closed allowlist,
     validates `argsBytes` (`Uint8Array`, bounded), enforces at most 1 active host OpenSSL/libuv op
     per call, decodes arguments in the host realm (resolving `CryptoKey` handle tags strictly from
     THIS bridge's `keys`, using direct array assignment on the trusted host decode path), runs
     pre-flight WebIDL `ToUint32` / `[EnforceRange]` output and HMAC key-length checks BEFORE
     OpenSSL allocates, runs Node's real `webcrypto.subtle[op]`, and delivers the encoded result or
     sanitized error via `hooks.subtleSettle(id, ok, resultBytes)` ->
     `GuestEntry.subtleSettle(id, ok, resultBytes)`.
   - `subtleRelease(keyId)`: validated integer handle release driven by the guest's captured
     `FinalizationRegistry` (refcounted across `structuredClone`), reclaiming both handle count and
     cumulative `retainedKeyBytes` so loops creating/discarding keys (e.g. `jose` importing a raw
     HMAC secret per `SignJWT`/`jwtVerify`) never hit the live-key or retained-byte cap.
   - `subtleSupports(argsBytes) -> resultBytes`: synchronous bridge for `SubtleCrypto.supports`,
     capped at 64 KiB encoded arguments, resolving per-call `CryptoKey` handles for key-bearing
     algorithms (e.g. ECDH `deriveBits`).
3. **Guest WebIDL normalization (`web-crypto-webidl.ts`) & primordial wire codec (`subtle-codec.ts`).**
   - Operation-specific WebIDL conversion runs inside the guest realm before wire encoding: checks
     arity, `CryptoKey` brands, and data `BufferSource`s synchronously (so missing-arg, bad-key, and
     invalid-`BufferSource` rejections settle in a microtask even during `process.on('exit')`),
     reads ONLY operation-relevant algorithm/JWK dictionary members in Node v24.16.0's WebIDL order
     (inherited `name` first, then lexicographical members — honoring non-enumerable prototype
     getters and function-as-algorithm, ignoring unrelated throwing/cyclic getters), performs
     two-phase deferred `BufferSource` snapshotting AFTER all dictionary getters have run, and
     converts sequences via `Symbol.iterator` (reading `iter.next` per step and checking
     `step.done === true`).
   - Shared binary wire format (little-endian tags) using load-captured primordials (`DataView`
     getters, `Reflect.apply`, `Object.defineProperty`, `WeakSet` brand check for
     `SubtleCodecLimit`) so guest prototype tampering cannot hijack encoding, decoding, or
     settlement. Carries sanitized errors (`kind`, `name`, `message`, optional `code`, and 1-level
     sanitized `cause` — never host stack frames or paths).
4. **Trust-model bounds, neighbour isolation, and teardown.**
   - **Guest FIFO queue + 1 active host op per call + synchronous retirement**: excess concurrent
     guest calls queue in a guest-side FIFO (charged to the isolate's own heap limit) instead of
     throwing at an artificial concurrency cap, dispatching 1 active host op at a time. Combined
     with 4-way worker sharding (`SHARD = 4`) and synchronous `retire()` before `KIND.gone`, a
     worker has at most 4 active libuv crypto jobs (fitting Node's default 4-thread libuv pool
     without starving concurrent neighbours).
   - `MAX_SUBTLE_BYTES = 32 MiB` max single-op binary payload (+ 64 KiB wire framing), max
     `deriveBits`/`cSHAKE*`/`KMAC*` output bytes, max `HMAC`/`KMAC*` key generation length, max
     Argon2 `memory` (`32 768 KiB`; `parallelism <= 4`), and max estimated cumulative retained host
     `CryptoKey` bytes per call. Off-heap OpenSSL buffers and retained key structs live in worker
     RSS outside the isolate heap limit, bounded per call by these pre-flight and accounting caps
     and globally by the worker RSS watchdog ceiling (`docs/public/trust-model.md`).
   - `MAX_SUBTLE_NODES = 65 536` max encoded/decoded values per wire message (prevents synchronous
     host decode DoS from 1-byte-node payloads); `Reader.string()` decodes Latin-1/UTF-16 via
     typed-array chunked `fromCharCode` and `TAG_BIGINT` clamps decimal length (≤ 64 chars write /
     ≤ 128 chars read) to prevent synchronous host event-loop stalls.
   - Queued ops retain strong references to all encoded guest `CryptoKey`s (top-level and nested
     algorithm keys) until dispatched synchronously in `subtleStart`, preventing GC/FinalizationRegistry
     premature handle release under queue depth + heap pressure.
   - `MAX_SUBTLE_KEYS = 4096` live `CryptoKey` handles per call (atomic rollback on key-pair limit
     hit; no torn state).
   - `MAX_SUBTLE_DEPTH = 32` object/array nesting depth (aligned across guest WebIDL, encode, and
     host decode: depth 31–32 reach Node cleanly, depth 33 rejects with `ERR_ISOLATE_HOST_SUBTLE_LIMIT`).
   - On `close()` (normal exit, timeout, memory limit, cancel, sandbox destroy): `closed = true`,
     `keys.clear()`, `retainedKeyBytes = 0`; late host completions drop without touching the
     disposed isolate. In `packages/isolate-host/src/child/main.ts`, if `pendingSubtle() > 0` when
     a call ends, the worker calls `retire()` **synchronously before** sending `KIND.gone` (matching
     the RSS retirement ordering), eliminating any wedged-worker admission window.
5. **Guest WebCrypto surface (`packages/isolate-guest/src/guest/web-crypto.ts`) & `structuredClone`.**
   - Installed at `web-shim.ts` load (before `@riftydev/runtime-js` evaluates), with
     `node:crypto.webcrypto` and `node:crypto.subtle` defined as non-configurable getters matching
     Node v24.16.0.
   - `Crypto`, `SubtleCrypto`, `CryptoKey` preserve exact `.name` through bundling, carry Node
     v24.16.0's illegal constructors (`ERR_ILLEGAL_CONSTRUCTOR`), brand checks (`ERR_INVALID_THIS`),
     `Symbol.toStringTag`, genuine `AsyncFunction` methods on `SubtleCrypto.prototype`, exact
     `getRandomValues` edge cases (missing arg, detached `TypedArray`, exact `QuotaExceededError`),
     and `ref()`/`unref()` event-loop keepalive while ops are pending.
   - `CryptoKey` matches Node's 2-level prototype chain (`instance -> InternalCryptoKey.prototype ->
     CryptoKey.prototype`), keeping `kClone`/`kDeserialize` off `CryptoKey.prototype`, hardening
     `kDeserialize` with an uninitialized-shell `WeakSet` (incrementing `handleRefs` only after
     cloning + binding + `FinalizationRegistry` registration succeed), and preserving immutable
     metadata and unextractable refusal across `structuredClone`.

## Consequences

- `jose` 6.3.1 (CJS & ESM: HS256, RS256, ES256, EdDSA, JWK/PKCS8/SPKI, JWE) and `exceljs`'s
  browser bundle (`xlsx-browser`, part-for-part via `ooxmlParts`) run in the isolate guest as in
  Node v24.16.0.
- `Crypto`, `CryptoKey`, `SubtleCrypto`, and `crypto.subtle` leave `CEILING_GLOBALS` (ADR-0557 §5
  amended 2026-12-21).
- Declared bounds/differences (recorded in `docs/public/compat/isolate-host.md` as ⚠️):
  - Per-call caps: 32 MiB single-op binary payload (+ 64 KiB wire framing) / `deriveBits` /
    `cSHAKE*` / `KMAC*` output / `HMAC` & `KMAC*` keygen length / estimated retained key bytes /
    Argon2 `memory` (`32 768 KiB`), Argon2 `parallelism <= 4`, 65 536 codec nodes / sequence entries,
    4096 live keys, depth 32 (exceeding rejects with `RangeError [ERR_ISOLATE_HOST_SUBTLE_LIMIT]`).
  - In `runCode` (`-e`), rifty exposes `node:crypto` on `globalThis.crypto` (while
    `require('node:crypto').webcrypto` is `Crypto` and `.subtle` is `SubtleCrypto`); in file runs
    (`exec`), `globalThis.crypto === require('node:crypto').webcrypto` matches Node.
  - Inside `process.on('exit')`, guest-validated rejections (missing args, invalid `CryptoKey`
    brands, invalid `BufferSource`s) reject in a microtask as in Node, whereas host-evaluated
    rejections (e.g. unknown algorithm name) and valid ops that Node settles in a microtask during
    `'exit'` (e.g. raw AES `importKey`) do not cross the closed host bridge and remain pending.
  - `require('node:crypto').createHmac(alg, cryptoKey)` throws
    `NotImplementedError('crypto.createHmac(CryptoKey)')`.
  - Experimental Node warnings emitted by host `SubtleCrypto.supports` / `getPublicKey` /
    `encapsulate*` / `ML-KEM` / `ML-DSA` / `Ed448` go to the worker's ignored stderr, not guest
    stderr.
  - `util.inspect(cryptoKey)` follows the guest's `util.inspect.custom` limitation.
  - **Breaking for custom embedders** using `@riftydev/isolate-guest`: `createHostBridge` callers
    must wire `subtleSettle` to `GuestEntry.subtleSettle` (updated in
    `packages/isolate-guest/README.md`).
