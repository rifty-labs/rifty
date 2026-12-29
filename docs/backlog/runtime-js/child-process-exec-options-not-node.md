---
area: runtime-js
status: draft
title: "child_process: after a timeout, an abort or maxBuffer the child's pipes stay open; a NUL in env and a bad stdio are not refused as in Node"
created: 2026-12-23
why: "a child that catches `SIGTERM` and then writes gets `EPIPE` in Node, so its exit code and the callback differ; `env: { A: 'x\0' }` runs the command where Node throws `ERR_INVALID_ARG_VALUE`"
sources: [PR-1046, PR-1226]
code: [packages/runtime-js/src/builtins/child_process.ts, packages/runtime-js/src/builtins/child_process-exec-file-args.ts]
---

## Context

2026-12-23, PR #1046 review, in-process against Node 24.16.0: at a `timeout`, an abort or `maxBuffer` Node
closes its ends of the child's pipes, rifty only stops collecting. So a child that catches `SIGTERM` and
then writes with `process.stdout.write` gets `EPIPE` in Node if it runs on after the write (unhandled:
exit 1, the callback an error; with `process.exit(0)` right after the write Node closes with 0 too);
in rifty the write succeeds and the child closes with 0. After a `timeout` rifty's callback then gets no error;
after an abort or `maxBuffer` it gets Node's (`ABORT_ERR`, `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`). With
`console.log` the callbacks agree.

2026-12-24, PR #1226 review, against Node 24.16.0. In every form
a NUL in `env` starts the command where Node throws `ERR_INVALID_ARG_VALUE`, and `stdio: 'bad'` is called
valid in Node. A synchronous call's `timeout` starts
once its `node` Worker is admitted: waiting for a running package install is not counted. After a
synchronous call's `timeout` or `maxBuffer` the child's pipes stay open, as `exec`'s above: a child that
catches the signal and writes gets no `EPIPE` (Node exit 77 of a probe that exits on it, rifty 88).
A stream without a descriptor in a synchronous `stdio` starts the command; Node refuses it.

2026-12-29, without cross-origin isolation, a synchronous `sh -c` of one command that is not there (answered without
a child): `maxBuffer: 1` reports no `ENOBUFS`, a 1 MiB `input` no `EPIPE`, `./loop` (a link to itself) says `not found`
where dash says `Too many levels of symbolic links`; the status is Node's 127.

## Next

Owner runtime-js. Trigger: a program that reads how such a child ended, or the next change to `exec`'s arguments.
Failing parity rows first, one per sentence above.
