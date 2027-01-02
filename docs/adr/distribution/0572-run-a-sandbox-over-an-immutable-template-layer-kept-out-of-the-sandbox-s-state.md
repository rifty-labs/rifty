# ADR 0572: Run a sandbox over an immutable template layer kept out of the sandbox's state

Status: Accepted
Date: 2026-11

2026-11-25 — deferred, not accepted, not withdrawn: the user, on the lifecycle revisit, «Как будто можно начать с самого простого и дальше оптимизировать. Что в данном случае будет самым простым?», then «ок» to «Начинаем с „библиотеки = файлы песочницы"? Да — оформляю это целью и запускаю реализацию; слой шаблона и живой изолят уходят в backlog следующими ступенями». The goal `isolate-host-sandbox-template` now starts with the template as the sandbox's own files (ADR-0568 as merged); this layer is the next step (done: PR #517), with its open user fork (the touched-entries bound) unanswered and probe G as its acceptance. F2–F4 stay the user's answers and hold in the simple start; F1 applies only to this layer. The «Goal … verbatim» sections below quote the goal's layer draft; that goal closed with the simple form (PR #460, its final invariants: ADR-0568 Corrections 2026-11-25) and its directory is deleted — every «goal Decisions», «goal I#», «`map.md`» and «map item N» below means that layer draft, the backlog's `epics/isolate-host-sandbox-template/` (`goal.md`, `map.md`) at commit `3d16cb7b8`.

2026-11-29 — the open user fork (the touched-entries bound) answered: «ок» to the manager's recommendation to accept it; the manager's reading: option (1), a declared narrowing of requirements §3 with a trigger item; whether the layer goes first is decided after the Linux x64 cost table. Verbatim: §The user's words. Status stays Proposed; «Open dependency» and «a narrowing until the user accepts it» below read as accepted.

2026-11-29 — accepted: the manager, after the re-measured Linux x64 cost table (PR #500), «Порядок кандидатов не изменился: слой шаблона первым»; the user: «ок, согласен». The manager's reading: the layer is the first step of the «resources» theme; this ADR moves from Proposed to Accepted on that word. Implementation: the byte request frame first (PR #504), then the layer (PR #517).

> TL;DR: A sandbox's template (`produceDependencySnapshot` artifact) is decoded once per consumer process and once per worker and never enters the per-run state; one layered FS class (rifty's `MemoryFsSync` with template entries materialized lazily; its state by node identity — an untouched template node is one row, anything else explicit) runs a sandbox's host ops in the consumer and its `fs` in each run, over one shared template index (host ops and idle memory independent of the template's bytes, bounded by the template entries touched since the last run plus those of the template directories marked — the open user fork); each run's fresh isolate gets the template copied in (F1 (a), user 2026-11-25); writable or read-only per sandbox; persisting a template sandbox is deferred.

## Context

Goal `isolate-host-sandbox-template` (scenario verbatim below). Requirements: consumer,
2026-11-24 (`/Users/vanilla-wave/ai/rifty-requirements/2026-11-24-server-sandbox-requirements.md`
§1–3, §7, «Найдено дополнительно»). ADR-0568 Consequences: «While an immutable template layer is
part of a run's state, every run pays that: the template goal must keep the layer out of the
per-run state or bring this fork back to the user»; §Alternatives A′ «Revisit with the template
goal». ADR-0567 §4: «The layer's own ADR defines how a snapshot leaves out its immutable paths (a
new version if records change)».

Probes (`docs/backlog/distribution/reference/isolate-host-sandbox-template-probes/`, M3 Pro,
Node 24.16.0, isolated-vm 7.0.2): M — `require('<lib>')` from `/workspace/main.js` resolves as Node
for a template at `/node_modules` and at `/workspace/node_modules` (main, exports, subpath,
hoisted/nested, missing). L — per-run cost of four ways a fresh isolate sees a template, T1 (1 MB,
296 files) vs T95 (88.8 MB, 23 654 files), worker-side medians:

| arm | T1 semver | T95 semver | T95 pdf-lib | T95 1 000 writes | T1 8 MiB chunked I/O | isolate floor T1 / T95 |
|---|---|---|---|---|---|---|
| full (today: template in the state) | 70 ms | 392 ms | 647 ms | 359 ms | invalid¹ | 19 / 215–219 MiB |
| views (materialized, one buffer, no per-file copy) | 66 | 190 | 454 | 157 | invalid¹ | 19 / 123 |
| lazy (template read through 3 host functions) | 78 | 80 | 406 | 34 | 64 | 19 / 19–23 |
| worker (whole FS in the worker, every call crosses) | 75 | 77 | 393 | 51 | 259 (541 MB copied) | 19 / 19–23 |

¹ `full`/`views` keep rifty's async `Vfs` beside the sync mirror: their read stream came back
empty and the run skipped half the workload (end state 8 389 402 B, no `app.bin`, vs 16 778 091 B),
while `ok` was judged by the exit code alone — not a measurement of the same work.

`full` adds the consumer's encode + decode of the whole state per `exec` (T95 ~150 + ~170 ms).
Four concurrent runs on one process, T95 pdf-lib wall: 801 / 570 / 528 / 507 ms. The chosen
construction (§2, arm `layered`, a later run on T95 = 23 654 files / 72.5 MB, load ~5): semver
86 ms, pdf-lib 244, 1 000 writes 80, floor 99–103 MiB, against `views` 167 / 319 / 157 / 107 in the
same run; probe
G: 0 / 3 000 generated sequences differ from rifty's FS without a template (§2). `worker`'s
chunked-I/O row: runtime-js's fd layer reads or rewrites the whole file per chunk, a memcpy in the
guest realm, a bridge copy per chunk across it.

## Decision

