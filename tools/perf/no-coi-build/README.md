# no-COI build bench

A page without COOP/COEP opens the sandbox, installs `project/` (Vite 7.3.6, React, TypeScript,
`@gravity-ui/uikit`, a few frontend libraries; npm's own lockfile) and runs `vite build`. Carrier of
`docs/backlog/epics/no-coi-composable-sandbox`.

```sh
flock /tmp/rifty-heavy.lock pnpm bench:no-coi-build run --out perf/no-coi-build-<name>.json  # 3 rounds
pnpm bench:no-coi-build report <file>             # its tables
pnpm bench:no-coi-build report <base> <head>      # the difference
```

Node 24 and a browser from `pnpm install`. `run` rebuilds the packages itself. Run base and head on
one quiet machine, one after the other: bytes compare across machines, times and memory do not.

## What a number is

- **Sandbox**: `consumer/` (page, worker, service worker) bundled by esbuild, minified, from the
  packages' `dist/` through `publishConfig.exports`, as an embedder's bundler would. Checked
  2026-12-17 against packed and installed tarballs: same file set, total size within 0.05 %.
- **Bytes**: files the server sent, from its log, in one traced run per storage. `gzip` is what is
  sent. A file belongs to the first artifact that asked for it; `child loads` is everything the
  child evaluates, most of it from the HTTP cache. `beforeReady` ends when `createSandbox()`
  resolves, `untilBuilt` when `vite build` exits. npm answers are counted apart.
- **Source groups**: each minified byte goes through the bundle's source map to its source file;
  the group is read off the path (`builtin:<module>`, `<package>/<dir>`, `npm:<package>`).
- **Time**: `bootMs` runs from navigation to ready, `installMs` and `buildMs` around the SDK call.
  Every run has a fresh browser profile on disk and an empty HTTP cache.
- **Networks**: `localhost`, and `fast-4g` (165 ms per request, 1,012,500 B/s shared by everything,
  the registry included). HTTP/1.1, so at most 6 requests at once. Registry answers come from a
  disk cache: npm's speed is not measured.
- **Memory**: after a full GC, `jsHeap` = live JS objects, `buffers` = ArrayBuffer storage (file
  contents). Between the steps, not the peak inside them.
- **dist**: every run's files against `npm ci && vite build` in this Node, byte for byte. A
  difference is written to the result and shown, never hidden; runs that differ from each other, in
  `dist` or in the number of rifty files fetched, stop the bench.

Not a CI lane, no budget.
