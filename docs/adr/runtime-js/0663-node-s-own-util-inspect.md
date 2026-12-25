# ADR 0663: Node's own util.inspect

Status: Accepted
Date: 2026-12

> TL;DR: rifty's hand-written inspector is deleted; `util.inspect`, `console.*`, `util.format`, the REPL, `node -p` and
> the messages of Node's generated files and of rifty's shared error helpers use Node v24.16.0's
> `lib/internal/util/inspect.js`, one copy per realm. What only V8 can answer prints as unknown, never as a guess.

## Context

The inspector printed values in its own layout: no line breaking, depth 3, no class names, no `inspect.custom`,
Proxy traps run, an error's own keys missing. Eight backlog items patched it row by row, and `node:events` and
Node's error messages carried a second namer beside it.

## Decision

1. `generate-node-inspect.mjs` (ADR-0580 conveyor) prints `lib/internal/util/inspect.js` into `packages/io/src/repl/generated/`.
   Five declarations are cut and read from `repl/inspect.ts`: what reads V8's collections (`formatWeakMap`, `formatWeakSet`,
   `formatIterator`), `builtInObjects` (a browser global has hundreds of names more) and `markNodeModules` (Node's loops
   until out of memory on a frame that ends in `node_modules/<pkg>`). Node's guess of widths without ICU is cut.
2. `repl/engine-details.ts` answers in JS what the file asks of V8, over primordials captured before guest code
   (`pnpm check:primordials-only`).
3. **No guess.** JS cannot read a promise's state, an iterator's or a weak collection's items synchronously. They print
   `Promise { <state unknown> }` and `<items unknown>` (Node's own words for a `WeakMap`). A state prints only of a promise
   the runtime was told it of (`notePromise`: a rejection it reports, the value of `node -p`).
4. A Proxy's target comes from the realm's recorder (`proxy-identity.ts`): no guest trap runs.
5. A brand check that throws costs ~3 µs and inspect makes up to ten per object: `repl/slot-class.ts` tries the slot the
   prototypes name, and all of them where they name none of this realm's.
6. `readline`, `Buffer` and Node's errors print through the same copy. The uncaught error's report still lays out the error
   itself with its own printer and takes nested values from this one; it follows in its own PR.

Rejected: keep the old inspector for the hot path (two layouts); lay values out in the host (a guest's getters and
hooks would run outside its realm); read a promise's state through a turn (`console.log` is synchronous); a hand-written
port (drifts with each Node version).

## Consequences

- Every output that prints a value changes to Node's bytes.
- Printing costs what Node's costs: small values faster than before, long arrays and maps slower where the old one cut them at 30 items.
- Declared rows: compat process.md «`util.inspect`», modules.md «of a `node:vm` value».
- A new Node version's inspect is a new pin and a regeneration.

Proof: random values and options against live Node, `packages/io/tests/inspect-differential.test.ts`; parity
`util/inspect*`, `util/format*`, `console/*`, `events/max-listeners-*`, `vm/*inspect-values*`; a program through `debug` in
the Workbench terminal and the no-COI SDK (`debug-inspect.spec.ts`).
