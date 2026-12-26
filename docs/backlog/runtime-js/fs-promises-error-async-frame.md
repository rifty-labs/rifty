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
rifty: `false` for `fs.promises.stat`, `open`, `readdir`, `readFile`; `true` for `opendir` and a
closed `FileHandle`'s `stat` (both pinned in `fs/error-brand-stack-forms`). `stat`, `readdir` and
`readFile` go through `promised(...)` (`fs.ts:477`), as `opendir` does; `open` is `openHandle`
(`fs.ts:542`). Where the frame is lost is not established.

Dedup: `fs-dir-closed-error-shape.md`, `module-not-found-error-shape.md`,
`raw-vfs-error-reaches-program.md` cover other error shapes, none an async frame.