Proposed. F1–F4 (§Forks) are the user's; the rest is the agent's (listed in Consequences, «Not
the user's words»).

1. **Template = an immutable layer outside the state.** The consumer decodes the artifact (gzip or
   br, ustar + PAX, profile `replay` or `frozen`) once per process into one buffer of file bytes and
   an immutable index (path → kind, range, times; directory → sorted children), keyed by identity
   (§4); a broken, truncated or unsupported artifact is a named error before any sandbox.
   Registering returns the identity and the packages: the names of the root's dependencies in
   `payload/package-lock.json` (`packages[""]`) with the versions installed for them
   (`packages["node_modules/<name>"].version`) — the manifest's `deps` are only declared ranges.
   Mounted at `/node_modules`: `payload/node_modules` only (F3, user 2026-11-25) — no
   `payload/package.json`, no lock, never `rifty/*`. Per sandbox writable (default, the agent's) or
   read-only (F2, user 2026-11-25: both). A worker receives a template once, as bytes in a binary
   request frame (PR #504's), keeps it by identity for its
   life, counted in its RSS ceiling and idle watermark; a call names its template by identity.
2. **One layered FS on both sides, its state by node identity** (reviews of PR #429: N1/S-a,
   N2, and the fresh check after it). A `LayeredFsSync` in `@riftydev/vfs` (an `FsSync`, bundled
   into the guest and into the consumer's codec module like `MemoryFsSync` today). Its upper is
   rifty's own `MemoryFsSync`; every call runs on it unchanged after the touch it needs, so every
   semantics and error is `MemoryFsSync`'s by construction. Template entries enter the upper
   lazily, by node: a template directory as a directory node with an origin (the template
   directory it is) and, until a path through it is first touched, a lazy mark (children not yet
   materialized — then materialized with its own times kept); a template file as a node whose
   bytes are the template's bytes (the same reference) with an origin. Origins and marks belong to
   their node: they move with it on `rename`, go with it on `rm`. One source decides a
   mutating call's effects: **the set of paths it writes** — each path it names, each destination
   path of a recursive copy (found by walking its source), and a removed or replaced subtree
   whole, the mount included when one of its ancestors is removed or replaced. From that set,
   before the call reaches the upper: the read-only refusal (§3), then the change marks — the
   directories from `/` down to each written path (reads mark nothing). A call failing midway (a
   recursive copy) leaves marks over a superset of what it wrote; an extra mark only makes a
   directory explicit. One exception: `restoreStatSync` (not an `FsSync` method — the codec's
   `restoreFs` and a host write's rollback) marks its path directly, with no read-only refusal. A node is **untouched
   from** its origin O when it is a file holding O's bytes reference with O's times, or a directory
   with origin O not marked changed (only a marked mutation changes a directory's times or
   children; its row carries O's times). **The rule**, once — the state, from `/` down: a node untouched
   from its origin O is one row, `lazy(O)` for a directory (its subtree not descended into) or
   `ref(O)` for a file; any other directory is explicit and opaque (its children are exactly those
   described under it, each by this rule); any other file carries its bytes; all with their times.
   Path existence decides nothing; there is no deletion list and no merge — rebuilding recreates
   the same nodes. So reading never changes the state; an untouched template directory is one row
   wherever it is (a rename moves it as a row, no bytes); a changed directory lists its children,
   rows for the untouched ones. The state cap is the count of that description, computed by the
   same walk, which enters only changed directories. Cost: an operation touching a template
   directory is linear in its width (whole materialization, opaque listing), so a host op and an
   idle sandbox are bounded by the template entries touched since the last run plus those of the
   marked template directories (Consequences, the open fork); records move with a rename or go with a removal over the op's own subtree, never a
   scan of all records. Probe G (`gen.mjs`): 3 000 seeded random
   sequences — `mkdir`, write, `rm`, `rename`, `cpSync` (copies into template directories failing
   midway on a kind conflict among them), `copyFileSync`, `utimes`, read, `readdir`, `stat` —
   equal rifty's FS without a template in every call, in the tree rebuilt from the wire, with a
   rebuild at a seeded run boundary, and in the cap's count; reads alone leave the state a fresh
   sandbox's (0 / 3 000 on every count; the existence-derived construction: 721 / 3 000 with today's grammar, 302 with the first differ; the
   every-node construction: reading grew the state in 3 000 / 3 000); a guest sample in fresh
   isolates against rifty's plain `MemoryFsSync` 300 / 300; the shared template bytes unchanged;
   probe S (`seq.mjs`): 30 named rows vs live `node` over a real directory. A sandbox without a
   template is the same class over an empty index (one lifecycle, ADR-0568 §8). `statSync` of a lazy
   directory materializes it first (its `nlink` counts its children), and `cpSync` marks every
   path it writes — both caught red by probe G's mutants before the fix; marks set after the upper call
   (a copy failing midway left its writes unmarked) were found by review 5, a mutant red since.
3. **A run** (F1 (a), user 2026-11-25): the worker copies the template's buffer and index into the
   fresh isolate (one ivm copy); the guest builds the index, installs a `LayeredFsSync` over it as
   the realm's only FS surface (sync; promise and stream forms go through it, as PR #437 does for
   every guest), rebuilds the sandbox's state over it, runs, and hands back its state (§2's rule).
   The consumer validates it (§5) and rebuilds it on a fresh view, which becomes the sandbox. Read-only mode: the
   same class refuses every call whose write set (§2) reaches `/node_modules` as Node on a read-only
   mount (goal I3, its oracle in `map.md`), in both realms — first, before §2's marks, so a refused
   call leaves the sandbox's state under the mount as it was; the probe refuses the whole call, its part outside the mount
   too, while a real read-only mount may write that part first (a partial `cp`, an `rm -rf /`
   removing what it reaches) — the oracle's question, the carrier follows Linux (probe G: the
   read-only row incl. a copy onto `/` and `rm -rf /`, generated read-only sequences, mutants
   `ro-after-mark` and `ro-named-path` red). Measured (probe L `layered`, T95 23 654 files /
   72.5 MB, M3 Pro, load ~5): restore (copy + index) 39–40 ms, capture 0.5–8 ms, isolate floor
   99–103 MiB (`views`: 88 ms, 35–39 ms, 107 MiB); probe F, the four-library artifact, its four
   generators: +16…+39 ms over the same program with the files in the state, four at once +8…+32
   (the longest measured phase of the four in both arms; two runs, load 3.1–4.9), empty file
   +15…+16 ms, floor 103 MiB against 19 without a template — inside the F1 return condition (goal
   Decisions), decided on landed code (map items 5 / 7).
4. **Identity** (registry and worker cache key) = `{rifty/manifest.json templateId, snapshotId}`
   (sha256 of the decoded tar, as the producer computes it; the same for gzip and br).
5. **The state on the wire** (consumer ↔ worker, internal, never handed out): an ADR-0567 v1 blob
   of the explicit nodes (template header: none; its §5 validation unchanged) plus rows
   `[path, lazy | ref, template path, times]` for the rest. The rows from a run are guest-authored:
   the consumer refuses them unless every path is canonical (ADR-0567 §5 rules), its parent is an
   explicit directory of the blob (or it is `/`), no path appears twice (in the rows or the blob),
   a `lazy` row names a template directory and a `ref` row a template file, the times are finite
   and in Date range, and the charge (384 + 8 per code unit + 80 per level of depth per row,
   ADR-0567 §7) fits the cap with the blob — else `stateRefused` with the codec's code.
   `snapshot()` and `createSandbox({ snapshot })` over a template:
   `NotImplementedError('isolate-host.sandbox-template-snapshot')` + compat ❌, deferred to
   `distribution/isolate-host-sandbox-template-snapshot` (user 2026-11-25).
6. **Cap and limits.** `maxFsBytes` counts the state on the wire (codec budget units, rows
   charged as above; computed by §2's walk, O(the state)), never the template's bytes; `ERR_ISOLATE_HOST_SANDBOX_FULL` and
   `stateRefused: ERR_FS_SNAPSHOT_TOO_LARGE` as today, over it. A run's isolate also holds the template: it needs
   `memoryLimitMb` ≥ 2 × `maxFsBytes` + 16 MiB + the template's in-isolate size (its bytes plus its
   index); a template that does not fit the run's isolate is the named result of a state the run
   cannot restore — `stateRefused: ERR_ISOLATE_HOST_SANDBOX_RESTORE`, `exitCode: null`, before any
   guest code (ADR-0568 §3). The README states both cases with the defaults (256 MiB): an empty
   sandbox over the four-library artifact leaves its guest code ~130 MiB (the figure the user saw,
   2026-11-25) instead of ~235, and a full 64 MiB difference fits by the rule (2 × 64 + 16 + the
   template's in-isolate size ≈ 230–245 MiB) — the carrier measures both floors.
7. **Changed paths.** `exec`'s result adds `changes: { path, type, size }[]` — `created`,
   `changed` (kind or bytes differ; a change of times alone is not listed), `deleted` (a deleted
   directory listed once, its contents implied) — computed over the two states (an untouched row
   in both is skipped): O(the states).
8. **Killed run** (`timeout`, `memory`, abort): rolled back to the sandbox of before (F4, user
   2026-11-25). **Lost worker:** the same; the rerun starts from it (ADR-0563 §6 unchanged).
9. **Capture outside the guest realm** (`distribution/isolate-host-sandbox-capture-outside-guest-realm`,
   owned by the template goal): the state is still taken in the guest's realm; the unit's
   mechanism is chosen at its PICKUP among its candidates (a fresh realm over the FS records, the
   worker reading the isolate's FS through copies, a capture using only intrinsics captured before
   guest code).

## Amends

- ADR-0568 §1: `options.template` is accepted (no longer `NotImplementedError`); `createSandbox`
  gains the template options (artifact or id; read-only). §2 («decoded in the consumer realm into
  rifty's own `MemoryFsSync` for host file ops — no second implementation»): a template sandbox's
  host ops run on `LayeredFsSync` over rifty's `MemoryFsSync` — the same class as the guest's run,
  so still one implementation; idle it holds its own nodes and reference nodes for the template
  entries it touched (bytes shared), not ~400 B per template entry. §6: the isolate rule adds the
  template's in-isolate size (§6 above).
- ADR-0558 (guest contract): `GuestEntry` gains installing a template view + the sandbox's state
  before the run and handing back the state after it (beside `restore` / `snapshot`).
- ADR-0567 §4 («v1 snapshots the whole FS»): on the internal consumer ↔ worker wire of a template
  sandbox, a v1 blob (template header: none) carries the explicit nodes only, the rows beside it
  the rest; read only by a template run, never handed out, so no format version changes. ADR-0567
  §6 («Restore decodes fully, then replaces the whole target FS») holds for `restoreFs`; the state
  is rebuilt over a template view by `LayeredFsSync` (§2). ADR-0567 §5 validates the blob
  unchanged; the rows beside it are validated by §5 above.

## Forks (user)

- **F1 — who owns the guest's FS during a run.**
  **Answered 2026-11-25: (a)** (the user's words: `distribution/isolate-host-sandbox-template-lazy-read`; (b) deferred to
  `distribution/isolate-host-sandbox-template-lazy-read`, (c) recorded in
  `distribution/isolate-host-sandbox-killed-run-partial-writes`).
  (a) the template in the isolate per run — first measured as `views`, built as `layered`
  (§2–3: lazily materialized, the state by node identity): keeps every recorded decision; per-run
  cost and isolate memory linear in the template (T95 ~+125 ms, +100 MiB); with both modes (F2) the
  simplest: a plain FS, writes and deletions of template files need no overlay.
  (b) lazy template (recommended before F2's answer): only template reads cross, 3 read-only host functions over
  immutable data shared by every sandbox; the agent's files stay in the guest realm as today.
  Meets §2–3 inside the isolate (the consumer-side touched-entries bound of §2 is independent of F1);
  the capture unit stays open (§9); a killed run's writes stay lost (F4 = rollback).
  (c) the worker owns the whole FS: closes the capture unit by construction and makes a killed
  run's writes keepable; but every `fs` call is a host call (~11 operations — one dispatcher in the probe —, guest-chosen paths
  and bytes, per-call state in the multi-tenant worker), chunked I/O on the agent's own files turns
  quadratic across the bridge (8 MiB: 259 vs 64 ms, 541 MB copied) until rifty's FS interface gains
  ranged operations (vfs + runtime-js, every host), and the cap moves to the write (`ENOSPC`).
  (b′) (b) + the difference captured in the guest realm only through intrinsics captured before
  guest code (the capture unit's third candidate): not measured; the codec and the MemoryFs walk
  would both have to be primordial-safe — a class audit (`runtime-js/post-guest-paths-use-replaceable-intrinsics`).
- **F2 — template files writable or read-only.** Answered 2026-11-25: both, per sandbox (§1; «per sandbox» the agent's reading).
- **F3 — mount `/node_modules` or `/workspace/node_modules`; `payload/package.json`/lock visible.**
  Answered 2026-11-25: `/node_modules`, `node_modules` only (§1).
- **F4 — a killed run's writes: kept as Node, or rolled back (documented, the tools say so).** Answered 2026-11-25: rolled back (the user's words: `distribution/isolate-host-sandbox-killed-run-partial-writes`).
  Keeping needs (c) (or a write journal to the worker); even then a lost worker loses them.

## Trust (what F1 (b)/(c) would change in recorded decisions; (a) changes none)

- Goal `isolate-host-live-sandbox` Outcome (user-owned): «The files stay rifty's in-memory
  filesystem in the guest's own realm; between operations the sandbox is bytes held by the
  consumer, and only bytes and plain data cross the isolate boundary.» (b): the agent's files stay
  there; template files are read across the boundary as bytes. (c): no file stays in the guest's
  realm — an amendment of that Outcome.
- The goal's own reading (Decisions, host-disk rejection): «every guest `fs` call becomes an exposed
  host function behind a jail of our own over `node:fs`» against the user's words «харденинг нужен
  только на внешнем шве: выставленные хостовые функции, исходящий RPC, spawn наружу, передача
  результата».
  (c) has that seam; (b) adds 3 read-only functions.

- «rifty целиком внутри isolate, один одноразовый экземпляр на гостя. «Гость ломает собственный
  rifty» допустимо; харденинг нужен только на внешнем шве: выставленные хостовые функции,
  исходящий RPC, spawn наружу, передача результата» (requirements 2026-11-17, §Топология). (b): the
  runtime stays in the isolate; the template's store moves to the worker behind 3 new exposed host
  functions (guest-chosen path → exact lookup in an immutable map, copies out). (c): the FS
  implementation of the guest's files moves to the worker: ~11 exposed operations with
  guest-chosen paths and bytes, per-call state in the multi-tenant worker (bounded by
  `maxFsBytes`), the guest's runtime otherwise in the isolate.
- «Владелец ФС живёт в том же realm, что и гость (внутри isolate), поэтому SAB/`Atomics.wait` не
  нужны» (same). (b): false for the template layer; (c): false for all files. Its stated reason
  holds in both: isolated-vm's sync callbacks need no SAB.
- «все правильно, не нужно давать настоящую fs» (user, 2026-11-22, ADR-0568 §Alternatives B: a host
  directory reached by `node:fs`). Neither (b) nor (c) touches `node:fs` or a host path: both are
  rifty's in-memory structures in the worker; (c) has B's seam shape (every guest `fs` call a host
  call) without its jail.

## User scenario (goal `isolate-host-sandbox-template`, verbatim)

1. In CI the service runs `produceDependencySnapshot` (`@riftydev/workbench`, Node) over its
   `package.json` + lock for `pptxgenjs`, `pdf-lib`, `docx`, `exceljs` and stores the artifact.
2. At start it hands the artifact to `@riftydev/isolate-host` (directly to `createSandbox({ template })`
   or registered once, then by id). A corrupted, truncated or unknown-format artifact is refused by
   name, before any sandbox exists.
3. Per agent turn it creates a sandbox over the template, writes `/workspace/main.js`, runs
   `exec('main.js')`: `require` of each of the four libraries resolves into `/node_modules`, as Node
   resolves `require` from a file below a `node_modules`; `rifty/*` is not visible to the guest.
4. The run's result names the paths it created, changed or deleted, with their sizes; the host
   reads the produced document's bytes from the live sandbox.
5. Over a writable template, a template file the agent changed or deleted is seen changed or absent
   by the sandbox's later runs (`require`, `fs.existsSync`) and host ops; over a read-only one, that
   write fails `EROFS` and the template stays as it was.
6. At the end of the turn the host has taken the files it needs and destroys the sandbox; nothing
   of it is kept.
7. The agent runs `node` many times per turn: the README's cost table gives a warm `exec`'s latency
   and its isolate memory over a ~1 MB and a ~95 MB template; a host `writeFile`/`list`/`remove` and
   the consumer's peak memory per run do not grow with the template (while the touched-entries
   bound stands, they are bounded by the template entries touched since the last run and those of
   the template directories marked, never by bytes — map.md); an empty sandbox over the ~95 MB
   template runs with the default `maxFsBytes` and `memoryLimitMb`; N sandboxes over one template
   hold one copy of it in the consumer, each idle one only its own changes (with, while that bound
   stands, the template entries it touched or marked).
8. A guest that breaks its own runtime (replaced intrinsics) cannot leave a tree its file
   operations did not produce while its run reads as success (live-sandbox I1).
9. The README shows building the template from `package.json` + lock and requiring each of the
    four libraries.

## Invariants (goal `isolate-host-sandbox-template`, verbatim)

- I1. Intake: `createSandbox({ template })` accepts a `produceDependencySnapshot` artifact (gzip or
  br, profile `replay` or `frozen`) or the id of one registered in the process; registering returns
  the template's identity `{id, version}`, derived from the artifact alone and documented, and its
  packages (the root's dependencies in the artifact's `payload/package-lock.json` with the versions
  installed for them); that identity is the id `createSandbox` takes; a corrupted, truncated or unsupported artifact, or an
  unknown id, is refused by name before any sandbox exists; no other conversion is needed on the
  consumer's side.
- I2. Mount: the guest sees the artifact's `payload/node_modules` at `/node_modules` and nothing
  else of it (`rifty/*`, `payload/package.json`, the lock); `require('<lib>')`, `require.resolve`
  and `module.paths` from `/workspace/main.js` resolve into it as Node's do over the same tree.
- I3. Modes: over a writable template a change or deletion of a template path — by the guest or a
  host op — is seen by that sandbox's later runs and host ops and by no other sandbox; over a
  read-only one every call whose writes reach `/node_modules` (by the path it names or through an
  ancestor — a copy onto `/`, `rm -rf /`), from the guest (sync, callback, promise and stream
  forms) and from host ops, fails as Node v24.16.0 fails it on a read-only mount (code,
  syscall, path — `EROFS` where Linux returns it, the earlier error where Linux checks first, e.g.
  `EEXIST` for `mkdir` of an existing directory; oracle: `map.md` Open questions), and the template
  stays as it was — and so does the sandbox's state under the mount: a refusal comes before any
  change mark (probe G's read-only row and generated read-only sequences); whether a refused call
  writes its part outside the mount first is the oracle's (as Linux does).
- I4. Layer: a template is held once per consumer process and once per worker per identity; N
  sandboxes over it share that one copy and its index — an idle sandbox holds its difference and
  the entries it touched as references into that copy, never a copy of the template's bytes or a
  per-sandbox index of it, and nothing ever writes the shared bytes (their hash after the I11
  sequences over N sandboxes equals before); per run only the sandbox's state crosses to the worker
  and back — an untouched template directory or file is one row wherever it is, a changed
  directory lists its children (rows for the untouched ones), anything else carries its bytes;
  reads change nothing; `maxFsBytes`, `ERR_ISOLATE_HOST_SANDBOX_FULL` and `stateRefused:
  ERR_FS_SNAPSHOT_TOO_LARGE` count that state, never the template's bytes.
- I5. Cost. Templates: T1 (~1 MB, ~300 files) and T95 (23 654 files, 95 MB), generated
  deterministically by the carrier (fixed names, sizes and bytes — not the pnpm store), plus the
  four-library artifact. Structural, by unit tests: a host op (`writeFile`, `readFile`, `remove`,
  `list`, the cap check included) reads the template index only to materialize the directories it
  must see — the not yet materialized ancestors of its path, `dir` for `list(dir)`, the removed
  directory for a non-recursive `remove`, both trees of a recursive copy — exactly their children,
  counted, never a walk of the template — in all, a host op reads at most the entries of the
  template directories touched since the sandbox's last run plus the rows of its marked ones, and
  an idle sandbox holds at most c × those entries beyond its own state (c grows with path length:
  ≈0.5 KiB on the consumer's template, measured and published with the path lengths it holds;
  probe W: 0.49 on the four-library one, 0.47–0.66 over the sweep) — the ceiling, the
  touched-entries bound of the Outcome; a run boundary resets what only reading touched (probe W:
  3 KiB after the whole walk); the cap check counts the state by entering only marked directories
  (counted), so touching the whole template does not make a `/workspace` write dearer (probe W,
  repeated on one sandbox: 0.0025 ms fresh and after the whole walk, cap units unchanged);
  a warm `exec`'s request frame carries the encoded state (own entries + reference rows) and
  nothing of the template's bytes (frame bytes counted), the template travels to a worker once per identity (frames
  counted, cold and warm); the consumer's buffers for a run are those encodings and their decode,
  never a copy of the template's buffer or index (the codec's inputs and outputs counted). Measured
  on landed code and published in the README for T1, T95 and the four-library artifact
  (`scripts/measure.mjs`) as a sweep — template bytes × entries × directory width × depth, host
  `writeFile` / `readFile` / `list` / `remove` and the next `exec`'s wire, at `/workspace` and at
  template directories of depth 0–2 — each claim «does not grow» a row with a last/first ratio ≈ 1, each other
  slope named in the README (probe W's shape): host-op medians (an op timed repeated, apart
  from a first op right after a walk), idle memory per sandbox (per template point in a fresh
  process), the consumer's peak memory per
  run, a warm `exec`'s latency and isolate memory (the smallest passing `memoryLimitMb`, bisection
  in 4 MiB steps). An empty sandbox over T95 and over the
  four-library artifact runs with the default `maxFsBytes` and `memoryLimitMb`.
- I6. Changed paths: `exec`'s result names exactly the paths the run created, changed (kind or
  bytes differ; times alone are not a change) or deleted (a deleted directory once, its contents
  implied), template paths included, with their sizes — equal to a walk of live Node's tree before
  and after the same run (probe S's comparison).
- I7. The end state: a guest that breaks its own runtime (replaced intrinsics) cannot leave a tree
  its file operations did not produce while its run reads as success — it gets the tree its
  operations produced or `stateRefused` with the state of before (live-sandbox I1).
- I8. Deferred, loud: `snapshot()` and `createSandbox({ snapshot })` over a template throw
  `NotImplementedError('isolate-host.sandbox-template-snapshot')` + compat ❌; sandboxes without a
  template keep ADR-0567 v1 snapshots unchanged.
- I9. Unchanged guarantees: `isolate-host-live-sandbox` I1–I8 hold for a sandbox over a template
  (a killed run rolls back its difference and its template changes; destroy, ordering, limits,
  trust) — its I9 (snapshot round trip) is I8's deferred gap here — and `runCode` does not change.
- I10. Documented route: the README builds the template from `package.json` + lock with
  `produceDependencySnapshot` run in plain Node (the published `@riftydev/workbench`), passes it to
  `createSandbox`, and requires each of the four libraries from a sandbox run — each `require`
  succeeding, proven by the carrier on that artifact.
- I11. Sequences, generated: a seeded generator of `mkdir`, write, `rm` (recursive or not, forced
  or not), `rename`, `cpSync`, `copyFileSync`, `utimes`, read, `readdir` and `stat` sequences over
  a small template and new paths runs each sequence on the layered FS and on rifty's FS without a
  template holding the same files: every `FsSync` call's whole returned value (all of `stat` but
  `ino`) and the tree after the state is carried over the wire
  and rebuilt on a fresh view are equal, by the guest (rifty `fs` in a fresh isolate) and by host
  ops, from one run to the next; and where rifty's FS without a template agrees with live `node`
  v24.16.0 over a real directory, so does the layered one. The layer's acceptance is the first
  equality, in every generated sequence (100 %); agreement with Node is the base FS's property, its
  gaps tracked by `runtime-js/fs-generated-sequence-divergences-from-node`, the share compared
  published with each run (probe G on macOS: 1 288 / 3 000; a sequence Node itself aborts on,
  `cpSync` of a directory onto a file, counted apart, not compared); map item 2 runs the oracle on
  Linux too. A
  failure prints its seed and a minimized sequence. Named rows stay as regressions: remove → write the same path, remove a
  directory → write a child, `rmdir` + `mkdir`, a template directory renamed then recreated, a
  template file turned into a directory and back, B → A after A → C, a rename onto an existing
  template file, a recursive copy merging into a template directory, a recursive copy into a
  template directory failing midway on a kind conflict, `utimes`, a same-bytes
  overwrite, `EISDIR`/`EEXIST`/`ENOTEMPTY`, host → run → host. Also per generated sequence: a
  rebuild from the wire at a seeded point (a run boundary) changes no later result; the cap's count
  equals an independent count of the wire; the sequence's reads alone (and a read of every
  template file) leave the state a fresh sandbox's.

