---
area: runtime-js
status: draft
title: A rejected fs.promises call's stack lacks the awaiting program's async frame
created: 2026-12-26
why: A program reading where its fs.promises miss came from sees no frame of its own; Node shows `at async <caller>`.
sources: [packages/runtime-js/src/builtins/fs.ts, tools/node-parity-runner/cases/fs/error-brand-stack-forms.case.ts]
code: [packages/runtime-js/src/builtins/fs.ts]
---

## Context

Observed (in-process parity runner, main `3a3ec1b70c`, Node v24.16.0):

```js
async function guestFrameAsync(f) { try { await f(); } catch (e) { return e; } }
const e = await guestFrameAsync(() => fs.promises.stat('nope'));
/\bguestFrameAsync\b/.test(e.stack);
```

Node: `true` (`… at async Object.stat (node:internal/fs/promises…)\n    at async guestFrameAsync …`).
rifty: `false` for `fs.promises.stat`, `lstat`, `open`, `readdir`, `readFile`, `access`, `mkdir`,
`unlink`, `rename`, `realpath`, `writeFile`, `copyFile`, `rmdir`, `utimes` (14 measured 2026-12-31).
Matching: `false` on both for `opendir`, `rm`, the callback, `.then` and stream forms; `true` on both
for a closed `FileHandle`'s `stat` (thrown at the call: a sync frame). `stat`, `readdir` and
`readFile` go through `promised(...)` (`fs.ts:469`), as `opendir` does; `open` is `openHandle`.
Where the frame is lost is not established.

Declared: `fs/error-brand-stack-forms` `nodeDeclared` turns Node's four `await` rows to `false`
(the fix reds it there, the declaration goes with the fix); compat `fs.md` row "`fs.promises` file ops".

Dedup: `fs-dir-closed-error-shape.md`, `module-not-found-error-shape.md`,
`raw-vfs-error-reaches-program.md` cover other error shapes, none an async frame.
