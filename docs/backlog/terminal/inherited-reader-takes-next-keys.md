---
area: terminal
status: draft
title: "Keys typed right behind Ctrl-C reach the next prompt, not a dying program's child"
created: 2026-12-25
why: "After Ctrl-C at a Node program whose child reads the terminal, the first keys of the next command are lost"
code: [packages/workbench/src/glue/run-foreground-child.ts, packages/shell/src/terminal-line-discipline.ts]
---

## Context

Chromium, main `eea725b18d`, 2026-12-25. `node child.cjs; echo after`, `child.cjs`:
`require('child_process').spawn('cat', [], { stdio: 'inherit' }); console.log('UP')`. After `UP`,
`\x03echo next\r` in one write: `echo next` is shown twice and the run hands on no unread input: the
child still reads when the keys arrive, its end comes later. Bash on a PTY echoes it once, and the
prompt gets it. A command of the shell itself (`cat`) takes its read back at once.
