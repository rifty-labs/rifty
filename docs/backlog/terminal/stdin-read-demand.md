---
area: terminal
status: draft
title: Terminal and shell stdin move to a child on its read, not ahead of it
created: 2026-12-18
why: Input is pushed into a child's private pipe before the child asks for it; a real tty/fd keeps bytes until a reader reads, so typeahead for the next command, raw keys typed while paused, and the hold size all differ from Node
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, docs/public/compat/process.md]
code: [packages/workbench/src/glue/run-foreground-child.ts, packages/kernel/src/worker-stdin.ts, packages/kernel/src/worker-stdin-rpc.ts, packages/runtime-js/src/builtins/process-stdin-reader.ts]
---

## Context

Found in the #915 review (R2) and from the shell side in #911. `pumpForegroundStdin`
reads the terminal discipline and copies each chunk into the child's
`WorkerInput` (64 KiB) as soon as it is released. The guest side already
pulls (`stdinMode: 'pull'`); only the writer is eager.

Observable (Node 24.16.0 under a PTY):
- `node build.js; node ask.js`, `yes⏎` typed while `build.js` does not read: Node gives `ask.js` `"yes\n"`; rifty loses it in `build.js`'s pipe
  (`rifty-npm-pnpm-research/terminal-tty/review/claude-r2/typeahead-node.txt`);
- raw keys typed while paused: Node reads `616263` in one chunk; rifty, one per key (`claude-r2/rawpause-node.txt`);
- two `fs.readSync(0)` around a cooked `^D`: Node `0` then `7a0a`; rifty EOF forever (`codex-r2/results`);
- `x^D` typed, then `setRawMode(true)` before a read: Node reads `7800` (n_tty EOF mark); rifty `78` — the pump took the cooked record first (`codex-r3/more.txt`). The discipline already gives `7800` (shell unit row); acceptance: the tty-keys mode generator leaves an EOF mark before its raw switch (`r3/mode-eof-before-raw-generator.txt`: 5/6 red today).

## Next

Brief: `rifty-npm-pnpm-research/terminal-tty/STDIN-PULL.md` (where the push is,
what `WorkerInput` and the stdin read path must expose, tests to stand on).
RED rows first for the three readings above.
