---
area: terminal
status: draft
title: Open the controlling terminal alongside redirected stdio
created: 2026-12-29
why: terminal-kit and ttys open /dev/tty to keep prompting across a redirect.
sources: [ADR-0619, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/tty-classes.ts, packages/runtime-js/src/builtins/process-stdin-reader.ts]
---

## Context

`terminal-kit@3.1.4` `realTerminal` (lib/termkit.js → lib/tty.js) and
`ttys@0.0.3` (index.js, when fd 0 or 1 isn't a TTY) call
`fs.openSync('/dev/tty', 'r' | 'w')`, check `tty.isatty(fd)`, then construct
`tty.ReadStream(fd)` / `tty.WriteStream(fd)`. Both inspect `output._handle.unref`.
terminal-kit uses raw mode, columns/rows, writes and `_refreshSize()` on SIGWINCH.
Workbench lacks the device. `tty.ReadStream` construction throws by name
([compat](../../public/compat/process.md)). Try `node -p "require('ttys').stdin.isTTY" < file`
with ttys installed and a regular file.

A terminal fd reached without stdout or stderr on it needs the same channel. Node writes to the
terminal in both, rifty refuses by name:

- fd 0 written while fds 1 and 2 are redirected (`node p.js 2>&1 | cat`, a child with
  `stdio: ['inherit', 'pipe', 'pipe']`): `require('tty').WriteStream(0).write('x')` and
  `process.stdin.write('x')` → `tty.ReadStream.write`. Opening the writer works.
- `tty.WriteStream(1)` in a `worker_threads` thread → `tty.WriteStream`; `tty.isatty(1)` is false there
  (Node: true).

Small differences of a program's own `tty.WriteStream` (Node v24.16.0 → rifty):

- `w.end('x', cb); process.nextTick(() => w.destroy())`: `cb` gets `ERR_STREAM_DESTROYED`, no `finish`
  → `finish`, `cb` without an error (the bytes are out in both).
- `spawn(…, { stdio: [new WriteStream(0), …] })`: the child's fd 0 is the terminal → the writer fails with
  `tty.WriteStream.read`, the child reads a pipe.
- A subclass's `_write` under `cork()`: skipped for the socket's `_writev` → called per chunk.
- `w.server = 1`, also `_handle`, `_parent`, `_server`, `connecting`, … : accepted → `TypeError` in strict code.
- `prefinish`: after `end()` returns → before.
- `Reflect.construct(WriteStream, [1], Object)`: a `WriteStream` → a `Duplex`.
- A same-realm child (no Worker route, so no Workbench terminal): `WriteStream(1)` and `isatty(1)` in a
  microtask after `.then` or `await` → the parent's, not the child's.

Linux PTY, Node v24.16.0. At `ready`, type x, then y after the first report.

```sh
/usr/bin/script -qec 'node -e '\''const a=process.stdin,b=require("tty").ReadStream(0);
b.setRawMode(true);
b.on("data",d=>{console.log("b",String(d));b.destroy();
a.on("data",d=>{console.log("a",String(d));a.pause()})});
console.log("ready",a.isRaw,b.isRaw)'\''' /dev/null
```

Observed `ready false true`, `b x`, then y echoed and `a y`. Both reading
cooked lines (type xy Enter then zz Enter, wait for the lengths):

```sh
/usr/bin/script -qec 'node -e '\''const a=process.stdin,b=require("tty").ReadStream(0);
for(const s of [a,b])s.on("data",d=>{console.log(s===a?"a":"b",String(d));s.pause()});
setTimeout(()=>{console.log(a.readableLength,b.readableLength);a.pause();b.pause()},5000)'\''' /dev/null
```

Observed `b xy`, then lengths `0 3`. One reader got the first line;
`b` buffered the second even after pause. No broadcast. Which reader wins
isn't established.
