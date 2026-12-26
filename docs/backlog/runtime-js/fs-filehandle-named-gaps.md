---
area: runtime-js
status: draft
title: FileHandle, fs.promises and fs members still refused by name
created: 2026-12-09
why: `fs.promises.open` and `FileHandle` landed (branch `t3/fs-fd-filehandle`); five members stay `NotImplementedError` with compat ❌; `FileHandle.chown` ends a pnpm 11.29.1 command that changes an existing `pnpm-lock.yaml`
sources: [docs/public/compat/fs.md, "ecosystem survey 2026-12-26 at d6eca04747, Chromium COI Workbench"]
code: [packages/runtime-js/src/builtins/fs-filehandle.ts, packages/runtime-js/src/builtins/fs-members.ts]
---

## Context

Named refusals left by the FileHandle unit, each a compat ❌ row:

- `FileHandle.prototype.readableWebStream` — a web `ReadableStream` (ceilings in the isolate, ADR-0557);
- `FileHandle.prototype.getAsyncId` — no async_hooks resource ids in rifty;
- `fs.promises.watch` — Node iterates its own FSEvent handle; rifty's `fs.watch` has no such engine;
- `fs.Utf8Stream` — Node 24's experimental SonicBoom port, not ported;
- `FileHandle.prototype.chown` — only path-based chown is supported.

`FileHandle.chown` has a caller (2026-12-26, a pnpm workspace with `apps/web`):
`npx -y pnpm@11 add is-even --filter web` (11.29.1) exits 0 in Node v24.16.0. rifty exits 1:

```
[ERROR] Not implemented: fs.FileHandle.chown (only path-based chown is supported)
    at FileHandle.chown
    at writeWantedLockfileAtomic (…/pnpm/dist/pnpm.mjs:203206:22)
```

pnpm calls it only when `pnpm-lock.yaml` is there already (`if (targetStat != null)`), so the first
`pnpm install` of the same workspace works. By that code any later `add`, `remove` or `update` stops too,
outside a workspace as well; not run. pnpm 11.5.2 has no such call.

Browser hosts' `FileHandle.createReadStream`/`createWriteStream`/`readLines` throw
`NotImplementedError('fs.createReadStream.fd')` until the fd-reading Node streams land there
(`runtime-js/fs-read-stream-node-source`, `runtime-js/fs-write-stream-node-source`); the isolate has them.

## Question

Which of the other four has a caller (a package or program) — none was seen in the pnpm/npm probes.
