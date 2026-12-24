# ADR 0661: One copy of Node's internal errors, validators and assert per realm

Status: Accepted
Date: 2026-12

> TL;DR: io generates Node v24.16.0's `internal/{assert,errors,validators}` once
> (`packages/io/src/internals/generated/`); the generated sets bind those ids to it (§5 lists the exceptions),
> and a set that would carry its own does not generate. An `AbortError` is one class whoever throws it, and what a
> program's start loads loses 13.4 KB gzip.

## Context

Each conveyor set (ADR-0575/0580/0593/0613, readline, perf) sliced its own statements of these files: six
copies of `internal/errors` in one realm. Node has one per environment, and a program sees it:
`events.once(…, { signal })`'s `AbortError` against `stream.addAbortSignal`'s, `readline`'s, `fs/promises`'
(`constructor`, `instanceof`); a lazily created set registered its errors after guest code. Hand-written
`AbortError`s stood beside them.

## Decision

1. `tools/publishing/node-internals.mjs` lists the names and `ERR_*` codes the sets read.
   `generate-node-internals.mjs` prints them as one set, `node-errors.js` (`check:node-internals-drift`).
2. `packages/io/src/internals/bindings.ts` binds it and holds the realm's copy (`nodeInternals(id)`), created
   as io evaluates, before guest code. rifty's own code that throws Node's `AbortError` (`fs`, `readline`, `net`)
   takes the class there. The three modules read no `process`, so the copy has no owner.
3. `internal/util` stays each set's own: its `deprecate` warns a process and remembers what it warned of, so a
   shared one has to guess whose it is (tried, seven review rounds), and its text is a program's to read
   (`fs.ReadStream.prototype.open.toString()`), where the stream core's is Node's verbatim. One text of it for
   all sets would be 0.5 KB gzip less. Who is warned: `packages/io/tests/root-streams-process.test.ts`.
4. The refusal is in the generators' common step (`checkInternals`): a set that embeds a listed module, or reads
   a name or code the list lacks, fails by name. No separate check. A `require` in a form Node's files do not
   use (passed as an argument, …) is refused unread, one of these ids kept in a property (`cache.errors = …`) too.
   Limit, not seen: a read through an alias (a call's result `lazy().x`, `(errors || {}).x`, a second
   destructuring `const { x } = errors`), `require.call(null, …)`, a computed code (`codes['ERR_' + …]`); no set
   has one of these ids so.
5. These keep their own text:
   - `node-crypto.wasm`'s (ADR-0630): a file read on first use, evaluated apart from the bundle;
   - the isolate guest's hand ports for its web classes (`node-errors.ts`, `node-encoding.ts`,
     `node-validators.ts`; ADR-0578, 0579): not generated sets, no `AbortError`. Its stream core, `events`,
     `readline` and `util` take the shared copy;
   - `path.win32`, the legacy `url` API (ADR-0574) and `fs.glob`'s file: generated over hand-written validators
     (`fs.glob` also a hand-written `assert`), unchecked, so their `ERR_INVALID_ARG_TYPE` is of another class than
     `events`'.

## Consequences

- `inspect`/`format` of every message is one binding, rifty's captured before guest code; perf, readline and
  `parseArgs` no longer carry slices of Node's `internal/util/inspect` for it. A null-prototype object in
  `ERR_INVALID_ARG_TYPE` reads `[Object: null prototype]` in all of them. ADR-0580's limits of that name are the
  streams' too: a `RegExp` with its own `constructor: undefined` reads `[RegExp]` (Node `/a/`).
- The text of a stream, zlib or `fs`-stream error's own functions is esbuild's print, no longer Node's verbatim, as
  `events`' since ADR-0580: `String(e.toString)` (`finished`'s argument, `highWaterMark`, `write(null)`, zlib's type
  and range, `createReadStream`'s, write after end, premature close: indentation only) and `String(AbortError)` of
  `addAbortSignal`/`pipeline` (`Error2`, `__name`). `name`, `constructor.name`, `inspect`, stack and
  `structuredClone` are as before.
- An entry that uses one set pays for the names of all: `node-errors.js` is io's, so it is in every bundle
  that has `events`. The no-COI SDK too.
- A new set's first need of a new code is an edit of the list and a regeneration of io.

Proof: parity `errors/internal-errors-one-copy`, `readline/errors-before-guest-code`; isolate
`stream-core.test.ts` `internal-errors`, `members` (stack headers, one class);
`tools/checks/node-internals-generator.test.ts` (the refusals); binding mutants
`packages/runtime-js/tests/node-events-binding-mutants.test.ts`.

## Corrections

- 2026-12-24 — TL;DR: 13.9 KB gzip, not 13.4: 565,205 → 551,340 B as the packed CI lane measures start + runner.
