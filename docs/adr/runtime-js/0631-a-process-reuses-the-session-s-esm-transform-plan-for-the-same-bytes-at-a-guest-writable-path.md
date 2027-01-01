# ADR 0631: A process reuses the session's ESM transform plan for the same bytes at a guest-writable path

Status: Accepted
Date: 2026-12

> TL;DR: the Workbench owner keeps, per open project, an in-memory store of ESM transform plans keyed by source content + transform code + TLA marking; a guest process asks it before transforming a ≥ 64 KiB ES module at a path a guest of the project can write, and offers its plan after. pnpm.mjs (11.5 MB) costs ~1070 ms to transform per process; from the second pnpm process on it costs ~80 ms.

## Context

Each guest process (Worker) transforms each ES module it loads (`transformEsm`: acorn parse + edits; per-realm `esmAstCache` only). pnpm runs as many processes per session as commands, and its worker_threads load `worker.js` each: pnpm.mjs 1069 ms, worker.js 124 ms per realm (Node 24 V8, measured with the production code).

ADR-0200 rejected a *persisted* cache (no repeat on vite's child boots). Here the repeat is the user's: every `pnpm …`.

## Decision

1. **What is stored: the plan, not the text.** `transformEsm` = plan (4 edit producers + metadata) then render. The store holds the plan record (`esm-plan-record.ts`, JSON, 146 KB for pnpm.mjs, 14 KB for worker.js); a hit renders it over the process's own source string (pnpm.mjs: 18–22 ms). The record carries no path: `import.meta.url`, stacks and errors are the loading path's own.
2. **Key** = `tla marking \n source length (UTF-16) \n SHA-512(UTF-8 source) \n import.meta.url of the client module`. Content, not path/size/mtime: a file rewritten with the same size and mtime misses. The last part is the transform's code identity (a content-hashed chunk in production; dev reloads restart the owner): another transform version misses. Only well-formed sources are keyed (a lone surrogate's UTF-8 equals U+FFFD's). Floor 65 536 code units: below it the hash + round trip outweigh the transform.
3. **Who asks.** Only a module at a path a guest of the project can write itself (`guestCanWrite`: a guest mount — project, `/tmp`, `/home/rifty`, `/usr/local` — minus the npm image's read-only root). Twin paths (ADR-0614, verified, EROFS) and the npm image run as before: no get, no put, even when the store holds their bytes. The rule: **a plan served from the store always belongs to a file its possible author could have rewritten directly.**
4. **Who writes.** Any guest process of the project, through one owner function (`admit`): first write per key wins, oversize refused. A trusted fill later (image build, a trusted realm) changes `admit` alone. Relied on, `docs/public/trust-model.md`: "Use rifty for cooperative browser-local execution. Do not run hostile untrusted code expecting hard containment." and "Web Workers give separate JavaScript realms … They do not provide … kernel-enforced process isolation." — processes of one project are one trust domain; a guest that writes a lying plan could have written the file. A plan that fails to decode or render is a miss (the module transforms as main).
5. **Where it lives.** The owner Worker, one store per open project (registered with the project like `installProjectTwins`, unregistered on close; reopen starts empty). Two additions this makes, stated: no trace on disk; a plan survives a same-bytes reinstall until the project closes.
6. **Bound.** 16 MiB (`ESM_STORE_MAX_BYTES`, record bytes + key length), least recently used leaves first, a read refreshes. Tested at exactly 16 777 216.
7. **Transport.** The existing kernel sync-RPC (ADR-0366 binary frames): get = JSON `{key}` → bytes (empty = miss); put = one binary frame (u32 key length, key, record) ≤ 960 KiB, larger plans are not offered. Any transport throw or a non-bytes reply turns the process's client off: the rest of that process runs as main.
8. **Hosts: only a realm whose sync requests reach the owner directly.** A realm's ring is served by the dispatcher of the realm that created it; the kernel stamps `WorkerSpawnSpec.relayed` there: `false` only when that realm marked itself a sync-request root (`markSyncRequestRoot`, the owner, before any spawn). The mark is the kernel spawn module's own state, no global: guest code has nothing to set (row: a guest that sets the old global still stamps relayed). The owner is itself a kernel Worker (the page's kernel spawns it), so "is a kernel Worker" does not tell it from a guest. A relayed realm — worker_threads, a child process a guest realm creates (async `spawn`; `spawnSync` from a relayed realm) — loads as main: no get, no put. Its request would wait on its guest parent's loop, which can be blocked (guest `Atomics.wait` on its own Worker; SQLite's busy wait while the child holds the lock) where main's load finishes. Nothing relays the store's methods. So: COI Workbench program processes the owner starts — a shell command, the owner's `execSync` runner, its `spawnSync` runner for a top-level program's child (`node-entry-main`). As main, nothing observable lost: `node -e`, resident/dev-server entries, the no-COI SDK and toolchain hosts (no owner store; pnpm needs worker_threads, absent there), the isolate host (one guest realm per isolate: nothing to share). No compat line: the store changes time only.

Mechanism sweep (fault-classes §Class-kill): no new correlation/FIFO/epoch/ledger/lock. The store sits behind the loader's existing ESM cache chokepoint (`cachedTransformEsm`: realm cache, then store, then transform); the owner's dispatcher serializes every get/put on one thread, so concurrent first transforms of one key both put and the second is ignored.

## Costs (Node 24, production code, `tests/node_modules/pnpm` 11.5.2)

| | pnpm.mjs | worker.js |
|---|---|---|
| transform (miss) | 1069 ms | 124 ms |
| added on a miss: hash + get + put | +69 ms | +5 ms |
| hit: hash + get + decode + render | 75–88 ms | 3–5 ms |

The first pnpm process of a session pays +~69 ms and gains nothing; every later one saves ~1 s. pnpm's worker_threads are relayed: each transforms worker.js as main (124 ms per thread, ~0.12 s per add/install given up, the threads run in parallel). Per-command counts in a real session (COI Workbench, owner's store methods): `tests/browser-unit/pnpm-esm-transform-store.spec.ts`.

Not chosen: plans shipped in an image (no pnpm image: pnpm is installed by guest npm into guest-writable `/usr/local`); a trusted realm filling the store at mount (no mount event for a guest's own install). Both stay possible behind `admit`.

## Consequences

- From the second pnpm process of a session, pnpm.mjs is not transformed again; worker_threads and child processes a guest starts asynchronously transform as main.
- Up to 16 MiB of owner memory per open project.
- A guest can serve another process of its project a plan for bytes it could itself write: within the trust model, declared above.
- Undo: drop `installProjectEsmTransformStore` from the project; clients see no method and run as main.

## Corrections

- 2026-12-23 (ADR-0647): a `worker_threads` Worker of a program the owner starts is created and served by the owner, so it is a direct realm: it gets and puts (§Decision 8, Consequences «worker_threads … transform as main»). `pnpm add` twice, then two frozen installs (COI Workbench, 3 threads each): worker.js missed once, hit 11 times. Its wait on a blocked parent is gone with the parent's place in the route. Threads of a relayed realm stay relayed.
- 2026-12-24 (ADR-0666): children a guest starts are served by the owner too, at any depth, and get and put. No realm is relayed: the `relayed` stamp and `markSyncRequestRoot` (§Decision 8) are gone.
- 2026-12-29 (§Decision 5–7): a record over one frame is stored in parts, up to 7 MiB (`ESM_STORE_MAX_RECORD`, 8 × 896 KiB). `pnpm@11.29.1`'s pnpm.mjs makes 1 416 782 B: its put was dropped and every `pnpm` transformed again.
  - Wire: each part is an ordinary put under `p` + SHA-512 of its bytes (a record's key starts with `0` or `1`), then the list of these names under the record's own key. A record that fits one frame goes as before, byte for byte. No new owner state, method or flag.
  - All or a miss: the reader takes the listed parts and checks each against its name; one evicted, never put or of other bytes is a miss, the module transforms and its put refills what is gone. Two puts of one key never mix: other bytes, another name.
  - A putter killed midway leaves unlisted parts, ≤ 7 MiB, ordinary entries: in the 16 MiB with everything else, least recently used leaves first, reused by the next put of the same record. The owner works one frame at a time, as before.
  - A put of a held key keeps the first record and counts as a use, so a refill does not evict the parts it has put.
  - The bound: two such records at once, listed or in flight, leave about 2 MiB of the 16 for the rest: a session that keeps running both and needs more than that evicts its small records, then the large ones too, and reuses nothing (two versions of one module are two records). Above it nothing is offered, as before above one frame: each load asks for the key, misses, transforms.
  - Not chosen: chunks assembled by the owner (partial puts with their own eviction, 8 MiB beside the 16; parts read across an eviction and a new put mix two records); a deflated record (what fits depends on its content: no bound to state); a larger ring (every process pays twice the growth).
