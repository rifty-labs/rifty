---
area: runtime-js
status: draft
title: "`open` for writing through a link looks at the path, creates and takes the file in one step at its owner"
created: 2026-12-24
why: "Another process that renames a file over the path between a guest's create and its open gives the descriptor the new file, and writes by it overwrite that file; one that renames the file away makes `open` with `w` fail with `ENOENT`; two exclusive creates can both succeed. Node does none of it. Left: a path with a symbolic link or a `..` on it, a socket's name, `writeFile` with `wx`, `appendFile` of a missing file, `copyFile` with `COPYFILE_EXCL`"
sources: [docs/adr/vfs/0645-an-open-file-in-fssync-is-the-file-not-its-path.md]
code: [packages/runtime-js/src/builtins/fs-fd-sync.ts, packages/runtime-js/src/ipc/fs-fd-handlers.ts, packages/vfs/src/links.ts]
---

## Context

Found in the review of PR #1223, for every path. Since 2026-12-29 an open for writing of a path with no link, `..` or final `.` or `/`, without
`O_DIRECTORY`, over a remote store is one `fs.openForWrite` (ADR-0645 correction): `packages/runtime-js/src/ipc/fs-open-for-write.fault.test.ts`
puts another guest between any two exchanges.

On a path with no link the owner's answer is final, a refusal too. Left, on the separate calls (the look `fs.stat`, with `x` also
`fs.lstat`; the create `fs.writeChunk`; the open), between which another process can rename a file over the name, rename it away, or
make it (`wx` succeeds twice):

- a link on the path, or at its end without `O_EXCL`: the guest follows links in its own namespace (ADR-0596), the owner cannot (`/p/ld/n` with
  `w`: 13 exchanges, `fs-open-owner-calls.test.ts`);
- a socket at its end, without `O_EXCL`: a link in the store;
- a `..` component: taken after the links before it, by the same walk.

An `open` with `O_CREAT` that does not write (`O_RDONLY|O_CREAT`), `writeFile` with `wx`, and `copyFile` with `COPYFILE_EXCL`
are a look and a create too: of two at once both succeed. So are `appendFile` and `writeFile` with `a` of a missing file: the create
empties what another process appended between (`openSync('a')` does not when no link is on the path).

## Acceptance

Through a link to the directory, two guests: a file renamed over the name between any two exchanges is not written by `w`, `w+`,
`wx+`, `a+`; one renamed away is no error; of two `wx` exactly one succeeds. Of two `appendFile` of a missing file both lines stay. The error of every row of
`fs/open-for-write-table` stays.
