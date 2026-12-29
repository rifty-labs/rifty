# ADR 0623: A shipped builtin links every Node name; a missing one reads `undefined`

Status: Accepted
Date: 2026-12-20

> TL;DR: Node 24.16's export names of every builtin are generated from live Node. The loader adds
> them to each shipped builtin's static import names, so any named import links and reads what the
> module object's property reads — `undefined` for a name rifty lacks. The object is not touched:
> presence checks see what they saw before. One check over every shipped module and name.

## Context

pnpm 11.25.0+ (`latest-11` = 11.29.1) statically imports `createPrivateKey, createPublicKey,
KeyObject, sign, verify` from `node:crypto` (bundled pnpr proof of concept, opt-in). Rifty linked a
builtin's named imports by its runtime object's keys (ADR-0348 §2, ADR-0443 §2, ADR-0621 §7), so
pnpm died at ESM link — `SyntaxError: … does not provide an export named 'createPrivateKey'` — before
any code ran (`pnpm --version` exit 1). Not crypto-specific: measured 2026-12-20 (runtime-js + net +
sqlite composition vs Node v24.16.0), 357 names in 31 modules, plus 44 of `process`.

ADR-0443 rejected "a throwing export for any missing builtin name": Node rejects names it lacks at
link time. That stands for names neither Node nor the object has; the object's own extras
(`timers.queueMicrotask`) link, as before.

## Decision

