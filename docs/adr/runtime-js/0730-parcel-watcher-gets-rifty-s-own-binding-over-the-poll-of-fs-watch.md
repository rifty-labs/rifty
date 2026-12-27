# ADR 0730: @parcel/watcher gets rifty's own binding over the poll of fs.watch

Status: Accepted
Date: 2026-12-27

> TL;DR: `require('@parcel/watcher-rifty-wasm32')`, the native binding `@parcel/watcher` looks for, is a module of
> rifty's where no package of the name is installed; the package's own JavaScript runs above it unchanged.

## Context

jest 30, Nuxt, `sass --watch`, `@tailwindcss/cli --watch` and GraphQL codegen watch files through `@parcel/watcher`, a
C++ addon. Its npm wasm build is no stand-in: `@parcel/watcher-wasm` 2.6.0 and 2.5.6 throw in Node 24.16.0
(`napi-wasm`, `env.table`), 2.5.1 reports an `update` more than the native build for a new file.

## Decision

1. **The seam is the package's own.** From 2.2.0 `index.js` requires `@parcel/watcher-<platform>-<arch>`: four functions
   under `wrapper.js`, which resolves paths and turns `ignore` into lists. rifty supplies those four, so no byte of the
   package changes and nothing is added to `node_modules`.
2. **Installed wins.** The resolver gives the module only after the usual search has found nothing, to any program that
   asks by rifty's `require` (a tool may bundle the package); jest gives a test its own, which finds files only. The module
   has a bare name of rifty's, `rifty:parcel-watcher`, so `require(require.resolve(…))` works; `import()` of the package's
   name fails as of one not installed, and no list of Node's modules has either.
3. **Known versions only.** `@parcel/watcher` 2.0 and 2.1 look for a build of their C++ code (`node-gyp-build`), a version
   3 may ask for other functions: `NotImplementedError('@parcel/watcher@<version>')`.
4. **One poll.** A subscription joins the poll of `fs.watch` (ADR-0701): an idle project costs nothing more, a busy one a
   look at its whole tree after a write anywhere (ADR-0701 §5; numbers in compat). It compares its own tree, ignored
   directories not entered: `fs.watch` hears names, and here the kind of change is the contract. `ino` and `ctime` count
   too: a copy that keeps size and times is a write, a directory made again is another one (the store's count of writes
   names no file). A look the owner did not answer tells nothing: half a tree would read as deletions
   (ADR-0701 §3). One that fails otherwise, a directory too large to be listed, refuses `subscribe`, and ends a
   subscription as natively: its callback hears the error once.
5. **The oracle is the Linux build**, its MIT source read for what the calls do not show: which events of one path merge, a
   dead watch after the root is gone, no link as the root, `strerror` texts, callbacks outside of any
   `AsyncLocalStorage` store. `tests/browser-unit/parcel-watcher.spec.ts` and its no-COI twin run one program there and
   here.
6. **A file read on first use** (`parcel-watcher.js`, ADR-0640), as few programs watch: the bundle carries its reader, 169 B
   gzipped of 2.8 KB.

## Consequences

- What happened between two looks is not known, only its result: compat `incompatible-packages.md` names each step that
  reads otherwise, the specs pin them (`declared.ts`). An edit, a new file and a removal do not differ.
- Up to 250 ms later than inotify.

## Alternatives

- `@parcel/watcher-wasm`: above. Patched, it would be rifty-patched bytes over the same poll.
- A package put into `node_modules` by the install: seen by `npm ls` and the lock, absent from a tree npm did not make.
