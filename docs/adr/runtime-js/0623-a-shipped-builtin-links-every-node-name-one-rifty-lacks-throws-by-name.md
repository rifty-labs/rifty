# ADR 0623: A shipped builtin links every Node name; one rifty lacks throws by name

Status: Accepted
Date: 2026-12-20

> TL;DR: Node 24.16's export names of every builtin are generated from live Node; a check reds a
> name a shipped module lacks beyond an exact, shrink-only gap list; a module adopts
> `withNodeNames` and each Node function it does not implement becomes a function throwing
> `NotImplementedError('<module>.<name>')`, bar one a package detects by presence with a working
> fallback (stays absent). `node:crypto` first (pnpm 11.25+).

## Context

pnpm 11.25.0+ (`latest-11` = 11.29.1) statically imports `createPrivateKey, createPublicKey,
KeyObject, sign, verify` from `node:crypto` (bundled pnpr proof of concept, opt-in). Rifty's composed
builtins link only their runtime object's keys (ADR-0348 §2, ADR-0443 §2, ADR-0621 §7), so pnpm died
at ESM link time — `SyntaxError: … does not provide an export named 'createPrivateKey'` — before any
code ran (`pnpm --version` exit 1; survey `pnpm 12: measured` C2). Not crypto-specific: any program
importing any Node name a shipped builtin lacks dies at link. Measured 2026-12-20 (runtime-js + net +
sqlite composition vs Node v24.16.0): 357 names in 31 modules (crypto 53), `process` aside (44 more).

ADR-0443 rejected "a throwing export for any missing builtin name": Node rejects names it lacks at
link time. That stands: here only names Node exports link; a name Node lacks still fails at link.

## Decision

1. **Names.** `generate-node-builtin-exports.mjs` writes `<module>Exports` for every Node builtin
   (`node:`-only ones too) bar Node's `_`-internal ones (`_http_agent`, …; none shipped: a shipped
   one without a row reds the check). `process`'s keys follow how Node was started (IPC `send`,
   `--no-warnings` `noProcessWarnings`, a CJS entry `mainModule`): read from one fixed launch, an
   ESM program on stdin, empty env, no IPC (less stdin's `_eval`). Linux's names (`node:constants`, `process` differ per OS; rifty's are POSIX): generated and
   drift-checked on linux only, CI's static stage (ADR-0621 §6).
2. **Check.** `packages/workbench/src/node-builtin-names.test.ts`: every module the full composition
   registers has Node's names, bar `GAPS` — per module the names still lacking and the kill
   condition of its row. Exact: a gained name leaves the list, a lost one (or a Node bump's new one)
   reds.
3. **Loud names.** A module adopts `withNodeNames(module, object, <module>Exports, hint)` (io): each
   Node name it lacks becomes an own writable, enumerable, configurable function (Node's descriptor
   for crypto's), named after the export, that throws `NotImplementedError('<module>.<name>',
   hint)` when called or constructed; `{} instanceof X` is `false`. For Node **functions** only (the
   adopting module's test holds each to Node's kind): a constant, object or accessor Node has is a
   value to give — real, or the row stays in `GAPS`. A name whose value rifty has (a list, a
   config fact) gets it, not a throw. A name a package detects by presence, whose fallback works in
   rifty, stays absent (`withNodeNames`' `detected`, listed in `GAPS`): a throw there replaces
   working behavior (AGENTS.md §Fidelity). Absent, a named import of it fails at link, as before.
4. **`node:crypto`** adopts it: 43 loud names (ciphers, scrypt/hkdf/argon2, keys, sign/verify,
   DH/ECDH, primes, `randomUUIDv7`, `secureHeapUsed`, …); real: `getFips()` 0 (no FIPS provider),
   `getCurves()` `[]` (no curve, as `getCiphers()` `[]`; openpgp 6.3.3 in pnpm 11.29.1 reads it at
   load and uses its JS curves). Absent (detected, §3): `pbkdf2(Sync)`, `generateKeyPair(Sync)` —
   node-forge 1.4.5 picks Node's by presence (`lib/pbkdf2.js`, `lib/rsa.js` `_detectNodeCrypto`), else
   its JS, which runs in rifty (parity `crypto/node-forge-fallback`; selfsigned 2 → webpack-dev-server
   4 `--https`); `publicEncrypt`/`privateDecrypt`/`privateEncrypt`/`publicDecrypt` — public-encrypt
   4.0.3 (crypto-browserify), same (probed in the parity runner, Node = rifty before, named throw
   with them loud).
5. Other modules: one PR each, deciding per name real vs loud; their rows stay in `GAPS` till then.

Partially supersedes ADR-0348 §2 ("validation covers the delivered subset, not a speculative full
Node export table"), ADR-0443 §2 ("members no claimed consumer links … stay absent") and ADR-0621
§7 ("a missing member stays a link-time `SyntaxError`") for adopting modules.

## Consequences

- pnpm 11.29.1 starts and installs Express in Workbench (`pnpm-terminal.spec.ts`).
- Feature detection by presence changes for adopting modules: `typeof crypto.X === 'function'` is now
  true and the call throws by name. Corpus sweep (302 tarballs, npm 11/12, pnpm 11.5.2/11.29.1, repo
  fixtures; then 83 crypto-using packages, 2026-12-20: node-forge, node-rsa, jose 2/4, node-jose,
  jsonwebtoken, jws/jwa, crypto-browserify and its parts, ssh2, mysql2, pg, mongodb, openpgp, …):
  node-forge and public-encrypt stay working by §3; jwa 2.0.1 `typeof crypto.createPublicKey` only
  widens an error message; create-ecdh 4.0.5 tries `createECDH` in `try` and falls back; pbkdf2 3.1.7
  reads `pbkdf2Sync.toString()` (absent anyway); ssh2 and node-jose need Node's ciphers/ECDH either
  way. sshpk 1.18.0 `crypto.createECDH !== undefined` picks Node's ECDH over its ecc-jsbn path —
  that path already failed in rifty (`AssertionError: undefined (buffer) is required`, backlog
  `runtime-js/sshpk-ec-buffer-assert`), so it moves from that error to `crypto.createECDH`'s named
  one; openpgp's `getCurves()` read at load got its real value (4). Accessor-shaped or data names
  (`process.report`, `module._extensions`) are why §3 never puts a throw on a non-function.
- Static members of a loud class (`KeyObject.from`) are `undefined`.
- A Node bump that adds a name reds the check until the name is given or listed.
