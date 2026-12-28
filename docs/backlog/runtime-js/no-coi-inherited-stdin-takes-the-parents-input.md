---
area: runtime-js
status: draft
title: "Without COI a child with an inherited stdin takes the input its parent reads"
created: 2026-12-27
why: a program that reads its stdin and has a child with `stdio: 'inherit'` gets no input without COI; `tsx watch` does not restart on Enter there
user_story: As a developer with `tsx watch app.ts` in a no-COI project, I want Enter to restart my program, but today nothing happens
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/ipc/no-coi-child-worker.ts, packages/runtime-js/src/builtins/child_process.ts]
---

## Context

2026-12-27, Node v24.16.0 against rifty: Node and COI print `ready got x`, no-COI prints `ready` and waits on. Without the
grandchild no-COI answers too. `node st.mjs`:

```js
// st.mjs
import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ['st-child.mjs'], { stdio: ['pipe', 'pipe', 'inherit'] });
let sent = false;
child.stdout.on('data', (d) => {
  process.stdout.write(d);
  if (!sent && `${d}`.includes('ready')) { sent = true; setTimeout(() => child.stdin.write('x\n'), 300); }
});
// st-child.mjs
import { spawn } from 'node:child_process';
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
process.stdin.on('data', (d) => { console.log('got', `${d}`.trim()); grandchild.kill('SIGKILL'); process.exit(0); });
setTimeout(() => console.log('ready'), 500);
```

Whether the grandchild takes the bytes or they stop on the way is not measured.
