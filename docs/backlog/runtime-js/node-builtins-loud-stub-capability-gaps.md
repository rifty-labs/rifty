---
area: runtime-js
status: draft
title: node-builtin loud-stub capability gaps — throwing and absent Node surfaces
created: 2026-06-13
why: These node: builtin features throw NotImplementedError — a real runtime capability absence a consumer hits when running ordinary npm code; tracked here as the capability limitation itself, distinct from the compat-visibility item which only proposes ❌ matrix rows.
user_story: As a dev running an npm package that reaches `tls.createServer` or `dns.resolve`, I want it to run — but today these `node:` builtins throw `NotImplementedError` (honest loud stubs, parked by design).
sources: [ADR-0010, AGENTS.md, docs/adr/runtime-js/0443-named-loud-builtin-members-for-linked-unsuppliable-edges.md, docs/backlog/runtime-js/reference/absent-builtin-members-loud-throws-evidence.md]
code: [packages/runtime-js/src/builtins/child_process.ts, packages/runtime-js/src/builtins/tty.ts, packages/runtime-js/src/builtins/os.ts, packages/runtime-js/src/builtins/perf_hooks.ts, packages/runtime-js/src/builtins/vm.ts, packages/runtime-js/src/builtins/misc-stubs.ts, packages/runtime-js/src/builtins/v8-heap-statistics.ts, packages/runtime-js/src/builtins/null-net-stubs.ts, packages/runtime-js/src/builtins/crypto.ts, packages/runtime-js/src/builtins/fs.ts]
---

## Context

Confirmed throwing feature-ids (honest loud stubs per the no-silent-stubs rule): `crypto.Hash.copy`, `fs.openSync.O_SYNC`, `os.setPriority`, `v8.getHeapSpaceStatistics`, `v8.setFlagsFromString` (all flags but `--expose-gc` and those the command line takes without effect), `tls.createServer` (+ connect/Server/TLSSocket), [`tty.ReadStream` and /dev/tty](../terminal/open-controlling-tty.md), `tty.WriteStream` on pipes, `v8.getHeapStatistics` fields (`v8-heap-statistics.ts`, compat process.md row: per field, a number where the host's engine gives it — Chromium three (a Worker's two heap sizes are the tab's under COI, `NaN` elsewhere), the parity harness all — every other field throws; the isolate host installs no reading, every field throws there: `isolate.getHeapStatisticsSync()` through `__riftyIsolateHost` is the candidate source), `vm.createContext.{name,origin,codeGeneration,microtaskMode}` / `vm.compileFunction.parsingContext` / `vm.context.var-pattern`; plus `dns.resolve*` (every name, `localhost` too; in the callback or the promise). These are not silent — they throw, `dns.resolve*` where its answer comes — but they are a genuine capability absence: an npm package that reaches any of them fails at runtime. This item records the absence as a tracked limitation; `process-meta/compat-matrix-coverage-debt` is the doc/compat-visibility half (publishing ❌ rows, no implementation). Promoted implementation trackers exist for `zlib` (`runtime-js/zlib-zstd`) and fetch/DoH-backed `dns.resolve*` (`runtime-js/dns-resolve-fetch-subset`).

**Absent — not even a loud throw (a raw `TypeError: … is not a function`, WORSE than a NotImplementedError):** `accessSync` (only the callback/promise `access` exist), callback-form `fs.rm` (only `rmSync`/`promises.rm`), `chmod`/`chown`/`lchmod`/`lchown`, `symlink`/`link` (symlink stays governed by ADR-0050's no-symlink model — `readlink` exists), `fs.statfs` / `fs.promises.statfs`, `readv`/`writev`. Per the no-silent-stub rule these should at least throw a named `NotImplementedError` (+ compat ❌); `accessSync` + callback `rm` are cheap + common → implement on demand. (Reachability rose with ADR-0150 — arbitrary CLIs now run in a child and hit these.)

**Absent module members** of every builtin: the list a test holds, `docs/public/compat/modules.md` §Names of Node's built-ins that read `undefined`.

**The `blockList` option of `net.connect`, `net.createServer` and `new net.Socket`**: a `net.BlockList` works, the option that takes one is refused by name (`http/connect-boundary-matrix` lists the refusal). Node checks the address a name resolved to (`ERR_IP_BLOCKED`) and drops a server's connection from a listed address; here the browser resolves the name and a server's clients are the project's own. The same matrix declares the cells whose sample needs `tls.checkServerIdentity` / `tls.createSecureContext` (listed above as absent).

**Absent members of `node:v8`** (2026-12-27, against v24.16.0): the 14 of compat `process.md`. A named refusal is not always better: a program that asks for `isStringOneByteRepresentation` or `startupSnapshot` first has another way, which a throwing member would close.

**Named-loud since ADR-0443** (vitest-run-in-browser item 4): `fs.statfsSync` is a present member; every call throws `NotImplementedError('fs.statfsSync')`. ADR-0443 §2 keeps members no claimed consumer links or reads at load absent (a named import links and reads `undefined`, ADR-0623). Probe 2026-09-24 (scratch CJS parity case, `tools/node-parity-runner` `runInNode`/`runInRifty` @ `8c8993649`, `typeof` + a call): Node v24.16.0 has every probed member (`statfsSync`, `statfs`, `promises.statfs`, `accessSync`, `rm`, `chmod`, `chown`, `lchown`, `symlink`, `link`, `readv`, `writev`) as a function and no `statvfs` (not a Node API — dropped from this list); rifty `statfsSync` → `NotImplementedError`, the rest `undefined`.

**Loud proxies without Node's shape** (`misc-stubs.ts` `loudProxy`: `repl`, `punycode`, `sys`): no own keys; a named import of a Node name links to the loud function a read gives (ADR-0623), and every member is an arrow, so `new` is a bare `TypeError`. `inspector`, `inspector/promises`, `readline/promises` have Node's member set with constructible throwers (`refusedModule`); the others could take the same shape.

**Silent, not loud** (a Fidelity defect, own item `runtime-js/async-hooks-silent-stubs`): `misc-stubs.ts` `async_hooks.createHook` returns a hook whose callbacks never run and `executionAsyncId()` returns `0`.

## Options or Next

Parked by design: "Full Node compat" and native modules are explicit non-goals (`AGENTS.md` §Mission). Default is to keep these as honest loud throws, not to build them. Promote a specific feature to its own active impl item only on concrete consumer demand; `dns.resolve*` has a dedicated backlog file and the first readline subset is delivered. Networked implementations still need an ADR when they extend ADR-0010's loud-throw stance. Per feature, write a failing parity/ceiling case pinning the current throw shape first, then implement the subset. Keep the compat ❌ rows (`process-meta/compat-matrix-coverage-debt`) in sync so the public matrix matches these throws.

## Reversibility

REVERSIBLE to record the limitation and to keep the loud throws. Implementing any networked one (tls termination, dns over DoH) is IRREVERSIBLE — needs an ADR extending ADR-0010.
