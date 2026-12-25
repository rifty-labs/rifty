# Where one warm sandbox `exec` over the four-library template spends its time

**Rerun** (any machine; Node v24.16.0 first on `PATH`, pnpm 11; macOS needs no `flock`, it runs unlocked):

```sh
git fetch origin t3/isolate-exec-phase-breakdown && git checkout t3/isolate-exec-phase-breakdown
docs/backlog/distribution/reference/isolate-host-exec-phase-breakdown/run.sh --n 30
```

`run.sh` = `pnpm install --frozen-lockfile`, `pnpm --dir packages/isolate-host run build`, the template artifact once
(`make-template.ts`, ~1.5 min, loopback registry, no network), then `probe.mjs` under `/tmp/rifty-heavy.lock` where
`flock` exists. Prints one table for people and one JSON block between `--- JSON ---` / `--- /JSON ---` (platform, CPU,
Node, isolated-vm, commit, `guest.js` sha, load at each block, n, every number below). Raw per-call events and
`result.json`: `$OUT/run-<stamp>/` (`OUT` default `$TMPDIR/exec-phase-breakdown`). ~15 min at n 30. Options:
`--levels plain,light,full`, `--cycles 2`, `--rows`, `--node-n`, `--max-load 20` (waits ≤ 15 min per block).
Paired A/B of two builds in one hold: `pair.mjs` (header).