## Alternatives

- **full** (today, a hand-laid `node_modules` in the state): rejected — requirements §2–3 (snapshot
  ~96 MB, per-run cost linear in the template).
- **views** (F1a), **lazy** (F1b), **worker** (F1c): §Forks, measured above.
- **Shared template memory across isolates** (one `SharedArrayBuffer` mapped into each isolate):
  not built — the guest that breaks its own rifty reaches the buffer and writes into every other
  sandbox's template (ADR-0568 I7); the index build stays linear in the template (`views` ~90 ms).
- **Prebundling the libraries into one script** (requirements 2026-11-17 «esbuild в один скрипт»):
  rejected — `require` would not resolve into the artifact's files (scenario step 3), and every
  library change is a rifty build.
- **A′ (a live isolate per agent run, restore once)**: still not chosen — it would save the
  per-run template copy and index (`layered`, T95: restore 39–40 ms, isolate floor 99–103 vs 19
  MiB without a template), but its reasons in ADR-0568 (a fresh
  realm per run — I2, an idempotent rerun of a lost worker's call, no slot pinned by an idle
  sandbox) do not depend on the template.

## Consequences

- Memory: the consumer holds one copy of each template (buffer + index); each worker that served it
  holds one more; each run in flight holds one more inside its isolate (buffer + index, its touched
  entries materialized). Peak ≈ (1 + workers +
  concurrent runs) × the template's materialized size; a worker's idle watermark and RSS ceiling
  include its held templates, else an idle worker holding a ~90 MB template sits at the 256 MiB
  retire line.
