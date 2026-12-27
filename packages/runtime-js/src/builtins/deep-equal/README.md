# Deep equality owner (ADR-0593)

`generated/`: Node v24.16.0 `lib/internal/util/comparisons.js`, `internal/util/types.js` whole and the
statements read of `internal/{util,url}.js` (`internal/assert`: the realm's one copy, ADR-0661), with source
hashes and license; generator only (`tools/publishing/generate-node-comparisons.mjs`, vendored text in
`tools/publishing/node-comparisons/vendor/`). `bindings.ts`: what upstream reads from Node's
internals (`compare`, `getOwnNonIndexProperties`, the types binding = `../util-types.ts`, crypto
keys, `Buffer`) and `comparisons()`, Node's three functions. `from-file.ts`: `generated/node-comparisons.js` is a
file the first comparison reads (ADR-0640). No hand-written comparison.

Proof: `deep-equal.test.ts` (pairs vs this Node; the declared rows `tests/fixtures/deep-equal/declared.cjs`, both sides pinned), parity `assert/deep-equal-shapes`,
`assert/deep-equal-thrown-stack`, `modules/first-use-after-replaced-builtins`; `tests/no-coi/no-coi-node-comparisons-file.spec.ts`,
`packages/isolate-host/tests/deep-equal.test.ts`, `tests/browser-unit/deep-equal.spec.ts`.
