# node-parity-runner

Golden-image harness: takes a "case" (setup + code + expected stdout), runs it both in real Node and in our runtime, diffs.

This is the **gold standard** described in `docs/process/rules/testing.md` — every Node-compatible behaviour gets a parity case where practical. Cases drift toward the conformance suite when a behaviour is well understood; they stay here when we want a head-to-head against Node.

## Facets tables

`facets/`: cases of the same shape too long for the `parity` lane, run as CI matrix element `parity-facets` beside it (`pnpm test:parity '' tools/node-parity-runner/facets`); not in the gate since #2381: its red is a red job, not a red `CI gate`. Back in the gate when #2381's fix is on `main`, the Node side ran the series under CPU quotas for every live cell (count: the fix's PR), and ≥ 20 consecutive queue candidates ran it green outside the gate. `test:parity` alone and `pr:check --full` do not run them: run it when you change `child_process`. Today: a child's death by a signal seen by its parent (B13(a), `docs/backlog/runtime-js/child-lifecycle-gaps.md`). `facets-races/`: its cells where rifty races itself, in no gate; run them N times by hand.

## Random graphs

`pnpm -s test:cjs-graphs [--seed <n>] [--count <n>] [--hooks]` (`src/cjs-graphs-cli.ts`): random graphs of CommonJS files imported by name, edited, evicted and hooked on the way, on Node and on rifty's loader. Run it when you change how the loader finds, keeps or drops names, with `RIFTY_LOADER=<main's tree>/packages/runtime-js/src/module-loader/index.ts`: it prints the graphs main answers as Node and your tree does not, and exits 1 if there are any. Not in CI: rifty differs from Node on about a tenth of them.

## Case kinds

A case's `kind` selects what the rifty side loads:

- `'cjs'` (default) / `'esm'` — module-shape parity. The rifty side runs through `@riftydev/runtime-js/loader` only (no `@riftydev/net`). Covers `node:path`, `node:buffer`, `node:util`, `node:querystring`, `node:events`, `node:url`, streams, fs, etc.
- `'http'` — opt-in `@riftydev/net` registration mode. The rifty side also imports `@riftydev/net/register-builtins` so `require('node:http')` resolves, and both runtimes expose a normalised request-driver global:

  ```ts
  __riftyHttpRequest(port, path, init?) =>
    Promise<{ status, statusText, contentType, body }>
  ```

  On the Node side the driver is a real `http.request` to `127.0.0.1:<port>`; on the rifty side it is `dispatchToPort(port, new Request('http://preview.local:<port><path>'))`. This is the only way to exercise rifty's `node:http` *server* surface head-to-head against Node — the default modes never register `node:http` (it lives in `@riftydev/net`, which the runner does not import by default). The runner is a `tools/` harness permitted to reach into higher layers.

  An `'http'` case writes its handler once (`createServer()` + `server.on('request', …)` + `server.listen({ port }, cb)`), then drives its own server via `__riftyHttpRequest` and prints from the normalised response. Print only the fields both transports agree on byte-for-byte (status code, the explicit headers you set, body bytes) — real Node injects `Date`/`Connection`/`Keep-Alive` the port-registry model has no socket to produce.


  The harness mounts a minimal `package.json` (`{ "type": "module" }`) into the work dir on both sides so the resolver classifies `.ts` as ESM (otherwise it falls to CJS and `require()` of a `.ts` throws the directed F02-T4 error); a `setup.files` `package.json` wins if the case supplies its own.
- `'worker-env'` — physical kernel-backed `worker_threads.Worker` mode for ADR-0267. It runs production typed entry bootstrap and Node process installation in an isolated native Worker; the ordinary same-realm runner cannot prove guest-env separation.
