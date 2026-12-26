// Source for docs/public/compat/streams.md.
export const streamsMatrix = {
  file: 'streams.md',
  title: 'Compatibility matrix — `node:stream`',
  intro:
    'Workbench, the no-COI SDK, in-process guests and the isolate run Node v24.16.0’s generated stream core (ADR-0575). The [isolate](./isolate-host.md) supplies different host bindings.',
  rows: [
    [
      'Stream classes and helpers',
      '✅',
      'The callable `Stream` base, `Readable`, `Writable`, `Duplex`, `Transform`, `PassThrough`, `pipe` / `unpipe`, `from`, async iteration, operators, state predicates and default high-water marks come from Node. Same-realm file children get independent constructors, defaults and `stream/promises`.',
    ],
    [
      'Construction, backpressure and teardown',
      '⚠️',
      'Node runs the hooks, buffering, callbacks, error and close logic. Ordering against promise jobs can differ on the [process tick queue](./process.md). `util.inspect` omits internal state symbols. The scenario matrices and before-exit tests record these differences.',
    ],
    [
      'Manually fed Readable without a read method',
      '⚠️',
      'Regression since the core switch. A program that pushes data, pauses, awaits only microtasks and resumes before pushing EOF can now get `ERR_METHOD_NOT_IMPLEMENTED` and lose the buffered data. The first resume tick asks for input earlier than Node does. Providing a read method avoids this case. See `runtime-js/next-tick-order-as-node`.',
    ],
    [
      '`pipeline`, `finished`, `compose` and `addAbortSignal`',
      '⚠️',
      'Node streams use Node’s implementations. The callback APIs require a callback. Use `node:stream/promises` for promises. [HTTP](./http.md), [process pipes](./process.md) and crypto have their own lifecycle limits. See the consumer and stream-object matrices.',
    ],
    [
      'Operator cancellation on Chromium 108',
      '⚠️',
      'Stream operators use native `AbortSignal.any` where present. On older engines a private listener forwards the abort reason and keeps the composite signal strongly reachable until abort or collection of the source. This retains memory longer and can deliver the composite abort between source listeners in registration order. No global or prototype gains `any`. In standalone browser use before Node process installation, an earlier listener calling `stopImmediatePropagation()` can prevent cancellation.',
    ],
    [
      '`Readable.toWeb`',
      '✅',
      'Node’s adapter forwards bytes, backpressure and cancellation to a WHATWG readable stream.',
    ],
    [
      '`node:stream/web`, `fromWeb`, `Writable.toWeb` and `Duplex.toWeb`',
      '⚠️',
      'Browser guests use Node 24.16.0 web streams, including Fetch bodies, Blob, text and compression streams (ADR-0613). They are a builtin group of their own (`@riftydev/runtime-js/internal/builtins/web-streams`, capability `web-streams`); every shipped entry lists it. An entry that lists io’s `webStreamsAbsent` instead ships none of them: `node:stream/web` imports with Node’s names and each of its 17 globals is that module’s stand-in (one identity, as in Node), and so are `Blob.prototype.stream` and every stream core’s `Readable`/`Writable`/`Duplex` `toWeb`/`fromWeb`; a call or `new` throws `NotImplementedError` naming the capability (ADR-0621 amendment 2026-12-26). Node’s fetch needs the group: `nodeFetch` beside the absence throws a `TypeError` at install, and so does a realm whose list names neither with `fetchAbsent`. The browser’s own streams stay reachable with or without the group: through browser APIs in the no-COI toolchain Worker (`FileSystemWritableFileStream`, OPFS `createWritable()`, `caches`, `WebTransport`), and through `navigator.storage` and the host fetch rifty keeps in every realm: outside I5, the browser’s surface, not Node’s (epic no-coi-composable-sandbox, goal.md Decisions, user 2026-12-26); hiding browser-only names: backlog `runtime-js/guest-browser-only-globals`, `runtime-js/browser-host-guest-navigator`. Brotli remains a zlib ceiling. The isolate retains its web-stream ceiling. In a minified SDK worker the TypeError for a malformed signal can name a shortened variable instead of `signal`. Host errors, lock release and cancellation can differ (backlog `runtime-js/web-stream-adapter-terminal-lifecycle`).',
    ],
    [
      '`finished` / `pipeline` over a WHATWG web stream',
      '⚠️',
      'Browser hosts use Node’s closed promise for callbacks and promises, including locked streams, cancellation, errors and pipes. A nextTick scheduled in a promise job can run before the final for-await chunk is logged (backlog `runtime-js/next-tick-order-as-node`).',
    ],
    [
      'Fetch consumers',
      '⚠️',
      'Bundled undici reaches response completion. Missing `performance.markResourceTiming` throws at resource reporting. In the consumer matrix, got fails to import `tls.checkServerIdentity`. Same-realm child file imports can fail in the browser loader. Streaming Wasm remains a ceiling.',
    ],
    [
      '`node:stream/consumers`',
      '⚠️',
      'The host collects async iterables and web streams into buffers, array buffers, text, JSON and blobs. The consumer helpers remain separate from the generated core.',
    ],
  ],
  tests: [
    '`tests/integration/node-streams-differential.test.ts`',
    '`tests/integration/browser-stream-objects.test.ts`',
    '`tests/browser-unit/stream-objects.spec.ts`',
    '`tests/no-coi/stream-objects.spec.ts`',
    '`tests/browser-unit/streams-scenario-matrices.spec.ts`',
    '`tests/browser-unit/streams-scenario-carrier.spec.ts`',
    '`tests/browser-unit/streams-scenario-consumers.spec.ts`',

    '`tests/no-coi/streams-scenario.spec.ts`',
    '`tests/browser-floor/es-floor-worker.spec.ts`',
    '`packages/runtime-js/src/builtins/child-process-stream-core.test.ts`',
    '`tools/node-parity-runner/cases/stream/*.case.ts`',
    '`tools/node-parity-runner/cases/child_process/same-realm-stdin-demand.case.ts`',
    '`tools/node-parity-runner/cases/child_process/same-realm-stdin-cancel.case.ts`',
    '`tools/node-parity-runner/cases/child_process/same-realm-stdin-faults.case.ts`',
    '`tools/node-parity-runner/cases/child_process/same-realm-stdin-end-only.case.ts`',
  ],
  limitations: [
    'Backpressure at the JS API boundary does not imply OS pipe capacity or network throughput.',
  ],
};