1. **Names.** `generate-node-builtin-exports.mjs` writes `<module>Exports` for every Node builtin
   (`node:`-only ones too) bar Node's `_`-internal ones, and `nodeBuiltinExports` (module → its row).
   Each module's keys are read in a fresh process: loading one builtin adds keys to another
   (`node:crypto` adds `defaultCipherList` to `node:constants`). `process`'s also follow how Node was
   started (IPC `send`, `--no-warnings` `noProcessWarnings`, a CJS entry `mainModule`): one fixed
   launch, an `-e` ESM program, empty env, no IPC (less `-e`'s `_eval`). Linux's names (`node:constants`, `process` differ per OS): generated and
   drift-checked on linux only, CI's static stage (ADR-0621 §6).
2. **Link.** One chokepoint, the loader's static names of a builtin
   (`cjs-interop-authority.ts`): its object's keys (as before) plus its Node row. The namespace reads each name
   off the object as before, so a missing one is `undefined` through `import { x }`, `ns.x`,
   `default.x` and `require(m).x` alike, and a call is the `TypeError` it was. No module changes;
   loud Proxy modules (`cluster`, `sys`, …) give their loud function, as their property does.
3. **Check.** One ES module program (`tests/fixtures/node-builtin-names.ts`),
   run by each host over the builtins it ships: workbench's full composition in process, the
   isolate guest (its own `process`, egress, zlib, …) in a sandbox
   (`packages/isolate-host/tests/node-builtin-names.test.ts`). Every module has a generated row;
   each Node name links by named import and reads, through the binding and the namespace, what the
   default export's property reads. A new shipped module or a Node bump that the loader does not
   carry reds it.
4. **`node:crypto` real values**, where rifty has the fact: `getFips()` 0 (no FIPS provider),
   `getCurves()` `[]` (no curve, as `getCiphers()` `[]`; openpgp 6.3.3 in pnpm 11.29.1 calls it at
   load and uses its JS curves). Every other name stays absent from the object.

**Rejected: a throwing stand-in per missing name** (PR #955's first design). It flips every presence check (`typeof crypto.x === 'function'`, `crypto.x !==
undefined`, `process.getuid && …`) from the fallback to the throw. Found in review: node-forge 1.4.5
(`lib/rsa.js` `_detectNodeCrypto` → RSA keygen, `lib/pbkdf2.js`; selfsigned 2 → webpack-dev-server
4 `--https`) and public-encrypt 4.0.3 ran their JS in rifty and died on the stand-in; sshpk 1.18.0
`createECDH` likewise. A per-package exception list cannot be complete, and its names would still
die at link. AGENTS.md §"No throw for working behavior". Parity `crypto/node-forge-fallback` guards
this. A name becomes real or loud later, one at a time, in the PR that implements or surveys it.

Partially supersedes ADR-0348 §2 ("validation covers the delivered subset, not a speculative full
Node export table"), ADR-0443 §2 ("members no claimed consumer links … stay absent": they stay
absent from the object but link) and ADR-0621 §7 ("a missing member stays a link-time `SyntaxError`").

## Consequences

- pnpm 11.29.1 starts and installs Express in Workbench (`pnpm-terminal.spec.ts`).
- A builtin namespace lists Node's names (`Object.keys(ns)`, `'x' in ns`, `export *`), as Node's does;
  before, only rifty's. Survey (2026-12-20; pnpm 11.29.1, npm 11.21.3, 83 crypto-using packages,
  repo fixtures and tests): nothing enumerates a builtin namespace.
- A missing name that is data in Node (`dns.NOTFOUND`, `worker_threads.SHARE_ENV`, `cluster.isWorker`
  — a loud Proxy's function there) used to fail a named import at link; now it reads what the
  property reads, as `require` already did. Real values come per module, in the PR that gives them.
- A builtin's `export *` now carries Node's names: beside a module exporting a polyfill of one
  (`export * from 'node:path'; export * from './poly.mjs'` with `matchesGlob`) the name is a
  conflicting star export, as in Node, where before the polyfill won.
- The namespace snapshots every linked name at its first import by a property read, so an inherited
  getter named like a missing member (`Object.prototype.matchesGlob` after `delete path.matchesGlob`)
  runs then, even for an unrelated `import { sep }`, and the name reads its value. A divergence:
  Node's facade reads own properties only (`syncExports`' `getOwn`): getter not run, `undefined`.
  Not read lazily.
- Once `module.syncBuiltinESMExports()` lands (PR #954; a no-op on `main` today), it refreshes each
  linked name from the object: a guest polyfill (`crypto.pbkdf2 = fn`) then reaches
  `import { pbkdf2 }`, as in Node.

## Corrections

- 2026-12-27 — §Context: `node:timers` has no `queueMicrotask` any more, as Node's; an extra that still links is
  `isWeakRef` of `node:util/types`. Parity `timers/module-names`.
- 2026-12-28 — §Decision 2: the loader no longer holds Node's rows (4.4 KB gzip of what a program starts with).
  `module-loader/builtin-names.ts` lists only the names an object lacks on some host; the object's own are taken
  at the program's first load of the module, as in Node: a name deleted after it links, one deleted before it or
  added after it does not (parity `modules/builtin-names-{deleted,thread}`), a failed graph's load too. A listed name always
  links: the list does not know which host it is on. `process.getBuiltinModule` is no such load. `nodeBuiltinExports` is the tests'. §3's
  program also runs in a same-realm child and in both browser hosts, whose objects differ
  (`tests/{browser-unit,no-coi}/builtin-names.spec.ts`): a name missing from the list, or listed and lacking nowhere, reds it.
- 2026-12-28 — §Decision 2: an object of a shipped builtin has no name of rifty's own: `isWeakRef` of `node:util/types`,
  `TracingChannel` of `node:diagnostics_channel`, `UV_UDP_REUSEADDR` of `node:constants`, `HttpFramedSocket` of `node:net`,
  `queueMicrotask` of a same-realm child's `node:timers` are gone from them, `send`, `disconnect`, `connected` and `channel` from a
  `process` without IPC. So their import is Node's `SyntaxError` with no list to hold it; §3's program reds a new one on every host. `defaultCipherList` of
  `node:constants` links always: Node's has it when `node:crypto`, `tls`, `http`, `https`, `http2`, or a `fetch` or `WebSocket`
  came before its first import, and following that order would only refuse what works. None of 1052 packages read
  (72,600 files) imports one. Parity `modules/missing-export-name`.
