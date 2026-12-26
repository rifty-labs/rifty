---
area: runtime-js
status: draft
title: fs.watch on a directory a recursive rm removes does not report `rename` with the directory's own name
created: 2026-12-26
why: a watcher that waits for its directory to go never hears it
sources: [PR t3/fs-rm-recursive-one-call, tools/node-parity-runner/cases/fs/rm-recursive-watch.case.ts, docs/public/compat/fs.md]
code: [packages/runtime-js/src/builtins/fs-watch.ts]
---

## Context

Linux x64, Node 24.16.0 vs rifty main `2729c3fb5f`. Parity runner, `fs/rm-recursive-watch` without its
filter of the tree's own name: `fs.watch('p/x')`, then `p/x` removed recursively by any form (`rmSync`,
`rm`, `promises.rm`, `rmdir`):

```
- rm rename:x | rename:a,rename:b,rename:x | 1>0 0 | keep
+ rm rename:x | rename:a,rename:b | 1>0 0 | keep
```

Node (inotify `IN_DELETE_SELF`) also reports `rename` with the watched directory's own basename.
Rifty's poll (`fs-watch.ts`) reports only the children it lost. The parent's watcher (`rename:x`) and
`watchFile` on a file inside match Node. This is a different gap from
`fs-watch-directory-event-loss` (events before the first poll).

Repro: drop `f !== 'x' &&` in the tree watcher of `rm-recursive-watch.case.ts`, then
`pnpm test:parity rm-recursive-watch`.

Owner: manager npm epic (reported from the PR above).