**Measured here:** WSL2 (Linux x64 VM, i5-13600KF, 20 threads, 27 GiB), shared with other tracks; Node 24.16.0,
isolated-vm 7.0.2. Build: `origin/main` `a68b13edd`, `guest.js` 8 659 862 B sha256 `c78b82ac8eb0111d…` (the JSON
says `dirty`: an edit of `cjs.ts` was in the tree, not in this build — the sha is the build's). Libraries: pdf-lib
1.17.1, exceljs 4.4.0, docx 9.15.3, pptxgenjs 4.0.1 (`packages/isolate-host/package.json`). 2026-12-21, one hold of
`/tmp/rifty-heavy.lock`, load1 12.8 → 4.2 over the six blocks (plain, light, full ×2), Node reference after at
5.3/4.3. Raw output: `runs/base-a68b13edd.txt` (tables), `runs/base-a68b13edd.json.gz` (the JSON block).

## Results (n 30 per row per level; medians; shares = mean phase / mean e2e, so they add up)

**End to end** (consumer's `await sb.exec()`, warm calls), ms median [p10–p90]:

| row | plain (nothing hooked) | light | full | Node fresh process: require / its work / process wall |
|---|---:|---:|---:|---:|
| empty | 118 [111–283] | 119 [112–144] | 122 | — / — / 28 |
| `require('pdf-lib')` | 394 [375–421] | 399 | 406 | 74 [72–81] / — / 103 |
| `require('exceljs')` | 829 [801–925] | 870 | 873 | 196 [187–232] / — / 233 |
| `require('docx')` | 352 [338–451] | 354 | 359 | 23 [22–26] / — / 51 |
| `require('pptxgenjs')` | 335 [322–439] | 352 | 344 | 29 [27–32] / — / 58 |
| pdf (pdf-lib, `pdf.cjs`) | 409 [395–441] | 451 | 430 | 73 / 29 / 131 |
| xlsx (exceljs, `xlsx.cjs`) | 880 [848–955] | 910 | 923 | 183 / 31 / 242 |
| docx (docx, `docx.cjs`) | 380 [365–411] | 392 | 391 | 23 / 33 / 87 |
| pptx (pptxgenjs, `pptx.cjs`) | 394 [379–476] | 421 | 408 | 30 / 32 / 89 |

Node warm (`require.cache` emptied, same process; V8's own compilation cache may serve): pdf-lib 16, exceljs 35, docx
6.4, pptxgenjs 4.2 ms. The programs: generators of `packages/isolate-host/tests/fixtures/template` (the template
tests'); require rows a one-line file.

**Phases** (light level), ms median (share):

| phase | empty | req pdf-lib | req exceljs | req docx | req pptx | pdf | xlsx | docx | pptx |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 worker: `new Isolate` + context + bridge wiring | 2.8 (2%) | 2.5 | 2.7 | 2.9 | 2.8 | 2.8 | 2.8 | 2.6 | 2.8 |
| 2 guest bundle: compile (code cache) | 4.4 (4%) | 4.3 (1%) | 4.4 | 4.4 | 4.3 | 4.4 | 4.3 | 4.4 | 4.3 |
| 2 guest bundle: top-level run | 23 (19%) | 23 (5%) | 23 (3%) | 23 (6%) | 23 (7%) | 23 (5%) | 23 (3%) | 23 (5%) | 23 (5%) |
| 3 restoreLayered | 59 (51%) | 59 (20%) | 59 (9%) | 60 (19%) | 59 (20%) | 58 (22%) | 59 (9%) | 60 (23%) | 60 (22%) |
| 3 … copy in (pack + state; apply − guest time) | 40 (35%) | 40 (15%) | 40 (7%) | 42 (14%) | 41 (14%) | 40 (18%) | 40 (8%) | 41 (19%) | 41 (18%) |
| 3 … template index (`templateIndex`) | 16 (14%) | 16 | 16 | 17 | 16 | 17 | 16 | 16 | 17 |
| 3 … state decode | 2.0 | 2.0 | 2.0 | 2.0 | 2.0 | 2.0 | 2.0 | 3.0 | 3.0 |
| runtime per-run install (`setUp`) | 8.0 (6%) | 8.0 (2%) | 8.0 (1%) | 8.0 | 8.0 | 8.0 | 8.0 | 8.0 | 8.0 |
| program entry + main module load | 7.0 (6%) | 7.0 | 6.0 | 7.0 | 7.0 | 8.0 | 15 | 16 | 15 |
| **4 require of the library** (table below) | 0 | **278 (66%)** | **738 (84%)** | **236 (65%)** | **226 (63%)** | **283 (59%)** | **735 (78%)** | **224 (51%)** | **218 (48%)** |
| 5 program: top-level code | 0 | 0 | 0 | 0 | 0 | 1.0 | 7.0 | 30 (7%) | 4.0 |
| 5 program: async rest (its async work + event loop + drain) | 4.9 (4%) | 4.4 | 4.0 | 4.2 | 4.6 | 26 (5%) | 44 (5%) | 4.9 | 58 (14%) |
| 6 capture: `snapshot` (guest + copy out) | 0.9 | 0.9 | 0.9 | 0.9 | 0.9 | 1.1 | 1.3 | 1.4 | 1.7 |
| 7 `isolate.dispose()` | 4.7 (4%) | 5.1 (1%) | 5.2 | 5.3 | 5.0 | 4.9 | 5.4 | 4.9 | 6.7 |
| 7 consumer: encode + place + write; read + decode + commit | 0.4 | 0.4 | 0.4 | 0.4 | 0.4 | 0.5 | 0.5 | 0.5 | 0.8 |
| unattributed gaps (pipes, `jail.get`/`delete`, `status`, frames) | 2.6 (2%) | 2.6 (1%) | 2.6 | 2.5 (1%) | 3.1 (2%) | 3.6 (3%) | 2.4 (1%) | 2.6 (3%) | 2.7 (1%) |
| **unexplained** (gaps + async rest of a row with no async work) | 7.5 (6%) | 7.4 (2%) | 6.7 (1%) | 6.9 (2%) | 8.2 (3%) | 3.6 (3%) | 2.4 (1%) | 2.6 (3%) | 2.7 (1%) |
| **e2e, instrumented** | **119** | **399** | **870** | **354** | **352** | **451** | **910** | **392** | **421** |

Medians per call (a sum row is the median of its per-call sum). Every phase row: `runs/base-a68b13edd.txt`. State codec on both sides ≤ 0.3 ms, capture ≤ 1.7:
over the template layer the state is a few hundred bytes.

**Inside one `require(lib)`** (light), own ms median / calls:

| category | pdf-lib | exceljs | docx | pptxgenjs | what |
|---|---:|---:|---:|---:|---|
| acornFn | **120** / 158 | **287** / 656 | **76** / 1 | **83** / 67 | `rewriteCjsFunctionConstructorReferences`: acorn parse + walk (Function/eval routing) |
| acornImport | 7.5 / 158 | 12 / 656 | **104** / 1 | **66** / 67 | `rewriteDynamicImports`: acorn parse when the text holds `import` |
| v8check | 26 / 158 | 70 / 656 | 13 / 1 | 13 / 67 | `compileCjsFactory`'s first `new Function(params, source)` (syntax check) |
| detect | 24 / 158 | 63 / 658 | — | 12 / 67 | syntax detection of a type-less `.js`: a third V8 compile |
| v8compile | 15 / 158 | 49 / 656 | 8.0 / 1 | 9.0 / 67 | indirect eval of the wrapper: the factory in use |
| exec | 21 / 158 | 58 / 656 | 13 / 1 | 6.0 / 67 | module top-level code, own time (lazy compiles of its functions included) |
| resolve | 27 / 737 | 82 / 1 813 | 2.0 / 1 | 13 / 175 | `resolver.resolvePath` (full level: 11 / 39 / 1 / 5 + fs 21 / 59 / 1 / 10) |
| read | 23 / 173 | 51 / 660 | 16 / 1 | 16 / 67 | `readResolvedModule`: read, UTF-8 decode, scope, kind |
| loader | 15 / 1 068 | 60 / 3 125 | 0 / 3 | 7.0 / 309 | `executeCjs`, `compileCjsSource`, require's own time |
| helperNames, readResolved, builtin | 2.0 | 10 | 3.0 | 1.0 | |
| **total** | **278** | **738** | **236** | **226** | |
| module bytes read | 1 235 KiB | 2 739 KiB | 1 007 KiB | 933 KiB | |
| layered-FS calls (full) | 2 756 | 10 557 | 12 | 835 | |

**Compiled once or twice?** Three times for a type-less `.js` (pdf-lib, exceljs, pptxgenjs' `.cjs.js`): `detect`
(`parsesAsCommonJs`: `new Function` with a suffix that keeps it out of V8's eval cache), `v8check` (`cjs-factory.ts:52`,
the source alone as a function body — Node's `compileFunction` contract), `v8compile` (`cjs-factory.ts:55-59`, the
wrapper with rifty's helpers closed over, the one run). Twice for `.cjs` (docx). The second (`v8check`) costs
13–70 ms per library, the detect 12–63; Node compiles each module once. Acorn on top: once (`acornFn`) for most
modules, **twice** when the text holds the word `import` — on docx's 1 MB `index.cjs` (no `import()` in it) the second
parse is 104 ms of its 236.

**Library vs rifty:** the closest analogue of the library's own cost (`exec` + `v8compile`) is 36 / 107 / 21 / 15 ms;
Node fresh (its resolve, reads, one compile, run) 74 / 196 / 23 / 29. Rifty-only work (acorn ×1–2, detect, v8check,
helperNames) 180 / 438 / 196 / 175 ms = 65 / 59 / 83 / 77 % of the require.

## Reconciliation, remainder, tails

Phases are consecutive spans between events on one clock (CLOCK_MONOTONIC, both processes): per call they sum to the
call's e2e by construction. Not named by any operation: the gaps (2.4–3.6 ms) and, in the empty and require rows, the
async rest (4–5 ms: the runtime's drain + natural exit) → **unexplained 2.4–8.2 ms, ≤ 6 % on every row** (the
empty row's 6 % is the largest; shares by means, so tails count).
Document rows' async rest (26 / 44 / 58 ms for pdf / xlsx / pptx) is the program's async work and the event loop
together, not split.

Tails (light, warm calls): copy-in p90 / max 40–143 / 106–1 175 ms; the request's pipe wait p90 up to 21, max 101
(the worker's `settle()`: stdin paused ≤ 100 ms while RSS is over 256 MiB after a run, `child/main.ts`). Both sit
before a worker's retire: **16 retires over 612 template execs** (light + full, ≈ 1 per 38); the first exec on the new
worker is cold, +0.5–1 s (spawn, template admission, bundle compile 127–161 ms). Plain has no hooks to tell cold calls,
so its p90 includes them (empty 283).
Copy-in's tail is work, not waiting: in the 15 longest `restoreLayered` applies of 612 (216–1 385 ms) the isolate's CPU
equals the wall within 0.2 ms, so neither the machine's load nor the worker's retire path (14 of 15 are not a worker's
last call) stretches them; the copy and a GC inside it are not split (no GC marks; 14 of 15 in the first light cycle,
load1 6.7–17).

## Instrumentation and its cost

Product code untouched; nothing of it is patched on disk.

- `consumer.mjs` (one per level and cycle): public API only; wraps `child_process.spawn` (adds the worker preload),
  each worker's stdin write of a `run` line, a second frame parser on fd 3, and the codec's `writeLayeredState` /
  `decodeLayeredState` (load hook on `dist/codec.js`). None at level `plain`.
- `worker-preload.mjs` + `ivm-shim.mjs`: isolated-vm is frozen, so `dist/child.js`'s import of it resolves to a
  subclass + proxies passing the real object to every native call; times isolate, context, `set` / `get` /
  `delete`, bridge eval, compile, boot, each `apply` (restoreLayered, runFile, status, snapshot), `dispose`, frame
  writes; isolate CPU / wall per span.
- `instrument.mjs` (`light`, `full`): the worker's read of `guest.js` returns it with text patches, each asserted to
  match exactly once (a moved site fails loudly): 8 functions wrapped (`readResolvedModule`, `detectJavaScriptKind`,
  `cjsHelperNames`, `rewriteDynamicImports`, `rewriteCjsFunctionConstructorReferences`, `compileCjsFactory`,
  `compileCjsSource`, `executeCjs`, `runNodeEntry2`), 3 phases (`restoreLayered`, `setUp`, `snapshot`), 5 sites (the
  `v8check` line, the factory call, guest `require`'s resolve / builtin / read, read bytes, restoreLayered's index /
  decode). `full` also wraps every method of the run's layered FS. Exclusive time per root (the outermost
  `require` from guest code) × category; record read once before capture (0.2 ms, its own row).
  Main since ADR-0641: its routing pass `rewriteCjsSource` (head: `cjsRoutingEdits`) → `acornFn`, `new HostFunction`'s
  check → `v8check`, the require site under either bundle name of `from`.
  On a build of this branch the same patches find the renamed sites (`functionConstructorEdits` → `acornFn`,
  `assertCjsFunctionBody` → `v8check`, the old or new `restoreLayered` text) and also wrap `analysisOf` (a record's
  decode → `record`); a site absent from the build (main has no record) is skipped, a present one still asserted once.
- **Clock:** the isolate's own `Date.now()` (≈ 60 ns). A sync host callback (1.35 µs idle) was tried first: under
  load 18 a `require('pdf-lib')` showed runFile 916 ms wall at 452 ms isolate CPU — each crossing waits for the
  worker's main thread to wake. Whole ms are unbiased per span (a span's start phase in the ms is uniform): totals over
  hundreds of spans and 30 runs hold; a single short span does not. Copy-in and copy-out are host spans minus the
  guest's own time, never a guest mark against a host clock.
- **Cost:** e2e light − plain +1 … +11 % (median of different calls: pdf +43 ms, p10 407 vs 395), full +2 … +5 %;
  isolate CPU ≈ wall in runFile (pdf 322 / 322, xlsx 799 / 809): no waiting inside.
- **Fixed 2026-12-24** (found by a macOS arm64 run of #993's head, the manager's input): since `a7ad19757` a worker's
  first call per limit ≥ 128 makes a probe isolate (`youngRoom`) under that call, and `analyze.mjs` took the call's
  first `iso` / `dispose` — the probe's — so the call was dropped (`events out of order`); now the last (the probe's
  time falls in `w.parse`). And a retiring worker could exit before the exit frame's write callback (no `w:exit`, the
  call dropped): that frame is now timed at dispatch, once. Tables touched: no warm row — §Results is `a68b13edd`,
  before the probe isolate; in the later pairs every row runs at one limit (the template default, ≈ 503 MiB, README
  §Sandbox template), so the probe isolate came with a worker's first call, always its cold call (the bundle's code cache
  produced), counted apart; warm calls retire no worker here. The macOS run's ~100 ms «request / pipe» spans at
  `light` (plain empty 69 ms, light 169): not on this machine (plain 118, light 119, §Results); not attributed.

## Candidates (upper bound = the phase removed entirely, light medians above)

| # | idea | gain per exec, bound | promise touched | smallest mechanism | status |
|---|---|---|---|---|---|
| A | one acorn parse when the dynamic-import rewrite changed nothing | `acornImport`: docx 104, exceljs 12, pdf-lib 7.5; pptxgenjs 0 (its 3 real `import()` change the text) | none (same text, same parse options, same errors) | `rewriteDynamicImports` returns its program when it made no edit; the routing walk reads it | **built** on this branch, paired below |
| B | the loader's source analyses computed with the template (detect verdict, helper names, edits, ceiling verdict) | detect + helperNames + acorn: pdf-lib 154, exceljs 368, docx ~80 (after A), pptx 162 | ADR-0572 pack format; Fidelity: same ceilings (re-thrown with the real filename); only untouched template rows | per-entry analysis record in the pack, built by the consumer (trusted side) | **built** (manager 2026-12-21), paired below |
| C | one V8 compile instead of three (detect / check / factory) | detect + v8check: pdf-lib 50, exceljs 133, docx 13, pptx 25 | Node's `compileFunction` contract and syntax-error behavior (compat modules.md "CJS stack positions"); the check runs on rewritten text | carry the detect / check verdict to the factory, or make the checked function the factory | **built** for recorded modules only (B's record carries both verdicts; the factory's eval stays): paired below |
| D | V8 code cache for template modules, held by the worker | v8check + v8compile ≤ 41 / 119 / 21 / 22 (+ detect if routed too; + an unmeasured part of `exec`) | ADR-0557 trust model: a new host call compiling guest-supplied text in its own isolate; SyntaxError text gains isolated-vm's `[file:line:col]` | worker cache keyed by content; the guest's compile goes through `compileScriptSync` re-entered from a sync callback | feasible (`code-cache-feasibility.mjs`, below); not built |
| E | V8 snapshot with the bundle run | compile + boot (+ setUp) ≤ 27–35; floor measured ~18 | ADR-0568 fresh runtime per exec stays (new isolate); bundle must not read WebAssembly / bridge at load | snapshot held by the worker; bundle split into snapshot-safe init + post-restore wiring | **as shipped: refused** (`WebAssembly is not defined`); with stubs only, below |
| E′ | snapshot with the libraries loaded | the whole require: 226–738 | ADR-0568 + Fidelity: module top-level effects run once at build, not per exec; `require.cache` pre-filled; files the guest changed not re-read | as E, per template | not measured (E fails first) |
| F | lazy template read: no pack copy per isolate | copy-in 40 (and its tails to 1.2 s); index 16 only if it shrinks to a records-only copy | ADR-0572 §3 (one copy of the pack per isolate); trust model (bytes per host call) | file bytes by entry index via a sync host callback; records eager | not built; price: pdf-lib 173 / exceljs 660 crossings (1.35 µs idle, ~70 µs at load 18) |
| G | one live isolate per agent turn | 2nd+ exec of a turn: 1–7 + restore 59 + setUp 8 + require (if modules stay) | ADR-0568 fresh isolate per `exec` and per-call `memoryLimitMb`; rollback of a killed run | earlier probes `../isolate-host-sandbox-lifecycle-probes/` | not re-measured |
| H | cheaper `templateIndex` (children sorted at pack time, lazy lists) | ≤ 16 | none if the index answers the same | pack writes sorted order | **built**: one walk, no sort; cold index 21.7 → 16.5 ms (Node, n 8), paired below |

Upper bounds overlap (B and C both drop `detect`; D drops what C keeps). SharedArrayBuffer for the pack (zero copy)
is out: the guest could write the shared template.

**Layer** (the user, 2026-12-24, verbatim: «Только учти есть еще тред isotape - это собственная более быстрая прослойка
между нодой и v8. Так что оптимизируй только то, что касается внутренностей rifty, там где замедляет isolates-vm не трогай
пока»; the split below is this probe's, by the code each touches):

- rifty-internal: A (now main's one routing pass, ADR-0641), B, C, H — the guest loader's and the pack's own code.
- isolated-vm layer — held (user, 2026-12-24): D (its `cachedData` compile), E and E′ (`Isolate.createSnapshot`), F (the
  pack's copy across its boundary, a sync host callback per read), G (an isolate's creation and copy-in per `exec`).
- Borderline, held: E's half that makes the bundle snapshot-safe (rifty's code, gainless without the snapshot API); F's
  records-only index (rifty's, gainless while the pack is copied whole); G's lifecycle (ADR-0568 is rifty's policy, its
  gain is isolated-vm's costs).

**A, paired** (`pair.mjs`, light, one hold, builds alternating): docx require −45…−51 ms (e2e −10…−15 %), other rows unchanged within noise (§A/B).

**D feasibility** (`code-cache-feasibility.mjs`, n 5, load ~15, unlocked — an indication): a module compiled by the
worker with V8's cache from inside a sync callback the guest makes (re-entrant `compileScriptSync` works): docx
`index.cjs` 51.0 → 3.2 ms, pdf-lib `cjs/` (139 files, 823 KiB) 50.5 → 15.6 ms against today's check + eval in the
isolate; 0 caches rejected. Guest sees the same stack frame (`/node_modules/m/index.js:1:104`) and `toString`; a
syntax error's text differs (`… [/node_modules/m/index.js:1:71]` appended, thrown host-side).

**E feasibility** (`snapshot-feasibility.mjs`, n 15, load ~20, unlocked): `Isolate.createSnapshot` with the bundle
fails — the creator's context has no `WebAssembly`, which the bundle reads at load (`var { Module, Instance, Memory } =
WebAssembly`, 4+ sites). With a stub WebAssembly and a stub bridge (a broken guest, the floor only): isolate +
context from the snapshot 15.7 ms vs fresh + context + cached compile + boot 33.7 ms; used heap per isolate 13.1 vs
5.0 MiB.

## A/B: the built fix (A)

Superseded on main by its one routing pass (ADR-0641: one acorn parse of a module whose text names `Function`, `import`
or `eval`, none otherwise), merged into this branch 2026-12-24; kept as measured.

`pair.mjs --level light --rounds 5 --cycles 8 --max-load 20`: A = `a68b13edd` (`guest.js` `c78b82ac…`), B = this
branch's `cjs.ts` (`4929202e…`), the rest of `dist/` identical. Blocks alternate ABBA, 16 consumer processes in one
hold of `/tmp/rifty-heavy.lock`, load1 3.9–11.7, n 39 / 40 warm calls per build per row. Raw:
`runs/pair-fixA.txt`, `runs/pair-fixA.json.gz`. Medians, ms:

| row | e2e A | e2e B | B − A | require A → B | acornFn A → B |
|---|---:|---:|---:|---:|---:|
| empty | 118 | 118 | −0.1 | — | — |
| require pdf-lib | 404 | 395 | −9.1 | 285 → 277 | 125 → 117 |
| require exceljs | 877 | 863 | −13.9 | 760 → 748 | 302 → 292 |
| **require docx** | 355 | 302 | **−52.9** | **237 → 186** | **77 → 28** |
| require pptxgenjs | 342 | 346 | +3.9 | 218 → 223 | 80 → 81 |
| pdf | 433 | 421 | −11.4 | 289 → 280 | 129 → 122 |
| xlsx | 905 | 933 | +27 | 731 → 749 | 281 → 286 |
| **docx** | 387 | 347 | **−39.9** | **225 → 180** | **73 → 25** |
| pptx | 397 | 398 | +0.6 | 209 → 210 | 77 → 75 |

docx: the second parse is gone (`acornFn` keeps only the routing walk, 28 ms), and `acornImport` is unchanged (106 → 105),
as expected: require −45…−51 ms, which is −15 % e2e on the require row and −10 % on the document row. The other rows
should not change. They move by −14…+27 ms with mixed signs, which is noise at this n: pdf-lib's and exceljs's few
files that hold `import` are small, and pptxgenjs's `import()` edits the text. A first pair without the load gate (load
31.8 at the first block, n 29 / 30) gave the same picture: docx −43 / −2 e2e, require 243 → 200, `acornFn` 77 → 30.

## A/B: B, C, H (the branch's head)

B = the loader's analysis of template modules computed with the template (ADR-0572 Corrections 2026-12-21, the
manager's decision); C = a recorded module compiled by V8 once (no detect compile, no body check); H = `templateIndex` in
one walk over a pack written in path order. `pair.mjs --level light --rounds 5`, blocks alternating ABBA under
`/tmp/rifty-heavy.lock`, `--max-load 20`: main vs head `--cycles 8` (one hold, load1 1.5–2.6, n 36 / 36 warm calls per
row), then B vs B+C and B+C vs B+C+H `--cycles 7` (one hold, load1 1.1–1.6, n 31 / 33); builds: main `e8016fffe` (`guest.js`
`47b89f19…`), B (`44676c1a…`), B+C (`9b657684…`), B+C+H (`3ec27883…`, this branch's code on main `e8016fffe`; the head also merges main's later
work — Web Crypto in the guest, no loader file — not re-measured). Raw: `runs/pair-main-BCH-n36.{txt,json.gz}`, `runs/pair-final.txt` + `runs/pair-{main-BCH,B-BC,BC-BCH}.json.gz` (the
second hold; its main vs head, n 29 / 31, within 2–8 ms of the first); the per-step pairs of an earlier
hold (main vs B, vs B+C, vs B+C+H, n 24–29, load1 1.7–13.7): `runs/pair-steps*`. Medians, ms; Node = fresh process
(§Results):

| row | e2e main → head | Δ | `require` main → head | Node `require` | of it C (B → B+C) | H (B+C → B+C+H), e2e |
|---|---:|---:|---:|---:|---:|---:|
| empty | 109 → 102 | −6.9 | — | — | — | −7.6 |
| require pdf-lib | 372 → 197 | −176 | 263 → 94 | 74 | −19 | −7.1 |
| require exceljs | 797 → 379 | −418 | 690 → 276 | 196 | −52 | −6.7 |
| require docx | 321 → 139 | −181 | 211 → 38 | 23 | −10 | −6.3 |
| require pptxgenjs | 316 → 151 | −165 | 205 → 48 | 29 | −10 | −8.5 |
| pdf (pdf-lib) | 395 → 219 | −177 | 263 → 93 | 73 | −16 | −5.1 |
| xlsx (exceljs) | 843 → 426 | −417 | 682 → 274 | 183 | −53 | −5.6 |
| docx (docx) | 354 → 183 | −172 | 202 → 37 | 23 | −11 | −5.8 |
| pptx (pptxgenjs) | 364 → 212 | −152 | 196 → 49 | 30 | −10 | −1.9 |

Source analysis (detect + helperNames + both acorn walks + record decode) 139–343 → 0–3 ms; `v8check` 12–67 → 0. C's share is the check it drops (B's `v8check` 11–62
ms, `require` −10…−53); H's is the index (`restoreLayered`), the same in every row: −6…−8 ms e2e here, cold index
21.7 → 16.5 ms in Node (n 8). What `require` still costs over Node's: the guest's resolve and reads, the factory's eval,
the modules' own top level — not split here.

**Price** (the template build, once per artifact per consumer process, synchronous on its event loop):
`registerTemplate` 553 → 4 163 ms (median of 8 processes each; B alone 3 665, the second hold); the analysis itself
3.0–3.9 s (`pack-cost.mjs`, n 3); the pack 87 709 612 → 88 423 206 B (+713 594, +0.8 %: es-abstract 411 KB of it, exceljs
57, pdf-lib 30, docx 4.9, pptxgenjs 1.5) — on head `763e454e8` (after ADR-0641; `runs/pack-cost-763e454e8.json`): the analysis 2.3–2.9 s, the pack +416 934 B (+0.5 %: es-abstract 237 KB, exceljs 34, pdf-lib 19, docx 2.8, pptxgenjs 1.3); `dist/codec.js` 105 → 396 KB (107 → 360 KB after main's ADR-0641; §Final pair: `registerTemplate` 628 → 3 538 ms). README §Sandbox template states «about 5 s»,
watched by `scripts/measure-edges.mjs` (4.6–5.4 s event-loop gap here at load ~6).

## Final pair: head `763e454e8` vs main `9fc8581bd` (2026-12-24)

The merged tree: main's one routing pass (ADR-0641) and its copy per guest read (`copyOnReadFs`, ADR-0626, #994) on
both sides; head after both re-checks. Main `9fc8581bd` (`guest.js` `342520fd…`) vs head `763e454e8` (`e418a8b6…`).
One hold of `/tmp/rifty-heavy.lock`, `--max-load 20`: `pair.mjs --level light --rounds 5 --cycles 8` (blocks ABBA,
load1 1.2–4.1, n 40 / 40 warm calls per row), then `edge-pair.mjs --n 30` (processes ABBA, public API, nothing hooked,
load1 1.4–2.9), then `pack-cost.mjs --n 3`. `instrument.mjs` finds main's routing pass (`rewriteCjsSource`, head's
`cjsRoutingEdits`) as `acornFn` and `HostFunction`'s body check as `v8check`. Node's column: a fresh Node 24.16.0
process, from the previous hold (2026-12-24, same machine). Raw: `runs/pair-final-main-763e454e8.{txt,json.gz}`,
`runs/edge-main-763e454e8.{txt,json.gz}`, `runs/pack-cost-763e454e8.json`. Medians, ms:

| row | e2e main → head | Δ | `require` main → head | Node `require` | source analysis main → head | `v8check` |
|---|---:|---:|---:|---:|---:|---:|
| empty | 134 → 133 | −1.4 | — | — | — | — |
| require pdf-lib | 318 → 243 | −74 | 182 → 109 | 74 | 62 → 1 | 17 → 0 |
| require exceljs | 672 → 460 | −212 | 539 → 328 | 196 | 175 → 3 | 54 → 0 |
| require docx | 287 → 171 | −116 | 152 → 38 | 23 | 105 → 0 | 11 → 0 |
| require pptxgenjs | 283 → 186 | −97 | 149 → 53 | 29 | 92 → 0 | 9 → 0 |
| pdf (pdf-lib) | 337 → 266 | −72 | 182 → 110 | 73 | 62 → 1 | 19 → 0 |
| xlsx (exceljs) | 718 → 501 | −217 | 539 → 326 | 183 | 178 → 3 | 54 → 0 |
| docx (docx) | 317 → 205 | −113 | 152 → 38 | 23 | 104 → 0 | 11 → 0 |
| pptx (pptxgenjs) | 334 → 243 | −91 | 150 → 54 | 30 | 91 → 0 | 11 → 0 |

Main's own `require` fell since `e8016fffe` (above; another hold): 263 / 690 / 211 / 205 → 166 / 491 / 156 / 146 on
`71b278678` (likely #1026, ADR-0641: no module refused by its text, one routing pass; not bisected), here
182 / 539 / 152 / 149 on `9fc8581bd` (another hold; #994 adds a copy per read, on both sides; not split). B, C, H take the rest of the analysis
(62–178 → 0–3 ms) and the body check.

`edge-pair.mjs`, n 30 processes per build:

| | main | head |
|---|---:|---:|
| `registerTemplate` (codec load included) | 628 [623–637] | 3 538 [3 508–3 587] |
| first `exec` of a process (pdf; worker spawn, pack sent, run) | 653 [647–674] | 586 [575–632] |
| 4 `exec`s at once (pdf, xlsx, docx, pptx; n 90), wall | 838 [824–1 062] | 636 [610–843] |
| — each: pdf / xlsx / docx / pptx | 466 / 838 / 455 / 489 | 406 / 636 / 350 / 393 |

`pair.mjs`'s template-build line, 8 processes: 620 → 3 570 ms. `pack-cost.mjs` on head: the analysis 2 624 ms
(2 273–2 888, n 3); the pack 87 709 612 → 88 126 546 B (+416 934, +0.5 %: es-abstract 237 KB, exceljs 34, pdf-lib 19,
docx 2.8, pptxgenjs 1.3).

## Own cost per exec (`t3/isolate-guest-own-cost-per-exec`, 2026-12-24)

rifty's own per-`exec` code only (the user's hold above). Candidates ordered by `exec-vm.mjs` (header: a Node `vm`
context with the worker's top-level-only code cache, profiled with `--cpu-prof`; isolated-vm's profiler slows a run
~10× at ~30 samples) — an ordering, never a number of record. Steps, each its own commit:

1. `readUtf16` (paths and link targets of the pack and the state) reads the bytes of its `DataView` through one
   `Uint8Array` view into one `Uint16Array` scratch and `String.fromCharCode` over views of it, after the view's own
   bounds checks at both ends (main's #1425, merged in: a prototype-less array filled by `getUint16` per unit): the
   template-index row of `restoreLayered`. Cold `templateIndex` in Node, processes interleaved, n 15, unlocked: paired
   −3.4 ms against main's (p25…p75 −5.5…−2.0).
2. `cjs-module-lexer`'s wasm decoded at load by runtime-js `decodeBase64` (an esbuild patch of its `lexer.mjs`, one exact
   match or the build fails), not by the shim's JS `atob` through `Uint8Array.from`: the bundle's top-level run.
3. `normalizePath`'s already-normal check without splitting the path; the memory VFS's walk over segments without an
   array: `require`'s `resolve`.
4. **Tried, removed.** The guest's UTF-8 decode reading an ASCII run of 64+ bytes in place (`String.fromCharCode` over a
   `Uint8Array` view of the input) instead of unit by unit, for `require`'s `read`. The manager's bar (2026-12-24): kept
   only if, in the isolate, `read` of both `require pdf-lib` and `require exceljs` drops ≥ 3 ms beyond the cycle spread and
   `mixed text (main)` stays within it of main. Three forms:
   - every run scanned: against main (pair below, n 30), `mixed text` entry +2.0 [−3.0–21] ms, +1…1.5 in the quiet
     cycles; one cold call in a fresh process, 423 KB: 8.0 → 10.3 ms (scanning short runs costs more than copying them
     before V8 optimizes the loop);
   - scanned only if the first KiB is under 1 in 16 non-ASCII: runs of 45 ASCII + `я` still scanned (review); harness only;
   - scanned only if half the first KiB lies in runs of 64+ (`b726aac84`), against the same head with main's decoder
     (`pair.mjs`, light, 6 × 5, n 30, load 2.5–10.9): `read` pdf-lib −2.0 [−6.0–3.0] ms, exceljs −5.0 [−10–16]; `mixed
     text` entry 0.0 [−1.0–15], e2e +0.6 [−2.3–75]. A lead unlike its body (an ASCII licence over Cyrillic strings)
     decoded at the first form's cost (~+23 %).

   Under the bar: removed, the decoder is main's. Its rows (both sides of the choice, flush shapes behind an ASCII lead)
   pin Node's answers and hold on main's decoder: kept. The rest of `read`'s drop against main is the other steps'.
5. `templateIndex`'s path list and children lists are prototype-less plain arrays, not `NullArray`s (whose element
   stores V8 13.6 runs several times slower, #1425): the template-index row again. `exec-vm.mjs`, empty file, three
   interleaved pairs, n 11 each: `restoreLayered` 21.2 → 18.6 ms.

**Paired** (`pair.mjs --level light --rounds 5 --cycles 6 --max-load 20`: main `7d772e099` vs the head (step 4 removed),
2026-12-24, linux-x64 WSL2, Node v24.16.0, n 30 warm per row and build, load1 1.3–2.3 at block starts, 10.5 / 8.2 in the
last cycle (its blocks hold the max column); `pair-deltas.mjs`: per cycle B − A of the two back-to-back blocks, median
[min–max] over 6 cycles, ms. Each step owns a phase: 2 the top-level, 1 + 5 the template index, 3 `resolve` (its walk also
serves `read`); `mixed text (main)` (423 KB of Cyrillic with short ASCII runs) watched step 4):

| row | e2e | top-level | template index | `require` | resolve | read |
|---|---:|---:|---:|---:|---:|---:|
| empty | −6.9 [−32–99] | −1.4 [−2.4–17] | −5.0 [−7.0–6.0] | — | — | — |
| mixed text (main) | −4.8 [−9.8–224] | −1.9 [−2.1–25] | −5.0 [−6.0–8.0] | — (entry 0.0 [−1.0–23]) | — | — |
| require pdf-lib | −32 [−39–133] | −1.5 [−2.0–20] | −4.0 [−5.0–5.0] | −24 [−30–58] | −15 [−21–10] | −8.5 [−10–9.0] |
| require exceljs | −68 [−139–304] | −1.6 [−4.2–22] | −4.0 [−6.0–8.0] | −63 [−117–183] | −39 [−57–15] | −15 [−35–35] |
| require docx | −9.2 [−32–116] | −1.8 [−4.5–24] | −4.5 [−7.0–7.0] | −1.5 [−8.0–28] | 0.0 [−1.0–1.0] | −0.5 [−3.0–11] |
| require pptxgenjs | −14 [−43–146] | −1.4 [−6.1–16] | −5.0 [−7.0–6.0] | −7.5 [−18–38] | −7.5 [−11–4.0] | −0.5 [−2.0–19] |
| pdf (pdf-lib) | −31 [−78–191] | −1.9 [−5.2–14] | −5.0 [−8.0–5.0] | −24 [−45–57] | −14 [−18–−6.0] | −5.0 [−13–18] |
| xlsx (exceljs) | −65 [−74–451] | −1.6 [−3.2–18] | −5.0 [−5.0–9.0] | −65 [−108–255] | −46 [−65–21] | −9.5 [−16–39] |
| docx (docx) | −71 [−112–90]\* | −2.2 [−5.3–16] | −4.0 [−6.0–5.0] | −0.8 [−3.0–34] | −0.5 [−1.0–0.0] | −0.5 [−2.0–10] |
| pptx (pptxgenjs) | −16 [−41–209] | −2.2 [−4.1–26] | −5.0 [−6.5–14] | −5.0 [−13–42] | −4.0 [−6.0–6.5] | 0.0 [−1.5–14] |

setUp and entry 0 everywhere (±0.5). \* The worker's `settle()` wait (~100 ms in `wire.in` after an xlsx / docx / pdf run, then a
retire: `distribution/isolate-host-worker-retires-after-each-template-run` 2026-12-24) fell on 17 of 29 main and 8 of 20 head
docx calls, 1 / 10 xlsx: with `wire.in` taken out, docx −10.7 [−14–137], xlsx −69 [−151–443]. n below 30 there and in pptx: calls
on a worker spawned after such a retire, counted cold. `registerTemplate` 3 744 → 3 754 ms (medians of 6 processes: equal).

**Memory** (`mem.mjs`, same builds, one hold, order main, head, head, main; equal in both passes of each): the guest's
`heapUsed` after set-up `runCode` 12.13 → 10.09–10.10 MB, `exec` 12.18 → 10.10 MB, `exec` over the template 19.53–19.54 →
16.05–16.06 MB. Floors at 1 MiB steps (10 of 10 runs) `runCode` 11 / `exec` 14 MiB on both (13 / 13 on main `8a317e5c0`
earlier the same day: main's or the edge's, not this change; the README's «about 13» is watched by `measure-edges.mjs`); the
least `memoryLimitMb` over the template (bisection, 5 of 5 at the result) empty 98 / pdf 104 / xlsx 110 on both.

**Measured, not built** (the manager, 2026-12-24: measure and name). By `exec-vm.mjs`'s profile (an indication, the
`vm` path): `setUp`'s stream core (`createStreamCore`, Node's own stream sources wired per run, ADR-0575) about 4 ms of
its ~8; `installPerformance` at the entry about 2 ms; `importNodeMain` of an empty main about 4 ms. Moving the stream
core or `perf_hooks` to first use changes when Node's own modules evaluate in the guest (their errors, `require.cache`
order) — not taken.

**Held, isolated-vm layer: the bundle's code cache is taken before the bundle runs.** `child/main.ts` compiles
`guest.js` with `produceCachedData` (the only cache isolated-vm 7.0.2 produces: a compile option, no
`createCachedData` on a script that ran), so the cache holds the eagerly compiled top level only and every `exec`
lazily compiles each function its run calls — the bundle's init, `setUp`, the loader. `exec-vm.mjs` vs
`exec-vm.mjs --post-run-cache` (the cache taken from a script after its first run, V8's `createCachedData`; head
`41ee6ff53`, n 11, unlocked, load ~1 — an indication): top-level 29 → 12 ms, empty `runFile` 22 → 9, `require('pdf-lib')`
85 → 59. A post-run cache needs from the layer: a code cache produced from a script after it ran in an isolate
(V8 `ScriptCompiler::CreateCodeCache` on the run script), handed to later compiles as today's `cachedData`. Not built
(the user's hold); for the isotape thread.

**Not taken**: the bundled TypeScript compiler (5.5 MB of `guest.js`; the manager's decision 2026-12-24: not in this
PR) → `distribution/isolate-guest-bundle-typescript-per-isolate`. PR #764's lazy lexer init (the lexer's decode at
first use reads the guest's `Buffer.from`). Tried and dropped: `readUtf16` over a `Uint8Array` argument (−5.6 ms
cold against main's, −2 more than step 1) — it changes the decoder's signature main's own row calls; the UTF-8 decode's
ASCII scan four bytes at a time — `decodeUtf8` is ~25 ms of `require('exceljs')` with the `fromCharCode` floor ~12
(Node, warm); the scan's share, ~5 ms by estimate, is ~1 % of an `exec`, under the pair's noise: not built.

## Not verified

- macOS arm64 (the rerun this probe is for); any machine but this shared VM.
- Concurrency: 4 `exec`s at once only, e2e (§Final pair); not broken down.
- The first exec of a sandbox / on a new worker: counted apart (cold), not broken down.
- `exec`'s lazy-compile share and GC inside `exec` (V8 does not split them without a profiler).
- Candidates D–G: bounds from this table, not built; D and E only by their throwaway probes. B, C, H: paired on this machine only, warm calls, one `exec` at a time.
- The cold `exec` (a new worker) after B: e2e only (§Final pair), not broken down; `registerTemplate` not on macOS / arm64 or a CI runner (measure-edges' nightly row is the first).
- `library-*` tests and the whole suites of `packages/isolate-host` / runtime-js after B, C, H: CI's (locally the loader, template-layer and template-analysis files).
