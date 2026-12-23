# ADR 0663: Node's own util.inspect

Status: Accepted
Date: 2026-12

> TL;DR: rifty's hand-written inspector is deleted; `util.inspect`, `console.log`, `util.format`, `node -p`, the
> fatal report and every message that prints a value use Node v24.16.0's `lib/internal/util/inspect.js`, one copy
> per realm. What only V8 can answer prints as unknown, never as a guess.

## Context

The inspector printed values in its own layout: no line breaking, depth 3, no class names, no `inspect.custom`,
Proxy traps run, an error's own keys missing. Six backlog items patched it row by row, and `node:events`, the
fatal report and Node's error messages each carried a second namer beside it.

## Decision

1. `generate-node-internals.mjs` prints `lib/internal/util/inspect.js` whole as a third factory of the shared copy
   (ADR-0661), `node-inspect.js`. It loads with its first user, not with an emitter: a page that has an
   `EventEmitter` and no guest does not evaluate it (`hostSideInspect`).
2. `packages/io/src/internals/inspect-bindings.ts` answers in JS what the file asks of V8 and ICU. Lines in the
   module's scope (`INSPECT_EPILOGUE`) replace what has no answer.
3. **No guess.** JS cannot read a promise's state, an iterator's or a weak collection's items synchronously. They
   print `Promise { <state unknown> }` and `<items unknown>` (Node's own words for a `WeakMap`). `<pending>` is
   printed only of a promise the runtime was told is pending (`notePromise`: a rejection it reports, `node -p`).
4. A Proxy's target comes from the realm's recorder (`proxy-identity.ts`): no guest trap runs.
5. The slot predicates try the slot the prototype chain names, and all of them where it names another: a brand
   check that throws costs ~2 µs, and inspect makes up to ten per object.
6. The fatal report is `inspect` at Node's depth with each stack projected (`inspectWithStacks`); its own printer
   is deleted.

Rejected: keep the old inspector for the hot path (two layouts); lay values out in the host (a guest's getters and
hooks would run outside its realm); read a promise's state through a turn (`console.log` is synchronous).

## Consequences

- Every output that prints a value changes to Node's bytes.
- Declared rows: compat process.md «`util.inspect`», modules.md «of a `node:vm` value».
- A new Node version's inspect is a new pin and a regeneration.

Proof: random values against live Node, `packages/runtime-js/src/repl/inspect-node.test.ts`; parity
`util/inspect*`, `util/format*`, `console/*`, `events/max-listeners-*`, `vm/inspect-values*`;
`packages/runtime-js/tests/fatal-report.test.ts`.
