---
area: runtime-wasi
status: draft
title: A wasi guest's stdin poll differs from Node beside a busy parent, after fcntl and for 'ignore' through a shell
created: 2026-12-24
why: poll_oneoff on stdin holds for programs that poll and then read what was announced (TypeScript 7's tsc); four other uses answer otherwise than Node's node:wasi, seen by purpose-built C guests only
sources: [docs/public/compat/wasi.md, docs/adr/runtime-wasi/0589-byte-stdio-option-for-wasi-guests.md]
code: [packages/runtime-wasi/src/syscalls/poll.ts, packages/kernel/src/ipc/sync-client.ts, packages/runtime-js/src/builtins/process-stdin-reader.ts]
---

## Context

A child asks its parent over the sync ring what a read would find; the parent answers between its own
turns. Node asks the kernel. In the COI product (ADR-0666) the host holds the `child.stdin` of a `node`
child and answers for it at once: the first two rows are then an inherited fd 0's and a `sh -c` line's.
Measured 2026-12-24, Node v24.16.0 beside rifty (parity runner, kernel Workers, no host), wasi-libc
guests under `node:wasi`:

- A parent computing for 900 ms after its child's poll timed out: the child's next read, non-blocking
  since the poll, takes 901 ms (`EAGAIN` at once in Node); JS `fs.read(0)` after the poll blocks its caller as long.
- `poll` for 5 ms, a byte written 28 ms after it began: `ready=1` after 30 ms (Node: `ready=0` after 5 ms).
  An unanswered request is given `ANSWER_MS` (50 ms), or an idle parent would lose to every short clock.
- `fcntl(0, F_SETFL, flags & ~O_NONBLOCK)` after a poll: the next read waits in Node, `EAGAIN` here. Setting it
  without a poll: `EAGAIN` in Node, here the read waits.
- Go's `syscall/fs_wasip1.go` sets `O_NONBLOCK` on fd 0-2 in every program's `init` and ignores a failure.
  Go 1.27.5, `bufio.Scanner` over a pipe written later: Node ends it with `read /dev/stdin: Try again`
  (its `fd_fdstat_get` reports 2048, not preview1's 4, so Go never polls); rifty reads every line, but
  the read stops the other goroutines. Rust 1.100.1 std, CPython 3.14.11 and QuickJS-ng 0.19.0 never
  set it when reading stdin; CPython's `os.set_blocking(0, …)` does.
- stdin `'ignore'` through an asynchronous `sh -c` or `shell: true`: `ready=1` with a hangup (Node: errno 63,
  epoll refuses `/dev/null`).

`tsc` 7.1.2 polls clocks alone and meets none of them.

## Question

Is there a program people run that needs one of these? If so: should stdin's state live in shared
memory that the child reads itself, so that no answer depends on the parent's turn? And should
`O_NONBLOCK` set by the guest give `EAGAIN`, so that Go's goroutines run while it waits for stdin?
