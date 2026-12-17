# no-COI build bench

A page without COOP/COEP opens the sandbox, installs `project/` (Vite 7.3.6, React, TypeScript,
`@gravity-ui/uikit`, a few frontend libraries; npm's own lockfile) and runs `vite build`. Carrier of
`docs/backlog/epics/no-coi-composable-sandbox`.

```sh
flock /tmp/rifty-heavy.lock pnpm bench:no-coi-build run --out perf/no-coi-build-<name>.json  # 5 rounds
pnpm bench:no-coi-build report <file>             # its tables
pnpm bench:no-coi-build report <base> <head>      # the difference
```

Node 24 and a browser from `pnpm install`. `run` rebuilds the packages itself.

- **Bytes and `dist`** compare across machines and load. `perf/no-coi-build-baseline.json` holds only
  them: `run --runs 0 --out perf/no-coi-build-baseline.json`.
- **Times and memory** compare only between files from one machine and one session.

## "Not slower"

Build base and head once each, then run them alternately in one session, at least 10 pairs. Per time
row, take the head/base ratio of each pair:

- the median ratio is above 1.05: fail, whatever the ranges do;
- it is at or under 1.05, but the quartiles of the ratios lie on both sides of 1.05: more pairs;
- otherwise: not slower.

The tool does not do this yet: `run` measures one tree and rebuilds it each time, and `report` cannot
know whether two files were taken alternately.

## What a number is

- **Sandbox**: `consumer/` (page, worker, service worker) bundled by esbuild, minified, from the
  packages' `dist/` through `publishConfig.exports`, as an embedder's bundler would. Checked
  2026-12-17 against packed and installed tarballs: rifty's own files are the same. npm packages are
  the workspace's versions; a fresh `npm install` takes the newest in range (that day: −26 KB of the
  worker's 5.75 MB emitted).
- **Bytes**: files the server sent, from its log, in one traced run per storage. `gzip` is what is
  sent. A file belongs to the realm that runs it, one the worker and the child share to the worker;
  `child loads` is everything the child evaluates, most of it from the HTTP cache. `beforeReady`
  ends when `createSandbox()` resolves, `untilBuilt` when `vite build` exits. npm tarballs are
  counted apart, package metadata not at all. A file the bundler emits and nobody fetches is not
  counted: these bytes do not show that a capability is absent from the artifacts.
- **Source groups**: each minified byte goes through the bundle's source map to its source file;
  the group is read off the path (`builtin:<module>`, `<package>/<dir>`, `npm:<package>`).
- **Time**: `bootMs` runs from navigation to ready, `installMs` and `buildMs` around the SDK call.
  Every run has a fresh browser profile on disk and an empty HTTP cache.
- **within spread**: the runs of base and head overlap, so the difference is not given. It proves
  neither a gain nor "not slower", and more rounds only widen the ranges. Ranges of 5 runs part by
  chance in about 1 row of 100, of 3 runs in 1 of 10; a machine that got busier between the two
  files parts them too.
- **Networks**: `localhost`, and `fast-4g` (165 ms per request, 1,012,500 B/s shared by everything,
  the registry included). HTTP/1.1, so at most 6 requests at once. Registry answers come from a
  disk cache (`node_modules/.cache/rifty-no-coi-build`): npm's speed is not measured. Package
  metadata stays as first fetched; delete the cache on both sides or on neither.
- **Memory**: after a full GC, `jsHeap` = live JS objects, `backing` = ArrayBuffers (file contents)
  and strings V8 keeps outside the heap. Page and worker only. Between the steps, not the peak inside them.
- **dist**: every run's files against `npm ci && vite build` in this Node, byte for byte. The
  report names every file that differs, and the esbuild of each side: the lockfile's in Node, its
  substitute in rifty. Runs that differ from each other, in `dist` or in the rifty files fetched in
  either phase, stop the bench.

Not a CI lane, no budget.
