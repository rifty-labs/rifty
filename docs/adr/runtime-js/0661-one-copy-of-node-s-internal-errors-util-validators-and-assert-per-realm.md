# ADR 0661: One copy of Node's internal errors, util, validators and assert per realm

Status: Accepted
Date: 2026-12

> TL;DR: io generates Node v24.16.0's `internal/{assert,errors,util,validators}` once
> (`packages/io/src/internals/generated/`); every generated set of the runtime binds those ids to it, and a set
> that would carry its own does not generate. An `AbortError` is one class whoever throws it, and the start
> bundles lose 13 KB gzip.

## Context

Each conveyor set (ADR-0575/0580/0593/0613, readline, perf) sliced its own statements of these four files: six
copies of `internal/errors` in one realm. Node has one per environment, and a program sees it:
`events.once(…, { signal })`'s `AbortError` against `stream.addAbortSignal`'s, `readline`'s, `fs/promises`'
(`constructor`, `instanceof`); a lazily created set registered its errors after guest code. Hand-written
`AbortError`s stood beside them.

## Decision

1. `tools/publishing/node-internals.mjs` lists the names and `ERR_*` codes the sets read.
   `generate-node-internals.mjs` prints two factories (`check:node-internals-drift`): `node-errors.js`
   (`errors`, `validators`, `assert`) and `node-util.js` (`util`).
2. `packages/io/src/internals/bindings.ts` binds them and holds the realm's copy (`nodeInternals(id)`), created
   as io evaluates, before guest code. rifty's own code that throws Node's `AbortError` (`fs`, `readline`, `net`)
   takes the class there.
3. `internal/util` is apart because it has state: which deprecations a process was warned of. A child process on
   a shared realm gets its own over the realm's errors (`nodeUtilOf`).
4. The refusal is in the generators' common step (`checkInternals`): a set that embeds a listed module, or reads
   a name or code the list lacks, fails by name. No separate check.
5. Two sets keep their own text:
   - `node-crypto.wasm`'s (ADR-0630): a file read on first use, evaluated apart from the bundle;
   - the isolate guest's hand ports for its web classes (`node-errors.ts`, `node-encoding.ts`,
     `node-validators.ts`; ADR-0578, 0579): not generated sets, no `AbortError`. Its stream core, `events`,
     `readline` and `util` take the shared copy.

## Consequences

- `inspect`/`format` of every message is one binding, rifty's captured before guest code; perf, readline and
  `parseArgs` no longer carry slices of Node's `internal/util/inspect` for it. A null-prototype object in
  `ERR_INVALID_ARG_TYPE` reads `[Object: null prototype]` in all of them.
- An entry that uses one set pays for the names of all: `node-errors.js` and `node-util.js` are io's, so they are
  in every bundle that has `events`. The no-COI SDK too.
- A new set's first need of a new code is an edit of the list and a regeneration of io.

Proof: parity `errors/internal-errors-one-copy`, `readline/errors-before-guest-code`; isolate
`stream-core.test.ts` `internal-errors`, `members` (stack headers, one class);
`tools/checks/node-internals-generator.test.ts` (the refusals); binding mutants
`packages/runtime-js/tests/node-events-binding-mutants.test.ts`.
