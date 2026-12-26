---
area: runtime-js
status: draft
title: Async fs.rm of `d/..` leaves the parent's entries after `d`, where Node empties the parent
created: 2026-12-26
why: a recursive remove spelled through `..` removes less than Node does
sources: [PR t3/fs-rm-recursive-one-call, tools/node-parity-runner/cases/fs/rm-recursive-forms.case.ts]
code: [packages/runtime-js/src/builtins/fs-entry-ops.ts]
---

## Context

Linux x64, Node 24.16.0 vs rifty main `2729c3fb5f`. Parity runner, `fs/rm-recursive-forms` with the
`d/..` operand kept for the async forms (the case leaves it out for them). The cell holds `L@d X@nope d/{e/,g,sub/f1} f sub/`,
cwd is the cell:

```
- rm recursive "d/.." => ok :: ./
+ rm recursive "d/.." => ok :: ./ ./f=F ./sub/
```

The same holds for `force`, `maxRetries`, `promises.rm`, callback `rmdir` and `promises.rmdir` with
`recursive`. Node's async `rimraf` (lib/internal/fs/rimraf.js) works on a directory's entries
concurrently. The single-step entries (`d/../f`, `d/../L`) finish while `d`, not empty, still takes
rounds to go. Rifty's `rimraf` (`fs-entry-ops.ts`) takes them one after another, in sorted readdir
order (`L X d f sub`): once `d/../d` is removed, `d/../f` and `d/../sub` are `ENOENT` and are skipped. The sync
forms match Node.

Repro: put `'d/..'` back in the async rows of `rm-recursive-forms.case.ts` (drop its `filter`), then
`pnpm test:parity rm-recursive-forms`. Every path stays inside the case's temp cwd.

Owner: manager npm epic (reported from the PR above).