- A template arriving at a worker is decoded on its main thread, which every slot's host calls
  share: a delay for its neighbours (ADR-0563 §7 class), bounded by the template's size.
- A run pays the template in its isolate: one copy and the index build, linear in the template's
  entries and bytes (the capture visits only what the run touched) (ADR-0568 Consequences' fork, brought back and answered by the
  user 2026-11-25). The wire, the consumer's per-run memory and host ops carry the sandbox's own
  nodes and reference rows only.
- A rename of a template directory moves its marker: no subtree copy, no bytes (the ceiling of the
  existence-derived draft is gone); its parent becomes explicit, so the rename carries a row per
  sibling (the touched-entries bound below).
- **Open dependency (user fork, goal map) — the touched-entries bound.** A template directory is
  materialized whole on first touch and a marked directory is explicit and opaque, so a host op's
  cost and an idle sandbox's memory are bounded by the entries of the template directories touched
  since the sandbox's last run plus those of every template directory marked since its creation:
  touching a directory (its first read, `list` or `stat`; a write, removal, rename or copy in it)
  touches all its entries; any mutating call into one marks it, a failed one included (a read-only
  refusal marks nothing, §3), and a mark persists through runs; the ceiling is the whole index;
  never the bytes. A marked directory carries a row per entry on the wire and in the cap (384 + 8 ×
  path length + 80 × depth units per row, ADR-0567 §7). A run boundary resets what only reading
  touched: the sandbox rebuilt from its wire holds a fresh one's memory. Probe W, 10 → 5 000
  packages: first `list` 0.014 → 6.0 ms, a write in a package 0.022 → 7.2 ms / 10 → 5 000 rows, idle
  after one listing 10 → 3 079 KiB, after a walk of the whole template 39 → 17 983 KiB, 3 KiB after
  a run boundary at every width (≈0.5 KiB per touched entry, growing with path length: 0.47–0.66
  over the sweep); the four-library template (8 793 entries, `/node_modules` 180 wide): first touch
  ~0.2 ms, a write in `pdf-lib` 0.27 ms, 189 rows, 147 386 cap units (0.2 % of 64 MiB); the ceiling
  — a walk of everything — 32 ms and 4 290 KiB per idle sandbox (3 KiB after a run boundary), the
  cap unchanged. Bytes are flat on every scenario; `/workspace` ops touching no template directory
  are flat at every width, fresh or after the whole walk (repeated on one sandbox: a write
  0.0025–0.003 ms, a no-op `mkdir` 0.0003–0.0004 ms).
  Requirements §3 ask constant costs between ~1 MB and ~95 MB templates and an idle memory without
  the template: a narrowing until the user accepts it, or a redesign (a directory delta +
  per-entry lazy lookup) replaces it.
- Per-call overhead of the layered class in a run (probe F, two runs, load 3.1–4.9): +16…+39 ms
  on the four libraries' generators, four at once +8…+32 ms (like for like: the longest measured
  phase in both arms) — inside the F1 return condition; map item 5 re-measures it on landed code.
- The state cap is counted over the state by §2's walk: a host write in `/workspace` costs O(the
  write + the state) — T95 0.02 ms, the same after the host listed the whole template (probe H,
  equal own files); N writes in a row cost O(N × the state); a state holding a changed template
  directory carries its entries (above). After the host touched the whole template a `/workspace`
  write costs the same (probe W, four-library template, repeated on one sandbox: 0.0025 ms fresh
  and after the walk, cap units unchanged).
- `runCode` unchanged.
- Overlap with PR #437 (open, the user's track: every guest's FS sync-only): a template run installs
  `LayeredFsSync` as the realm's only FS surface (§3), the same move for template runs; whichever
  lands second rebases. No async `Vfs` stays beside it, so read-only mode has no unguarded surface.
- Not the user's words (agent decisions, probed where noted): identity (§4); the packages' source
  (§1); writable as the default; `LayeredFsSync`, its node-identity rule (untouched = one row) and
  its place in `@riftydev/vfs` (§2, probed: G generated sequences, S named rows, H host-op cost, L/F
  per-run cost); the rows beside a v1 blob and their validation (§5); the isolate rule and the restore refusal for a template that does not fit (§6, not
  probed); the definition of `changed` (§7, probed in S); the binary frame; the worker cache
  policy; the read-only refusal table (its oracle: goal I3 / `map.md`, not probed).

## The user's words

Moved verbatim from the backlog item `isolate-host-sandbox-template-layer` (deleted with PR #517, its work done).

User, 2026-11-25, on the lifecycle fork: «Как будто можно начать с самого простого и дальше
оптимизировать. Что в данном случае будет самым простым?»; «ок» to starting with «библиотеки =
файлы песочницы» while «слой шаблона и живой изолят уходят в backlog следующими ступенями»; the
accepted description named what is deferred: «своё требование §3 „стоимость не зависит от размера
шаблона"» (ADR-0568 Corrections 2026-11-25). The contract the template goal publishes stays; this step only
lowers its numbers (ADR-0568 Corrections 2026-11-25, «contract stability»).

The layer's bound — owner: user, answered 2026-11-29 (below); asked 2026-11-25 by the manager,
unanswered then when the user chose the simple start: a host op's cost and an idle sandbox's memory are bounded by the entries of
the template directories touched since the sandbox's last run plus those of every template
directory marked since its creation (touching a directory — first read, `list`, `stat`, a write,
removal, rename or copy in it — touches all its entries; a mutating call marks it, a failed one
too, a read-only refusal not; a mark persists through runs; a run boundary resets what only reading
touched); ceiling the whole index (≈0.5 KiB idle per entry, growing with path length:
four-library template 8 793 entries, a whole walk 32 ms and 4 290 KiB per idle sandbox, 3 KiB after
a run boundary; 35 001 synthetic entries 127 ms / 17 983 KiB); never by bytes; a marked directory
carries a row per entry on the wire and in the cap (384 + 8 × path length + 80 × depth units; a
write in `pdf-lib` 189 rows, 0.2 % of the 64 MiB cap) (probe W). Options as asked: (1) accept as a
declared narrowing of §3 + an item with trigger «touched + marked entries above N or idle memory
per sandbox above M»; (2) redesign — a directory delta (`lazy(O)` + changed children + removed
names) with per-entry lazy lookup, checked by probe G's generator and mutants before it lands.

Answer, user 2026-11-29 (manager session), on the manager's «Слой шаблона — принять ограничение или
переделать. Со слоем цена растёт с числом записей в папках шаблона, которых коснулась песочница.
Потолок для четырёх библиотек — 32 мс и 4,3 МБ на песочницу против 88 МБ сегодня. Рекомендую принять;
окончательно разумно решать после таблицы Linux x64.» — «ок» (on the last clause the user also wrote
«и вот тут напомни, что мы меряем и зачем» — a request to the manager, not a decision). The
manager's reading: option (1) accepted — the bound as a declared narrowing of requirements §3, with
the trigger item; whether the layer is the first step of the «resources» theme is decided after the
Linux x64 cost table (thread on branch `t3/isolate-linux-x64-cost-table`). The agent's note: the
trigger item's N and M come from the layer's own measurements, so it is filed with the layer's PR.

Answer, user 2026-11-29 (manager session), on the manager's «Порядок кандидатов не изменился: слой
шаблона первым» (said after the re-measured Linux x64 numbers, PR #500): «ок, согласен». The
manager's reading: the layer is the first step of the «resources» theme; ADR-0572 moves from
Proposed to Accepted on that word.

### Open for the user (not from that item)

The manager carried them (2026-12-01):

1. The touched-entries bound at the delivered numbers (`distribution/isolate-host-template-layer-touched-entries`).
2. `maxFsBytes` as main's contract instead of the layer draft's I4 (Corrections 2026-12-01, round 1).

The third, `exec` `args` near the memory limit, has its place in `distribution/isolate-host-exec-args-near-memory-limit`.

Answer, user 2026-12-09, «вроде ок», to the manager's (2026-12-09, verbatim, its list on one line): «❓ Три старых ответа всё ещё не записаны; по каждому рекомендую принять как есть, «ок» закрывает все три: обход тронутых файлов шаблона стоит 37–43 мс и 3,7 МиБ на песочницу; `maxFsBytes` считает шаблон так же, как до слоя; `exec` с аргументами около 120 МиБ у самого лимита памяти чаще теряет воркер.» The manager's reading: all three accepted as declared ceilings at the measured numbers; nothing built for them now.

## Corrections

- 2026-11-30 — §1 «counted in its RSS ceiling and idle watermark», Consequences «a worker's idle watermark and RSS ceiling include its held templates, else an idle worker holding a ~90 MB template sits at the 256 MiB retire line»: decided. Every RSS read is judged as RSS − H, H the bytes of the templates the worker holds (exact: counted as each pack becomes whole); the ceiling is B + 3 × A on that, the retire line 256 MiB on it, B's definition unchanged; so one worker stays below 256 MiB + H + 3 × (A + R) + Q + S. The isolate's copy of a template is not H: it is a run's own, gone with its isolate, and the judgement is taken after the last isolate of the worker is disposed (a run that unwound disposes its isolate first). Logged on this code, the retire frame suppressed, one worker, 50 runs (20 empty, 15 pdf, 15 xlsx; load ~3.5–4.5, not repeated on a quiet machine): judged before the dispose, own RSS is over the line in 45 of 50 (median 300 MiB); after it, 10 of 50 (median 209 MiB, unchanged from +5 to +400 ms after the exit frame — it is the copy that returns, not a slow OS), all 10 of them xlsx runs from the sixth on, two of them a read 100 MiB high straight after `dispose`. Longer series, one worker per series: an empty run over the template reaches a plateau of 182 MiB by run ~50 (120 runs); `runCode` and a sandbox without a template grow the same way from 114 to 137 on main, so the curve is not the layer's; pdf reaches 255 in 48 runs, xlsx 281 in 40. So a worker retires about never over empty runs, around 50 pdf runs, every ~15 xlsx runs (each costs one cold compile, ~110–140 ms); today's order retired every run. The pack is never released before the worker's end: a consumer registering many templates grows H by each (the registry keeps every one for the process's life, as before).
- 2026-12-01 — §1, §5 on the landed wire (PR #504 put a request's bytes before its line): a template reaches a worker as a `bytes` line, the pack and a `template` line naming it, before the first run over it; the reader refuses bytes before any other request and a `template` line without them, and the worker holds a pack by its key. Deferred, not delivered by this step: the read-only mode (§3), the `changes` result (§7), the capture outside the guest's realm (§9): each its own backlog item; the package list (§1) stays with `epics/isolate-host-agent-tools`. §6 «needs `memoryLimitMb` ≥ …»: the default stays max(256, 3 × (`maxFsBytes` + the template's files as the sandbox's own) + 32 MiB) (≈ 503 MiB for the four libraries); one run of them passes at 96–108 MiB. Frequency of the retire line (§1, the entry above): on linux-x64 at load ≤ 3 one worker serves 120 empty runs, 120 pdf runs took 1 and 2 (the second from run 103), 80 xlsx runs 2 workers in each of four series (the second from run 9, 71, 54 and 17): supersedes the entry above's «around 50 pdf runs, every ~15 xlsx runs». `runCode`'s floor rises 9 → 10 MiB (22 KB of guest source: main had 8–16 KiB of text left at 9; the names' step of `perf/isolate-guest-bundle-minify-whitespace` not separated) and `exec`'s 11 → 12 (cause not established). Numbers: `docs/backlog/distribution/reference/isolate-host-template-layer/`.
- 2026-12-01 — outside review of PR #517, round 1 (four regressions against main, invisible to probe G's generator: no `/` in its paths, no cap, no undone call). §2 «a directory with origin O not marked changed», «A call failing midway … leaves marks over a superset of what it wrote; an extra mark only makes a directory explicit», Consequences «any mutating call into one marks it, a failed one included … and a mark persists through runs»: superseded. «Origins and marks belong to their node» holds in the code now (it kept them by path and followed renames): a directory node, a file's bytes by reference, so `rm`, `rename` and a copy keep no books (B1: `rm /` left the records behind; N1: they walked the subtree), and untouched is judged on what is there — a directory with its origin's times whose children are the origin's, each untouched; a mark only says where to look, so a refused, failed or undone call leaves nothing (B2, N2). §6 and I4 «never the template's bytes», Consequences «in the cap (384 + 8 × path length + 80 × depth units per row)»: superseded — the agent's reading, not the user's word, on ADR-0568 Corrections 2026-11-25 «Contract stability» (a layer «may count» removed template files, it need not). For a consumer `maxFsBytes` is what it was on main: the count is the codec's budget of the same tree without a template (a row weighs what it stands for; the index holds each directory's weight), so every call is accepted or refused as by a sandbox holding the same files. The review's table, equal on main and here in every row: cap 16 MiB over a 20 MiB template, 15 files of 1 MiB fit, 35 after the template is removed, 20 template files replaced 1:1 fit, a run that removes it and writes 30 MiB is kept. The state is written in place, one buffer (B3: the blob was built beside it). The reader decodes nothing it has not counted: a path's units before its text, an origin no longer than the template's longest path, each row as what it stands for, the blob within what is left (B4); rows are placed by name, a node at a time, never through a map keyed by whole guest paths. A run boundary, a killed run's included, lets go of what was only read (S5). `fs.createReadStream` is as without a template, a gap (S4). Carriers: the generator widened (`/`, refused, failing and undone calls, restamped directories), its count against the oracle's own budget after every call, and the same through the public API at and over the cap (`template-generated.test.ts`). §1 frequency: at 8 pdf at once a worker retires over 256 MiB (own RSS 258–284 at the frame) after 21 of 32 rounds of four (the review: 24 of 32); xlsx alone has reached RSS 328 over 130 runs and 4 workers (the review): the plateau is open (`distribution/isolate-host-worker-retires-after-each-template-run`).
- 2026-12-01 — outside review of PR #517, round 2. A state the reader accepted could be one the writer refused: the index's `slack` (what the wire's bytes and charges exceed the count by: a row's names over what it stands for) counts each template entry once, and a guest's own `slice` and clock can hold one template file's bytes at many places, a row each (R1). Now one row a template entry, by construction in the writer (a second place carries the bytes) and refused by the reader, so bytes + charges ≤ count + slack always and what is accepted is written. Judging a dirty directory and building the pack have no recursion (R2: a template of 12 000 levels, as before the layer).
- 2026-12-01 — after the merge of PR #517. Consequences «map item 5 re-measures it on landed code»: the per-call share of the layered class was not re-measured by itself, only whole `exec`s (`distribution/isolate-host-sandbox-template-lazy-read`). «Every call is accepted or refused as by a sandbox holding the same files» and R2's «12 000 levels, as before the layer» have one known exception, an `exec` over a template of 12 000 levels: RESTORE here, CAPTURE before (reference README `isolate-host-template-layer`, Known differences).
- 2026-12-03 — §1 Corrections 2026-11-30 «the judgement is taken after the last isolate of the worker is disposed»: not so on every read. isolated-vm 7.0.2 `dispose()` drops the holder's reference; the isolate (its heap, the run's template copy) is freed by whoever drops the last one — the pool thread that ran its last task, if not yet done (`IsolatedScheduler::SendWake`, `~IsolateEnvironment`); `isDisposed` is true at once, and no JS API signals the free (`IsolateDisposeWait::Join` is native only). Inferred from one diagnostic CI run (linux-x64, PR #524, run 47153596907), not from the old failing runs (they carry no RSS): retirements at own RSS 268–288 MiB, 96–119 over the run before; reads 66–75 MiB lower 2.9–5.8 ms after the judgement; one worker over docx + exceljs held 190–192 MiB from run ~10 to ~25. Now a read over 256 MiB right after the worker's last isolate ended (its run, or its heap limit: the late free plausibly applies there too) is re-read for up to 100 ms — a guess, not a measured bound; no free later than 5.8 ms seen, linux-x64 CI, one run — after the run's frames, no request read meanwhile; over the line then, or freed later, it retires as before, now after `gone` (ADR-0563 Corrections 2026-12-03: what the next call pays). Other samples are judged as before; only the idle sample waits for the re-read (the busy watchdog keeps judging). The race is carried by `tests/retire-after-dispose.test.ts` (supplied RSS reads); the real-process `sandbox-template-layer` test is no RED for it (green on the old code without load). Open (`distribution/isolate-host-worker-retires-after-each-template-run`): a native completion signal; the template copy detached in the guest before dispose.
- 2026-12-21 — the manager's decision (isolate-host track, by delegation, reversible; the user has not spoken): the guest loader's analysis of template modules is computed once, with the template, not in every `exec`. §1 «the consumer decodes the artifact» gains: per template `.js` / `.cjs` file the codec runs runtime-js `analyzeModule`, what the guest's loader computes from those bytes — a type-less `.js`'s syntax verdict; for CommonJS the helper names and the routing pass's edits (`import()`, `Function`, `eval`; one pass since main's ADR-0641, merged 2026-12-24), the function-body check passed. Pack v3 carries it per file (compact JSON in the data area; the state format stays v2). In the isolate the index keys records by the file's bytes view; a read hands the loader a copy (`copyOnReadFs`, ADR-0626, main's #994), so the guest looks a record up by the store's own view at the read's real path, in the read's step (no code between: guest code that runs later in that resolution — rifty's scope walk calls a replaced `Map.prototype.get` — and moves a template file onto the path lends the text read no record), and hands that view to the index alone; the loader takes a record only for that text unchanged (no twin); a touched, replaced or new file, and a text a hook hands `_compile`, are analysed as before. A record exists only if analysis and check passed: a module whose analysis or check throws has none, so its error is the loader's own. V8 compiles a recorded module once, not three times: no detect compile (verdict known), no body check (passed at build; its verdict does not depend on the filename, the `sourceURL` comment, for a filename without a line terminator; one with is checked again); the factory's indirect eval stays, so SyntaxError text, stack positions and `toString` come from it as before. The index is read in one walk: the writer writes entries in path order, the reader sorts nothing. Gain, paired with main `9fc8581bd` (the merged tree: after its ADR-0641 and #994; one hold, light probe, load1 1.2–4.1, n 40 warm calls per row per build, 2026-12-24): a warm `exec`'s `require` of pdf-lib / exceljs / docx / pptxgenjs 182 / 539 / 152 / 149 → 109 / 328 / 38 / 53 ms (Node's fresh process: 74 / 196 / 23 / 29), its e2e 318 / 672 / 287 / 283 → 243 / 460 / 171 / 186, the document rows 337 / 718 / 317 / 334 → 266 / 501 / 205 / 243; a process's first `exec` (pdf, new worker) 653 → 586, 4 `exec`s at once 838 → 636 wall (n 30 processes); against main `e8016fffe` before ADR-0641 (2026-12-21, n 36): `require` 263 / 690 / 211 / 205 → 94 / 276 / 38 / 48; of it the skipped compiles 10–52 ms (paired apart), the one-walk index 2–8 ms. Price: the template build, on the consumer's event loop, synchronously in `registerTemplate` / the first `createSandbox({ template: bytes })`, once per artifact per process: 0.63 → 3.5 s for the four libraries (median of 30 processes, 2026-12-24; 0.55 → 4.2 s of 8 on 2026-12-21; the analysis alone 2.3–2.9 s, n 3, 2026-12-24 (3.0–3.9 s on 2026-12-21), load ~3; README §Sandbox template, Intake: «about 5 s», watched by `measure-edges`); the pack +416 934 B (+0.5 %, 87 709 612 → 88 126 546; es-abstract 237 KB, exceljs 34, pdf-lib 19, docx 2.8, pptxgenjs 1.3, `pack-cost.mjs`, 2026-12-24: main's one routing pass edits fewer sites; +713 594 before it); `dist/codec.js` 107 → 360 KB (it bundles the loader's analysis, via `@riftydev/runtime-js/internal`; `build-runtime.mjs` keeps io's module inits, which io's `sideEffects: false` lets esbuild drop, `primordials`'s among them). Trust (ADR-0557): a record is what the guest's own loader computes from bytes the guest can read, derived by the consumer from its own CI artifact (trusted input, §Intake). Read in the guest's realm it gives the guest nothing new: it only shapes how a template module compiles in the guest's own isolate, which guest code can do itself (`eval`, `Module.prototype._compile`), and carries no host capability. It is found by the identity of the index's bytes view; a guest read returns a copy, never that view, and template bytes are never written in place (a range write copies), so a record never meets another text. The reader uses intrinsics captured at load: a guest replacing `String.fromCharCode`, `WeakMap.prototype.get` or `Array.prototype.push`, or defining an index accessor on `Array.prototype`, changes no record read (Node prints the same for those programs; review 2026-12-21: the record is decoded a unit at a time and its edits defined, not assigned). The recorded and the live path are equal by design, so a lookup that silently misses shows in no behavioural row: the guest counts its lookups (`records`: hits, misses; on the guest contract beside `status`), an observation only — nothing decides on it, a guest that corrupts it changes a test's reading and nothing else. Carriers: `packages/isolate-host/tests/template-analysis.test.ts` (each of the 4 543 packed records equals the live computation; the built guest over the real pack behind `copyOnReadFs`: every module the four libraries load from an untouched template file a hit — 802 hits, 17 misses: JSON, two `require.mjs` — one reached through a link a hit (+1: `require.resolve` reads the file too), one the guest rewrote a miss, a template file moved onto the module mid-resolution a miss; the 800 modules the libraries load all have one; a replaced file; replaced intrinsics; an index accessor on `Array.prototype`), `packages/runtime-js/src/module-loader/precomputed-analysis.test.ts`; product mutants red there: a lookup by the copied view (#994's read) or through the mirror, an index over another copy of the pack, a link's path for the real one, a lookup kept by path, a lookup after the scope walk, a record taken by path for a rewritten file, a corrupt record, another entry's record, edits dropped, helpers swapped, a record taken for another text or for a twin's, a filename with a line break not checked again, analysed without the BOM, a polluted `Object.prototype` (`edits`, `analysis`, the `precomputedAnalysis` option), a pack not in path order (`template-layer.test.ts`); a range write in place (`packages/vfs/src/fs-sync-range.test.ts`); the codec built without io's inits (`template-analysis.test.ts`) or the notices link (`check:third-party-notices`). Numbers: `docs/backlog/distribution/reference/isolate-host-exec-phase-breakdown/`. The pause, put to the user — the manager's question (2026-12-24, verbatim): «Пауза при регистрации шаблона (#993). Первая регистрация занимает около 4–5 с вместо 0,55 с, основной поток сервиса это время стоит. Один раз на шаблон на процесс. — Принять и вынести из основного потока следующим шагом (рекомендую). — Не сливать #993, пока не вынесено. «Ок» — принять.» The user (2026-12-24, verbatim, an answer to four questions): «ок по всем четырём вопросам. Только учти есть еще тред isotape - это собственная более быстрая прослойка между нодой и v8. Так что оптимизируй только то, что касается внутренностей rifty, там где замедляет isolates-vm не трогай пока». The manager's reading: accepted as declared in the README; moving the analysis off the consumer's main thread is the next step (backlog `distribution/isolate-host-template-analysis-off-main-thread`).
- 2026-12-24 — with ADR-0636 a record's edits are also the async context rewrite's wraps, so the pack is v4; a v3 pack is refused, as a module compiled from its record would lose its store after an `await`. `applyEdits` renders record and live analysis alike, its lists built apart from `Array.prototype`. The codec is built with io's context cell private (`RIFTY_REWRITES_ONLY`): the consumer's global object stays as it was, a frozen one too. Carriers: `packages/isolate-host/tests/template-async-context.test.ts` (against live Node: stores, a mark of the module's own, stack columns; the consumer's globals), `template-layer.test.ts` (v3 refused).
- 2026-12-21 — §9 («Capture outside the guest realm ... the state is still taken in the guest's realm»): closed by ADR-0626 — `LayeredFsSync` and `template-layer-encode.ts` run end-state capture solely through load-time primordials over private closure state (`tools/checks/primordials-only.mjs`) with sealed errors across `isolated-vm`.
- 2026-12-24 — the agent's choice under the manager's brief (isolate-host track, by delegation, reversible; the user's words: Corrections 2026-12-21, «оптимизируй только то, что касается внутренностей rifty»): the decode of Corrections 2026-12-21 «on the consumer's event loop, synchronously» leaves the event loop. `registerTemplate` / the first `createSandbox({ template: bytes })` hand the artifact's bytes (transferred) to a `worker_threads` worker of the consumer's process, one per decode, terminated at its answer (a preload's handle in it holds nothing): untar, the tree, the budget, each module's analysis, the pack (`template-decode.ts`, the old `decode` moved as it was) run there; the pack comes back transferred, not copied; the index stays on the loop (an object graph: it cannot cross threads), as do the artifact's sha256 and copy. A refusal is posted with its code and rejects with the same class, code and message. The worker gets `execArgv: []`: a worker refuses some of a process's options (`--input-type`: the fault rows' consumer, `node --input-type=module -e`, rejected every registration); V8's flags and `NODE_OPTIONS` still reach it (a preload there runs in the thread too; one that throws there, `process.chdir`, rejects the call with its error). Under `--permission` a template now needs `--allow-worker` (a sandbox without one: as before). No pool, queue, limit or knob: two artifacts at once decode on two threads, side by side, their memory adds up; the same bytes again cost a sha256 as before. Faults: the thread out of heap rejects `ERR_WORKER_OUT_OF_MEMORY` and the process lives on (on the loop it was a fatal OOM of the process); the thread failing outside the decode rejects with its own error, its read-only `stack` redefined bare (assigned, it threw a `TypeError` carrying this process's paths); `process.exit` mid-decode ends the thread with the process; a decode in flight holds the process as pending I/O does, nothing after it. Why not the others, measured on main `59b63ca6b`: slicing on the loop keeps all 3.9 s of its CPU there (the loop busy, every caller's latency paid); the pool's worker process would send 88 MB of pack over a pipe per worker and race guest runs. Found on the way: the pack holds the decode's own time on `/`, `/tmp`, `/workspace` (`Date.now()`), so two synchronous decodes differ in 12 bytes; byte identity is shown under one clock (a `NODE_OPTIONS` preload over `Date.now`, `tests/fixtures/fixed-clock/`): main's synchronous pack and this one, sha256 equal for the four libraries (88 126 700 B) and a small odd template. Measured once, unlocked (the machine lock held by another series), load ~3.5, Node 24.16.0, i5-13600KF WSL2, four libraries, main → here: longest event-loop gap 3 904 → 48 ms, registration wall 3 904 → 3 759 ms, the main thread's CPU over it 3 890 → 118 ms, peak RSS 585 → 565 MiB (71 before), the same bytes again 12 → 12 ms. Paired under the machine lock (`decode-pair.mjs`, main `8a317e5c0` vs this head merged with it `190ce0617`, ABBA, n 10 processes per build per case, load1 1.2–1.9, 2026-12-24), median [p10–p90]: the four libraries — longest event-loop gap 3 520 [3 493–3 531] → 37 [36–37] ms, wall 3 520 → 3 547 ms, the main thread's CPU 3 494 → 95 ms, peak RSS 568 → 623 [573–658] MiB (a second V8 heap and codec: the thread's); two such artifacts at once — gap 6 748 → 64 ms, wall 6 747 → 3 611 ms (side by side, not after each other), peak RSS 799 → 1 106 MiB (their memory adds up: no queue, by choice); the 12 000-level chain — gap 4 008 → 1 933 ms (its index, built on the loop: the pack's 276 MiB of paths read back; backlog `distribution/isolate-host-template-pack-quadratic-in-depth`), wall 4 008 → 4 011 ms, peak RSS 884 → 754 MiB. README §Sandbox template, Intake states them; `scripts/measure-edges.mjs` watches both gaps (now in ms). Raw: `docs/backlog/distribution/reference/isolate-host-exec-phase-breakdown/runs/decode-pair-190ce0617.txt`. Backlog `distribution/isolate-host-template-analysis-off-main-thread`: done, deleted. Proof in the blocking gate, no time threshold: timers fire while the four libraries decode, and the main thread's CPU over the registration stays under half of the same decode run on it (main: no turn, ratio ~1) (`tests/template-decode-thread.test.ts`).
- 2027-01-01 — the coordinator's decision (by delegation; task I06, PR #2233): Corrections 2026-12-24 «V8's flags and `NODE_OPTIONS` still reach it (a preload there runs in the thread too …)» is now V8's flags alone: the worker gets `NODE_OPTIONS` empty (`env`), so no preload runs in the decode thread. Two reasons, one after the other. (1) A registration now settles at the thread's `exit`, not at its answer: settled at the answer, `process.exit` right after two registrations at once met a thread in teardown and hung, 9 / 40 runs (0 / 40 at `exit`; the four libraries twice, Node 24.16.0). (2) A thread's `exit` waits for the native work pending in it, a preload's too: under dd-trace 6.32.0 (`--require`), its agent given by host name, the DNS silent, a registration took 10.1 s instead of 0.13 s (median of 10, a one-file template), and one whose preload opened a FIFO nobody writes to never settled. Preloads in this thread were a side effect of the worker's defaults written down, with no known consumer. With `NODE_OPTIONS` empty: 0.03 s in the dd-trace case, 0 / 40 hangs. V8's flags are the process's: the thread's heap limit is the same by `NODE_OPTIONS` and by the command line, as before, and so is where a decode runs out of heap (44–72 MiB, 5 runs each). On the thread's `error` the registration waits for its `exit`, and nothing ends the thread: Node does, with an interval or a nested Worker alive in it; `terminate()` there did not help against a pending pool operation or a blocking `exit` listener, only with `process.exit` replaced in the thread, which nothing does now (probes, Node 24.16.0). Under a debugger a registration waits for a client that keeps the thread from ending: one that asked Node to wait for it there (`NodeRuntime.notifyWhenWaitingForDisconnect`) and, told that Node waits (`NodeRuntime.waitingForDisconnect`), sends no `NodeWorker.detach` — does nothing, 0 / 10 settled, or closes its connection, 0 / 8; one that leaves the thread paused after its answer, 0 / 5. Settled at the answer, each of these registered and `process.exit` then hung. A client that detaches when told holds nothing: 77 / 77 settled (a WebSocket client of our own, `--inspect-wait`, a one-file template; VS Code and DevTools not tried). Rejected: no `terminate()` at the answer, the thread kept — about 350 MiB held per artifact of the four libraries; the thread ending by itself, settled at its answer — 12 / 40 hangs. «byte identity is shown under one clock (a `NODE_OPTIONS` preload over `Date.now`, …)»: the clock reaches the thread by one `import` ahead of the built worker in a copy of the package (`withThreadCode`, `tests/template-decode-thread.test.ts`). Carriers: the same file, «what of `NODE_OPTIONS` reaches the decode thread».
- 2027-01-01 — Corrections 2026-12-24, Faults «the thread out of heap rejects `ERR_WORKER_OUT_OF_MEMORY` and the process lives on»: not always, V8's fatal OOM in the thread can end the process. The user's decision, relayed by the audit coordinator (audit I02): narrow the promise, keep the mechanism. Cause of its `Reached heap limit`, by reading the source of Node v24.16.0 (V8 13.6), not shown by a run: the process's `--max-old-space-size` is the thread's old-generation limit, over a Worker's `maxOldGenerationSizeMb` (`deps/v8/src/heap/heap.cc` 4995–5000); a GC that leaves the old generation over the limit calls `Worker::NearHeapLimit` (`src/node_worker.cc` 274–295: the limit + 16 MiB, the thread asked to stop) and checks again at once, still over is the fatal OOM (`heap.cc` 1758–1766). Measured, Node 24.16.0, linux-x64: one 40 MiB module of small functions ends the process at 20 MiB, 43 of 43 runs, 30 of them on the CI runner (`pnpm exec vitest run packages/isolate-host/tests/template-decode-thread.test.ts -t 'declared ceiling'`), and is rejected at 44, 8 of 8 (the same module with the flag changed; a reading of this V8, not a promised bound); 40 MiB of comments or long strings register at 20. The other counts and how to repeat them: backlog `distribution/isolate-host-template-decode-oom-ends-process`. README and compat `isolate-host.md` say so (⚠️). That row red = measure again before the ⚠️ goes. Not taken: a Worker's `maxYoungGenerationSizeMb`, at 16 such a module still ends the process (the same backlog item); a decode in a process of its own stays that item's question.
- 2027-01-02 — pack v5 precomputed ESM transform plans (`template-pack.ts`, `template-decode.ts`, `template-records.ts`). Beside CJS/syntax analysis, `packEntries` resolves nearest `package.json` `"type"` (stopping at `node_modules` boundaries and the first `package.json`, memoized per directory) and runs `planEsmModule` (UTF-8 `encodeEsmPlanRecord` JSON, `markTopLevelAwaits = true`) for `.mjs`, `"type": "module"` `.js`, and type-less `.js` with detected `syntax === 'esm'`; parse/planning throws yield no plan so live load throws its own error. Pack v5 appends `(esmPlanOffset: u32, esmPlanBytes: u32)` per record, refuses v3/v4, validates all entry/analysis/ESM-plan ranges against `dataLen`, and rejects values past `0xffff_ffff` at pack time; `TemplateIndex.esmPlanBytes(bytes)` keys views by untouched template `Uint8Array` identity in a private `WeakMap`. In the guest, `readResolvedModule` queries `precomputed(bytes, filePath)` immediately after `vfs.readFileReal` for `.mjs`/`.cjs`/`.js` via load-captured `safeEndsWith` (zero guest-reachable code between read and lookup), attaches `esmPlan` only when `kind === 'esm' && source === compiled && !typescript`, and `template-records.ts` (enforced by `tools/checks/primordials-only.mjs`) lazily decodes UTF-8 (`fatal: true`) into frozen null-prototype records (`decodeEsmPlanBytes`). Both `import` and `require(esm)` consume precomputed plans via `cachedTransformEsm` when `markTopLevelAwaits === true`, falling back to live `transformEsm` on mutated bytes, twin substitutions, `registerHooks`, or decode failure. Intake cost: on the four-library artifact, decode wall rises ~2.0 → ~2.7 s (off-loop on the decode worker thread) and pack size +1.7 %; on ESM-heavy templates (`jose@6.3.1` + `nanoid@5.1.16`, 48 ESM modules), cold isolate `import` drops 49.0 → 20.5 ms (2.39× faster) with 100 % precomputed hits. Carriers: `packages/isolate-host/tests/template-esm-plans.test.ts`, `packages/isolate-guest/tests/template-records-decode.test.ts`, `packages/runtime-js/src/module-loader/precomputed-analysis.test.ts`.
